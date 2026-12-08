import {
  type CardColumn,
  type CardState,
  type Link,
  liveColumns,
  resolveColumn,
  takesSecondPair,
} from "@crosswalk/contract";

/** Two columns, one on each card of a match. */
export interface ColumnPair {
  left: string;
  right: string;
}

const key = (name: string) => name.trim().toLowerCase();

/**
 * The second pair a match first offers, from the columns' names alone, never
 * a cell: the first column of the left card, other than the key, that the
 * right card also has under the same name, such as a year in both. With no
 * such column it is each card's first column that is not its key, and the
 * first of all when the key is the only one.
 */
export function guessSecondPair(
  left: readonly CardColumn[],
  right: readonly CardColumn[],
  keys: ColumnPair,
): ColumnPair {
  const others = (columns: readonly CardColumn[], used: string) =>
    columns.filter((column) => column.id !== used);
  const leftOthers = others(left, keys.left);
  const rightOthers = others(right, keys.right);
  for (const column of leftOthers) {
    const same = rightOthers.find((other) => key(other.name) === key(column.name));
    if (same !== undefined) {
      return { left: column.id, right: same.id };
    }
  }
  return {
    left: (leftOthers[0] ?? left[0])?.id ?? "",
    right: (rightOthers[0] ?? right[0])?.id ?? "",
  };
}

/**
 * One arm of a link's second pair that the canvas holds until the other is
 * dropped: a column of the link's left or right card. Never saved.
 */
export interface PendingArm {
  linkId: string;
  side: "left" | "right";
  columnId: string;
}

/** A card of a link as an arm is dropped: its name and its columns now. */
export interface ArmCard {
  name: string;
  state: CardState;
}

export type ArmDrop =
  /** Nothing changes, and `message` says why. */
  | { outcome: "refused"; message: string }
  /** The first arm of a pair: the canvas holds it until the other card's is dropped. */
  | { outcome: "pending"; arm: PendingArm; message: string }
  /** The link's second pair, as it now is. */
  | { outcome: "set"; confirmWith: ColumnPair; message: string };

const KIND_WORDS: Record<Link["rule"]["kind"], string> = {
  exact: "exact",
  normalized_id: "a cleaned ID",
  name_match: "a name match",
  time_aware: "time-aware",
};

/**
 * What dropping an arm of a link on a column does. An arm goes from the
 * link's number to a column of one of its two cards, and two arms, one to
 * each card, are the link's second pair: the columns that must agree as well
 * as its keys.
 *
 * A link that has a second pair moves that card's arm. One that has none
 * takes the arm with the one the canvas is holding for the other card, or
 * with the other card's column of the same name when it has one; otherwise
 * the canvas holds this arm until the other is dropped.
 */
export function dropArm(
  link: Link,
  left: ArmCard,
  right: ArmCard,
  drop: { cardId: string; columnId: string },
  pending: PendingArm | null,
): ArmDrop {
  const label = `Link ${link.number}`;
  const side =
    drop.cardId === link.left.cardId ? "left" : drop.cardId === link.right.cardId ? "right" : null;
  if (side === null) {
    return {
      outcome: "refused",
      message: `${label} joins ${left.name} and ${right.name}, so its arms go to their columns only.`,
    };
  }
  if (!takesSecondPair(link.rule.kind)) {
    return {
      outcome: "refused",
      message: `${label} is ${KIND_WORDS[link.rule.kind]}, and only an exact link or a cleaned ID takes a second pair of columns.`,
    };
  }
  const here = side === "left" ? left : right;
  const there = side === "left" ? right : left;
  const other = side === "left" ? "right" : "left";
  const column = liveColumns(here.state).find((item) => item.id === drop.columnId);
  if (column === undefined) {
    return {
      outcome: "refused",
      message: `That column of ${here.name} is going away, so ${label} cannot use it.`,
    };
  }
  const keyOf = (which: "left" | "right") =>
    resolveColumn(which === "left" ? left.state : right.state, link[which].columnId)?.id;
  if (column.id === keyOf(side)) {
    return {
      outcome: "refused",
      message: `${column.name} is already the key of ${label}. Drop the arm on another column, such as a year.`,
    };
  }
  const pair = (mine: string, theirs: string): ColumnPair =>
    side === "left" ? { left: mine, right: theirs } : { left: theirs, right: mine };
  const nameThere = (id: string) => resolveColumn(there.state, id)?.name ?? "";
  const set = (theirs: string): ArmDrop => ({
    outcome: "set",
    confirmWith: pair(column.id, theirs),
    message: `${label} now also needs ${column.name} of ${here.name} and ${nameThere(theirs)} of ${there.name} to agree.`,
  });
  const current = link.rule.confirmWith;
  if (current !== null && resolveColumn(there.state, current[other]) !== undefined) {
    return set(current[other]);
  }
  if (pending !== null && pending.linkId === link.id && pending.side === other) {
    return set(pending.columnId);
  }
  const same = liveColumns(there.state).find(
    (item) => item.id !== keyOf(other) && key(item.name) === key(column.name),
  );
  if (same !== undefined) {
    return set(same.id);
  }
  return {
    outcome: "pending",
    arm: { linkId: link.id, side, columnId: column.id },
    message: `${label} has an arm to ${column.name} of ${here.name}. Drag another from its number to the column of ${there.name} that must agree with it.`,
  };
}
