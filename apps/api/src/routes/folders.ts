import { randomUUID } from "node:crypto";
import type { DatasetCard } from "@crosswalk/contract";
import {
  approveSessionBodySchema,
  type FolderSession,
  type OpenSessionResponse,
  openSessionBodySchema,
  type ProjectFolder,
  type ReportBody,
  reportBodySchema,
} from "@crosswalk/contract/folder";
import { and, desc, eq, inArray, isNull, lt, notInArray } from "drizzle-orm";
import { Hono } from "hono";
import { ownedProject, sameCard, upsertDatasets } from "../datasets";
import type { Database } from "../db/client";
import { dataset, folder, folderSession, session as sessionTable } from "../db/schema";
import type { ProjectEvents } from "../events";
import type { FolderHub } from "../folder-hub";
import { type AppEnv, CLI_USER_AGENT_PREFIX, firstIssue, readJson } from "../http";
import { holdStream } from "../stream";

/** A scan that was never approved is gone after this long. */
export const SESSION_LIFETIME_MS = 24 * 60 * 60 * 1000;

/** Receives what the command in a folder reports about a run. */
export type ReportHandler = (projectId: string, report: ReportBody) => void | Promise<void>;

export interface FolderRouteDeps {
  db: Database;
  events: ProjectEvents;
  hub: FolderHub;
  publicUrl: string;
  onReport: ReportHandler;
}

const NO_SESSION = "This scan is not waiting. It may be more than a day old. Run crosswalk again.";

/**
 * The link between a running `crosswalk` command and the server, as
 * packages/contract/src/folder.ts describes it.
 */
