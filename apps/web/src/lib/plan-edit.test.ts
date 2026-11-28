import {
  emptyPlan,
  type Plan,
  planFormulaProblems,
  planProblems,
  proposedCount,
} from "@crosswalk/contract";
import { describe, expect, it } from "vitest";
import {
  acceptFile,
  acceptMainDataset,
  acceptPart,
  acceptRowUnit,
  addFormulaColumn,
  addMatch,
  addSourceColumn,
  moveColumn,
  nameTaken,
  rejectFile,
  rejectMainDataset,
  rejectPart,
  rejectRowUnit,
  removeColumn,
  removeMatch,
  renameColumn,
  setMainDataset,
  setOrder,
  setOutput,
  updateMatch,
} from "./plan-edit";

const DATASETS = [
  { id: "cases", columns: ["case_id", "gvkey", "filed"] },
  { id: "firms", columns: ["gvkey", "name", "cik"] },
  { id: "filings", columns: ["cik", "form"] },
  { id: "sp500", columns: ["gvkey", "ticker"] },
];

const ref = (datasetId: string, column: string) => ({ datasetId, column });

/** The datasets with the names the canvas shows, as a formula names them. */
const NAMED = DATASETS.map((dataset) => ({ id: dataset.id, name: `${dataset.id}.csv` }));
const FORMULA_DATASETS = DATASETS.map((dataset) => ({ ...dataset, name: `${dataset.id}.csv` }));

function formulas(plan: Plan): string[] {
  return plan.output.columns.flatMap((column) =>
    column.source.kind === "formula" ? [column.source.expression] : [],
  );
}

function started(): Plan {
  return setMainDataset(emptyPlan(), "cases");
}

function via(plan: Plan, name: string): string | null | undefined {
  const column = plan.output.columns.find((item) => item.name === name);
  return column?.source.kind === "column" ? column.source.viaMatch : undefined;
}

describe("matches", () => {
  it("numbers matches in turn and takes the colour of the number", () => {
    let plan = started();
    const numbers: [number, number][] = [];
    for (const [left, right] of [
      ["cases", "firms"],
      ["firms", "filings"],
      ["cases", "sp500"],
    ] as const) {
      const made = addMatch(plan, ref(left, "gvkey"), ref(right, "gvkey"));
      plan = made.plan;
      const match = plan.matches.find((item) => item.id === made.id);
      numbers.push([match?.number ?? 0, match?.color ?? -1]);
    }
    expect(numbers).toEqual([
      [1, 0],
      [2, 1],
      [3, 2],
    ]);
    // A removed number is not reused while a higher one exists.
    plan = removeMatch(plan, plan.matches[1]?.id ?? "");
    const again = addMatch(plan, ref("firms", "cik"), ref("filings", "cik"));
    expect(again.plan.matches.at(-1)?.number).toBe(4);
  });

  it("starts exact, refuses a dataset joined to itself, and does not duplicate a match", () => {
    const made = addMatch(started(), ref("cases", "gvkey"), ref("firms", "gvkey"));
    expect(made.plan.matches[0]).toMatchObject({
      kind: "exact",
      normalize: null,
      status: "confirmed",
      createdBy: "user",
    });
    expect(addMatch(made.plan, ref("cases", "gvkey"), ref("cases", "filed")).id).toBeNull();
    const same = addMatch(made.plan, ref("firms", "gvkey"), ref("cases", "gvkey"));
    expect(same.id).toBe(made.id);
    expect(same.plan.matches).toHaveLength(1);
  });

  it("cleans keys only for a normalized ID match", () => {
    const made = addMatch(started(), ref("cases", "gvkey"), ref("firms", "gvkey"));
    const id = made.id ?? "";
    const normalized = updateMatch(made.plan, id, { kind: "normalized_id" });
    expect(normalized.matches[0]?.normalize).not.toBeNull();
    const confirmed = updateMatch(normalized, id, {
      confirmWith: { left: ref("cases", "filed"), right: ref("firms", "cik") },
    });
    const exact = updateMatch(confirmed, id, { kind: "exact" });
    expect(exact.matches[0]).toMatchObject({ normalize: null, confirmWith: null });
  });
});

