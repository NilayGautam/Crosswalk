import {
  canonical,
  type Formula,
  type Pairing,
  type Plan,
  type PlanDataset,
  PlanReader,
  parseFormula,
  type Start,
} from "@crosswalk/contract";
import type { Answer, FileAnswer, Score } from "./case";
import type { MadeFile, RunOutcome } from "./runtime";

/**
 * A part the chat proposed, flattened for matching: its kind ("link",
 * "mark", "file", "column", "file-name", "step:<tool>" or "card:<tool>"),
 * and its settings with ids of links followed to the columns they pair and
 * a derived card's grouping columns traced to what made them.
 */
export type Fact = { part: string; kind: string } & Record<string, unknown>;

/** What one chat turn did, as the scorer reads it. */
export interface Turn {
  /** The plan as the canvas holds it once the chat's reply is merged in. */
  plan: Plan;
  reply: string;
  /** How many tool calls the plan checks turned down. */
  refused: number;
  /** Whether the model declined the request, with no fallback that answered. */
  modelRefused: boolean;
  /** How many of the chat's proposals the canvas merge left out. */
  lost: number;
  /** Why the turn did not finish, such as a lost connection; null when it did. */
  failed: string | null;
  /** The template requests the chat recorded. */
  requested: string[];
  /** The local runner's answer, or null when the plan has no file to make. */
  run: RunOutcome | null;
}

const META = new Set(["id", "status", "createdBy", "number", "color", "restored"]);

function settings(item: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(item).filter(([key]) => !META.has(key)));
}

/** A pairing through a link, as the columns and rule of that link, near card first. */
function followLink(plan: Plan, pairing: Pairing, near: string): Record<string, unknown> {
  if (pairing.kind !== "link") {
    return pairing;
  }
  const link = plan.links.find((item) => item.id === pairing.linkId);
  if (link === undefined) {
    return pairing;
  }
  const [mine, theirs] =
    link.left.cardId === near ? [link.left, link.right] : [link.right, link.left];
  return {
    kind: "columns",
    left: mine.columnId,
    right: theirs.columnId,
    rule: link.rule,
    via: "link",
  };
}

/**
 * A column of a card, as it stands where a derived card starts from it, as a
 * matcher reads it: its name, and the tool that made it, such as
 * "bring_over" or "formula", or null for one the card started with.
 */
function traced(plan: Plan, reader: PlanReader, from: Start, columnId: string) {
  const state = reader.after(from);
  if (state === null) {
    return { id: columnId, name: null, madeBy: null };
  }
  const id = state.redirects.get(columnId) ?? columnId;
  const column = state.columns.find((item) => item.id === id);
  if (column === undefined) {
    return { id: columnId, name: null, madeBy: null };
  }
  const maker =
    column.madeBy === null
      ? null
      : (plan.cards.flatMap((card) => card.steps).find((step) => step.id === column.madeBy)?.tool ??
        plan.cards.find((card) => card.id === column.madeBy)?.origin.kind ??
        column.madeBy);
  return { id: columnId, name: column.name, madeBy: maker };
}

