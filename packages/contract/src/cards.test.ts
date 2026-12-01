import { describe, expect, it } from "vitest";
import {
  liveColumns,
  type PlanDataset,
  PlanReader,
  planProblems,
  resolveColumn,
  rowMeaning,
  stackGaps,
} from "./cards";
import {
  type Card,
  type CardOrigin,
  CLASSIFY_PROMPT_VERSION,
  type CleanOps,
  DEFAULT_NAME_MATCH,
  defaultRule,
  EXTRACT_PROMPT_VERSION,
  emptyPlan,
  type Plan,
  type Step,
} from "./plan";

const datasets: PlanDataset[] = [
  { id: "cases", name: "cases.csv", columns: ["case_id", "gvkey", "filed", "closed"] },
  { id: "firms", name: "firms.csv", columns: ["gvkey", "name", "state"] },
  { id: "secret", name: "secret.csv", columns: ["gvkey", "salary"], confidential: true },
  { id: "checked", name: "checked.csv", columns: ["ours", "theirs", "verdict"] },
];

const by = { status: "confirmed", createdBy: "user" } as const;

function datasetCard(id: string, steps: Step[]): Card {
  return { id, ...by, name: null, origin: { kind: "dataset", datasetId: id }, steps };
}

function derived(id: string, origin: CardOrigin, steps: Step[] = []): Card {
  return { id, ...by, name: id, origin, steps };
}

const NO_OPS: CleanOps = {
  trim: false,
  case: null,
  padZerosTo: null,
  stripPunctuation: false,
  stripLegalSuffixes: false,
  standardizeNames: false,
  parseDate: null,
  takeYear: false,
  rename: null,
};

function clean(id: string, column: string, ops: Partial<CleanOps>, restored: string[] = []): Step {
  return { id, ...by, tool: "clean", column, ops: { ...NO_OPS, ...ops }, restored };
}

function bring(
  id: string,
  far: string,
  columns: string[],
  extra: Partial<Extract<Step, { tool: "bring_over" }>> = {},
): Step {
  return {
    id,
    ...by,
    tool: "bring_over",
    far,
    columns,
    pairing: { kind: "columns", left: "gvkey", right: "gvkey", rule: defaultRule("exact") },
    multiple: "first",
    number: 1,
    color: 0,
    restored: [],
    ...extra,
  };
}

function plan(cards: Card[], change: (plan: Plan) => void = () => undefined): Plan {
  const made = { ...emptyPlan(), cards };
  made.outputs.push({
    id: "file",
    ...by,
    fileName: "out",
    format: "csv",
    cardId: "cases",
    columns: [{ id: "o1", ...by, columnId: "case_id", name: null }],
    order: [],
  });
  change(made);
  return made;
}

function names(made: Plan, cardId: string): string[] {
  return liveColumns(new PlanReader(made, datasets).final(cardId)).map((column) => column.name);
}