describe("output columns", () => {
  it("brings a column across the match whose far side is its dataset", () => {
    let plan = started();
    const first = addMatch(plan, ref("cases", "gvkey"), ref("firms", "gvkey"));
    // Drawn from the far side first, so the order of the two ends does not matter.
    const second = addMatch(first.plan, ref("filings", "cik"), ref("firms", "cik"));
    plan = second.plan;
    plan = addSourceColumn(plan, ref("cases", "case_id"), "cases.csv").plan;
    plan = addSourceColumn(plan, ref("firms", "name"), "firms.csv").plan;
    plan = addSourceColumn(plan, ref("filings", "form"), "filings.csv").plan;
    expect(via(plan, "case_id")).toBeNull();
    expect(via(plan, "name")).toBe(first.id);
    expect(via(plan, "form")).toBe(second.id);
  });

  it("follows the lowest-numbered match when two would reach a dataset", () => {
    let plan = started();
    const low = addMatch(plan, ref("cases", "gvkey"), ref("firms", "gvkey"));
    const high = addMatch(low.plan, ref("cases", "filed"), ref("firms", "cik"));
    plan = addSourceColumn(high.plan, ref("firms", "name"), "firms.csv").plan;
    expect(via(plan, "name")).toBe(low.id);
    plan = removeMatch(plan, low.id ?? "");
    expect(via(plan, "name")).toBe(high.id);
  });

  it("prefers a confirmed route over a proposed one, and uses a proposed one when it is all there is", () => {
    const proposed = { status: "proposed", createdBy: "ai" } as const;
    let plan = started();
    const ai = addMatch(plan, ref("cases", "gvkey"), ref("firms", "gvkey"), proposed);
    plan = addSourceColumn(ai.plan, ref("firms", "name"), "firms.csv").plan;
    expect(via(plan, "name")).toBe(ai.id);
    const mine = addMatch(plan, ref("cases", "filed"), ref("firms", "cik"));
    expect(via(mine.plan, "name")).toBe(mine.id);
  });

  it("adds a column from a dataset that is not connected yet, and says what is missing", () => {
    let plan = addSourceColumn(started(), ref("sp500", "ticker"), "sp500.csv").plan;
    expect(via(plan, "ticker")).toBeNull();
    expect(planProblems(plan, DATASETS)).toEqual([
      'Output column "ticker" needs a confirmed match that connects its dataset to the main one.',
    ]);
    const made = addMatch(plan, ref("sp500", "gvkey"), ref("cases", "gvkey"));
    plan = made.plan;
    expect(via(plan, "ticker")).toBe(made.id);
    expect(planProblems(plan, DATASETS)).toEqual([]);
  });

  it("starts a plan with no main dataset from the first column's dataset", () => {
    const plan = addSourceColumn(emptyPlan(), ref("firms", "name"), "firms.csv").plan;
    expect(plan.output.mainDatasetId).toBe("firms");
    expect(via(plan, "name")).toBeNull();
  });

  it("keeps names unique, naming the dataset first", () => {
    let plan = started();
    plan = addSourceColumn(plan, ref("cases", "gvkey"), "cases.csv").plan;
    plan = addSourceColumn(plan, ref("firms", "gvkey"), "firms.csv").plan;
    plan = addSourceColumn(plan, ref("firms", "gvkey"), "firms.csv").plan;
    plan = addFormulaColumn(plan, "GVKEY", "1").plan;
    expect(plan.output.columns.map((column) => column.name)).toEqual([
      "gvkey",
      "gvkey (firms.csv)",
      "gvkey 2",
      "GVKEY 3",
    ]);
  });

  it("renames, moves, and removes, keeping the sort order in step", () => {
    let plan = started();
    plan = addSourceColumn(plan, ref("cases", "case_id"), "cases.csv").plan;
    plan = addSourceColumn(plan, ref("cases", "filed"), "cases.csv").plan;
    const [first, second] = plan.output.columns.map((column) => column.id);
    plan = setOrder(plan, [{ column: "filed", direction: "desc" }]);
    plan = renameColumn(plan, second ?? "", "filed_on");
    expect(plan.output.order).toEqual([{ column: "filed_on", direction: "desc" }]);
    plan = moveColumn(plan, second ?? "", -1);
    expect(plan.output.columns.map((column) => column.name)).toEqual(["filed_on", "case_id"]);
    expect(moveColumn(plan, second ?? "", -1)).toBe(plan);
    plan = removeColumn(plan, second ?? "", NAMED);
    expect(plan.output.columns.map((column) => column.id)).toEqual([first]);
    expect(plan.output.order).toEqual([]);
  });

  it("refuses a rename to a name another column has, so formulas and the sort keep their column", () => {
    let plan = started();
    plan = addSourceColumn(plan, ref("cases", "case_id"), "cases.csv").plan;
    plan = addSourceColumn(plan, ref("cases", "filed"), "cases.csv").plan;
    plan = addFormulaColumn(plan, "z", '[filed] & "!"').plan;
    plan = setOrder(plan, [{ column: "filed", direction: "asc" }]);
    const [first, second] = plan.output.columns.map((column) => column.id);
    expect(renameColumn(plan, first ?? "", "filed")).toBe(plan);
    expect(renameColumn(plan, first ?? "", " FILED ")).toBe(plan);
    expect(nameTaken(plan.output.columns, " Filed ")).toBe(true);
    expect(nameTaken(plan.output.columns, "filed", second)).toBe(false);
    const recased = renameColumn(plan, second ?? "", "Filed");
    expect(recased.output.columns.map((column) => column.name)).toEqual(["case_id", "Filed", "z"]);
    expect(formulas(recased)).toEqual(['[Filed] & "!"']);
    expect(recased.output.order).toEqual([{ column: "Filed", direction: "asc" }]);
  });

  it("renames a column in the formulas that use it, and nowhere else", () => {
    let plan = started();
    const filed = addFormulaColumn(plan, "Filed", "trim([cases.csv].[filed])");
    plan = addFormulaColumn(
      filed.plan,
      "label",
      '[ filed ] & "-" & [cases.csv].[filed] & [FILED]+1 & "[filed]"',
    ).plan;
    plan = renameColumn(plan, filed.id, "filing ]day");
    expect(formulas(plan)).toEqual([
      "trim([cases.csv].[filed])",
      '[filing ]]day] & "-" & [cases.csv].[filed] & [filing ]]day]+1 & "[filed]"',
    ]);
    expect(planFormulaProblems(plan, FORMULA_DATASETS)).toEqual([]);
  });

  it("gives the formulas that used a removed column what it held", () => {
    let plan = started();
    const filed = addSourceColumn(plan, ref("cases", "filed"), "cases.csv");
    const year = addFormulaColumn(filed.plan, "year", "year([filed])");
    plan = addFormulaColumn(year.plan, "next", "[year] + 1").plan;

    plan = removeColumn(plan, filed.id, NAMED);
    expect(formulas(plan)).toEqual(["year([cases.csv].[filed])", "[year] + 1"]);
    plan = removeColumn(plan, year.id, NAMED);
    expect(formulas(plan)).toEqual(["(year([cases.csv].[filed])) + 1"]);
    expect(planFormulaProblems(plan, FORMULA_DATASETS)).toEqual([]);
  });

  it("flags columns whose match was removed when no other route is left", () => {
    let plan = started();
    const made = addMatch(plan, ref("cases", "gvkey"), ref("firms", "gvkey"));
    plan = addSourceColumn(made.plan, ref("cases", "case_id"), "cases.csv").plan;
    plan = addSourceColumn(plan, ref("firms", "name"), "firms.csv").plan;
    plan = removeMatch(plan, made.id ?? "");
    expect(via(plan, "name")).toBeNull();
    expect(planProblems(plan, DATASETS)).toEqual([
      'Output column "name" needs a confirmed match that connects its dataset to the main one.',
    ]);
  });
});

