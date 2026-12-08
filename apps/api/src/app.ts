import type { PublicConfig } from "@crosswalk/contract";
import { type OpenSessionResponse, openSessionBodySchema } from "@crosswalk/contract/folder";
import { and, desc, eq, like } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { KeyStore } from "./ai/keys";
import type { OpenRouterFetch } from "./ai/openrouter";
import type { Auth } from "./auth";
import type { Database } from "./db/client";
import { session as sessionTable } from "./db/schema";
import type { Identity, SessionGateway } from "./gateway";
import {
  type AppEnv,
  CLI_USER_AGENT_PREFIX,
  firstIssue,
  logError,
  MAX_BODY_BYTES,
  readJson,
} from "./http";
import { isSessionIdOf, sessionIdFor } from "./live";
import { type AnthropicFactory, keyRoutes } from "./routes/ai";
import { NO_SESSION } from "./routes/sessions";

export interface AppDeps {
  db: Database;
  auth: Auth;
  /** The live sessions of running commands, each held in memory only, in its own room. */
  sessions: SessionGateway;
  /** The users' sealed AI keys. */
  keys: KeyStore;
  /** Makes the client the key check calls Anthropic with. */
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
}

/**
 * The API, which is everything under /api. The built web app is not served
 * here: the Worker's static assets answer every other address without running
 * any code.
 */
export function createApp(deps: AppDeps) {
  const { db, auth, sessions } = deps;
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
    c.set("cli", current.session.userAgent?.startsWith(CLI_USER_AGENT_PREFIX) ?? false);
    await next();
  });

  api.use(bodyLimit({ maxSize: MAX_BODY_BYTES }));

  api.get("/me", (c) =>
    c.json({ id: c.get("userId"), name: c.get("userName"), email: c.get("userEmail") }),
  );

  const identityOf = (c: { get: (name: keyof AppEnv["Variables"]) => unknown }): Identity => ({
    userId: c.get("userId") as string,
    userName: c.get("userName") as string,
    userEmail: c.get("userEmail") as string,
    sessionId: c.get("sessionId") as string,
    cli: c.get("cli") as boolean,
  });

  // The command opens a session. One that opens the session it held before,
  // even after the server forgot it, gets the same id back, so an open tab
  // finds it again; an id made for another account is never given out.
  api.post("/sessions", async (c) => {
    if (!c.get("cli")) {
      return c.json({ error: "Only the crosswalk command opens a session." }, 403);
    }
    const parsed = openSessionBodySchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return c.json({ error: firstIssue(parsed.error) }, 400);
    }
    const body = parsed.data;
    if (new Set(body.datasets.map((card) => card.key)).size !== body.datasets.length) {
      return c.json({ error: "Two datasets in the request have the same key." }, 400);
    }
    const userId = c.get("userId");
    const wanted = body.sessionId?.toLowerCase() ?? null;
    const id =
      wanted !== null && (await isSessionIdOf(userId, wanted))
        ? wanted
        : await sessionIdFor(userId);
    const opened = await sessions.open(id, identityOf(c), body);
    const response: OpenSessionResponse = {
      sessionId: id,
      url: `${deps.publicUrl}/canvas/?session=${encodeURIComponent(id)}`,
      needsApproval: opened.needsApproval,
      upgraded: opened.upgraded,
    };
    return c.json(response, 201);
  });

  api.get("/sessions", async (c) => c.json({ sessions: await sessions.list(c.get("userId")) }));

  // Everything else about a session is answered where the session is held.
  // Its id says whose it is, so another account's is refused right here.
  api.all("/sessions/:sessionId/*", async (c) => {
    const id = c.req.param("sessionId");
    if (!(await isSessionIdOf(c.get("userId"), id))) {
      return c.json({ error: NO_SESSION }, 404);
    }
    return sessions.forward(id, identityOf(c), c.req.raw);
  });
  api.all("/sessions/:sessionId", async (c) => {
    const id = c.req.param("sessionId");
    if (!(await isSessionIdOf(c.get("userId"), id))) {
      return c.json({ error: NO_SESSION }, 404);
    }
    return sessions.forward(id, identityOf(c), c.req.raw);
  });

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
    await sessions.unlinkDevice(c.get("userId"), c.req.param("deviceId"));
    return c.json({ ok: true });
  });

  api.route(
    "/",
    keyRoutes({
      keys: deps.keys,
      anthropic: deps.anthropic,
      openrouter: deps.openrouter,
      openrouterKeyUrl: deps.openrouterKeyUrl,
    }),
  );

  app.route("/api", api);
  app.all("/api/*", (c) => c.json({ error: "There is nothing at this address." }, 404));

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
