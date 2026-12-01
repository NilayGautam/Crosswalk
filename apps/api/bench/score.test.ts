import { describe, expect, it } from "vitest";
import { match, RowsUndecided, sameRows } from "./score";

/**
 * The scorer pairs the answer's parts with the chat's proposals, and its
 * expected files with the files made, each with one of its own; its review
 * asked that the pairing find an answer whenever one exists and that the
 * work stay bounded however many proposals or alike columns a reply makes.
 */
describe("the chat bench's scorer", () => {
  it("moves an earlier pairing when a later requirement needs its candidate", () => {
    // The first part fits either proposal; the second fits only the first one.
    const fitsBy: Record<string, string[]> = { count: ["count", "file"], file: ["count"] };
    const pairs = match(["count", "file"], ["count", "file"], (part, made) =>
      (fitsBy[part] ?? []).includes(made),
    );
    expect([...pairs].sort()).toEqual([
      [0, 1],
      [1, 0],
    ]);
  });

  it("turns down a wide file of alike columns without trying every order of them", () => {
    // Twelve columns, eleven alike: trying each order of the alike ones would take 11! steps.
    const width = 12;
    const rows = Array.from({ length: 5 }, (_, row) =>
      Array.from({ length: width }, (_, column) => (column < width - 1 ? `C-${row}` : "x")),
    );
    const made = {
      fileName: "cases",
      columns: Array.from({ length: width }, (_, at) => `c${at}`),
      rows: rows.map((row) =>
        row.map((_, column) => (column < width - 1 ? (row[0] as string) : "y")),
      ),
    };
    const started = performance.now();
    expect(sameRows({ columns: made.columns, rows }, made)).toBe(false);
    expect(performance.now() - started).toBeLessThan(1000);
  }, 5_000);

  /** A square file of one "1" per row and column, the rest "0": every column alike in its values. */
  const square = (width: number, one: (row: number) => number) =>
    Array.from({ length: width }, (_, row) =>
      Array.from({ length: width }, (_, column) => (column === one(row) ? "1" : "0")),
    );
  const named = (rows: string[][]) => ({
    fileName: "flags",
    columns: (rows[0] ?? []).map((_, at) => `c${at}`),
    rows,
  });

  it("turns down at once eleven alike columns whose last column differs", () => {
    // The review's example: the same identity columns, then a constant column with another value.
    const expected = square(11, (row) => row).map((row) => [...row, "x"]);
    const made = square(11, (row) => row).map((row) => [...row, "y"]);
    const started = performance.now();
    expect(sameRows(named(expected), named(made))).toBe(false);
    expect(performance.now() - started).toBeLessThan(1000);
  }, 5_000);

  it("finds the order of columns that are distinct but interchangeable", () => {
    // Twelve flag columns in another order: the same rows once the columns are put back.
    const width = 12;
    const made = square(width, (row) => (row * 5) % width);
    const started = performance.now();
    expect(sameRows(named(square(width, (row) => row)), named(made))).toBe(true);
    expect(performance.now() - started).toBeLessThan(1000);
  }, 5_000);

  it("gives up with an error, not an answer, when alike columns leave too many orders", () => {
    // Every column holds one "1", but the made file's last flag shares a row with its first,
    // so no order fits; each order of the first eleven would have to be tried to show it.
    const expected = square(12, (row) => row);
    const made = expected.map((row, at) => (at === 0 ? [...row.slice(0, 11), "1"] : [...row]));
    made[11] = Array.from({ length: 12 }, () => "0");
    const started = performance.now();
    expect(() => sameRows(named(expected), named(made))).toThrow(RowsUndecided);
    expect(performance.now() - started).toBeLessThan(2000);
  }, 5_000);
});
