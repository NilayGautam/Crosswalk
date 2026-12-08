export interface Point {
  x: number;
  y: number;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RoutedLine {
  path: string;
  /** Where the line's label sits: the middle of the line, clear of any card. */
  label: Point;
}

/** How far above the highest card in the way a line passes. */
const CLEARANCE = 32;
const BEND = 60;

function blocks(box: Box, from: Point, to: Point): boolean {
  const left = Math.min(from.x, to.x) + 1;
  const right = Math.max(from.x, to.x) - 1;
  const top = Math.min(from.y, to.y) - 12;
  const bottom = Math.max(from.y, to.y) + 12;
  return box.x < right && box.x + box.width > left && box.y < bottom && box.y + box.height > top;
}

/**
 * A line from one card's side to another place, leaving `from` toward
 * `fromSide` (1 for right, -1 for left) and arriving at `to` from `toSide`.
 * A line that would pass behind a card goes over the top of it instead, so it
 * never seems to start or end at a card it does not touch.
 */
export function routeLine(
  from: Point,
  to: Point,
  fromSide: 1 | -1,
  toSide: 1 | -1,
  obstacles: Box[],
): RoutedLine {
  const inTheWay = obstacles.filter((box) => blocks(box, from, to));
  if (inTheWay.length === 0) {
    const reach = Math.max(40, Math.abs(to.x - from.x) / 2);
    const c1 = { x: from.x + fromSide * reach, y: from.y };
    const c2 = { x: to.x + toSide * reach, y: to.y };
    return {
      path: `M ${from.x} ${from.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${to.x} ${to.y}`,
      label: {
        x: (from.x + 3 * c1.x + 3 * c2.x + to.x) / 8,
        y: (from.y + 3 * c1.y + 3 * c2.y + to.y) / 8,
      },
    };
  }
  const over = Math.min(from.y, to.y, ...inTheWay.map((box) => box.y)) - CLEARANCE;
  const out = from.x + fromSide * BEND;
  const back = to.x + toSide * BEND;
  const path = [
    `M ${from.x} ${from.y}`,
    `C ${from.x + fromSide * (BEND * 0.6)} ${from.y}, ${from.x + fromSide * (BEND * 0.6)} ${over}, ${out} ${over}`,
    `L ${back} ${over}`,
    `C ${to.x + toSide * (BEND * 0.6)} ${over}, ${to.x + toSide * (BEND * 0.6)} ${to.y}, ${to.x} ${to.y}`,
  ].join(" ");
  return { path, label: { x: (out + back) / 2, y: over } };
}

/**
 * An arm of a link's second pair: from the link's number to a column's
 * square, which it reaches level from `side` (1 for the card's right, -1 for
 * its left), so it reads as a branch of the link's line.
 */
export function armPath(from: Point, to: Point, side: 1 | -1): string {
  const reach = Math.max(24, Math.abs(to.x - from.x) / 2);
  return `M ${from.x} ${from.y} C ${from.x} ${to.y}, ${to.x + side * reach} ${to.y}, ${to.x} ${to.y}`;
}

/**
 * A derivation line's path. From the source's side it runs a short way into
 * the gap beside the card, straight down or up that gap, and across into the
 * new card, with square corners, so it reads as a rule rather than a match.
 * A new card that sits to the left of its source falls back to a curve.
 */
export function derivationPath(from: Point, to: Point, obstacles: Box[]): RoutedLine {
  if (to.x - from.x < 48) {
    return routeLine(from, to, 1, -1, obstacles);
  }
  const turn = from.x + 24;
  const crosses = (y: number, left: number, right: number) =>
    obstacles.some(
      (box) => box.y < y && box.y + box.height > y && box.x < right && box.x + box.width > left,
    );
  const blockedDown = obstacles.some(
    (box) =>
      box.x < turn &&
      box.x + box.width > turn &&
      box.y < Math.max(from.y, to.y) &&
      box.y + box.height > Math.min(from.y, to.y),
  );
  if (!crosses(to.y, turn, to.x) && !blockedDown) {
    if (Math.abs(to.y - from.y) < 1) {
      return {
        path: `M ${from.x} ${from.y} H ${to.x}`,
        label: { x: (from.x + to.x) / 2, y: from.y },
      };
    }
    return {
      path: `M ${from.x} ${from.y} H ${turn} V ${to.y} H ${to.x}`,
      label: { x: (turn + to.x) / 2, y: to.y },
    };
  }
  // A card in the way: up the gap beside the source, over every card between, and down beside the new card.
  const between = obstacles.filter((box) => box.x < to.x && box.x + box.width > turn);
  const over = Math.min(from.y, to.y, ...between.map((box) => box.y)) - 32;
  const land = to.x - 24;
  return {
    path: `M ${from.x} ${from.y} H ${turn} V ${over} H ${land} V ${to.y} H ${to.x}`,
    label: { x: (turn + land) / 2, y: over },
  };
}