describe("a card as it stands after its steps", () => {
  it("is a dataset's columns when the Plan has no entry for its card", () => {
    expect(names(emptyPlan(), "firms")).toEqual(["gvkey", "name", "state"]);
  });

  it("puts a cleaned column directly after the old one, which goes away", () => {
    const made = plan([datasetCard("cases", [clean("s1", "gvkey", { trim: true })])]);
    const state = new PlanReader(made, datasets).final("cases");
    expect(
      state.columns.map((column) => [column.name, column.replacedBy, column.replaces]),
    ).toEqual([
      ["case_id", null, null],
      ["gvkey", "s1", null],
      ["gvkey", null, "gvkey"],
      ["filed", null, null],
      ["closed", null, null],
    ]);
  });

  it("points later steps and files that named the old column at the new one", () => {
    const made = plan(
      [
        datasetCard("cases", [
          clean("s1", "gvkey", { trim: true }),
          clean("s2", "gvkey", { padZerosTo: 6, rename: "gvkey6" }),
        ]),
      ],
      (p) => {
        p.outputs[0]?.columns.push({ id: "o2", ...by, columnId: "gvkey", name: null });
      },
    );
    expect(names(made, "cases")).toEqual(["case_id", "gvkey6", "filed", "closed"]);
    expect(planProblems(made, datasets)).toEqual([]);
  });

  it("brings the old column back under its own name when the step restores it", () => {
    const made = plan([datasetCard("cases", [clean("s1", "gvkey", { trim: true }, ["gvkey"])])]);
    expect(names(made, "cases")).toEqual([
      "case_id",
      "gvkey",
      "gvkey (cleaned)",
      "filed",
      "closed",
    ]);
  });

  it("renames in place when renaming is a Clean's only operation", () => {
    const made = plan([datasetCard("cases", [clean("s1", "filed", { rename: "filed_on" })])]);
    const state = new PlanReader(made, datasets).final("cases");
    expect(state.columns.map((column) => column.name)).toEqual([
      "case_id",
      "gvkey",
      "filed_on",
      "closed",
    ]);
  });

  it("replaces a column a Bring over brings with the same name, unless restored", () => {
    const replaced = plan([datasetCard("cases", [bring("b1", "firms", ["gvkey", "name"])])]);
    const state = new PlanReader(replaced, datasets).final("cases");
    expect(state.columns.map((column) => [column.name, column.replacedBy !== null])).toEqual([
      ["case_id", false],
      ["gvkey", true],
      ["gvkey", false],
      ["filed", false],
      ["closed", false],
      ["name", false],
    ]);
    const kept = plan([
      datasetCard("cases", [bring("b1", "firms", ["gvkey", "name"], { restored: ["gvkey"] })]),
    ]);
    expect(names(kept, "cases")).toEqual([
      "case_id",
      "gvkey",
      "filed",
      "closed",
      "gvkey (brought over)",
      "name",
    ]);
  });

  it("wears the number and colour of the Bring over, or of the link it paired through", () => {
    const made = plan([
      datasetCard("cases", [bring("b1", "firms", ["name"], { number: 4, color: 3 })]),
    ]);
    const brought = new PlanReader(made, datasets).final("cases").columns.at(-1);
    expect(brought?.wears).toEqual({ number: 4, color: 3 });
  });

  it("counts partners in one column instead of bringing cells", () => {
    const made = plan([
      datasetCard("cases", [bring("b1", "firms", ["name"], { multiple: "count" })]),
    ]);
    expect(names(made, "cases").at(-1)).toBe("partners in firms.csv");
  });

  it("carries confidential marks to every column made from a confidential one", () => {
    const made = plan(
      [
        datasetCard("cases", [
          bring("b1", "secret", ["salary"]),
          { id: "f1", ...by, tool: "formula", name: "pay", expression: "[salary] * 2" },
          { id: "f2", ...by, tool: "formula", name: "id", expression: "[case_id]" },
        ]),
      ],
      (p) => {
        p.marks.push({ id: "k1", ...by, cardId: "cases", columnId: "filed" });
      },
    );
    const state = new PlanReader(made, datasets).final("cases");
    const confidential = state.columns
      .filter((column) => column.confidential)
      .map((column) => column.name);
    expect(confidential).toEqual(["filed", "salary", "pay"]);
  });
});

describe("confidential marks on Bring over columns", () => {
  it("reach the columns a Bring over brings, its count, and a derived Bring over card", () => {
    const made = plan(
      [
        datasetCard("cases", [
          bring("b1", "firms", ["name"]),
          bring("b2", "firms", [], { multiple: "count" }),
        ]),
        datasetCard("firms", []),
        derived("d", {
          kind: "bring_over",
          from: { cardId: "firms", afterStep: null },
          far: "cases",
          columns: ["case_id"],
          pairing: { kind: "columns", left: "gvkey", right: "gvkey", rule: defaultRule("exact") },
          multiple: "all",
          number: 2,
          color: 1,
          restored: [],
        }),
      ],
      (p) => {
        p.marks.push({ id: "k1", ...by, cardId: "cases", columnId: "b1:0" });
        p.marks.push({ id: "k2", ...by, cardId: "cases", columnId: "b2:count" });
        p.marks.push({ id: "k3", ...by, cardId: "d", columnId: null });
      },
    );
    const reader = new PlanReader(made, datasets);
    const flags = (cardId: string) =>
      reader
        .final(cardId)
        .columns.filter((column) => column.madeBy !== null)
        .map((column) => column.confidential);
    expect(flags("cases")).toEqual([true, true]);
    expect(flags("d")).toEqual([true]);
    expect(reader.final("d").columns.every((column) => column.confidential)).toBe(true);
  });
});

