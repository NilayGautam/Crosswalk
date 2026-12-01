import type { CardColumn } from "@crosswalk/contract";
import { describe, expect, it } from "vitest";
import { aiStepWaiting, readCategories } from "./ai-step";

const column = (name: string, confidential = false): CardColumn => ({
  id: name,
  name,
  madeBy: null,
  replacedBy: null,
  replaces: null,
  wears: null,
  formula: false,
  confidential,
});

const ready = {
  columns: [column("party")],
  name: "kind",
  taken: ["party", "role"],
  categories: ["company", "person"],
  field: "",
  allowUnsure: true,
  allowOther: false,
};

describe("the Classify and Extract panel", () => {
  it("reads one category a line, trimmed, leaving blank lines out", () => {
    expect(readCategories(" company \n\nperson\n  \n")).toEqual(["company", "person"]);
  });

  it("can add a Classify step once it reads a column, has a free name, and its categories", () => {
    expect(aiStepWaiting("classify", ready)).toBeNull();
    expect(aiStepWaiting("classify", { ...ready, columns: [] })).toMatch(/Click the columns/);
    expect(aiStepWaiting("classify", { ...ready, name: " Role " })).toBe(
      "The card has a column with that name.",
    );
    expect(aiStepWaiting("classify", { ...ready, categories: [] })).toBe(
      "Write at least one category.",
    );
    expect(aiStepWaiting("classify", { ...ready, categories: ["Unsure"] })).toBe(
      '"unsure" is offered twice. Keep one.',
    );
  });

  it("refuses Extract on a confidential column, whose text it would need", () => {
    const extract = { ...ready, name: "city", field: "the city" };
    expect(aiStepWaiting("extract", extract)).toBeNull();
    expect(aiStepWaiting("extract", { ...extract, field: " " })).toBe(
      "Say what to find in each row.",
    );
    expect(aiStepWaiting("extract", { ...extract, columns: [column("party", true)] })).toBe(
      "party is confidential, so Extract cannot read it: its values never leave your computer, and a token would hide the text it needs.",
    );
    // Classify can still send a confidential column as tokens.
    expect(aiStepWaiting("classify", { ...ready, columns: [column("party", true)] })).toBeNull();
  });
});
