import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { chatTurn } from "./bench";
import { loadCase } from "./case";
import { replayClient } from "./replay";
import { main } from "./rescore";

const CASES = join(dirname(fileURLToPath(import.meta.url)), "cases");

/**
 * The re-score of a kept live run, which the bench's review asked for so a
 * scorer fix can be checked against a paid run without paying for another.
 */
describe("the chat bench's re-score", () => {
  let folder = "";
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it("scores a kept turn again and names each measure that moved", async () => {
    // The live chat's reply that an earlier scorer marked as not asking:
    // the two files as bullets, then "Which one should I use?" below them.
    const benchCase = loadCase(
      join(CASES, "count-unclear-table-and-chart"),
      "count-unclear-table-and-chart",
    );
    const replay = benchCase.replays.find(
      (item) => item.name === "asks which table below the files listed",
    );
    if (replay === undefined) {
      throw new Error("The case lost its replay.");
    }
    const { client, seen } = replayClient(replay);
    const turn = await chatTurn(benchCase, client, seen);
    folder = mkdtempSync(join(tmpdir(), "bench-rescore-"));
    const file = join(folder, "results.json");
    writeFileSync(
      file,
      JSON.stringify({
        scored: [
          {
            caseId: benchCase.id,
            name: "run 1",
            score: { valid: true, tool: true, asked: false, rows: null, unrequested: 0 },
            reply: turn.reply,
            refused: turn.refused,
            modelRefused: turn.modelRefused,
            lost: turn.lost,
            failed: turn.failed,
            requested: turn.requested,
            plan: turn.plan,
          },
        ],
      }),
    );
    const printed: string[] = [];
    expect(main([file], (line) => printed.push(line))).toBe(0);
    expect(printed.slice(-2)).toEqual([
      "Moved from the recorded scores:",
      "count-unclear-table-and-chart / run 1: asked NO -> yes",
    ]);
  });
});
