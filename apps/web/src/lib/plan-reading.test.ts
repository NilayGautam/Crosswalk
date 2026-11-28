import { emptyPlan } from "@crosswalk/contract";
import { describe, expect, it } from "vitest";
import {
  addFormulaColumn,
  addMatch,
  addRowRule,
  addSourceColumn,
  setMainDataset,
  setOrder,
  setOutput,
  updateMatch,
} from "./plan-edit";
import { readPlan } from "./plan-reading";

const DATASETS = [
  { id: "cases", name: "cases.csv" },
  { id: "firms", name: "firms.csv" },
  { id: "sp500", name: "sp500.csv" },
];

describe("readPlan", () => {
  it("reads an empty plan", () => {
    expect(readPlan(emptyPlan(), DATASETS)).toEqual([
      "No main dataset is chosen yet, so the file has no rows to start from.",
      "The file has no columns yet.",
      "Write output.csv as a CSV file.",
    ]);
  });

  it("reads a proposed file name as proposed, after the name the file has", () => {
    const plan = emptyPlan();
    plan.output.proposedFile = {
      status: "proposed",
      createdBy: "ai",
      fileName: "panel",
      format: "xlsx",
    };
    expect(readPlan(plan, DATASETS).slice(-2)).toEqual([
      "Write output.csv as a CSV file.",
      "Writing panel.xlsx as an Excel workbook instead is proposed and not yet accepted.",
    ]);
  });

  it("reads a proposed main dataset and row unit as proposed and recommended", () => {
    const plan = emptyPlan();
    plan.output.proposedMainDataset = { status: "proposed", createdBy: "ai", datasetId: "cases" };
    plan.output.proposedRowUnit = { status: "proposed", createdBy: "ai", rowUnit: "one case" };
    expect(readPlan(plan, DATASETS).slice(0, 3)).toEqual([
      "No main dataset is chosen yet, so the file has no rows to start from.",
      "Starting from every row of cases.csv (recommended) is proposed and not yet accepted.",
      "One row of the file being one case (recommended) is proposed and not yet accepted.",
    ]);
  });

  it("reads a join, a rule, the columns, and the file in order", () => {
    let plan = setMainDataset(emptyPlan(), "cases");
    plan = setOutput(plan, { rowUnit: "one case", fileName: "panel", format: "dta" });
    // Drawn from the far dataset, and still read from the main one.
    const made = addMatch(
      plan,
      { datasetId: "firms", column: "gvkey" },
      { datasetId: "cases", column: "gvkey" },
    );
    plan = updateMatch(made.plan, made.id ?? "", {
      kind: "normalized_id",
      normalize: { trim: true, stripPunctuation: false, case: "keep", padZerosTo: 6 },
      unmatched: "drop",
      multiple: "first",
    });
    plan = addMatch(
      plan,
      { datasetId: "sp500", column: "ticker" },
      { datasetId: "cases", column: "ticker" },
      { status: "proposed", createdBy: "ai" },
    ).plan;
    plan = addRowRule(plan, {
      kind: "in_dataset",
      column: { datasetId: "cases", column: "gvkey" },
      listedIn: { datasetId: "sp500", column: "gvkey" },
      negate: true,
    }).plan;
    plan = addSourceColumn(plan, { datasetId: "cases", column: "case_id" }, "cases.csv").plan;
    plan = addSourceColumn(plan, { datasetId: "firms", column: "name" }, "firms.csv").plan;
    plan = addFormulaColumn(plan, "late", "[cases.csv].[year] > 2015").plan;
    plan = setOutput(plan, { removeDuplicates: true });
    plan = setOrder(plan, [
      { column: "name", direction: "asc" },
      { column: "case_id", direction: "desc" },
    ]);
    expect(readPlan(plan, DATASETS)).toEqual([
      "Start from every row of cases.csv.",
      "One row of the file is one case.",
      "Bring in firms.csv where cases.csv's gvkey equals firms.csv's gvkey after trimming spaces and padding with zeros to 6 characters (match 1); drop rows with no match, and a row with several matches keeps only the first.",
      "Bring in sp500.csv where cases.csv's ticker equals sp500.csv's ticker (match 2); keep rows with no match, with blanks, and a row with several matches becomes one row for each. This is proposed and not yet accepted.",
      "Keep only the rows whose cases.csv's gvkey is not listed in sp500.csv's gvkey.",
      "The file has 3 columns: case_id (case_id of cases.csv), name (name of firms.csv, through match 1), and late (the formula [cases.csv].[year] > 2015).",
      "Rows that are the same in every column are kept once.",
      "Sort the rows by name, smallest first, then by case_id, largest first.",
      "Write panel.dta as a Stata file.",
    ]);
  });

  it("reads a proposed column as proposed", () => {
    let plan = setMainDataset(emptyPlan(), "firms");
    const proposed = { status: "proposed", createdBy: "ai" } as const;
    plan = addSourceColumn(
      plan,
      { datasetId: "firms", column: "name" },
      "firms.csv",
      proposed,
    ).plan;
    plan = addFormulaColumn(plan, "late", "[firms.csv].[year] > 2015", proposed).plan;
    expect(readPlan(plan, DATASETS)).toContain(
      "The file has 2 columns: name (name of firms.csv, proposed and not yet accepted) and late (the formula [firms.csv].[year] > 2015, proposed and not yet accepted).",
    );
  });

  it("reads a match that closes a loop as a check, and one that reaches nothing", () => {
    let plan = setMainDataset(emptyPlan(), "cases");
    const ref = (datasetId: string, column: string) => ({ datasetId, column });
    plan = addMatch(plan, ref("cases", "gvkey"), ref("firms", "gvkey")).plan;
    plan = addMatch(plan, ref("cases", "cik"), ref("firms", "cik")).plan;
    expect(readPlan(plan, DATASETS)[2]).toBe(
      "Keep only the rows where cases.csv's cik equals firms.csv's cik (match 2).",
    );
    const lonely = addMatch(setMainDataset(plan, null), ref("firms", "x"), ref("sp500", "x")).plan;
    expect(readPlan(lonely, DATASETS)[3]).toBe(
      "Match 3 joins firms.csv's x and sp500.csv's x, but neither side is connected to the main dataset yet.",
    );
  });
});
