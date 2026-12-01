import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { Scored } from "./bench";
import type { Score } from "./case";
import { rescore } from "./rescore";

/**
 * Decides whether a change to the chat is kept, from live runs of today's
 * chat and of the changed chat on the same cases. Both sides are scored
 * again here with one scorer, so a scorer change between the runs cannot
 * move the verdict. It prints only totals, never a case's name, request or
 * reply, so its output can go back to whoever changed the chat without
 * showing them held-out cases.
 */

/**
 * Below this many cases the spread of the per-case gains is itself too
 * uncertain for its noise range to mean anything.
 */
export const MIN_CASES = 20;

/** The plan's main measure: the right tools and settings, and a question when the answer needs one. */
export function right(score: Score): boolean {
  return score.tool && score.asked !== false;
}

interface Side {
  /** Each case's turns, by case id. */
  byCase: Map<string, Score[]>;
  turns: number;
}

function side(files: string[], casesFolder: string): Side {
  const byCase = new Map<string, Score[]>();
  let turns = 0;
  for (const file of files) {
    let scored: Scored[];
    let complete: boolean | undefined;
    try {
      ({ scored, complete } = rescore(file, casesFolder));
    } catch {
      throw new Error(
        "A results file could not be scored against that cases folder, such as one naming a case the folder does not hold. Nothing was compared.",
      );
    }
    if (complete !== true) {
      throw new Error("A results file is not a complete run. Nothing was compared.");
    }
    for (const { caseId, score } of scored) {
      byCase.set(caseId, [...(byCase.get(caseId) ?? []), score]);
      turns += 1;
    }
  }
  return { byCase, turns };
}

/** The share of a case's turns where `pick` holds, over those it applies to; null when it applies to none. */
function share(scores: Score[], pick: (score: Score) => boolean | null): number | null {
  const marked = scores.map(pick).filter((value) => value !== null);
  return marked.length === 0 ? null : marked.filter(Boolean).length / marked.length;
}

function mean(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export interface Measure {
  old: number;
  new: number;
  /** The mean of each case's new minus old. */
  gain: number;
  /** Half the 95% range of that mean, from the spread of the per-case gains. */
  noise: number;
  cases: number;
}

/**
 * Compares a measure case by case: each case's turns are averaged on each
 * side first, so a case run more often does not weigh more, and the
 * difference is taken within the case, since the same case is hard or easy
 * for both chats.
 */
export function measure(
  old: Side,
  changed: Side,
  value: (scores: Score[]) => number | null,
): Measure | null {
  const pairs: [number, number][] = [];
  for (const [caseId, oldScores] of old.byCase) {
    const before = value(oldScores);
    const after = value(changed.byCase.get(caseId) ?? []);
    if (before !== null && after !== null) {
      pairs.push([before, after]);
    }
  }
  if (pairs.length === 0) {
    return null;
  }
  const gains = pairs.map(([before, after]) => after - before);
  const gain = mean(gains);
  const spread =
    gains.length < 2
      ? Number.POSITIVE_INFINITY
      : Math.sqrt(gains.reduce((sum, item) => sum + (item - gain) ** 2, 0) / (gains.length - 1));
  return {
    old: mean(pairs.map(([before]) => before)),
    new: mean(pairs.map(([, after]) => after)),
    gain,
    noise: (1.96 * spread) / Math.sqrt(gains.length),
    cases: pairs.length,
  };
}

export interface Comparison {
  cases: number;
  oldTurns: number;
  newTurns: number;
  right: Measure;
  valid: Measure;
  rows: Measure | null;
  unrequested: Measure;
  keep: boolean;
  reasons: string[];
}

/**
 * The frozen rule from the approved plan: a change is kept only when it
 * beats today's chat on right beyond the noise range, right final rows do
 * not drop, and unrequested edits do not rise.
 */
export function compare(old: Side, changed: Side): Comparison {
  const oldCases = [...old.byCase.keys()].sort();
  const newCases = [...changed.byCase.keys()].sort();
  if (oldCases.join("\n") !== newCases.join("\n")) {
    throw new Error("The two sides ran different cases. Nothing was compared.");
  }
  const rightMeasure = measure(old, changed, (scores) => share(scores, right));
  const valid = measure(old, changed, (scores) => share(scores, (score) => score.valid));
  const rows = measure(old, changed, (scores) => share(scores, (score) => score.rows));
  const unrequested = measure(old, changed, (scores) =>
    mean(scores.map((score) => score.unrequested)),
  );
  if (rightMeasure === null || valid === null || unrequested === null) {
    throw new Error("No case has turns on both sides. Nothing was compared.");
  }
  const reasons: string[] = [];
  if (oldCases.length < MIN_CASES) {
    reasons.push(`it ran on ${oldCases.length} cases, fewer than the ${MIN_CASES} a verdict needs`);
  }
  if (rightMeasure.gain <= rightMeasure.noise) {
    reasons.push("its gain on right is not beyond the noise range");
  }
  if (rows !== null && rows.gain < 0) {
    reasons.push("right final rows dropped");
  }
  if (unrequested.gain > 0) {
    reasons.push("unrequested edits rose");
  }
  return {
    cases: oldCases.length,
    oldTurns: old.turns,
    newTurns: changed.turns,
    right: rightMeasure,
    valid,
    rows,
    unrequested,
    keep: reasons.length === 0,
    reasons,
  };
}

function lines(comparison: Comparison): string[] {
  const percent = (value: number) => `${(value * 100).toFixed(1)}%`;
  const points = (value: number) => `${value >= 0 ? "+" : ""}${(value * 100).toFixed(1)}`;
  const row = (name: string, item: Measure | null, scale: "share" | "count") =>
    item === null
      ? `${name}\t-\t-\t-\t-`
      : scale === "share"
        ? `${name}\t${percent(item.old)}\t${percent(item.new)}\t${points(item.gain)}\t±${(item.noise * 100).toFixed(1)}`
        : `${name}\t${item.old.toFixed(2)}\t${item.new.toFixed(2)}\t${item.gain >= 0 ? "+" : ""}${item.gain.toFixed(2)}\t±${item.noise.toFixed(2)}`;
  return [
    "measure\told\tnew\tgain\tnoise",
    row("right", comparison.right, "share"),
    row("valid", comparison.valid, "share"),
    row("rows", comparison.rows, "share"),
    row("unrequested per turn", comparison.unrequested, "count"),
    `${comparison.cases} cases; ${comparison.oldTurns} turns of today's chat, ${comparison.newTurns} of the changed chat.`,
    comparison.keep
      ? "Keep: the changed chat beats today's beyond the noise range, with no drop in right rows and no rise in unrequested edits."
      : `Revert: ${comparison.reasons.join("; ")}.`,
  ];
}

export function main(argv: string[], print: (line: string) => void): number {
  const { values } = parseArgs({
    args: argv,
    options: {
      old: { type: "string", multiple: true, default: [] },
      new: { type: "string", multiple: true, default: [] },
      cases: { type: "string" },
    },
  });
  if (values.old.length === 0 || values.new.length === 0) {
    throw new Error(
      "Give today's chat's results with --old and the changed chat's with --new, each written by the live runner's --out.",
    );
  }
  const here = dirname(fileURLToPath(import.meta.url));
  const casesFolder = values.cases === undefined ? join(here, "cases") : resolve(values.cases);
  const comparison = compare(side(values.old, casesFolder), side(values.new, casesFolder));
  for (const line of lines(comparison)) {
    print(line);
  }
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2), console.log);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
