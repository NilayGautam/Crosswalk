import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type Anthropic from "@anthropic-ai/sdk";
import { anthropicClient } from "../src/ai/anthropic";
import { CHAT_MODEL } from "../src/ai/chat";
import { chatTurn, type Scored, scoreTurns, table, watchRequests } from "./bench";
import { type BenchCase, loadCases } from "./case";
import type { Turn } from "./score";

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

/** Dollars per million tokens, from Anthropic's published model prices. */
interface Price {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
}

const PRICES: Record<string, Price> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
};

/**
 * The dearest listed rates of any model, Claude Fable 5.1's: what a reply
 * from a model not listed above, such as a fallback after a refusal, is
 * charged at, so the cap errs toward stopping early.
 */
const DEAREST: Price = { input: 10, output: 50, cacheWrite: 12.5, cacheRead: 1 };

/**
 * Tokens the API may add to a request beyond what its body holds, such as
 * the wrapping of each message and the tool-use instructions.
 */
const OVERHEAD_TOKENS = 4_000;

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

/**
 * The most one request can cost. Its prompt is at most the tokens of every
 * request body sent in the chat turn so far, one byte each at most, with the
 * replies they got, since the SDK's tool runner keeps the conversation in a
 * thread on the server and sends only what is new. Every prompt token is
 * priced as a one-hour cache write, twice the input rate, the dearest way a
 * token can be read; the reply is the request's whole max_tokens. A request
 * that allows server-side fallbacks may also be answered again in full by
 * any other model, at the dearest rates.
 */
export function ceiling(model: string, promptTokens: number, maxTokens: number, fallback: boolean) {
  const cost = (price: Price) =>
    (promptTokens * 2 * price.input + maxTokens * price.output) / 1_000_000;
  return cost(PRICES[model] ?? DEAREST) + (fallback ? cost(DEAREST) : 0);
}

export class CapReached extends Error {}

/**
 * The running total, kept by a fetch that charges each request its ceiling
 * before it is sent, and puts back the difference once the streamed reply's
 * usage is read in full. A request whose usage cannot be read keeps its
 * ceiling charged and stops the run.
 */
export class Meter {
  spent = 0;
  usage: Usage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
  /**
   * Why the meter turned a request down, or null. Kept here because the SDK
   * wraps an error thrown by its fetch as a connection error, so the
   * CapReached itself does not reach the caller.
   */
  capped: string | null = null;
  /** The upper bound on the prompt of the chat turn's next request, in tokens. */
  private thread = 0;

  constructor(readonly cap: number) {}

  /** Starts a chat turn, which starts a new conversation on the server. */
  newTurn(): void {
    this.thread = 0;
  }

  private stop(reason: string): never {
    this.capped = reason;
    throw new CapReached(reason);
  }

