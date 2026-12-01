import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { sse } from "../test/anthropic";
import { loadCases } from "./case";
import { main, readOptions, runLive } from "./live";

const HERE = dirname(fileURLToPath(import.meta.url));
const CASES = join(HERE, "cases");

/**
 * The live runner spends the researcher's money, so the chat test bench's
 * plan (spec/Tech.md) holds it to a dollar cap of at most $5: it must refuse
 * to start without one, never send a request the cap could not cover, and
 * keep counting a request whose cost it could not confirm.
 */

/** The chat's whole reply allowance at Opus 5.5's $20 per million output tokens. */
const REPLY_CEILING = (32_000 * 20) / 1_000_000;

/** A stream of one reply with `insert` added before its final usage, and `drop` events left out. */
function edited(reply: Response, insert: string, drop: string[] = []): Response {
  return new Response(
    reply.body?.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform: (chunk, controller) => {
          let text = new TextDecoder().decode(chunk);
          for (const name of drop) {
            text = text.replace(new RegExp(`event: ${name}\\ndata: .*\\n\\n`), "");
          }
          controller.enqueue(
            new TextEncoder().encode(
              text.replace("event: message_delta", `${insert}event: message_delta`),
            ),
          );
        },
      }),
    ),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
}

/**
 * A stand-in Anthropic API as a fetch: token counts answer `prompt`, and
 * chat requests answer `reply(n)` for the nth of them.
 */
function api(reply: (n: number) => Response, prompt = 10) {
  const chat: Record<string, unknown>[] = [];
  const counted: Record<string, unknown>[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const body = JSON.parse(String(init?.body));
    if (String(input).includes("/v1/messages/count_tokens")) {
      counted.push(body);
      return Response.json({ input_tokens: prompt });
    }
    chat.push(body);
    return reply(chat.length);
  };
  return { chat, counted, fetch };
}

const done = () => sse([{ type: "text", text: "Done." }], "end_turn");

const client = (fetch: typeof globalThis.fetch) =>
  new Anthropic({ apiKey: "sk-ant-bench", maxRetries: 0, fetch });

