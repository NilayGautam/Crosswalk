import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { planSchema } from "@crosswalk/contract";
import { z } from "zod";
import { type Scored, scoreTurns, table } from "./bench";
import { loadCases, scoreSchema } from "./case";

/**
 * Scores a live run's results file (written with --out) again with the
 * scorer as it stands, at no cost: each turn's kept plan goes through the
 * canvas's Accept and the local runner again, and no model is called.
 */

const keptTurnSchema = z.object({
  caseId: z.string(),
  name: z.string(),
  score: scoreSchema,
  reply: z.string(),
  refused: z.number().int().min(0),
  modelRefused: z.boolean(),
  /** Absent from files written before the results kept it. */
  lost: z.number().int().min(0).optional(),
  failed: z.string().nullable(),
  requested: z.array(z.string()),
  plan: planSchema,
});

const resultsSchema = z.object({
  /** Absent from files written by tests that kept only the turns. */
  complete: z.boolean().optional(),
  scored: z.array(keptTurnSchema),
});

const MEASURES = ["valid", "tool", "asked", "rows", "unrequested"] as const;

export interface Rescored {
  complete: boolean | undefined;
  kept: z.infer<typeof keptTurnSchema>[];
  scored: Scored[];
}

/** Scores a results file's kept turns again against the cases in `casesFolder`. */
export function rescore(file: string, casesFolder: string): Rescored {
  const cases = loadCases(casesFolder);
  const results = resultsSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  const kept = results.scored;
  const turns = kept.map((turn) => {
    const benchCase = cases.find((item) => item.id === turn.caseId);
    if (benchCase === undefined) {
      throw new Error(`No case named ${turn.caseId} in that folder. Nothing was scored.`);
    }
    return {
      benchCase,
      name: turn.name,
      turn: {
        plan: turn.plan,
        reply: turn.reply,
        refused: turn.refused,
        modelRefused: turn.modelRefused,
        lost: turn.lost ?? 0,
        failed: turn.failed,
        requested: turn.requested,
      },
    };
  });
  return { complete: results.complete, kept, scored: scoreTurns(turns) };
}

export function main(argv: string[], print: (line: string) => void): number {
  const { values, positionals } = parseArgs({
    args: argv,
    options: { cases: { type: "string" } },
    allowPositionals: true,
  });
  const [file] = positionals;
  if (file === undefined || positionals.length > 1) {
    throw new Error("Give one results file, written by the live runner's --out.");
  }
  const here = dirname(fileURLToPath(import.meta.url));
  const { kept, scored } = rescore(
    file,
    values.cases === undefined ? join(here, "cases") : resolve(values.cases),
  );
  print(table(scored));
  if (kept.some((turn) => turn.lost === undefined)) {
    print(
      "The file does not say how many proposals the canvas merge left out; valid counts none left out.",
    );
  }
  const mark = (value: boolean | number | null) =>
    value === null ? "-" : value === true ? "yes" : value === false ? "NO" : String(value);
  const moved = scored.flatMap(({ caseId, name, score }, index) =>
    MEASURES.filter((measure) => score[measure] !== kept[index]?.score[measure]).map(
      (measure) =>
        `${caseId} / ${name}: ${measure} ${mark(kept[index]?.score[measure] ?? null)} -> ${mark(score[measure])}`,
    ),
  );
  print(
    moved.length === 0
      ? "No measure moved from the recorded scores."
      : "Moved from the recorded scores:",
  );
  for (const line of moved) {
    print(line);
  }
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2), console.log);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
