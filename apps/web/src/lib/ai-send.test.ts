import { type AiStepColumns, emptyPlan, type Plan, planSchema } from "@crosswalk/contract";
import { findModel, MODEL_REGISTRY, registryFor } from "@crosswalk/contract/models";
import { describe, expect, it } from "vitest";
import {
  everyStepAgreed,
  modelGroups,
  modelLabel,
  passedOn,
  rowsAskedLine,
  sendSteps,
  withModelChoice,
  withSendChoice,
} from "./ai-send";

// An AI step built from its shape, as aiStepsOf would give a Classify step.
const STEP: AiStepColumns = {
  stepId: "c1",
  cardId: "firms",
  label: "Step 2 on firms.csv (Classify)",
  comparesNames: false,
  columns: [
    { columnId: "firm", name: "firm", confidential: true },
    { columnId: "sector", name: "sector", confidential: false },
  ],
};

function chosen(plan: Plan, ...answers: [string, "value" | "tokens" | "none"][]): Plan {
  return answers.reduce(
    (current, [columnId, choice]) => withSendChoice(current, STEP, columnId, choice),
    plan,
  );
}

const withModel = (plan: Plan): Plan => ({
  ...plan,
  runChoices: {
    aiSteps: {
      ...plan.runChoices?.aiSteps,
      c1: {
        columns: [],
        ...plan.runChoices?.aiSteps.c1,
        provider: "anthropic",
        model: "a-model",
      },
    },
  },
});

describe("the columns each AI step would send, on the estimate screen", () => {
  it("lists every column unanswered at first, offering only tokens or nothing for a confidential one", () => {
    const [step] = sendSteps([STEP], undefined);
    expect(step?.rows).toEqual([
      {
        columnId: "firm",
        name: "firm",
        confidential: true,
        card: null,
        evidence: false,
        choice: null,
        options: ["tokens", "none"],
      },
      {
        columnId: "sector",
        name: "sector",
        confidential: false,
        card: null,
        evidence: false,
        choice: null,
        options: ["value", "tokens", "none"],
      },
    ]);
    expect(step?.ready).toBe(false);
    expect(step?.waiting).toBe("Choose how 2 columns are sent.");
    expect(everyStepAgreed(sendSteps([STEP], undefined))).toBe(false);
  });

  it("agrees once every column is sent and the model is chosen", () => {
    const plan = withModel(chosen(emptyPlan(), ["firm", "tokens"], ["sector", "value"]));
    expect(planSchema.safeParse(plan).success).toBe(true);
    const steps = sendSteps([STEP], plan.runChoices);
    expect(steps[0]?.rows.map((row) => row.choice)).toEqual(["tokens", "value"]);
    expect(steps[0]?.waiting).toBeNull();
    expect(everyStepAgreed(steps)).toBe(true);
  });

  it("asks for the model when every column is chosen", () => {
    const plan = chosen(emptyPlan(), ["firm", "tokens"], ["sector", "tokens"]);
    expect(sendSteps([STEP], plan.runChoices)[0]?.waiting).toBe("Choose the model this step uses.");
  });

  it("leaves a step that does not send a column it needs unable to run", () => {
    const plan = withModel(chosen(emptyPlan(), ["firm", "tokens"], ["sector", "none"]));
    expect(plan.runChoices?.aiSteps.c1?.columns).toEqual([{ columnId: "firm", send: "tokens" }]);
    const steps = sendSteps([STEP], plan.runChoices, new Map([["c1", new Set(["sector"])]]));
    expect(steps[0]?.rows[1]?.choice).toBe("none");
    expect(steps[0]?.waiting).toBe("A column it needs is not sent, so this step cannot run.");
    expect(everyStepAgreed(steps)).toBe(false);
  });

  it("never sends a confidential column as values", () => {
    const plan = chosen(emptyPlan(), ["firm", "value"]);
    expect(plan.runChoices).toBeUndefined();
    const forced: Plan = {
      ...emptyPlan(),
      runChoices: {
        aiSteps: {
          c1: { provider: null, model: null, columns: [{ columnId: "firm", send: "value" }] },
        },
      },
    };
    expect(sendSteps([STEP], forced.runChoices)[0]?.rows[0]?.choice).toBeNull();
  });

  it("changes the plan, so an estimate made before the choice no longer leads to a run", () => {
    const before = emptyPlan();
    const after = chosen(before, ["sector", "value"]);
    expect(after).not.toEqual(before);
    expect(chosen(after, ["sector", "tokens"]).runChoices?.aiSteps.c1?.columns).toEqual([
      { columnId: "sector", send: "tokens" },
    ]);
  });

  it("agrees at once for a plan with no AI step", () => {
    expect(everyStepAgreed(sendSteps([], undefined))).toBe(true);
  });
});

