"use client";

import type { Pairing, Plan } from "@crosswalk/contract";
import type { MeasureCount } from "@crosswalk/contract/folder";
import { useEffect, useState } from "react";
import { api } from "./api";

export type Measured =
  | { status: "idle" }
  | { status: "measuring" }
  | { status: "done"; counts: MeasureCount[] }
  | { status: "failed"; error: string };

/** How long the options must stay the same before the folder's command is asked. */
export const MEASURE_DELAY_MS = 350;

/**
 * Counts the folder's command measured for each pairing option, on the plan
 * as it is on screen. Only counts come back, never a key or a cell. A change
 * to the options asks again after a short pause; an answer for options that
 * have changed since is dropped. With `cleanings`, the one option is
 * measured under each cleaning instead: match evidence.
 */
export function useMeasure(
  sessionId: string,
  plan: Plan,
  near: string,
  far: string,
  options: Pairing[] | null,
  cleanings = false,
): Measured {
  const [measured, setMeasured] = useState<Measured>({ status: "idle" });
  const key = options === null ? null : JSON.stringify({ near, far, options, cleanings });
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key stands for the options, and the plan is read when they are measured
  useEffect(() => {
    if (key === null || options === null || options.length === 0) {
      setMeasured({ status: "idle" });
      return;
    }
    let current = true;
    setMeasured({ status: "measuring" });
    const timer = setTimeout(() => {
      api
        .measure(sessionId, { plan, near, far, options, ...(cleanings ? { cleanings } : {}) })
        .then(
          (answer) => {
            if (current) {
              setMeasured(
                answer.ok
                  ? { status: "done", counts: answer.counts }
                  : { status: "failed", error: answer.error },
              );
            }
          },
          (error: unknown) => {
            if (current) {
              setMeasured({
                status: "failed",
                error: error instanceof Error ? error.message : "The counts could not be measured.",
              });
            }
          },
        );
    }, MEASURE_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [sessionId, key]);
  return measured;
}
