import {
  AI_MATCH_PROMPT_VERSION,
  DEFAULT_FUZZY,
  DEFAULT_NAME_MATCH,
  type NameMatch,
  RULES_ONLY,
} from "@crosswalk/contract";
import type { MeasureCount } from "@crosswalk/contract/folder";
import { describe, expect, it } from "vitest";
import {
  cleaningOf,
  fuzzyLine,
  NO_CLEANING,
  readSimilarity,
  rungOf,
  similarityText,
  withCandidates,
  withCleaning,
  withFuzzyOn,
  withMatchAt,
  withRung,
} from "./depth";

const fuzzyOn = (on: "raw" | "cleaned", matchAt: number | null = 0.8): NameMatch => ({
  ...DEFAULT_NAME_MATCH,
  depth: { fuzzy: { on, candidates: 3, matchAt }, ai: null },
});

describe("how far a name match goes, as a ladder", () => {
  const exact: NameMatch = { ...DEFAULT_NAME_MATCH, expectExact: true };

  it("reads each rung from the contract's fields, and a plan without a depth by its cleaning", () => {
    const { depth: _none, ...before } = DEFAULT_NAME_MATCH;
    expect(rungOf(before)).toEqual({ rung: "cleaned", note: null, fix: null });
    expect(rungOf({ ...before, expectExact: true }).rung).toBe("same");
    expect(rungOf(DEFAULT_NAME_MATCH).rung).toBe("cleaned");
    expect(rungOf(fuzzyOn("cleaned"))).toEqual({ rung: "close", note: null, fix: null });
    const ai = withRung(DEFAULT_NAME_MATCH, "ai");
    expect(rungOf(ai)).toEqual({ rung: "ai", note: null, fix: null });
    // An AI step on raw names is an Advanced setting of its rung, so it fits.
    expect(rungOf(withFuzzyOn(ai, "raw")).note).toBeNull();
  });

  it("shows a plan that fits no rung on the closest one, with a note and a way to make it fit", () => {
    const raw = rungOf(fuzzyOn("raw"));
    expect(raw.rung).toBe("close");
    expect(raw.note).toMatch(/names as written, not the cleaned ones/);
    expect(raw.fix).toBe("Use the cleaned names");
    expect(withRung(fuzzyOn("raw"), "close").depth?.fuzzy?.on).toBe("cleaned");
    const uncleaned = rungOf({ ...fuzzyOn("cleaned"), expectExact: true });
    expect(uncleaned.rung).toBe("close");
    expect(uncleaned.fix).toBe("Clean the names first");
    const aiAsWritten = rungOf({ ...withRung(DEFAULT_NAME_MATCH, "ai"), expectExact: true });
    expect(aiAsWritten.rung).toBe("ai");
    expect(aiAsWritten.note).toMatch(/before asking the AI/);
  });

  it("maps each rung onto the contract's fields", () => {
    expect(withRung(DEFAULT_NAME_MATCH, "same")).toEqual({
      ...DEFAULT_NAME_MATCH,
      expectExact: true,
      depth: RULES_ONLY,
    });
    expect(withRung(exact, "cleaned")).toEqual({
      ...DEFAULT_NAME_MATCH,
      expectExact: false,
      depth: RULES_ONLY,
    });
    expect(withRung(exact, "close").depth).toEqual({
      fuzzy: { on: "cleaned", candidates: 5, matchAt: 0.9 },
      ai: null,
    });
    expect(withRung(exact, "close").expectExact).toBe(false);
    expect(withRung(exact, "ai")).toEqual({
      ...DEFAULT_NAME_MATCH,
      depth: {
        fuzzy: { ...DEFAULT_FUZZY, matchAt: null },
        ai: { promptVersion: AI_MATCH_PROMPT_VERSION },
      },
    });
  });

  it("keeps the cleanings, candidates, and similarity already chosen between rungs", () => {
    const some = { ...DEFAULT_NAME_MATCH.clean, legalSuffixes: false };
    const close = { ...fuzzyOn("cleaned"), clean: some };
    expect(withRung(close, "cleaned").clean).toEqual(some);
    const ai = withRung(close, "ai");
    expect(ai.depth?.fuzzy).toEqual({ on: "cleaned", candidates: 3, matchAt: null });
    // An AI step never keeps a similarity, and leaving it for close names gives one back.
    expect(withRung(ai, "close").depth?.fuzzy?.matchAt).toBe(0.9);
    expect(withRung(withFuzzyOn(ai, "raw"), "ai").depth?.fuzzy?.on).toBe("raw");
    // A rung past "Same name only" with no cleaning chosen cleans with every one.
    const none = { ...DEFAULT_NAME_MATCH, expectExact: true, clean: NO_CLEANING };
    expect(withRung(none, "cleaned").clean).toEqual(DEFAULT_NAME_MATCH.clean);
  });

  it("turns cleaning on when a cleaning is chosen, and reads names as written as no cleaning", () => {
    expect(cleaningOf(exact)).toEqual(NO_CLEANING);
    expect(cleaningOf(DEFAULT_NAME_MATCH)).toEqual(DEFAULT_NAME_MATCH.clean);
    const made = withCleaning(exact, { ...NO_CLEANING, case: true });
    expect(made.expectExact).toBe(false);
    expect(made.clean).toEqual({ ...NO_CLEANING, case: true });
  });

  it("moves 'Also after cleaning' to 'Same name only' when every cleaning is taken off", () => {
    const none = withCleaning(DEFAULT_NAME_MATCH, NO_CLEANING);
    expect(rungOf(none)).toEqual({ rung: "same", note: null, fix: null });
    // Choosing "Also after cleaning" again cleans with every cleaning.
    expect(withRung(none, "cleaned").clean).toEqual(DEFAULT_NAME_MATCH.clean);
    // With close names or an AI step the names are still cleaned by nothing, on the same rung.
    expect(rungOf(withCleaning(fuzzyOn("cleaned"), NO_CLEANING)).rung).toBe("close");
    const ai = withRung(DEFAULT_NAME_MATCH, "ai");
    expect(rungOf(withCleaning(ai, NO_CLEANING))).toEqual({ rung: "ai", note: null, fix: null });
  });

  it("changes the AI step's names and candidates only when fuzzy matching is on", () => {
    const settings = withRung(DEFAULT_NAME_MATCH, "ai");
    expect(withFuzzyOn(settings, "raw").depth?.fuzzy?.on).toBe("raw");
    expect(withCandidates(settings, 8).depth?.fuzzy?.candidates).toBe(8);
    expect(withCandidates(settings, 40).depth?.fuzzy?.candidates).toBe(10);
    expect(withCandidates(settings, 0).depth?.fuzzy?.candidates).toBe(1);
    for (const change of [
      withFuzzyOn(DEFAULT_NAME_MATCH, "raw"),
      withCandidates(DEFAULT_NAME_MATCH, 3),
    ]) {
      expect(change).toEqual(DEFAULT_NAME_MATCH);
    }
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
