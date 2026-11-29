import { randomUUID } from "node:crypto";
import {
  aiStepsOf,
  type Plan,
  type PlanDataset,
  planProblems,
  proposedCount,
} from "@crosswalk/contract";
import {
  type Command,
  type RunKeys,
  reportBodySchema,
  startRunBodySchema,
} from "@crosswalk/contract/folder";
import { findModel, MODEL_PROVIDER_NAMES, type ModelProvider } from "@crosswalk/contract/models";
import type { Context } from "hono";
import { Hono } from "hono";
import type { KeyStore } from "../ai/keys";
import type { Database } from "../db/client";
import { type AppEnv, firstIssue, readJson } from "../http";
import {
  type LiveSession,
  runDatasets,
  runFinished,
  runIsStale,
  type SessionHub,
  toRecord,
} from "../live";
import { fromCli } from "../sessions";
import { DISCONNECTED, NO_SESSION } from "./sessions";

export interface RunRouteDeps {
  db: Database;
  hub: SessionHub;
  keys: KeyStore;
  /**
   * How a plan is checked before it is estimated or run: the contract's
   * planProblems. A test passes its own to let through an AI step that is
   * still switched off, so the keys it would be handed can be checked.
   */
  checkPlan?: (plan: Plan, datasets: readonly PlanDataset[]) => string[];
}

/**
 * The providers the plan's AI steps use, each once, or the sentence that
 * says why the run cannot start: a step with no model, or one the registry
 * does not offer.
 */
export function providersOf(
  plan: Plan,
  datasets: readonly PlanDataset[],
): { providers: ModelProvider[] } | { error: string } {
  const providers = new Set<ModelProvider>();
  for (const step of aiStepsOf(plan, datasets)) {
    const chosen = plan.runChoices?.aiSteps[step.stepId];
    if (chosen?.provider == null || chosen.model == null) {
      return { error: `${step.label} has no model chosen. Choose one on the estimate screen.` };
    }
    const model = findModel(chosen.provider, chosen.model);
    if (model === undefined) {
      return {
        error: `${step.label} uses a model Crosswalk does not offer. Choose another on the estimate screen.`,
      };
    }
    providers.add(model.provider);
  }
  return { providers: [...providers].sort() };
}

/**
 * The user's keys for exactly these providers, unsealed for one run command,
 * or the sentence that says which key to add. They are never kept: the
 * caller puts them on the command it sends and lets them go.
 */
async function unsealFor(
  keys: KeyStore,
  userId: string,
  providers: readonly ModelProvider[],
): Promise<{ aiKeys: RunKeys } | { error: string }> {
  const aiKeys: RunKeys = {};
  for (const provider of providers) {
    const name = MODEL_PROVIDER_NAMES[provider];
    let credentials: Awaited<ReturnType<KeyStore["get"]>>;
    try {
      credentials = await keys.get(userId, provider);
    } catch {
      return {
        error: `Your ${name} key could not be read. Add it again on the AI keys page, then press Run again.`,
      };
    }
    if (credentials === null) {
      return {
        error: `This run's AI steps use ${name}, and you have no ${name} key. Add one on the AI keys page, then press Run again.`,
      };
    }
    if (provider === "anthropic") {
      aiKeys.anthropic = { apiKey: credentials.apiKey, workspaceId: credentials.workspaceId };
    } else {
      aiKeys.typesafe = { apiKey: credentials.apiKey };
    }
  }
  return { aiKeys };
}

/**
 * Estimates and runs of a session's plan. The command carries them out on
 * the user's machine and reports on them; the server keeps only the latest,
 * in memory, for the canvas to show.
 */
export function runRoutes(deps: RunRouteDeps) {
  const { db, hub, keys } = deps;
  const checkPlan = deps.checkPlan ?? planProblems;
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
    if (session.link === null) {
      return c.json({ error: DISCONNECTED, code: "disconnected" }, 409);
    }
    if (proposedCount(plan) > 0) {
      return c.json({ error: "Accept or reject the dashed suggestions before running." }, 409);
    }
    const planDatasets = canvas.datasets.map((dataset) => ({
      id: dataset.id,
      name: dataset.name,
      columns: dataset.columns.map((column) => column.name),
      confidential: dataset.confidential,
    }));
    // The plan is checked as the canvas checks it, so a column the folder no longer
    // sends is refused here rather than failing in the folder.
    const problems = checkPlan(plan, planDatasets);
    if (problems.length > 0) {
      return c.json({ error: problems.join(" ") }, 409);
    }
    // A run is handed the keys of the providers its AI steps use, unsealed
    // now for this one command and again for every run, resumed or not. An
    // estimate calls no provider, so it is handed none.
    let aiKeys: RunKeys | null = null;
    if (kind === "run") {
      const needed = providersOf(plan, planDatasets);
      if ("error" in needed) {
        return c.json({ error: needed.error }, 409);
      }
      if (needed.providers.length > 0) {
        const unsealed = await unsealFor(keys, c.get("userId"), needed.providers);
        if ("error" in unsealed) {
          return c.json({ error: unsealed.error, code: "ai_key_missing" }, 409);
        }
        aiKeys = unsealed.aiKeys;
      }
    }
    // Nothing below waits, so two requests that arrive together are told apart here.
    const link = session.link;
    if (link === null) {
      return c.json({ error: DISCONNECTED, code: "disconnected" }, 409);
    }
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
    const datasets = runDatasets(canvas);
    // The keys go on this command alone. The session keeps the run without
    // them, and nothing sends this command again.
    const command: Command =
      kind === "run"
        ? {
            type: "run",
            runId: run.id,
            plan,
            datasets,
            resume,
            ...(aiKeys === null ? {} : { aiKeys }),
          }
        : { type: "estimate", runId: run.id, plan, datasets };
    link.send(command);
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
