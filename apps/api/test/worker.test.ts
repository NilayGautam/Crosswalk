import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emptyPlan } from "@crosswalk/contract";
import type { Command, SessionSummary, SocketMessage } from "@crosswalk/contract/folder";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Browser, card, cliFetch, linkCli, openSession, type Reachable } from "./harness";

/**
 * The real thing: the Worker in the local Workers runtime, as `pnpm start`
 * runs it, with its D1 database and its Durable Objects on this computer.
 * The other tests hold the same rooms in memory; these check what only the
 * runtime can show, the sockets and what is left on disk.
 */

const ROOT = join(import.meta.dirname, "..");
const dataDir = mkdtempSync(join(tmpdir(), "crosswalk-worker-"));

/** Words that appear only in this canvas, so finding one anywhere means it was kept. */
const MARKS = [
  "narwhal_folder",
  "zebrafinch_cases.csv",
  "okapi_column",
  "Pangolin canvas",
  "capybara_file",
  "wombat measure error",
];

let child: ChildProcess;
let output = "";
let server: Reachable & { origin: string };

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() =>
        resolve(typeof address === "object" && address !== null ? address.port : 0),
      );
    });
  });
}

async function until<T>(what: string, read: () => Promise<T | null>, ms = 30_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read().catch(() => null);
    if (value !== null) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error(`Gave up waiting for ${what}.\n${output}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** One end of a real socket to a session, with what it has been sent so far. */
class Socket {
  readonly messages: SocketMessage[] = [];
  closed = false;
  private readonly socket: WebSocket;

  constructor(path: string, headers: Record<string, string>) {
    // Node's WebSocket takes headers, which a browser's does not: the command sends its token so.
    this.socket = new (
      WebSocket as unknown as new (
        url: string,
        options: { headers: Record<string, string> },
      ) => WebSocket
    )(`${server.origin.replace("http", "ws")}${path}`, { headers });
    this.socket.addEventListener("message", (event) => {
      this.messages.push(JSON.parse(String(event.data)) as SocketMessage);
    });
    this.socket.addEventListener("close", () => {
      this.closed = true;
    });
  }

  /** The first message with this name not yet taken, once it arrives. */
  take(event: string): Promise<SocketMessage> {
    return until(`a ${event} message`, async () => {
      const index = this.messages.findIndex((message) => message.event === event);
      return index < 0 ? null : (this.messages.splice(index, 1)[0] ?? null);
    });
  }

  close(): void {
    this.socket.close();
  }
}

/** Every file under a folder, as bytes read as text, so a word kept anywhere in one is found. */
function everythingIn(folder: string): { path: string; text: string }[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    return statSync(path).isDirectory()
      ? everythingIn(path)
      : [{ path, text: readFileSync(path).toString("latin1") }];
  });
}

beforeAll(async () => {
  const port = await freePort();
  const origin = `http://localhost:${port}`;
  child = spawn(process.execPath, [join(ROOT, "scripts", "serve.mjs")], {
    cwd: ROOT,
    env: { ...process.env, CROSSWALK_PORT: String(port), CROSSWALK_DATA_DIR: dataDir },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
    });
  }
  server = { origin, request: (path, init) => fetch(`${origin}${path}`, init) };
  await until("the server to start", async () =>
    (await fetch(`${origin}/api/health`)).ok ? true : null,
  );
}, 90_000);

afterAll(async () => {
  if (child.exitCode === null) {
    child.kill("SIGINT");
    await new Promise((resolve) => child.once("exit", resolve));
  }
});

