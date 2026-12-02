import { defaultRule, emptyPlan, type Link, type Plan } from "@crosswalk/contract";

import type { RunRecord } from "@crosswalk/contract/folder";
import { describe, expect, it } from "vitest";
import {
  closed,
  isGoing,
  NO_RUN,
  samePlan,
  staleReason,
  withEnded,
  withLatest,
  withStarted,
} from "./run-flow";

const LINK: Link = {
  id: "l1",
  status: "confirmed",
  createdBy: "user",
  number: 1,
  color: 0,
  left: { cardId: "a", columnId: "x" },
  right: { cardId: "b", columnId: "x" },
  rule: defaultRule("exact"),
  note: "",
};

describe("samePlan", () => {
  it("compares what a plan says, not the order its keys were written in", () => {
    const a = emptyPlan();
    const b = JSON.parse(
      JSON.stringify({
        outputs: a.outputs,
        marks: a.marks,
        links: a.links,
        cards: a.cards,
        version: a.version,
      }),
    ) as Plan;
    expect(samePlan(a, b)).toBe(true);
    expect(samePlan(a, { ...b, links: [...b.links, LINK] })).toBe(false);
  });
});

describe("isGoing", () => {
  it("is true only while the folder's command is working", () => {
    const run = (state: RunRecord["state"]): RunRecord => ({
      id: "r",
      kind: "estimate",
      state,
      step: "",
      progress: null,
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
    progress: null,
    result: null,
    error: null,
    plan: emptyPlan(),
    createdAt,
    updatedAt: createdAt,
  });
  const first = run("first", "estimated", "2026-11-27T10:00:00.000Z");
  const second = run("second", "estimating", "2026-11-27T10:05:00.000Z");

  it("shows a newer run another window started, in place of the one shown", () => {
    expect(withLatest({ ...NO_RUN, latest: first, shownId: "first" }, second)).toEqual({
      ...NO_RUN,
      latest: second,
      shownId: "second",
    });
  });

  it("follows a newer run that already finished from the one shown, but not from the plan", () => {
    const done = { ...second, state: "estimated" as const };
    expect(withLatest({ ...NO_RUN, latest: first, shownId: "first" }, done).shownId).toBe("second");
    expect(withLatest({ ...NO_RUN, latest: null, shownId: null }, done).shownId).toBeNull();
  });

  it("keeps a run this window started when a slower answer finds none or an older one", () => {
    const view = { ...NO_RUN, latest: second, shownId: "second" };
    expect(withLatest(view, null)).toBe(view);
    expect(withLatest(view, first)).toBe(view);
  });

  it("keeps the run's later state when an answer from before it changed comes last", () => {
    const done = { ...second, state: "estimated" as const, updatedAt: "2026-11-27T10:06:00.000Z" };
    const view = { ...NO_RUN, latest: done, shownId: "second" };
    expect(withLatest(view, second)).toBe(view);
  });

  it("leaves a run closed while it goes on, once the person went back to the plan", () => {
    const view = closed({ ...NO_RUN, latest: second, shownId: "second" });
    expect(view.shownId).toBeNull();
    const progressed = { ...second, step: "Reading cases.csv" };
    expect(withLatest(view, progressed).shownId).toBeNull();
    expect(withLatest(view, { ...progressed, state: "estimated" }).shownId).toBeNull();

    // A newer run, from this window or another, opens as it starts.
    const third = run("third", "running", "2026-11-27T10:09:00.000Z");
    expect(withLatest(view, third).shownId).toBe("third");
  });

  it("follows the shown run as it finishes, and leaves a finished one closed", () => {
    const done = { ...second, state: "estimated" as const };
    expect(withLatest({ ...NO_RUN, latest: second, shownId: "second" }, done)).toEqual({
      ...NO_RUN,
      latest: done,
      shownId: "second",
    });
    expect(withLatest({ ...NO_RUN, latest: first, shownId: null }, done)).toEqual({
      ...NO_RUN,
      latest: done,
      shownId: null,
    });
  });
});

describe("staleReason", () => {
  const plan = emptyPlan();
  const estimate = {
    estimated: plan,
    estimatedAt: "2026-11-20T10:00:00.000Z",
    plan: structuredClone(plan),
    reason: null,
    datasets: [{ updatedAt: "2026-11-20T09:00:00.000Z" }],
  };

  it("is null while the estimate still describes the plan and its datasets", () => {
    expect(staleReason(estimate)).toBeNull();
  });

  it("names a plan that changed after the estimate", () => {
    const changed = { ...plan, links: [LINK] };
    expect(staleReason({ ...estimate, plan: changed })).toBe(
      "The plan changed after this estimate. Estimate again before writing the files.",
    );
    expect(staleReason({ ...estimate, estimated: null })).not.toBeNull();
  });

  it("names a dataset the folder sent again after the estimate, though the plan is the same", () => {
    const datasets = [...estimate.datasets, { updatedAt: "2026-11-20T10:00:01.000Z" }];
    expect(staleReason({ ...estimate, datasets })).toBe(
      "A dataset changed after this estimate. Estimate again before writing the files.",
    );
  });

  it("names a plan that can no longer run, such as a formula whose column is gone", () => {
    expect(staleReason({ ...estimate, reason: "Fix the problem above first." })).toBe(
      "The plan cannot run as it is now. Fix it, then estimate again.",
    );
  });
});

describe("withEnded", () => {
  const base: RunRecord = {
    id: "r1",
    kind: "run",
    state: "running",
    step: "",
    progress: null,
    result: null,
    error: null,
    plan: emptyPlan(),
    createdAt: "2026-11-27T10:00:00.000Z",
    updatedAt: "2026-11-27T10:00:00.000Z",
  };
  const stopped: RunRecord = { ...base, state: "failed", error: "Stopped." };

  it("shows the stopped run in a window that never saw it start", () => {
    expect(withEnded(NO_RUN, stopped)).toEqual({ ...NO_RUN, latest: stopped, shownId: "r1" });
  });

  it("is not undone by a slower answer for the same run in the same millisecond", () => {
    const view = withEnded({ ...NO_RUN, latest: base, shownId: "r1" }, stopped);
    expect(withLatest(view, base)).toBe(view);
    expect(view.latest?.state).toBe("failed");
  });

  it("leaves a run the person closed closed", () => {
    const closedView = { ...NO_RUN, latest: base, shownId: null, closedId: "r1" };
    expect(withEnded(closedView, stopped).shownId).toBeNull();
  });

  it("leaves a newer run alone", () => {
    const newer = { ...base, id: "r2", createdAt: "2026-11-27T10:05:00.000Z" };
    const view = { ...NO_RUN, latest: newer, shownId: "r2" };
    expect(withEnded(view, stopped)).toBe(view);
  });
});

describe("withStarted", () => {
  const started: RunRecord = {
    id: "r1",
    kind: "run",
    state: "running",
    step: "",
    progress: null,
    result: null,
    error: null,
    plan: emptyPlan(),
    createdAt: "2026-11-27T10:00:00.000Z",
    updatedAt: "2026-11-27T10:00:00.000Z",
  };

  it("opens a run just started when the finished record came first by the latest-run read", () => {
    const finished = { ...started, state: "estimated" as const };
    const read = withLatest(NO_RUN, finished);
    expect(read.shownId).toBeNull();
    const view = withStarted(read, started);
    expect(view.latest?.state).toBe("estimated");
    expect(view.shownId).toBe("r1");
  });

  it("does not reopen a streamed stop the person dismissed before the start answer came", () => {
    const stopped = { ...started, state: "failed" as const, error: "Stopped." };
    const dismissed = closed(withEnded(NO_RUN, stopped));
    const view = withStarted(dismissed, started);
    expect(view.shownId).toBeNull();
    expect(view.closedId).toBe("r1");
    expect(view.latest?.state).toBe("failed");
  });
});