const twoCases = () => loadCases(CASES).slice(0, 2);
const oneCase = () => loadCases(CASES).slice(0, 1);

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

  it("charges each finished reply what its usage says, and sends no fallback", async () => {
    const { chat, fetch } = api(done);
    const { known, held, notRun, scored } = await runLive({
      cases: twoCases(),
      cap: 5,
      runs: 1,
      fetch,
      client,
    });
    expect(chat).toHaveLength(2);
    expect(chat.map((body) => "fallbacks" in body)).toEqual([false, false]);
    // Each stand-in reply reports 10 tokens in and 5 out: $0.00014 at $4 and $20 per million.
    expect(known).toBeCloseTo(0.00028, 8);
    expect(held).toBe(0);
    expect(notRun).toBe(0);
    expect(scored).toHaveLength(2);
  });

  it("never sends a request whose reply alone could pass the cap", async () => {
    const { chat, fetch } = api(done);
    const { known, held, notRun, results } = await runLive({
      cases: twoCases(),
      cap: REPLY_CEILING - 0.01,
      runs: 1,
      fetch,
      client,
    });
    expect(chat).toHaveLength(0);
    expect(known + held).toBe(0);
    expect(notRun).toBe(2);
    expect(results[0]?.stopped).toMatch(/^Stopped at the cap: \$0\.0000 counted/);
  });

  it("counts a new conversation's prompt before sending it", async () => {
    // 100,000 prompt tokens at twice the $4 input rate add $0.80 to the reply's ceiling.
    const run = (cap: number) => {
      const stand = api(done, 100_000);
      return runLive({ cases: oneCase(), cap, runs: 1, fetch: stand.fetch, client }).then(
        (result) => ({ result, stand }),
      );
    };
    const under = await run(REPLY_CEILING + 0.79);
    expect(under.stand.counted).toHaveLength(1);
    expect(under.stand.chat).toHaveLength(0);
    expect(under.result.results[0]?.stopped).toMatch(/could cost up to \$1\.44/);
    const over = await run(REPLY_CEILING + 0.81);
    expect(over.stand.chat).toHaveLength(1);
  });

  it("bounds a continued conversation by the last reply's prompt and output", async () => {
    // The first reply calls a tool, so the chat continues the conversation with only its result.
    const stand = api(
      (n) =>
        n === 1
          ? sse(
              [{ type: "tool_use", id: "toolu_1", name: "withdraw", input: { partId: "none" } }],
              "tool_use",
              { input: 100_000, output: 5 },
            )
          : done(),
      10,
    );
    // The first request's ceiling is $0.64; the reply costs $0.40; the continuation's ceiling,
    // over 100,005 tokens of earlier conversation, is $1.44: together $1.84.
    const { known, held, results } = await runLive({
      cases: oneCase(),
      cap: 1.8,
      runs: 1,
      fetch: stand.fetch,
      client,
    });
    expect(stand.chat).toHaveLength(1);
    expect(known).toBeCloseTo(0.4001, 8);
    expect(held).toBe(0);
    expect(results[0]?.stopped).toMatch(/could cost up to \$1\.44/);
  });

  it("sends nothing when the prompt cannot be counted", async () => {
    const chat: unknown[] = [];
    const fetch: typeof globalThis.fetch = async (input) => {
      if (String(input).includes("count_tokens")) {
        return Response.json({ type: "error" }, { status: 500 });
      }
      chat.push(input);
      return done();
    };
    const { known, held, results } = await runLive({
      cases: oneCase(),
      cap: 5,
      runs: 1,
      fetch,
      client,
    });
    expect(chat).toHaveLength(0);
    expect(known + held).toBe(0);
    expect(results[0]?.stopped).toMatch(/could not be bounded/);
  });

  it.each([
    [
      "the stream ends before its final usage",
      () =>
        new Response(
          (done().body as ReadableStream<Uint8Array>).pipeThrough(
            new TransformStream<Uint8Array, Uint8Array>({
              transform: (chunk, controller) => {
                const text = new TextDecoder().decode(chunk);
                controller.enqueue(
                  new TextEncoder().encode(text.slice(0, text.indexOf("event: message_delta"))),
                );
                controller.terminate();
              },
            }),
          ),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
      /billable total could not be confirmed/,
    ],
    [
      "the final usage has no output count",
      () =>
        edited(
          done(),
          `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: {} })}\n\n`,
          ["message_delta"],
        ),
      /billable total could not be confirmed/,
    ],
    [
      "the stream never says it ended",
      () => edited(done(), "", ["message_stop"]),
      /billable total could not be confirmed/,
    ],
    [
      "a fallback answered",
      () =>
        edited(
          done(),
          `event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: 1, content_block: { type: "fallback" } })}\n\n`,
        ),
      /from a fallback/,
    ],
  ])("keeps the ceiling held and stops when %s", async (_, reply, reason) => {
    const { chat, fetch } = api(reply);
    const { known, held, notRun, results } = await runLive({
      cases: twoCases(),
      cap: 5,
      runs: 1,
      fetch,
      client,
    });
    expect(chat).toHaveLength(1);
    expect(known).toBe(0);
    // The ceiling of a 10-token prompt and the whole reply allowance.
    expect(held).toBeCloseTo(REPLY_CEILING + (10 * 8) / 1_000_000, 8);
    expect(notRun).toBe(2);
    expect(results.map((result) => result.stopped)).toEqual([expect.stringMatching(reason)]);
  });
});