describe("the model each AI step uses, on the estimate screen", () => {
  const opus = findModel("anthropic", "claude-opus-5-5");
  const decider = findModel("openrouter", "perplexity/pplx-decider-v1.3:free");

  it("groups the models the person has keys for by tier, with each provider", () => {
    expect(
      modelGroups(MODEL_REGISTRY).map((group) => [group.label, group.options.map((o) => o.label)]),
    ).toEqual([
      ["System 1 models", ["Perplexity Decider V1.3 (free), OpenRouter"]],
      ["Cheaper LLMs", ["Claude Haiku 5.5, Anthropic", "Claude Sonnet 5.5, Anthropic"]],
      ["More expensive LLMs", ["Claude Opus 5.5, Anthropic"]],
    ]);
    expect(modelGroups(registryFor(["openrouter"])).map((group) => group.tier)).toEqual([
      "system1",
    ]);
    expect(modelGroups(registryFor([]))).toEqual([]);
  });

  it("says each model's price, how many requests it takes, and whether it explains itself", () => {
    const [expensive] = modelGroups(registryFor(["anthropic"])).slice(-1);
    expect(expensive?.options[0]?.hint).toBe(
      "$4.00 in and $20.00 out per million tokens, about 1,000 requests per 1,000 rows, describes each decision in full",
    );
    const [system1] = modelGroups(registryFor(["openrouter"]));
    expect(system1?.options[0]?.hint).toBe(
      "Free, 50 requests a day, about 1,000 requests per 1,000 rows",
    );
  });

  it("sets the step's provider and model without changing what it sends", () => {
    if (opus === undefined || decider === undefined) {
      throw new Error("Expected both models in the registry.");
    }
    const sending = chosen(emptyPlan(), ["firm", "tokens"], ["sector", "value"]);
    const withOpus = withModelChoice(sending, STEP, opus);
    expect(withOpus.runChoices?.aiSteps.c1).toEqual({
      provider: "anthropic",
      model: "claude-opus-5-5",
      columns: sending.runChoices?.aiSteps.c1?.columns,
    });
    expect(planSchema.safeParse(withOpus).success).toBe(true);
    expect(everyStepAgreed(sendSteps([STEP], withOpus.runChoices))).toBe(true);
    const switched = withModelChoice(withOpus, STEP, decider);
    expect(switched.runChoices?.aiSteps.c1?.provider).toBe("openrouter");
    expect(withModelChoice(emptyPlan(), STEP, opus).runChoices?.aiSteps.c1?.columns).toEqual([]);
  });

  it("names a chosen model by its name and provider", () => {
    expect(modelLabel(MODEL_REGISTRY, "anthropic", "claude-opus-5-5")).toBe(
      "Claude Opus 5.5, Anthropic",
    );
    expect(modelLabel(null, "openrouter", "perplexity/pplx-decider-v1.3:free")).toBe(
      "Perplexity Decider V1.3 (free), OpenRouter",
    );
    expect(modelLabel(registryFor([]), "anthropic", "gone-model")).toBe("Anthropic, gone-model");
    expect(modelLabel(MODEL_REGISTRY, null, null)).toBeNull();
  });

  it("says OpenRouter passes the columns on to Perplexity when the Decider is chosen", () => {
    expect(passedOn(MODEL_REGISTRY, "openrouter", "perplexity/pplx-decider-v1.3:free")).toBe(
      "OpenRouter passes these columns on to Perplexity, which makes this model.",
    );
    // An audit's judge sends the sampled rows, and says so in its own words.
    expect(
      passedOn(
        MODEL_REGISTRY,
        "openrouter",
        "perplexity/pplx-decider-v1.3:free",
        "the sampled rows",
      ),
    ).toBe("OpenRouter passes the sampled rows on to Perplexity, which makes this model.");
    expect(passedOn(MODEL_REGISTRY, "anthropic", "claude-haiku-5-5")).toBeNull();
    expect(passedOn(MODEL_REGISTRY, null, null)).toBeNull();
  });
});

