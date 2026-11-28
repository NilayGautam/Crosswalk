import { describe, expect, it } from "vitest";
import {
  emptyPlan,
  type FileProposal,
  joinedVia,
  type Match,
  newProposals,
  nextMatchSlot,
  type OutputColumn,
  type Plan,
  planProblems,
  planSchema,
  proposedCount,
  reachableDatasets,
} from "./plan";

const datasets = [
  { id: "firms", columns: ["gvkey", "name", "year"] },
  { id: "cases", columns: ["case_id", "gvkey", "filed"] },
  { id: "sp500", columns: ["gvkey", "ticker"] },
];

function match(id: string, number: number, left: string, right: string, column = "gvkey"): Match {
  return {
    id,
    status: "confirmed",
    createdBy: "user",
    number,
    color: (number - 1) % 8,
    left: { datasetId: left, column },
    right: { datasetId: right, column },
    kind: "exact",
    normalize: null,
    confirmWith: null,
    note: "",
    unmatched: "keep",
    multiple: "all",
  };
}

function column(
  id: string,
  name: string,
  datasetId: string,
  from: string,
  viaMatch: string | null,
): OutputColumn {
  return {
    id,
    status: "confirmed",
    createdBy: "user",
    name,
    source: { kind: "column", from: { datasetId, column: from }, viaMatch },
  };
}

function planWith(change: (plan: Plan) => void): Plan {
  const plan = emptyPlan();
  plan.output.mainDatasetId = "cases";
  plan.output.columns.push(column("c1", "case_id", "cases", "case_id", null));
  change(plan);
  return plan;
}

describe("planSchema", () => {
  it("accepts an empty plan", () => {
    expect(planSchema.safeParse(emptyPlan()).success).toBe(true);
  });

  it("refuses a file name that could leave the output folder", () => {
    const plan = emptyPlan();
    plan.output.fileName = "../escape";
    expect(planSchema.safeParse(plan).success).toBe(false);
  });
});

describe("a proposed file name", () => {
  const proposal: FileProposal = {
    status: "proposed",
    createdBy: "ai",
    fileName: "panel",
    format: "xlsx",
  };

  it("is stored with the plan, and only as a proposal with a file name that stays in the folder", () => {
    const plan = { ...emptyPlan(), output: { ...emptyPlan().output, proposedFile: proposal } };
    expect(planSchema.parse(plan).output.proposedFile).toEqual(proposal);
    const confirmed = { ...proposal, status: "confirmed" };
    expect(
      planSchema.safeParse({ ...plan, output: { ...plan.output, proposedFile: confirmed } })
        .success,
    ).toBe(false);
    const escaping = { ...proposal, fileName: "../panel" };
    expect(
      planSchema.safeParse({ ...plan, output: { ...plan.output, proposedFile: escaping } }).success,
    ).toBe(false);
  });

  it("is counted with the other parts waiting to be accepted", () => {
    const plan = planWith((p) => {
      p.matches.push({ ...match("m1", 1, "cases", "firms"), status: "proposed" });
    });
    expect(proposedCount(plan)).toBe(1);
    plan.output.proposedFile = proposal;
    expect(proposedCount(plan)).toBe(2);
    expect(proposedCount(planWith(() => {}))).toBe(0);
  });
});

describe("a proposed main dataset and row unit", () => {
  it("are stored with the plan, only as proposals", () => {
    const plan = emptyPlan();
    plan.output.proposedMainDataset = { status: "proposed", createdBy: "ai", datasetId: "cases" };
    plan.output.proposedRowUnit = { status: "proposed", createdBy: "ai", rowUnit: "one case" };
    expect(planSchema.parse(plan).output).toMatchObject({
      mainDatasetId: null,
      rowUnit: "",
      proposedMainDataset: { datasetId: "cases" },
      proposedRowUnit: { rowUnit: "one case" },
    });
    const confirmed = { ...plan.output.proposedMainDataset, status: "confirmed" };
    expect(
      planSchema.safeParse({ ...plan, output: { ...plan.output, proposedMainDataset: confirmed } })
        .success,
    ).toBe(false);
    const empty = { ...plan.output.proposedRowUnit, rowUnit: "" };
    expect(
      planSchema.safeParse({ ...plan, output: { ...plan.output, proposedRowUnit: empty } }).success,
    ).toBe(false);
  });

  it("are counted with the other parts waiting to be accepted, so the plan cannot run", () => {
    const plan = planWith(() => {});
    expect(proposedCount(plan)).toBe(0);
    plan.output.proposedMainDataset = { status: "proposed", createdBy: "ai", datasetId: "firms" };
    expect(proposedCount(plan)).toBe(1);
    plan.output.proposedRowUnit = { status: "proposed", createdBy: "ai", rowUnit: "one case" };
    expect(proposedCount(plan)).toBe(2);
  });
});