  wrap(fetch: typeof globalThis.fetch): typeof globalThis.fetch {
    return async (url, init) => {
      if (this.capped !== null) {
        this.stop(this.capped);
      }
      const text = typeof init?.body === "string" ? init.body : null;
      const body = text === null ? null : (JSON.parse(text) as Record<string, unknown>);
      if (
        text === null ||
        body === null ||
        typeof body.model !== "string" ||
        typeof body.max_tokens !== "number"
      ) {
        this.stop("Stopped: a request's cost could not be bounded, so it was not sent.");
      }
      const model = body.model as string;
      const maxTokens = body.max_tokens as number;
      this.thread += Buffer.byteLength(text as string) + OVERHEAD_TOKENS;
      const most = ceiling(model, this.thread, maxTokens, body.fallbacks !== undefined);
      if (this.spent + most > this.cap) {
        this.stop(
          `Stopped at the cap: $${this.spent.toFixed(4)} spent, and the next request could cost up to $${most.toFixed(2)}.`,
        );
      }
      this.spent += most;
      let response: Response;
      try {
        response = await fetch(url, init);
      } catch (error) {
        this.capped = `Stopped: a request failed before its usage was known, so its $${most.toFixed(2)} ceiling stays counted.`;
        throw error;
      }
      if (response.body === null) {
        this.capped = `Stopped: a reply had no usage, so its $${most.toFixed(2)} ceiling stays counted.`;
        return response;
      }
      return new Response(response.body.pipeThrough(this.reader(most, maxTokens)), {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    };
  }

  /**
   * Passes a reply's stream through unchanged. Once it ends with its final
   * usage, from one model, the request is charged that instead of its
   * ceiling. After a fallback the ceiling stays; with no final usage the
   * ceiling stays and the run stops.
   */
  private reader(most: number, maxTokens: number): TransformStream<Uint8Array, Uint8Array> {
    const decoder = new TextDecoder();
    let pending = "";
    let model: string | null = null;
    let final = false;
    let fallback = false;
    const usage: Usage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
    const read = (line: string) => {
      if (!line.startsWith("data: ")) {
        return;
      }
      let event: {
        type?: string;
        message?: { model?: string; usage?: Record<string, unknown> };
        content_block?: { type?: string };
        usage?: Record<string, unknown>;
      };
      try {
        event = JSON.parse(line.slice(6));
      } catch {
        return;
      }
      if (event.type === "content_block_start" && event.content_block?.type === "fallback") {
        fallback = true;
      }
      const counts = event.type === "message_start" ? event.message?.usage : event.usage;
      if (event.type === "message_start") {
        model = event.message?.model ?? null;
      }
      if (counts === undefined) {
        return;
      }
      if (Array.isArray(counts.iterations) && counts.iterations.length > 1) {
        fallback = true;
      }
      const count = (key: string, now: number) =>
        typeof counts[key] === "number" ? (counts[key] as number) : now;
      usage.input = count("input_tokens", usage.input);
      usage.cacheWrite = count("cache_creation_input_tokens", usage.cacheWrite);
      usage.cacheRead = count("cache_read_input_tokens", usage.cacheRead);
      usage.output = count("output_tokens", usage.output);
      if (event.type === "message_delta") {
        final = true;
      }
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
        if (!final) {
          this.capped = `Stopped: a reply's full usage could not be read, so its $${most.toFixed(2)} ceiling stays counted.`;
          this.thread += maxTokens;
          return;
        }
        if (fallback) {
          // The final usage may cover only the model that answered last; the ceiling covers both.
          this.thread += maxTokens;
          return;
        }
        // A model the price list does not name, such as a dated id, is charged at the dearest rates.
        this.spent += dollars(model ?? "", usage) - most;
        this.thread += usage.output;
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
}

export interface LiveResult {
  caseId: string;
  run: number;
  usage: Usage;
  dollars: number;
  seconds: number;
  /** Why the turn did not finish, such as the cap or a lost connection; null when it did. */
  stopped: string | null;
}

export interface LiveRun {
  /** Every turn that ran, scored; a turn that failed is scored as failed, not dropped. */
  scored: Scored[];
  results: LiveResult[];
  spent: number;
  /** How many of the turns asked for never ran or were cut off by the meter. */
  notRun: number;
}

/**
 * Runs every case `runs` times and scores each turn. The meter's stop ends
 * the run: the turn it cut off is not scored, since the chat did not fail
 * it, and the run is incomplete.
 */
export async function runLive(options: LiveOptions): Promise<LiveRun> {
  const meter = new Meter(options.cap);
  const { fetch, seen } = watchRequests(meter.wrap(options.fetch ?? globalThis.fetch));
  const client = options.client(fetch);
  const done: { benchCase: BenchCase; name: string; turn: Omit<Turn, "run"> }[] = [];
  const results: LiveResult[] = [];
  const asked = options.runs * options.cases.length;
  for (let run = 1; run <= options.runs; run++) {
    for (const benchCase of options.cases) {
      const before = { spent: meter.spent, usage: { ...meter.usage } };
      const started = performance.now();
      meter.newTurn();
      const turn = await chatTurn(benchCase, client, seen);
      const cut = meter.capped !== null;
      if (!cut) {
        done.push({ benchCase, name: `run ${run}`, turn });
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
        stopped: cut ? meter.capped : turn.failed,
      });
      if (cut) {
        return {
          scored: scoreTurns(done),
          results,
          spent: meter.spent,
          notRun: asked - done.length,
        };
      }
    }
  }
  return { scored: scoreTurns(done), results, spent: meter.spent, notRun: 0 };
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
  const { scored, results, spent, notRun } = await runLive({
    cases,
    cap: options.cap,
    runs: options.runs,
    client: (fetch) => anthropicClient({ apiKey, workspaceId }, { fetch }),
  });
  const failed = results.filter((result) => result.stopped !== null).length;
  const complete = notRun === 0 && failed === 0;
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
  console.log(`Spent at most $${spent.toFixed(4)} of the $${options.cap} cap on ${CHAT_MODEL}.`);
  if (!complete) {
    console.log(
      `Incomplete: ${failed} turn(s) did not finish and ${notRun} of ${options.runs * cases.length} were not scored. Do not compare this run as a baseline.`,
    );
    process.exitCode = 1;
  }
  if (options.out !== null) {
    writeFileSync(
      options.out,
      `${JSON.stringify(
        {
          model: CHAT_MODEL,
          cap: options.cap,
          spent,
          complete,
          notRun,
          results,
          scored: scored.map(({ caseId, name, turn, score }) => ({
            caseId,
            name,
            score,
            reply: turn.reply,
            refused: turn.refused,
            modelRefused: turn.modelRefused,
            failed: turn.failed,
            requested: turn.requested,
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
