import { randomBytes } from "node:crypto";
import { CLI_CLIENT_ID, type DatasetCard } from "@crosswalk/contract";
import type { NotRead, OpenSessionResponse } from "@crosswalk/contract/folder";
import { anthropicClient } from "../src/ai/anthropic";
import { KeySealer, KeyStore } from "../src/ai/keys";
import { createApp } from "../src/app";
import { createAuth } from "../src/auth";
import { type Database, openDatabase } from "../src/db/client";
import { ProjectEvents } from "../src/events";
import { FolderHub } from "../src/folder-hub";

export const ORIGIN = "http://localhost:8787";

export interface TestServer {
  request: (path: string, init?: RequestInit) => Promise<Response>;
  events: ProjectEvents;
  hub: FolderHub;
  db: Database;
  /** The keys of every Anthropic client the server made, in order. */
  anthropicKeys: string[];
  close: () => Promise<void>;
}

/** Stands in for the network under every Anthropic client the server makes. Tests never call the real API. */
export type AnthropicFetch = (url: string, init: RequestInit) => Promise<Response>;

const noAnthropic: AnthropicFetch = async () => {
  throw new Error("This test did not expect a call to Anthropic.");
};

export async function startTestServer(
  options: { anthropicFetch?: AnthropicFetch } = {},
): Promise<TestServer> {
  const database = await openDatabase();
  const settings = {
    publicUrl: ORIGIN,
    trustedOrigins: [ORIGIN],
    secret: "test-secret-that-is-long-enough-for-signing",
    google: null,
  };
  const auth = createAuth(database.db, settings);
  const events = new ProjectEvents();
  const hub = new FolderHub(events);
  const anthropicKeys: string[] = [];
  const anthropicFetch = options.anthropicFetch ?? noAnthropic;
  const app = createApp({
    db: database.db,
    auth,
    events,
    hub,
    keys: new KeyStore(database.db, new KeySealer(randomBytes(32).toString("base64url"))),
    anthropic: (credentials) => {
      anthropicKeys.push(credentials.apiKey);
      return anthropicClient(credentials, {
        maxRetries: 0,
        fetch: (url, init) => anthropicFetch(String(url), init ?? {}),
      });
    },
    trustedOrigins: settings.trustedOrigins,
    googleSignIn: false,
    publicUrl: settings.publicUrl,
    webDist: null,
  });
  return {
    request: async (path, init) => app.fetch(new Request(`${ORIGIN}${path}`, init)),
    events,
    hub,
    db: database.db,
    anthropicKeys,
    close: database.close,
  };
}

/** A signed-in browser: it keeps cookies and sends the page's origin. */
export class Browser {
  private cookies = new Map<string, string>();

  constructor(private readonly server: TestServer) {}

  /** The cookies this browser would send, for a request a test builds by hand. */
  cookieHeader(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  async fetch(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("origin", ORIGIN);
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

  async createProject(name: string): Promise<string> {
    const response = await this.json("/api/projects", "POST", { name });
    const body = (await response.json()) as { project: { id: string } };
    return body.project.id;
  }
}

/** Runs the device flow the way the CLI does and returns its access token. */
export async function linkCli(
  server: TestServer,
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
export function cliFetch(server: TestServer, token: string): CliFetch {
  return (path, method, body) =>
    server.request(path, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
}

/** Opens a folder session the way `crosswalk` does. */
export async function openSession(
  send: CliFetch,
  datasets: DatasetCard[],
  folderKey = "6f1c9a3e-2b7d-4c1e-9a8f-0d2e4b6c8a10",
  notRead: NotRead[] = [],
  folderName = "survey data",
  incompleteRun: string | null = null,
): Promise<OpenSessionResponse> {
  const response = await send("/api/folder-sessions", "POST", {
    folderKey,
    folderName,
    datasets,
    notRead,
    incompleteRun,
  });
  if (response.status !== 201) {
    throw new Error(`Opening a session failed: ${response.status} ${await response.text()}`);
  }
  return (await response.json()) as OpenSessionResponse;
}

/** Puts cards on a project the way a person does: the CLI scans and the browser approves. */
export async function addDatasets(
  send: CliFetch,
  browser: Browser,
  projectId: string,
  datasets: DatasetCard[],
  folderKey?: string,
): Promise<void> {
  const opened = await openSession(send, datasets, folderKey);
  if (opened.upToDate) {
    return;
  }
  const approved = await browser.json(`/api/folder-sessions/${opened.sessionId}/approve`, "POST", {
    projectId,
    confidentialKeys: [],
  });
  if (!approved.ok) {
    throw new Error(`Approving failed: ${approved.status} ${await approved.text()}`);
  }
}

/** Reads a server-sent event stream as it arrives. */
export class EventReader {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly decoder = new TextDecoder();
  private buffer = "";

  constructor(response: Response) {
    if (response.body === null) {
      throw new Error("The response has no body.");
    }
    this.reader = response.body.getReader();
  }

  /** The next event, or null when the stream has ended. */
  async next(): Promise<{ event: string; data: string } | null> {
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
      const chunk = await this.reader.read();
      if (chunk.done) {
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
        throw new Error(`The stream ended before "${name}" arrived.`);
      }
      if (next.event === name) {
        return next;
      }
    }
  }

  cancel(): Promise<void> {
    return this.reader.cancel();
  }
}
