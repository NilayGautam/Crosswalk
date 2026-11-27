import { describe, expect, it } from "vitest";
import shared from "../fixtures/formulas.json";
import {
  canonical,
  checkFormula,
  FormulaError,
  parseFormula,
  planFormulaProblems,
} from "./formula";
import { emptyPlan } from "./plan";

interface ParseCase {
  formula: string;
  canonical?: string;
  error?: boolean;
}

const fixtures = shared as { parse: ParseCase[] };

describe("parseFormula, against the shared fixtures", () => {
  for (const item of fixtures.parse) {
    if (item.error === true) {
      it(`refuses ${JSON.stringify(item.formula)} in plain words`, () => {
        let thrown: unknown;
        try {
          parseFormula(item.formula);
        } catch (error) {
          thrown = error;
        }
        expect(thrown).toBeInstanceOf(FormulaError);
        const message = (thrown as FormulaError).message;
        expect(message.length).toBeGreaterThan(10);
        expect(message).toMatch(/[.]$/);
      });
    } else {
      it(`reads ${JSON.stringify(item.formula)}`, () => {
        expect(canonical(parseFormula(item.formula))).toBe(item.canonical);
      });
    }
  }
});

const context = {
  use: "output column" as const,
  outputColumns: ["case_id", "Year"],
  datasets: [
    { name: "cases.csv", columns: ["case_id", "filed"] },
    { name: "firms.csv", columns: ["gvkey", "name"] },
  ],
};

describe("checkFormula", () => {
  it("accepts known output and source columns, ignoring the case of output names", () => {
    expect(checkFormula("[year] + 1 & [cases.csv].[filed]", context)).toEqual([]);
  });

  it("names an unknown function and a wrong number of values", () => {
    expect(checkFormula("launch([case_id])", context)).toEqual([
      "There is no function called launch.",
    ]);
    expect(checkFormula("left([case_id])", context)).toEqual([
      "left takes 2 values, and was given 1.",
    ]);
  });

  it("names an unknown output column and points at the dataset that has it", () => {
    expect(checkFormula("[gvkey] = 1", context)).toEqual([
      "There is no output column called [gvkey] before this one. For the column of firms.csv, write [firms.csv].[gvkey].",
    ]);
    expect(checkFormula("[case_id]", { ...context, use: "row rule" })).toEqual([
      "A row rule can only use dataset columns, because rows are kept before output columns are made. For the column of cases.csv, write [cases.csv].[case_id].",
    ]);
  });

  it("names an unknown dataset and an unknown source column once each", () => {
    expect(
      checkFormula("[sp500].[ticker] & [firms.csv].[ticker] & [firms.csv].[ticker]", context),
    ).toEqual([
      "There is no dataset called [sp500] on the canvas.",
      "firms.csv has no column called [ticker].",
    ]);
  });

  it("reports a syntax problem as the only problem", () => {
    expect(checkFormula("1 +", context)).toEqual([
      'The formula ends too soon. Something should follow "+".',
    ]);
  });
});

describe("planFormulaProblems", () => {
  it("checks row rules against source columns and formula columns against earlier columns", () => {
    const plan = emptyPlan();
    plan.output.columns.push(
      {
        id: "f1",
        status: "confirmed",
        createdBy: "user",
        name: "later",
        source: { kind: "formula", expression: '[first] & "x"' },
      },
      {
        id: "c1",
        status: "confirmed",
        createdBy: "user",
        name: "first",
        source: { kind: "column", from: { datasetId: "a", column: "case_id" }, viaMatch: null },
      },
      {
        id: "f2",
        status: "confirmed",
        createdBy: "user",
        name: "fine",
        source: { kind: "formula", expression: "[first] & [later]" },
      },
    );
    plan.output.rows.push({
      id: "r1",
      status: "confirmed",
      createdBy: "user",
      kind: "where",
      expression: "[first] <> blank",
    });
    const problems = planFormulaProblems(plan, [
      { id: "a", name: "cases.csv", columns: ["case_id"] },
    ]);
    expect(problems).toEqual([
      "Row rule 1: A row rule can only use dataset columns, because rows are kept before output columns are made.",
      'Output column "later": There is no output column called [first] before this one.',
    ]);
  });
});
