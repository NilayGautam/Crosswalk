import { describe, expect, it } from "vitest";
import {
  AUDIT_PER_GROUP,
  auditedStepsOf,
  auditGroupsFor,
  auditKindsFor,
  auditProblems,
  auditSizes,
  defaultJudge,
  estimateAudit,
  judgeProblem,
  judgeProviders,
  nameMatchesOf,
  rowAuditSizes,
} from "./audit";
import { runResultSchema } from "./folder";
import { findModel, MODEL_REGISTRY } from "./models";
import {
  CLASSIFY_PROMPT_VERSION,
  DEFAULT_AI_MATCH,
  DEFAULT_FUZZY,
  DEFAULT_NAME_MATCH,
  emptyPlan,
  type Plan,
  planSchema,
  RULES_ONLY,
} from "./plan";

const datasets = [
  { id: "cases", name: "cases.csv", columns: ["party"] },
  { id: "firms", name: "firms.csv", columns: ["name", "code"] },
];

const DECIDER = { provider: "openrouter" as const, model: "perplexity/pplx-decider-v1.3:free" };
const HAIKU = { provider: "anthropic" as const, model: "claude-haiku-5-5" };
const OPUS = { provider: "anthropic" as const, model: "claude-opus-5-5" };

/** Cases with a Bring over from firms by a name match that goes as far as `reach`. */
function matching(reach: "rules" | "fuzzy" | "ai", choices?: Plan["runChoices"]): Plan {
  const depth =
    reach === "rules"
      ? RULES_ONLY
      : {
          fuzzy: { ...DEFAULT_FUZZY, matchAt: reach === "ai" ? null : 0.9 },
          ai: reach === "ai" ? DEFAULT_AI_MATCH : null,
        };
  const dataset = (id: string) => ({
    id,
    status: "confirmed" as const,
    createdBy: "user" as const,
    name: null,
    origin: { kind: "dataset" as const, datasetId: id },
    steps: [],
  });
  return {
    ...emptyPlan(),
    cards: [
      {
        ...dataset("cases"),
        steps: [
          {
            id: "b1",
            status: "confirmed",
            createdBy: "user",
            tool: "bring_over",
            far: "firms",
            columns: ["code"],
            pairing: {
              kind: "columns",
              left: "party",
              right: "name",
              rule: {
                kind: "name_match",
                normalize: null,
                confirmWith: null,
                nameMatch: { ...DEFAULT_NAME_MATCH, depth },
                window: null,
              },
            },
            multiple: "first",
            number: 2,
            color: 1,
            restored: [],
          },
        ],
      },
      dataset("firms"),
    ],
    ...(choices === undefined ? {} : { runChoices: choices }),
  };
}

const matcher = (model: { provider: "anthropic" | "openrouter"; model: string } = DECIDER) => ({
  b1: { ...model, columns: [{ columnId: "near:party", send: "value" as const }] },
});

const LABEL = "Bring over 2 from firms.csv onto cases.csv";

