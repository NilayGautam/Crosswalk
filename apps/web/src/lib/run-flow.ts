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

/** True while the folder's command is working on it. */
export function isGoing(run: RunRecord | null): boolean {
  return run !== null && (run.state === "estimating" || run.state === "running");
}

/** The latest run this window knows of, and which run the output area shows. */
export interface RunView {
  latest: RunRecord | null;
  shownId: string | null;
}

/**
 * The view once the server answers with its latest run. An answer that left
 * before a newer run started, or that found none yet, never replaces the run
 * this window knows. A run that is going, started here or in another window,
 * is shown as it goes.
 */
export function withLatest(view: RunView, run: RunRecord | null): RunView {
  const known = view.latest;
  if (run === null || (known !== null && known.id !== run.id && known.createdAt > run.createdAt)) {
    return view;
  }
  return { latest: run, shownId: isGoing(run) ? run.id : view.shownId };
}

export interface RunFlow {
  /** The estimate or run the output area shows, or null while it shows the plan. */
  shown: RunRecord | null;
  /** The plan the shown estimate was made from, or null when this window did not ask for it. */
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
}

/**
 * The estimate and run of a project's plan, as the output area shows them.
 * The server tells an open canvas when the folder's command reports, and
 * `signal` counts those messages; each one reads the latest run again.
 */
export function useRunFlow(projectId: string, signal: number, store: PlanStore): RunFlow {
  const [view, setView] = useState<RunView>({ latest: null, shownId: null });
  // The estimate this window asked for, with the plan it was asked about.
  const [asked, setAsked] = useState<{ runId: string; plan: Plan } | null>(null);
  const [starting, setStarting] = useState<RunKind | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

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
    async (kind: RunKind, plan: Plan) => {
      setStarting(kind);
      setProblem(null);
      try {
        const run = await api.startRun(projectId, kind, plan);
        if (kind === "estimate") {
          setAsked({ runId: run.id, plan });
        }
        setView({ latest: run, shownId: run.id });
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
  const estimated = shown !== null && asked?.runId === shown.id ? asked.plan : null;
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
      setView((known) => ({ ...known, shownId: null }));
      setProblem(null);
    },
  };
}
