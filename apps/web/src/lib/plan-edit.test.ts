import {
  defaultRule,
  emptyPlan,
  liveColumns,
  type Plan,
  type PlanDataset,
  PlanReader,
  planProblems,
} from "@crosswalk/contract";
import { describe, expect, it } from "vitest";
import {
  acceptFile,
  acceptPart,
  addBringOver,
  addDerivedCard,
  addLink,
  addOutputColumns,
  addOutputFile,
  addStep,
  freeFileName,
  moveOutputColumn,
  rejectFile,
  rejectPart,
  removeOutputColumn,
  removeStep,
  renameOutputColumn,
  toggleMark,
  toggleRestore,
  undoStep,
} from "./plan-edit";

const datasets: PlanDataset[] = [
  { id: "cases", name: "cases.csv", columns: ["case_id", "gvkey"] },
  { id: "firms", name: "firms.csv", columns: ["gvkey", "name"] },
];

const TRIM = {
  trim: true,
  case: null,
  padZerosTo: null,
  stripPunctuation: false,
  stripLegalSuffixes: false,
  standardizeNames: false,
  parseDate: null,
  takeYear: false,
  rename: null,
};

function names(plan: Plan, cardId: string): string[] {
  return liveColumns(new PlanReader(plan, datasets).final(cardId)).map((column) => column.name);
}

describe("steps on a card", () => {
  it("gives a dataset's card an entry once a step is added, and none once the last is removed", () => {
    const { plan, id } = addStep(emptyPlan(), "cases", {
      tool: "clean",
      column: "gvkey",
      ops: TRIM,
      restored: [],
    });
    expect(plan.cards.map((card) => [card.id, card.steps.length])).toEqual([["cases", 1]]);
    expect(removeStep(plan, "cases", id).cards).toEqual([]);
    expect(undoStep(plan, "cases").cards).toEqual([]);
  });

  it("restores a replaced column with one toggle, and lets it go with another", () => {
    const { plan, id } = addStep(emptyPlan(), "cases", {
      tool: "clean",
      column: "gvkey",
      ops: TRIM,
      restored: [],
    });
    expect(names(plan, "cases")).toEqual(["case_id", "gvkey"]);
    const restored = toggleRestore(plan, "cases", id, "gvkey");
    expect(names(restored, "cases")).toEqual(["case_id", "gvkey", "gvkey (cleaned)"]);
    expect(names(toggleRestore(restored, "cases", id, "gvkey"), "cases")).toEqual([
      "case_id",
      "gvkey",
    ]);
  });
});

describe("derived cards and Bring over", () => {
  it("starts a derived card after the source card's last step", () => {
    const first = addStep(emptyPlan(), "cases", { tool: "dedupe", columns: ["gvkey"] });
    const { plan, id } = addDerivedCard(
      first.plan,
      {
        kind: "count",
        from: { cardId: "cases", afterStep: first.id },
        groupBy: ["gvkey"],
        summaries: [{ id: "n", kind: "rows", column: null, name: "cases" }],
      },
      "cases by gvkey",
    );
    expect(names(plan, id)).toEqual(["gvkey", "cases"]);
  });

  it("brings columns over as a step, wearing the link's number when paired through one", () => {
    const linked = addLink(
      emptyPlan(),
      { cardId: "cases", columnId: "gvkey" },
      { cardId: "firms", columnId: "gvkey" },
      defaultRule("exact"),
    );
    const made = addBringOver(
      linked.plan,
      {
        near: "cases",
        far: "firms",
        columns: ["name"],
        pairing: { kind: "link", linkId: linked.id ?? "" },
        multiple: "first",
        allRows: "in_place",
      },
      "cases.csv",
      "firms.csv",
    );
    expect(made.cardId).toBe("cases");
    expect(made.columnIds).toEqual([`${made.stepId}:0`]);
    expect(names(made.plan, "cases")).toEqual(["case_id", "gvkey", "name"]);
    const brought = new PlanReader(made.plan, datasets).final("cases").columns.at(-1);
    expect(brought?.wears).toEqual({ number: 1, color: 0 });
  });

  it("keeps every partner as a new card beside the near card, leaving the near card as it was", () => {
    const made = addBringOver(
      emptyPlan(),
      {
        near: "cases",
        far: "firms",
        columns: ["name"],
        pairing: { kind: "columns", left: "gvkey", right: "gvkey", rule: defaultRule("exact") },
        multiple: "all",
        allRows: "new_card",
      },
      "cases.csv",
      "firms.csv",
    );
    expect(made.stepId).toBeNull();
    expect(names(made.plan, "cases")).toEqual(["case_id", "gvkey"]);
    expect(names(made.plan, made.cardId)).toEqual(["case_id", "gvkey", "name"]);
    expect(made.plan.cards.find((card) => card.id === made.cardId)?.name).toBe(
      "cases.csv with firms.csv",
    );
  });
});

