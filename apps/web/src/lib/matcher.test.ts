import {
  aiStepsOf,
  DEFAULT_AI_MATCH,
  DEFAULT_FUZZY,
  DEFAULT_NAME_MATCH,
  emptyPlan,
  type Plan,
  planProblems,
  type WrittenMatch,
} from "@crosswalk/contract";
import type { AiMatchReport, MeasureCount } from "@crosswalk/contract/folder";
import {
  findModel,
  MODEL_REGISTRY,
  type RunModel,
  registryFor,
  writerCost,
} from "@crosswalk/contract/models";
import { describe, expect, it } from "vitest";
import { askedLine, sendSteps } from "./ai-send";
import {
  chosenMatcher,
  costLine,
  matcherGroups,
  unmatchedNames,
  withMatcher,
  withWritten,
} from "./matcher";

const datasets = [
  { id: "cases", name: "cases.csv", columns: ["party", "state"] },
  { id: "firms", name: "firms.csv", columns: ["name", "state", "code"] },
];

/** Cases with firms brought over by a name match that ends with an AI step, the party marked or not. */
function matching(marked = false): Plan {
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
                nameMatch: {
                  ...DEFAULT_NAME_MATCH,
                  identifiers: [{ left: "state", right: "state" }],
                  depth: { fuzzy: { ...DEFAULT_FUZZY, matchAt: null }, ai: DEFAULT_AI_MATCH },
                },
                window: null,
              },
            },
            multiple: "first",
            number: 1,
            color: 0,
            restored: [],
          },
        ],
      },
      dataset("firms"),
    ],
    marks: marked
      ? [{ id: "m1", status: "confirmed", createdBy: "user", cardId: "cases", columnId: "party" }]
      : [],
  };
}

const model = (provider: "anthropic" | "openrouter", id: string): RunModel => {
  const found = findModel(provider, id);
  if (found === undefined) {
    throw new Error(id);
  }
  return found;
};

const count = (extra: Partial<MeasureCount>): MeasureCount => ({
  nearRows: 100,
  farRows: 50,
  pairs: 60,
  matchedRows: 60,
  multipleRows: 0,
  unmatchedRows: 40,
  rowsWithAll: 100,
  error: null,
  ...extra,
});

describe("the names an AI name match is asked about", () => {
  it("are the distinct near names with no partner, or the unpaired rows when names were not counted", () => {
    expect(unmatchedNames(count({ nearKeys: 80, matchedKeys: 55 }))).toBe(25);
    expect(unmatchedNames(count({}))).toBe(40);
    expect(unmatchedNames(count({ error: "It could not be measured." }))).toBeNull();
    expect(unmatchedNames(undefined)).toBeNull();
  });
});

describe("the Which matcher? panel", () => {
  const shape = { candidates: 5, identifiers: 1 };

  it("offers System 1 matches and cheaper and more expensive models that explain each decision", () => {
    const groups = matcherGroups(MODEL_REGISTRY, 1000, shape);
    expect(groups.map((group) => group.title)).toEqual([
      "System 1 matches",
      "Cheaper models that explain each decision",
      "More expensive models that explain each decision",
    ]);
    expect(groups.map((group) => group.options.map((option) => option.label))).toEqual([
      ["Perplexity Decider V1.3 (free), OpenRouter"],
      ["Claude Haiku 5.5, Anthropic", "Claude Sonnet 5.5, Anthropic"],
      ["Claude Opus 5.5, Anthropic"],
    ]);
    expect(
      groups.flatMap((group) => group.options).every((option) => option.needsKey === null),
    ).toBe(true);
  });

  it("gives each model its typical requests for this match and its estimated cost", () => {
    const [system1, cheaper] = matcherGroups(MODEL_REGISTRY, 1000, shape);
    // The free Decider allows 50 requests a day, so 1,000 names take 20 days of pressing Run.
    expect(system1?.options[0]?.line).toBe(
      "About 1,000 requests for this match, free; 50 a day, so it takes 20 days of pressing Run.",
    );
    expect(costLine(model("openrouter", "perplexity/pplx-decider-v1.3:free"), 30, shape)).toBe(
      "About 30 requests for this match, free; 50 a day.",
    );
    expect(cheaper?.options[0]?.line).toMatch(
      /^About 1,000 requests for this match, about \$\d+\.\d\d\.$/,
    );
    expect(costLine(model("anthropic", "claude-haiku-5-5"), 3, shape)).toBe(
      "About 3 requests for this match, less than $0.01.",
    );
    expect(costLine(model("anthropic", "claude-haiku-5-5"), 0, shape)).toBe(
      "About 0 requests for this match, about $0.00.",
    );
    expect(costLine(model("anthropic", "claude-opus-5-5"), null, shape)).toBe(
      "Its requests and cost are counted once the match is measured.",
    );
  });

  it("shows a model without a key, saying which key it needs", () => {
    const groups = matcherGroups(registryFor(["anthropic"]), 10, shape);
    expect(groups[0]?.options[0]?.needsKey).toBe(
      "Needs your OpenRouter key, which you can add on the AI keys page.",
    );
    expect(groups[1]?.options[0]?.needsKey).toBeNull();
    // While the keys are read, nothing says a key is missing.
    expect(matcherGroups(null, 10, shape)[0]?.options[0]?.needsKey).toBeNull();
  });
});

