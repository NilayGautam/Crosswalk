import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PlanReader, planProblems, resolveColumn } from "./cards";
import { planSchema } from "./plan";

interface ToolCase {
  name: string;
  datasets: { id: string; name: string; columns: string[]; rows: (string | null)[][] }[];
  plan: unknown;
  outputs?: { fileName: string; columns: string[]; rows: (string | null)[][] }[];
  error?: string;
}

// The runtime carries these cases out on their rows; the contract reads their columns from the Plan alone.
const fixtures = JSON.parse(
  readFileSync(new URL("../fixtures/tools.json", import.meta.url), "utf8"),
) as { cases: ToolCase[] };

describe("the shared cases for every tool", () => {
  for (const item of fixtures.cases.filter((found) => found.error === undefined)) {
    it(`${item.name}: has no problems, and makes the columns the runtime makes`, () => {
      const plan = planSchema.parse(item.plan);
      const datasets = item.datasets.map(({ id, name, columns }) => ({ id, name, columns }));
      expect(planProblems(plan, datasets)).toEqual([]);
      const reader = new PlanReader(plan, datasets);
      const made = plan.outputs.map((file) => {
        const state = reader.final(file.cardId ?? "");
        return {
          fileName: file.fileName,
          columns: file.columns.map(
            (column) => column.name ?? resolveColumn(state, column.columnId)?.name,
          ),
        };
      });
      expect(made).toEqual(
        (item.outputs ?? []).map(({ fileName, columns }) => ({ fileName, columns })),
      );
    });
  }

  for (const item of fixtures.cases.filter((found) => found.error !== undefined)) {
    it(`${item.name}: is a plan the schema takes`, () => {
      expect(planSchema.safeParse(item.plan).success).toBe(true);
    });
  }
});