describe("derived cards", () => {
  it("start from their source as it stood after the step they name", () => {
    const made = plan([
      datasetCard("cases", [
        { id: "f1", ...by, tool: "formula", name: "early", expression: "1" },
        { id: "f2", ...by, tool: "formula", name: "late", expression: "2" },
      ]),
      derived("split", {
        kind: "split",
        from: { cardId: "cases", afterStep: "f1" },
        column: "gvkey",
        alongWith: [],
        separator: "\n",
      }),
    ]);
    expect(names(made, "split")).toEqual(["case_id", "gvkey", "filed", "closed", "early"]);
  });

  it("make the columns their tool says", () => {
    const made = plan([
      derived("count", {
        kind: "count",
        from: { cardId: "cases", afterStep: null },
        groupBy: ["gvkey"],
        summaries: [{ id: "n", kind: "rows", column: null, name: "cases" }],
      }),
      derived("years", {
        kind: "spread",
        from: { cardId: "cases", afterStep: null },
        start: "filed",
        end: "closed",
        pattern: "YYYY-MM-DD",
        openEndYear: 2025,
      }),
      derived("both", {
        kind: "stack",
        from: [
          { cardId: "cases", afterStep: null },
          { cardId: "firms", afterStep: null },
        ],
      }),
    ]);
    expect(names(made, "count")).toEqual(["gvkey", "cases"]);
    expect(names(made, "years")).toEqual([
      "case_id",
      "gvkey",
      "filed",
      "closed",
      "year",
      "still open",
    ]);
    expect(names(made, "both")).toEqual([
      "case_id",
      "gvkey",
      "filed",
      "closed",
      "name",
      "state",
      "source card",
    ]);
  });
  it("keeps a stacked column's id when a source gains a column before it", () => {
    const stacked = plan([
      derived("both", {
        kind: "stack",
        from: [
          { cardId: "cases", afterStep: null },
          { cardId: "firms", afterStep: null },
        ],
      }),
    ]);
    const columnOf = (sets: PlanDataset[], name: string) =>
      liveColumns(new PlanReader(stacked, sets).final("both")).find(
        (column) => column.name === name,
      )?.id ?? "";
    const id = columnOf(datasets, "name");
    const resent = datasets.map((dataset) =>
      dataset.id === "cases" ? { ...dataset, columns: ["court", ...dataset.columns] } : dataset,
    );
    expect(resolveColumn(new PlanReader(stacked, resent).final("both"), id)?.name).toBe("name");
  });
});

