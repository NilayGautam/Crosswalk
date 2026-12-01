import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type Anthropic from "@anthropic-ai/sdk";
import { anthropicClient } from "../src/ai/anthropic";
import { CHAT_MODEL } from "../src/ai/chat";
import { chatTurn, type Scored, scoreTurns, table, watchRequests } from "./bench";
import { type BenchCase, loadCases } from "./case";

/**
 * The live runner: the bench's cases through the real chat and the real
 * model, on the researcher's own Anthropic key, with a dollar cap. It never
 * runs with the checks; run it by hand (README.md in this folder).
 */

/**
 * The most one run may be allowed to spend. Live checks were approved up to
 * $5; a higher cap is a reviewed change to this line, not a flag.
 */
export const MAX_CAP = 5;

/**
 * Dollars per million tokens. A reply from any other model, such as a
 * fallback after a refusal, is priced at the dearest listed rate, so the
 * cap errs toward stopping early.
 */
const PRICES: Record<
  string,
  { input: number; output: number; cacheWrite: number; cacheRead: number }
> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
};
const DEAREST = { input: 10, output: 50, cacheWrite: 12.5, cacheRead: 1 };

/**
 * What one request is held to cost before its usage is known: a 20,000
 * token prompt and the chat's whole 32,000 token reply allowance, at the
 * chat model's rates. A request starts only when this much is left under
 * the cap, so the cap holds even though usage is known only at the end.
 */
export const FIRST_RESERVE = 0.75;

export interface Usage {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

export function dollars(model: string, usage: Usage): number {
  const price = PRICES[model] ?? DEAREST;
  return (
    (usage.input * price.input +
      usage.cacheWrite * price.cacheWrite +
      usage.cacheRead * price.cacheRead +
      usage.output * price.output) /
    1_000_000
  );
}

export class CapReached extends Error {}

/** The running total, kept by a fetch that reads each streamed reply's usage as the SDK reads it. */
export class Meter {
  spent = 0;
  /** The dearest single request seen, which the next request must leave room for. */
  reserve: number;
  usage: Usage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
  /**
   * Why the meter turned a request down, or null. Kept here because the SDK
   * wraps an error thrown by its fetch as a connection error, so the
   * CapReached itself does not reach the caller.
   */
  capped: string | null = null;

  constructor(
    readonly cap: number,
    reserve = FIRST_RESERVE,
  ) {
    this.reserve = reserve;
  }