describe("which name matches choose an audit", () => {
  it("names each name match with how far it goes and the model that matched", () => {
    expect(nameMatchesOf(matching("ai", { aiSteps: matcher() }), datasets)).toEqual([
      {
        stepId: "b1",
        cardId: "cases",
        label: LABEL,
        tool: "name_match",
        reach: "ai",
        matcher: DECIDER,
        judgeable: true,
      },
    ]);
    expect(nameMatchesOf(matching("fuzzy"), datasets)[0]?.reach).toBe("fuzzy");
    expect(nameMatchesOf(matching("rules"), datasets)[0]?.reach).toBe("rules");
  });

  it("requires a choice for a match with fuzzy or AI decisions, and none for rules alone", () => {
    expect(auditProblems(matching("rules"), datasets)).toEqual([]);
    for (const reach of ["fuzzy", "ai"] as const) {
      expect(auditProblems(matching(reach, { aiSteps: matcher() }), datasets)).toEqual([
        `${LABEL} has no audit chosen. Choose one on the estimate screen, or choose no audit.`,
      ]);
    }
    const none = { aiSteps: {}, audits: { b1: { kind: "none" as const, judge: null, seed: 1 } } };
    expect(auditProblems(matching("fuzzy", none), datasets)).toEqual([]);
  });

  it("offers an AI judge only where an AI step's columns were agreed to", () => {
    expect(auditKindsFor("ai")).toEqual(["deep", "wide", "custom", "by_hand", "none"]);
    expect(auditKindsFor("fuzzy")).toEqual(["by_hand", "none"]);
    const wide = { aiSteps: {}, audits: { b1: { kind: "wide" as const, judge: HAIKU, seed: 1 } } };
    expect(auditProblems(matching("fuzzy", wide), datasets)).toEqual([
      `${LABEL} has no AI step, so no AI judge has columns it was agreed to send. Audit it by hand, or choose no audit.`,
    ]);
  });

  it("reads a plan saved with TypeSafe as its matcher and judge as asking for both again", () => {
    // OpenRouter replaced TypeSafe; a canvas saved before then still opens and asks again.
    const saved = matching("ai", {
      aiSteps: { b1: { provider: "typesafe", model: "jev-latest", columns: [] } },
      audits: {
        b1: { kind: "wide", judge: { provider: "typesafe", model: "jev-latest" }, seed: 7 },
      },
    } as unknown as Plan["runChoices"]);
    const plan = planSchema.parse(saved);
    expect(plan.runChoices?.aiSteps.b1).toEqual({ provider: null, model: null, columns: [] });
    expect(plan.runChoices?.audits?.b1?.judge).toBeNull();
    expect(auditProblems(plan, datasets)).toEqual([
      `${LABEL} has no judge chosen for its audit. Choose one on the estimate screen.`,
    ]);
  });

  it("refuses a judge that is the matcher itself, in plain words", () => {
    const plan = matching("ai", {
      aiSteps: matcher(HAIKU),
      audits: { b1: { kind: "wide", judge: HAIKU, seed: 7 } },
    });
    expect(planSchema.safeParse(plan).success).toBe(true);
    expect(auditProblems(plan, datasets)).toEqual([
      `${LABEL} would be judged by Claude Haiku 5.5, the model that made its matches. A model cannot check its own answers, so choose a different judge.`,
    ]);
    expect(judgeProblem(LABEL, HAIKU, OPUS)).toBeNull();
    expect(judgeProblem(LABEL, HAIKU, null)).toContain("has no judge chosen");
    expect(judgeProblem(LABEL, HAIKU, { provider: "anthropic", model: "made-up" })).toContain(
      "Crosswalk does not offer",
    );
  });

  it("starts each audit with a judge of another model, of another tier when it can", () => {
    expect(defaultJudge("deep", DECIDER)).toEqual(OPUS);
    expect(defaultJudge("wide", DECIDER)).toEqual(HAIKU);
    // The expensive tier is the matcher's own, so another tier comes first.
    expect(defaultJudge("deep", OPUS)).toEqual(HAIKU);
    expect(defaultJudge("wide", HAIKU)).toEqual(OPUS);
    const alone = { ...MODEL_REGISTRY, models: MODEL_REGISTRY.models.slice(0, 1) };
    expect(defaultJudge("wide", DECIDER, alone)).toBeNull();
  });

  it("asks for the judges' keys too", () => {
    const plan = matching("ai", {
      aiSteps: matcher(),
      audits: { b1: { kind: "deep", judge: OPUS, seed: 3 } },
    });
    expect(judgeProviders(plan, datasets)).toEqual(["anthropic"]);
  });
});