describe("planProblems", () => {
  it("passes a complete plan", () => {
    const plan = planWith((p) => {
      p.matches.push(match("m1", 1, "cases", "firms"));
      p.output.columns.push(column("c2", "firm", "firms", "name", "m1"));
    });
    expect(planProblems(plan, datasets)).toEqual([]);
  });

  it("asks for a main dataset and at least one column", () => {
    expect(planProblems(emptyPlan(), datasets)).toEqual([
      "Choose the main dataset: the one whose rows the output starts from.",
      "Add at least one column to the output.",
    ]);
  });

  it("needs a confirmed match to reach another dataset", () => {
    const plan = planWith((p) => {
      p.matches.push({ ...match("m1", 1, "cases", "firms"), status: "proposed" });
      p.output.columns.push(column("c2", "firm", "firms", "name", "m1"));
    });
    expect(planProblems(plan, datasets)).toEqual([
      'Output column "firm" needs a confirmed match that connects its dataset to the main one.',
    ]);
  });

  it("finds missing columns, self joins, duplicate names, and bad sorts", () => {
    const plan = planWith((p) => {
      p.matches.push(match("m1", 1, "cases", "cases", "nope"));
      p.output.columns.push(column("c2", "CASE_ID", "cases", "case_id", null));
      p.output.order.push({ column: "missing", direction: "asc" });
    });
    const problems = planProblems(plan, datasets);
    expect(problems).toContain('Match 1 uses the column "nope", which its dataset no longer has.');
    expect(problems).toContain("Match 1 joins a dataset to itself.");
    expect(problems).toContain('Two output columns are called "CASE_ID".');
    expect(problems).toContain('The output is sorted by "missing", which is not an output column.');
  });

  it("refuses two matches with the same number, since joins are ordered by it", () => {
    const plan = planWith((p) => {
      p.matches.push(match("m1", 1, "cases", "firms"));
      p.matches.push(match("m2", 1, "firms", "sp500"));
    });
    expect(planProblems(plan, datasets)).toEqual(["Two matches have the same number."]);
  });

  it("refuses two matches that join the same two columns, in either direction", () => {
    const plan = planWith((p) => {
      p.matches.push(match("m1", 1, "cases", "firms"));
      p.matches.push({ ...match("m2", 2, "firms", "cases"), status: "proposed" });
      // The same two datasets on other columns is a different match.
      p.matches.push({
        ...match("m3", 3, "cases", "firms"),
        left: { datasetId: "cases", column: "case_id" },
        right: { datasetId: "firms", column: "name" },
      });
      p.matches.push(match("m4", 4, "cases", "firms"));
    });
    expect(planProblems(plan, datasets)).toEqual([
      "Match 1 and match 2 join the same two columns.",
      "Match 1 and match 4 join the same two columns.",
    ]);
  });

  it("keeps exact matches free of cleaning, and makes normalized ones say how", () => {
    const plan = planWith((p) => {
      p.matches.push({
        ...match("m1", 1, "cases", "firms"),
        normalize: { trim: true, stripPunctuation: false, case: "keep", padZerosTo: 6 },
      });
      p.matches.push({ ...match("m2", 2, "cases", "sp500"), kind: "normalized_id" });
    });
    const problems = planProblems(plan, datasets);
    expect(problems).toContain(
      "Match 1 is exact, so it cannot clean keys or confirm with other columns.",
    );
    expect(problems).toContain("Match 2 needs to say how its keys are cleaned.");
  });
});

