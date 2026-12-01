import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type Anthropic from "@anthropic-ai/sdk";
import { type AnthropicCredentials, anthropicClient, WORKSPACE_HEADER } from "../src/ai/anthropic";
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
 * from a model not listed above, such as a dated model id, is charged at,
 * so the cap errs toward stopping early.
 */
const DEAREST: Price = { input: 10, output: 50, cacheWrite: 12.5, cacheRead: 1 };

/** Where the live runner sends the chat. Fixed, so no environment setting can send the key elsewhere. */
export const ANTHROPIC_API = "https://api.anthropic.com";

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
 * A request's ceiling: its counted prompt tokens priced as one-hour cache
 * writes, twice the input rate and the dearest way a token can be read, and
 * the request's whole max_tokens as output. The chat's cache writes last
 * five minutes, at 1.25 times the input rate, so the doubled rate leaves
 * room for Anthropic's token count, an estimate, to run low. It is not a
 * guarantee: a count far enough below the billed prompt passes it, which
 * the meter finds from the reply's usage and stops the run.
 */
export function ceiling(model: string, promptTokens: number, maxTokens: number): number {
  const price = PRICES[model] ?? DEAREST;
  return (promptTokens * 2 * price.input + maxTokens * price.output) / 1_000_000;
}

export class CapReached extends Error {}

/** Request fields the token count reads; the rest do not add to the prompt. */
const COUNTED = ["model", "system", "tools", "messages", "thinking", "tool_choice"];

/**
 * The request headers the meter passes on from the SDK: the API version, its
 * betas and the body's type. The key and workspace headers it sets itself
 * from the run's own credentials. Everything else is dropped, such as
 * headers the SDK adds from the ANTHROPIC_CUSTOM_HEADERS setting.
 */
const PASSED_HEADERS = ["accept", "anthropic-beta", "anthropic-version", "content-type"];

/** The beta the SDK's tool runner adds to keep a conversation on the server, which a count has no use for. */
const THREADS_BETA = /^message-threads-/;

/**
 * The running total, kept by a fetch that holds each request's ceiling
 * before it is sent and releases it only once the reply's billable total is
 * confirmed. `known` is what confirmed replies cost; `held` is the ceiling
 * of every request whose cost could not be confirmed, which stays counted
 * against the cap and stops the run.
 *
 * Each request's prompt is counted, never guessed. A request that starts a
 * conversation on the server, or sends the whole conversation, is counted
 * whole by Anthropic's token-counting endpoint, which is free. One that
 * continues a conversation sends only its new messages: its prompt is the
 * previous reply's confirmed prompt and output, plus the count of its new
 * messages as text. The chat's server-side fallback is taken off every
 * request, because a fallback may answer again on a model and at a cost
 * the request cannot name ahead; a refusal it would have retried scores as
 * the model refusing.
 *
 * The meter sends only to `origin`, follows no redirect, and sends only
 * `credentials` and the headers in PASSED_HEADERS. It sends nothing while
 * an earlier request's cost is unresolved, whether its stream is still
 * open, broke off or was cancelled, and stops when a reply reports more
 * than its ceiling.
 */
export class Meter {
  known = 0;
  held = 0;
  usage: Usage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
  /**
   * Why the meter turned a request down, or null. Kept here because the SDK
   * wraps an error thrown by its fetch as a connection error, so the
   * CapReached itself does not reach the caller.
   */
  capped: string | null = null;
  /** How many sent requests have not yet had their cost confirmed or found uncertain. */
  unresolved = 0;
  /** The confirmed prompt and output of the chat turn's last reply, which a continuation builds on. */
  private last: { prompt: number; output: number } | null = null;

  constructor(
    readonly cap: number,
    readonly origin: string,
    private readonly credentials: AnthropicCredentials,
  ) {}

  /** Everything counted against the cap: the known cost and every ceiling still held. */
  get spent(): number {
    return this.known + this.held;
  }

  /** Starts a chat turn, which starts a new conversation on the server. */
  newTurn(): void {
    this.last = null;
  }

  /**
   * Stops the run when a request's cost is still unresolved after its turn:
   * a stream that broke off or was cancelled never reaches the reader's end.
   */
  settle(): void {
    if (this.unresolved > 0 && this.capped === null) {
      this.capped =
        "Stopped: a reply's stream ended before its cost was known, so its ceiling stays counted.";
    }
  }

  private stop(reason: string): never {
    this.capped = reason;
    throw new CapReached(reason);
  }