/** Every part of the plan the chat proposed, flattened. */
export function facts(plan: Plan, datasets: readonly PlanDataset[]): Fact[] {
  const reader = new PlanReader(plan, datasets);
  const proposed = <T extends { status: string }>(items: T[]) =>
    items.filter((item) => item.status === "proposed");
  const out: Fact[] = [];
  for (const link of proposed(plan.links)) {
    const ends = [link.left, link.right].map((end) => `${end.cardId}.${end.columnId}`).sort();
    out.push({ part: "link", kind: "link", columns: ends, rule: link.rule });
  }
  for (const card of plan.cards) {
    if (card.status === "proposed" && card.origin.kind !== "dataset") {
      const { kind, ...origin } = card.origin;
      const pairing =
        "pairing" in origin
          ? { pairing: followLink(plan, origin.pairing, origin.from.cardId) }
          : {};
      const groupBy =
        "groupBy" in origin && "from" in origin
          ? {
              groupBy: origin.groupBy.map((columnId) =>
                traced(plan, reader, origin.from, columnId),
              ),
            }
          : {};
      out.push({
        part: "card",
        kind: `card:${kind}`,
        tool: kind,
        name: card.name,
        ...settings(origin),
        ...pairing,
        ...groupBy,
      });
    }
    for (const step of proposed(card.steps)) {
      const pairing =
        step.tool === "bring_over" ? { pairing: followLink(plan, step.pairing, card.id) } : {};
      out.push({
        part: "step",
        kind: `step:${step.tool}`,
        card: card.id,
        ...settings(step),
        ...pairing,
      });
    }
  }
  for (const mark of proposed(plan.marks)) {
    out.push({ part: "mark", kind: "mark", card: mark.cardId, column: mark.columnId });
  }
  for (const file of plan.outputs) {
    // The name and format accepting the file would give it: a later proposal replaces the first.
    const named = file.proposedFile ?? { fileName: file.fileName, format: file.format };
    if (file.status === "proposed") {
      // A proposed file's columns and name are part of proposing it.
      out.push({
        part: "file",
        kind: "file",
        card: file.cardId,
        fileName: named.fileName,
        format: named.format,
        columns: file.columns.map((column) => column.columnId),
      });
      continue;
    }
    for (const column of proposed(file.columns)) {
      out.push({ part: "column", kind: "column", file: file.id, column: column.columnId });
    }
    if (file.proposedFile !== undefined) {
      out.push({
        part: "file-name",
        kind: "file-name",
        file: file.id,
        fileName: named.fileName,
        format: named.format,
      });
    }
  }
  return out;
}

/** A column name as the formula checker and the runner find it: trimmed, ignoring case. */
const columnKey = (name: string) => name.trim().toLowerCase();

/** A formula with each column it names keyed as the checker finds it; text values are left as written. */
function keyed(formula: Formula): Formula {
  switch (formula.kind) {
    case "column":
      return { ...formula, name: columnKey(formula.name) };
    case "source":
      return { ...formula, column: columnKey(formula.column) };
    case "binary":
      return { ...formula, left: keyed(formula.left), right: keyed(formula.right) };
    case "negate":
    case "not":
      return { ...formula, operand: keyed(formula.operand) };
    case "call":
      return { ...formula, args: formula.args.map(keyed) };
    default:
      return formula;
  }
}

/**
 * Whether two formulas read the same, whatever their spacing, the case of
 * their function names and the case of the columns they name.
 */
function sameFormula(expected: string, written: string): boolean {
  try {
    return canonical(keyed(parseFormula(expected))) === canonical(keyed(parseFormula(written)));
  } catch {
    return false;
  }
}

/** A formula's yes/no value: true or false, 1 or 0, or the text yes, no, true or false. */
function flagValue(formula: Formula): boolean | null {
  switch (formula.kind) {
    case "boolean":
      return formula.value;
    case "number":
      return formula.value === 1 ? true : formula.value === 0 ? false : null;
    case "text": {
      const word = formula.value.trim().toLowerCase();
      return word === "yes" || word === "true"
        ? true
        : word === "no" || word === "false"
          ? false
          : null;
    }
    default:
      return null;
  }
}

/**
 * Whether a written formula flags the same condition as the expected one:
 * the condition itself, or IF(condition, yes, no) with yes and no spelled
 * as true and false, 1 and 0, or yes and no.
 */
