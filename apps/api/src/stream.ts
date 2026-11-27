import type { Context } from "hono";
import { streamSSE } from "hono/streaming";

const HEARTBEAT_MS = 20_000;

export interface StreamEvent {
  event: string;
  data: string;
}

/** The writing end of a held stream. */
export interface EventSink {
  /** Queues an event. An event already waiting with the same name and data is not queued twice. */
  send: (event: StreamEvent) => void;
  /** Ends the stream once every queued event is written. */
  close: () => void;
}

/**
 * Holds a server-sent event stream open until the client leaves or the sink
 * is closed. The stream starts with a `ready` event and sends a `ping` when it
 * has been quiet, so neither end mistakes a quiet stream for a dead one.
 * `attach` is called as the stream opens and returns what to do when it ends.
 */
export function holdStream(c: Context, attach: (sink: EventSink) => () => void): Response {
  c.header("Cache-Control", "no-cache, no-transform");
  c.header("X-Accel-Buffering", "no");
  return streamSSE(c, async (stream) => {
    const queue: StreamEvent[] = [];
    let open = true;
    let closing = false;
    let wake: (() => void) | undefined;
    const sink: EventSink = {
      send: (event) => {
        const waiting = queue.some(
          (item) => item.event === event.event && item.data === event.data,
        );
        if (closing || waiting) {
          return;
        }
        queue.push(event);
        wake?.();
      },
      close: () => {
        closing = true;
        wake?.();
      },
    };
    stream.onAbort(() => {
      open = false;
      wake?.();
    });
    const detach = attach(sink);
    try {
      await stream.writeSSE({ event: "ready", data: "" });
      while (open) {
        const next = queue.shift();
        if (next !== undefined) {
          await stream.writeSSE(next);
          continue;
        }
        if (closing) {
          break;
        }
        const timedOut = await new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => resolve(true), HEARTBEAT_MS);
          wake = () => {
            clearTimeout(timer);
            resolve(false);
          };
        });
        wake = undefined;
        if (timedOut && open) {
          await stream.writeSSE({ event: "ping", data: "" });
        }
      }
    } finally {
      detach();
    }
  });
}
