import { describe, expect, it } from "vitest";
import { match, sameRows } from "./score";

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
});