describe("planProblems", () => {
  it("refuses a Stack whose source has two columns that pair as one", () => {
    const made = plan([
      datasetCard("cases", [
        clean("s1", "gvkey", { trim: true }, ["gvkey"]),
        clean("s2", "gvkey", { rename: "gvkey_raw" }),
        { id: "f1", ...by, tool: "formula", name: "gvkey", expression: "[gvkey_raw]" },
      ]),
      derived("both", {
        kind: "stack",
        from: [
          { cardId: "cases", afterStep: "f1" },
          { cardId: "firms", afterStep: null },
        ],
      }),
    ]);
    expect(names(made, "cases")).toEqual([
      "case_id",
      "gvkey_raw",
      "gvkey (cleaned)",
      "filed",
      "closed",
      "gvkey",
    ]);
    expect(planProblems(made, datasets)).toEqual([
      'The Stack card both pairs two columns of cases.csv as "gvkey", so it cannot tell which to stack.',
    ]);
  });

  describe("a name match's reviewed pairs", () => {
    const reviewed = {
      cardId: "checked",
      nearColumn: "ours",
      farColumn: "theirs",
      verdictColumn: "verdict" as string | null,
    };
    const nameMatch = (pairs: typeof reviewed | null) => {
      const rule = defaultRule("name_match");
      return { ...rule, nameMatch: { ...DEFAULT_NAME_MATCH, reviewed: pairs } };
    };
    const byNames = (pairs: typeof reviewed | null, steps: Step[] = []) =>
      plan([
        datasetCard("cases", [
          bring("b1", "firms", ["state"], {
            pairing: { kind: "columns", left: "case_id", right: "name", rule: nameMatch(pairs) },
          }),
        ]),
        datasetCard("checked", steps),
      ]);

    it("accepts a reviewed card whose columns are there, with or without a verdict", () => {
      expect(planProblems(byNames(reviewed), datasets)).toEqual([]);
      expect(planProblems(byNames({ ...reviewed, verdictColumn: null }), datasets)).toEqual([]);
      expect(planProblems(byNames(null), datasets)).toEqual([]);
    });

    it("names a reviewed card that is gone, and a column it no longer has", () => {
      expect(planProblems(byNames({ ...reviewed, cardId: "gone" }), datasets)).toEqual([
        "Step 1 on cases.csv (Bring over) takes reviewed pairs from a card that is no longer on the canvas.",
      ]);
      const renamed = clean("s1", "verdict", { rename: "answer" });
      expect(planProblems(byNames(reviewed, [renamed]), datasets)).toEqual([]);
      expect(planProblems(byNames({ ...reviewed, verdictColumn: "nothing" }), datasets)).toEqual([
        "Step 1 on cases.csv (Bring over) takes reviewed pairs from a column that checked.csv no longer has.",
      ]);
    });

    it("names a reviewed card that would depend on the card it pairs", () => {
      const made = byNames({ ...reviewed, cardId: "cases", nearColumn: "case_id" });
      expect(planProblems(made, datasets)).toContain(
        "cases.csv would depend on itself, so it cannot be worked out.",
      );
    });

    it("checks a link's reviewed pairs too", () => {
      const made = plan([datasetCard("checked", [])], (p) => {
        p.links.push({
          id: "l1",
          ...by,
          number: 1,
          color: 0,
          left: { cardId: "cases", columnId: "case_id" },
          right: { cardId: "firms", columnId: "name" },
          rule: nameMatch({ ...reviewed, farColumn: "nothing" }),
          note: "",
        });
      });
      expect(planProblems(made, datasets)).toEqual([
        "Link 1 takes reviewed pairs from a column that checked.csv no longer has.",
      ]);
    });
  });

  it("accepts a plan whose every reference holds", () => {
    expect(planProblems(plan([]), datasets)).toEqual([]);
  });

  it("names a step whose column an earlier step removed", () => {
    const made = plan([
      datasetCard("cases", [
        bring("b1", "firms", ["name"]),
        clean("s1", "b1:0", { case: "upper" }),
      ]),
    ]);
    expect(planProblems(made, datasets)).toEqual([]);
    const card = made.cards[0];
    card?.steps.splice(0, 1);
    expect(planProblems(made, datasets)).toEqual([
      "Step 1 on cases.csv (Clean) uses a column that an earlier step removed, or that the card no longer has.",
    ]);
  });

  it("names a card that would depend on itself", () => {
    const made = plan([
      datasetCard("cases", [bring("b1", "count", ["cases"])]),
      derived("count", {
        kind: "count",
        from: { cardId: "cases", afterStep: "b1" },
        groupBy: ["gvkey"],
        summaries: [{ id: "n", kind: "rows", column: null, name: "cases" }],
      }),
    ]);
    expect(planProblems(made, datasets)).toContain(
      "cases.csv would depend on itself, so it cannot be worked out.",
    );
  });

  it("lets a count be brought back onto the card it counts", () => {
    const made = plan([
      datasetCard("cases", [
        { id: "f1", ...by, tool: "formula", name: "one", expression: "1" },
        bring("b1", "count", ["n"]),
      ]),
      derived("count", {
        kind: "count",
        from: { cardId: "cases", afterStep: "f1" },
        groupBy: ["gvkey"],
        summaries: [{ id: "n", kind: "rows", column: null, name: "cases" }],
      }),
    ]);
    expect(planProblems(made, datasets)).toEqual([]);
  });

  it("names an output file whose card is gone, and one with no columns", () => {
    const made = plan([], (p) => {
      p.outputs.push({
        id: "file2",
        ...by,
        fileName: "second",
        format: "csv",
        cardId: "gone",
        columns: [{ id: "o9", ...by, columnId: "x", name: null }],
        order: [],
      });
      p.outputs.push({
        id: "file3",
        ...by,
        fileName: "third",
        format: "csv",
        cardId: null,
        columns: [],
        order: [],
      });
    });
    expect(planProblems(made, datasets)).toEqual([
      "The file second is made from a card that is no longer on the canvas.",
      "The file third has no columns yet.",
    ]);
  });

  it("names a plan with no output file, files with one name, and repeated column names", () => {
    expect(planProblems(emptyPlan(), datasets)).toEqual([
      "Make an output file: nothing would be written.",
    ]);
    const made = plan([], (p) => {
      const file = p.outputs[0];
      if (file !== undefined) {
        p.outputs.push({ ...file, id: "again", fileName: "OUT", columns: [...file.columns] });
        file.columns.push({ id: "o2", ...by, columnId: "gvkey", name: "Case_ID " });
      }
    });
    expect(planProblems(made, datasets)).toEqual([
      'Two columns of out are called "Case_ID ".',
      "Two files are called OUT.",
    ]);
  });

  it("names a date pattern that cannot work, in a Clean and in a Spread over years", () => {
    const made = plan([
      datasetCard("cases", [clean("s1", "filed", { parseDate: "YYYY-MM" })]),
      derived("years", {
        kind: "spread",
        from: { cardId: "cases", afterStep: null },
        start: "filed",
        end: "closed",
        pattern: "DD/MM/YY",
        openEndYear: 2025,
      }),
    ]);
    expect(planProblems(made, datasets)).toEqual([
      "Step 1 on cases.csv (Clean) reads dates with a pattern that must use YYYY, MM, and DD once each.",
      "The Spread over years card years reads dates with a pattern that must use YYYY, MM, and DD once each.",
    ]);
  });

  const classify = (overrides: Record<string, unknown> = {}) =>
    ({
      id: "c1",
      ...by,
      tool: "classify",
      name: "kind",
      categories: ["civil", "criminal"],
      allowUnsure: true,
      allowOther: false,
      columns: ["case_id"],
      note: "",
      keepDecisions: "run_folder",
      promptVersion: CLASSIFY_PROMPT_VERSION,
      ...overrides,
    }) as Step;
  const extract = (overrides: Record<string, unknown> = {}) =>
    ({
      id: "x1",
      ...by,
      tool: "extract",
      name: "year filed",
      field: "the year the case was filed",
      valueType: "number",
      columns: ["case_id", "gvkey"],
      note: "",
      keepDecisions: "output",
      promptVersion: EXTRACT_PROMPT_VERSION,
      ...overrides,
    }) as Step;

  it("runs Classify and Extract, each adding its column, and its confidence and reason when kept", () => {
    const made = plan([datasetCard("cases", [classify(), extract()])]);
    expect(planProblems(made, datasets)).toEqual([]);
    const reader = new PlanReader(made, datasets);
    expect(
      liveColumns(reader.final("cases"))
        .filter((column) => column.madeBy !== null)
        .map(({ id, name, valueType }) => ({ id, name, valueType })),
    ).toEqual([
      { id: "c1:category", name: "kind", valueType: "text" },
      { id: "x1:value", name: "year filed", valueType: "number" },
      { id: "x1:confidence", name: "year filed confidence", valueType: "number" },
      { id: "x1:reason", name: "year filed reason", valueType: "text" },
    ]);
  });

  it("names what is wrong with a Classify or Extract step", () => {
    const made = plan([
      datasetCard("cases", [
        classify({ categories: ["civil", "Unsure"], name: "gvkey", promptVersion: "9" }),
        extract({ columns: ["gone"] }),
      ]),
    ]);
    expect(planProblems(made, datasets)).toEqual([
      "Step 1 on cases.csv (Classify) asks the AI with a prompt this version of Crosswalk does not know. Make the step again.",
      'Step 1 on cases.csv (Classify) offers the category "Unsure" twice.',
      'Step 1 on cases.csv (Classify) makes a column called "gvkey", which the card already has.',
      "Step 2 on cases.csv (Extract) uses a column that an earlier step removed, or that the card no longer has.",
    ]);
  });

  it("names a Clean that renames a column to a name the card already has", () => {
    const clash = plan([
      datasetCard("cases", [clean("s1", "gvkey", { trim: true, rename: "case_id" })]),
    ]);
    expect(planProblems(clash, datasets)).toEqual([
      'Step 1 on cases.csv (Clean) renames a column to "case_id", which the card already has.',
    ]);
    const onlyRenames = plan([datasetCard("cases", [clean("s1", "gvkey", { rename: "case_id" })])]);
    expect(planProblems(onlyRenames, datasets)).toEqual([
      'Step 1 on cases.csv (Clean) renames a column to "case_id", which the card already has.',
    ]);
    const restoredOld = plan([
      datasetCard("cases", [clean("s1", "gvkey", { trim: true, rename: "GVKEY" }, ["gvkey"])]),
    ]);
    expect(planProblems(restoredOld, datasets)).toEqual([
      'Step 1 on cases.csv (Clean) renames a column to "GVKEY", which the card already has.',
    ]);
    const ownName = plan([
      datasetCard("cases", [clean("s1", "gvkey", { trim: true, rename: "GVKEY" })]),
    ]);
    expect(planProblems(ownName, datasets)).toEqual([]);
  });

  it("names a formula that uses a column the card does not have", () => {
    const made = plan([
      datasetCard("cases", [
        { id: "f1", ...by, tool: "formula", name: "x", expression: "[firms.csv].[name]" },
      ]),
    ]);
    expect(planProblems(made, datasets)).toEqual([
      "Step 1 on cases.csv (Formula): [firms.csv].[name] names another card. Bring its column over onto this card first, then write [name].",
    ]);
  });
});

