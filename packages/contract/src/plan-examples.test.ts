import { describe, expect, it } from "vitest";
import casesWithFirms from "../examples/cases-with-firms.json";
import everyTool from "../examples/every-tool.json";
import firmYearPanel from "../examples/firm-year-panel.json";
import written from "../plan.schema.json";
import { planProblems, rowMeaning } from "./cards";
import { datasetCardSchema } from "./index";
import { DERIVED_TOOLS, planJsonSchema, planSchema, proposedCount, STEP_TOOLS } from "./plan";

describe("the Plan as JSON Schema", () => {
  it("is the copy written to plan.schema.json", () => {
    expect(written, "Run pnpm --filter @crosswalk/contract schema to write it again.").toEqual(
      planJsonSchema(),
    );
  });

  it("describes a plan of cards, links, output files, and marks, with no main dataset", () => {
    const schema = planJsonSchema() as {
      title: string;
      required: string[];
      properties: { version: { const: number } };
    };
    expect(schema.title).toBe("Crosswalk Plan");
    expect(schema.required.sort()).toEqual(["cards", "links", "marks", "outputs", "version"]);
    expect(schema.properties.version.const).toBe(2);
  });
});

const examples = [
  { name: "cases-with-firms", example: casesWithFirms },
  { name: "firm-year-panel", example: firmYearPanel },
  { name: "every-tool", example: everyTool },
];

function read(example: (typeof examples)[number]["example"]) {
  const plan = planSchema.parse(example.plan);
  const datasets = example.datasets.map((raw) => {
    const card = datasetCardSchema.parse(raw);
    return { id: raw.id, name: card.name, columns: card.columns.map((column) => column.name) };
  });
  return { plan, datasets };
}

describe("the example Plans written by hand", () => {
  for (const { name, example } of examples) {
    it(`${name} is a confirmed plan with no problems`, () => {
      expect(example.about.length).toBeGreaterThan(0);
      const { plan, datasets } = read(example);
      expect(proposedCount(plan)).toBe(0);
      expect(planProblems(plan, datasets)).toEqual([]);
    });
  }

  it("use every tool but Classify, which is switched off", () => {
    const used = new Set(
      examples.flatMap(({ example }) => {
        const { plan } = read(example);
        return plan.cards.flatMap((card) => [
          `card:${card.origin.kind}`,
          ...card.steps.map((step) => `step:${step.tool}`),
        ]);
      }),
    );
    for (const tool of STEP_TOOLS.filter((tool) => tool !== "classify")) {
      expect(used, tool).toContain(`step:${tool}`);
    }
    for (const tool of DERIVED_TOOLS.filter((tool) => tool !== "bring_over")) {
      expect(used, tool).toContain(`card:${tool}`);
    }
  });

  it("say what one row of each file is", () => {
    const { plan, datasets } = read(firmYearPanel);
    expect(plan.outputs.map((file) => rowMeaning(plan, datasets, file.cardId ?? ""))).toEqual([
      "One row per firm_id and year.",
      "One row per firm_id.",
    ]);
  });
});
