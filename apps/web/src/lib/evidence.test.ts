import { DEFAULT_NAME_MATCH, type MatchRule, type Pairing } from "@crosswalk/contract";
import type { MeasuredCleaning } from "@crosswalk/contract/folder";
import { describe, expect, it } from "vitest";
import { applyCleaning, cleaningInUse, cleaningWords, evidencePairing } from "./evidence";

const id: MatchRule = {
  kind: "normalized_id",
  normalize: { trim: false, stripPunctuation: false, case: "keep", padZerosTo: null },
  confirmWith: { left: "state", right: "state" },
  nameMatch: null,
  window: null,
};
const names: MatchRule = {
  kind: "name_match",
  normalize: null,
  confirmWith: null,
  nameMatch: {
    ...DEFAULT_NAME_MATCH,
    expectExact: true,
    identifiers: [{ left: "state", right: "state" }],
    keepDecisions: "output",
  },
  window: null,
};
const columns = (rule: MatchRule): Pairing => ({ kind: "columns", left: "a", right: "b", rule });

const padded: MeasuredCleaning = {
  cleaning: "pad_zeros",
  normalize: { trim: true, stripPunctuation: false, case: "keep", padZerosTo: 6 },
  names: null,
};
const folded: MeasuredCleaning = {
  cleaning: "trim_case",
  normalize: null,
  names: {
    expectExact: false,
    clean: { case: true, punctuation: false, legalSuffixes: false, spaces: true },
  },
};

describe("the pairing match evidence is measured for", () => {
  it("stays the same whatever cleaning is chosen, keeping every other setting", () => {
    const measured = evidencePairing(columns(id));
    expect(evidencePairing(columns(applyCleaning(id, padded)))).toEqual(measured);
    expect(measured?.kind === "columns" && measured.rule.confirmWith).toEqual(id.confirmWith);
    const named = evidencePairing(columns(names));
    expect(evidencePairing(columns(applyCleaning(names, folded)))).toEqual(named);
    expect(named?.kind === "columns" && named.rule.nameMatch).toMatchObject({
      identifiers: [{ left: "state", right: "state" }],
    });
    // Where decisions are kept changes no count.
    expect(named?.kind === "columns" && "keepDecisions" in (named.rule.nameMatch ?? {})).toBe(
      false,
    );
    // Nor does how far matching goes: the evidence is about the cleaning, by the rules alone.
    const fuzzy: MatchRule = {
      ...names,
      nameMatch: {
        ...DEFAULT_NAME_MATCH,
        ...names.nameMatch,
        depth: { fuzzy: { on: "raw", candidates: 3, matchAt: 0.8 }, ai: null },
      },
    };
    expect(evidencePairing(columns(fuzzy))).toEqual(named);
  });

  it("is null for a link, an exact match, or nothing yet", () => {
    expect(evidencePairing({ kind: "link", linkId: "l1" })).toBeNull();
    expect(evidencePairing(columns({ ...id, kind: "exact", normalize: null }))).toBeNull();
    expect(evidencePairing(null)).toBeNull();
  });
});

describe("applying a cleaning", () => {
  it("changes only the cleaning, and is then the one in use", () => {
    const made = applyCleaning(id, padded);
    expect(made).toEqual({ ...id, normalize: padded.normalize });
    expect(cleaningInUse(made, padded)).toBe(true);
    expect(cleaningInUse(id, padded)).toBe(false);
    const named = applyCleaning(names, folded);
    expect(named.nameMatch).toEqual({
      ...names.nameMatch,
      expectExact: false,
      clean: folded.names?.clean,
    });
    expect(cleaningInUse(named, folded)).toBe(true);
    expect(cleaningInUse(names, folded)).toBe(false);
  });

  it("reads names compared as written as in use whatever their cleanings", () => {
    const asWritten: MeasuredCleaning = {
      cleaning: "as_is",
      normalize: null,
      names: { expectExact: true, clean: DEFAULT_NAME_MATCH.clean },
    };
    expect(cleaningInUse(names, asWritten)).toBe(true);
    // Cleaning on with no cleaning chosen compares the names as written too.
    const none = { case: false, punctuation: false, legalSuffixes: false, spaces: false };
    const uncleaned = {
      ...names,
      nameMatch: { ...DEFAULT_NAME_MATCH, expectExact: false, clean: none },
    };
    expect(cleaningInUse(uncleaned, asWritten)).toBe(true);
    expect(cleaningInUse({ ...names, nameMatch: DEFAULT_NAME_MATCH }, asWritten)).toBe(false);
    expect(cleaningWords(asWritten)).toBe("As written, trimmed");
    expect(cleaningWords(padded)).toBe("Padded with zeros to 6");
  });
});