describe("what an audit samples and costs", () => {
  const sizes = { ai: 300, rules: 1000, unmatched: 25 };
  const shape = { candidates: 5, identifiers: 1 };

  it("samples fewer groups deeper, and every group wider", () => {
    expect(auditGroupsFor("deep", "ai")).toEqual(["ai", "unmatched"]);
    expect(auditGroupsFor("wide", "ai")).toEqual(["ai", "rules", "unmatched"]);
    expect(auditGroupsFor("by_hand", "fuzzy")).toEqual(["rules", "unmatched"]);
    expect(auditGroupsFor("none", "ai")).toEqual([]);
    const opus = findModel("anthropic", "claude-opus-5-5") ?? null;
    const deep = estimateAudit({ kind: "deep" }, "ai", sizes, opus, shape);
    expect(deep.sampled).toEqual({ ai: AUDIT_PER_GROUP.deep, rules: 0, unmatched: 25 });
    const wide = estimateAudit({ kind: "wide" }, "ai", sizes, opus, shape);
    expect(wide.sampled).toEqual({ ai: 40, rules: 40, unmatched: 25 });
  });

  it("prices one request per sampled row, at a short answer", () => {
    const haiku = findModel("anthropic", "claude-haiku-5-5") ?? null;
    const found = estimateAudit({ kind: "custom", perGroup: 10 }, "ai", sizes, haiku, shape);
    // 400 + 5 x 15 + 6 x 2 x 12 = 619 tokens in, 60 out, for 30 rows.
    expect(found).toEqual({
      sampled: { ai: 10, rules: 10, unmatched: 10 },
      rows: 30,
      requests: 30,
      inputTokens: 30 * 619,
      outputTokens: 30 * 60,
      cost: (30 * 619 * 0.1 + 30 * 60 * 0.5) / 1_000_000,
    });
  });

  it("costs nothing by hand or with none, and says so for an unpriced judge", () => {
    expect(estimateAudit({ kind: "by_hand", perGroup: 5 }, "ai", sizes, null, shape)).toMatchObject(
      { rows: 15, requests: 0, cost: 0 },
    );
    expect(estimateAudit({ kind: "none" }, "ai", sizes, null, shape)).toMatchObject({
      rows: 0,
      cost: 0,
    });
    const decider = findModel("openrouter", "perplexity/pplx-decider-v1.3:free");
    if (decider === undefined) {
      throw new Error("The registry has the Decider.");
    }
    const unpriced = { ...decider, price: { per: "request" as const, perRequest: null } };
    expect(estimateAudit({ kind: "wide" }, "ai", sizes, unpriced, shape).cost).toBeNull();
  });

  it("counts the groups at most from an estimate, which asks the AI nothing", () => {
    const decision = {
      stepId: "b1",
      cardId: "cases",
      bySource: { exact: 5, cleaned: 2, identifier: 1, reviewed: 3, fuzzy: 4, ai: 0, none: 9 },
    };
    const asked = {
      stepId: "b1",
      cardId: "cases",
      provider: "openrouter",
      model: "perplexity/pplx-decider-v1.3:free",
      questions: 6,
      asked: 0,
      cached: 0,
      inputTokens: 0,
      outputTokens: 0,
      cost: null,
      estimated: true,
    };
    expect(auditSizes(decision, asked)).toEqual({ ai: 6, rules: 12, unmatched: 9 });
    expect(auditSizes(undefined)).toEqual({ ai: 0, rules: 0, unmatched: 0 });
  });

  it("reads a result made before audits as having none", () => {
    const parsed = runResultSchema.parse({
      files: [],
      bringOvers: [],
      rowsAfter: [],
      seconds: 1,
      folder: null,
    });
    expect(parsed.audits).toEqual([]);
  });
});

/** Cases with a Classify step on its party column, which may be marked confidential. */
function classifying(choices?: Plan["runChoices"], marked = false): Plan {
  return {
    ...emptyPlan(),
    cards: [
      {
        id: "cases",
        status: "confirmed",
        createdBy: "user",
        name: null,
        origin: { kind: "dataset", datasetId: "cases" },
        steps: [
          {
            id: "c1",
            status: "confirmed",
            createdBy: "user",
            tool: "classify",
            name: "kind",
            categories: ["company", "person"],
            allowUnsure: true,
            allowOther: false,
            columns: ["party"],
            note: "",
            keepDecisions: "run_folder",
            promptVersion: CLASSIFY_PROMPT_VERSION,
          },
        ],
      },
    ],
    marks: marked
      ? [{ id: "m1", status: "confirmed", createdBy: "user", cardId: "cases", columnId: "party" }]
      : [],
    ...(choices === undefined ? {} : { runChoices: choices }),
  };
}

const CLASSIFY_LABEL = "Step 1 on cases.csv (Classify)";

