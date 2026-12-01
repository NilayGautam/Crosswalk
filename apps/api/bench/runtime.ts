import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plan } from "@crosswalk/contract";
import type { BenchCase } from "./case";

const HERE = dirname(fileURLToPath(import.meta.url));
const RUNTIME = resolve(HERE, "../../../runtime");

export interface MadeFile {
  fileName: string;
  columns: string[];
  rows: string[][];
}

/** What the local runner made of one plan: its refusal, or the files it wrote. */
export interface RunOutcome {
  error: string | null;
  files: MadeFile[];
}

export interface RunJob {
  id: string;
  benchCase: BenchCase;
  plan: Plan;
}

/** The live runner's Anthropic key and workspace stay with the chat; the local runner never needs them. */
export function runnerEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith("ANTHROPIC_")));
}

/**
 * Runs each plan with the runtime the command uses, in one Python process
 * for all of them, through uv as the project's tests run it. The runner's
 * own refusals come back as errors; a failure of the process itself throws.
 */
export function runPlans(jobs: RunJob[]): Map<string, RunOutcome> {
  if (jobs.length === 0) {
    return new Map();
  }
  const input = jobs.map(({ id, benchCase, plan }) => ({
    id,
    folder: benchCase.folder,
    plan,
    datasets: benchCase.datasets.map((dataset) => ({
      datasetId: dataset.id,
      key: dataset.id,
      name: dataset.name,
      path: benchCase.files.get(dataset.id) ?? dataset.path,
      sheet: null,
      format: "csv",
      columns: dataset.columns.map((column) => column.name),
    })),
  }));
  const done = spawnSync(
    "uv",
    ["--directory", RUNTIME, "run", "--no-editable", "python", join(HERE, "run_plans.py")],
    {
      input: JSON.stringify(input),
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      env: runnerEnvironment(process.env),
    },
  );
  if (done.status !== 0) {
    throw new Error(`The local runner stopped (${done.status}): ${done.stderr || done.error}`);
  }
  const answers = JSON.parse(done.stdout) as ({ id: string } & RunOutcome)[];
  return new Map(answers.map(({ id, error, files }) => [id, { error, files }]));
}
