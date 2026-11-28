import {
  canvasNameSchema,
  type Dataset,
  emptyPlan,
  positionSchema,
  putPlanBodySchema,
  type StoredPlan,
} from "@crosswalk/contract";
import {
  CANVAS_SCHEMA_VERSION,
  type CanvasFile,
  changeAnswerSchema,
} from "@crosswalk/contract/canvas";
import {
  approveSessionBodySchema,
  type OpenSessionResponse,
  openSessionBodySchema,
} from "@crosswalk/contract/folder";
import type { Context } from "hono";
import { Hono } from "hono";
import type { Database } from "../db/client";
import { type AppEnv, firstIssue, readJson } from "../http";
import { type ChangeOutcome, type LiveSession, type SessionHub, sendScan } from "../live";
import { fromCli } from "../sessions";
import { holdStream } from "../stream";

export interface SessionRouteDeps {
  db: Database;
  hub: SessionHub;
  publicUrl: string;
}

export const NO_SESSION =
  "This canvas is not open. Start crosswalk in its folder, in a terminal, to open it again.";
export const DISCONNECTED =
  "The crosswalk command for this canvas is not connected, so nothing can be changed. Start crosswalk in its folder again.";
const TIMED_OUT =
  "The crosswalk command did not answer in time, so the change may not be saved. Check its terminal, then try again.";
const NOT_SENT = "This canvas has not been named and sent yet.";

/** The plan a session holds, as the canvas reads it. */
export function storedPlan(canvas: CanvasFile): StoredPlan {
  return { plan: canvas.plan, revision: canvas.revision, updatedAt: canvas.updatedAt };
}

/** Answers a change that did not save, in plain words, or with what it saved. */
export function answerChange<T>(
  c: Context<AppEnv>,
  outcome: ChangeOutcome<T>,
  saved: (value: T) => Response,
  stale: () => Response,
): Response {
  switch (outcome.status) {
    case "saved":
      return saved(outcome.value);
    case "stale":
      return stale();
    case "refused":
      return c.json(outcome.body, outcome.code as 400);
    case "failed":
      return c.json({ error: outcome.error }, 409);
    case "disconnected":
      return c.json({ error: DISCONNECTED, code: "disconnected" }, 409);
    case "timeout":
      return c.json({ error: TIMED_OUT }, 504);
  }
}

/**
 * The live sessions between running `crosswalk` commands and the browser, as
 * packages/contract/src/folder.ts describes them. Mounted inside the
 * signed-in API.
 */
