import { randomBytes } from "node:crypto";
import {
  CLI_CLIENT_ID,
  type Dataset,
  type DatasetCard,
  emptyPlan,
  type Plan,
} from "@crosswalk/contract";
import type {
  CanvasChange,
  CanvasFile,
  CanvasFileV1,
  ChangeAnswer,
} from "@crosswalk/contract/canvas";
import type { Command, OpenSessionResponse } from "@crosswalk/contract/folder";
import { anthropicClient } from "../src/ai/anthropic";
import { KeySealer, KeyStore } from "../src/ai/keys";
import type { OpenRouterFetch } from "../src/ai/openrouter";
import { createApp } from "../src/app";
import { createAuth } from "../src/auth";
import type { Database } from "../src/db/client";
import type { RoomOptions } from "../src/live";
import type { Email, Mailer } from "../src/mail";
import { type ClientSocket, MemorySessions, openMemoryDatabase, socketOf } from "./memory";

export const ORIGIN = "http://localhost:8787";

/** What a browser or a command needs of a server to talk to it. */
export interface Reachable {
  request: (path: string, init?: RequestInit) => Promise<Response>;
  /** The address its pages are served from, when it is not the tests' usual one. */
  origin?: string;
}

export interface TestServer extends Reachable {
  /** The live sessions, each in its room, for a test to look inside one. */
  hub: MemorySessions;
  db: Database;
  /** Every row of every table the database has, by table, for a test of what was kept. */
  stored: () => Record<string, unknown[]>;
  /** The users' sealed AI keys, for a test to put a key in place without the key check. */
  keys: KeyStore;
  /** The keys of every Anthropic client the server made, in order. */
  anthropicKeys: string[];
  /** Every email the server sent, in order. */
  mail: RecordingMailer;
  close: () => Promise<void>;
}

/** Stands in for the network under every Anthropic client the server makes. Tests never call the real API. */
export type AnthropicFetch = (url: string, init: RequestInit) => Promise<Response>;

const noAnthropic: AnthropicFetch = async () => {
  throw new Error("This test did not expect a call to Anthropic.");
};

const noOpenRouter: OpenRouterFetch = async () => {
  throw new Error("This test did not expect a call to OpenRouter.");
};

/** Keeps each email instead of sending it. */
export class RecordingMailer implements Mailer {
  readonly sent: Email[] = [];

  async send(email: Email): Promise<void> {
    this.sent.push(email);
  }

  /** The emails sent to this address, in order. */
  to(address: string): Email[] {
    return this.sent.filter((email) => email.to === address);
  }

  /** The one link in the last email sent to this address. */
  lastLink(address: string): string {
    const email = this.to(address).at(-1);
    const link = email?.text.match(/https?:\/\/\S+/)?.[0];
    if (link === undefined) {
      throw new Error(`No email with a link was sent to ${address}.`);
    }
    return link;
  }
}

export async function startTestServer(
  options: {
    anthropicFetch?: AnthropicFetch;
    openrouterFetch?: OpenRouterFetch;
    hub?: Partial<RoomOptions>;
    /** Whether a new account must confirm its email, as on the hosted site. Off, as on a laptop, by default. */
    emailVerification?: boolean;
  } = {},
): Promise<TestServer> {
  const database = openMemoryDatabase();
  const settings = {
    publicUrl: ORIGIN,
    trustedOrigins: [ORIGIN],
    secret: "test-secret-that-is-long-enough-for-signing",
    google: null,
  };
  const mail = new RecordingMailer();
  const emailVerification = options.emailVerification ?? false;
  const auth = createAuth(database.db, { ...settings, mailer: mail, emailVerification });
  const anthropicKeys: string[] = [];
  const anthropicFetch = options.anthropicFetch ?? noAnthropic;
  const keys = new KeyStore(database.db, new KeySealer(randomBytes(32).toString("base64url")));
  const anthropic = (credentials: Parameters<typeof anthropicClient>[0]) => {
    anthropicKeys.push(credentials.apiKey);
    return anthropicClient(credentials, {
      maxRetries: 0,
      fetch: (url, init) => anthropicFetch(String(url), init ?? {}),
    });
  };
  const hub = new MemorySessions({ keys, anthropic, options: options.hub });
  const app = createApp({
    db: database.db,
    auth,
    sessions: hub,
    keys,
    anthropic,
    openrouter: options.openrouterFetch ?? noOpenRouter,
    trustedOrigins: settings.trustedOrigins,
    googleSignIn: false,
    emailVerification,
    publicUrl: settings.publicUrl,
  });
  return {
    request: async (path, init) => app.fetch(new Request(`${ORIGIN}${path}`, init)),
    hub,
    db: database.db,
    stored: () =>
      Object.fromEntries(
        database.raw
          .prepare("select name from sqlite_master where type = 'table' order by name")
          .all()
          .map((row) => [
            String(row.name),
            database.raw.prepare(`select * from "${String(row.name)}"`).all(),
          ]),
      ),
    keys,
    anthropicKeys,
    mail,
    close: async () => {
      hub.closeAll();
      database.close();
    },
  };
}

