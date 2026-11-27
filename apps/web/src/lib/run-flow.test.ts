import { emptyPlan, type Plan } from "@crosswalk/contract";
import type { RunRecord } from "@crosswalk/contract/folder";
import { describe, expect, it } from "vitest";
import { isGoing, samePlan } from "./run-flow";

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
