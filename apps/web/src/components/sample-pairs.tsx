"use client";

import type { Pairing } from "@crosswalk/contract";
import { type PairsAnswer, SAMPLE_PAIRS_DEFAULT } from "@crosswalk/contract/folder";
import { useRef, useState } from "react";
import { api } from "@/lib/api";
import { pairsResult } from "@/lib/pairs";
import { usePlan, useWorkspace } from "@/lib/workspace";
import { Button, Notice, Problem } from "./ui";

type Asked =
  | { status: "idle" }
  | { status: "drawing" }
  | { status: "done"; answer: PairsAnswer }
  | { status: "failed"; error: string };

/**
 * See sample pairs: has the folder's command pair the two cards on the real
 * files, by the rules alone, and open a file of seeded pairs on the person's
 * computer, before any run. Only the file's name and counts come back, and
 * looking never changes the plan. `afterStep` is where on the near card a
 * Bring over pairs, as the pairs request takes it.
 */
export function SamplePairs({
  near,
  far,
  pairing,
  afterStep,
  compact = false,
}: {
  near: string;
  far: string;
  pairing: Pairing | null;
  afterStep?: string | null;
  /** On a card: a small button, and the answer in a line under it. */
  compact?: boolean;
}) {
  const { sessionId } = useWorkspace();
  const plan = usePlan((state) => state.plan);
  const connected = usePlan((state) => state.writable);
  // What was asked about: an answer is shown only while the pairing and the plan are
  // still the ones it was drawn from, so an older file is never taken for this one.
  const inputs = JSON.stringify({ near, far, pairing, afterStep });
  const [drawn, setDrawn] = useState<{ asked: Asked; inputs: string; plan: typeof plan }>({
    asked: { status: "idle" },
    inputs,
    plan,
  });
  const latest = useRef(0);
  const asked: Asked =
    drawn.inputs === inputs && drawn.plan === plan ? drawn.asked : { status: "idle" };

  const draw = () => {
    if (pairing === null) {
      return;
    }
    const request = latest.current + 1;
    latest.current = request;
    const answered = (next: Asked) => {
      if (latest.current === request) {
        setDrawn({ asked: next, inputs, plan });
      }
    };
    answered({ status: "drawing" });
    api
      .pairs(sessionId, {
        plan,
        near,
        far,
        pairing,
        ...(afterStep === undefined ? {} : { afterStep }),
        count: SAMPLE_PAIRS_DEFAULT,
      })
      .then(
        (answer) => answered({ status: "done", answer }),
        (error: unknown) =>
          answered({
            status: "failed",
            error: error instanceof Error ? error.message : "The sample pairs could not be drawn.",
          }),
      );
  };

  const result = asked.status === "done" ? pairsResult(asked.answer) : null;
  const problem =
    asked.status === "failed"
      ? asked.error
      : asked.status === "done" && !asked.answer.ok
        ? asked.answer.error
        : null;
  const disabled = !connected || pairing === null;
  const said =
    problem !== null ? (
      compact ? (
        <p role="alert" className="text-xs text-rubric-deep">
          {problem}
        </p>
      ) : (
        <Problem>{problem}</Problem>
      )
    ) : result !== null ? (
      compact ? (
        <p role="status" className="text-xs">
          {result.short} <span className="font-mono break-all">{result.fileName}</span>.
          {result.advice !== null && ` ${result.advice}`}
        </p>
      ) : (
        <Notice>
          {result.lead} <span className="font-mono font-bold break-all">{result.fileName}</span>{" "}
          {result.tail}
        </Notice>
      )
    ) : null;

  if (compact) {
    return (
      <div className="flex flex-col gap-1">
        <button
          type="button"
          className="nodrag self-start text-xs font-semibold underline underline-offset-2 hover:text-rubric-deep disabled:text-mute disabled:no-underline"
          disabled={disabled || asked.status === "drawing"}
          onClick={draw}
        >
          {asked.status === "drawing" ? "Drawing sample pairs" : "See sample pairs"}
        </button>
        <div aria-live="polite">{said}</div>
      </div>
    );
  }
  return (
    <div className="mt-3 flex flex-col gap-2">
      <div className="flex items-center gap-3">
        <Button
          className="shrink-0 whitespace-nowrap"
          disabled={disabled}
          busy={asked.status === "drawing"}
          busyLabel="Drawing"
          onClick={draw}
        >
          See sample pairs
        </Button>
        <p className="text-xs text-mute">
          Up to {SAMPLE_PAIRS_DEFAULT} pairs drawn at random from your files and opened on your
          computer. Their values stay on your computer, and the plan does not change.
        </p>
      </div>
      <div aria-live="polite">{said}</div>
    </div>
  );
}
