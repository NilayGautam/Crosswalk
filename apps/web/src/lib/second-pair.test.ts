import { type CardColumn, type CardState, defaultRule, type Link } from "@crosswalk/contract";
import { describe, expect, it } from "vitest";
import { dropArm, guessSecondPair } from "./second-pair";

const columns = (...names: string[]): CardColumn[] =>
  names.map((name) => ({
    id: `id-${name}`,
    name,
    madeBy: null,
    replacedBy: null,
    replaces: null,
  })) as CardColumn[];

describe("guessSecondPair", () => {
  it("offers the first column both cards name alike, other than the keys", () => {
    const left = columns("firm_id", "name", "Year", "state");
    const right = columns("firm_id", "year ", "state", "sales");
    expect(guessSecondPair(left, right, { left: "id-firm_id", right: "id-firm_id" })).toEqual({
      left: "id-Year",
      right: "id-year ",
    });
  });

  it("offers each card's first column that is not its key when no names agree", () => {
    const left = columns("id", "fyear");
    const right = columns("sales", "gvkey", "year");
    expect(guessSecondPair(left, right, { left: "id-id", right: "id-gvkey" })).toEqual({
      left: "id-fyear",
      right: "id-sales",
    });
  });

  it("falls back to the key when a card has no other column", () => {
    const left = columns("id");
    const right = columns("id", "year");
    expect(guessSecondPair(left, right, { left: "id-id", right: "id-id" })).toEqual({
      left: "id-id",
      right: "id-year",
    });
  });
});

const card = (name: string, ...names: string[]) => ({
  name,
  state: { columns: columns(...names), redirects: new Map() } as CardState,
});

function link(kind: Link["rule"]["kind"] = "exact", second: Link["rule"]["confirmWith"] = null) {
  return {
    id: "L",
    status: "confirmed",
    createdBy: "user",
    number: 1,
    color: 0,
    left: { cardId: "panel", columnId: "id-firm_id" },
    right: { cardId: "extra", columnId: "id-gvkey" },
    rule: {
      ...defaultRule(kind, { left: "id-filed", right: "id-start" }),
      confirmWith: second,
    },
    note: "",
  } satisfies Link;
}

describe("dropArm", () => {
  const panel = card("panel.csv", "firm_id", "year", "filed");
  const extra = card("extra.csv", "gvkey", "Year", "fyear", "start");

  it("takes the other card's column of the same name with the first arm", () => {
    const made = dropArm(link(), panel, extra, { cardId: "panel", columnId: "id-year" }, null);
    expect(made).toMatchObject({
      outcome: "set",
      confirmWith: { left: "id-year", right: "id-Year" },
      message: "Link 1 now also needs year of panel.csv and Year of extra.csv to agree.",
    });
  });

  it("holds the first arm when no name agrees, and makes the pair with the second", () => {
    const first = dropArm(link(), panel, extra, { cardId: "extra", columnId: "id-fyear" }, null);
    expect(first).toMatchObject({
      outcome: "pending",
      arm: { linkId: "L", side: "right", columnId: "id-fyear" },
    });
    const arm = first.outcome === "pending" ? first.arm : null;
    const second = dropArm(link(), panel, extra, { cardId: "panel", columnId: "id-filed" }, arm);
    expect(second).toMatchObject({
      outcome: "set",
      confirmWith: { left: "id-filed", right: "id-fyear" },
    });
    // An arm held for another link is not this link's.
    const others = arm === null ? null : { ...arm, linkId: "other" };
    expect(
      dropArm(link(), panel, extra, { cardId: "panel", columnId: "id-filed" }, others).outcome,
    ).toBe("pending");
  });

  it("moves one arm of a pair the link has, and keeps the other", () => {
    const has = link("normalized_id", { left: "id-year", right: "id-Year" });
    expect(
      dropArm(has, panel, extra, { cardId: "extra", columnId: "id-fyear" }, null),
    ).toMatchObject({ outcome: "set", confirmWith: { left: "id-year", right: "id-fyear" } });
  });

  it("refuses the key, another card, and a link of a kind with no second pair", () => {
    const refused = (made: ReturnType<typeof dropArm>) =>
      made.outcome === "refused" ? made.message : made.outcome;
    expect(
      refused(dropArm(link(), panel, extra, { cardId: "panel", columnId: "id-firm_id" }, null)),
    ).toBe("firm_id is already the key of Link 1. Drop the arm on another column, such as a year.");
    expect(
      refused(dropArm(link(), panel, extra, { cardId: "third", columnId: "id-year" }, null)),
    ).toBe("Link 1 joins panel.csv and extra.csv, so its arms go to their columns only.");
    expect(
      refused(
        dropArm(link("time_aware"), panel, extra, { cardId: "panel", columnId: "id-year" }, null),
      ),
    ).toBe(
      "Link 1 is time-aware, and only an exact link or a cleaned ID takes a second pair of columns.",
    );
    expect(
      refused(dropArm(link(), panel, extra, { cardId: "panel", columnId: "id-gone" }, null)),
    ).toBe("That column of panel.csv is going away, so Link 1 cannot use it.");
  });
});