describe("proposed parts", () => {
  it("counts, accepts, and rejects them", () => {
    const proposed = { status: "proposed", createdBy: "ai" } as const;
    let plan = started();
    const match = addMatch(plan, ref("cases", "gvkey"), ref("firms", "gvkey"), proposed);
    const column = addSourceColumn(match.plan, ref("firms", "name"), "firms.csv", proposed);
    plan = column.plan;
    expect(proposedCount(plan)).toBe(2);
    plan = acceptPart(plan, "match", match.id ?? "");
    expect(plan.matches[0]?.status).toBe("confirmed");
    plan = rejectPart(plan, "column", column.id);
    expect(plan.output.columns).toEqual([]);
    expect(proposedCount(plan)).toBe(0);
  });

  it("names the file with a proposed name and format only once it is accepted", () => {
    const plan = started();
    plan.output.fileName = "mine";
    plan.output.proposedFile = {
      status: "proposed",
      createdBy: "ai",
      fileName: "panel",
      format: "dta",
    };
    expect(proposedCount(plan)).toBe(1);

    const accepted = acceptFile(plan);
    expect(accepted.output).toMatchObject({ fileName: "panel", format: "dta" });
    expect("proposedFile" in accepted.output).toBe(false);
    expect(proposedCount(accepted)).toBe(0);

    const rejected = rejectFile(plan);
    expect(rejected.output).toMatchObject({ fileName: "mine", format: "csv" });
    expect("proposedFile" in rejected.output).toBe(false);
    expect(plan.output.proposedFile?.fileName).toBe("panel");
  });

  it("starts from a proposed main dataset only once it is accepted, and reroutes to it", () => {
    let plan = emptyPlan();
    plan = addMatch(plan, ref("cases", "gvkey"), ref("firms", "gvkey")).plan;
    plan.output.columns.push({
      id: "c1",
      status: "confirmed",
      createdBy: "user",
      name: "firm",
      source: { kind: "column", from: ref("firms", "name"), viaMatch: null },
    });
    plan.output.proposedMainDataset = { status: "proposed", createdBy: "ai", datasetId: "cases" };
    expect(proposedCount(plan)).toBe(1);

    const accepted = acceptMainDataset(plan);
    expect(accepted.output.mainDatasetId).toBe("cases");
    expect("proposedMainDataset" in accepted.output).toBe(false);
    expect(accepted.output.columns[0]?.source).toMatchObject({ viaMatch: plan.matches[0]?.id });
    expect(proposedCount(accepted)).toBe(0);

    const rejected = rejectMainDataset(plan);
    expect(rejected.output.mainDatasetId).toBeNull();
    expect("proposedMainDataset" in rejected.output).toBe(false);
    expect(plan.output.proposedMainDataset?.datasetId).toBe("cases");

    // Choosing a main dataset settles the proposal, whichever dataset the person chose.
    const chosen = setMainDataset(plan, "firms");
    expect(chosen.output.mainDatasetId).toBe("firms");
    expect("proposedMainDataset" in chosen.output).toBe(false);
  });

  it("says what one row is with a proposed row unit only once it is accepted", () => {
    const plan = started();
    plan.output.proposedRowUnit = { status: "proposed", createdBy: "ai", rowUnit: "one case" };
    expect(proposedCount(plan)).toBe(1);

    const accepted = acceptRowUnit(plan);
    expect(accepted.output.rowUnit).toBe("one case");
    expect("proposedRowUnit" in accepted.output).toBe(false);

    const rejected = rejectRowUnit(plan);
    expect(rejected.output.rowUnit).toBe("");
    expect("proposedRowUnit" in rejected.output).toBe(false);

    // Writing what one row is settles the proposal; other settings leave it waiting.
    const typed = setOutput(plan, { rowUnit: "one firm" });
    expect(typed.output.rowUnit).toBe("one firm");
    expect("proposedRowUnit" in typed.output).toBe(false);
    expect(setOutput(plan, { fileName: "panel" }).output.proposedRowUnit).toBeDefined();
  });
});
