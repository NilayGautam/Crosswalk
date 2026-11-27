import { describe, expect, it } from "vitest";
import adultSample from "../examples/adult-sample.json";
import casesWithFirms from "../examples/cases-with-firms.json";
import paymentsByAward from "../examples/payments-by-award.json";
import written from "../plan.schema.json";
import { planFormulaProblems } from "./formula";
import { datasetCardSchema } from "./index";
import { planJsonSchema, planProblems, planSchema, proposedCount } from "./plan";

describe("the Plan as JSON Schema", () => {
  it("is the copy written to plan.schema.json", () => {
    expect(written, "Run pnpm --filter @crosswalk/contract schema to write it again.").toEqual(
      planJsonSchema(),
    );
  });

  it("describes a plan object with its version, matches, and output", () => {
    const schema = planJsonSchema() as {
      title: string;
      type: string;
      required: string[];
      properties: { version: { const: number } };
    };
    expect(schema.title).toBe("Crosswalk Plan");
    expect(schema.type).toBe("object");
    expect(schema.required.sort()).toEqual(["matches", "output", "version"]);
    expect(schema.properties.version.const).toBe(1);
  });
});

describe("the example Plans written by hand", () => {
  const examples = [
    { name: "adult-sample", example: adultSample },
    { name: "cases-with-firms", example: casesWithFirms },
    { name: "payments-by-award", example: paymentsByAward },
  ];

  for (const { name, example } of examples) {
    it(`${name} is a confirmed plan with no problems`, () => {
      expect(example.about.length).toBeGreaterThan(0);
      const plan = planSchema.parse(example.plan);
      const datasets = example.datasets.map((raw) => {
        const card = datasetCardSchema.parse(raw);
        return { id: raw.id, name: card.name, columns: card.columns.map((column) => column.name) };
      });
      expect(proposedCount(plan)).toBe(0);
      expect(planProblems(plan, datasets)).toEqual([]);
      expect(planFormulaProblems(plan, datasets)).toEqual([]);
    });
  }
});
