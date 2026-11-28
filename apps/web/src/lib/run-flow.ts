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
 * Why the shown estimate no longer says what writing the file would give, or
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
    return "The plan changed after this estimate. Estimate again before writing the file.";
  }
  const asked = Date.parse(estimatedAt);
  if (datasets.some((dataset) => Date.parse(dataset.updatedAt) > asked)) {
    return "A dataset changed after this estimate. Estimate again before writing the file.";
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

/** The latest run this window knows of, which run the output area shows, and which was closed. */
export interface RunView {
  latest: RunRecord | null;
  shownId: string | null;
  /** The run the person went back to the plan from, which is not opened again on its own. */
  closedId: string | null;
}

export const NO_RUN: RunView = { latest: null, shownId: null, closedId: null };

/**
 * The view once the server answers with its latest run. An answer that left
 * before a newer run started, or that found none yet, never replaces the run
 * this window knows. A run that is going, started here or in another window,
 * is shown as it goes, unless the person went back to the plan from it.
 */
export function withLatest(view: RunView, run: RunRecord | null): RunView {
  const known = view.latest;
  if (run === null || (known !== null && known.id !== run.id && known.createdAt > run.createdAt)) {
    return view;
  }
  const opens = isGoing(run) && run.id !== view.closedId;
  return { ...view, latest: run, shownId: opens ? run.id : view.shownId };
}

/** The view once the person goes back to the plan: the shown run stays closed as it goes on. */
export function closed(view: RunView): RunView {
  return { ...view, shownId: null, closedId: view.shownId ?? view.closedId };
}

export interface RunFlow {
  /** The estimate or run the output area shows, or null while it shows the plan. */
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
  /** Writes the file from the plan that was estimated. */
  write: () => void;
  /** Goes back to the plan. */
  close: () => void;
  /** The run the connected folder can resume, as its folder in crosswalk_out, or null. */
  incompleteRun: string | null;
  /** Resumes that run with the plan as it is now, reusing what it worked out. */
  resume: () => void;
}

/**
 * The estimate and run of a project's plan, as the output area shows them.
 * The server tells an open canvas when the folder's command reports, and
 * `signal` counts those messages; each one reads the latest run again.
 */
export function useRunFlow(
  projectId: string,
  signal: number,
  store: PlanStore,
  folderSignal: number,
): RunFlow {
  const [view, setView] = useState<RunView>(NO_RUN);
  const [starting, setStarting] = useState<RunKind | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [incompleteRun, setIncompleteRun] = useState<string | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: each folder signal is a reason to read the folder again
  useEffect(() => {
    let current = true;
    api
      .projectFolder(projectId)
      .then((folder) => {
        if (current) {
          setIncompleteRun(folder.incompleteRun);
        }
      })
      .catch(() => {
        // The next signal tries again; a project that is gone is reported by the canvas.
      });
    return () => {
      current = false;
    };
  }, [projectId, folderSignal]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: each signal is a reason to read the latest run again
  useEffect(() => {
    let current = true;
    api
      .latestRun(projectId)
      .then((run) => {
        if (current) {
          setView((known) => withLatest(known, run));
        }
      })
      .catch(() => {
        // The next signal tries again; a project that is gone is reported by the canvas.
      });
    return () => {
      current = false;
    };
  }, [projectId, signal]);

  const start = useCallback(
    async (kind: RunKind, plan: Plan, resume: string | null = null) => {
      setStarting(kind);
      setProblem(null);
      try {
        const run = await api.startRun(projectId, kind, plan, resume);
        if (kind === "run") {
          setIncompleteRun(null);
        }
        setView({ latest: run, shownId: run.id, closedId: null });
      } catch (error) {
        setProblem(error instanceof Error ? error.message : "Something went wrong. Try again.");
      } finally {
        setStarting(null);
      }
    },
    [projectId],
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
