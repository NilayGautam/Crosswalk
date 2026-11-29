import type { CardColumn } from "@crosswalk/contract";
import { describe, expect, it } from "vitest";
import { moveReviewed, type PairsCard, startReviewed } from "./reviewed";

const column = (id: string): CardColumn => ({
  id,
  name: id,
  madeBy: null,
  replacedBy: null,
  replaces: null,
  wears: null,
  formula: false,
  confidential: false,
});

const card = (id: string, ...columns: string[]): PairsCard => ({
  id,
  name: `${id}.csv`,
  columns: columns.map(column),
});

describe("the reviewed pairs a name match starts with", () => {
  it("takes the first card that is not being matched, its first two columns, and no verdict", () => {
    const cards = [card("cases", "a", "b"), card("checked", "ours", "theirs", "verdict")];
    expect(startReviewed(cards, ["cases", "firms"])).toEqual({
      cardId: "checked",
      nearColumn: "ours",
      farColumn: "theirs",
      verdictColumn: null,
    });
  });

  it("falls back to a matched card, and is null with no card to take", () => {
    expect(startReviewed([card("cases", "a", "b")], ["cases"])?.cardId).toBe("cases");
    expect(startReviewed([], ["cases"])).toBeNull();
  });
});

describe("moving the reviewed pairs to another card", () => {
  const reviewed = {
    cardId: "checked",
    nearColumn: "ours",
    farColumn: "theirs",
    verdictColumn: "verdict",
  };

  it("keeps the columns the new card has too", () => {
    expect(moveReviewed(reviewed, card("again", "x", "theirs", "verdict", "ours"))).toEqual({
      cardId: "again",
      nearColumn: "ours",
      farColumn: "theirs",
      verdictColumn: "verdict",
    });
  });

  it("starts the others over, with no verdict", () => {
    expect(moveReviewed(reviewed, card("other", "x", "y"))).toEqual({
      cardId: "other",
      nearColumn: "x",
      farColumn: "y",
      verdictColumn: null,
    });
  });
});
