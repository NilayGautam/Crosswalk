import { describe, expect, it } from "vitest";
import { pairsResult } from "./pairs";

// The approved plan's sample pairs: the person is told which file on their computer holds them.
describe("what See sample pairs says once they are drawn", () => {
  const answer = {
    ok: true as const,
    fileName: "cases-firms-7.csv",
    pairs: 20,
    total: 340,
    asText: false,
  };

  it("names the file, how many were opened, and of how many", () => {
    expect(pairsResult({ ...answer, opened: true })).toEqual({
      lead: "Opened 20 pairs, of 340, in",
      short: "Opened 20 pairs in",
      fileName: "cases-firms-7.csv",
      tail: "on your computer.",
      advice: null,
    });
    expect(pairsResult({ ...answer, pairs: 5, total: 5, opened: true })?.lead).toBe(
      "Opened 5 pairs, every pair there is, in",
    );
  });

  it("says the file was written when it could not be opened", () => {
    const result = pairsResult({ ...answer, pairs: 1, total: 1, opened: false });
    expect(result?.lead).toBe("Wrote 1 pair, every pair there is, in");
    expect(result?.short).toBe("Wrote 1 pair in");
    expect(result?.tail).toBe("on your computer. Open it from the canvas's sample-pairs folder.");
  });

  // The captain's choice: a sample with formula-like cells keeps its values and opens as text.
  it("says the file is text, opened in a text editor, when a cell begins like a formula", () => {
    const result = pairsResult({
      ...answer,
      fileName: "cases-firms-7.txt",
      opened: true,
      asText: true,
    });
    expect(result?.fileName).toBe("cases-firms-7.txt");
    expect(result?.tail).toBe(
      "in a text editor on your computer. It is text, since some cells begin like a spreadsheet formula, so every value stays as written.",
    );
  });

  it("says to open a text sample in a text editor when none could open it", () => {
    const result = pairsResult({
      ...answer,
      fileName: "cases-firms-7.txt",
      opened: false,
      asText: true,
    });
    expect(result?.tail).toBe(
      "on your computer. Open it in a text editor, not a spreadsheet, from the canvas's sample-pairs folder, since some cells begin like a spreadsheet formula.",
    );
    expect(result?.advice).toBe("Open it in a text editor, not a spreadsheet.");
    expect(pairsResult({ ...answer, opened: false })?.advice).toBeNull();
    expect(pairsResult({ ...answer, opened: true, asText: true })?.advice).toBeNull();
  });

  it("leaves an answer with no pairs to the problem box", () => {
    expect(pairsResult({ ok: false, error: "No row pairs." })).toBeNull();
  });
});
