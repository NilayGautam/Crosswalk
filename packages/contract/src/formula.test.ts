import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  canonical,
  checkFormula,
  FormulaError,
  formulaParts,
  formulaSize,
  formulaWarning,
  MOST_NESTED,
  parseFormula,
  planFormulaProblems,
  replaceColumnReferences,
} from "./formula";
import { emptyPlan } from "./plan";

interface ParseCase {
  formula: string;
  canonical?: string;
  error?: boolean;
}

interface CheckCases {
  outputColumns: string[];
  datasets: { name: string; columns: string[] }[];
  cases: { formula: string; error: boolean }[];
}

interface ReadCase {
  cells: { number?: number; boolean?: boolean; date?: string; datetime?: string; text?: string }[];
  text: string[];
}

// Read as text and parsed here, since the bundler's JSON reader refuses the
// lone surrogates some cases hold on purpose.
const fixtures = JSON.parse(
  readFileSync(new URL("../fixtures/formulas.json", import.meta.url), "utf8"),
) as { parse: ParseCase[]; check: CheckCases; read: ReadCase[] };

/** A test name short enough to read, for the long formulas that test nesting. */
function shown(formula: string): string {
  return formula.length <= 60
    ? JSON.stringify(formula)
    : `${JSON.stringify(formula.slice(0, 40))}... (${formula.length} characters)`;
}