describe("choosing the matcher", () => {
  it("writes the run choices of that Bring over, which the estimate screen shows", () => {
    const plan = withMatcher(
      matching(),
      datasets,
      ["b1"],
      model("openrouter", "perplexity/pplx-decider-v1.3:free"),
    );
    expect(plan.runChoices?.aiSteps.b1).toEqual({
      provider: "openrouter",
      model: "perplexity/pplx-decider-v1.3:free",
      columns: [],
    });
    expect(chosenMatcher(plan, "b1")).toEqual({
      provider: "openrouter",
      model: "perplexity/pplx-decider-v1.3:free",
    });
    expect(chosenMatcher(plan, "b2")).toBeNull();
    const [step] = sendSteps(aiStepsOf(plan, datasets), plan.runChoices);
    expect(step?.model).toBe("perplexity/pplx-decider-v1.3:free");
    expect(step?.rows.map((row) => [row.columnId, row.card, row.evidence])).toEqual([
      ["near:party", "cases.csv", false],
      ["far:name", "firms.csv", false],
      ["near:state", "cases.csv", true],
      ["far:state", "firms.csv", true],
    ]);
  });

  it("keeps what each column sends, and changes only the model", () => {
    const once = withMatcher(
      matching(),
      datasets,
      ["b1"],
      model("openrouter", "perplexity/pplx-decider-v1.3:free"),
    );
    const sent = {
      ...once,
      runChoices: {
        aiSteps: {
          b1: {
            provider: "openrouter" as const,
            model: "perplexity/pplx-decider-v1.3:free",
            columns: [{ columnId: "near:party", send: "value" as const }],
          },
        },
      },
    };
    const again = withMatcher(sent, datasets, ["b1"], model("anthropic", "claude-opus-5-5"));
    expect(again.runChoices?.aiSteps.b1).toEqual({
      provider: "anthropic",
      model: "claude-opus-5-5",
      columns: [{ columnId: "near:party", send: "value" }],
    });
  });

  it("starts a confidential name as tokens, so the plan can be estimated", () => {
    const marked = matching(true);
    expect(planProblems(marked, datasets).join(" ")).toContain("which is confidential");
    const chosen = withMatcher(marked, datasets, ["b1"], model("anthropic", "claude-haiku-5-5"));
    expect(chosen.runChoices?.aiSteps.b1?.columns).toEqual([
      { columnId: "near:party", send: "tokens" },
    ]);
    expect(planProblems(chosen, datasets).join(" ")).not.toContain("confidential");
  });
});