describe("rowMeaning", () => {
  it("says in plain words what one row of a card is", () => {
    const made = plan([
      datasetCard("cases", [bring("b1", "firms", ["name"], { multiple: "all" })]),
      datasetCard("firms", [{ id: "d1", ...by, tool: "dedupe", columns: ["gvkey"] }]),
      derived("count", {
        kind: "count",
        from: { cardId: "cases", afterStep: null },
        groupBy: ["gvkey", "filed"],
        summaries: [{ id: "n", kind: "rows", column: null, name: "cases" }],
      }),
      derived("years", {
        kind: "spread",
        from: { cardId: "firms", afterStep: "d1" },
        start: "gvkey",
        end: "gvkey",
        pattern: "YYYY",
        openEndYear: 2025,
      }),
    ]);
    expect(rowMeaning(made, datasets, "cases")).toBe(
      "One row per row of cases.csv and partner in firms.csv.",
    );
    expect(rowMeaning(made, datasets, "firms")).toBe("One row per gvkey.");
    expect(rowMeaning(made, datasets, "count")).toBe("One row per gvkey and filed.");
    expect(rowMeaning(made, datasets, "years")).toBe("One row per gvkey per year.");
  });

  it("names the one row of a Count with no groups in plain words, whatever is done after it", () => {
    const total: CardOrigin = {
      kind: "count",
      from: { cardId: "cases", afterStep: null },
      groupBy: [],
      summaries: [{ id: "n", kind: "rows", column: null, name: "cases" }],
    };
    const made = plan([
      derived("total", total, [bring("b1", "firms", ["name"], { multiple: "all" })]),
      derived("years", {
        kind: "spread",
        from: { cardId: "total", afterStep: null },
        start: "n",
        end: "n",
        pattern: "YYYY",
        openEndYear: 2025,
      }),
    ]);
    expect(rowMeaning(made, datasets, "years")).toBe("One row per total per year.");
    expect(rowMeaning(made, datasets, "total")).toBe("One row per total and partner in firms.csv.");
    expect(rowMeaning(plan([derived("total", total)]), datasets, "total")).toBe("One row in all.");
  });
});

describe("stackGaps", () => {
  it("pairs columns as a Stack does, so a cleaned-then-restored column is not taken for a plain one", () => {
    const sets: PlanDataset[] = [
      { id: "a", name: "a.csv", columns: ["zip", "x"] },
      { id: "b", name: "b.csv", columns: ["zip", "y"] },
    ];
    const made = plan([
      datasetCard("a", [clean("c1", "zip", { trim: true }, ["zip"])]),
      datasetCard("b", []),
    ]);
    const reader = new PlanReader(made, sets);
    const [a, b] = stackGaps([reader.final("a"), reader.final("b")]);
    // The cleaned zip pairs by "zip" with b's zip; the restored one has no partner on b.
    expect(a).toEqual(["y"]);
    expect(b).toEqual(["x", "zip (restored)"]);
  });
});
