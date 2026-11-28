import { randomUUID } from "node:crypto";
import { planFormulaProblems, planProblems, proposedCount } from "@crosswalk/contract";
import {
  type ReportBody,
  type RunDataset,
  type RunRecord,
  startRunBodySchema,
} from "@crosswalk/contract/folder";
import { and, asc, desc, eq, notInArray } from "drizzle-orm";
import { Hono } from "hono";
import { ownedProject } from "../datasets";
import type { Database } from "../db/client";
import { dataset, folderSession, run } from "../db/schema";
import type { ProjectEvents } from "../events";
import type { FolderHub } from "../folder-hub";
import { type AppEnv, firstIssue, readJson } from "../http";

/** A run that has not reported for this long is taken to have died with its command. */
const STALE_AFTER_MS = 10 * 60 * 1000;
const FINISHED_STATES = ["estimated", "succeeded", "failed"] as const;
const FINISHED = new Set<string>(FINISHED_STATES);

export interface RunRouteDeps {
  db: Database;
  events: ProjectEvents;
  hub: FolderHub;
}

function toRecord(row: typeof run.$inferSelect, now = Date.now()): RunRecord {
  const stale = !FINISHED.has(row.state) && now - row.updatedAt.getTime() > STALE_AFTER_MS;
  return {
    id: row.id,
    kind: row.kind,
    state: stale ? "failed" : row.state,
    step: stale ? "" : row.step,
    progress: stale || FINISHED.has(row.state) ? null : (row.progress ?? null),
    result: row.result ?? null,
    error: stale
      ? "The folder's command stopped answering. Start crosswalk in the folder and try again."
      : (row.error ?? null),
    plan: row.plan,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Withdraws the folder's offer to resume a stopped run, on the connection and
 * on its stored session, once a run has been started or has succeeded.
 */
async function withdrawResumeOffer(
  deps: Pick<RunRouteDeps, "db" | "hub">,
  projectId: string,
): Promise<void> {
  const resumable = deps.hub.ranOnce(projectId);
  if (resumable !== null) {
    await deps.db
      .update(folderSession)
      .set({ incompleteRun: null })
      .where(eq(folderSession.id, resumable));
  }
}

/**
 * Stores a report from a folder's command. A report for a run of another
 * project, or one after the run finished, is ignored.
 */
export async function recordReport(
  deps: Pick<RunRouteDeps, "db" | "events" | "hub">,
  projectId: string,
  report: ReportBody,
): Promise<void> {
  const updated = await deps.db
    .update(run)
    .set({
      state: report.state,
      step: report.step,
      progress: report.progress ?? null,
      result: report.result,
      error: report.error,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(run.id, report.runId),
        eq(run.projectId, projectId),
        notInArray(run.state, [...FINISHED_STATES]),
      ),
    )
    .returning({ id: run.id, kind: run.kind });
  if (updated.length > 0) {
    if (report.state === "succeeded" && updated[0]?.kind === "run") {
      // Whatever the folder offered to resume is done or replaced now.
      await withdrawResumeOffer(deps, projectId);
    }
    deps.events.publish(projectId, "runs");
  }
}

export function runRoutes(deps: RunRouteDeps) {
  const { db, events, hub } = deps;
  const routes = new Hono<AppEnv>();

  routes.post("/projects/:projectId/runs", async (c) => {
    const owned = await ownedProject(db, c.get("userId"), c.req.param("projectId"));
    if (owned === null) {
      return c.json({ error: "That project does not exist." }, 404);
    }
    const parsed = startRunBodySchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return c.json({ error: firstIssue(parsed.error) }, 400);
    }
    const { kind, plan, resume } = parsed.data;
    if (resume !== null && hub.forProject(owned.id)?.incompleteRun !== resume) {
      return c.json(
        { error: "That run can no longer be resumed. Press Run to carry out the plan again." },
        409,
      );
    }
    const rows = await db
      .select()
      .from(dataset)
      .where(eq(dataset.projectId, owned.id))
      .orderBy(asc(dataset.createdAt));
    if (proposedCount(plan) > 0) {
      return c.json({ error: "Accept or reject the dashed suggestions before running." }, 409);
    }
    // The formulas are checked as the canvas checks them, so a column the folder no longer
    // sends is refused here rather than failing in the folder.
    const problems = [
      ...planProblems(
        plan,
        rows.map((row) => ({ id: row.id, columns: row.columns.map((column) => column.name) })),
      ),
      ...planFormulaProblems(
        plan,
        rows.map((row) => ({
          id: row.id,
          name: row.name,
          columns: row.columns.map((column) => column.name),
        })),
      ),
    ];
    if (problems.length > 0) {
      return c.json({ error: problems.join(" ") }, 409);
    }
    const now = new Date();
    const [created] = await db
      .insert(run)
      .values({
        id: randomUUID(),
        projectId: owned.id,
        kind,
        state: kind === "estimate" ? "estimating" : "running",
        step: "Waiting for the folder",
        plan,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (created === undefined) {
      throw new Error("The run was not stored.");
    }
    const datasets: RunDataset[] = rows.map((row) => ({
      datasetId: row.id,
      key: row.key,
      path: row.path,
      sheet: row.sheet,
      format: row.format,
      name: row.name,
      columns: row.columns,
    }));
    const sent = hub.send(
      owned.id,
      kind === "run"
        ? { type: "run", runId: created.id, plan, datasets, resume }
        : { type: "estimate", runId: created.id, plan, datasets },
    );
    if (!sent) {
      await db.delete(run).where(eq(run.id, created.id));
      return c.json(
        {
          error:
            "No folder is connected to this project. Open a terminal in the folder with your files and run crosswalk.",
        },
        409,
      );
    }
    if (kind === "run") {
      await withdrawResumeOffer({ db, hub }, owned.id);
    }
    events.publish(owned.id, "runs");
    return c.json({ run: toRecord(created) }, 201);
  });

  routes.get("/projects/:projectId/runs/latest", async (c) => {
    const owned = await ownedProject(db, c.get("userId"), c.req.param("projectId"));
    if (owned === null) {
      return c.json({ error: "That project does not exist." }, 404);
    }
    const [latest] = await db
      .select()
      .from(run)
      .where(eq(run.projectId, owned.id))
      .orderBy(desc(run.createdAt))
      .limit(1);
    return c.json({ run: latest === undefined ? null : toRecord(latest) });
  });

  return routes;
}
