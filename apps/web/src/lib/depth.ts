import {
  DEFAULT_AI_MATCH,
  DEFAULT_FUZZY,
  type Depth,
  matchDepth,
  type NameMatch,
  RULES_ONLY,
} from "@crosswalk/contract";
import type { MeasureCount } from "@crosswalk/contract/folder";
import { formatCount } from "./format";

/** How far a name match goes, as the settings ask it. */
export const DEPTH_CHOICES = ["rules", "fuzzy_raw", "fuzzy_cleaned", "ai"] as const;
export type DepthChoice = (typeof DEPTH_CHOICES)[number];

export const DEPTH_WORDS: Record<DepthChoice, string> = {
  rules: "Rules only (exact and cleaned names)",
  fuzzy_raw: "Also fuzzy matching on raw names",
  fuzzy_cleaned: "Also fuzzy matching on cleaned names",
  ai: "Then an AI step",
};

/** Which choice a name match's depth is. */
export function depthChoice(settings: NameMatch): DepthChoice {
  const depth = matchDepth(settings);
  if (depth.ai !== null) {
    return "ai";
  }
  if (depth.fuzzy === null) {
    return "rules";
  }
  return depth.fuzzy.on === "raw" ? "fuzzy_raw" : "fuzzy_cleaned";
}

/**
 * The depth a choice makes, keeping the names compared and the number of
 * candidates already chosen. An AI step starts with fuzzy matching on the
 * names already chosen, or cleaned ones, only finding candidates: the AI
 * decides every row the rules left, unless a similarity to match at is set
 * after. Fuzzy matching with no AI step always stops at a similarity.
 */
export function withDepthChoice(settings: NameMatch, choice: DepthChoice): Depth {
  const depth = matchDepth(settings);
  if (choice === "rules") {
    return RULES_ONLY;
  }
  const fuzzy = depth.fuzzy ?? DEFAULT_FUZZY;
  if (choice === "ai") {
    return {
      fuzzy: { ...fuzzy, matchAt: depth.ai === null ? null : fuzzy.matchAt },
      ai: depth.ai ?? DEFAULT_AI_MATCH,
    };
  }
  return {
    fuzzy: {
      ...fuzzy,
      on: choice === "fuzzy_raw" ? "raw" : "cleaned",
      matchAt: fuzzy.matchAt ?? DEFAULT_FUZZY.matchAt,
    },
    ai: null,
  };
}

/** The settings with the fuzzy step's names, raw or cleaned, kept with its AI step. */
export function withFuzzyOn(settings: NameMatch, on: "raw" | "cleaned"): NameMatch {
  const depth = matchDepth(settings);
  if (depth.fuzzy === null) {
    return settings;
  }
  return { ...settings, depth: { ...depth, fuzzy: { ...depth.fuzzy, on } } };
}

/** The settings with the number of close names the fuzzy step finds for each row, 1 to 10. */
export function withCandidates(settings: NameMatch, candidates: number): NameMatch {
  const depth = matchDepth(settings);
  if (depth.fuzzy === null) {
    return settings;
  }
  const count = Math.min(10, Math.max(1, Math.round(candidates)));
  return { ...settings, depth: { ...depth, fuzzy: { ...depth.fuzzy, candidates: count } } };
}

/**
 * With an AI step, whether the closest name also matches without asking the
 * AI when it is similar enough: on, at the similarity chosen before or 0.9,
 * or off, so the AI decides every row the rules left.
 */
export function withFuzzyFirst(settings: NameMatch, on: boolean): NameMatch {
  const depth = matchDepth(settings);
  if (depth.fuzzy === null) {
    return settings;
  }
  const matchAt = on ? (depth.fuzzy.matchAt ?? DEFAULT_FUZZY.matchAt) : null;
  return { ...settings, depth: { ...depth, fuzzy: { ...depth.fuzzy, matchAt } } };
}

/** A similarity typed by the person: a number from 0 to 1, or a plain sentence saying why not. */
export function readSimilarity(text: string): { value: number } | { error: string } {
  const trimmed = text.trim();
  const value = Number(trimmed);
  if (trimmed === "" || !Number.isFinite(value)) {
    return { error: "Write a number from 0 to 1, such as 0.9." };
  }
  if (value < 0 || value > 1) {
    return { error: "A similarity is from 0 to 1." };
  }
  return { value };
}

/** A similarity as it is shown in its field, with two decimals. */
export function similarityText(value: number | null): string {
  return (value ?? DEFAULT_FUZZY.matchAt ?? 0.9).toFixed(2);
}

/** The settings with a new similarity to match at, when fuzzy matching is on. */
export function withMatchAt(settings: NameMatch, matchAt: number): NameMatch {
  const depth = matchDepth(settings);
  if (depth.fuzzy === null) {
    return settings;
  }
  return { ...settings, depth: { ...depth, fuzzy: { ...depth.fuzzy, matchAt } } };
}

/** What fuzzy matching would add, from the measured counts: a sentence, or null before they come. */
export function fuzzyLine(count: MeasureCount | undefined): string | null {
  if (count === undefined || count.error !== null || count.fuzzyRows === undefined) {
    return null;
  }
  const rows = count.fuzzyRows;
  if (rows === 0) {
    return "At this similarity it would match no more rows.";
  }
  return `At this similarity it would match ${formatCount(rows)} more ${rows === 1 ? "row" : "rows"}.`;
}
