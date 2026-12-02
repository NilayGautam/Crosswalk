import {
  columnsUsed,
  DEFAULT_AI_MATCH,
  DEFAULT_NAME_MATCH,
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
  bringOverOntoFile,
  bringThroughLink,
  freeFileName,
  joinBringOver,
  linkRunsHere,
  moveOutputColumn,
  rejectFile,
  rejectPart,
  removeCard,
  removeOutputColumn,
  removeStep,
  renameOutputColumn,
  setLinkSeveral,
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
    const restored = toggleRestore(plan, datasets, "cases", id, "gvkey");
    expect(names(restored, "cases")).toEqual(["case_id", "gvkey", "gvkey (cleaned)"]);
    expect(names(toggleRestore(restored, datasets, "cases", id, "gvkey"), "cases")).toEqual([
      "case_id",
      "gvkey",
    ]);
  });
});

describe("restoring keeps what was made on the new column", () => {
  it("keeps a Keep and a Formula made on the cleaned gvkey on it after the old gvkey is restored", () => {
    const cleaned = addStep(emptyPlan(), "cases", {
      tool: "clean",
      column: "gvkey",
      ops: TRIM,
      restored: [],
    });
    const kept = addStep(cleaned.plan, "cases", {
      tool: "keep",
      rule: { kind: "where", expression: '[gvkey] = "1"' },
    }).plan;
    const plan = addStep(kept, "cases", {
      tool: "formula",
      name: "tag",
      expression: '[cases.csv].[gvkey] & "x"',
    }).plan;
    const restored = toggleRestore(plan, datasets, "cases", cleaned.id, "gvkey");
    const [, keep, formula] = restored.cards[0]?.steps ?? [];
    const keepText =
      keep?.tool === "keep" && keep.rule.kind === "where" ? keep.rule.expression : "";
    expect(keepText).toBe('[gvkey (cleaned)] = "1"');
    expect(formula?.tool === "formula" && formula.expression).toBe(
      '[cases.csv].[gvkey (cleaned)] & "x"',
    );
    // The name the Keep reads is the cleaned column's, not the restored one's.
    const state = new PlanReader(restored, datasets).at("cases", 1);
    const [used] = columnsUsed(keepText, "cases.csv");
    expect(liveColumns(state).find((column) => column.name === used)?.id).toBe(cleaned.id);
    // Letting the old column go again gives the formulas their first text back.
    const back = toggleRestore(restored, datasets, "cases", cleaned.id, "gvkey");
    expect(back.cards).toEqual(plan.cards);
  });

  it("restores a column replaced on a card a Bring over made", () => {
    const made = addBringOver(
      emptyPlan(),
      {
        near: "cases",
        far: "firms",
        columns: ["gvkey"],
        pairing: { kind: "columns", left: "gvkey", right: "gvkey", rule: defaultRule("exact") },
        multiple: "all",
        allRows: "new_card",
      },
      "cases.csv",
      "firms.csv",
    );
    expect(names(made.plan, made.cardId)).toEqual(["case_id", "gvkey"]);
    const restored = toggleRestore(made.plan, datasets, made.cardId, made.cardId, "gvkey");
    expect(names(restored, made.cardId)).toEqual(["case_id", "gvkey", "gvkey (brought over)"]);
  });

  it("keeps a Stack pairing the cleaned gvkey after the old gvkey is restored, so no part on it moves", () => {
    const cleaned = addStep(emptyPlan(), "cases", {
      tool: "clean",
      column: "gvkey",
      ops: TRIM,
      restored: [],
    });
    const stack = addDerivedCard(
      cleaned.plan,
      {
        kind: "stack",
        from: [
          { cardId: "cases", afterStep: cleaned.id },
          { cardId: "firms", afterStep: null },
        ],
      },
      "cases and firms",
    );
    const gvkey = `${stack.id}:name:gvkey`;
    const deduped = addStep(stack.plan, stack.id, { tool: "dedupe", columns: [gvkey] });
    const file = addOutputFile(deduped.plan);
    const plan = addOutputColumns(file.plan, datasets, file.id, stack.id, [gvkey]).plan;
    const withFormula = addStep(plan, stack.id, {
      tool: "formula",
      name: "tag",
      expression: '[gvkey] & "x"',
    }).plan;
    const restored = toggleRestore(withFormula, datasets, "cases", cleaned.id, "gvkey");
    expect(restored.outputs).toEqual(withFormula.outputs);
    expect(restored.cards.find((card) => card.id === stack.id)).toEqual(
      withFormula.cards.find((card) => card.id === stack.id),
    );
    expect(names(restored, stack.id)).toEqual([
      "case_id",
      "gvkey",
      "name",
      "gvkey (restored)",
      "source card",
      "tag",
    ]);
    expect(planProblems(restored, datasets)).toEqual([]);
  });
});

