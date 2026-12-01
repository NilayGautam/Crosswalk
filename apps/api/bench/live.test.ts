import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { sse } from "../test/anthropic";
import { loadCases } from "./case";
import { readOptions, runLive } from "./live";

const CASES = join(dirname(fileURLToPath(import.meta.url)), "cases");

/**
 * The live runner spends the researcher's money, so the chat test bench's
 * plan (spec/Tech.md) holds it to a dollar cap: it must refuse to start
 * without one, and stop before a request the cap cannot cover.
 */
describe("the chat bench's live runner", () => {
  it.each([
    [[], /Give a dollar cap/],
    [["--cap", "0"], /above 0 and at most 5/],
    [["--cap", "five"], /above 0 and at most 5/],
    [["--cap", "5.01"], /above 0 and at most 5/],
  ])("refuses to start with %j", (argv, reason) => {
    expect(() => readOptions(argv)).toThrow(reason);
  });

  it("starts with a cap of at most $5", () => {
    expect(readOptions(["--cap", "5"]).cap).toBe(5);
  });

  it("sends no request once the next one could pass the cap", async () => {
    let requests = 0;
    // Each stand-in reply reports 10 tokens in and 5 out: $0.00014 at $4 and $20 per million.
    const answer: typeof globalThis.fetch = async () => {
      requests += 1;
      return sse([{ type: "text", text: "Which column holds the firm?" }], "end_turn");
    };
    const cases = loadCases(CASES).slice(0, 2);
    const { results, spent } = await runLive({
      cases,
      cap: 0.0005,
      runs: 3,
      reserve: 0.0002,
      fetch: answer,
      client: (fetch) => new Anthropic({ apiKey: "sk-ant-bench", maxRetries: 0, fetch }),
    });
    // Three requests fit: after them $0.00042 is spent, and $0.0002 more would pass $0.0005.
    expect(requests).toBe(3);
    expect(spent).toBeCloseTo(0.00042, 8);
    expect(results.map((result) => result.stopped === null)).toEqual([true, true, true, false]);
    expect(results[3]?.stopped).toMatch(/^Stopped at the cap: \$0\.0004 spent/);
  });
});