export function sessionRoutes(deps: SessionRouteDeps) {
  const { db, hub, publicUrl } = deps;
  const routes = new Hono<AppEnv>();

  const canvasUrl = (sessionId: string) =>
    `${publicUrl}/canvas/?session=${encodeURIComponent(sessionId)}`;

  /** The session, or the answer to give when it is not live or not the user's. */
  function found(c: Context<AppEnv>): LiveSession | Response {
    const session = hub.get(c.get("userId"), c.req.param("sessionId") ?? "");
    return session ?? c.json({ error: NO_SESSION }, 404);
  }

  async function cliOnly(c: Context<AppEnv>, what: string): Promise<Response | null> {
    return (await fromCli(db, c.get("sessionId")))
      ? null
      : c.json({ error: `Only the crosswalk command ${what}.` }, 403);
  }

  async function browserOnly(c: Context<AppEnv>): Promise<Response | null> {
    return (await fromCli(db, c.get("sessionId")))
      ? c.json({ error: "Changes to a canvas are made in the browser, not by the command." }, 403)
      : null;
  }

  // The command's side.

  routes.post("/sessions", async (c) => {
    const refused = await cliOnly(c, "opens a session");
    if (refused !== null) {
      return refused;
    }
    const parsed = openSessionBodySchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return c.json({ error: firstIssue(parsed.error) }, 400);
    }
    const body = parsed.data;
    if (new Set(body.datasets.map((card) => card.key)).size !== body.datasets.length) {
      return c.json({ error: "Two datasets in the request have the same key." }, 400);
    }
    const session = hub.open(c.get("userId"), c.get("sessionId"), body);
    const response: OpenSessionResponse = {
      sessionId: session.id,
      url: canvasUrl(session.id),
      needsApproval: session.stage === "approve",
    };
    return c.json(response, 201);
  });

  routes.get("/sessions/:sessionId/commands", async (c) => {
    const refused = await cliOnly(c, "listens for commands");
    if (refused !== null) {
      return refused;
    }
    const session = found(c);
    if (session instanceof Response) {
      return session;
    }
    const deviceId = c.get("sessionId");
    return holdStream(c, (sink) =>
      hub.connect(session, {
        deviceId,
        send: (command) => sink.send({ event: "command", data: JSON.stringify(command) }),
        close: sink.close,
      }),
    );
  });

  routes.post("/sessions/:sessionId/changes/:changeId", async (c) => {
    const refused = await cliOnly(c, "answers a change");
    if (refused !== null) {
      return refused;
    }
    const session = found(c);
    if (session instanceof Response) {
      return session;
    }
    const parsed = changeAnswerSchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return c.json({ error: firstIssue(parsed.error) }, 400);
    }
    if (!session.answer(c.req.param("changeId"), parsed.data)) {
      return c.json({ error: "No change with that id is waiting." }, 404);
    }
    return c.json({ ok: true });
  });

  // The browser's side.

  routes.get("/sessions", (c) =>
    c.json({ sessions: hub.forUser(c.get("userId")).map((session) => session.summary()) }),
  );

  routes.get("/sessions/:sessionId", (c) => {
    const session = found(c);
    return session instanceof Response ? session : c.json(session.view());
  });

  // One long-lived response per open tab. It carries no data, only the
  // signal that the tab should read part of the session again. It ends when
  // the session is dropped.
  routes.get("/sessions/:sessionId/events", (c) => {
    const session = found(c);
    if (session instanceof Response) {
      return session;
    }
    return holdStream(c, (sink) =>
      session.subscribe((event) => sink.send({ event, data: "" }), sink.close),
    );
  });

  routes.post("/sessions/:sessionId/approve", async (c) => {
    const refused = await browserOnly(c);
    if (refused !== null) {
      return refused;
    }
    const session = found(c);
    if (session instanceof Response) {
      return session;
    }
    const parsed = approveSessionBodySchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return c.json({ error: firstIssue(parsed.error) }, 400);
    }
    const keys = new Set(session.scan.datasets.map((card) => card.key));
    const confidential = new Set(parsed.data.confidentialKeys);
    if ([...confidential].some((key) => !keys.has(key))) {
      return c.json({ error: "A dataset marked confidential is not in this scan." }, 400);
    }
    let name: string | null = null;
    if (session.canvas === null) {
      const named = canvasNameSchema.safeParse(parsed.data.name ?? "");
      if (!named.success) {
        return c.json({ error: firstIssue(named.error).replace(/^.*?: /, "") }, 400);
      }
      if (!session.nameIsFree(named.data)) {
        return c.json(
          { error: "Another canvas in this folder has that name. Choose another one." },
          409,
        );
      }
      name = named.data;
    }
    const outcome = await session.change(() => {
      if (session.stage !== "approve") {
        return { refused: { code: 409, body: { error: "These datasets were already sent." } } };
      }
      const now = new Date().toISOString();
      const before = session.canvas;
      if (before === null) {
        const canvas: CanvasFile = {
          schemaVersion: CANVAS_SCHEMA_VERSION,
          name: name ?? session.folderName,
          createdAt: now,
          updatedAt: now,
          datasets: sendScan([], session.scan.datasets, confidential, now),
          plan: emptyPlan(),
          revision: 0,
          chat: [],
          templateRequests: [],
        };
        return {
          change: { kind: "create", canvas },
          commit: (answer) => {
            session.canvas = { ...canvas, updatedAt: answer.updatedAt };
            session.stage = "canvas";
            session.publish("session");
          },
        };
      }
      const datasets = sendScan(before.datasets, session.scan.datasets, confidential, now);
      return {
        change: { kind: "datasets", datasets },
        commit: (answer) => {
          const current = session.canvas ?? before;
          session.canvas = { ...current, datasets, updatedAt: answer.updatedAt };
          session.stage = "canvas";
          session.publish("session");
        },
      };
    });
    return answerChange(
      c,
      outcome,
      () => c.json({ ok: true }),
      () => c.json({ error: "These datasets were already sent." }, 409),
    );
  });

  routes.get("/sessions/:sessionId/plan", (c) => {
    const session = found(c);
    if (session instanceof Response) {
      return session;
    }
    return session.canvas === null
      ? c.json({ error: NOT_SENT }, 409)
      : c.json(storedPlan(session.canvas));
  });

  // A save names the revision it was made on. Only a save on the current
  // revision is passed to the command, so two open tabs cannot silently
  // overwrite each other.
  routes.put("/sessions/:sessionId/plan", async (c) => {
    const refused = await browserOnly(c);
    if (refused !== null) {
      return refused;
    }
    const session = found(c);
    if (session instanceof Response) {
      return session;
    }
    const parsed = putPlanBodySchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return c.json({ error: firstIssue(parsed.error) }, 400);
    }
    const { plan, revision } = parsed.data;
    const conflict = () => {
      const canvas = session.canvas;
      return canvas === null
        ? c.json({ error: NOT_SENT }, 409)
        : c.json(
            { error: "The plan was changed somewhere else first.", current: storedPlan(canvas) },
            409,
          );
    };
    const outcome = await session.change(() => {
      const canvas = session.canvas;
      if (canvas === null) {
        return { refused: { code: 409, body: { error: NOT_SENT } } };
      }
      if (canvas.revision !== revision) {
        return {
          refused: {
            code: 409,
            body: {
              error: "The plan was changed somewhere else first.",
              current: storedPlan(canvas),
            },
          },
        };
      }
      return {
        change: { kind: "plan", plan, revision },
        commit: (answer) => {
          const current = session.canvas ?? canvas;
          session.canvas = {
            ...current,
            plan,
            revision: answer.revision,
            updatedAt: answer.updatedAt,
          };
          session.publish("plan");
          return storedPlan(session.canvas);
        },
      };
    });
    return answerChange(c, outcome, (stored) => c.json(stored), conflict);
  });

  /** Changes one dataset of a sent canvas, through the command. */
  async function changeDataset(
    c: Context<AppEnv>,
    make: (datasets: Dataset[], index: number) => Dataset[],
    position: { x: number; y: number } | null,
  ): Promise<Response> {
    const session = found(c);
    if (session instanceof Response) {
      return session;
    }
    const datasetId = c.req.param("datasetId") ?? "";
    const outcome = await session.change(() => {
      const canvas = session.canvas;
      const index = canvas?.datasets.findIndex((dataset) => dataset.id === datasetId) ?? -1;
      if (canvas === null || index < 0) {
        return {
          refused: { code: 404, body: { error: "That dataset is not on this canvas." } },
        };
      }
      const datasets = make(canvas.datasets, index);
      return {
        change:
          position === null
            ? { kind: "datasets", datasets }
            : { kind: "move", datasetId, x: position.x, y: position.y },
        commit: (answer) => {
          const current = session.canvas ?? canvas;
          const next =
            position === null
              ? datasets
              : current.datasets.map((dataset) =>
                  dataset.id === datasetId ? { ...dataset, ...position } : dataset,
                );
          session.canvas = { ...current, datasets: next, updatedAt: answer.updatedAt };
          // A move is shown where it was made; other tabs keep their cards where they are.
          if (position === null) {
            session.publish("session");
          }
          return next.find((dataset) => dataset.id === datasetId) ?? null;
        },
      };
    });
    return answerChange(
      c,
      outcome,
      (dataset) => c.json(position === null ? { ok: true } : { dataset }),
      () => c.json({ error: "The canvas changed somewhere else first." }, 409),
    );
  }

  routes.patch("/sessions/:sessionId/datasets/:datasetId", async (c) => {
    const refused = await browserOnly(c);
    if (refused !== null) {
      return refused;
    }
    const parsed = positionSchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return c.json({ error: firstIssue(parsed.error) }, 400);
    }
    return changeDataset(c, (datasets) => datasets, { x: parsed.data.x, y: parsed.data.y });
  });

  routes.delete("/sessions/:sessionId/datasets/:datasetId", async (c) => {
    const refused = await browserOnly(c);
    if (refused !== null) {
      return refused;
    }
    return changeDataset(
      c,
      (datasets, index) => datasets.filter((_dataset, at) => at !== index),
      null,
    );
  });

  routes.get("/sessions/:sessionId/chat", (c) => {
    const session = found(c);
    if (session instanceof Response) {
      return session;
    }
    return c.json({ entries: session.canvas?.chat ?? [] });
  });

  return routes;
}
