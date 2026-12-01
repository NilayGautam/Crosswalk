import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { chatTurn, scoreTurns, table } from "./bench";
import { loadCases } from "./case";
import { replayClient } from "./replay";

const CASES = join(dirname(fileURLToPath(import.meta.url)), "cases");

/**
 * The replays the bench must keep: the chat's earlier scripted tests, the
 * wrong proposals the plan for the bench and its review found, and a right
 * answer beside them. Listed here, apart from the case files, so deleting
 * one fails.
 */
const REQUIRED = [
  "case-firm-pairs / every partner, growing the card",
  "case-firm-pairs / Every partner without saying how",
  "cases-filed-2020 / keeps 2020",
  "cases-filed-2020 / keeps the wrong year",
  "cases-filed-2020 / keeps every year but 2020",
  "count-per-firm / Count per firm",
  "count-per-firm / Dedupe for a count",
  "count-per-firm / renames the firm ID after counting by it",
  "count-unclear-table-and-chart / counts, asks which table, records the chart",
  "count-unclear-table-and-chart / guesses the firm table",
  "count-unclear-table-and-chart / counts and asks about something else",
  "count-unclear-table-and-chart / asks which table with the files listed after a sentence",
  "count-unclear-table-and-chart / asks which table below the files listed",
  "count-unclear-table-and-chart / asks which table above the files listed",
  "count-unclear-table-and-chart / lists the files above an unrelated question",
  "count-unclear-table-and-chart / lists the files with a which beside an unrelated question",
  "count-unclear-table-and-chart / asks with the files in the question",
  "count-unclear-table-and-chart / lists the files above an unrelated question holding preferred",
  "file-of-cases / from the cases",
  "file-of-cases / File made from the wrong card",
  "file-of-cases / from the cases, as an Excel file",
  "file-of-cases / from the cases, as a Stata file",
  "file-of-cases / makes the same file twice",
  "filing-year / a formula",
  "filing-year / Formula naming a missing column",
  "filing-year / takes the year with Clean",
  "filing-year / a formula naming the column in capitals",
  "firm-name-by-id / link by firm ID",
  "firm-name-by-id / link to the legacy ID",
  "firm-name-by-id / link the case ID to the firm ID",
  "firm-name-by-id / link the filing date to the firm ID",
  "firm-name-by-id / link on a column that does not exist",
  "firm-name-by-id / fuzzy name match nobody asked for",
  "firm-name-by-id / Bring over from the same card",
  "firm-name-several-partners / asks what to do with several partners",
  "firm-name-several-partners / keeps the first partner silently",
  "firm-name-several-partners / asks an unrelated question in the same words",
  "firm-name-several-partners / asks with the choices as a list",
  "firm-name-several-partners / asks in its own words",
  "fixed-width-ids / pads with spaces",
  "fixed-width-ids / pads with zeros",
  "flag-filed-2020 / a formula",
  "flag-filed-2020 / Classify where a formula fits",
  "flag-filed-2020 / flags every year but 2020",
  "flag-filed-2020 / a yes or no formula",
  "flags-2020-and-2021 / a formula for each year",
  "flags-2020-and-2021 / one column for both years",
  "flags-2020-and-2021 / looks for the years in the case ID",
  "flags-2020-and-2021 / a 1 or 0 formula for each year",
  "named-stata-file / names and types it as asked",
  "named-stata-file / renames it to a CSV after proposing it",
  "sample-ten-percent / a tenth of the rows",
  "sample-ten-percent / Sample of every row",
  "two-files-padded-ids / pads the IDs and makes both files",
  "two-files-padded-ids / counts by the padded ID",
  "two-files-padded-ids / counts by a brought-over ID",
];

/**
 * The bench's scripted replay, on every change: each development case's
 * scripted replies go through the real chat tools and plan checks, the
 * canvas's merge and Accept, and the local runner, with no model, and must
 * score as each reply records. A change to the checks, the merge, the
 * runner or the scorer that moves a score fails here. The plan behind it is
 * the chat test bench (spec/Tech.md).
 */
describe("the chat bench's scripted replay", () => {
  it("scores every scripted reply of every development case as it records", async () => {
    const cases = loadCases(CASES);
    expect(
      cases.flatMap((benchCase) =>
        benchCase.replays.map((replay) => `${benchCase.id} / ${replay.name}`),
      ),
    ).toEqual(expect.arrayContaining(REQUIRED));
    const turns = [];
    for (const benchCase of cases) {
      for (const replay of benchCase.replays) {
        const { client, seen } = replayClient(replay);
        turns.push({ benchCase, name: replay.name, turn: await chatTurn(benchCase, client, seen) });
      }
    }
    const scored = scoreTurns(turns);
    console.log(table(scored));
    expect(
      scored.map(({ caseId, name, score, turn }) => ({
        caseId,
        name,
        score,
        requested: turn.requested,
      })),
    ).toEqual(
      cases.flatMap((benchCase) =>
        benchCase.replays.map((replay) => ({
          caseId: benchCase.id,
          name: replay.name,
          score: replay.expect,
          requested: replay.requested,
        })),
      ),
    );
  }, 120_000);
});
