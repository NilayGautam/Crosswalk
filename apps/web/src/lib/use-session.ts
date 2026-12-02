"use client";

import type { RunRecord, SessionView } from "@crosswalk/contract/folder";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api, at } from "./api";

export type SessionState =
  | { status: "loading" }
  | { status: "ready"; view: SessionView }
  /** The server holds no such session: its command stopped long enough ago, or the server restarted. */
  | { status: "gone" }
  | { status: "error"; message: string };

/**
 * How many times the server has said each part of the session changed. A
 * reconnection counts for all of them, since anything may have changed while
 * the stream was down.
 */
export interface SessionSignals {
  /** What the canvas holds, or whether it is named and sent yet. */
  session: number;
  plan: number;
  chat: number;
  /** Whether the canvas's command is connected, and the run it offers to resume. */
  folder: number;
  /** Its latest estimate or run. */
  runs: number;
}

export interface LiveSession {
  state: SessionState;
  /** True while this tab is connected to the server and is told what changes. */
  live: boolean;
  reload: () => Promise<void>;
  signals: SessionSignals;
  /** The latest run as the command left it, once it says it is stopping; the page may be gone after. */
  ended: RunRecord | null;
}

const NO_SIGNALS: SessionSignals = { session: 0, plan: 0, chat: 0, folder: 0, runs: 0 };

/** How often a tab whose session is gone looks for it again, so it comes back when the command does. */
export const LOOK_AGAIN_MS = 3000;

/**
 * A live session, kept current over the tab's one event stream. The server
 * says what changed, and the session is read again. When the session is
 * gone, the tab keeps looking for it, and opens it again once the command
 * opens it again with the same id.
 */
export function useLiveSession(sessionId: string | null): LiveSession {
  const [state, setState] = useState<SessionState>({ status: "loading" });
  const [live, setLive] = useState(false);
  const [signals, setSignals] = useState<SessionSignals>(NO_SIGNALS);
  const [ended, setEnded] = useState<RunRecord | null>(null);
  // Bumped to open the event stream again once a session that was gone is back.
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(0);

  const reload = useCallback(async () => {
    if (sessionId === null) {
      return;
    }
    const request = latest.current + 1;
    latest.current = request;
    try {
      const view = await api.session(sessionId);
      // A slower, older answer must not replace a newer one.
      if (latest.current === request) {
        setState({ status: "ready", view });
      }
    } catch (error) {
      if (latest.current !== request) {
        return;
      }
      if (error instanceof ApiError && error.status === 404) {
        setState({ status: "gone" });
      } else if (!(error instanceof ApiError && error.status === 401)) {
        setState({
          status: "error",
          message: error instanceof Error ? error.message : "Something went wrong.",
        });
      }
    }
  }, [sessionId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: each attempt opens the stream again
  useEffect(() => {
    if (sessionId === null) {
      return;
    }
    void reload();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const source = new EventSource(at(sessionId, "/events"));
    const bump = (...names: (keyof SessionSignals)[]) =>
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
      bump("session", "plan", "chat", "folder", "runs");
      void reload();
    });
    for (const name of ["session", "folder"] as const) {
      source.addEventListener(name, () => {
        bump(name);
        void reload();
      });
    }
    for (const name of ["plan", "chat", "runs"] as const) {
      source.addEventListener(name, () => bump(name));
    }
    source.addEventListener("ended", (event) => {
      try {
        const body = JSON.parse((event as MessageEvent<string>).data) as { run: RunRecord | null };
        setEnded(body.run);
      } catch {
        // Nothing usable was sent; the run is read again when the command is back.
      }
    });
    source.addEventListener("error", () => {
      setLive(false);
      if (source.readyState !== EventSource.CLOSED) {
        return;
      }
      // The stream is refused once the session is gone. Look for it again until it is back.
      const look = async () => {
        try {
          await api.session(sessionId);
          if (!stopped) {
            setAttempt((count) => count + 1);
          }
        } catch {
          if (stopped) {
            return;
          }
          setState((current) => (current.status === "gone" ? current : { status: "gone" }));
          timer = setTimeout(() => void look(), LOOK_AGAIN_MS);
        }
      };
      void look();
    });
    return () => {
      stopped = true;
      source.close();
      if (timer !== null) {
        clearTimeout(timer);
      }
      setLive(false);
    };
  }, [sessionId, reload, attempt]);

  return { state, live, reload, signals, ended };
}
