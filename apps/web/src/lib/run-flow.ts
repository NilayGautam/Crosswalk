"use client";

import type { Plan } from "@crosswalk/contract";
import type { RunKind, RunRecord } from "@crosswalk/contract/folder";
import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import type { PlanStore } from "./plan-store";

/** The same value with every object's keys in order, so two equal plans print the same. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sorted);
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, sorted(item)]),
    );
  }
  return value;
}

/** True when two plans say the same thing, whatever order their keys were written in. */
export function samePlan(a: Plan, b: Plan): boolean {
  return a === b || JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
}

/**
 * Why the shown estimate no longer says what writing the files would give, or
 * null while it does. It goes stale when the plan on the canvas is not the
 * one estimated, when a dataset was sent again after the estimate was asked
 * for, since its columns may have changed under the same plan, and when the
 * plan has a reason not to run, such as a formula whose column is gone.
 */
export function staleReason(input: {
  estimated: Plan | null;
  /** When the estimate was asked for. */
  estimatedAt: string;
  plan: Plan;
  reason: string | null;
  datasets: readonly { updatedAt: string }[];
}): string | null {
  const { estimated, estimatedAt, plan, reason, datasets } = input;
  if (estimated === null || !samePlan(estimated, plan)) {
    return "The plan changed after this estimate. Estimate again before writing the files.";
  }
  const asked = Date.parse(estimatedAt);
  if (datasets.some((dataset) => Date.parse(dataset.updatedAt) > asked)) {
    return "A dataset changed after this estimate. Estimate again before writing the files.";
  }
  if (reason !== null) {
    return "The plan cannot run as it is now. Fix it, then estimate again.";
  }
  return null;
}

/** True while the folder's command is working on it. */
export function isGoing(run: RunRecord | null): boolean {
  return run !== null && (run.state === "estimating" || run.state === "running");
}

/** The latest run this window knows of, which run the output pane shows, and which was closed. */
export interface RunView {
  latest: RunRecord | null;
  shownId: string | null;
  /** The run the person went back to the plan from, which is not opened again on its own. */
  closedId: string | null;
}

export const NO_RUN: RunView = { latest: null, shownId: null, closedId: null };

/**
 * The view once the server answers with its latest run. An answer that left
 * before a newer run started, or before the run it names last changed, or
 * that found none yet, never replaces the run this window knows. A run that is going, started here or in another window,
 * is shown as it goes, unless the person went back to the plan from it. A
 * window showing the latest run follows a newer one, going or finished.
 */
export function withLatest(view: RunView, run: RunRecord | null): RunView {
  const known = view.latest;
  if (
    run === null ||
    (known !== null && known.id !== run.id && known.createdAt > run.createdAt) ||
    (known !== null && known.id === run.id && known.updatedAt > run.updatedAt) ||
    // A run that ended stays ended, even for a slower answer stamped in the same millisecond.
    (known !== null && known.id === run.id && !isGoing(known) && isGoing(run))
  ) {
    return view;
  }
  // A window showing the latest run follows the next one even when it already
  // finished, as a quick estimate from another window can before this one hears.
  const following = known !== null && view.shownId === known.id;
  const opens = (isGoing(run) || following) && run.id !== view.closedId;
  return { ...view, latest: run, shownId: opens ? run.id : view.shownId };
}

/**
 * The view once the command says it is stopping and sends the run as it left it. Unlike an
 * ordinary answer it is shown even by a window that never saw the run start, because no later
 * answer will come; only a run the person already closed stays closed.
 */
export function withEnded(view: RunView, run: RunRecord): RunView {
  const known = view.latest;
  if (known !== null && known.id !== run.id && known.createdAt > run.createdAt) {
    return view;
  }
  const settled = withLatest(view, run);
  const latest = settled.latest ?? run;
  return { ...settled, latest, shownId: run.id === view.closedId ? settled.shownId : run.id };
}

/**
 * The view once the command answers a start: the new run opens, unless it is a run the person
 * already closed, as when its stop was streamed and dismissed before this answer came.
 */