export function folderRoutes(deps: FolderRouteDeps) {
  const { db, events, hub, publicUrl } = deps;
  const routes = new Hono<AppEnv>();

  /** True when the request comes from a linked CLI rather than a browser. */
  async function fromCli(sessionId: string): Promise<boolean> {
    const rows = await db
      .select({ userAgent: sessionTable.userAgent })
      .from(sessionTable)
      .where(eq(sessionTable.id, sessionId))
      .limit(1);
    return rows[0]?.userAgent?.startsWith(CLI_USER_AGENT_PREFIX) ?? false;
  }

  /** The session and its folder, when the user owns them. */
  async function ownedSession(userId: string, sessionId: string) {
    const rows = await db
      .select({ session: folderSession, folder })
      .from(folderSession)
      .innerJoin(folder, eq(folder.id, folderSession.folderId))
      .where(and(eq(folderSession.id, sessionId), eq(folder.userId, userId)))
      .limit(1);
    return rows[0] ?? null;
  }

  /** Like ownedSession, but a scan left unapproved for a day counts as gone. */
  async function liveSession(userId: string, sessionId: string) {
    const found = await ownedSession(userId, sessionId);
    if (found === null) {
      return null;
    }
    const age = Date.now() - found.session.createdAt.getTime();
    return found.session.approvedAt === null && age > SESSION_LIFETIME_MS ? null : found;
  }

  /** Keys of the cards that the project does not have, or has in another form. */
  async function changedKeys(projectId: string | null, cards: DatasetCard[]): Promise<string[]> {
    if (projectId === null) {
      return cards.map((card) => card.key);
    }
    const rows = await db.select().from(dataset).where(eq(dataset.projectId, projectId));
    const byKey = new Map(rows.map((row) => [row.key, row]));
    return cards
      .filter((card) => {
        const row = byKey.get(card.key);
        return row === undefined || !sameCard(row, card);
      })
      .map((card) => card.key);
  }

  function canvasUrl(projectId: string): string {
    return `${publicUrl}/project/?id=${encodeURIComponent(projectId)}`;
  }

  routes.post("/folder-sessions", async (c) => {
    if (!(await fromCli(c.get("sessionId")))) {
      return c.json({ error: "Only the crosswalk command opens a folder session." }, 403);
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
    const now = new Date();
    const [linked] = await db
      .insert(folder)
      .values({
        id: randomUUID(),
        userId,
        folderKey: body.folderKey,
        name: body.folderName,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [folder.userId, folder.folderKey],
        set: { name: body.folderName, updatedAt: now },
      })
      .returning();
    if (linked === undefined) {
      throw new Error("The folder was not saved.");
    }

    // Old scans are cleared out, except those whose command is still connected.
    const owned = db.select({ id: folder.id }).from(folder).where(eq(folder.userId, userId));
    const connected = hub.connectedSessionIds();
    await db
      .delete(folderSession)
      .where(
        and(
          inArray(folderSession.folderId, owned),
          lt(folderSession.createdAt, new Date(now.getTime() - SESSION_LIFETIME_MS)),
          connected.length > 0 ? notInArray(folderSession.id, connected) : undefined,
        ),
      );

    const changed = await changedKeys(linked.projectId, body.datasets);
    const upToDate = linked.projectId !== null && changed.length === 0;
    const sessionId = randomUUID();
    await db.insert(folderSession).values({
      id: sessionId,
      folderId: linked.id,
      datasets: body.datasets,
      notRead: body.notRead,
      createdAt: now,
      // Nothing needs approving, so the scan counts as approved as it arrives.
      approvedAt: upToDate ? now : null,
    });
    const response: OpenSessionResponse = {
      sessionId,
      url:
        upToDate && linked.projectId !== null
          ? canvasUrl(linked.projectId)
          : `${publicUrl}/folder/?session=${encodeURIComponent(sessionId)}`,
      upToDate,
    };
    return c.json(response, 201);
  });

  routes.get("/folder-sessions/:sessionId", async (c) => {
    const found = await liveSession(c.get("userId"), c.req.param("sessionId"));
    if (found === null) {
      return c.json({ error: NO_SESSION }, 404);
    }
    const result: FolderSession = {
      id: found.session.id,
      folderName: found.folder.name,
      projectId: found.folder.projectId,
      datasets: found.session.datasets,
      notRead: found.session.notRead,
      changedKeys: await changedKeys(found.folder.projectId, found.session.datasets),
      approvedAt: found.session.approvedAt?.toISOString() ?? null,
      connected: hub.isConnected(found.session.id),
    };
    return c.json(result);
  });

  routes.post("/folder-sessions/:sessionId/approve", async (c) => {
    if (await fromCli(c.get("sessionId"))) {
      return c.json({ error: "Datasets are approved in the browser, not by the command." }, 403);
    }
    const parsed = approveSessionBodySchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return c.json({ error: firstIssue(parsed.error) }, 400);
    }
    const userId = c.get("userId");
    const found = await liveSession(userId, c.req.param("sessionId"));
    if (found === null) {
      return c.json({ error: NO_SESSION }, 404);
    }
    const target = await ownedProject(db, userId, parsed.data.projectId);
    if (target === null) {
      return c.json({ error: "That project does not exist." }, 404);
    }
    const cards = found.session.datasets;
    const keys = new Set(cards.map((card) => card.key));
    const confidential = new Set(parsed.data.confidentialKeys);
    if ([...confidential].some((key) => !keys.has(key))) {
      return c.json({ error: "A dataset marked confidential is not in this scan." }, 400);
    }

    const outcome = await db.transaction(async (tx) => {
      const marked = await tx
        .update(folderSession)
        .set({ approvedAt: new Date() })
        .where(and(eq(folderSession.id, found.session.id), isNull(folderSession.approvedAt)))
        .returning({ id: folderSession.id });
      if (marked.length === 0) {
        return null;
      }
      const counts = await upsertDatasets(tx, target.id, cards, confidential);
      await tx
        .update(folder)
        .set({ projectId: target.id, updatedAt: new Date() })
        .where(eq(folder.id, found.folder.id));
      return counts;
    });
    if (outcome === null) {
      return c.json({ error: "These datasets were already sent." }, 409);
    }

    events.publish(target.id);
    hub.link(found.session.id, target.id);
    hub.sendToSession(found.session.id, {
      type: "approved",
      projectId: target.id,
      url: canvasUrl(target.id),
    });
    return c.json({ projectId: target.id, ...outcome });
  });

  routes.get("/folder-sessions/:sessionId/commands", async (c) => {
    if (!(await fromCli(c.get("sessionId")))) {
      return c.json({ error: "Only the crosswalk command listens for commands." }, 403);
    }
    const found = await liveSession(c.get("userId"), c.req.param("sessionId"));
    if (found === null) {
      return c.json({ error: NO_SESSION }, 404);
    }
    return holdStream(c, (sink) =>
      hub.connect({
        sessionId: found.session.id,
        deviceId: c.get("sessionId"),
        folderId: found.folder.id,
        folderName: found.folder.name,
        projectId: found.folder.projectId,
        send: (command) => sink.send({ event: "command", data: JSON.stringify(command) }),
        close: sink.close,
      }),
    );
  });

  routes.post("/folder-sessions/:sessionId/reports", async (c) => {
    if (!(await fromCli(c.get("sessionId")))) {
      return c.json({ error: "Only the crosswalk command reports on runs." }, 403);
    }
    const parsed = reportBodySchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return c.json({ error: firstIssue(parsed.error) }, 400);
    }
    const found = await ownedSession(c.get("userId"), c.req.param("sessionId"));
    if (found === null) {
      return c.json({ error: NO_SESSION }, 404);
    }
    if (found.folder.projectId === null) {
      return c.json({ error: "This folder is not linked to a project yet." }, 409);
    }
    await deps.onReport(found.folder.projectId, parsed.data);
    return c.json({ ok: true });
  });

  routes.get("/projects/:projectId/folder", async (c) => {
    const owned = await ownedProject(db, c.get("userId"), c.req.param("projectId"));
    if (owned === null) {
      return c.json({ error: "That project does not exist." }, 404);
    }
    const connection = hub.forProject(owned.id);
    if (connection !== null) {
      const result: ProjectFolder = { connected: true, folderName: connection.folderName };
      return c.json(result);
    }
    const [last] = await db
      .select({ name: folder.name })
      .from(folder)
      .where(eq(folder.projectId, owned.id))
      .orderBy(desc(folder.updatedAt))
      .limit(1);
    const result: ProjectFolder = { connected: false, folderName: last?.name ?? null };
    return c.json(result);
  });

  return routes;
}
