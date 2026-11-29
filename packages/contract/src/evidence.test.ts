import { describe, expect, it } from "vitest";
import { type Cleaning, type MeasureCount, measureRequestSchema, suggestCleaning } from "./folder";

function count(
  cleaning: Cleaning,
  matchedRows: number,
  multipleKeys = 0,
  error: string | null = null,
): MeasureCount {
  return {
    nearRows: 100,
    farRows: 80,
    pairs: matchedRows,
    matchedRows,
    multipleRows: 0,
    unmatchedRows: 100 - matchedRows,
    rowsWithAll: 100,
    nearKeys: 100,
    farKeys: 80,
    matchedKeys: matchedRows,
    multipleKeys,
    cleaning: { cleaning, normalize: null, names: null },
    error,
  };
}

const columns = {
  kind: "columns" as const,
  left: "firm",
  right: "name",
  rule: {
    kind: "exact" as const,
    normalize: null,
    confirmWith: null,
    nameMatch: null,
    window: null,
  },
};

describe("suggesting a cleaning from match evidence", () => {
  it("suggests the cleaning that pairs the most rows", () => {
    const suggestion = suggestCleaning([
      count("as_is", 10),
      count("trim_case", 40),
      count("punctuation", 20),
      count("legal_suffixes", 30),
    ]);
    expect(suggestion).toEqual({ best: "trim_case", merging: [], passedOver: null });
  });

  it("prefers fewer cleanings at equal counts, then the earlier one", () => {
    expect(suggestCleaning([count("as_is", 50), count("all", 50)]).best).toBe("as_is");
    expect(
      suggestCleaning([count("as_is", 10), count("punctuation", 50), count("trim_case", 50)]).best,
    ).toBe("trim_case");
  });

  it("passes over a cleaning whose collisions jump, and says so", () => {
    const suggestion = suggestCleaning([
      count("as_is", 10, 1),
      count("trim_case", 40, 2),
      count("all", 70, 9),
    ]);
    expect(suggestion).toEqual({ best: "trim_case", merging: ["all"], passedOver: "all" });
  });

  it("allows collisions to rise by 1% of the near keys, and at least by one", () => {
    expect(suggestCleaning([count("as_is", 10, 0), count("all", 70, 1)]).best).toBe("all");
    expect(suggestCleaning([count("as_is", 10, 0), count("all", 70, 2)]).best).toBe("as_is");
  });

  it("suggests nothing when nothing pairs, and leaves out cleanings that could not be measured", () => {
    expect(suggestCleaning([count("as_is", 0), count("all", 0)]).best).toBeNull();
    expect(suggestCleaning([count("as_is", 5), count("all", 90, 0, "No key.")]).best).toBe("as_is");
    expect(suggestCleaning([]).best).toBeNull();
  });
});

describe("asking for match evidence", () => {
  it("takes one option that pairs by its own columns", () => {
    const request = { near: "a", far: "b", options: [columns], cleanings: true };
    expect(measureRequestSchema.safeParse(request).success).toBe(true);
    expect(
      measureRequestSchema.safeParse({ ...request, options: [columns, columns] }).success,
    ).toBe(false);
    expect(
      measureRequestSchema.safeParse({ ...request, options: [{ kind: "link", linkId: "l1" }] })
        .success,
    ).toBe(false);
    expect(
      measureRequestSchema.safeParse({ ...request, options: [columns, columns], cleanings: false })
        .success,
    ).toBe(true);
  });
});
