import {
  DEFAULT_NAME_MATCH,
  DEFAULT_NORMALIZE,
  type MatchRule,
  type Pairing,
} from "@crosswalk/contract";
import type { MeasuredCleaning } from "@crosswalk/contract/folder";

/** The kinds of match a cleaning can be measured for. */
export function measuresCleanings(rule: MatchRule): boolean {
  return rule.kind === "normalized_id" || rule.kind === "name_match";
}

/**
 * The pairing match evidence is measured for: the columns and every setting
 * but the cleaning, which the command varies itself, and the depth. Leaving the cleaning
 * out keeps it the same while the person tries cleanings, so they are not
 * measured again for each. Null for a pairing no cleaning is measured for.
 */
export function evidencePairing(pairing: Pairing | null): Pairing | null {
  if (pairing === null || pairing.kind !== "columns" || !measuresCleanings(pairing.rule)) {
    return null;
  }
  const { rule } = pairing;
  if (rule.kind === "normalized_id") {
    return { ...pairing, rule: { ...rule, normalize: DEFAULT_NORMALIZE } };
  }
  // Match evidence is about the cleaning, so it is measured by the rules alone, at any depth.
  const { keepDecisions: _kept, depth: _depth, ...settings } = rule.nameMatch ?? DEFAULT_NAME_MATCH;
  return {
    ...pairing,
    rule: {
      ...rule,
      nameMatch: {
        ...settings,
        expectExact: DEFAULT_NAME_MATCH.expectExact,
        clean: DEFAULT_NAME_MATCH.clean,
      },
    },
  };
}

/** A cleaning in plain words. */
export function cleaningWords(measured: MeasuredCleaning): string {
  switch (measured.cleaning) {
    case "as_is":
      return measured.names === null ? "As written" : "As written, trimmed";
    case "trim_case":
      return "Trimmed, case ignored";
    case "punctuation":
      return "Punctuation stripped";
    case "legal_suffixes":
      return "Legal suffixes stripped";
    case "pad_zeros":
      return `Padded with zeros to ${measured.normalize?.padZerosTo ?? 1}`;
    case "all":
      return "All of these";
  }
}

/** Whether the rule cleans its keys or names as this cleaning does. */
export function cleaningInUse(rule: MatchRule, measured: MeasuredCleaning): boolean {
  if (rule.kind === "normalized_id" && measured.normalize !== null) {
    const normalize = rule.normalize ?? DEFAULT_NORMALIZE;
    return (
      normalize.trim === measured.normalize.trim &&
      normalize.stripPunctuation === measured.normalize.stripPunctuation &&
      normalize.case === measured.normalize.case &&
      normalize.padZerosTo === measured.normalize.padZerosTo
    );
  }
  if (rule.kind === "name_match" && measured.names !== null) {
    const settings = rule.nameMatch ?? DEFAULT_NAME_MATCH;
    const { clean } = settings;
    // No cleaning at all compares names as written and trimmed, just as expecting exact matches does.
    if (measured.names.expectExact) {
      return settings.expectExact || !Object.values(clean).some(Boolean);
    }
    if (settings.expectExact) {
      return false;
    }
    const other = measured.names.clean;
    return (
      clean.case === other.case &&
      clean.punctuation === other.punctuation &&
      clean.legalSuffixes === other.legalSuffixes &&
      clean.spaces === other.spaces
    );
  }
  return false;
}

/** The rule cleaning as the measured cleaning did, every other setting kept. */
export function applyCleaning(rule: MatchRule, measured: MeasuredCleaning): MatchRule {
  if (rule.kind === "normalized_id" && measured.normalize !== null) {
    return { ...rule, normalize: measured.normalize };
  }
  if (rule.kind === "name_match" && measured.names !== null) {
    return {
      ...rule,
      nameMatch: { ...(rule.nameMatch ?? DEFAULT_NAME_MATCH), ...measured.names },
    };
  }
  return rule;
}