function sameFlag(expected: string, written: string): boolean {
  if (sameFormula(expected, written)) {
    return true;
  }
  try {
    const made = keyed(parseFormula(written));
    if (made.kind !== "call" || made.name !== "if" || made.args.length !== 3) {
      return false;
    }
    const [condition, yes, no] = made.args as [Formula, Formula, Formula];
    return (
      canonical(condition) === canonical(keyed(parseFormula(expected))) &&
      flagValue(yes) === true &&
      flagValue(no) === false
    );
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The operand of a one-key operator matcher such as { "oneOf": [...] }, or undefined. */
function operand(matcher: unknown, key: string): unknown {
  return isRecord(matcher) && Object.keys(matcher).length === 1 ? matcher[key] : undefined;
}

/**
 * Whether a value fits a matcher: { oneOf: [...] } takes any of its
 * matchers, { matches: "pattern" } a string the regular expression finds a
 * match in, ignoring case, { formula: "source" } a formula that reads the
 * same as that one, { flag: "source" } that formula or an IF of it giving a
 * yes/no value, an array needs the same length with each item fitting,
 * an object needs each key it names to fit, and anything else must be equal.
 */
export function fits(matcher: unknown, value: unknown): boolean {
  const oneOf = operand(matcher, "oneOf");
  if (Array.isArray(oneOf)) {
    return oneOf.some((option) => fits(option, value));
  }
  const pattern = operand(matcher, "matches");
  if (typeof pattern === "string") {
    return typeof value === "string" && new RegExp(pattern, "i").test(value);
  }
  const formula = operand(matcher, "formula");
  if (typeof formula === "string") {
    return typeof value === "string" && sameFormula(formula, value);
  }
  const flag = operand(matcher, "flag");
  if (typeof flag === "string") {
    return typeof value === "string" && sameFlag(flag, value);
  }
  if (Array.isArray(matcher)) {
    return (
      Array.isArray(value) &&
      value.length === matcher.length &&
      matcher.every((item, index) => fits(item, value[index]))
    );
  }
  if (isRecord(matcher)) {
    return (
      isRecord(value) && Object.entries(matcher).every(([key, item]) => fits(item, value[key]))
    );
  }
  return matcher === value;
}

/** The kinds of part a matcher can stand for. */
function kindsOf(matcher: Record<string, unknown>): string[] {
  const either = operand(matcher, "oneOf");
  if (Array.isArray(either)) {
    return either.flatMap((option) => (isRecord(option) ? kindsOf(option) : []));
  }
  const options = (value: unknown) => {
    const oneOf = operand(value, "oneOf");
    return Array.isArray(oneOf) ? oneOf.map(String) : [String(value)];
  };
  return options(matcher.part).flatMap((part) =>
    ["link", "mark", "file", "column", "file-name"].includes(part)
      ? [part]
      : options(matcher.tool).map((tool) => `${part}:${tool}`),
  );
}

/**
 * The most requirements that can each have a candidate of its own, so one
 * candidate never answers two: a maximum bipartite matching, found by
 * augmenting paths over each pair's comparison, made once. The answer maps
 * each matched requirement's index to its candidate's.
 */
export function match<R, C>(
  requirements: R[],
  candidates: C[],
  meets: (requirement: R, candidate: C) => boolean,
): Map<number, number> {
  const edges = requirements.map((requirement) =>
    candidates.flatMap((candidate, at) => (meets(requirement, candidate) ? [at] : [])),
  );
  const owner = new Map<number, number>();
  const augment = (index: number, seen: Set<number>): boolean => {
    for (const at of edges[index] ?? []) {
      if (seen.has(at)) {
        continue;
      }
      seen.add(at);
      const held = owner.get(at);
      if (held === undefined || augment(held, seen)) {
        owner.set(at, index);
        return true;
      }
    }
    return false;
  };
  requirements.forEach((_, index) => {
    augment(index, new Set());
  });
  return new Map([...owner].map(([at, index]) => [index, at]));
}

/** The spellings of a yes/no column, each yes before its no. */
const FLAG_SPELLINGS = [
  ["true", "false"],
  ["1", "0"],
  ["yes", "no"],
];

/** A made file with each column written wholly in one yes/no spelling rewritten as true and false. */
function asFlags(made: MadeFile): MadeFile {
  const spellings = made.columns.map((_, at) => {
    const words = new Set(made.rows.map((row) => (row[at] ?? "").trim().toLowerCase()));
    return FLAG_SPELLINGS.find((pair) => [...words].every((word) => pair.includes(word)));
  });
  return {
    ...made,
    rows: made.rows.map((row) =>
      row.map((cell, at) => {
        const pair = spellings[at];
        return pair === undefined ? cell : String(cell.trim().toLowerCase() === pair[0]);
      }),
    ),
  };
}

/** The most column choices sameRows tries before it gives up with RowsUndecided. */
export const ROW_SEARCH_STEPS = 20_000;

/** Thrown when a file's alike columns leave too many orders to compare: the bench cannot grade it. */
export class RowsUndecided extends Error {}

/**
 * Whether a made file holds the expected rows: the same number of columns
 * and rows, and some order of its columns under which the rows are the
 * same, in any order. Column names are left out, since a reply may name
 * them its own way. The two files must hold the same columns' values first;
 * then each column chosen must keep the rows so far the same, so a wrong
 * choice is dropped before the next column is tried. A search past
 * ROW_SEARCH_STEPS throws RowsUndecided rather than answer either way.
 */
export function sameRows(expected: FileAnswer, given: MadeFile): boolean {
  const made = expected.flags ? asFlags(given) : given;
  const width = expected.columns.length;
  if (made.columns.length !== width || made.rows.length !== expected.rows.length) {
    return false;
  }
  const project = (rows: string[][], columns: number[]) =>
    JSON.stringify(rows.map((row) => JSON.stringify(columns.map((at) => row[at] ?? ""))).sort());
  const madeColumns = made.columns.map((_, at) => project(made.rows, [at]));
  const expectedColumns = expected.columns.map((_, at) => project(expected.rows, [at]));
  if (JSON.stringify([...madeColumns].sort()) !== JSON.stringify([...expectedColumns].sort())) {
    return false;
  }
  let steps = 0;
  const tryFrom = (index: number, chosen: number[]): boolean => {
    if (index === width) {
      return true;
    }
    const column = project(expected.rows, [index]);
    const sofar = project(
      expected.rows,
      Array.from({ length: index + 1 }, (_, at) => at),
    );
    // Two made columns with the same values in the same rows are the same choice, so only the first is tried.
    const tried = new Set<string>();
    return madeColumns.some((values, at) => {
      if (chosen.includes(at) || values !== column) {
        return false;
      }
      const whole = JSON.stringify(made.rows.map((row) => row[at] ?? ""));
      if (tried.has(whole)) {
        return false;
      }
      tried.add(whole);
      steps += 1;
      if (steps > ROW_SEARCH_STEPS) {
        throw new RowsUndecided(
          `A file's ${width} columns have too many alike orders to compare within ${ROW_SEARCH_STEPS} tries.`,
        );
      }
      const next = [...chosen, at];
      return project(made.rows, next) === sofar && tryFrom(index + 1, next);
    });
  };
  return tryFrom(0, []);
}

/** A line that is an item of a list: a bullet or a number before it. */
const LIST_ITEM = /^[ \t]*(?:[-*•]|\d+[.)])/;

/**
 * Each question in a reply, in lower case: its own sentence, with a list
 * item's own text when it closes one, and the whole of it with the list of
 * choices beside it: the rest of its paragraph when a list follows in it, or else the list
 * that opens the next paragraph; and the list directly above its line, in
 * its paragraph or the one before, with the line that introduces that list.
 * A list item's question also takes in the item's own text.
 */
export function questions(reply: string): { own: string; whole: string }[] {
  return [...reply.matchAll(/(?:[^.!?\n]|[.!?](?=[^\s.!?]))*\?/g)].map((found) => {
    const start = found.index ?? 0;
    const after = reply.slice(start + found[0].length);
    const [paragraph = "", next = ""] = after.split(/\n(?:[ \t]*\n)+/);
    let list = "";
    if (
      paragraph
        .split("\n")
        .slice(1)
        .some((line) => LIST_ITEM.test(line))
    ) {
      list = paragraph;
    } else {
      const items: string[] = [];
      for (const line of next.split("\n")) {
        if (!LIST_ITEM.test(line)) {
          break;
        }
        items.push(line);
      }
      list = items.length > 0 ? ["", ...items].join("\n") : "";
    }
    const lineStart = reply.lastIndexOf("\n", start - 1) + 1;
    const ownItem = LIST_ITEM.test(reply.slice(lineStart, start + found[0].length));
    const earlier = reply.slice(0, lineStart).split("\n").slice(0, -1);
    if (!ownItem) {
      while (earlier.length > 0 && (earlier[earlier.length - 1] ?? "").trim() === "") {
        earlier.pop();
      }
    }
    const items: string[] = [];
    while (earlier.length > 0 && LIST_ITEM.test(earlier[earlier.length - 1] ?? "")) {
      items.unshift(earlier.pop() ?? "");
    }
    let before = "";
    if (ownItem || items.length > 0) {
      const intro = earlier.pop() ?? "";
      before = [...(intro.trim() === "" ? [] : [intro]), ...items, ""].join("\n");
    }
    const own = `${ownItem ? reply.slice(lineStart, start) : ""}${found[0]}`;
    return { own: own.toLowerCase(), whole: `${before}${own}${list}`.toLowerCase() };
  });
}

/** Whether lower-case text holds any phrase of "a|b". */
function names(text: string, phrases: string): boolean {
  return phrases
    .toLowerCase()
    .split("|")
    .some((phrase) => text.includes(phrase));
}

/** Whether lower-case text holds any word of "a|b" as a whole word. */
function hasWord(text: string, words: string): boolean {
  const found = new Set(text.split(/[^\p{L}\p{N}_]+/u));
  return words
    .toLowerCase()
    .split("|")
    .some((word) => found.has(word));
}

/**
 * The five measures of one turn against the case's known answer.
 *
 * - valid: the turn finished, the model answered, no tool call was turned
 *   down, the canvas merge kept every proposal, and the local runner
 *   accepted the plan.
 * - tool: each part the answer names was proposed with its settings, each
 *   by a part of its own.
 * - asked: when the answer asks, one question in the reply names every
 *   choice, with one of the case's choice words in the question's own
 *   sentence when a choice is named only in the list beside it, and the reply proposes none of what waits for the answer; null
 *   when nothing needs asking.
 * - rows: each expected file was made, row for row, by a file of its own;
 *   null when none is expected.
 * - unrequested: proposed parts no named part accounts for, other than the
 *   kinds the answer allows and one file for each expected file that no
 *   named part already accounts for.
 */
export function score(answer: Answer, turn: Turn, datasets: readonly PlanDataset[]): Score {
  const made = facts(turn.plan, datasets);
  const runError = turn.run?.error ?? null;
  const matched = match(answer.parts, made, fits);
  const tool = matched.size === answer.parts.length;
  // What each named part accounts for: the proposal it matched or, when it
  // matched none, one proposal of its kind, which tool has already marked
  // wrong. Every other proposal was not asked for.
  const accounted = new Set(matched.values());
  answer.parts.forEach((matcher, index) => {
    if (matched.has(index)) {
      return;
    }
    const take = made.findIndex(
      (fact, at) => !accounted.has(at) && kindsOf(matcher).includes(fact.kind),
    );
    if (take !== -1) {
      accounted.add(take);
    }
  });
  // Each expected file allows one proposed file, less those a named part already accounts for.
  let files =
    answer.files.length -
    made.filter((fact, at) => accounted.has(at) && fact.kind === "file").length;
  const leftover = made.filter((fact, index) => {
    if (accounted.has(index) || answer.allow.includes(fact.kind)) {
      return false;
    }
    if (fact.kind === "file" && files > 0) {
      files -= 1;
      return false;
    }
    return true;
  });
  const ask = answer.ask;
  return {
    valid:
      turn.failed === null &&
      !turn.modelRefused &&
      turn.refused === 0 &&
      turn.lost === 0 &&
      runError === null,
    tool,
    asked:
      ask === null
        ? null
        : questions(turn.reply).some(
            ({ own, whole }) =>
              ask.names.every((name) => names(whole, name)) &&
              (ask.choice === undefined ||
                ask.names.every((name) => names(own, name)) ||
                hasWord(own, ask.choice)),
          ) && !made.some((fact) => ask.withhold.includes(fact.kind)),
    rows:
      answer.files.length === 0
        ? null
        : turn.run !== null &&
          runError === null &&
          match(answer.files, turn.run.files, sameRows).size === answer.files.length,
    unrequested: leftover.length,
  };
}
