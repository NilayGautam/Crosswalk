import { type AuditedStep, emptyPlan } from "@crosswalk/contract";
import type { AuditReport } from "@crosswalk/contract/folder";
import { MODEL_REGISTRY, registryFor } from "@crosswalk/contract/models";
import { describe, expect, it } from "vitest";
import { accuracyLine, auditOptions, choiceFor, groupLines, withAuditChoice } from "./audit";

const DECIDER = { provider: "openrouter" as const, model: "perplexity/pplx-decider-v1.3:free" };
const HAIKU = { provider: "anthropic" as const, model: "claude-haiku-5-5" };

const step: AuditedStep = {
  stepId: "b1",
  cardId: "cases",
  label: "Bring over 1 from firms.csv onto cases.csv",
  tool: "name_match",
  reach: "ai",
  matcher: DECIDER,
  judgeable: true,
};

describe("choosing an audit", () => {
  it("keeps the seed and the other run choices", () => {
    const plan = {
      ...emptyPlan(),
      runChoices: { aiSteps: { b1: { ...DECIDER, columns: [] } } },
    };
    const wide = choiceFor("wide", step, undefined, MODEL_REGISTRY, () => 42);
    expect(wide).toEqual({ kind: "wide", judge: HAIKU, seed: 42 });
    const chosen = withAuditChoice(plan, "b1", wide);
    expect(chosen.runChoices?.aiSteps).toEqual(plan.runChoices.aiSteps);
    const deep = choiceFor("deep", step, wide, MODEL_REGISTRY, () => 7);
    expect(deep.seed).toBe(42);
    // Deep prefers a more expensive judge than wide.
    expect(deep.judge).toEqual({ provider: "anthropic", model: "claude-opus-5-5" });
    // A judge chosen for the same kind is kept while it may judge.
    const sonnet = { provider: "anthropic" as const, model: "claude-sonnet-5-5" };
    expect(choiceFor("wide", step, { ...wide, judge: sonnet }, MODEL_REGISTRY).judge).toEqual(
      sonnet,
    );
    expect(choiceFor("by_hand", step, deep, MODEL_REGISTRY)).toEqual({
      kind: "by_hand",
      judge: null,
      perGroup: 20,
      seed: 42,
    });
  });

  it("never starts with the matcher as the judge, and only among the keyed providers", () => {
    const haikuMatches = { ...step, matcher: HAIKU };
    const kept = choiceFor(
      "wide",
      haikuMatches,
      { kind: "wide", judge: HAIKU, seed: 1 },
      MODEL_REGISTRY,
    );
    expect(kept.judge).not.toEqual(HAIKU);
    const onlyAnthropic = registryFor(["anthropic"]);
    expect(choiceFor("wide", step, undefined, onlyAnthropic, () => 1).judge?.provider).toBe(
      "anthropic",
    );
  });

  it("states each choice's sample and cost, before anything is sent", () => {
    const sizes = { ai: 300, rules: 1000, unmatched: 25 };
    const options = auditOptions(step, sizes, { candidates: 5, identifiers: 1 }, undefined, null);
    expect(options.map((option) => option.label)).toEqual([
      "Deep",
      "Wide",
      "Custom",
      "By hand",
      "No audit",
    ]);
    const [deep, wide, , byHand, none] = options;
    expect(deep?.cost).toBe("At most 125 rows judged by Claude Opus 5.5, about $0.46.");
    expect(wide?.cost).toBe("At most 105 rows judged by Claude Haiku 5.5, less than $0.01.");
    expect(byHand?.cost).toBe("At most 60 rows in the sheet. No AI is asked, so it costs nothing.");
    expect(none?.cost).toBe("Nothing is sampled or sent.");
    const fuzzy = auditOptions(
      { ...step, reach: "rules", matcher: null },
      sizes,
      { candidates: 0, identifiers: 0 },
      undefined,
      null,
    );
    expect(fuzzy.map((option) => option.kind)).toEqual(["by_hand", "none"]);
    expect(fuzzy[1]?.hint).toBe("Rules alone are not audited.");
  });
});

const judged: AuditReport = {
  stepId: "b1",
  cardId: "cases",
  step: "name_match",
  kind: "wide",
  seed: 42,
  judge: HAIKU,
  state: "judged",
  groups: [
    {
      group: "ai",
      size: 900,
      sampled: 80,
      correct: 75,
      wrong: 3,
      unsure: 2,
      accuracy: 75 / 78,
      interval: [0.89, 0.99],
    },
    {
      group: "unmatched",
      size: 100,
      sampled: 40,
      correct: 36,
      wrong: 3,
      unsure: 1,
      accuracy: 36 / 39,
      interval: [0.8, 0.97],
    },
  ],
  notAudited: { reviewed: 4, noCloseName: 0, nothingToRead: 0 },
  correct: 111,
  wrong: 6,
  unsure: 3,
  accuracy: 0.94,
  interval: [0.9, 0.97],
  asked: 120,
  cached: 0,
  cost: 0.01,
  sheet: "b1-wide-42.csv",
  error: null,
};