describe("parseFormula, against the shared fixtures", () => {
  for (const item of fixtures.parse) {
    if (item.error === true) {
      it(`refuses ${shown(item.formula)} in plain words`, () => {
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
      it(`reads ${shown(item.formula)}`, () => {
        expect(canonical(parseFormula(item.formula))).toBe(item.canonical);
      });
    }
  }
});

describe("checkFormula, against the shared fixtures", () => {
  const { outputColumns, datasets, cases } = fixtures.check;
  for (const item of cases) {
    it(`${item.error ? "finds a problem in" : "accepts"} ${item.formula}`, () => {
      const problems = checkFormula(item.formula, {
        use: "output column",
        outputColumns,
        datasets,
      });
      expect(problems.length > 0).toBe(item.error);
      for (const problem of problems) {
        expect(problem).toMatch(/[.]$/);
      }
    });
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

describe("reading, against the shared fixtures", () => {
  it("expects every number a file stores as the text JavaScript writes for it", () => {
    const numbers = fixtures.read.flatMap((item) =>
      item.cells.flatMap((cell, index) =>
        typeof cell.number === "number" ? [[cell.number, item.text[index]]] : [],
      ),
    );
    expect(numbers.length).toBeGreaterThan(5);
    for (const [value, text] of numbers) {
      expect(String(value)).toBe(text);
    }
  });
});

describe("replaceColumnReferences", () => {
  it("rewrites only uses of the output column, keeping the rest as written", () => {
    expect(
      replaceColumnReferences(
        '[Year]+1 & [ds].[year] & [year]]s] & "[year]" &  [ YEAR ]',
        "year",
        "[y]",
      ),
    ).toBe('[y]+1 & [ds].[year] & [year]]s] & "[year]" &  [y]');
  });

  it("gives back a formula it cannot read as it is", () => {
    expect(replaceColumnReferences('[year] + "open', "year", "[y]")).toBe('[year] + "open');
  });
});

describe("formulaParts", () => {
  it("lists every part of a formula, the formula first, inside calls and operators", () => {
    const parts = formulaParts(parseFormula('not year([a].[d]) = -left([b], 2) & "x"'));
    expect(parts.map(canonical)).toEqual([
      '(not (= (call year (src "a" "d")) (& (neg (call left (col "b") (num 2))) (str "x"))))',
      '(= (call year (src "a" "d")) (& (neg (call left (col "b") (num 2))) (str "x")))',
      '(call year (src "a" "d"))',
      '(src "a" "d")',
      '(& (neg (call left (col "b") (num 2))) (str "x"))',
      '(neg (call left (col "b") (num 2)))',
      '(call left (col "b") (num 2))',
      '(col "b")',
      "(num 2)",
      '(str "x")',
    ]);
  });
});

describe("how deep a formula may nest", () => {
  it("says the limit in plain words and points at where it is passed", () => {
    let thrown: unknown;
    try {
      parseFormula(`${"(".repeat(MOST_NESTED)}1${")".repeat(MOST_NESTED)}`);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FormulaError);
    expect((thrown as FormulaError).message).toBe(
      "The formula nests too deeply. A formula can hold at most 50 levels of brackets, functions, not, and minus signs inside one another.",
    );
    expect((thrown as FormulaError).position).toBe(MOST_NESTED - 1);
  });

  it("is a problem checkFormula reports, not a crash", () => {
    expect(checkFormula(`${"upper(".repeat(60)}[case_id]${")".repeat(60)}`, context)).toEqual([
      "The formula nests too deeply. A formula can hold at most 50 levels of brackets, functions, not, and minus signs inside one another.",
    ]);
  });
});

describe("long operator chains", () => {
  it("count as one level however long, so a 2000-term sum reads", () => {
    const formula = parseFormula(Array.from({ length: 2000 }, (_, i) => `[q${i + 1}]`).join(" + "));
    expect(formulaSize(formula)).toBe(1999);
    expect(formulaParts(formula)).toHaveLength(3999);
    expect(canonical(formula).startsWith(`${"(+ ".repeat(1999)}(col "q1") (col "q2"))`)).toBe(true);
  });

  it("still count the brackets, calls, not, and - they hold", () => {
    expect(() =>
      parseFormula(`[a] + ${"(".repeat(MOST_NESTED)}1${")".repeat(MOST_NESTED)}`),
    ).toThrow(FormulaError);
    expect(() =>
      parseFormula(`[a] + ${"(".repeat(MOST_NESTED - 1)}1${")".repeat(MOST_NESTED - 1)}`),
    ).not.toThrow();
  });
});

describe("formulaWarning", () => {
  const sum = (terms: number) => Array.from({ length: terms }, () => "[a]").join(" + ");

  it("warns about a formula with more than 100 operators and functions, and not at 100", () => {
    expect(formulaWarning(sum(101))).toBeNull();
    expect(formulaWarning(sum(102))).toBe(
      "This formula is large and may take a while on your computer.",
    );
    expect(formulaWarning(`${"upper(".repeat(40)}${sum(61)}${")".repeat(40)}`)).toBeNull();
    expect(formulaWarning(`${"upper(".repeat(40)}${sum(62)}${")".repeat(40)}`)).not.toBeNull();
  });

  it("says nothing about a formula that does not read", () => {
    expect(formulaWarning(`${sum(200)} +`)).toBeNull();
  });
});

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

describe("planFormulaProblems, on datasets that are not joined", () => {
  const datasets = [
    { id: "cases", name: "cases.csv", columns: ["case_id", "gvkey"] },
    { id: "firms", name: "firms.csv", columns: ["gvkey", "name"] },
  ];

  function planUsingFirms(status: "confirmed" | "proposed") {
    const plan = emptyPlan();
    plan.output.mainDatasetId = "cases";
    plan.matches.push({
      id: "m1",
      status,
      createdBy: "user",
      number: 1,
      color: 0,
      left: { datasetId: "cases", column: "gvkey" },
      right: { datasetId: "firms", column: "gvkey" },
      kind: "exact",
      normalize: null,
      confirmWith: null,
      note: "",
      unmatched: "keep",
      multiple: "all",
    });
    plan.output.columns.push({
      id: "f1",
      status: "confirmed",
      createdBy: "user",
      name: "firm",
      source: { kind: "formula", expression: "upper([firms.csv].[name])" },
    });
    plan.output.rows.push({
      id: "r1",
      status: "confirmed",
      createdBy: "user",
      kind: "where",
      expression: '[firms.csv].[name] <> "" and [cases.csv].[case_id] <> ""',
    });
    return plan;
  }

  it("accepts a dataset joined by a confirmed match", () => {
    expect(planFormulaProblems(planUsingFirms("confirmed"), datasets)).toEqual([]);
  });

  it("names a dataset that only a proposed match would join, as the runtime does", () => {
    expect(planFormulaProblems(planUsingFirms("proposed"), datasets)).toEqual([
      "Row rule 1 uses firms.csv, which needs a confirmed match that connects it to the main dataset.",
      'Output column "firm" uses firms.csv, which needs a confirmed match that connects it to the main dataset.',
    ]);
  });
});
