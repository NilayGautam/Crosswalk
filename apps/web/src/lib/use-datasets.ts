"use client";

import type { Dataset } from "@crosswalk/contract";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api } from "./api";

export type DatasetsState =
  | { status: "loading" }
  | { status: "ready"; datasets: Dataset[] }
  | { status: "missing" }
  | { status: "error"; message: string };

/**
 * How many times the server has said each part of the project changed. A
 * reconnection counts for all of them, since anything may have changed while
 * the stream was down.
 */
export interface ProjectSignals {
  /** Its datasets or its plan. */
  datasets: number;
  /** Whether its folder's command is connected. */
  folder: number;
  /** Its latest estimate or run. */
  runs: number;
}

export interface LiveDatasets {
  state: DatasetsState;
  /** True while the canvas is connected and will show new datasets on its own. */
  live: boolean;
  reload: () => Promise<void>;
  signals: ProjectSignals;
}

const NO_SIGNALS: ProjectSignals = { datasets: 0, folder: 0, runs: 0 };

/**
 * The datasets of a project, kept current, over the canvas's one event
 * stream. The server tells an open canvas when the command line tool has sent
 * something, and the list is fetched again. The same stream's other signals
 * are passed on for the parts of the canvas that read the folder and the runs.
 */
export function useLiveDatasets(projectId: string | null): LiveDatasets {
  const [state, setState] = useState<DatasetsState>({ status: "loading" });
  const [live, setLive] = useState(false);
  const [signals, setSignals] = useState<ProjectSignals>(NO_SIGNALS);
  const latest = useRef(0);

  const reload = useCallback(async () => {
    if (projectId === null) {
      return;
    }
    const request = latest.current + 1;
    latest.current = request;
    try {
      const datasets = await api.datasets(projectId);
      // A slower, older answer must not replace a newer one.
      if (latest.current === request) {
        setState({ status: "ready", datasets });
      }
    } catch (error) {
      if (latest.current !== request) {
        return;
      }
      if (error instanceof ApiError && error.status === 404) {
        setState({ status: "missing" });
      } else if (!(error instanceof ApiError && error.status === 401)) {
        setState({
          status: "error",
          message: error instanceof Error ? error.message : "Something went wrong.",
        });
      }
    }
  }, [projectId]);

  useEffect(() => {
    if (projectId === null) {
      return;
    }
    void reload();
    const source = new EventSource(`/api/projects/${projectId}/events`);
    const bump = (...names: (keyof ProjectSignals)[]) =>
      setSignals((current) => {
        const next = { ...current };
        for (const name of names) {
          next[name] += 1;
        }
        return next;
      });
    source.addEventListener("ready", () => {
      setLive(true);
      // Anything sent while the connection was down is picked up here.
      bump("datasets", "folder", "runs");
      void reload();
    });
    source.addEventListener("datasets", () => {
      bump("datasets");
      void reload();
    });
    source.addEventListener("folder", () => bump("folder"));
    source.addEventListener("runs", () => bump("runs"));
    source.addEventListener("error", () => setLive(false));
    return () => {
      source.close();
      setLive(false);
    };
  }, [projectId, reload]);

  return { state, live, reload, signals };
}
