import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { chatTurn } from "./bench";
import { loadCase, type Score } from "./case";
import { compare, main } from "./compare";
import { replayClient } from "./replay";

const CASES = join(dirname(fileURLToPath(import.meta.url)), "cases");

/**
 * The keep-or-revert rule of the approved chat-improvement plan: a change
 * to the chat is kept only when it beats today's chat on held-out cases
 * beyond the noise range, right final rows do not drop and unrequested
 * edits do not rise; the builder sees only totals.
 */

const RIGHT: Score = { valid: true, tool: true, asked: null, rows: true, unrequested: 0 };
const WRONG: Score = { valid: true, tool: false, asked: null, rows: false, unrequested: 0 };

/** A side of 20 cases run 3 times each, right on the first `rightCases` of them. */
function side(rightCases: number, change: (index: number, score: Score) => Score = (_, s) => s) {
  const byCase = new Map<string, Score[]>();
  for (let index = 0; index < 20; index += 1) {
    const score = change(index, index < rightCases ? RIGHT : WRONG);
    byCase.set(`case-${index}`, [score, score, score]);
  }
  return { byCase, turns: 60 };
}

describe("the keep-or-revert comparison", () => {
  it("keeps a change whose gain is beyond the noise range", () => {
    // 6 of 20 cases gain a whole point: mean 0.3, spread √(4.2/19), so noise 1.96 × 0.4702 / √20.
    const result = compare(side(10), side(16));
    expect(result.right.gain).toBeCloseTo(0.3, 6);
    expect(result.right.noise).toBeCloseTo(0.2061, 4);
    expect(result.keep).toBe(true);
  });

  it("reverts a gain inside the noise range", () => {
    // 2 of 20 cases gain: mean 0.1, noise 1.96 × √(1.8/19) / √20 ≈ 0.135.
    const result = compare(side(10), side(12));
    expect(result.keep).toBe(false);
    expect(result.reasons).toEqual(["its gain on right is not beyond the noise range"]);
  });

  it("reverts a gain that costs right final rows", () => {
    // The 6 newly right cases make no right rows, and one case right before loses its rows.
    const changed = side(16, (index, score) =>
      index === 0 || index >= 10 ? { ...score, rows: false } : score,
    );
    const result = compare(side(10), changed);
    expect(result.rows?.gain).toBeCloseTo(-0.05, 6);
    expect(result.reasons).toEqual(["right final rows dropped"]);
  });

  it("reverts a gain that adds unrequested edits", () => {
    const changed = side(16, (index, score) =>
      index === 0 ? { ...score, unrequested: 1 } : score,
    );
    expect(compare(side(10), changed).reasons).toEqual(["unrequested edits rose"]);
  });

  it("counts a question asked when needed as right, and one not asked as wrong", () => {
    const asked = side(20, (index, s) => (index < 6 ? { ...s, asked: true } : s));
    const notAsked = side(20, (index, s) => (index < 6 ? { ...s, asked: false } : s));
    expect(compare(notAsked, asked).right.gain).toBeCloseTo(0.3, 6);
  });
});

describe("the comparison command", () => {
  let folder = "";
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  async function results(file: string, picks: [string, string][], complete = true) {
    const scored = [];
    for (const [caseId, replayName] of picks) {
      const benchCase = loadCase(join(CASES, caseId), caseId);
      const replay = benchCase.replays.find((item) => item.name === replayName);
      if (replay === undefined) {
        throw new Error(`The case ${caseId} lost its replay ${replayName}.`);
      }
      const { client, seen } = replayClient(replay);
      const turn = await chatTurn(benchCase, client, seen);
      scored.push({
        caseId,
        name: "run 1",
        // Recorded as right whatever the turn did, so only scoring again gives the true score.
        score: RIGHT,
        reply: turn.reply,
        refused: turn.refused,
        modelRefused: turn.modelRefused,
        lost: turn.lost,
        failed: turn.failed,
        requested: turn.requested,
        plan: turn.plan,
      });
    }
    const path = join(folder, file);
    writeFileSync(path, JSON.stringify({ complete, scored }));
    return path;
  }

  it("scores both sides again and prints only totals", async () => {
    folder = mkdtempSync(join(tmpdir(), "bench-compare-"));
    const old = await results("old.json", [
      ["cases-filed-2020", "keeps the wrong year"],
      ["filing-year", "Formula naming a missing column"],
    ]);
    const changed = await results("new.json", [
      ["cases-filed-2020", "keeps 2020"],
      ["filing-year", "a formula"],
    ]);
    const printed: string[] = [];
    expect(main(["--old", old, "--new", changed], (line) => printed.push(line))).toBe(0);
    expect(printed).toEqual([
      "measure\told\tnew\tgain\tnoise",
      "right\t0.0%\t100.0%\t+100.0\t±0.0",
      "valid\t50.0%\t100.0%\t+50.0\t±98.0",
      "rows\t0.0%\t100.0%\t+100.0\t±0.0",
      "unrequested per turn\t0.00\t0.00\t+0.00\t±0.00",
      "2 cases; 2 turns of today's chat, 2 of the changed chat.",
      "Revert: it ran on 2 cases, fewer than the 20 a verdict needs.",
    ]);
  });

  it("refuses sides that ran different cases, without naming them", async () => {
    folder = mkdtempSync(join(tmpdir(), "bench-compare-"));
    const old = await results("old.json", [["cases-filed-2020", "keeps 2020"]]);
    const changed = await results("new.json", [["filing-year", "a formula"]]);
    expect(() => main(["--old", old, "--new", changed], () => {})).toThrow(
      "The two sides ran different cases. Nothing was compared.",
    );
  });

  it("refuses a run that did not complete", async () => {
    folder = mkdtempSync(join(tmpdir(), "bench-compare-"));
    const old = await results("old.json", [["cases-filed-2020", "keeps 2020"]], false);
    const changed = await results("new.json", [["cases-filed-2020", "keeps 2020"]]);
    expect(() => main(["--old", old, "--new", changed], () => {})).toThrow(
      "A results file is not a complete run. Nothing was compared.",
    );
  });
});