  /** Anthropic's count of a request's prompt tokens, through the same key; null when it gives none. */
  private async count(
    fetch: typeof globalThis.fetch,
    url: string,
    headers: Headers,
    body: Record<string, unknown>,
  ): Promise<number | null> {
    const counting = new Headers(headers);
    const betas = (counting.get("anthropic-beta") ?? "")
      .split(",")
      .map((beta) => beta.trim())
      .filter((beta) => beta !== "" && !THREADS_BETA.test(beta));
    if (betas.length === 0) {
      counting.delete("anthropic-beta");
    } else {
      counting.set("anthropic-beta", betas.join(","));
    }
    counting.delete("content-length");
    counting.delete("idempotency-key");
    // The count is asked of the same address as the request, as its sibling path.
    const target = new URL(url);
    if (!target.pathname.endsWith("/v1/messages")) {
      return null;
    }
    target.pathname += "/count_tokens";
    try {
      const response = await fetch(target, {
        method: "POST",
        redirect: "error",
        headers: counting,
        body: JSON.stringify(
          Object.fromEntries(COUNTED.filter((key) => key in body).map((key) => [key, body[key]])),
        ),
      });
      const answer = (await response.json()) as { input_tokens?: unknown };
      return response.ok && typeof answer.input_tokens === "number" ? answer.input_tokens : null;
    } catch {
      return null;
    }
  }

