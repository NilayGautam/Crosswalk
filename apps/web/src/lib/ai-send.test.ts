import { type AiStepColumns, emptyPlan, type Plan, planSchema } from "@crosswalk/contract";
import { describe, expect, it } from "vitest";
import { everyStepAgreed, sendSteps, withSendChoice } from "./ai-send";

// A made-up AI step: no plan can hold one that sends names yet, so the list is built from its shape.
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
        choice: null,
        options: ["tokens", "none"],
      },
      {
        columnId: "sector",
        name: "sector",
        confidential: false,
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
