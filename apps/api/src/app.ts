import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Project,
  type PublicConfig,
  positionSchema,
  projectBodySchema,
} from "@crosswalk/contract";
import { serveStatic } from "@hono/node-server/serve-static";
import { and, asc, count, desc, eq, like } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { KeyStore } from "./ai/keys";
import type { Auth } from "./auth";
import { ownedProject as findOwnedProject, toDataset } from "./datasets";
import type { Database } from "./db/client";
import { dataset, project, session as sessionTable } from "./db/schema";
import type { ProjectEvents } from "./events";
import type { FolderHub } from "./folder-hub";
import { type AppEnv, CLI_USER_AGENT_PREFIX, firstIssue, readJson } from "./http";
import { type AnthropicFactory, aiRoutes } from "./routes/ai";
import { folderRoutes } from "./routes/folders";
import { planRoutes } from "./routes/plans";
import { recordReport, runRoutes } from "./routes/runs";
import { holdStream } from "./stream";

const MAX_BODY_BYTES = 16 * 1024 * 1024;

export interface AppDeps {
  db: Database;
  auth: Auth;
  events: ProjectEvents;
  hub: FolderHub;
  /** The users' sealed AI keys. */
  keys: KeyStore;
  /** Makes the client the chat and the key check call Anthropic with. */
  anthropic: AnthropicFactory;
  trustedOrigins: string[];
  googleSignIn: boolean;
  publicUrl: string;
  webDist: string | null;
}

export function createApp(deps: AppDeps) {
  const { db, auth, events } = deps;
  const app = new Hono<AppEnv>();

  app.onError((error, c) => {
    console.error(error);
    return c.json({ error: "Something went wrong on the server." }, 500);
  });

  app.get("/api/health", (c) => c.json({ ok: true }));

  app.get("/api/config", (c) => {
    const config: PublicConfig = {
      googleSignIn: deps.googleSignIn,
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

  const ownedProject = (userId: string, projectId: string) =>
    findOwnedProject(db, userId, projectId);

  api.get("/me", (c) =>
    c.json({ id: c.get("userId"), name: c.get("userName"), email: c.get("userEmail") }),
  );

  api.get("/projects", async (c) => {
    const rows = await db
      .select({
        id: project.id,
        name: project.name,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
        datasetCount: count(dataset.id),
      })
      .from(project)
      .leftJoin(dataset, eq(dataset.projectId, project.id))
      .where(eq(project.userId, c.get("userId")))
      .groupBy(project.id)
      .orderBy(desc(project.updatedAt), asc(project.name));
    const projects: Project[] = rows.map((row) => ({
      id: row.id,
      name: row.name,
      datasetCount: row.datasetCount,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
    return c.json({ projects });
  });

  api.post("/projects", async (c) => {
    const parsed = projectBodySchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return c.json({ error: firstIssue(parsed.error) }, 400);
    }
    const [row] = await db
      .insert(project)
      .values({ id: randomUUID(), userId: c.get("userId"), name: parsed.data.name })
      .returning();
    if (row === undefined) {
      throw new Error("The project was not created.");
    }
    const created: Project = {
      id: row.id,
      name: row.name,
      datasetCount: 0,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
    return c.json({ project: created }, 201);
  });

  api.get("/projects/:projectId", async (c) => {
    const row = await ownedProject(c.get("userId"), c.req.param("projectId"));
    if (row === null) {
      return c.json({ error: "That project does not exist." }, 404);
    }
    return c.json({ project: { id: row.id, name: row.name } });
  });

  api.patch("/projects/:projectId", async (c) => {
    const parsed = projectBodySchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return c.json({ error: firstIssue(parsed.error) }, 400);
    }
    const [row] = await db
      .update(project)
      .set({ name: parsed.data.name, updatedAt: new Date() })
      .where(and(eq(project.id, c.req.param("projectId")), eq(project.userId, c.get("userId"))))
      .returning();
    if (row === undefined) {
      return c.json({ error: "That project does not exist." }, 404);
    }
    return c.json({ project: { id: row.id, name: row.name } });
  });

  api.delete("/projects/:projectId", async (c) => {
    const projectId = c.req.param("projectId");
    const deleted = await db
      .delete(project)
      .where(and(eq(project.id, projectId), eq(project.userId, c.get("userId"))))
      .returning({ id: project.id });
    if (deleted.length === 0) {
      return c.json({ error: "That project does not exist." }, 404);
    }
    events.publish(projectId);
    return c.json({ ok: true });
  });

  api.get("/projects/:projectId/datasets", async (c) => {
    const owned = await ownedProject(c.get("userId"), c.req.param("projectId"));
    if (owned === null) {
      return c.json({ error: "That project does not exist." }, 404);
    }
    const rows = await db
      .select()
      .from(dataset)
      .where(eq(dataset.projectId, owned.id))
      .orderBy(asc(dataset.createdAt), asc(dataset.key));
    return c.json({ datasets: rows.map(toDataset) });
  });

  api.patch("/projects/:projectId/datasets/:datasetId", async (c) => {
    const owned = await ownedProject(c.get("userId"), c.req.param("projectId"));
    if (owned === null) {
      return c.json({ error: "That project does not exist." }, 404);
    }
    const parsed = positionSchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return c.json({ error: firstIssue(parsed.error) }, 400);
    }
    const [row] = await db
      .update(dataset)
      .set({ x: parsed.data.x, y: parsed.data.y })
      .where(and(eq(dataset.id, c.req.param("datasetId")), eq(dataset.projectId, owned.id)))
      .returning();
    if (row === undefined) {
      return c.json({ error: "That dataset is not on this canvas." }, 404);
    }
    return c.json({ dataset: toDataset(row) });
  });

  api.delete("/projects/:projectId/datasets/:datasetId", async (c) => {
    const owned = await ownedProject(c.get("userId"), c.req.param("projectId"));
    if (owned === null) {
      return c.json({ error: "That project does not exist." }, 404);
    }
    const deleted = await db
      .delete(dataset)
      .where(and(eq(dataset.id, c.req.param("datasetId")), eq(dataset.projectId, owned.id)))
      .returning({ id: dataset.id });
    if (deleted.length === 0) {
      return c.json({ error: "That dataset is not on this canvas." }, 404);
    }
    events.publish(owned.id);
    return c.json({ ok: true });
  });

  // One long-lived response per open canvas. It carries no data, only the
  // signal that the canvas should fetch its datasets or its folder again.
  api.get("/projects/:projectId/events", async (c) => {
    const owned = await ownedProject(c.get("userId"), c.req.param("projectId"));
    if (owned === null) {
      return c.json({ error: "That project does not exist." }, 404);
    }
    return holdStream(c, (sink) =>
      events.subscribe(owned.id, (event) => sink.send({ event, data: "" })),
    );
  });

  api.route(
    "/",
    folderRoutes({
      db,
      events,
      hub: deps.hub,
      publicUrl: deps.publicUrl,
      onReport: (projectId, report) =>
        recordReport({ db, events, hub: deps.hub }, projectId, report),
    }),
  );

  api.route("/", runRoutes({ db, events, hub: deps.hub }));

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
    deps.hub.unlinkDevice(c.req.param("deviceId"));
    return c.json({ ok: true });
  });

  api.route("/", planRoutes({ db, events }));
  api.route("/", aiRoutes({ db, keys: deps.keys, anthropic: deps.anthropic }));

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