describe("restoring reaches the cards that bring the column over", () => {
  it("rewrites a formula on a card that brought the cleaned name over", () => {
    const cleaned = addStep(emptyPlan(), "firms", {
      tool: "clean",
      column: "name",
      ops: TRIM,
      restored: [],
    });
    const brought = addBringOver(
      cleaned.plan,
      {
        near: "cases",
        far: "firms",
        columns: [cleaned.id],
        pairing: { kind: "columns", left: "gvkey", right: "gvkey", rule: defaultRule("exact") },
        multiple: "first",
        allRows: "in_place",
      },
      "cases.csv",
      "firms.csv",
    );
    const plan = addStep(brought.plan, "cases", {
      tool: "formula",
      name: "loud",
      expression: "upper([name])",
    }).plan;
    const restored = toggleRestore(plan, datasets, "firms", cleaned.id, "name");
    expect(names(restored, "cases")).toEqual(["case_id", "gvkey", "name (cleaned)", "loud"]);
    const formula = restored.cards.find((card) => card.id === "cases")?.steps[1];
    expect(formula?.tool === "formula" && formula.expression).toBe("upper([name (cleaned)])");
  });
});

describe("restoring leaves cards that did not bring the column over", () => {
  it("keeps a formula on a card's own name when that card brought only another column", () => {
    const sets: PlanDataset[] = [
      { id: "cases", name: "cases.csv", columns: ["gvkey", "name"] },
      { id: "firms", name: "firms.csv", columns: ["gvkey", "name", "sic"] },
    ];
    const cleaned = addStep(emptyPlan(), "firms", {
      tool: "clean",
      column: "name",
      ops: TRIM,
      restored: [],
    });
    const brought = addBringOver(
      cleaned.plan,
      {
        near: "cases",
        far: "firms",
        columns: ["sic"],
        pairing: { kind: "columns", left: "gvkey", right: "gvkey", rule: defaultRule("exact") },
        multiple: "first",
        allRows: "in_place",
      },
      "cases.csv",
      "firms.csv",
    );
    const plan = addStep(brought.plan, "cases", {
      tool: "formula",
      name: "loud",
      expression: "upper([name])",
    }).plan;
    const restored = toggleRestore(plan, sets, "firms", cleaned.id, "name");
    const formula = restored.cards.find((card) => card.id === "cases")?.steps[1];
    expect(formula?.tool === "formula" && formula.expression).toBe("upper([name])");
  });
});

