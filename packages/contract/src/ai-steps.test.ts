import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { classifyChoices, madeColumns, stepPrompt } from "./ai-steps";
import { PlanReader, planProblems, resolveColumn } from "./cards";
import { type AiRowStep, isAiRowStep, planSchema, stepSchema } from "./plan";

interface AiStepCase {
  name: string;
  datasets: { id: string; name: string; columns: string[]; rows: (string | null)[][] }[];
  plan: unknown;
  outputs: { fileName: string; columns: { name: string; type: string | null }[] }[];
}

// The runtime asks these prompts and carries these cases out with a fake model; the contract
// builds the same prompts and reads each new column's name and type from the Plan alone.
const fixture = JSON.parse(
  readFileSync(new URL("../fixtures/ai-steps.json", import.meta.url), "utf8"),
) as {
  prompts: { name: string; step: unknown; prompt: unknown }[];
  cases: AiStepCase[];
};

describe("the fixed prompts of Classify and Extract", () => {
  for (const item of fixture.prompts) {
    it(`${item.name}: is the prompt the runtime asks`, () => {
      const step = stepSchema.parse(item.step);
      if (!isAiRowStep(step)) {
        throw new Error("The case is a Classify or Extract step.");
      }
      expect(stepPrompt(step)).toEqual(item.prompt);
    });
  }

  it("offers Unsure and Other after the person's categories, only when allowed", () => {
    const step = stepSchema.parse(fixture.prompts[0]?.step) as AiRowStep;
    if (step.tool !== "classify") {
      throw new Error("The first case is a Classify step.");
    }
    expect(classifyChoices(step)).toEqual(["company", "person", "Unsure"]);
    expect(classifyChoices({ ...step, allowUnsure: false, allowOther: true })).toEqual([
      "company",
      "person",
      "Other",
    ]);
    expect(Object.keys(stepPrompt({ ...step, allowUnsure: false }).choices)).toEqual([
      "company",
      "person",
    ]);
  });

  it("slots the person's note in at the end, and leaves it out when blank", () => {
    const step = stepSchema.parse(fixture.prompts[0]?.step) as AiRowStep;
    expect(stepPrompt(step).instructions).toMatch(
      /\n\nThe person who set up this step noted: A trust counts as a company\.$/,
    );
    expect(stepPrompt({ ...step, note: "  " }).instructions).not.toContain("noted");
  });
});

describe("the shared cases for Classify and Extract", () => {
  for (const item of fixture.cases) {
    it(`${item.name}: has no problems, and makes the columns and types the runtime makes`, () => {
      const plan = planSchema.parse(item.plan);
      const datasets = item.datasets.map(({ id, name, columns }) => ({ id, name, columns }));
      expect(planProblems(plan, datasets)).toEqual([]);
      const reader = new PlanReader(plan, datasets);
      const made = plan.outputs.map((file) => {
        const state = reader.final(file.cardId ?? "");
        return {
          fileName: file.fileName,
          columns: file.columns.map((column) => {
            const found = resolveColumn(state, column.columnId);
            return { name: column.name ?? found?.name, type: found?.valueType ?? null };
          }),
        };
      });
      expect(made).toEqual(item.outputs.map(({ fileName, columns }) => ({ fileName, columns })));
    });
  }

  it("each make the category or value, and the confidence and reason only when kept", () => {
    const steps = fixture.cases.flatMap((item) =>
      planSchema.parse(item.plan).cards.flatMap((card) => card.steps.filter(isAiRowStep)),
    );
    expect(steps.map((step) => madeColumns(step).map((column) => column.suffix))).toEqual([
      ["category", "confidence", "reason"],
      ["value"],
      ["value", "confidence", "reason"],
    ]);
  });
});