describe("the audit of a Classify or Extract step", () => {
  const chosen = { c1: { ...HAIKU, columns: [{ columnId: "party", send: "value" as const }] } };

  it("is required, like an AI name match's, and offers every audit", () => {
    expect(auditedStepsOf(classifying({ aiSteps: chosen }), datasets)).toEqual([
      {
        stepId: "c1",
        cardId: "cases",
        label: CLASSIFY_LABEL,
        tool: "classify",
        reach: "row",
        matcher: HAIKU,
        judgeable: true,
      },
    ]);
    expect(auditProblems(classifying({ aiSteps: chosen }), datasets)).toEqual([
      `${CLASSIFY_LABEL} has no audit chosen. Choose one on the estimate screen, or choose no audit.`,
    ]);
    expect(auditKindsFor("row")).toEqual(["deep", "wide", "custom", "by_hand", "none"]);
    const judged = {
      aiSteps: chosen,
      audits: { c1: { kind: "wide" as const, judge: OPUS, seed: 3 } },
    };
    expect(auditProblems(classifying(judged), datasets)).toEqual([]);
    expect(judgeProviders(classifying(judged), datasets)).toEqual(["anthropic"]);
    const self = {
      aiSteps: chosen,
      audits: { c1: { kind: "wide" as const, judge: HAIKU, seed: 3 } },
    };
    expect(auditProblems(classifying(self), datasets)).toEqual([
      `${CLASSIFY_LABEL} would be judged by Claude Haiku 5.5, the model that gave its answers. A model cannot check its own answers, so choose a different judge.`,
    ]);
  });

  it("is audited by hand only when it reads a confidential column, whose answers no judge may see", () => {
    const judged = {
      aiSteps: { c1: { ...HAIKU, columns: [{ columnId: "party", send: "tokens" as const }] } },
      audits: { c1: { kind: "deep" as const, judge: OPUS, seed: 3 } },
    };
    expect(auditedStepsOf(classifying(judged, true), datasets)[0]?.judgeable).toBe(false);
    expect(auditProblems(classifying(judged, true), datasets)).toEqual([
      `${CLASSIFY_LABEL} reads a confidential column, so its answers are confidential too and no AI judge may see them. Audit it by hand, or choose no audit.`,
    ]);
    expect(judgeProviders(classifying(judged, true), datasets)).toEqual([]);
    const byHand = {
      ...judged,
      audits: { c1: { kind: "by_hand" as const, judge: null, seed: 3 } },
    };
    expect(auditProblems(classifying(byHand, true), datasets)).toEqual([]);
  });

  it("samples the rows answered and the rows left blank, and prices the judge by the row's columns", () => {
    expect(auditGroupsFor("deep", "row")).toEqual(["ai", "unmatched"]);
    expect(auditGroupsFor("wide", "row")).toEqual(["ai", "unmatched"]);
    const report = {
      stepId: "c1",
      cardId: "cases",
      tool: "classify" as const,
      provider: "anthropic",
      model: "claude-haiku-5-5",
      questions: 80,
      asked: 0,
      cached: 0,
      inputTokens: 0,
      outputTokens: 0,
      cost: null,
      estimated: true,
      rows: 120,
      answered: 0,
      blank: 0,
      nothing: 5,
    };
    expect(rowAuditSizes(report)).toEqual({ ai: 120, rules: 0, unmatched: 120 });
    expect(rowAuditSizes({ ...report, estimated: false, answered: 100, blank: 20 })).toEqual({
      ai: 100,
      rules: 0,
      unmatched: 20,
    });
    const haiku = findModel("anthropic", "claude-haiku-5-5") ?? null;
    const sizes = { ai: 100, rules: 0, unmatched: 20 };
    const found = estimateAudit({ kind: "wide" }, "row", sizes, haiku, {
      columns: 2,
      categories: 3,
    });
    // 350 + 3 x 15 + (2 + 1) x 40 = 515 tokens in, 60 out, for 40 + 20 rows.
    expect(found).toEqual({
      sampled: { ai: 40, rules: 0, unmatched: 20 },
      rows: 60,
      requests: 60,
      inputTokens: 60 * 515,
      outputTokens: 60 * 60,
      cost: (60 * 515 * 0.1 + 60 * 60 * 0.5) / 1_000_000,
    });
  });
});
