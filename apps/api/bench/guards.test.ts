import {
  chmodSync,
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { emptyPlan } from "@crosswalk/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type BenchCase, loadCases } from "./case";
import { runnerEnvironment, runPlans } from "./runtime";

const CASES = join(dirname(fileURLToPath(import.meta.url)), "cases");

/**
 * Held-out cases come from a folder outside the project, so the bench reads
 * only a case's own plain files, and the live runner's Anthropic key never
 * reaches the local runner, which has no use for it (the chat test bench's
 * review).
 */
describe("the chat bench's guards", () => {
  let folder: string;
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(folder, { recursive: true, force: true });
  });

  /** A copy of one case in a fresh folder of cases, with its case.json changed by `edit`. */
  function heldOut(edit: (raw: { datasets: { file: string }[] }) => void = () => {}) {
    folder = mkdtempSync(join(tmpdir(), "bench-guards-"));
    const own = join(folder, "cases", "count");
    cpSync(join(CASES, "count-per-firm"), own, { recursive: true });
    const raw = JSON.parse(readFileSync(join(own, "case.json"), "utf8"));
    edit(raw);
    writeFileSync(join(own, "case.json"), JSON.stringify(raw));
    return own;
  }

  it("reads a copied case", () => {
    heldOut();
    expect(loadCases(join(folder, "cases")).map((item) => item.id)).toEqual(["count"]);
  });

  it("refuses a dataset named by a path out of its case's folder", () => {
    heldOut((raw) => {
      (raw.datasets[0] as { file: string }).file = "../../outside.csv";
    });
    writeFileSync(join(folder, "outside.csv"), "case_id,firm_id,filed\n");
    expect(() => loadCases(join(folder, "cases"))).toThrow(/"file"[\s\S]*must match pattern/);
  });

  it("refuses a dataset file that is a link", () => {
    const own = heldOut();
    writeFileSync(join(folder, "elsewhere.csv"), readFileSync(join(own, "cases.csv")));
    rmSync(join(own, "cases.csv"));
    symlinkSync(join(folder, "elsewhere.csv"), join(own, "cases.csv"));
    expect(() => loadCases(join(folder, "cases"))).toThrow(/not a plain file/);
  });

  it("refuses a case folder that is a link", () => {
    heldOut();
    symlinkSync(join(folder, "cases", "count"), join(folder, "cases", "linked"));
    expect(() => loadCases(join(folder, "cases"))).toThrow(/is a link/);
  });

  it("starts the local runner without the Anthropic key in its environment", () => {
    folder = mkdtempSync(join(tmpdir(), "bench-guards-"));
    // A stand-in for uv that answers with the names of the Anthropic settings it was given.
    const uv = join(folder, "uv");
    writeFileSync(
      uv,
      `#!/bin/sh\nnames=$(env | grep '^ANTHROPIC_' | cut -d= -f1 | tr '\\n' ' ')\nprintf '[{"id":"0","error":"%s","files":[]}]' "$names"\n`,
    );
    chmodSync(uv, 0o755);
    vi.stubEnv("PATH", `${folder}:${process.env.PATH}`);
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-bench");
    vi.stubEnv("ANTHROPIC_WORKSPACE_ID", "wrkspc_bench");
    const [benchCase] = loadCases(CASES);
    const outcome = runPlans([{ id: "0", benchCase: benchCase as BenchCase, plan: emptyPlan() }]);
    expect(outcome.get("0")?.error).toBe("");
  });

  it("gives the local runner no Anthropic key or workspace", () => {
    folder = mkdtempSync(join(tmpdir(), "bench-guards-"));
    expect(
      runnerEnvironment({
        PATH: "/usr/bin",
        ANTHROPIC_API_KEY: "sk-ant-bench",
        ANTHROPIC_WORKSPACE_ID: "wrkspc_bench",
      }),
    ).toEqual({ PATH: "/usr/bin" });
  });
});