describe("links", () => {
  it("gives back the link two columns already have, in either direction", () => {
    const left = { cardId: "cases", columnId: "gvkey" };
    const right = { cardId: "firms", columnId: "gvkey" };
    const first = addLink(emptyPlan(), left, right, defaultRule("exact"));
    const again = addLink(first.plan, right, left, defaultRule("exact"));
    expect(again.id).toBe(first.id);
    expect(again.plan.links).toHaveLength(1);
    expect(addLink(emptyPlan(), left, left, defaultRule("exact")).id).toBeNull();
  });
});

describe("output files", () => {
  it("names a new file apart from the others", () => {
    const one = addOutputFile(emptyPlan()).plan;
    expect(freeFileName(one)).toBe("output 2");
  });

  it("ties a file to the card of its first column, and asks for a Bring over for another card's", () => {
    const { plan, id } = addOutputFile(emptyPlan());
    const first = addOutputColumns(plan, id, "cases", ["case_id", "gvkey"]);
    expect(first.added).toBe(2);
    expect(first.plan.outputs[0]?.cardId).toBe("cases");
    const again = addOutputColumns(first.plan, id, "cases", ["case_id"]);
    expect(again.added).toBe(0);
    const other = addOutputColumns(first.plan, id, "firms", ["name"]);
    expect(other.needsBringOver).toBe(true);
    expect(other.plan).toBe(first.plan);
    expect(planProblems(first.plan, datasets)).toEqual([]);
  });

  it("moves, renames, and removes a file's columns, and a file with none has no card", () => {
    const { plan, id } = addOutputFile(emptyPlan());
    const filled = addOutputColumns(plan, id, "cases", ["case_id", "gvkey"]).plan;
    const [a, b] = filled.outputs[0]?.columns ?? [];
    const moved = moveOutputColumn(filled, id, b?.id ?? "", -1);
    expect(moved.outputs[0]?.columns.map((column) => column.columnId)).toEqual([
      "gvkey",
      "case_id",
    ]);
    const renamed = renameOutputColumn(moved, id, a?.id ?? "", "case");
    expect(renamed.outputs[0]?.columns.find((column) => column.id === a?.id)?.name).toBe("case");
    const emptied = removeOutputColumn(
      removeOutputColumn(renamed, id, a?.id ?? ""),
      id,
      b?.id ?? "",
    );
    expect(emptied.outputs[0]?.cardId).toBeNull();
  });

  it("takes or drops a proposed file name and format", () => {
    const { plan, id } = addOutputFile(emptyPlan());
    const proposed: Plan = {
      ...plan,
      outputs: plan.outputs.map((file) => ({
        ...file,
        proposedFile: { status: "proposed", createdBy: "ai", fileName: "panel", format: "xlsx" },
      })),
    };
    expect(acceptFile(proposed, id).outputs[0]).toMatchObject({
      fileName: "panel",
      format: "xlsx",
    });
    expect(acceptFile(proposed, id).outputs[0]?.proposedFile).toBeUndefined();
    expect(rejectFile(proposed, id).outputs[0]?.fileName).toBe("output");
  });
});

describe("proposals and marks", () => {
  it("accepts a proposed part where it sits, and rejects only what is still proposed", () => {
    const made = addStep(
      emptyPlan(),
      "cases",
      { tool: "sample", size: { kind: "rows", rows: 5 }, seed: 3 },
      { status: "proposed", createdBy: "ai" },
    );
    expect(acceptPart(made.plan, made.id).cards[0]?.steps[0]?.status).toBe("confirmed");
    expect(rejectPart(made.plan, made.id).cards).toEqual([]);
    const accepted = acceptPart(made.plan, made.id);
    expect(rejectPart(accepted, made.id)).toEqual(accepted);
  });

  it("marks a column confidential and takes the mark off again", () => {
    const marked = toggleMark(emptyPlan(), "cases", "gvkey");
    const state = new PlanReader(marked, datasets).final("cases");
    expect(state.columns.find((column) => column.id === "gvkey")?.confidential).toBe(true);
    expect(toggleMark(marked, "cases", "gvkey").marks).toEqual([]);
  });
});
