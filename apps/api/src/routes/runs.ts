import { randomUUID } from "node:crypto";
import { planFormulaProblems, planProblems, proposedCount } from "@crosswalk/contract";
import { type RunDataset, reportBodySchema, startRunBodySchema } from "@crosswalk/contract/folder";
import type { Context } from "hono";
import { Hono } from "hono";
import type { Database } from "../db/client";
import { type AppEnv, firstIssue, readJson } from "../http";
import { type LiveSession, runFinished, runIsStale, type SessionHub, toRecord } from "../live";
import { fromCli } from "../sessions";
import { DISCONNECTED, NO_SESSION } from "./sessions";

export interface RunRouteDeps {
  db: Database;
  hub: SessionHub;
}

/**
 * Estimates and runs of a session's plan. The command carries them out on
 * the user's machine and reports on them; the server keeps only the latest,
 * in memory, for the canvas to show.
 */
export function runRoutes(deps: RunRouteDeps) {
  const { db, hub } = deps;
  const routes = new Hono<AppEnv>();

  function found(c: Context<AppEnv>): LiveSession | Response {
    const session = hub.get(c.get("userId"), c.req.param("sessionId") ?? "");
    return session ?? c.json({ error: NO_SESSION }, 404);
  }

  routes.post("/sessions/:sessionId/runs", async (c) => {
    if (await fromCli(db, c.get("sessionId"))) {
      return c.json({ error: "A run is started in the browser, not by the command." }, 403);
    }
    const session = found(c);
    if (session instanceof Response) {
      return session;
    }
    const parsed = startRunBodySchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return c.json({ error: firstIssue(parsed.error) }, 400);
    }
    const { kind, plan, resume } = parsed.data;
    const canvas = session.canvas;
    if (canvas === null || session.stage !== "canvas") {
      return c.json({ error: "Send the datasets onto the canvas first." }, 409);
    }
    const link = session.link;
    if (link === null) {
      return c.json({ error: DISCONNECTED, code: "disconnected" }, 409);
    }
    // Nothing below waits, so two requests that arrive together are told apart here.
    const going = session.run;
    if (going !== null && !runFinished(going) && !runIsStale(going)) {
      return c.json(
        {
          error:
            going.kind === "estimate"
              ? "An estimate is still going. Wait for it to finish, then try again."
              : "A run is still going. Wait for it to finish, then try again.",
        },
        409,
      );
    }
    if (resume !== null && session.incompleteRun !== resume) {
      return c.json(
        { error: "That run can no longer be resumed. Press Run to carry out the plan again." },
        409,
      );
    }
    if (proposedCount(plan) > 0) {
      return c.json({ error: "Accept or reject the dashed suggestions before running." }, 409);
    }
    // The formulas are checked as the canvas checks them, so a column the folder no longer
    // sends is refused here rather than failing in the folder.
    const problems = [
      ...planProblems(
        plan,
        canvas.datasets.map((dataset) => ({
          id: dataset.id,
          columns: dataset.columns.map((column) => column.name),
        })),
      ),
      ...planFormulaProblems(
        plan,
        canvas.datasets.map((dataset) => ({
          id: dataset.id,
          name: dataset.name,
          columns: dataset.columns.map((column) => column.name),
        })),
      ),
    ];
    if (problems.length > 0) {
      return c.json({ error: problems.join(" ") }, 409);
    }
    const now = new Date();
    const run = {
      id: randomUUID(),
      kind,
      state: kind === "estimate" ? ("estimating" as const) : ("running" as const),
      step: "Waiting for the folder",
      progress: null,
      result: null,
      error: null,
      plan,
      createdAt: now.toISOString(),
      updatedAt: now,
    };
    session.run = run;
    if (kind === "run") {
      // A new run replaces the one there was to resume, and a resume takes it.
      session.incompleteRun = null;
      session.publish("folder");
    }
    const datasets: RunDataset[] = canvas.datasets.map((dataset) => ({
      datasetId: dataset.id,
      key: dataset.key,
      path: dataset.path,
      sheet: dataset.sheet,
      format: dataset.format,
      name: dataset.name,
      columns: dataset.columns,
    }));
    link.send(
      kind === "run"
        ? { type: "run", runId: run.id, plan, datasets, resume }
        : { type: "estimate", runId: run.id, plan, datasets },
    );
    session.publish("runs");
    return c.json({ run: toRecord(run) }, 201);
  });

  routes.get("/sessions/:sessionId/runs/latest", (c) => {
    const session = found(c);
    if (session instanceof Response) {
      return session;
    }
    return c.json({ run: session.run === null ? null : toRecord(session.run) });
  });

  // A report for another run, or one after the run finished, is taken and ignored.
  routes.post("/sessions/:sessionId/reports", async (c) => {
    if (!(await fromCli(db, c.get("sessionId")))) {
      return c.json({ error: "Only the crosswalk command reports on runs." }, 403);
    }
    const session = found(c);
    if (session instanceof Response) {
      return session;
    }
    const parsed = reportBodySchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return c.json({ error: firstIssue(parsed.error) }, 400);
    }
    const report = parsed.data;
    const run = session.run;
    if (run !== null && run.id === report.runId && !runFinished(run)) {
      session.run = {
        ...run,
        state: report.state,
        step: report.step,
        progress: report.progress ?? null,
        result: report.result,
        error: report.error,
        updatedAt: new Date(),
      };
      session.publish("runs");
    }
    return c.json({ ok: true });
  });

  return routes;
}