export function withStarted(view: RunView, run: RunRecord): RunView {
  const next = withLatest(view, run);
  if (view.closedId === run.id) {
    return next;
  }
  return {
    ...next,
    shownId: next.latest?.id === run.id ? run.id : next.shownId,
    closedId: null,
  };
}

/** The view once the person goes back to the plan: the shown run stays closed as it goes on. */
export function closed(view: RunView): RunView {
  return { ...view, shownId: null, closedId: view.shownId ?? view.closedId };
}

export interface RunFlow {
  /** The estimate or run the output pane shows, or null while it shows the plan. */
  shown: RunRecord | null;
  /** The plan the shown estimate was made from, whichever window asked for it, or null. */
  estimated: Plan | null;
  /** True while a request to start is on its way, or the latest estimate or run is going. */
  going: boolean;
  /** Which request to start is on its way. */
  starting: RunKind | null;
  /** Why the last estimate or run could not start, in the server's words. */
  problem: string | null;
  /** Asks for an estimate of the plan as it is now. */
  estimate: () => void;
  /** Writes the files from the plan that was estimated. */
  write: () => void;
  /** Goes back to the plan. */
  close: () => void;
  /** The run the canvas can resume, as its folder in the canvas's runs, or null. */
  incompleteRun: string | null;
  /** Resumes that run with the plan as it is now, reusing what it worked out. */
  resume: () => void;
}

/**
 * The estimate and run of a canvas's plan, as the output pane shows them.
 * The server tells an open canvas when the canvas's command reports, and
 * `signal` counts those messages; each one reads the latest run again. When the
 * command is stopping it sends the final record of the run that was active, as `ended`
 * (none when idle), since nothing is left to ask afterward.
 * `offered` is the run the canvas's folder can resume, as the session says.
 */
export function useRunFlow(
  sessionId: string,
  signal: number,
  store: PlanStore,
  offered: string | null,
  ended: RunRecord | null = null,
): RunFlow {
  const [view, setView] = useState<RunView>(NO_RUN);
  const [starting, setStarting] = useState<RunKind | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [incompleteRun, setIncompleteRun] = useState<string | null>(offered);

  useEffect(() => {
    setIncompleteRun(offered);
  }, [offered]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: each signal is a reason to read the latest run again
  useEffect(() => {
    let current = true;
    api
      .latestRun(sessionId)
      .then((run) => {
        if (current) {
          setView((known) => withLatest(known, run));
        }
      })
      .catch(() => {
        // The next signal tries again; a session that is gone is reported by the page.
      });
    return () => {
      current = false;
    };
  }, [sessionId, signal]);

  useEffect(() => {
    if (ended !== null) {
      setView((known) => withEnded(known, ended));
    }
  }, [ended]);

  const start = useCallback(
    async (kind: RunKind, plan: Plan, resume: string | null = null) => {
      setStarting(kind);
      setProblem(null);
      try {
        const run = await api.startRun(sessionId, kind, plan, resume);
        if (kind === "run") {
          setIncompleteRun(null);
        }
        setView((known) => withStarted(known, run));
      } catch (error) {
        setProblem(error instanceof Error ? error.message : "Something went wrong. Try again.");
      } finally {
        setStarting(null);
      }
    },
    [sessionId],
  );

  const { latest, shownId } = view;
  const shown = latest !== null && latest.id === shownId ? latest : null;
  // The server keeps the plan each run was asked about, so an estimate another
  // window asked for can be checked against the canvas and written as well.
  const estimated = shown?.kind === "estimate" ? shown.plan : null;
  return {
    shown,
    estimated,
    going: starting !== null || isGoing(latest),
    starting,
    problem,
    estimate: () => void start("estimate", store.getState().plan),
    write: () => {
      if (estimated !== null) {
        void start("run", estimated);
      }
    },
    close: () => {
      setView(closed);
      setProblem(null);
    },
    incompleteRun,
    resume: () => {
      if (incompleteRun !== null) {
        void start("run", store.getState().plan, incompleteRun);
      }
    },
  };
}
