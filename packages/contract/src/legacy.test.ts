import { describe, expect, it } from "vitest";
import adultSample from "../fixtures/v1/adult-sample.json";
import casesWithFirms from "../fixtures/v1/cases-with-firms.json";
import paymentsByAward from "../fixtures/v1/payments-by-award.json";
import { liveColumns, PlanReader, planProblems, resolveColumn } from "./cards";
import { type LegacyDataset, type PlanV1, planV1Schema, upgradePlan } from "./legacy";
import { planSchema, proposedCount } from "./plan";

function datasetsOf(example: {
  datasets: { id: string; name: string; columns: { name: string }[] }[];
}) {
  return example.datasets.map(
    (dataset): LegacyDataset => ({
      id: dataset.id,
      name: dataset.name,
      columns: dataset.columns.map((column) => column.name),
    }),
  );
}

function converted(example: { plan: unknown; datasets: never[] } | typeof casesWithFirms) {
  const datasets = datasetsOf(example as typeof casesWithFirms);
  const plan = upgradePlan(planV1Schema.parse(example.plan), datasets);
  return { plan: planSchema.parse(plan), datasets };
}

/** The file's columns as the card names them, and the names the file gives them. */
function fileColumns(example: typeof casesWithFirms) {
  const { plan, datasets } = converted(example);
  const [file] = plan.outputs;
  const state = new PlanReader(plan, datasets).final(file?.cardId ?? "");
  return file?.columns.map((column) => {
    const found = resolveColumn(state, column.columnId);
    return { card: found?.name, file: column.name ?? found?.name };
  });
}

describe("upgradePlan, on Plans saved before Canvas tools", () => {
  it("turns matches into links and the main dataset into the file's card", () => {
    const { plan, datasets } = converted(casesWithFirms);
    expect(plan.links).toHaveLength(1);
    expect(plan.links[0]?.left).toEqual({ cardId: "cases", columnId: "gvkey" });
    expect(plan.outputs).toHaveLength(1);
    expect(plan.outputs[0]?.cardId).toBe("cases");
    expect(plan.outputs[0]?.fileName).toBe("cases_with_firms");
    expect(planProblems(plan, datasets)).toEqual([]);
  });

  it("brings the joined dataset's columns over through the link, with the file's names", () => {
    const { plan } = converted(casesWithFirms);
    const steps = plan.cards.find((card) => card.id === "cases")?.steps ?? [];
    expect(steps.map((step) => step.tool)).toEqual(["bring_over", "keep", "formula"]);
    const [bring] = steps;
    expect(bring?.tool === "bring_over" && bring.pairing).toEqual({ kind: "link", linkId: "m1" });
    expect(fileColumns(casesWithFirms)).toEqual([
      { card: "case_id", file: "case_id" },
      { card: "firm_name", file: "firm_name" },
      { card: "filed_year", file: "filed_year" },
    ]);
  });

  it("leaves a join that refused several partners proposed, taking the first", () => {
    const { plan } = converted(casesWithFirms);
    const bring = plan.cards[0]?.steps[0];
    expect(bring?.status).toBe("proposed");
    expect(bring?.tool === "bring_over" && bring.multiple).toBe("first");
    expect(proposedCount(plan)).toBe(1);
  });

  it("rewrites formulas to name the card's own columns", () => {
    const { plan } = converted(casesWithFirms);
    const steps = plan.cards[0]?.steps ?? [];
    expect(
      steps.map((step) =>
        step.tool === "keep" && step.rule.kind === "where" ? step.rule.expression : null,
      ),
    ).toContain('year(date([filed_on], "MM-DD-YYYY")) >= 2015');
  });

  it("keeps a formula column whose name the card has, under the file's name", () => {
    expect(fileColumns(adultSample as never)).toEqual([
      { card: "patient_id", file: "patient_id" },
      { card: "age", file: "age" },
      { card: "county 2", file: "county" },
    ]);
    const { plan, datasets } = converted(adultSample as never);
    expect(plan.outputs[0]?.format).toBe("dta");
    expect(plan.outputs[0]?.order).toEqual([{ columnId: "patient_id", direction: "asc" }]);
    expect(planProblems(plan, datasets)).toEqual([]);
  });

  it("brings a column over without replacing the card's own of the same name", () => {
    const { plan, datasets } = converted(paymentsByAward as never);
    const names = liveColumns(new PlanReader(plan, datasets).final("payments")).map(
      (column) => column.name,
    );
    expect(names).toEqual(["award", "state", "amount", "pi_name"]);
    const tools = plan.cards[0]?.steps.map((step) => [step.tool, step.status]);
    // Dropping the rows with no partner is kept, proposed since the match cleaned its keys.
    expect(tools).toEqual([
      ["bring_over", "confirmed"],
      ["keep", "proposed"],
      ["dedupe", "confirmed"],
    ]);
  });

  it("keeps a file that had no main dataset, with no card yet", () => {
    const old: PlanV1 = {
      version: 1,
      matches: [],
      output: {
        mainDatasetId: null,
        rowUnit: "",
        columns: [
          {
            id: "c1",
            status: "proposed",
            createdBy: "ai",
            name: "x",
            source: { kind: "formula", expression: "1" },
          },
        ],
        rows: [],
        removeDuplicates: false,
        order: [],
        fileName: "draft",
        format: "csv",
      },
    };
    const plan = upgradePlan(old, []);
    expect(plan.outputs.map((file) => [file.fileName, file.cardId, file.columns.length])).toEqual([
      ["draft", null, 0],
    ]);
  });

  it("makes no file of an empty old Plan", () => {
    const old = planV1Schema.parse({
      version: 1,
      matches: [],
      output: {
        mainDatasetId: null,
        rowUnit: "",
        columns: [],
        rows: [],
        removeDuplicates: false,
        order: [],
        fileName: "output",
        format: "csv",
      },
    });
    expect(upgradePlan(old, []).outputs).toEqual([]);
  });
});