  wrap(fetch: typeof globalThis.fetch): typeof globalThis.fetch {
    return async (url, init) => {
      if (this.spent + this.reserve > this.cap) {
        this.capped = `Stopped at the cap: $${this.spent.toFixed(4)} spent, and the next request may cost up to $${this.reserve.toFixed(2)}.`;
        throw new CapReached(this.capped);
      }
      const response = await fetch(url, init);
      if (response.body === null) {
        return response;
      }
      return new Response(response.body.pipeThrough(this.reader()), {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    };
  }

  /** Passes a reply's stream through unchanged, adding its usage to the total once it ends. */
  private reader(): TransformStream<Uint8Array, Uint8Array> {
    const decoder = new TextDecoder();
    let pending = "";
    let model = CHAT_MODEL;
    const usage: Usage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
    const read = (line: string) => {
      if (!line.startsWith("data: ")) {
        return;
      }
      let event: {
        type?: string;
        message?: { model?: string; usage?: Record<string, number | null> };
        usage?: Record<string, number | null>;
      };
      try {
        event = JSON.parse(line.slice(6));
      } catch {
        return;
      }
      const counts = event.type === "message_start" ? event.message?.usage : event.usage;
      if (event.type === "message_start" && event.message?.model !== undefined) {
        model = event.message.model;
      }
      if (counts === undefined) {
        return;
      }
      usage.input = counts.input_tokens ?? usage.input;
      usage.cacheWrite = counts.cache_creation_input_tokens ?? usage.cacheWrite;
      usage.cacheRead = counts.cache_read_input_tokens ?? usage.cacheRead;
      usage.output = counts.output_tokens ?? usage.output;
    };
    return new TransformStream({
      transform: (chunk, controller) => {
        pending += decoder.decode(chunk, { stream: true });
        const lines = pending.split("\n");
        pending = lines.pop() ?? "";
        lines.forEach(read);
        controller.enqueue(chunk);
      },
      flush: () => {
        read(pending);
        const cost = dollars(model, usage);
        this.spent += cost;
        this.reserve = Math.max(this.reserve, cost);
        for (const key of Object.keys(usage) as (keyof Usage)[]) {
          this.usage[key] += usage[key];
        }
      },
    });
  }
}

export interface LiveOptions {
  cases: BenchCase[];
  cap: number;
  runs: number;
  /** Makes the client for the metered fetch; the real key's client unless a test stands in. */
  client: (fetch: typeof globalThis.fetch) => Anthropic;
  /** What reaches Anthropic under the meter; the network unless a test stands in. */
  fetch?: typeof globalThis.fetch;
  reserve?: number;
}

export interface LiveResult {
  caseId: string;
  run: number;
  usage: Usage;
  dollars: number;
  seconds: number;
  /** Why the run did not finish, such as the cap; null when it did. */
  stopped: string | null;
}

/** Runs every case `runs` times, stopping at the cap, and scores the runs that finished. */
export async function runLive(options: LiveOptions): Promise<{
  scored: Scored[];
  results: LiveResult[];
  spent: number;
}> {
  const meter = new Meter(options.cap, options.reserve);
  const { fetch, seen } = watchRequests(meter.wrap(options.fetch ?? globalThis.fetch));
  const client = options.client(fetch);
  const finished = [];
  const results: LiveResult[] = [];
  for (let run = 1; run <= options.runs; run++) {
    for (const benchCase of options.cases) {
      const before = { spent: meter.spent, usage: { ...meter.usage } };
      const started = performance.now();
      let stopped: string | null = null;
      try {
        const turn = await chatTurn(benchCase, client, seen);
        finished.push({ benchCase, name: `run ${run}`, turn });
      } catch (error) {
        stopped = meter.capped ?? (error instanceof Error ? error.message : String(error));
      }
      results.push({
        caseId: benchCase.id,
        run,
        usage: {
          input: meter.usage.input - before.usage.input,
          cacheWrite: meter.usage.cacheWrite - before.usage.cacheWrite,
          cacheRead: meter.usage.cacheRead - before.usage.cacheRead,
          output: meter.usage.output - before.usage.output,
        },
        dollars: meter.spent - before.spent,
        seconds: (performance.now() - started) / 1000,
        stopped,
      });
      if (meter.capped !== null) {
        return { scored: scoreTurns(finished), results, spent: meter.spent };
      }
    }
  }
  return { scored: scoreTurns(finished), results, spent: meter.spent };
}

/** Reads the command line; a reason it cannot start is thrown before any key is read. */
export function readOptions(argv: string[]): {
  cap: number;
  runs: number;
  casesFolder: string;
  only: string[];
  out: string | null;
} {
  const { values } = parseArgs({
    args: argv,
    options: {
      cap: { type: "string" },
      runs: { type: "string", default: "1" },
      cases: { type: "string" },
      case: { type: "string", multiple: true, default: [] },
      out: { type: "string" },
    },
  });
  if (values.cap === undefined) {
    throw new Error(`Give a dollar cap with --cap, at most ${MAX_CAP}. Nothing was run.`);
  }
  const cap = Number(values.cap);
  if (!Number.isFinite(cap) || cap <= 0 || cap > MAX_CAP) {
    throw new Error(
      `The cap must be a number of dollars above 0 and at most ${MAX_CAP}. Nothing was run.`,
    );
  }
  const runs = Number(values.runs);
  if (!Number.isInteger(runs) || runs < 1) {
    throw new Error("--runs must be a whole number from 1. Nothing was run.");
  }
  const here = dirname(fileURLToPath(import.meta.url));
  return {
    cap,
    runs,
    casesFolder: values.cases === undefined ? join(here, "cases") : resolve(values.cases),
    only: values.case,
    out: values.out ?? null,
  };
}

async function main(): Promise<void> {
  const options = readOptions(process.argv.slice(2));
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (apiKey === undefined || apiKey === "") {
    throw new Error("Set ANTHROPIC_API_KEY to the key to run with. Nothing was run.");
  }
  const workspaceId = process.env.ANTHROPIC_WORKSPACE_ID || null;
  const cases = loadCases(options.casesFolder).filter(
    (item) => options.only.length === 0 || options.only.includes(item.id),
  );
  const { scored, results, spent } = await runLive({
    cases,
    cap: options.cap,
    runs: options.runs,
    client: (fetch) => anthropicClient({ apiKey, workspaceId }, { fetch }),
  });
  console.log(table(scored));
  for (const result of results) {
    console.log(
      [
        `${result.caseId} / run ${result.run}`,
        `$${result.dollars.toFixed(4)}`,
        `${result.usage.input} in, ${result.usage.cacheWrite} cache write, ${result.usage.cacheRead} cache read, ${result.usage.output} out`,
        `${result.seconds.toFixed(1)}s`,
        result.stopped ?? "",
      ].join("\t"),
    );
  }
  console.log(`Spent $${spent.toFixed(4)} of the $${options.cap} cap on ${CHAT_MODEL}.`);
  if (options.out !== null) {
    writeFileSync(
      options.out,
      `${JSON.stringify(
        {
          model: CHAT_MODEL,
          cap: options.cap,
          spent,
          results,
          scored: scored.map(({ caseId, name, turn, score }) => ({
            caseId,
            name,
            score,
            reply: turn.reply,
            refused: turn.refused,
            runError: turn.run?.error ?? null,
          })),
        },
        null,
        2,
      )}\n`,
    );
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
