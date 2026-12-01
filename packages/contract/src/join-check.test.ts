import { describe, expect, it } from "vitest";
import { joinCheck, joinWarning, joinWarningWords, type MeasureCount } from "./folder";
import type { MatchRule } from "./plan";

// The join check is CROS-11's piece 2: for an exact or cleaned ID pairing, the
// far card's other key-like columns are measured too, and the pairing warns
// when one pairs as many rows, or rows have several partners nothing settles.
// The files are the chat test bench's firm-name-by-id case:
//   cases.csv  case_id,firm_id,filed   C-1 F-1, C-2 F-2, C-3 F-3, C-4 F-4, C-5 F-1
//   firms.csv  firm_id,legacy_id,firm_name   F-1 F-2, F-2 F-1, F-3 F-4, F-4 F-3
// with the profiles that case gives them.

const exact: MatchRule = {
  kind: "exact",
  normalize: null,
  confirmWith: null,
  nameMatch: null,
  window: null,
};
const firms = new Map([
  ["firm_id", { type: "text", shape: "F- and a digit", nullRate: 0 }],
  ["legacy_id", { type: "text", shape: "F- and a digit", nullRate: 0 }],
  ["firm_name", { type: "text", shape: "a capitalised word", nullRate: 0 }],
]);
const cases = new Map([
  ["case_id", { type: "text", shape: "C- and a digit", nullRate: 0 }],
  ["firm_id", { type: "text", shape: "F- and a digit", nullRate: 0 }],
  ["filed", { type: "date", shape: "date as YYYY-MM-DD", nullRate: 0 }],
]);

/** Counts as the command gives them, worked out by hand from the two files. */
function counted(nearRows: number, matchedRows: number, multipleRows: number): MeasureCount {
  return {
    nearRows,
    farRows: 0,
    pairs: 0,
    matchedRows,
    multipleRows,
    unmatchedRows: nearRows - matchedRows,
    rowsWithAll: 0,
    error: null,
  };
}

describe("the join check", () => {
  it("measures the far card's columns that look like its key, beside the key", () => {
    const check = joinCheck(
      { left: "firm_id", right: "legacy_id", rule: exact },
      [...firms.keys()],
      (column) => firms.get(column),
    );
    expect(check.others).toEqual(["firm_id"]);
    expect(check.options.map((option) => option.kind === "columns" && option.right)).toEqual([
      "legacy_id",
      "firm_id",
    ]);
  });

  it("measures nothing more for a name match", () => {
    const check = joinCheck(
      { left: "firm_id", right: "firm_name", rule: { ...exact, kind: "name_match" } },
      [...firms.keys()],
      (column) => firms.get(column),
    );
    expect(check.others).toEqual([]);
  });

  it("warns when another column pairs as many rows as the key", () => {
    // Every case's firm_id is among both legacy_id and firm_id: 5 of 5 rows each.
    const check = joinCheck(
      { left: "firm_id", right: "legacy_id", rule: exact },
      [...firms.keys()],
      (column) => firms.get(column),
    );
    const warning = joinWarning(check, [counted(5, 5, 0), counted(5, 5, 0)], false);
    expect(warning).not.toBeNull();
    expect(joinWarningWords(warning ?? never(), "legacy_id", (column) => column)).toEqual([
      "firm_id also pairs 5 of 5 rows, as many as legacy_id pairs (5 of 5 rows), so either could be the key.",
    ]);
  });

  it("warns on several partners only when nothing settles which to keep", () => {
    // Firms paired with cases by firm_id: F-1 has two cases, so 1 of 4 firms has several partners.
    const check = joinCheck(
      { left: "firm_id", right: "firm_id", rule: exact },
      [...cases.keys()],
      (column) => cases.get(column),
    );
    expect(check.others).toEqual([]);
    const counts = [counted(4, 4, 1)];
    const warning = joinWarning(check, counts, false);
    expect(joinWarningWords(warning ?? never(), "firm_id", (column) => column)).toEqual([
      "1 of 4 rows has more than one partner by firm_id.",
    ]);
    expect(joinWarning(check, counts, true)).toBeNull();
  });
});

function never(): never {
  throw new Error("expected a warning");
}
