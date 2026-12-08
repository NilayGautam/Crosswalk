"use client";

import type { RunRecord, SessionView } from "@crosswalk/contract/folder";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api, at } from "./api";
import { OFFLINE } from "./mode";

export type SessionState =
  | { status: "loading" }
  | { status: "ready"; view: SessionView }
  /** The server holds no such session: its command stopped long enough ago, or the server restarted. */
  | { status: "gone" }
  | { status: "error"; message: string };

/**
 * How many times the server has said each part of the session changed. A
 * reconnection counts for all of them, since anything may have changed while
 * the connection was down.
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
/** How long a tab whose socket closed waits before it looks for the session again. */
export const REDIAL_MS = 1000;

/** What a tab is told: the name of a signal, and what it carries, which only `ended` does. */
type Told = (name: string, data: unknown) => void;

/**
 * Listens to a session on the hosted server: one WebSocket, whose messages
 * are `{ event }` as JSON. A socket does not open itself again, so any end
 * is reported as closed. Returns what stops listening.
 */
function listenToSocket(path: string, told: Told, lost: (closed: boolean) => void): () => void {
  const url = new URL(path, window.location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(url);
  let over = false;
  const end = () => {
    if (!over) {
      over = true;
      lost(true);
    }
  };
  socket.addEventListener("message", (event) => {
    try {
      const message = JSON.parse(String(event.data)) as { event?: unknown; data?: unknown };
      if (typeof message.event === "string") {
        told(message.event, message.data);
      }
    } catch {
      // Not one of Crosswalk's messages.
    }
  });
  socket.addEventListener("close", end);
  socket.addEventListener("error", end);
  return () => {
    over = true;
    socket.close();
  };
}

/**
 * Listens to a session on the command's own server, which the Offline page
 * is served by: a server-sent event stream, which opens itself again unless
 * the server refuses it. Returns what stops listening.
 */
function listenToStream(path: string, told: Told, lost: (closed: boolean) => void): () => void {
  const source = new EventSource(path);
  for (const name of ["ready", "session", "folder", "plan", "chat", "runs"]) {
    source.addEventListener(name, () => told(name, undefined));
  }
  source.addEventListener("ended", (event) => {
    try {
      told("ended", JSON.parse((event as MessageEvent<string>).data));
    } catch {
      // Nothing usable was sent; the run is read again when the command is back.
    }
  });
  source.addEventListener("error", () => lost(source.readyState === EventSource.CLOSED));
  return () => source.close();
}

/**
 * A live session, kept current over the tab's one connection. The server
 * says what changed, and the session is read again. When the session is
 * gone, the tab keeps looking for it, and opens it again once the command
 * opens it again with the same id.
 */
export function useLiveSession(sessionId: string | null): LiveSession {
  const [state, setState] = useState<SessionState>({ status: "loading" });
  const [live, setLive] = useState(false);
  const [signals, setSignals] = useState<SessionSignals>(NO_SIGNALS);
  const [ended, setEnded] = useState<RunRecord | null>(null);
  // Bumped to connect again once a session that was gone is back.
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

  // biome-ignore lint/correctness/useExhaustiveDependencies: each attempt connects again
  useEffect(() => {
    if (sessionId === null) {
      return;
    }
    void reload();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const bump = (...names: (keyof SessionSignals)[]) =>
      setSignals((current) => {
        const next = { ...current };
        for (const name of names) {
          next[name] += 1;
        }
        return next;
      });
    const told: Told = (name, data) => {
      if (name === "ready") {
        setLive(true);
        // Anything sent while the connection was down is picked up here.
        bump("session", "plan", "chat", "folder", "runs");
        void reload();
      } else if (name === "session" || name === "folder") {
        bump(name);
        void reload();
      } else if (name === "plan" || name === "chat" || name === "runs") {
        bump(name);
      } else if (name === "ended") {
        setEnded((data as { run?: RunRecord | null } | null)?.run ?? null);
      }
    };
    const lost = (closed: boolean) => {
      setLive(false);
      if (!closed || stopped) {
        return;
      }
      // The connection is refused once the session is gone. Look for it again until it is back.
      const look = async () => {
        try {
          await api.session(sessionId);
          if (!stopped) {
            setAttempt((count) => count + 1);
          }
        } catch (error) {
          if (stopped) {
            return;
          }
          // A socket also closes when the network drops, which does not mean the session is gone.
          if (OFFLINE || (error instanceof ApiError && error.status === 404)) {
            setState((current) => (current.status === "gone" ? current : { status: "gone" }));
          }
          timer = setTimeout(() => void look(), LOOK_AGAIN_MS);
        }
      };
      if (OFFLINE) {
        void look();
      } else {
        timer = setTimeout(() => void look(), REDIAL_MS);
      }
    };
    const path = at(sessionId, "/events");
    const stop = OFFLINE ? listenToStream(path, told, lost) : listenToSocket(path, told, lost);
    return () => {
      stopped = true;
      stop();
      if (timer !== null) {
        clearTimeout(timer);
      }
      setLive(false);
    };
  }, [sessionId, reload, attempt]);

  return { state, live, reload, signals, ended };
}