describe("what the estimate counted for an AI name match", () => {
  const report: AiMatchReport = {
    stepId: "b1",
    cardId: "cases",
    provider: "anthropic",
    model: "claude-haiku-5-5",
    questions: 1240,
    asked: 0,
    cached: 0,
    inputTokens: 0,
    outputTokens: 0,
    cost: 0.4321,
    estimated: true,
  };

  it("says how many names it would ask about and what that costs", () => {
    expect(askedLine(report)).toBe(
      "This estimate found 1,240 distinct names to ask the AI about, about $0.43 with the model it was made with.",
    );
    expect(askedLine({ ...report, questions: 1, cost: 0.0001 })).toBe(
      "This estimate found 1 distinct name to ask the AI about, less than $0.01 with the model it was made with.",
    );
    expect(
      askedLine({
        ...report,
        provider: "openrouter",
        model: "perplexity/pplx-decider-v1.3:free",
        cost: 0,
      }),
    ).toBe(
      "This estimate found 1,240 distinct names to ask the AI about, at no cost with the model it was made with.",
    );
    expect(askedLine({ ...report, provider: null, model: null, cost: null })).toBe(
      "This estimate found 1,240 distinct names to ask the AI about. Choose a model to see the cost.",
    );
    expect(
      askedLine({
        ...report,
        provider: "anthropic",
        model: "claude-haiku-5-5",
        cost: null,
      }),
    ).toBe(
      "This estimate found 1,240 distinct names to ask the AI about. Its price per request is not confirmed yet, so the cost is not shown.",
    );
    expect(askedLine(undefined)).toBeNull();
  });
});

describe("instructions written from a link's note", () => {
  const DECIDER = { provider: "openrouter", model: "perplexity/pplx-decider-v1.3:free" };
  const HAIKU = { provider: "anthropic", model: "claude-haiku-5-5" };
  const written = (note: string): WrittenMatch => ({
    writerVersion: "1",
    model: "claude-opus-5-5",
    audience: "system1",
    note,
    sameWhen: "Two names are the same entity when they name the same ingredient.",
    notSame: ["A combination product"],
    identifiers: "",
    unsure: "",
  });
  /** The matching plan, with a name match link that carries the note and an AI step. */
  function linked(note: string): Plan {
    const base = matching();
    const rule = {
      kind: "name_match" as const,
      normalize: null,
      confirmWith: null,
      nameMatch: {
        ...DEFAULT_NAME_MATCH,
        depth: { fuzzy: { ...DEFAULT_FUZZY, matchAt: null }, ai: DEFAULT_AI_MATCH },
      },
      window: null,
    };
    return {
      ...base,
      links: [
        {
          id: "l1",
          status: "confirmed",
          createdBy: "user",
          number: 1,
          color: 0,
          left: { cardId: "cases", columnId: "party" },
          right: { cardId: "firms", columnId: "name" },
          rule,
          note,
        },
      ],
    };
  }

  it("are kept for each matcher apart, in the link's AI step", () => {
    const once = withWritten(
      linked("Same ingredient."),
      "l1",
      DECIDER,
      written("Same ingredient."),
    );
    const both = withWritten(once, "l1", HAIKU, {
      ...written("Same ingredient."),
      audience: "smarter",
    });
    const kept = both.links[0]?.rule.nameMatch?.depth?.ai?.written;
    expect(Object.keys(kept ?? {}).sort()).toEqual([
      "anthropic/claude-haiku-5-5",
      "openrouter/perplexity/pplx-decider-v1.3:free",
    ]);
    expect(kept?.["anthropic/claude-haiku-5-5"]?.audience).toBe("smarter");
    expect(kept?.["openrouter/perplexity/pplx-decider-v1.3:free"]?.audience).toBe("system1");
  });

  it("make the plan a problem to run once the note is edited, and not before", () => {
    const fresh = withWritten(
      linked("Same ingredient."),
      "l1",
      DECIDER,
      written("Same ingredient."),
    );
    const noFile = "Make an output file: nothing would be written.";
    expect(planProblems(fresh, datasets)).toEqual([noFile]);
    const edited = {
      ...fresh,
      links: fresh.links.map((link) => ({ ...link, note: "Same ingredient or a salt of it." })),
    };
    expect(planProblems(edited, datasets)).toContain(
      "Link 1 has matcher instructions that were written from an earlier note. Write them again, or put the note back.",
    );
  });

  it("cost cents, from the registry's token figures and Opus 5.5's price", () => {
    const opus = model("anthropic", "claude-opus-5-5");
    // 1,800 tokens in at $4 and 3,000 out at $20 per million tokens.
    expect(writerCost(opus, MODEL_REGISTRY.matchWriter)).toBeCloseTo(0.0672, 6);
  });
});
