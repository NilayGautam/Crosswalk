import {
  DEFAULT_AI_MATCH,
  DEFAULT_FUZZY,
  DEFAULT_NAME_MATCH,
  defaultLexical,
  type Lexical,
  matchDepth,
  type NameKind,
  type NameMatch,
  RULES_ONLY,
  type Scorer,
  type ScorerName,
} from "@crosswalk/contract";
import type { MeasureCount } from "@crosswalk/contract/folder";
import { formatCount } from "./format";
import { OFFLINE } from "./mode";

/**
 * How far a name match goes, as the settings ask it: a ladder in pipeline
 * order, each rung also doing the ones above it. Each stage only sees the
 * rows the stages before it left without a partner.
 *
 * On the contract's fields:
 * - "same": `expectExact` true, `depth` rules only (or left out).
 * - "cleaned": `expectExact` false, `depth` rules only.
 * - "close": `expectExact` false, a fuzzy step on cleaned names with a `matchAt`, no AI step.
 * - "ai": `expectExact` false, a fuzzy step that only finds candidates (`matchAt`
 *   null), on cleaned or raw names, and an AI step.
 *
 * A saved plan the ladder cannot say exactly, such as fuzzy matching on raw
 * names with no AI step, stands on the closest rung with a note (`rungOf`).
 */
export const RUNGS = ["same", "cleaned", "close", "ai"] as const;
export type Rung = (typeof RUNGS)[number];

export const RUNG_WORDS: Record<Rung, { label: string; hint: string }> = {
  same: {
    label: "Same name only",
    hint: "Names are compared as written, only trimmed.",
  },
  cleaned: {
    label: "Also after cleaning",
    hint: "Names that are the same once cleaned also match.",
  },
  close: {
    label: "Also close names",
    hint: "A row still without a partner takes the closest name when it is similar enough and clearly ahead of the next. Each match says why, such as a nickname or word order. This can pair names that are not the same.",
  },
  ai: OFFLINE
    ? {
        label: "Also a step that runs only online",
        hint: "This match has a further step that runs only online. Choose another way to run it here.",
      }
    : {
        label: "Also ask an AI",
        hint: "An AI chooses among the closest names for each row still without a partner.",
      },
};

/** Where a name match stands on the ladder, and, when it does not fit a rung exactly, why and how to make it fit. */
export interface RungOf {
  rung: Rung;
  /** What the plan does that its rung does not, or null when it fits. */
  note: string | null;
  /** The button that makes it fit its rung, or null when it fits. */
  fix: string | null;
  /**
   * What the button does: set the rung again, which cleans the names, or
   * score close names with the lexical stage, for a plan saved before it.
   */
  fixes: "rung" | "lexical" | null;
}

/** The rung a name match's settings stand on. */
export function rungOf(settings: NameMatch): RungOf {
  const depth = matchDepth(settings);
  const fits = (rung: Rung): RungOf => ({ rung, note: null, fix: null, fixes: null });
  const uncleaned = (rung: Rung, before: string): RungOf => ({
    rung,
    note: `This plan compares names as written, with no cleaning, before ${before}.`,
    fix: "Clean the names first",
    fixes: "rung",
  });
  // A plan saved before the lexical stage keeps scoring close names by spelling alone.
  const spellingOnly = (rung: Rung): RungOf =>
    depth.fuzzy !== null && depth.fuzzy.lexical == null
      ? {
          rung,
          note: "This plan scores close names the older way, by spelling alone, with no credit for accents, word order, initials, nicknames, or typos.",
          fix: "Score them the new way",
          fixes: "lexical",
        }
      : fits(rung);
  if (depth.ai !== null) {
    return settings.expectExact
      ? uncleaned("ai", OFFLINE ? "its online-only step" : "asking the AI")
      : spellingOnly("ai");
  }
  if (depth.fuzzy !== null) {
    if (settings.expectExact) {
      return uncleaned("close", "looking for close names");
    }
    if (depth.fuzzy.on === "raw") {
      return {
        rung: "close",
        note: "This plan looks for close names among the names as written, not the cleaned ones.",
        fix: "Use the cleaned names",
        fixes: "rung",
      };
    }
    return spellingOnly("close");
  }
  return fits(settings.expectExact ? "same" : "cleaned");
}

/** No cleaning at all, which compares names as written and trimmed, as expecting exact matches does. */
export const NO_CLEANING: NameMatch["clean"] = {
  case: false,
  punctuation: false,
  legalSuffixes: false,
  spaces: false,
};

/**
 * The settings on a rung, keeping the cleanings, the number of candidates,
 * the similarity, and how close names are scored, already chosen; `kind` is
 * the kind of names a new close-name step's lexical stage is given. A rung past "Same name only" cleans the
 * names, with every cleaning when none was chosen. "Also close names" finds
 * them among cleaned names and stops at a similarity; "Also ask an AI" keeps
 * the names it finds them among, and its fuzzy step only finds candidates:
 * the AI decides every row the rules left.
 */
