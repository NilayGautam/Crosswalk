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
