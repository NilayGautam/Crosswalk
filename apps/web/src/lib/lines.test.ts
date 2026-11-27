import { describe, expect, it } from "vitest";
import { routeLine } from "./lines";

const card = { x: 400, y: 100, width: 300, height: 200 };

describe("routeLine", () => {
  it("draws a plain curve with its label in the middle when nothing is in the way", () => {
    const line = routeLine({ x: 0, y: 150 }, { x: 200, y: 250 }, 1, -1, [card]);
    expect(line.path).toBe("M 0 150 C 100 150, 100 250, 200 250");
    expect(line.label).toEqual({ x: 100, y: 200 });
  });

  it("goes over a card that sits between the two ends, with the label above it", () => {
    const line = routeLine({ x: 0, y: 150 }, { x: 1000, y: 180 }, 1, -1, [card]);
    expect(line.label).toEqual({ x: 500, y: 68 });
    expect(line.path).toContain("L 940 68");
  });

  it("ignores a card above or below the line's band", () => {
    const line = routeLine({ x: 0, y: 400 }, { x: 1000, y: 420 }, 1, -1, [card]);
    expect(line.path.startsWith("M 0 400 C 500 400")).toBe(true);
  });
});