describe("planProblems, on confirming columns", () => {
  const normalized = (confirmWith: Match["confirmWith"]): Match => ({
    ...match("m1", 1, "cases", "firms"),
    kind: "normalized_id",
    normalize: { trim: true, stripPunctuation: true, case: "upper", padZerosTo: null },
    confirmWith,
  });

  it("accepts confirming columns on the two datasets the match joins", () => {
    const plan = planWith((p) => {
      p.matches.push(
        normalized({
          left: { datasetId: "cases", column: "filed" },
          right: { datasetId: "firms", column: "year" },
        }),
      );
    });
    expect(planProblems(plan, datasets)).toEqual([]);
  });

  it("refuses a confirming column on a third dataset, as the runtime does", () => {
    const plan = planWith((p) => {
      p.matches.push(
        normalized({
          left: { datasetId: "cases", column: "filed" },
          right: { datasetId: "sp500", column: "ticker" },
        }),
      );
    });
    expect(planProblems(plan, datasets)).toEqual([
      "Match 1 confirms with columns that are not on the two datasets it joins.",
    ]);
  });
});

describe("reachableDatasets", () => {
  it("walks matches in either direction and through chains", () => {
    const matches = [match("m1", 1, "firms", "cases"), match("m2", 2, "sp500", "firms")];
    expect([...reachableDatasets("cases", matches)].sort()).toEqual(["cases", "firms", "sp500"]);
    expect([...reachableDatasets("cases", [])]).toEqual(["cases"]);
    expect(reachableDatasets(null, matches).size).toBe(0);
  });
});

describe("nextMatchSlot", () => {
  it("numbers after the highest and cycles the colours", () => {
    const plan = emptyPlan();
    expect(nextMatchSlot(plan)).toEqual({ number: 1, color: 0 });
    plan.matches.push(match("m", 9, "a", "b"));
    expect(nextMatchSlot(plan)).toEqual({ number: 10, color: 1 });
  });
});

describe("joinedVia", () => {
  it("joins by lowest number among the matches that touch what is already joined", () => {
    // Match 1 touches neither cases nor anything joined yet, so match 2 goes first.
    const matches = [match("m1", 1, "firms", "sp500"), match("m2", 2, "cases", "firms")];
    expect([...joinedVia("cases", matches)]).toEqual([
      ["firms", "m2"],
      ["sp500", "m1"],
    ]);
  });

  it("does not join a dataset twice, and leaves unreachable ones out", () => {
    const matches = [match("m1", 1, "cases", "firms"), match("m2", 2, "cases", "firms", "name")];
    expect([...joinedVia("cases", matches)]).toEqual([["firms", "m1"]]);
    expect(joinedVia("sp500", matches).size).toBe(0);
    expect(joinedVia(null, matches).size).toBe(0);
  });
});

describe("newProposals", () => {
  const proposedColumn = (id: string, status: "proposed" | "confirmed" = "proposed") => ({
    id,
    status,
    createdBy: "ai" as const,
    name: id,
    source: { kind: "formula" as const, expression: "1" },
  });

  it("counts the parts still proposed that the plan before did not have", () => {
    const before = emptyPlan();
    before.output.columns.push(proposedColumn("old"));
    const after = emptyPlan();
    after.output.columns.push(
      proposedColumn("old"),
      proposedColumn("new"),
      proposedColumn("ok", "confirmed"),
    );
    after.output.proposedRowUnit = { status: "proposed", createdBy: "ai", rowUnit: "one firm" };
    expect(newProposals(before, after)).toBe(2);
  });

  it("does not count what was proposed and then withdrawn, or a proposal that was already there", () => {
    const before = emptyPlan();
    before.output.proposedFile = {
      status: "proposed",
      createdBy: "ai",
      fileName: "x",
      format: "csv",
    };
    const after = structuredClone(before);
    expect(newProposals(before, after)).toBe(0);
  });
});