describe("the accuracy in the output pane", () => {
  it("says the accuracy with its interval, its judge, and its sample, and the unsure left out", () => {
    expect(accuracyLine(judged)).toBe(
      "Accuracy 94% (90 to 97%), judged by Claude Haiku 5.5 on 120 sampled rows. 3 unsure verdicts are left out.",
    );
    expect(accuracyLine({ ...judged, judge: null, kind: "by_hand", unsure: 0 })).toBe(
      "Accuracy 94% (90 to 97%), judged by hand on 120 sampled rows.",
    );
  });

  it("says what is waiting, what stopped, and what was not audited", () => {
    expect(accuracyLine({ ...judged, state: "waiting" })).toMatch(
      /^Waiting for your verdicts on 120 sampled rows\. .*b1-wide-42\.csv.*crosswalk audit/,
    );
    expect(accuracyLine({ ...judged, state: "failed", error: "OpenRouter did not answer." })).toBe(
      "The audit stopped: OpenRouter did not answer.",
    );
    expect(accuracyLine({ ...judged, state: "none", groups: [] })).toBe("Not audited.");
  });

  it("opens to each group's verdicts, and what was not audited", () => {
    const empty = {
      group: "rules" as const,
      size: 0,
      sampled: 0,
      correct: 0,
      wrong: 0,
      unsure: 0,
      accuracy: null,
      interval: null,
    };
    expect(groupLines({ ...judged, groups: [...judged.groups, empty] })).toEqual([
      {
        group: "Matches the AI made",
        line: "80 of 900 rows sampled: 75 correct, 3 wrong, 2 unsure, accuracy 96% (89 to 99%).",
      },
      {
        group: "Rows with no match",
        line: "40 of 100 rows sampled: 36 correct, 3 wrong, 1 unsure, accuracy 92% (80 to 97%).",
      },
      { group: "Reviewed pairs", line: "4 rows, not audited: you already checked them." },
    ]);
  });

  it("names a Classify step's groups, and the rows it had nothing to read in", () => {
    const classified: AuditReport = {
      ...judged,
      stepId: "c1",
      step: "classify",
      notAudited: { reviewed: 0, noCloseName: 0, nothingToRead: 2 },
    };
    expect(groupLines(classified).map((item) => item.group)).toEqual([
      "Rows the AI put in a category",
      "Rows left blank",
      "Nothing to read",
    ]);
    expect(groupLines(classified).at(-1)?.line).toBe(
      "2 rows, not audited: every column the step reads is blank there.",
    );
  });
});

describe("the audit choices of a Classify or Extract step", () => {
  const classify: AuditedStep = {
    stepId: "c1",
    cardId: "cases",
    label: "Step 1 on cases.csv (Classify)",
    tool: "classify",
    reach: "row",
    matcher: HAIKU,
    judgeable: true,
  };
  const sizes = { ai: 300, rules: 0, unmatched: 12 };
  const shape = { columns: 2, categories: 3 };

  it("offers every audit, each costed by the row's columns, and a judge that is not its model", () => {
    const options = auditOptions(classify, sizes, shape, undefined, MODEL_REGISTRY);
    expect(options.map((option) => option.kind)).toEqual([
      "deep",
      "wide",
      "custom",
      "by_hand",
      "none",
    ]);
    expect(options[1]?.hint).toBe(
      "40 rows from those the AI answered and from those it left blank, judged by a cheaper model.",
    );
    // Its model is a cheaper one, so a judge of another tier is preferred.
    expect(options[1]?.cost).toMatch(/^At most 52 rows judged by Claude Opus 5\.5, /);
    expect(choiceFor("wide", classify, undefined, MODEL_REGISTRY, () => 1).judge).toEqual({
      provider: "anthropic",
      model: "claude-opus-5-5",
    });
  });

  it("offers only an audit by hand, or none, when it reads a confidential column", () => {
    const options = auditOptions(
      { ...classify, judgeable: false },
      sizes,
      shape,
      undefined,
      MODEL_REGISTRY,
    );
    expect(options.map((option) => option.kind)).toEqual(["by_hand", "none"]);
  });
});
