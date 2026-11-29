import { describe, expect, it } from "vitest";
import { examplesResult, examplesSplit, readExampleCount, runFolderName } from "./examples";

describe("how many examples", () => {
  it("is a whole number from 1 to 500", () => {
    expect(readExampleCount("20")).toEqual({ count: 20 });
    expect(readExampleCount(" 1 ")).toEqual({ count: 1 });
    expect(readExampleCount("500")).toEqual({ count: 500 });
  });

  it("says plainly what is wrong with any other", () => {
    expect(readExampleCount("")).toEqual({ problem: "Type a whole number of examples." });
    expect(readExampleCount("2.5")).toEqual({ problem: "Type a whole number of examples." });
    expect(readExampleCount("0")).toEqual({ problem: "Ask for between 1 and 500 examples." });
    expect(readExampleCount("501")).toEqual({ problem: "Ask for between 1 and 500 examples." });
  });
});

describe("what the dialog says once they are drawn", () => {
  const answer = { ok: true as const, fileName: "b1-both-7.csv", matches: 12, noMatches: 8 };

  it("names the file and how many were opened", () => {
    expect(examplesResult({ ...answer, opened: true })).toEqual({
      opened: true,
      lead: "Opened 20 examples in",
      fileName: "b1-both-7.csv",
      tail: "on your computer.",
    });
    expect(examplesResult({ ...answer, matches: 1, noMatches: 0, opened: true })?.lead).toBe(
      "Opened 1 example in",
    );
  });

  it("says the file was written when it could not be opened", () => {
    const result = examplesResult({ ...answer, opened: false });
    expect(result?.lead).toBe("Wrote 20 examples in");
    expect(result?.tail).toContain("Open it from the run's examples folder.");
  });

  it("leaves an answer with no examples to the problem box", () => {
    expect(examplesResult({ ok: false, error: "The run is gone." })).toBeNull();
  });

  it("counts each kind only when the file holds both", () => {
    expect(examplesSplit({ ...answer, opened: true })).toBe("12 matches and 8 with no match.");
    expect(examplesSplit({ ...answer, noMatches: 0, opened: true })).toBeNull();
  });
});

describe("the run's folder", () => {
  it("is named by its last part, as the command finds it in the canvas's runs", () => {
    expect(runFolderName("crosswalk/panel/runs/2026-11-27-140205")).toBe("2026-11-27-140205");
    expect(runFolderName("2026-11-27-140205-2")).toBe("2026-11-27-140205-2");
  });
});
