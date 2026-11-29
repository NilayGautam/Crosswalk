import { DEFAULT_NAME_MATCH, type NameMatch, RULES_ONLY } from "@crosswalk/contract";
import type { MeasureCount } from "@crosswalk/contract/folder";
import { describe, expect, it } from "vitest";
import {
  depthChoice,
  fuzzyLine,
  readSimilarity,
  similarityText,
  withDepthChoice,
  withMatchAt,
} from "./depth";

const fuzzyOn = (on: "raw" | "cleaned", matchAt: number | null = 0.8): NameMatch => ({
  ...DEFAULT_NAME_MATCH,
  depth: { fuzzy: { on, candidates: 3, matchAt }, ai: null },
});

describe("how far a name match goes", () => {
  it("reads a plan without a depth, and a depth of rules only, as rules only", () => {
    const { depth: _none, ...before } = DEFAULT_NAME_MATCH;
    expect(depthChoice(before)).toBe("rules");
    expect(depthChoice(DEFAULT_NAME_MATCH)).toBe("rules");
    expect(depthChoice(fuzzyOn("raw"))).toBe("fuzzy_raw");
    expect(depthChoice(fuzzyOn("cleaned"))).toBe("fuzzy_cleaned");
  });

  it("starts fuzzy matching at 0.9 on the names chosen, and keeps its settings between them", () => {
    expect(withDepthChoice(DEFAULT_NAME_MATCH, "fuzzy_cleaned")).toEqual({
      fuzzy: { on: "cleaned", candidates: 5, matchAt: 0.9 },
      ai: null,
    });
    expect(withDepthChoice(fuzzyOn("cleaned"), "fuzzy_raw")).toEqual({
      fuzzy: { on: "raw", candidates: 3, matchAt: 0.8 },
      ai: null,
    });
    // With no AI step yet, fuzzy matching always stops at a similarity.
    expect(withDepthChoice(fuzzyOn("raw", null), "fuzzy_raw").fuzzy?.matchAt).toBe(0.9);
    expect(withDepthChoice(fuzzyOn("raw"), "rules")).toEqual(RULES_ONLY);
  });

  it("leaves the depth as it is when the AI step is chosen, as it is not offered yet", () => {
    expect(withDepthChoice(fuzzyOn("raw"), "ai")).toEqual(fuzzyOn("raw").depth);
  });

  it("changes the similarity only when fuzzy matching is on", () => {
    expect(withMatchAt(fuzzyOn("raw"), 0.75).depth?.fuzzy?.matchAt).toBe(0.75);
    expect(withMatchAt(DEFAULT_NAME_MATCH, 0.75)).toEqual(DEFAULT_NAME_MATCH);
  });
});

describe("a similarity typed by the person", () => {
  it("is a number from 0 to 1, shown with two decimals", () => {
    expect(readSimilarity(" 0.85 ")).toEqual({ value: 0.85 });
    expect(readSimilarity("1")).toEqual({ value: 1 });
    expect(readSimilarity("0")).toEqual({ value: 0 });
    expect(readSimilarity("")).toEqual({ error: "Write a number from 0 to 1, such as 0.9." });
    expect(readSimilarity("high")).toEqual({ error: "Write a number from 0 to 1, such as 0.9." });
    expect(readSimilarity("1.2")).toEqual({ error: "A similarity is from 0 to 1." });
    expect(similarityText(0.9)).toBe("0.90");
    expect(similarityText(null)).toBe("0.90");
  });
});

describe("what fuzzy matching would add", () => {
  const count: MeasureCount = {
    nearRows: 10,
    farRows: 10,
    pairs: 6,
    matchedRows: 6,
    multipleRows: 0,
    unmatchedRows: 4,
    rowsWithAll: 10,
    error: null,
  };

  it("says how many more rows it would match, in counts only", () => {
    expect(fuzzyLine({ ...count, fuzzyRows: 1200 })).toBe(
      "At this similarity it would match 1,200 more rows.",
    );
    expect(fuzzyLine({ ...count, fuzzyRows: 1 })).toBe(
      "At this similarity it would match 1 more row.",
    );
    expect(fuzzyLine({ ...count, fuzzyRows: 0 })).toBe(
      "At this similarity it would match no more rows.",
    );
  });

  it("says nothing before the count comes, or when it could not be measured", () => {
    expect(fuzzyLine(undefined)).toBeNull();
    expect(fuzzyLine(count)).toBeNull();
    expect(fuzzyLine({ ...count, fuzzyRows: 2, error: "Gone." })).toBeNull();
  });
});