describe("the live command", () => {
  const servers: Server[] = [];
  let folder: string | null = null;
  const decoy = process.env.ANTHROPIC_BASE_URL;
  afterEach(() => {
    for (const server of servers.splice(0)) {
      server.close();
    }
    if (folder !== null) {
      rmSync(folder, { recursive: true, force: true });
      folder = null;
    }
    if (decoy === undefined) {
      delete process.env.ANTHROPIC_BASE_URL;
    } else {
      process.env.ANTHROPIC_BASE_URL = decoy;
    }
  });

  /** A stand-in Anthropic API on this computer, answering every chat request with one text reply. */
  async function standIn(): Promise<{ url: string; requests: string[] }> {
    const requests: string[] = [];
    const server = createServer(async (request, response) => {
      requests.push(`${request.method} ${request.url}`);
      if (request.url?.startsWith("/v1/messages/count_tokens")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ input_tokens: 10 }));
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(await done().text());
    });
    servers.push(server);
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    const { port } = server.address() as AddressInfo;
    return { url: `http://127.0.0.1:${port}`, requests };
  }

  /** The command as a person runs it, with no Anthropic setting but those in `env`. */
  function command(args: string[], env: Record<string, string>) {
    const base = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !name.startsWith("ANTHROPIC_")),
    );
    const child = spawn(join(HERE, "../node_modules/.bin/tsx"), [join(HERE, "live.ts"), ...args], {
      env: { ...base, ...env },
    });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    return new Promise<{ code: number | null; output: string }>((closed) =>
      child.on("close", (code) => closed({ code, output })),
    );
  }

  it("refuses to start without a key, before any request", async () => {
    const api = await standIn();
    const { code, output } = await command(["--cap", "1"], { ANTHROPIC_BASE_URL: api.url });
    expect(code).toBe(1);
    expect(output).toMatch(/Set ANTHROPIC_API_KEY/);
    expect(api.requests).toEqual([]);
  });

  it("refuses to start without a cap, before any request", async () => {
    const api = await standIn();
    const { code, output } = await command([], {
      ANTHROPIC_BASE_URL: api.url,
      ANTHROPIC_API_KEY: "sk-ant-bench",
    });
    expect(code).toBe(1);
    expect(output).toMatch(/Give a dollar cap/);
    expect(api.requests).toEqual([]);
  });

  it.each([
    [[], /No cases in that folder/],
    [["--case", "held-out-count", "--case", "missing"], /No case named missing/],
    [["--case", "missing"], /No case named missing/],
  ])("refuses a selection of no known cases, with %j, before any request", async (args, reason) => {
    const api = await standIn();
    folder = mkdtempSync(join(tmpdir(), "bench-held-out-"));
    if (args.length > 0) {
      cpSync(join(CASES, "count-per-firm"), join(folder, "held-out-count"), { recursive: true });
    } else {
      mkdirSync(join(folder, "empty"));
    }
    const cases = args.length > 0 ? folder : join(folder, "empty");
    await expect(
      main(
        ["--cap", "5", "--cases", cases, ...args],
        { ANTHROPIC_API_KEY: "sk-ant-bench" },
        api.url,
        () => {},
      ),
    ).rejects.toThrow(reason);
    expect(api.requests).toEqual([]);
  });

  it("scores a case folder kept outside the project, at the fixed destination only", async () => {
    const api = await standIn();
    const elsewhere = await standIn();
    process.env.ANTHROPIC_BASE_URL = elsewhere.url;
    folder = mkdtempSync(join(tmpdir(), "bench-held-out-"));
    cpSync(join(CASES, "count-per-firm"), join(folder, "held-out-count"), { recursive: true });
    const out = join(folder, "run.json");
    const printed: string[] = [];
    const code = await main(
      ["--cap", "5", "--cases", folder, "--out", out],
      { ANTHROPIC_API_KEY: "sk-ant-bench", ANTHROPIC_BASE_URL: elsewhere.url },
      api.url,
      (line) => printed.push(line),
    );
    expect(printed.join("\n")).toMatch(/held-out-count \/ run 1/);
    expect(code).toBe(0);
    expect(api.requests).toEqual(["POST /v1/messages/count_tokens", "POST /v1/messages"]);
    expect(elsewhere.requests).toEqual([]);
    const written = JSON.parse(readFileSync(out, "utf8"));
    expect(written.complete).toBe(true);
    expect(written.scored).toEqual([
      expect.objectContaining({
        caseId: "held-out-count",
        // A reply that proposes nothing: no count, so tool and rows are wrong.
        score: { valid: true, tool: false, asked: null, rows: false, unrequested: 0 },
      }),
    ]);
  });
});