describe("removing what other parts are on", () => {
  it("takes off the links and marks on a step's columns when the step is undone or rejected", () => {
    const cleaned = addStep(emptyPlan(), "cases", {
      tool: "clean",
      column: "gvkey",
      ops: TRIM,
      restored: [],
    });
    const onNew = addLink(
      cleaned.plan,
      { cardId: "cases", columnId: cleaned.id },
      { cardId: "firms", columnId: "gvkey" },
      defaultRule("exact"),
    ).plan;
    const onOld = addLink(
      onNew,
      { cardId: "cases", columnId: "case_id" },
      { cardId: "firms", columnId: "name" },
      defaultRule("exact"),
    ).plan;
    const plan = toggleMark(onOld, "cases", cleaned.id);
    const undone = undoStep(plan, "cases");
    expect(undone.links.map((link) => link.left.columnId)).toEqual(["case_id"]);
    expect(undone.marks).toEqual([]);
    expect(planProblems(undone, datasets)).not.toContainEqual(expect.stringMatching(/^Link/));

    const proposed = addStep(
      onOld,
      "firms",
      { tool: "formula", name: "x", expression: "[name]" },
      { status: "proposed", createdBy: "ai" },
    );
    const linked = addLink(
      proposed.plan,
      { cardId: "firms", columnId: proposed.id },
      { cardId: "cases", columnId: "gvkey" },
      defaultRule("exact"),
    ).plan;
    expect(rejectPart(linked, proposed.id).links).toEqual(onOld.links);
  });

  it("takes off the links and marks on a card when it is removed", () => {
    const made = addDerivedCard(
      emptyPlan(),
      {
        kind: "count",
        from: { cardId: "cases", afterStep: null },
        groupBy: ["gvkey"],
        summaries: [{ id: "n", kind: "rows", column: null, name: "cases" }],
      },
      "cases by gvkey",
    );
    const linked = addLink(
      made.plan,
      { cardId: made.id, columnId: "gvkey" },
      { cardId: "firms", columnId: "gvkey" },
      defaultRule("exact"),
    ).plan;
    const removed = removeCard(toggleMark(linked, made.id, null), made.id);
    expect(removed.links).toEqual([]);
    expect(removed.marks).toEqual([]);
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
    const first = addOutputColumns(plan, datasets, id, "cases", ["case_id", "gvkey"]);
    expect(first.added).toBe(2);
    expect(first.plan.outputs[0]?.cardId).toBe("cases");
    const again = addOutputColumns(first.plan, datasets, id, "cases", ["case_id"]);
    expect(again.added).toBe(0);
    const other = addOutputColumns(first.plan, datasets, id, "firms", ["name"]);
    expect(other.needsBringOver).toBe(true);
    expect(other.plan).toBe(first.plan);
    expect(planProblems(first.plan, datasets)).toEqual([]);
  });

  it("does not put a column on a file twice when the file has it under the id it had before a Clean", () => {
    const { plan, id } = addOutputFile(emptyPlan());
    const filled = addOutputColumns(plan, datasets, id, "cases", ["gvkey"]).plan;
    const cleaned = addStep(filled, "cases", {
      tool: "clean",
      column: "gvkey",
      ops: TRIM,
      restored: [],
    });
    const again = addOutputColumns(cleaned.plan, datasets, id, "cases", [cleaned.id]);
    expect(again.added).toBe(0);
    expect(planProblems(again.plan, datasets)).toEqual([]);
  });

  it("moves a file onto the new card a Bring over keeping every partner makes, with the brought column on it", () => {
    const { plan, id } = addOutputFile(emptyPlan());
    const filled = addOutputColumns(plan, datasets, id, "cases", ["case_id", "gvkey"]).plan;
    const cleaned = addStep(filled, "cases", {
      tool: "clean",
      column: "gvkey",
      ops: TRIM,
      restored: [],
    });
    const made = bringOverOntoFile(
      cleaned.plan,
      datasets,
      id,
      {
        near: "cases",
        far: "firms",
        columns: ["name"],
        pairing: {
          kind: "columns",
          left: cleaned.id,
          right: "gvkey",
          rule: defaultRule("exact"),
        },
        multiple: "all",
        allRows: "new_card",
      },
      "cases.csv",
      "firms.csv",
    );
    const file = made.plan.outputs[0];
    expect(file?.cardId).toBe(made.cardId);
    const state = new PlanReader(made.plan, datasets).final(made.cardId);
    expect(
      file?.columns.map(
        (column) => liveColumns(state).find((item) => item.id === column.columnId)?.name,
      ),
    ).toEqual(["case_id", "gvkey", "name"]);
    expect(planProblems(made.plan, datasets)).toEqual([]);
  });

  it("moves, renames, and removes a file's columns, and a file with none has no card", () => {
    const { plan, id } = addOutputFile(emptyPlan());
    const filled = addOutputColumns(plan, datasets, id, "cases", ["case_id", "gvkey"]).plan;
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

  it("rejects a proposed file column with the sort on it, leaving nothing to block Run", () => {
    const { plan, id } = addOutputFile(emptyPlan());
    const filled = addOutputColumns(plan, datasets, id, "cases", ["case_id"]).plan;
    const proposed: Plan = {
      ...filled,
      outputs: filled.outputs.map((file) => ({
        ...file,
        columns: file.columns.map((column) => ({
          ...column,
          status: "proposed" as const,
          createdBy: "ai" as const,
        })),
        order: [{ columnId: "case_id", direction: "asc" as const }],
      })),
    };
    const column = proposed.outputs[0]?.columns[0]?.id ?? "";
    const rejected = rejectPart(proposed, column);
    expect(rejected.outputs[0]).toMatchObject({ columns: [], order: [], cardId: null });
    expect(planProblems(rejected, datasets)).not.toContainEqual(
      expect.stringMatching(/sorted by a column/),
    );
  });

  it("marks a column confidential and takes the mark off again", () => {
    const marked = toggleMark(emptyPlan(), "cases", "gvkey");
    const state = new PlanReader(marked, datasets).final("cases");
    expect(state.columns.find((column) => column.id === "gvkey")?.confidential).toBe(true);
    expect(toggleMark(marked, "cases", "gvkey").marks).toEqual([]);
  });
});

describe("a later column joins the Bring over already on the file's card", () => {
  const sets: PlanDataset[] = [
    { id: "cases", name: "cases.csv", columns: ["case_id", "gvkey", "conm"] },
    { id: "firms", name: "firms.csv", columns: ["gvkey", "tic", "conm", "sic", "naics"] },
  ];
  const choice = (
    columns: string[],
    multiple: "first" | "list" | "all" | "count",
    near = "cases",
  ) => ({
    near,
    far: "firms",
    columns,
    pairing: {
      kind: "columns" as const,
      left: "gvkey",
      right: "gvkey",
      rule: defaultRule("exact"),
    },
    multiple,
    allRows: "in_place" as const,
  });
  const bring = (multiple: "first" | "list" | "all" | "count") => {
    const made = addBringOver(emptyPlan(), choice(["tic"], multiple), "cases.csv", "firms.csv");
    const file = addOutputFile(made.plan);
    const put = addOutputColumns(file.plan, sets, file.id, "cases", ["case_id"]).plan;
    const onFile = addOutputColumns(put, sets, file.id, "cases", made.columnIds).plan;
    return { plan: onFile, fileId: file.id, stepId: made.stepId ?? "" };
  };
  // The file's own order, by the name each of its columns has on the card.
  const fileNames = (plan: Plan, fileId: string) => {
    const card = new PlanReader(plan, sets).final("cases").columns;
    return (plan.outputs.find((file) => file.id === fileId)?.columns ?? []).map(
      (item) => card.find((column) => column.id === item.columnId)?.name,
    );
  };
  const stepOf = (plan: Plan) => plan.cards.find((card) => card.id === "cases")?.steps ?? [];

  it("adds the column to that Bring over and the file's end, leaving one Bring over", () => {
    const { plan, fileId, stepId } = bring("first");
    const moved = moveOutputColumn(plan, fileId, plan.outputs[0]?.columns[0]?.id ?? "", 1);
    expect(fileNames(moved, fileId)).toEqual(["tic", "case_id"]);
    const joined = joinBringOver(moved, sets, fileId, "firms", ["sic"]);
    expect(joined).toMatchObject({ added: 1, names: ["sic"], number: 1 });
    const next = joined?.plan ?? moved;
    expect(stepOf(next)).toHaveLength(1);
    expect(stepOf(next)[0]).toMatchObject({ id: stepId, columns: ["tic", "sic"] });
    expect(fileNames(next, fileId)).toEqual(["tic", "case_id", "sic"]);
    expect(planProblems(next, sets)).toEqual([]);
  });

  it("asks the dialog when a name is on the file's card, a count is brought, or two Bring overs exist", () => {
    const { plan, fileId } = bring("first");
    expect(joinBringOver(plan, sets, fileId, "firms", ["conm"])).toBeNull();
    expect(joinBringOver(plan, sets, fileId, "firms", ["sic", "conm"])).toBeNull();
    const counted = bring("count");
    expect(joinBringOver(counted.plan, sets, counted.fileId, "firms", ["sic"])).toBeNull();
    const twice = addBringOver(plan, choice(["sic"], "first"), "cases.csv", "firms.csv").plan;
    expect(joinBringOver(twice, sets, fileId, "firms", ["naics"])).toBeNull();
  });

  it("asks the dialog when a later Clean renamed away the name the column would take", () => {
    const { plan, fileId } = bring("first");
    const renamed = addStep(plan, "cases", {
      tool: "clean",
      column: "conm",
      ops: { ...TRIM, rename: "old_conm" },
      restored: [],
    }).plan;
    expect(names(renamed, "cases")).not.toContain("conm");
    expect(joinBringOver(renamed, sets, fileId, "firms", ["conm"])).toBeNull();
  });

  it("joins a name a Clean renamed away before the Bring over, which no output reads", () => {
    const renamed = addStep(emptyPlan(), "cases", {
      tool: "clean",
      column: "conm",
      ops: { ...TRIM, rename: "old_conm" },
      restored: [],
    }).plan;
    const made = addBringOver(renamed, choice(["tic"], "first"), "cases.csv", "firms.csv");
    const file = addOutputFile(made.plan);
    const put = addOutputColumns(file.plan, sets, file.id, "cases", ["case_id"]).plan;
    const onFile = addOutputColumns(put, sets, file.id, "cases", made.columnIds).plan;
    const joined = joinBringOver(onFile, sets, file.id, "firms", ["conm"]);
    expect(joined).toMatchObject({ added: 1, names: ["conm"] });
    expect(planProblems(joined?.plan ?? onFile, sets)).toEqual([]);
  });

  it("asks the dialog when a Stack made after the Bring over has the name, and not when made before", () => {
    const { plan, fileId, stepId } = bring("first");
    const stackFrom = (afterStep: string | null) =>
      addDerivedCard(
        plan,
        {
          kind: "stack",
          from: [
            { cardId: "cases", afterStep },
            { cardId: "firms", afterStep: null },
          ],
        },
        "cases and firms",
      ).plan;
    expect(joinBringOver(stackFrom(stepId), sets, fileId, "firms", ["sic"])).toBeNull();
    expect(joinBringOver(stackFrom(null), sets, fileId, "firms", ["sic"])?.added).toBe(1);
  });

  it("asks the dialog on a derived card when the source card had the name", () => {
    const made = addBringOver(
      emptyPlan(),
      { ...choice(["tic"], "all", "cases"), allRows: "new_card" as const },
      "cases.csv",
      "firms.csv",
    );
    const file = addOutputFile(made.plan);
    const first = addOutputColumns(file.plan, sets, file.id, made.cardId, ["case_id"]).plan;
    expect(joinBringOver(first, sets, file.id, "firms", ["conm"])).toBeNull();
  });

  it("leaves a Bring over that runs only online unchanged", () => {
    const { plan, fileId, stepId } = bring("first");
    expect(joinBringOver(plan, sets, fileId, "firms", ["sic"], new Set([stepId]))).toBeNull();
  });

  it("puts back a brought column the file lost without growing the Bring over", () => {
    const { plan, fileId, stepId } = bring("list");
    const column = plan.outputs[0]?.columns.find((item) => item.columnId === `${stepId}:0`);
    const lost = removeOutputColumn(plan, fileId, column?.id ?? "");
    const back = joinBringOver(lost, sets, fileId, "firms", ["tic"]);
    expect(back).toMatchObject({ added: 1, names: ["tic"] });
    expect(stepOf(back?.plan ?? lost)[0]).toMatchObject({ columns: ["tic"] });
    expect(back?.plan.outputs[0]?.columns.map((item) => item.columnId)).toEqual([
      "case_id",
      `${stepId}:0`,
    ]);
  });

  it("does not bring a column twice when a Clean gave it a new id on the far card", () => {
    const { plan, fileId } = bring("first");
    const cleaned = addStep(plan, "firms", {
      tool: "clean",
      column: "tic",
      ops: TRIM,
      restored: [],
    });
    const joined = joinBringOver(cleaned.plan, sets, fileId, "firms", [cleaned.id]);
    expect(joined).toMatchObject({ added: 0, names: [] });
    expect(stepOf(joined?.plan ?? plan)[0]).toMatchObject({ columns: ["tic"] });
  });

  it("joins the Bring over that made the file's card, by the card's id", () => {
    const made = addBringOver(
      emptyPlan(),
      { ...choice(["tic"], "all", "cases"), allRows: "new_card" as const },
      "cases.csv",
      "firms.csv",
    );
    const file = addOutputFile(made.plan);
    const first = addOutputColumns(file.plan, sets, file.id, made.cardId, ["case_id"]).plan;
    const joined = joinBringOver(first, sets, file.id, "firms", ["sic"]);
    const card = joined?.plan.cards.find((item) => item.id === made.cardId);
    expect(joined?.added).toBe(1);
    expect(card?.origin).toMatchObject({ kind: "bring_over", columns: ["tic", "sic"] });
    expect(joined?.plan.outputs[0]?.columns.map((item) => item.columnId)).toEqual([
      "case_id",
      `${made.cardId}:1`,
    ]);
  });
});

describe("a link's answer to several partners", () => {
  const sets: PlanDataset[] = [
    { id: "cases", name: "cases.csv", columns: ["case_id", "gvkey"] },
    { id: "firms", name: "firms.csv", columns: ["gvkey", "tic", "conm"] },
  ];
  // CROS-63 part 2: one click through an answered link, drawn from the file's card.
  const drawn = (several: "first" | "list" | null, from = "cases", to = "firms") => {
    const made = addLink(
      emptyPlan(),
      { cardId: from, columnId: "gvkey" },
      { cardId: to, columnId: "gvkey" },
      defaultRule("exact"),
    );
    const answered =
      several === null ? made.plan : setLinkSeveral(made.plan, made.id ?? "", several);
    const file = addOutputFile(answered);
    const put = addOutputColumns(file.plan, sets, file.id, "cases", ["case_id"]).plan;
    return { plan: put, fileId: file.id, linkId: made.id ?? "" };
  };

  it("puts a column on the file through the link with the link's answer, then a second joins the same Bring over", () => {
    const { plan, fileId, linkId } = drawn("list");
    const first = bringThroughLink(plan, sets, fileId, "firms", ["tic"]);
    expect(first).not.toBeNull();
    const step = first?.plan.cards.find((card) => card.id === "cases")?.steps[0];
    expect(step).toMatchObject({
      tool: "bring_over",
      multiple: "list",
      pairing: { kind: "link", linkId },
      columns: ["tic"],
    });
    const second = joinBringOver(first?.plan ?? plan, sets, fileId, "firms", ["conm"]);
    expect(second?.names).toEqual(["conm"]);
    expect(second?.plan.cards.find((card) => card.id === "cases")?.steps).toHaveLength(1);
    expect(planProblems(second?.plan ?? plan, sets)).toEqual([]);
  });

  it("asks the dialog while the link has no answer, is proposed, or is drawn from the other card", () => {
    const open = drawn(null);
    expect(bringThroughLink(open.plan, sets, open.fileId, "firms", ["tic"])).toBeNull();
    const proposed = drawn("first");
    const asProposed = {
      ...proposed.plan,
      links: proposed.plan.links.map((link) => ({ ...link, status: "proposed" as const })),
    };
    expect(bringThroughLink(asProposed, sets, proposed.fileId, "firms", ["tic"])).toBeNull();
    const reverse = drawn("first", "firms", "cases");
    expect(bringThroughLink(reverse.plan, sets, reverse.fileId, "firms", ["tic"])).toBeNull();
  });

  it("asks the dialog when the link does not run here, or two links join the cards", () => {
    const { plan, fileId } = drawn("first");
    expect(bringThroughLink(plan, sets, fileId, "firms", ["tic"], () => false)).toBeNull();
    const twice = addLink(
      plan,
      { cardId: "cases", columnId: "case_id" },
      { cardId: "firms", columnId: "conm" },
      defaultRule("exact"),
    ).plan;
    expect(bringThroughLink(twice, sets, fileId, "firms", ["tic"])).toBeNull();
  });

  it("asks the dialog when the file's card has a Bring over from that card, or a name it already has", () => {
    // Captain's choice on the review of this change: open the dialog in both cases.
    const { plan, fileId } = drawn("first");
    const through = bringThroughLink(plan, sets, fileId, "firms", ["tic"])?.plan ?? plan;
    expect(bringThroughLink(through, sets, fileId, "firms", ["conm"])).toBeNull();
    expect(bringThroughLink(plan, sets, fileId, "firms", ["gvkey"])).toBeNull();
  });

  it("is not stopped for good by a counting Bring over, which the join does not count", () => {
    const counted = addBringOver(
      drawn("first").plan,
      {
        near: "cases",
        far: "firms",
        columns: [],
        pairing: { kind: "columns", left: "gvkey", right: "gvkey", rule: defaultRule("exact") },
        multiple: "count",
        allRows: "in_place",
      },
      "cases.csv",
      "firms.csv",
    );
    const file = addOutputFile(counted.plan);
    const put = addOutputColumns(file.plan, sets, file.id, "cases", ["case_id"]).plan;
    const first = joinBringOver(put, sets, file.id, "firms", ["tic"]);
    expect(first).toBeNull();
    const own = addBringOver(
      put,
      {
        near: "cases",
        far: "firms",
        columns: ["tic"],
        pairing: { kind: "columns", left: "gvkey", right: "gvkey", rule: defaultRule("exact") },
        multiple: "first",
        allRows: "in_place",
      },
      "cases.csv",
      "firms.csv",
    );
    const onFile = addOutputColumns(own.plan, sets, file.id, "cases", own.columnIds).plan;
    expect(joinBringOver(onFile, sets, file.id, "firms", ["conm"])?.names).toEqual(["conm"]);
  });

  it("changes the Bring overs through the link when the answer changes, and no others", () => {
    const { plan, fileId, linkId } = drawn("first");
    const through = bringThroughLink(plan, sets, fileId, "firms", ["tic"])?.plan ?? plan;
    const own = addBringOver(
      through,
      {
        near: "cases",
        far: "firms",
        columns: ["conm"],
        pairing: {
          kind: "columns",
          left: "gvkey",
          right: "gvkey",
          rule: defaultRule("exact"),
        },
        multiple: "first",
        allRows: "in_place",
      },
      "cases.csv",
      "firms.csv",
    ).plan;
    const changed = setLinkSeveral(own, linkId, "list");
    const steps = changed.cards.find((card) => card.id === "cases")?.steps ?? [];
    expect(steps.map((step) => step.tool === "bring_over" && step.multiple)).toEqual([
      "list",
      "first",
    ]);
    expect(changed.links[0]?.several).toBe("list");
  });
});

describe("a link used for a new Bring over on the offline page", () => {
  // CROS-63 part 2: a link whose name match ends with an AI step cannot run offline.
  const { rule } = { rule: defaultRule("name_match") };
  const made = (ai: boolean) => {
    const base = addLink(
      emptyPlan(),
      { cardId: "cases", columnId: "conm" },
      { cardId: "firms", columnId: "conm" },
      {
        ...rule,
        nameMatch: {
          ...(rule.nameMatch ?? DEFAULT_NAME_MATCH),
          depth: { fuzzy: null, ai: ai ? DEFAULT_AI_MATCH : null },
        },
      },
    );
    const link = base.plan.links[0];
    if (link === undefined) {
      throw new Error("no link");
    }
    return link;
  };

  it("runs offline without an AI step, and only online with one", () => {
    expect(linkRunsHere(made(false), true)).toBe(true);
    expect(linkRunsHere(made(true), true)).toBe(false);
    expect(linkRunsHere(made(true), false)).toBe(true);
  });
});
