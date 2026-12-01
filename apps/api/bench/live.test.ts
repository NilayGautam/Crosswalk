import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { sse } from "../test/anthropic";
import { loadCases } from "./case";
import { readOptions, runLive } from "./live";

const HERE = dirname(fileURLToPath(import.meta.url));
const CASES = join(HERE, "cases");

/**
 * The live runner spends the researcher's money, so the chat test bench's
 * plan (spec/Tech.md) holds it to a dollar cap of at most $5: it must refuse
 * to start without one, never send a request the cap could not cover, and
 * keep counting a request whose cost it could not read.
 */

/** Every chat request the stand-in fetch answers with one finished text reply. */
function answering(reply: () => Response) {
  const sent = { count: 0 };
  const fetch: typeof globalThis.fetch = async () => {
    sent.count += 1;
    return reply();
  };
  return { sent, fetch };
}

const client = (fetch: typeof globalThis.fetch) =>
  new Anthropic({ apiKey: "sk-ant-bench", maxRetries: 0, fetch });

const twoCases = () => loadCases(CASES).slice(0, 2);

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

  it("charges each finished reply what its usage says", async () => {
    const { sent, fetch } = answering(() => sse([{ type: "text", text: "Done." }], "end_turn"));
    const { spent, notRun, scored } = await runLive({
      cases: twoCases(),
      cap: 5,
      runs: 1,
      fetch,
      client,
    });
    expect(sent.count).toBe(2);
    // Each stand-in reply reports 10 tokens in and 5 out: $0.00014 at $4 and $20 per million.
    expect(spent).toBeCloseTo(0.00028, 8);
    expect(notRun).toBe(0);
    expect(scored).toHaveLength(2);
  });

  it("never sends a request whose reply alone could pass the cap", async () => {
    const { sent, fetch } = answering(() => sse([{ type: "text", text: "Done." }], "end_turn"));
    // The chat allows 32,000 reply tokens, which at $20 per million could cost $0.64.
    const { spent, notRun, results } = await runLive({
      cases: twoCases(),
      cap: 0.5,
      runs: 1,
      fetch,
      client,
    });
    expect(sent.count).toBe(0);
    expect(spent).toBe(0);
    expect(notRun).toBe(2);
    expect(results[0]?.stopped).toMatch(/^Stopped at the cap: \$0\.0000 spent/);
  });

  it("keeps a cut-off reply's ceiling counted and sends nothing more", async () => {
    const { sent, fetch } = answering(() => {
      const whole = sse([{ type: "text", text: "Done." }], "end_turn");
      return new Response(
        whole.body?.pipeThrough(
          new TransformStream<Uint8Array, Uint8Array>({
            // Ends the stream before the final usage arrives, as a broken connection would.
            transform: (chunk, controller) => {
              const text = new TextDecoder().decode(chunk);
              const cut = text.indexOf("event: message_delta");
              if (cut === -1) {
                controller.enqueue(chunk);
              } else {
                controller.enqueue(new TextEncoder().encode(text.slice(0, cut)));
                controller.terminate();
              }
            },
          }),
        ),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    });
    const { spent, notRun, results } = await runLive({
      cases: twoCases(),
      cap: 5,
      runs: 1,
      fetch,
      client,
    });
    expect(sent.count).toBe(1);
    // At least the reply allowance, 32,000 tokens at $20 and, for a fallback, $50 per million.
    expect(spent).toBeGreaterThan(2.24);
    expect(spent).toBeLessThanOrEqual(5);
    expect(notRun).toBe(2);
    expect(results.map((result) => result.stopped)).toEqual([
      expect.stringMatching(/full usage could not be read/),
    ]);
  });
});

describe("the live command", () => {
  let server: Server | null = null;
  let folder: string | null = null;
  afterEach(() => {
    server?.close();
    server = null;
    if (folder !== null) {
      rmSync(folder, { recursive: true, force: true });
      folder = null;
    }
  });

  /** A stand-in Anthropic API on this computer, answering every request with one text reply. */
  async function standIn(): Promise<{ url: string; requests: string[] }> {
    const requests: string[] = [];
    server = createServer(async (request, response) => {
      requests.push(`${request.method} ${request.url}`);
      const answer = sse([{ type: "text", text: "Done." }], "end_turn");
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(await answer.text());
    });
    await new Promise<void>((done) => server?.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    return { url: `http://127.0.0.1:${port}`, requests };
  }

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
    return new Promise<{ code: number | null; output: string }>((done) =>
      child.on("close", (code) => done({ code, output })),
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

  it("scores a case folder kept outside the project", async () => {
    const api = await standIn();
    folder = mkdtempSync(join(tmpdir(), "bench-held-out-"));
    cpSync(join(CASES, "count-per-firm"), join(folder, "held-out-count"), { recursive: true });
    const out = join(folder, "run.json");
    const { code, output } = await command(["--cap", "5", "--cases", folder, "--out", out], {
      ANTHROPIC_BASE_URL: api.url,
      ANTHROPIC_API_KEY: "sk-ant-bench",
    });
    expect(output).toMatch(/held-out-count \/ run 1/);
    expect(code).toBe(0);
    expect(api.requests).toEqual(["POST /v1/messages"]);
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