describe("an Extract step on the estimate screen", () => {
  const EXTRACT: AiStepColumns = {
    ...STEP,
    stepId: "x1",
    label: "Step 3 on firms.csv (Extract)",
    row: { tool: "extract", shape: { columns: 2, categories: 0 } },
  };

  it("offers its columns as values or nothing, and a confidential one not at all", () => {
    const [step] = sendSteps([EXTRACT], undefined);
    expect(step?.readsText).toBe(true);
    expect(step?.rows.map((row) => [row.name, row.options])).toEqual([
      ["firm", ["none"]],
      ["sector", ["value", "none"]],
    ]);
    expect(step?.waiting).toBe(
      "firm is confidential, and this step needs its text, so it cannot run. Take firm out of the step, or take its confidential mark off.",
    );
    // Tokens are never set for it, whatever is asked.
    expect(withSendChoice(emptyPlan(), EXTRACT, "sector", "tokens")).toEqual(emptyPlan());
  });

  it("offers only models that write their answer, each with what its counted rows would cost", () => {
    const groups = modelGroups(MODEL_REGISTRY, {
      writes: true,
      questions: 1000,
      shape: { columns: 2, categories: 0 },
    });
    const ids = groups.flatMap((group) => group.options.map((option) => option.model.id));
    expect(ids).not.toContain("perplexity/pplx-decider-v1.3:free");
    const haiku = groups
      .flatMap((group) => group.options)
      .find((option) => option.key.endsWith("haiku-5-5"));
    // 1,000 requests of 350 + 2 x 40 tokens in and 60 out, at $0.10 and $0.50 a million.
    expect(haiku?.hint).toContain("1,000 requests for this step, about $0.07");
    const sector = EXTRACT.columns.filter((column) => !column.confidential);
    const onDecider = {
      aiSteps: {
        x1: {
          provider: "openrouter" as const,
          model: "perplexity/pplx-decider-v1.3:free",
          columns: [{ columnId: "sector", send: "value" as const }],
        },
      },
    };
    const [step] = sendSteps([{ ...EXTRACT, columns: sector }], onDecider);
    expect(step?.waiting).toBe(
      "Perplexity Decider V1.3 (free) only chooses among answers, so it cannot find a field. Choose a model that writes its answer.",
    );
  });

  it("says how many distinct rows the estimate found, and the rows with nothing to read", () => {
    const report = {
      stepId: "x1",
      cardId: "firms",
      tool: "extract" as const,
      provider: "anthropic",
      model: "claude-haiku-5-5",
      questions: 1200,
      asked: 0,
      cached: 0,
      inputTokens: 0,
      outputTokens: 0,
      cost: 0.0004,
      estimated: true,
      rows: 1300,
      answered: 0,
      blank: 0,
      nothing: 3,
    };
    expect(rowsAskedLine(report)).toBe(
      "This estimate found 1,200 distinct rows to ask the AI about, less than $0.01 with the model it was made with. 3 rows have nothing to read and stay blank.",
    );
    expect(rowsAskedLine({ ...report, model: null, nothing: 0 })).toBe(
      "This estimate found 1,200 distinct rows to ask the AI about. Choose a model to see the cost.",
    );
    expect(rowsAskedLine(undefined)).toBeNull();
  });
});
