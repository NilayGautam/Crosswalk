import { describe, expect, it } from "vitest";
import { commandSchema, EXAMPLES_MAX, examplesAnswerSchema, examplesRequestSchema } from "./folder";

const examples = {
  type: "examples",
  examplesId: "e1",
  runFolder: "2026-11-27-140205",
  stepId: "b1",
  kind: "both",
  count: 20,
};

describe("the examples command", () => {
  it("is read with every field it carries", () => {
    expect(commandSchema.parse(examples)).toEqual(examples);
    expect(commandSchema.parse({ ...examples, runFolder: "2026-11-27-140205-2" }).type).toBe(
      "examples",
    );
  });

  it("asks for one of three kinds", () => {
    for (const kind of ["match", "no_match", "both"]) {
      expect(commandSchema.safeParse({ ...examples, kind }).success).toBe(true);
    }
    expect(commandSchema.safeParse({ ...examples, kind: "maybe" }).success).toBe(false);
  });

  it("asks for at least one example and at most the most there can be", () => {
    expect(examplesRequestSchema.safeParse({ ...examples, count: 1 }).success).toBe(true);
    expect(examplesRequestSchema.safeParse({ ...examples, count: EXAMPLES_MAX }).success).toBe(
      true,
    );
    expect(examplesRequestSchema.safeParse({ ...examples, count: 0 }).success).toBe(false);
    expect(examplesRequestSchema.safeParse({ ...examples, count: EXAMPLES_MAX + 1 }).success).toBe(
      false,
    );
    expect(examplesRequestSchema.safeParse({ ...examples, count: 2.5 }).success).toBe(false);
  });

  it("names a run's folder, never a path", () => {
    for (const runFolder of ["../2026-11-27-140205", "runs/2026-11-27-140205", "latest"]) {
      expect(commandSchema.safeParse({ ...examples, runFolder }).success).toBe(false);
    }
  });

  it("needs its id to be answered by", () => {
    const { examplesId: _, ...without } = examples;
    expect(commandSchema.safeParse(without).success).toBe(false);
  });
});

describe("the answer to examples", () => {
  it("is the file's name and counts, or a plain sentence", () => {
    const written = {
      ok: true,
      fileName: "b1-both-7.csv",
      matches: 10,
      noMatches: 10,
      opened: true,
    };
    expect(examplesAnswerSchema.parse(written)).toEqual(written);
    expect(examplesAnswerSchema.parse({ ok: false, error: "The run is gone." }).ok).toBe(false);
  });

  it("takes nothing it does not name", () => {
    const parsed = examplesAnswerSchema.parse({
      ok: true,
      fileName: "b1-match-7.csv",
      matches: 1,
      noMatches: 0,
      opened: false,
      rows: [{ nearValue: "a name" }],
    });
    expect(parsed).not.toHaveProperty("rows");
  });
});
