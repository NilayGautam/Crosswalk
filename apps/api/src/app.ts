import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { PublicConfig } from "@crosswalk/contract";
import { serveStatic } from "@hono/node-server/serve-static";
import { and, desc, eq, like } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { KeyStore } from "./ai/keys";
import type { OpenRouterFetch } from "./ai/openrouter";
import type { Auth } from "./auth";
import type { Database } from "./db/client";
import { session as sessionTable } from "./db/schema";
import { type AppEnv, CLI_USER_AGENT_PREFIX, logError } from "./http";
import type { SessionHub } from "./live";
import { type AnthropicFactory, aiRoutes } from "./routes/ai";
import { runRoutes } from "./routes/runs";
import { sessionRoutes } from "./routes/sessions";

const MAX_BODY_BYTES = 16 * 1024 * 1024;

export interface AppDeps {
  db: Database;
  auth: Auth;
  /** The live sessions of running commands, held in memory only. */
  hub: SessionHub;
  /** The users' sealed AI keys. */
  keys: KeyStore;
  /** Makes the client the chat and the key check call Anthropic with. */
  anthropic: AnthropicFactory;
  /** Calls OpenRouter for the key check. */
  openrouter: OpenRouterFetch;
  /** Where OpenRouter's key details are read, when not at its usual address. */
  openrouterKeyUrl?: string;
  trustedOrigins: string[];
  googleSignIn: boolean;
  /** Whether a new account must confirm its email before it can log in. */
  emailVerification: boolean;
  publicUrl: string;
  webDist: string | null;
}

export function createApp(deps: AppDeps) {
  const { db, auth, hub } = deps;
  const app = new Hono<AppEnv>();

  app.onError((error, c) => {
    logError(`${c.req.method} request`, error);
    return c.json({ error: "Something went wrong on the server." }, 500);
  });

  app.get("/api/health", (c) => c.json({ ok: true }));

  app.get("/api/config", (c) => {
    const config: PublicConfig = {
      googleSignIn: deps.googleSignIn,
      emailVerification: deps.emailVerification,
      publicUrl: deps.publicUrl,
    };
    return c.json(config);
  });

  app.on(["GET", "POST"], "/api/auth/*", (c) => auth.handler(c.req.raw));

  const api = new Hono<AppEnv>();

  // A browser sends its session cookie on its own, so a state-changing request
  // must come from a page we serve. The CLI sends no Origin header at all.
  api.use(async (c, next) => {
    const method = c.req.method;
    if (method !== "GET" && method !== "HEAD") {
      const origin = c.req.header("origin");
      if (origin !== undefined && !deps.trustedOrigins.includes(origin)) {
        return c.json({ error: "This request came from a page Crosswalk does not trust." }, 403);
      }
    }
    await next();
  });

  api.use(async (c, next) => {
    const current = await auth.api.getSession({ headers: c.req.raw.headers });
    if (current === null) {
      return c.json({ error: "You are not signed in." }, 401);
    }
    c.set("userId", current.user.id);
    c.set("userName", current.user.name);
    c.set("userEmail", current.user.email);
    c.set("sessionId", current.session.id);
    await next();
  });

  api.use(bodyLimit({ maxSize: MAX_BODY_BYTES }));

  api.get("/me", (c) =>
    c.json({ id: c.get("userId"), name: c.get("userName"), email: c.get("userEmail") }),
  );

  api.route("/", sessionRoutes({ db, hub, publicUrl: deps.publicUrl }));
  api.route(
    "/",
    runRoutes({
      db,
      hub,
      keys: deps.keys,
    }),
  );

  // A linked device is a session that was opened by the CLI.
  api.get("/devices", async (c) => {
    const rows = await db
      .select({
        id: sessionTable.id,
        userAgent: sessionTable.userAgent,
        createdAt: sessionTable.createdAt,
        updatedAt: sessionTable.updatedAt,
      })
      .from(sessionTable)
      .where(
        and(
          eq(sessionTable.userId, c.get("userId")),
          like(sessionTable.userAgent, `${CLI_USER_AGENT_PREFIX}%`),
        ),
      )
      .orderBy(desc(sessionTable.createdAt));
    return c.json({
      devices: rows.map((row) => ({
        id: row.id,
        label: describeDevice(row.userAgent ?? ""),
        linkedAt: row.createdAt.toISOString(),
        lastUsedAt: row.updatedAt.toISOString(),
        current: row.id === c.get("sessionId"),
      })),
    });
  });

  api.delete("/devices/:deviceId", async (c) => {
    const deleted = await db
      .delete(sessionTable)
      .where(
        and(
          eq(sessionTable.id, c.req.param("deviceId")),
          eq(sessionTable.userId, c.get("userId")),
          like(sessionTable.userAgent, `${CLI_USER_AGENT_PREFIX}%`),
        ),
      )
      .returning({ id: sessionTable.id });
    if (deleted.length === 0) {
      return c.json({ error: "That device is not linked." }, 404);
    }
    hub.unlinkDevice(c.req.param("deviceId"));
    return c.json({ ok: true });
  });

  api.route(
    "/",
    aiRoutes({
      db,
      hub,
      keys: deps.keys,
      anthropic: deps.anthropic,
      openrouter: deps.openrouter,
      openrouterKeyUrl: deps.openrouterKeyUrl,
    }),
  );

  app.route("/api", api);
  app.all("/api/*", (c) => c.json({ error: "There is nothing at this address." }, 404));

  if (deps.webDist !== null) {
    const root = deps.webDist;
    app.use(
      "/_next/static/*",
      serveStatic({
        root,
        onFound: (_path, c) => {
          c.header("Cache-Control", "public, max-age=31536000, immutable");
        },
      }),
    );
    app.use("*", serveStatic({ root }));
    const notFoundPath = join(root, "404.html");
    const notFoundPage = existsSync(notFoundPath) ? readFileSync(notFoundPath, "utf8") : null;
    app.notFound((c) =>
      notFoundPage === null ? c.text("Not found", 404) : c.html(notFoundPage, 404),
    );
  }

  return app;
}

/** Turns "crosswalk-cli/0.1.0 (Ada's MacBook; macOS)" into "Ada's MacBook, macOS". */
export function describeDevice(userAgent: string): string {
  const match = /\(([^)]*)\)/.exec(userAgent);
  const inside = match?.[1]
    ?.split(";")
    .map((part) => part.trim())
    .filter((part) => part !== "");
  return inside !== undefined && inside.length > 0 ? inside.join(", ") : "Crosswalk CLI";
}