export function withRung(settings: NameMatch, rung: Rung, kind: NameKind = "other"): NameMatch {
  if (rung === "same") {
    return { ...settings, expectExact: true, depth: RULES_ONLY };
  }
  const depth = matchDepth(settings);
  const anyCleaning = Object.values(settings.clean).some(Boolean);
  const cleaned: NameMatch = {
    ...settings,
    expectExact: false,
    clean: anyCleaning ? settings.clean : DEFAULT_NAME_MATCH.clean,
  };
  if (rung === "cleaned") {
    return { ...cleaned, depth: RULES_ONLY };
  }
  // A new close-name step is scored by the lexical stage, for the kind guessed;
  // one the plan already has keeps how it scores until the person changes it.
  const fuzzy = depth.fuzzy ?? { ...DEFAULT_FUZZY, lexical: defaultLexical(kind) };
  if (rung === "ai") {
    return {
      ...cleaned,
      depth: { fuzzy: { ...fuzzy, matchAt: null }, ai: depth.ai ?? DEFAULT_AI_MATCH },
    };
  }
  return {
    ...cleaned,
    depth: {
      fuzzy: { ...fuzzy, on: "cleaned", matchAt: fuzzy.matchAt ?? DEFAULT_FUZZY.matchAt },
      ai: null,
    },
  };
}

/**
 * The settings with new cleanings, which turns cleaning on when the names
 * were compared as written. With no cleaning and no step past the rules, the
 * names are compared as written, so it is "Same name only".
 */
export function withCleaning(settings: NameMatch, clean: NameMatch["clean"]): NameMatch {
  const depth = matchDepth(settings);
  const asWritten =
    !Object.values(clean).some(Boolean) && depth.fuzzy === null && depth.ai === null;
  return { ...settings, expectExact: asWritten, clean };
}

/** The cleanings a name match applies: none when it compares names as written. */
export function cleaningOf(settings: NameMatch): NameMatch["clean"] {
  return settings.expectExact ? NO_CLEANING : settings.clean;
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

/** A number from 0 to 1 typed by the person, or a plain sentence saying why it is not one. */
function readShare(text: string, what: string): { value: number } | { error: string } {
  const trimmed = text.trim();
  const value = Number(trimmed);
  if (trimmed === "" || !Number.isFinite(value)) {
    return { error: "Write a number from 0 to 1, such as 0.9." };
  }
  if (value < 0 || value > 1) {
    return { error: `A ${what} is from 0 to 1.` };
  }
  return { value };
}

/** A similarity typed by the person: a number from 0 to 1, or a plain sentence saying why not. */
export function readSimilarity(text: string): { value: number } | { error: string } {
  return readShare(text, "similarity");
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

/** The settings with close names scored by the lexical stage, for names of `kind`, as a new link does. */
export function withLexical(settings: NameMatch, kind: NameKind): NameMatch {
  const depth = matchDepth(settings);
  if (depth.fuzzy === null) {
    return settings;
  }
  return {
    ...settings,
    depth: { ...depth, fuzzy: { ...depth.fuzzy, lexical: defaultLexical(kind) } },
  };
}

/** The settings with the lexical stage changed, when close names are scored by it. */
function withStage(settings: NameMatch, change: (lexical: Lexical) => Lexical): NameMatch {
  const depth = matchDepth(settings);
  if (depth.fuzzy === null || depth.fuzzy.lexical == null) {
    return settings;
  }
  return {
    ...settings,
    depth: { ...depth, fuzzy: { ...depth.fuzzy, lexical: change(depth.fuzzy.lexical) } },
  };
}

/** The settings with the kind of names the lexical stage is told the columns hold. */
export function withKind(settings: NameMatch, kind: NameKind): NameMatch {
  return withStage(settings, (lexical) => ({ ...lexical, kind }));
}

/** The settings with one scorer of the lexical stage switched or weighed anew. */
export function withScorer(
  settings: NameMatch,
  name: ScorerName,
  change: Partial<Scorer>,
): NameMatch {
  return withStage(settings, (lexical) => ({
    ...lexical,
    scorers: { ...lexical.scorers, [name]: { ...lexical.scorers[name], ...change } },
  }));
}

export const KIND_WORDS: Record<NameKind, string> = {
  people: "People",
  organizations: "Companies and organizations",
  drugs: "Drugs",
  places: "Places",
  other: "Something else",
};

/** Each scorer of the lexical stage in plain words, with an example of two names it makes agree. */
export const SCORER_WORDS: Record<ScorerName, { label: string; hint: string }> = {
  accents: {
    label: "Accents",
    hint: "Velázquez agrees with VELAZQUEZ, and a name in another script with its Latin spelling.",
  },
  wordOrder: {
    label: "Word order",
    hint: "Garcia, Maria agrees with Maria Garcia, and Defense Department with Department of Defense.",
  },
  initials: {
    label: "Initials",
    hint: OFFLINE
      ? "M. agrees with Maria. A name that agrees in part by an initial never makes a match."
      : "M. agrees with Maria. A name that agrees in part by an initial never makes a match; it only offers the name to an AI step.",
  },
  nicknames: {
    label: "Nicknames",
    hint: "Mike agrees with Michael. Only for people's names.",
  },
  typos: {
    label: "Typos",
    hint: "One letter off in a word of five letters or more, such as Harbour and Harbor. Never for drugs.",
  },
};

/** A scorer's weight typed by the person: a number from 0 to 1, or a plain sentence saying why not. */
export function readWeight(text: string): { value: number } | { error: string } {
  return readShare(text, "weight");
}
