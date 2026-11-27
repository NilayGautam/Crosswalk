import { emptyPlan, type Plan } from "@crosswalk/contract";
import type { RunRecord } from "@crosswalk/contract/folder";
import { describe, expect, it } from "vitest";
import { isGoing, samePlan, withLatest } from "./run-flow";

describe("samePlan", () => {
  it("compares what a plan says, not the order its keys were written in", () => {
    const a = emptyPlan();
    const b = JSON.parse(
      JSON.stringify({ output: a.output, matches: a.matches, version: a.version }),
    ) as Plan;
    expect(samePlan(a, b)).toBe(true);
    expect(samePlan(a, { ...b, output: { ...b.output, fileName: "other" } })).toBe(false);
  });
});

describe("isGoing", () => {
  it("is true only while the folder's command is working", () => {
    const run = (state: RunRecord["state"]): RunRecord => ({
      id: "r",
      kind: "estimate",
      state,
      step: "",
      result: null,
      error: null,
      plan: emptyPlan(),
      createdAt: "",
      updatedAt: "",
    });
    expect(isGoing(null)).toBe(false);
    expect(
      ["estimating", "estimated", "running", "succeeded", "failed"].map((state) =>
        isGoing(run(state as RunRecord["state"])),
      ),
    ).toEqual([true, false, true, false, false]);
  });
});

describe("withLatest", () => {
  const run = (id: string, state: RunRecord["state"], createdAt: string): RunRecord => ({
    id,
    kind: "estimate",
    state,
    step: "",
    result: null,
    error: null,
    plan: emptyPlan(),
    createdAt,
    updatedAt: createdAt,
  });
  const first = run("first", "estimated", "2026-11-27T10:00:00.000Z");
  const second = run("second", "estimating", "2026-11-27T10:05:00.000Z");

  it("shows a newer run another window started, in place of the one shown", () => {
    expect(withLatest({ latest: first, shownId: "first" }, second)).toEqual({
      latest: second,
      shownId: "second",
    });
  });

  it("keeps a run this window started when a slower answer finds none or an older one", () => {
    const view = { latest: second, shownId: "second" };
    expect(withLatest(view, null)).toBe(view);
    expect(withLatest(view, first)).toBe(view);
  });

  it("follows the shown run as it finishes, and leaves a finished one closed", () => {
    const done = { ...second, state: "estimated" as const };
    expect(withLatest({ latest: second, shownId: "second" }, done)).toEqual({
      latest: done,
      shownId: "second",
    });
    expect(withLatest({ latest: first, shownId: null }, done)).toEqual({
      latest: done,
      shownId: null,
    });
  });
});
