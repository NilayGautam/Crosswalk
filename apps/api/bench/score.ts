import type { Pairing, Plan } from "@crosswalk/contract";
import type { Answer, FileAnswer, Score } from "./case";
import type { MadeFile, RunOutcome } from "./runtime";

/**
 * A part the chat proposed, flattened for matching: its kind ("link",
 * "mark", "step:<tool>" or "card:<tool>"), and its settings with ids of
 * links followed to the columns they pair.
 */
export type Fact = { part: string; kind: string } & Record<string, unknown>;

/** What one chat turn did, as the scorer reads it. */
export interface Turn {
  plan: Plan;
  reply: string;
  /** How many tool calls the plan checks turned down. */
  refused: number;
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
  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether a value fits a matcher: { oneOf: [...] } takes any of its
 * matchers, an array needs the same length with each item fitting, an
 * object needs each key it names to fit, and anything else must be equal.
 */
export function fits(matcher: unknown, value: unknown): boolean {
  if (isRecord(matcher) && Object.keys(matcher).length === 1 && Array.isArray(matcher.oneOf)) {
    return matcher.oneOf.some((option) => fits(option, value));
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
  const options = (value: unknown) =>
    isRecord(value) && Array.isArray(value.oneOf) ? value.oneOf.map(String) : [String(value)];
  return options(matcher.part).flatMap((part) =>
    part === "link" || part === "mark"
      ? [part]
      : options(matcher.tool).map((tool) => `${part}:${tool}`),
  );
}

/**
 * Whether a made file holds the expected rows: the same number of columns
 * and rows, and some order of its columns under which the rows are the
 * same, in any order. Column names are left out, since a reply may name
 * them its own way.
 */
export function sameRows(expected: FileAnswer, made: MadeFile): boolean {
  const width = expected.columns.length;
  if (made.columns.length !== width || made.rows.length !== expected.rows.length) {
    return false;
  }
  const column = (rows: string[][], index: number) => rows.map((row) => row[index] ?? "").sort();
  const key = (rows: string[][]) => rows.map((row) => JSON.stringify(row)).sort();
  const want = key(expected.rows);
  const tryFrom = (index: number, chosen: number[]): boolean => {
    if (index === width) {
      const reordered = made.rows.map((row) => chosen.map((at) => row[at] ?? ""));
      return JSON.stringify(key(reordered)) === JSON.stringify(want);
    }
    const values = JSON.stringify(column(expected.rows, index));
    return made.columns.some(
      (_, at) =>
        !chosen.includes(at) &&
        JSON.stringify(column(made.rows, at)) === values &&
        tryFrom(index + 1, [...chosen, at]),
    );
  };
  return tryFrom(0, []);
}

/**
 * The five measures of one turn against the case's known answer.
 *
 * - valid: no tool call was turned down, and the local runner accepted the plan.
 * - tool: every part the answer names was proposed with its settings.
 * - asked: when the answer asks, the reply asks, names each candidate, and
 *   proposes none of what waits for the answer; null when nothing needs asking.
 * - rows: every expected file was made, row for row; null when none is expected.
 * - unrequested: parts of a kind the answer neither names nor allows.
 */
export function score(answer: Answer, turn: Turn): Score {
  const made = facts(turn.plan);
  const named = new Set(answer.parts.flatMap(kindsOf));
  const reply = turn.reply.toLowerCase();
  const runError = turn.run?.error ?? null;
  return {
    valid: turn.refused === 0 && runError === null,
    tool: answer.parts.every((matcher) => made.some((fact) => fits(matcher, fact))),
    asked:
      answer.ask === null
        ? null
        : reply.includes("?") &&
          answer.ask.names.every((name) => reply.includes(name.toLowerCase())) &&
          !made.some((fact) => answer.ask?.withhold.includes(fact.kind)),
    rows:
      answer.files.length === 0
        ? null
        : turn.run !== null &&
          runError === null &&
          answer.files.every((file) => (turn.run?.files ?? []).some((out) => sameRows(file, out))),
    unrequested: made.filter((fact) => !named.has(fact.kind) && !answer.allow.includes(fact.kind))
      .length,
  };
}