  wrap(fetch: typeof globalThis.fetch): typeof globalThis.fetch {
    return async (input, init) => {
      if (this.capped !== null) {
        this.stop(this.capped);
      }
      if (this.unresolved > 0) {
        this.stop(
          "Stopped: an earlier reply's cost was never confirmed, so its ceiling stays counted and nothing more was sent.",
        );
      }
      const unbounded = "Stopped: a request's cost could not be bounded, so it was not sent.";
      const url = input instanceof Request ? input.url : String(input);
      if (new URL(url).origin !== this.origin) {
        this.stop(`Stopped: a request was addressed outside ${this.origin}, so it was not sent.`);
      }
      let body: Record<string, unknown> | null = null;
      try {
        body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
      } catch {
        body = null;
      }
      if (body === null || typeof body.model !== "string" || typeof body.max_tokens !== "number") {
        this.stop(unbounded);
      }
      const model = body.model as string;
      const maxTokens = body.max_tokens as number;
      delete body.fallbacks;
      const given = new Headers(init?.headers);
      const headers = new Headers();
      for (const name of PASSED_HEADERS) {
        const value = given.get(name);
        if (value !== null) {
          headers.set(name, value);
        }
      }
      // The key goes as the SDK sends one: a bearer token.
      headers.set("authorization", `Bearer ${this.credentials.apiKey}`);
      if (this.credentials.workspaceId !== null) {
        headers.set(WORKSPACE_HEADER, this.credentials.workspaceId);
      }
      const thread = body.thread as { type?: unknown } | undefined;
      let prompt: number | null;
      if (thread?.type === "continue") {
        const added = await this.count(fetch, url, headers, {
          model,
          messages: [{ role: "user", content: JSON.stringify(body.messages) }],
        });
        prompt =
          this.last === null || added === null ? null : this.last.prompt + this.last.output + added;
      } else {
        prompt = await this.count(fetch, url, headers, body);
      }
      if (prompt === null) {
        this.stop(unbounded);
      }
      const most = ceiling(model, prompt, maxTokens);
      if (this.spent + most > this.cap) {
        this.stop(
          `Stopped at the cap: $${this.spent.toFixed(4)} counted, and the next request could cost up to $${most.toFixed(2)}.`,
        );
      }
      this.held += most;
      this.unresolved += 1;
      this.last = null;
      const uncertain = (why: string) => {
        this.capped = `Stopped: ${why}, so its $${most.toFixed(2)} ceiling stays counted.`;
      };
      let response: Response;
      try {
        response = await fetch(url, {
          method: init?.method ?? "POST",
          signal: init?.signal ?? null,
          redirect: "error",
          headers,
          body: JSON.stringify(body),
        });
      } catch (error) {
        uncertain("a request failed before its cost was known");
        throw error;
      }
      if (response.body === null) {
        uncertain("a reply had no usage");
        return response;
      }
      return new Response(response.body.pipeThrough(this.reader(most, uncertain)), {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    };
  }

  /**
   * Passes a reply's stream through unchanged. The reply's cost is confirmed
   * only when the stream held its opening usage, a final output count and
   * its end, with no fallback: then the request
   * is charged that instead of its ceiling. Anything less keeps the ceiling
   * held and stops the run.
   */
  private reader(
    most: number,
    uncertain: (why: string) => void,
  ): TransformStream<Uint8Array, Uint8Array> {
    const decoder = new TextDecoder();
    let pending = "";
    let model: string | null = null;
    let opened = false;
    let counted = false;
    let ended = false;
    let fallback = false;
    const usage: Usage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
    const number = (value: unknown) => (typeof value === "number" ? value : 0);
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
      const counts = event.type === "message_start" ? event.message?.usage : event.usage;
      // More than one iteration, or one that names a fallback, means a fallback served the reply.
      if (
        Array.isArray(counts?.iterations) &&
        (counts.iterations.length > 1 ||
          counts.iterations.some(
            (iteration: unknown) =>
              typeof iteration === "object" &&
              iteration !== null &&
              (iteration as { type?: unknown }).type === "fallback_message",
          ))
      ) {
        fallback = true;
      }
      if (event.type === "content_block_start" && event.content_block?.type === "fallback") {
        fallback = true;
      } else if (event.type === "message_start" && typeof counts?.input_tokens === "number") {
        model = event.message?.model ?? null;
        opened = true;
        usage.input = counts.input_tokens;
        usage.cacheWrite = number(counts.cache_creation_input_tokens);
        usage.cacheRead = number(counts.cache_read_input_tokens);
      } else if (event.type === "message_delta" && typeof counts?.output_tokens === "number") {
        counted = true;
        usage.output = counts.output_tokens;
        // A final count restates the prompt when it has one; the later figure stands.
        usage.input = typeof counts.input_tokens === "number" ? counts.input_tokens : usage.input;
        usage.cacheWrite =
          typeof counts.cache_creation_input_tokens === "number"
            ? counts.cache_creation_input_tokens
            : usage.cacheWrite;
        usage.cacheRead =
          typeof counts.cache_read_input_tokens === "number"
            ? counts.cache_read_input_tokens
            : usage.cacheRead;
      } else if (event.type === "message_stop") {
        ended = true;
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
        this.unresolved -= 1;
        if (fallback) {
          uncertain("a reply came from a fallback, whose cost is not reported in full");
          return;
        }
        if (!opened || !counted || !ended) {
          uncertain("a reply's billable total could not be confirmed");
          return;
        }
        this.held -= most;
        // A model the price list does not name, such as a dated id, is charged at the dearest rates.
        const cost = dollars(model ?? "", usage);
        this.known += cost;
        if (cost > most) {
          this.capped = `Stopped: a reply cost $${cost.toFixed(4)}, more than the $${most.toFixed(2)} ceiling held for it, so the bound cannot be trusted.`;
        }
        this.last = {
          prompt: usage.input + usage.cacheWrite + usage.cacheRead,
          output: usage.output,
        };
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
  /** The one address requests may go to, such as https://api.anthropic.com. */
  origin: string;
  /** The key and workspace every request carries, whatever headers the client adds. */
  credentials: AnthropicCredentials;
  /** Makes the client for the metered fetch. */
  client: (fetch: typeof globalThis.fetch) => Anthropic;
  /** What reaches Anthropic under the meter; the network unless a test stands in. */
  fetch?: typeof globalThis.fetch;
}

export interface LiveResult {
  caseId: string;
  run: number;
  usage: Usage;
  /** What the turn's confirmed replies cost. */
  dollars: number;
  /** The ceilings still held for the turn's replies whose cost could not be confirmed. */
  held: number;
  seconds: number;
  /** Why the turn did not finish, such as the cap or a lost connection; null when it did. */
  stopped: string | null;
}

export interface LiveRun {
  /** Every turn that ran, scored; a turn that failed is scored as failed, not dropped. */
  scored: Scored[];
  results: LiveResult[];
  known: number;
  held: number;
  /** How many sent requests never had their cost resolved; a run with any is incomplete. */
  unresolved: number;
  /** How many of the turns asked for never ran or were cut off by the meter. */
  notRun: number;
  /** Why the turns that ran could not be scored, such as the local runner failing; null when they were. */
  scoringError: string | null;
}

/**
 * Runs every case `runs` times and scores each turn. The meter's stop ends
 * the run: the turn it cut off is not scored, since the chat did not fail
 * it, and the run is incomplete.
 */
export async function runLive(options: LiveOptions): Promise<LiveRun> {
  const meter = new Meter(options.cap, new URL(options.origin).origin, options.credentials);
  const { fetch, seen } = watchRequests(meter.wrap(options.fetch ?? globalThis.fetch));
  const client = options.client(fetch);
  const done: { benchCase: BenchCase; name: string; turn: Omit<Turn, "run"> }[] = [];
  const results: LiveResult[] = [];
  const asked = options.runs * options.cases.length;
  const finish = (notRun: number): LiveRun => {
    // The money is spent by now: a scoring failure must not lose the record of what it bought.
    let scored: Scored[] = [];
    let scoringError: string | null = null;
    try {
      scored = scoreTurns(done);
    } catch (error) {
      scoringError = error instanceof Error ? error.message : String(error);
    }
    return {
      scored,
      results,
      known: meter.known,
      held: meter.held,
      unresolved: meter.unresolved,
      notRun,
      scoringError,
    };
  };
  for (let run = 1; run <= options.runs; run++) {
    for (const benchCase of options.cases) {
      const before = { known: meter.known, held: meter.held, usage: { ...meter.usage } };
      const started = performance.now();
      meter.newTurn();
      const turn = await chatTurn(benchCase, client, seen);
      meter.settle();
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
        dollars: meter.known - before.known,
        held: meter.held - before.held,
        seconds: (performance.now() - started) / 1000,
        stopped: cut ? meter.capped : turn.failed,
      });
      if (cut) {
        return finish(asked - done.length);
      }
    }
  }
  return finish(0);
}

export interface CommandOptions {
  cap: number;
  runs: number;
  casesFolder: string;
  only: string[];
  out: string | null;
}

/** Reads the command line; a reason it cannot start is thrown before any key is read. */
export function readOptions(argv: string[]): CommandOptions {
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

/** The cases to run: all in the folder, or the ones named, each of which must be there. */
export function selectCases(options: CommandOptions): BenchCase[] {
  const all = loadCases(options.casesFolder);
  const unknown = options.only.filter((id) => !all.some((item) => item.id === id));
  if (unknown.length > 0) {
    throw new Error(`No case named ${unknown.join(", ")} in that folder. Nothing was run.`);
  }
  const cases =
    options.only.length === 0 ? all : all.filter((item) => options.only.includes(item.id));
  if (cases.length === 0) {
    throw new Error("No cases in that folder. Nothing was run.");
  }
  return cases;
}

/**
 * The live command. The key comes from `env`; the requests go to
 * `destination`, which the command line fixes to Anthropic, so only a test
 * calling this directly can point them at a stand-in. Returns the exit code.
 */
export async function main(
  argv: string[],
  env: NodeJS.ProcessEnv,
  destination: string,
  print: (line: string) => void = console.log,
): Promise<number> {
  const options = readOptions(argv);
  const apiKey = env.ANTHROPIC_API_KEY;
  if (apiKey === undefined || apiKey === "") {
    throw new Error("Set ANTHROPIC_API_KEY to the key to run with. Nothing was run.");
  }
  const workspaceId = env.ANTHROPIC_WORKSPACE_ID || null;
  const cases = selectCases(options);
  const { scored, results, known, held, unresolved, notRun, scoringError } = await runLive({
    cases,
    cap: options.cap,
    runs: options.runs,
    origin: destination,
    credentials: { apiKey, workspaceId },
    client: (fetch) => anthropicClient({ apiKey, workspaceId }, { baseURL: destination, fetch }),
  });
  const failed = results.filter((result) => result.stopped !== null).length;
  const complete = notRun === 0 && failed === 0 && unresolved === 0 && scoringError === null;
  print(table(scored));
  for (const result of results) {
    print(
      [
        `${result.caseId} / run ${result.run}`,
        `$${result.dollars.toFixed(4)}`,
        result.held > 0 ? `$${result.held.toFixed(2)} held` : "",
        `${result.usage.input} in, ${result.usage.cacheWrite} cache write, ${result.usage.cacheRead} cache read, ${result.usage.output} out`,
        `${result.seconds.toFixed(1)}s`,
        result.stopped ?? "",
      ].join("\t"),
    );
  }
  print(`Known cost $${known.toFixed(4)} on ${CHAT_MODEL}, of the $${options.cap} cap.`);
  if (held > 0) {
    print(
      `A further $${held.toFixed(2)} is held, the ceilings of replies whose cost could not be confirmed; Anthropic's console shows what they cost.`,
    );
  }
  if (scoringError !== null) {
    print(`The turns could not be scored: ${scoringError}`);
  }
  if (options.out !== null) {
    writeFileSync(
      options.out,
      `${JSON.stringify(
        {
          model: CHAT_MODEL,
          cap: options.cap,
          known,
          held,
          unresolved,
          complete,
          notRun,
          scoringError,
          results,
          scored: scored.map(({ caseId, name, turn, score }) => ({
            caseId,
            name,
            score,
            reply: turn.reply,
            refused: turn.refused,
            modelRefused: turn.modelRefused,
            lost: turn.lost,
            failed: turn.failed,
            requested: turn.requested,
            runError: turn.run?.error ?? null,
            plan: turn.plan,
            files: turn.run?.files ?? null,
          })),
        },
        null,
        2,
      )}\n`,
    );
  }
  if (!complete) {
    print(
      `Incomplete: ${failed} turn(s) did not finish and ${options.runs * cases.length - scored.length} of ${options.runs * cases.length} were not scored. Do not compare this run as a baseline.`,
    );
    return 1;
  }
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2), process.env, ANTHROPIC_API).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    },
  );
}