describe("the Worker in the local Workers runtime", () => {
  it("relays a session between the command's socket and a tab's, lists it, and keeps nothing of it", async () => {
    const browser = new Browser(server);
    await browser.signUp("ada@example.com");
    const token = await linkCli(server, browser);
    const send = cliFetch(server, token);
    const cli = { authorization: `Bearer ${token}` };

    const opened = await openSession(send, {
      folderName: "narwhal_folder",
      datasets: [card("zebrafinch_cases.csv", ["okapi_column", "year"])],
    });
    const at = `/api/sessions/${opened.sessionId}`;

    // A command from before sockets asks for a stream, and is told to update.
    const old = await fetch(`${server.origin}${at}/commands`, { headers: cli });
    expect(old.status).toBe(426);
    expect(((await old.json()) as { error: string }).error).toContain("too old");

    const command = new Socket(`${at}/commands`, cli);
    await command.take("ready");
    const tab = new Socket(`${at}/events`, {
      cookie: browser.cookieHeader(),
      origin: server.origin,
    });
    await tab.take("ready");

    // The account's directory lists the session, with its command connected.
    const listed = await until("the session to be listed", async () => {
      const { sessions } = (await (await browser.fetch("/api/sessions")).json()) as {
        sessions: SessionSummary[];
      };
      return sessions.some((session) => session.connected) ? sessions : null;
    });
    expect(listed).toEqual([
      { id: opened.sessionId, folderName: "narwhal_folder", name: null, connected: true },
    ]);

    // A change goes down the command's socket, and is confirmed once the command answers.
    const approving = browser.json(`${at}/approve`, "POST", {
      name: "Pangolin canvas",
      confidentialKeys: [],
    });
    const create = (await command.take("command")).data as Command;
    if (create.type !== "change" || create.change.kind !== "create") {
      throw new Error("Expected the canvas to be created.");
    }
    expect(create.change.canvas.name).toBe("Pangolin canvas");
    const now = new Date().toISOString();
    expect(
      (
        await send(`${at}/changes/${create.changeId}`, "POST", {
          ok: true,
          revision: 0,
          updatedAt: now,
        })
      ).status,
    ).toBe(200);
    expect((await approving).status).toBe(200);
    await tab.take("session");

    const datasetId = create.change.canvas.datasets[0]?.id ?? "";
    const plan = emptyPlan();
    plan.outputs.push({
      id: "f1",
      status: "confirmed",
      createdBy: "user",
      fileName: "capybara_file",
      format: "csv",
      cardId: datasetId,
      columns: [
        { id: "c1", status: "confirmed", createdBy: "user", columnId: "okapi_column", name: null },
      ],
      order: [],
    });
    const saving = browser.json(`${at}/plan`, "PUT", { plan, revision: 0 });
    const change = (await command.take("command")).data as Command;
    if (change.type !== "change") {
      throw new Error("Expected the plan to be saved.");
    }
    await send(`${at}/changes/${change.changeId}`, "POST", {
      ok: true,
      revision: 1,
      updatedAt: now,
    });
    expect((await saving).status).toBe(200);
    await tab.take("plan");

    // A measure goes to the command, and only what it answers comes back.
    const measuring = browser.json(`${at}/measure`, "POST", {
      plan,
      near: datasetId,
      far: datasetId,
      options: [
        {
          kind: "columns",
          left: "okapi_column",
          right: "okapi_column",
          rule: {
            kind: "exact",
            normalize: null,
            confirmWith: null,
            nameMatch: null,
            window: null,
          },
        },
      ],
    });
    const measure = (await command.take("command")).data as Command;
    if (measure.type !== "measure") {
      throw new Error("Expected a measure.");
    }
    await send(`${at}/measures/${measure.measureId}`, "POST", {
      ok: false,
      error: "wombat measure error",
    });
    expect((await measuring).status).toBe(200);

    // The canvas did happen, in the session's memory.
    const view = (await (await browser.fetch(at)).json()) as { canvas: { name: string } };
    expect(view.canvas.name).toBe("Pangolin canvas");

    // Another account cannot reach the session, by request or by socket.
    const other = new Browser(server);
    await other.signUp("grace@example.com");
    expect((await other.fetch(at)).status).toBe(404);
    const theirs = (await (await other.fetch("/api/sessions")).json()) as { sessions: unknown[] };
    expect(theirs.sessions).toEqual([]);

    // Unlinking the computer stops its command and drops the session.
    const { devices } = (await (await browser.fetch("/api/devices")).json()) as {
      devices: { id: string }[];
    };
    expect(
      (await browser.fetch(`/api/devices/${devices[0]?.id}`, { method: "DELETE" })).status,
    ).toBe(200);
    expect((await command.take("command")).data).toEqual({
      type: "stop",
      reason: "This computer was unlinked from Crosswalk.",
    });
    await until("the sockets to close", async () => (command.closed && tab.closed ? true : null));
    expect((await browser.fetch(at)).status).toBe(404);
    await until("the session to leave the list", async () => {
      const { sessions } = (await (await browser.fetch("/api/sessions")).json()) as {
        sessions: unknown[];
      };
      return sessions.length === 0 ? true : null;
    });

    // Stopped, the server has written everything it was going to write.
    child.kill("SIGINT");
    await new Promise((resolve) => child.once("exit", resolve));
    const files = everythingIn(join(dataDir, "state"));
    // The accounts are there, so the search below is of the real database.
    expect(files.some((file) => file.text.includes("ada@example.com"))).toBe(true);
    // So is the storage of the session's Durable Object, which must hold nothing of it.
    expect(files.some((file) => file.path.includes("SessionObject"))).toBe(true);
    for (const mark of MARKS) {
      for (const file of files) {
        expect(file.text.includes(mark), `${file.path} holds ${mark}`).toBe(false);
      }
      expect(output.includes(mark), `the server's log holds ${mark}`).toBe(false);
    }
  }, 120_000);
});
