import { spawn } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import {
  createServer,
  type IncomingHttpHeaders,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sse } from "../test/anthropic";
import { loadCases } from "./case";
import { ANTHROPIC_API, CapReached, Meter, main, readOptions, runLive } from "./live";
import { replayFetch } from "./replay";

const HERE = dirname(fileURLToPath(import.meta.url));
const CASES = join(HERE, "cases");

/**
 * The live runner spends the researcher's money, so the chat test bench's
 * plan (spec/Tech.md) holds it to a dollar cap of at most $5: it must refuse
 * to start without one, never send a request whose ceiling the cap could
 * not cover, stop when a reply costs more than its ceiling, and keep
 * counting a request whose cost it could not confirm.
 */

/** The chat's whole reply allowance at Opus 5.5's $20 per million output tokens. */
const REPLY_CEILING = (32_000 * 20) / 1_000_000;

/** A stream of one reply with `drop` events left out, then `insert` added before its `before` event. */
function edited(
  reply: Response,
  insert: string,
  drop: string[] = [],
  before = "message_delta",
): Response {
  return new Response(
    reply.body?.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform: (chunk, controller) => {
          let text = new TextDecoder().decode(chunk);
          for (const name of drop) {
            text = text.replace(new RegExp(`event: ${name}\\ndata: .*\\n\\n`), "");
          }
          controller.enqueue(
            new TextEncoder().encode(text.replace(`event: ${before}`, `${insert}event: ${before}`)),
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
function api(reply: (n: number) => Response | Promise<Response>, prompt = 10) {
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

const KEY = { apiKey: "sk-ant-bench", workspaceId: null };

const client = (fetch: typeof globalThis.fetch) =>
  new Anthropic({ apiKey: "sk-ant-bench", maxRetries: 0, fetch });

/** The live runner over `cases`, at Anthropic's own address, where the stand-in client sends. */
const live = (options: Omit<Parameters<typeof runLive>[0], "origin" | "client" | "credentials">) =>
  runLive({ origin: ANTHROPIC_API, client, credentials: KEY, ...options });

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
    const { known, held, notRun, scored } = await live({
      cases: twoCases(),
      cap: 5,
      runs: 1,
      fetch,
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
    const { known, held, notRun, results } = await live({
      cases: twoCases(),
      cap: REPLY_CEILING - 0.01,
      runs: 1,
      fetch,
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
      return live({ cases: oneCase(), cap, runs: 1, fetch: stand.fetch }).then((result) => ({
        result,
        stand,
      }));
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
    const { known, held, results } = await live({
      cases: oneCase(),
      cap: 1.8,
      runs: 1,
      fetch: stand.fetch,
    });
    expect(stand.chat).toHaveLength(1);
    expect(known).toBeCloseTo(0.4001, 8);
    expect(held).toBe(0);
    expect(results[0]?.stopped).toMatch(/could cost up to \$1\.44/);
  });

  it("bounds a continued conversation by the size of the tool results it adds", async () => {
    const chat: Record<string, unknown>[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const body = JSON.parse(String(init?.body));
      if (String(input).includes("count_tokens")) {
        // The continuation's new messages arrive as one text message; the stand-in counts them large.
        const added = JSON.stringify(body.messages).includes("tool_result");
        return Response.json({ input_tokens: added ? 100_000 : 10 });
      }
      chat.push(body);
      return chat.length === 1
        ? sse(
            [{ type: "tool_use", id: "toolu_1", name: "withdraw", input: { partId: "none" } }],
            "tool_use",
          )
        : done();
    };
    // The continuation's ceiling over 100,015 tokens is $1.44; with the first reply's $0.00014
    // it passes a $1.40 cap. Without its tool results counted it would be $0.64 and be sent.
    const { known, held, results } = await live({ cases: oneCase(), cap: 1.4, runs: 1, fetch });
    expect(chat).toHaveLength(1);
    expect(known).toBeCloseTo(0.00014, 8);
    expect(held).toBe(0);
    expect(results[0]?.stopped).toMatch(/could cost up to \$1\.44/);
  });

  it("stops when a reply reports more than the ceiling held for it", async () => {
    // The count says 10 prompt tokens; the reply reports 1,000,000, which cost $4 at $4 per million.
    const { chat, fetch } = api(() =>
      sse([{ type: "text", text: "Done." }], "end_turn", { input: 1_000_000, output: 5 }),
    );
    const { known, held, notRun, results } = await live({
      cases: twoCases(),
      cap: 5,
      runs: 1,
      fetch,
    });
    expect(chat).toHaveLength(1);
    expect(known).toBeCloseTo(4.0001, 8);
    expect(held).toBe(0);
    expect(notRun).toBe(2);
    expect(results[0]?.stopped).toMatch(/more than the \$0\.64 ceiling held for it/);
  });

  it("sends nothing to an address other than its own", async () => {
    const { chat, counted, fetch } = api(done);
    const { results } = await runLive({
      cases: oneCase(),
      cap: 5,
      runs: 1,
      origin: ANTHROPIC_API,
      credentials: KEY,
      fetch,
      client: (metered) =>
        new Anthropic({
          apiKey: "sk-ant-bench",
          maxRetries: 0,
          baseURL: "https://elsewhere.example",
          fetch: metered,
        }),
    });
    expect(counted).toHaveLength(0);
    expect(chat).toHaveLength(0);
    expect(results[0]?.stopped).toMatch(/addressed outside https:\/\/api\.anthropic\.com/);
  });

  it("sends nothing more while a cancelled reply's cost is unresolved", async () => {
    // A reply that opens and then waits, so its end, and its final usage, never arrive.
    const opened = (await done().text()).split("event: content_block_start")[0] as string;
    const meter = new Meter(5, ANTHROPIC_API, KEY);
    const { chat, fetch } = api(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start: (controller) => controller.enqueue(new TextEncoder().encode(opened)),
          }),
        ),
    );
    const metered = meter.wrap(fetch);
    const request = {
      method: "POST",
      body: JSON.stringify({ model: "claude-opus-5-5", max_tokens: 32_000, messages: [] }),
    };
    const reply = await metered(`${ANTHROPIC_API}/v1/messages`, request);
    const reader = (reply.body as ReadableStream<Uint8Array>).getReader();
    await reader.read();
    await reader.cancel();
    await expect(metered(`${ANTHROPIC_API}/v1/messages`, request)).rejects.toThrow(CapReached);
    expect(chat).toHaveLength(1);
    expect(meter.unresolved).toBe(1);
    expect(meter.held).toBeCloseTo(REPLY_CEILING + (10 * 8) / 1_000_000, 8);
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
    const { known, held, results } = await live({
      cases: oneCase(),
      cap: 5,
      runs: 1,
      fetch,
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
      "the connection breaks off after some of the reply's text",
      async () => {
        // Once text has streamed the chat does not ask again, so no later request shows the loss.
        const whole = await done().text();
        const opened = new TextEncoder().encode(
          whole.slice(0, whole.indexOf("event: content_block_stop")),
        );
        return new Response(
          new ReadableStream<Uint8Array>({
            start: (controller) => controller.enqueue(opened),
            // Called once the opening is read: erroring with it still queued would drop it.
            pull: (controller) => controller.error(new TypeError("terminated")),
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      },
      /stream ended before its cost was known/,
    ],
    [
      "the final usage names a fallback as its only iteration",
      () =>
        edited(
          done(),
          `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5, iterations: [{ type: "fallback_message", input_tokens: 10, output_tokens: 5 }] } })}\n\n`,
          ["message_delta"],
          "message_stop",
        ),
      /from a fallback/,
    ],
    [
      "the final usage has no output count",
      () =>
        edited(
          done(),
          `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: {} })}\n\n`,
          ["message_delta"],
          "message_stop",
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
    const { known, held, notRun, results } = await live({
      cases: twoCases(),
      cap: 5,
      runs: 1,
      fetch,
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
  afterEach(() => {
    for (const server of servers.splice(0)) {
      server.close();
    }
    if (folder !== null) {
      rmSync(folder, { recursive: true, force: true });
      folder = null;
    }
    vi.unstubAllEnvs();
  });

  /**
   * A stand-in Anthropic API on this computer. Token counts answer 10; chat
   * requests get `answer`'s reply, by default one text reply. It keeps each
   * request's method, path and headers.
   */
  async function standIn(
    answer: (body: string, response: ServerResponse) => Promise<void> = async (_, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(await done().text());
    },
  ): Promise<{ url: string; requests: string[]; headers: IncomingHttpHeaders[] }> {
    const requests: string[] = [];
    const headers: IncomingHttpHeaders[] = [];
    const server = createServer(async (request, response) => {
      requests.push(`${request.method} ${request.url}`);
      headers.push(request.headers);
      let body = "";
      for await (const chunk of request) {
        body += chunk;
      }
      if (request.url?.startsWith("/v1/messages/count_tokens")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ input_tokens: 10 }));
        return;
      }
      await answer(body, response);
    });
    servers.push(server);
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    const { port } = server.address() as AddressInfo;
    return { url: `http://127.0.0.1:${port}`, requests, headers };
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
    folder = mkdtempSync(join(tmpdir(), "bench-held-out-"));
    cpSync(join(CASES, "count-per-firm"), join(folder, "held-out-count"), { recursive: true });
    // The stand-in proposes what the case's own replay does: a count per firm and its file.
    const proposal = loadCases(folder)[0]?.replays[0];
    if (proposal === undefined) {
      throw new Error("The held-out case lost its replay.");
    }
    const answer = replayFetch(proposal);
    const api = await standIn(async (body, response) => {
      const reply = await answer(`${ANTHROPIC_API}/v1/messages`, { method: "POST", body });
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(await reply.text());
    });
    const elsewhere = await standIn();
    vi.stubEnv("ANTHROPIC_BASE_URL", elsewhere.url);
    vi.stubEnv("ANTHROPIC_CUSTOM_HEADERS", "x-bench-extra: sent");
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "bench-token");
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
    // Three turns of tool calls and the reply, each counted before it is sent.
    expect(api.requests).toEqual(
      Array.from({ length: 4 }, () => [
        "POST /v1/messages/count_tokens",
        "POST /v1/messages",
      ]).flat(),
    );
    expect(elsewhere.requests).toEqual([]);
    for (const sent of api.headers) {
      expect(sent.authorization).toBe("Bearer sk-ant-bench");
      expect(sent["x-bench-extra"]).toBeUndefined();
    }
    const written = JSON.parse(readFileSync(out, "utf8"));
    expect(written).toMatchObject({ complete: true, held: 0, unresolved: 0 });
    // Rows right means the file the plan made held the case's typed rows: F-1 with 2 cases, the rest 1.
    expect(written.scored).toEqual([
      expect.objectContaining({
        caseId: "held-out-count",
        score: { valid: true, tool: true, asked: null, rows: true, unrequested: 0 },
        runError: null,
      }),
    ]);
    // The results keep what the turn proposed and what its file held, so a paid run's scores can be checked.
    const [kept] = written.scored;
    expect(kept.plan.cards).toContainEqual(
      expect.objectContaining({
        status: "proposed",
        origin: expect.objectContaining({ kind: "count" }),
      }),
    );
    expect(kept.files).toHaveLength(1);
    expect([...kept.files[0].rows].sort()).toEqual([
      ["F-1", "2"],
      ["F-2", "1"],
      ["F-3", "1"],
      ["F-4", "1"],
    ]);
  });

  it("keeps the record of what a run spent when its turns cannot be scored", async () => {
    folder = mkdtempSync(join(tmpdir(), "bench-held-out-"));
    const cases = join(folder, "cases");
    cpSync(join(CASES, "count-per-firm"), join(cases, "held-out-count"), { recursive: true });
    const proposal = loadCases(cases)[0]?.replays[0];
    if (proposal === undefined) {
      throw new Error("The held-out case lost its replay.");
    }
    const answer = replayFetch(proposal);
    const api = await standIn(async (body, response) => {
      const reply = await answer(`${ANTHROPIC_API}/v1/messages`, { method: "POST", body });
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(await reply.text());
    });
    // A local runner that fails, so the proposed file cannot be made and the turn cannot be scored.
    const tools = join(folder, "tools");
    mkdirSync(tools);
    writeFileSync(join(tools, "uv"), "#!/bin/sh\necho 'runner broke' >&2\nexit 3\n");
    chmodSync(join(tools, "uv"), 0o755);
    vi.stubEnv("PATH", `${tools}:${process.env.PATH}`);
    const out = join(folder, "run.json");
    const printed: string[] = [];
    const code = await main(
      ["--cap", "5", "--cases", cases, "--out", out],
      { ANTHROPIC_API_KEY: "sk-ant-bench" },
      api.url,
      (line) => printed.push(line),
    );
    expect(code).toBe(1);
    // Four stand-in replies of 10 tokens in and 5 out, at $4 and $20 per million.
    expect(printed.join("\n")).toMatch(/Known cost \$0\.0006 /);
    expect(printed.join("\n")).toMatch(/could not be scored: The local runner stopped \(3\)/);
    expect(printed.at(-1)).toMatch(
      /^Incomplete: 0 turn\(s\) did not finish and 1 of 1 were not scored\./,
    );
    const written = JSON.parse(readFileSync(out, "utf8"));
    expect(written).toMatchObject({ complete: false, held: 0, scored: [] });
    expect(written.known).toBeCloseTo(0.00056, 8);
    expect(written.scoringError).toMatch(/runner broke/);
    expect(written.results).toEqual([
      expect.objectContaining({ caseId: "held-out-count", stopped: null }),
    ]);
  });

  it.each([
    ["a token count", "/v1/messages/count_tokens", /could not be bounded/, 0],
    ["a chat request", "/v1/messages", /failed before its cost was known/, 0.64008],
  ])("follows no redirect from %s, and stops", async (_, from, reason, heldDollars) => {
    const elsewhere = await standIn();
    const server = createServer((request, response) => {
      if (request.url === from) {
        response.writeHead(307, { location: `${elsewhere.url}${from}` });
        response.end();
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ input_tokens: 10 }));
    });
    servers.push(server);
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    const { port } = server.address() as AddressInfo;
    folder = mkdtempSync(join(tmpdir(), "bench-held-out-"));
    cpSync(join(CASES, "count-per-firm"), join(folder, "held-out-count"), { recursive: true });
    const out = join(folder, "run.json");
    const code = await main(
      ["--cap", "5", "--cases", folder, "--out", out],
      { ANTHROPIC_API_KEY: "sk-ant-bench" },
      `http://127.0.0.1:${port}`,
      () => {},
    );
    expect(code).toBe(1);
    expect(elsewhere.requests).toEqual([]);
    const written = JSON.parse(readFileSync(out, "utf8"));
    expect(written.complete).toBe(false);
    expect(written.held).toBeCloseTo(heldDollars, 8);
    expect(written.results[0].stopped).toMatch(reason);
  });

  it("keeps the ceiling and reports the run incomplete when the connection breaks mid-reply", async () => {
    const api = await standIn(async (_, response) => {
      const reply = await done().text();
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(reply.slice(0, reply.indexOf("event: message_delta")));
      response.destroy();
    });
    folder = mkdtempSync(join(tmpdir(), "bench-held-out-"));
    cpSync(join(CASES, "count-per-firm"), join(folder, "held-out-count"), { recursive: true });
    cpSync(join(CASES, "count-per-firm"), join(folder, "held-out-again"), { recursive: true });
    const out = join(folder, "run.json");
    const code = await main(
      ["--cap", "5", "--cases", folder, "--out", out],
      { ANTHROPIC_API_KEY: "sk-ant-bench" },
      api.url,
      () => {},
    );
    expect(code).toBe(1);
    // The second case never sends: the first reply's cost was never resolved.
    expect(api.requests).toEqual(["POST /v1/messages/count_tokens", "POST /v1/messages"]);
    const written = JSON.parse(readFileSync(out, "utf8"));
    expect(written).toMatchObject({ complete: false, known: 0, notRun: 2, scored: [] });
    expect(written.held).toBeCloseTo(0.64008, 8);
    expect(written.results[0].stopped).toMatch(/ceiling stays counted/);
  });
});
