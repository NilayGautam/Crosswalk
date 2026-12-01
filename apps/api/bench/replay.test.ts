import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { chatTurn, scoreTurns, table } from "./bench";
import { loadCases } from "./case";
import { replayClient } from "./replay";

const CASES = join(dirname(fileURLToPath(import.meta.url)), "cases");

/**
 * The bench's scripted replay, on every change: each development case's
 * scripted replies go through the real chat tools, plan checks, Accept and
 * local runner, with no model, and must score as each reply records. A
 * change to the checks, the runner or the scorer that moves a score fails
 * here. The plan behind it is the chat test bench (spec/Tech.md).
 */
describe("the chat bench's scripted replay", () => {
  it("scores every scripted reply of every development case as it records", async () => {
    const cases = loadCases(CASES);
    const turns = [];
    for (const benchCase of cases) {
      for (const replay of benchCase.replays) {
        const { client, seen } = replayClient(replay);
        turns.push({ benchCase, name: replay.name, turn: await chatTurn(benchCase, client, seen) });
      }
    }
    const scored = scoreTurns(turns);
    console.log(table(scored));
    expect(scored.map(({ caseId, name, score }) => ({ caseId, name, score }))).toEqual(
      cases.flatMap((benchCase) =>
        benchCase.replays.map((replay) => ({
          caseId: benchCase.id,
          name: replay.name,
          score: replay.expect,
        })),
      ),
    );
  }, 120_000);
});