/** A signed-in browser: it keeps cookies and sends the page's origin. */
export class Browser {
  private cookies = new Map<string, string>();

  constructor(private readonly server: Reachable) {}

  /** The cookies this browser would send, for a request a test builds by hand. */
  cookieHeader(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  async fetch(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("origin", this.server.origin ?? ORIGIN);
    if (path.endsWith("/events") && !headers.has("upgrade")) {
      headers.set("upgrade", "websocket");
    }
    if (this.cookies.size > 0) {
      headers.set("cookie", this.cookieHeader());
    }
    if (init.body !== undefined && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    const response = await this.server.request(path, { ...init, headers });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const separator = pair?.indexOf("=") ?? -1;
      if (pair === undefined || separator < 0) {
        continue;
      }
      const name = pair.slice(0, separator);
      const value = pair.slice(separator + 1);
      if (value === "" || /max-age=0/i.test(cookie)) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, value);
      }
    }
    return response;
  }

  json(path: string, method: string, body?: unknown): Promise<Response> {
    return this.fetch(path, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async signUp(email: string, password = "correct horse battery"): Promise<void> {
    const response = await this.json("/api/auth/sign-up/email", "POST", {
      name: email.split("@")[0],
      email,
      password,
    });
    if (!response.ok) {
      throw new Error(`Sign up failed: ${response.status} ${await response.text()}`);
    }
  }
}

/** Runs the device flow the way the CLI does and returns its access token. */
export async function linkCli(
  server: Reachable,
  browser: Browser,
  userAgent = "crosswalk-cli/0.1.0 (Test Laptop; macOS)",
): Promise<string> {
  const headers = { "content-type": "application/json", "user-agent": userAgent };
  const codeResponse = await server.request("/api/auth/device/code", {
    method: "POST",
    headers,
    body: JSON.stringify({ client_id: CLI_CLIENT_ID }),
  });
  if (!codeResponse.ok) {
    throw new Error(`Device code failed: ${await codeResponse.text()}`);
  }
  const code = (await codeResponse.json()) as { device_code: string; user_code: string };
  // The device page looks the code up first, which ties it to the signed-in user.
  const verify = await browser.fetch(
    `/api/auth/device?user_code=${encodeURIComponent(code.user_code)}`,
  );
  if (!verify.ok) {
    throw new Error(`Verify failed: ${verify.status} ${await verify.text()}`);
  }
  const approve = await browser.json("/api/auth/device/approve", "POST", {
    userCode: code.user_code,
  });
  if (!approve.ok) {
    throw new Error(`Approve failed: ${approve.status} ${await approve.text()}`);
  }
  const tokenResponse = await server.request("/api/auth/device/token", {
    method: "POST",
    headers,
    body: JSON.stringify({
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: code.device_code,
      client_id: CLI_CLIENT_ID,
    }),
  });
  if (!tokenResponse.ok) {
    throw new Error(`Token failed: ${await tokenResponse.text()}`);
  }
  const token = (await tokenResponse.json()) as { access_token: string };
  return token.access_token;
}

export function card(key: string, columnNames: string[] = ["id", "name"]): DatasetCard {
  return {
    key,
    name: key,
    path: key,
    sheet: null,
    format: "csv",
    rowCount: 10,
    profiledRows: 10,
    columns: columnNames.map((name) => ({
      name,
      type: "text",
      nullRate: 0,
      distinctCount: 10,
      uniqueRate: 1,
      shape: "text, 3 to 8 characters",
    })),
  };
}

export type CliFetch = (path: string, method: string, body?: unknown) => Promise<Response>;

/** Requests as the linked CLI sends them: a bearer token and no Origin header. */
export function cliFetch(server: Reachable, token: string): CliFetch {
  return (path, method, body) =>
    server.request(path, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        // The command asks for its commands as a socket.
        ...(path.endsWith("/commands") ? { upgrade: "websocket" } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
}

/** What `crosswalk` sends to open a session, with nothing found unless the test says. */
export function openBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    folderName: "survey data",
    takenNames: [],
    datasets: [],
    notRead: [],
    canvas: null,
    changedKeys: [],
    missingKeys: [],
    incompleteRun: null,
    ...overrides,
  };
}

/** Opens a session the way `crosswalk` does. */
export async function openSession(
  send: CliFetch,
  overrides: Record<string, unknown> = {},
): Promise<OpenSessionResponse> {
  const response = await send("/api/sessions", "POST", openBody(overrides));
  if (response.status !== 201) {
    throw new Error(`Opening a session failed: ${response.status} ${await response.text()}`);
  }
  return (await response.json()) as OpenSessionResponse;
}

/**
 * A plan with one confirmed file, named as given, so two plans can be told
 * apart. With a card, the file has the card's column as its one column.
 */
export function planWithFile(
  fileName: string,
  card: { id: string; column: string } | null = null,
): Plan {
  const plan = emptyPlan();
  plan.outputs.push({
    id: `file-${fileName}`,
    status: "confirmed",
    createdBy: "user",
    fileName,
    format: "csv",
    cardId: card?.id ?? null,
    columns:
      card === null
        ? []
        : [
            {
              id: `column-${fileName}`,
              status: "confirmed",
              createdBy: "user",
              columnId: card.column,
              name: null,
            },
          ],
    order: [],
  });
  return plan;
}

/** A canvas as the command saves it. */
export function savedCanvas(overrides: Partial<CanvasFile> = {}): CanvasFile {
  return {
    schemaVersion: 2,
    name: "Cases",
    createdAt: "2026-11-27T09:00:00.000Z",
    updatedAt: "2026-11-27T09:00:00.000Z",
    datasets: [],
    plan: emptyPlan(),
    revision: 0,
    chat: [],
    templateRequests: [],
    cardPositions: {},
    ...overrides,
  };
}

/** A canvas as the command saved it before Canvas tools. */
export function savedCanvasV1(overrides: Partial<CanvasFileV1> = {}): CanvasFileV1 {
  return {
    schemaVersion: 1,
    name: "Cases",
    createdAt: "2026-11-27T09:00:00.000Z",
    updatedAt: "2026-11-27T09:00:00.000Z",
    datasets: [],
    plan: {
      version: 1,
      matches: [],
      output: {
        mainDatasetId: null,
        rowUnit: "",
        columns: [],
        rows: [],
        removeDuplicates: false,
        order: [],
        fileName: "output",
        format: "csv",
      },
    },
    revision: 0,
    chat: [],
    templateRequests: [],
    ...overrides,
  };
}

/** A dataset on a saved canvas. */
export function placed(key: string, columns: string[], at: Partial<Dataset> = {}): Dataset {
  return {
    ...card(key, columns),
    id: `id-${key}`,
    x: 0,
    y: 0,
    confidential: false,
    updatedAt: "2026-11-27T09:00:00.000Z",
    ...at,
  };
}

/**
 * Stands in for a running `crosswalk` command: it holds the commands socket
 * open and, like the real command, saves each change to its canvas and
 * answers it. With `hold`, changes wait until the test answers them.
 */
export class FakeCommand {
  canvas: CanvasFile | null;
  /** Every change the server asked for, in order. */
  readonly changes: CanvasChange[] = [];
  /** Every other command, in order. */
  readonly commands: Command[] = [];
  /** Changes waiting for the test to answer, when held. */
  readonly held: { changeId: string; change: CanvasChange }[] = [];
  hold = false;
  private reader: EventReader | null = null;
  private loop: Promise<void> = Promise.resolve();
  private waiters: (() => void)[] = [];

  constructor(
    readonly send: CliFetch,
    readonly sessionId: string,
    canvas: CanvasFile | null,
  ) {
    this.canvas = canvas;
  }

  /** Opens a session and connects, as the command does when it starts. */
  static async start(
    send: CliFetch,
    overrides: Record<string, unknown> = {},
  ): Promise<{ command: FakeCommand; opened: OpenSessionResponse }> {
    const opened = await openSession(send, overrides);
    // A canvas the server converted is saved as converted, as the command does.
    const canvas = opened.upgraded ?? (overrides.canvas as CanvasFile | null | undefined) ?? null;
    const command = new FakeCommand(send, opened.sessionId, canvas);
    await command.connect();
    return { command, opened };
  }

  async connect(): Promise<void> {
    const response = await this.send(`/api/sessions/${this.sessionId}/commands`, "GET");
    if (response.status !== 200) {
      throw new Error(`Listening failed: ${response.status} ${await response.text()}`);
    }
    const reader = new EventReader(response);
    await reader.until("ready");
    this.reader = reader;
    this.loop = this.follow(reader);
  }

  /** Ends the commands socket, as a command that stopped or lost its connection. */
  async disconnect(): Promise<void> {
    await this.reader?.cancel();
    this.reader = null;
    await this.loop;
  }

  private async follow(reader: EventReader): Promise<void> {
    for (;;) {
      let next: { event: string; data: string } | null;
      try {
        next = await reader.next();
      } catch {
        return;
      }
      if (next === null) {
        return;
      }
      if (next.event !== "command") {
        continue;
      }
      const command = JSON.parse(next.data) as Command;
      if (command.type === "change") {
        this.changes.push(command.change);
        if (this.hold) {
          this.held.push({ changeId: command.changeId, change: command.change });
        } else {
          await this.answer(command.changeId, this.save(command.change));
        }
      } else {
        this.commands.push(command);
      }
      for (const wake of this.waiters.splice(0)) {
        wake();
      }
    }
  }

  /** Saves a change as the command does, or refuses one made on an older revision. */
  save(change: CanvasChange): ChangeAnswer {
    const now = new Date().toISOString();
    if (change.kind === "create") {
      this.canvas = { ...change.canvas, updatedAt: now };
      return { ok: true, revision: 0, updatedAt: now };
    }
    const canvas = this.canvas;
    if (canvas === null) {
      return { ok: false, error: "There is no canvas to change.", stale: false };
    }
    if (change.kind === "plan") {
      if (change.revision !== canvas.revision) {
        return { ok: false, error: "The plan moved on.", stale: true };
      }
      this.canvas = { ...canvas, plan: change.plan, revision: canvas.revision + 1, updatedAt: now };
    } else if (change.kind === "datasets") {
      this.canvas = { ...canvas, datasets: change.datasets, updatedAt: now };
    } else if (change.kind === "move") {
      const isDataset = canvas.datasets.some((dataset) => dataset.id === change.cardId);
      this.canvas = {
        ...canvas,
        datasets: canvas.datasets.map((dataset) =>
          dataset.id === change.cardId ? { ...dataset, x: change.x, y: change.y } : dataset,
        ),
        cardPositions: isDataset
          ? canvas.cardPositions
          : { ...canvas.cardPositions, [change.cardId]: { x: change.x, y: change.y } },
        updatedAt: now,
      };
    } else {
      this.canvas = { ...canvas, chat: [...canvas.chat, ...change.entries], updatedAt: now };
    }
    return { ok: true, revision: this.canvas?.revision ?? 0, updatedAt: now };
  }

  answer(changeId: string, answer: ChangeAnswer): Promise<Response> {
    return this.send(`/api/sessions/${this.sessionId}/changes/${changeId}`, "POST", answer);
  }

  /** Waits until the server has sent this many changes, or other commands. */
  async until(check: () => boolean): Promise<void> {
    while (!check()) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
  }

  /** The command the server sent at this place in order, other than a change, once it has. */
  async nextCommand(index: number): Promise<Command> {
    await this.until(() => this.commands.length > index);
    return this.commands[index] as Command;
  }

  answerMeasure(measureId: string, answer: unknown): Promise<Response> {
    return this.send(`/api/sessions/${this.sessionId}/measures/${measureId}`, "POST", answer);
  }

  answerExamples(examplesId: string, answer: unknown): Promise<Response> {
    return this.send(`/api/sessions/${this.sessionId}/examples/${examplesId}`, "POST", answer);
  }

  answerPairs(pairsId: string, answer: unknown): Promise<Response> {
    return this.send(`/api/sessions/${this.sessionId}/pairs/${pairsId}`, "POST", answer);
  }

  report(body: unknown): Promise<Response> {
    return this.send(`/api/sessions/${this.sessionId}/reports`, "POST", body);
  }
}

/**
 * A person signed in, with their computer linked and a command running on a
 * new canvas, named and sent with these datasets. Returns the canvas's
 * dataset ids by key.
 */
export async function openCanvas(
  server: TestServer,
  datasets: DatasetCard[] = [card("cases.csv", ["case_id", "gvkey"])],
  options: {
    email?: string;
    browser?: Browser;
    incompleteRun?: string | null;
    name?: string;
  } = {},
) {
  const browser = options.browser ?? new Browser(server);
  if (options.browser === undefined) {
    await browser.signUp(options.email ?? "ada@example.com");
  }
  const send = cliFetch(server, await linkCli(server, browser));
  const { command, opened } = await FakeCommand.start(send, {
    datasets,
    incompleteRun: options.incompleteRun ?? null,
  });
  const approved = await browser.json(`/api/sessions/${opened.sessionId}/approve`, "POST", {
    name: options.name ?? "Cases",
    confidentialKeys: [],
  });
  if (!approved.ok) {
    throw new Error(`Approving failed: ${approved.status} ${await approved.text()}`);
  }
  const ids = Object.fromEntries(
    (command.canvas?.datasets ?? []).map((dataset) => [dataset.key, dataset.id]),
  );
  return { browser, send, command, sessionId: opened.sessionId, ids };
}

/**
 * Reads what the server sends as it arrives: a session's socket, to the
 * command or an open tab, or the chat's reply, which is a server-sent event
 * stream. Either way each event has a name and its data as text.
 */
export class EventReader {
  private readonly socket: ClientSocket | null;
  private readonly reader: ReadableStreamDefaultReader<Uint8Array> | null;
  private readonly decoder = new TextDecoder();
  private buffer = "";

  constructor(response: Response) {
    this.socket = socketOf(response);
    if (this.socket === null && response.body === null) {
      throw new Error("The response has no body and handed over no socket.");
    }
    this.reader = this.socket === null ? (response.body?.getReader() ?? null) : null;
  }

  /** The next event, or null when the socket or the stream has ended. */
  async next(): Promise<{ event: string; data: string } | null> {
    if (this.socket !== null) {
      const message = await this.socket.next();
      return message === null
        ? null
        : {
            event: message.event,
            data: message.data === undefined ? "" : JSON.stringify(message.data),
          };
    }
    while (true) {
      const end = this.buffer.indexOf("\n\n");
      if (end >= 0) {
        const block = this.buffer.slice(0, end);
        this.buffer = this.buffer.slice(end + 2);
        let event = "message";
        const data: string[] = [];
        for (const line of block.split("\n")) {
          if (line.startsWith("event:")) {
            event = line.slice(6).trim();
          } else if (line.startsWith("data:")) {
            data.push(line.slice(5).replace(/^ /, ""));
          }
        }
        return { event, data: data.join("\n") };
      }
      const chunk = await this.reader?.read();
      if (chunk === undefined || chunk.done) {
        return null;
      }
      this.buffer += this.decoder.decode(chunk.value, { stream: true });
    }
  }

  /** Reads until an event with this name arrives, and returns it. */
  async until(name: string): Promise<{ event: string; data: string }> {
    while (true) {
      const next = await this.next();
      if (next === null) {
        throw new Error(`It ended before "${name}" arrived.`);
      }
      if (next.event === name) {
        return next;
      }
    }
  }

  async cancel(): Promise<void> {
    if (this.socket !== null) {
      this.socket.close();
      // The server hears of it a moment later, as it does over a network.
      await new Promise((resolve) => setTimeout(resolve, 0));
      return;
    }
    await this.reader?.cancel();
  }
}
