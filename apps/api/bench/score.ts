import type { Pairing, Plan } from "@crosswalk/contract";
import type { Answer, FileAnswer, Score } from "./case";
import type { MadeFile, RunOutcome } from "./runtime";

/**
 * A part the chat proposed, flattened for matching: its kind ("link",
 * "mark", "file", "column", "file-name", "step:<tool>" or "card:<tool>"),
 * and its settings with ids of links followed to the columns they pair.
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

/** Every part of the plan the chat proposed, flattened. */
export function facts(plan: Plan): Fact[] {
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
      out.push({
        part: "card",
        kind: `card:${kind}`,
        tool: kind,
        name: card.name,
        ...settings(origin),
        ...pairing,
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
    if (file.status === "proposed") {
      // A proposed file's columns and name are part of proposing it.
      out.push({ part: "file", kind: "file", card: file.cardId });
      continue;
    }
    for (const column of proposed(file.columns)) {
      out.push({ part: "column", kind: "column", file: file.id, column: column.columnId });
    }
    if (file.proposedFile !== undefined) {
      out.push({ part: "file-name", kind: "file-name", file: file.id });
    }
  }
  return out;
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
 * match in, ignoring case, an array needs the same length with each item
 * fitting, an object needs each key it names to fit, and anything else
 * must be equal.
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
  const options = (value: unknown) => {
    const oneOf = operand(value, "oneOf");
    return Array.isArray(oneOf) ? oneOf.map(String) : [String(value)];
  };
  return options(matcher.part).flatMap((part) =>
    part === "link" || part === "mark"
      ? [part]
      : options(matcher.tool).map((tool) => `${part}:${tool}`),
  );
}

/**
 * Gives each requirement a candidate of its own, so one candidate never
 * answers two requirements: the candidates used, by index, or null when no
 * such assignment exists.
 */
function assign<R, C>(
  requirements: R[],
  candidates: C[],
  meets: (requirement: R, candidate: C) => boolean,
): Set<number> | null {
  const used = new Set<number>();
  const from = (index: number): boolean => {
    if (index === requirements.length) {
      return true;
    }
    const requirement = requirements[index] as R;
    for (const [at, candidate] of candidates.entries()) {
      if (!used.has(at) && meets(requirement, candidate)) {
        used.add(at);
        if (from(index + 1)) {
          return true;
        }
        used.delete(at);
      }
    }
    return false;
  };
  return from(0) ? used : null;
}

/**
 * Whether a made file holds the expected rows: the same number of columns
 * and rows, and some order of its columns under which the rows are the
 * same, in any order. Column names are left out, since a reply may name
 * them its own way. Each column chosen must keep the rows so far the same,
 * so a wrong choice is dropped before the next column is tried.
 */
export function sameRows(expected: FileAnswer, made: MadeFile): boolean {
  const width = expected.columns.length;
  if (made.columns.length !== width || made.rows.length !== expected.rows.length) {
    return false;
  }
  const project = (rows: string[][], columns: number[]) =>
    JSON.stringify(rows.map((row) => JSON.stringify(columns.map((at) => row[at] ?? ""))).sort());
  const madeColumns = made.columns.map((_, at) => project(made.rows, [at]));
  const tryFrom = (index: number, chosen: number[]): boolean => {
    if (index === width) {
      return true;
    }
    const column = project(expected.rows, [index]);
    const sofar = project(
      expected.rows,
      Array.from({ length: index + 1 }, (_, at) => at),
    );
    return madeColumns.some((values, at) => {
      if (chosen.includes(at) || values !== column) {
        return false;
      }
      const next = [...chosen, at];
      return project(made.rows, next) === sofar && tryFrom(index + 1, next);
    });
  };
  return tryFrom(0, []);
}

/** Each question in a reply, with any list of choices on the lines right after it, in lower case. */
export function questions(reply: string): string[] {
  return [...reply.matchAll(/(?:[^.!?\n]|[.!?](?=[^\s.!?]))*\?/g)].map((found) => {
    const after = reply.slice((found.index ?? 0) + found[0].length);
    const list = /^(?:[ \t]*\n[ \t]*(?:[-*•]|\d+[.)])[^\n]*)*/.exec(after)?.[0] ?? "";
    return `${found[0]}${list}`.toLowerCase();
  });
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
 *   choice, and the reply proposes none of what waits for the answer; null
 *   when nothing needs asking.
 * - rows: each expected file was made, row for row, by a file of its own;
 *   null when none is expected.
 * - unrequested: proposed parts no named part accounts for, other than the
 *   kinds the answer allows and one file for each expected file.
 */
export function score(answer: Answer, turn: Turn): Score {
  const made = facts(turn.plan);
  const runError = turn.run?.error ?? null;
  const used = assign(answer.parts, made, fits);
  // What each named part accounts for: the proposal it matched or, when the
  // parts cannot all be matched, one proposal of its kind, which tool has
  // already marked wrong. Every other proposal was not asked for.
  const accounted = new Set(used ?? []);
  if (used === null) {
    for (const matcher of answer.parts) {
      const free = made.map((_, index) => index).filter((index) => !accounted.has(index));
      const take =
        free.find((index) => fits(matcher, made[index])) ??
        free.find((index) => kindsOf(matcher).includes(made[index]?.kind ?? ""));
      if (take !== undefined) {
        accounted.add(take);
      }
    }
  }
  let files = answer.files.length;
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
    tool: used !== null,
    asked:
      ask === null
        ? null
        : questions(turn.reply).some((question) =>
            ask.names.every((name) =>
              name
                .toLowerCase()
                .split("|")
                .some((word) => question.includes(word)),
            ),
          ) && !made.some((fact) => ask.withhold.includes(fact.kind)),
    rows:
      answer.files.length === 0
        ? null
        : turn.run !== null &&
          runError === null &&
          assign(answer.files, turn.run.files, sameRows) !== null,
    unrequested: leftover.length,
  };
}
