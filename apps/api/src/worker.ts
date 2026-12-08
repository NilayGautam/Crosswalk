import { DurableObject, waitUntil } from "cloudflare:workers";
import type { SessionSummary } from "@crosswalk/contract/folder";
import { anthropicClient } from "./ai/anthropic";
import { KeySealer, KeyStore } from "./ai/keys";
import { createApp } from "./app";
import { createAuth } from "./auth";
import { d1Database } from "./db/client";
import { type Config, type Env, loadConfig } from "./env";
import type { DirectoryEntry, Identity, Opened, SessionGateway } from "./gateway";
import { logError } from "./http";
import { createMailer } from "./mail";
import { SessionRoom } from "./room";

/**
 * The Worker: the API of the hosted site and of `pnpm start` on a laptop,
 * which runs the same code in the local Workers runtime. `wrangler.jsonc`
 * describes it.
 */

/** Carries who a request is from to the session's room. Set here only, after the session check. */
const IDENTITY_HEADER = "x-crosswalk-identity";
const UPGRADE = { upgrade: "websocket" };
/** How long a room waits before it tells a directory that went away about itself again. */
const REDIAL_MS = 1_000;

function keyStore(env: Env, config: Config): KeyStore {
  return new KeyStore(d1Database(env.DB), new KeySealer(config.aiKeySecret));
}

function anthropicFactory(config: Config) {
  return (credentials: Parameters<typeof anthropicClient>[0]) =>
    anthropicClient(credentials, { baseURL: config.anthropicBaseUrl ?? undefined });
}

/** The live sessions as Durable Objects: one per session, and one directory per account. */
function durableSessions(env: Env): SessionGateway {
  const room = (id: string) => env.SESSIONS.get(env.SESSIONS.idFromName(id));
  const directory = (userId: string) => env.DIRECTORY.get(env.DIRECTORY.idFromName(userId));
  const signed = (identity: Identity) => ({ [IDENTITY_HEADER]: JSON.stringify(identity) });
  return {
    open: async (id, identity, body) => {
      const response = await room(id).fetch("https://room/open", {
        method: "POST",
        headers: signed(identity),
        body: JSON.stringify({ id, body }),
      });
      return (await response.json()) as Opened;
    },
    forward: async (id, identity, request) => {
      const headers = new Headers(request.headers);
      headers.set(IDENTITY_HEADER, JSON.stringify(identity));
      // The room's answer is passed on as it is, a socket's other end included.
      const answer = await room(id).fetch(
        new Request(request, { headers }) as unknown as Parameters<
          ReturnType<typeof room>["fetch"]
        >[0],
      );
      return answer as unknown as Response;
    },
    list: async (userId) => {
      const response = await directory(userId).fetch("https://directory/sessions");
      return ((await response.json()) as { sessions: SessionSummary[] }).sessions;
    },
    unlinkDevice: async (userId, deviceId) => {
      await directory(userId).fetch(
        `https://directory/unlink?device=${encodeURIComponent(deviceId)}`,
        { method: "POST" },
      );
    },
  };
}

type App = ReturnType<typeof createApp>;

/** One app for each address this copy of the Worker has answered at, made on its first request. */
const apps = new Map<string, App>();

function appFor(env: Env, origin: string): App {
  const made = apps.get(origin);
  if (made !== undefined) {
    return made;
  }
  const config = loadConfig(env, origin);
  const db = d1Database(env.DB);
  const emailVerification = config.email !== null;
  const app = createApp({
    db,
    auth: createAuth(db, {
      ...config,
      mailer: createMailer(config.email, config.mailOutboxUrl),
      emailVerification,
      background: waitUntil,
    }),
    sessions: durableSessions(env),
    keys: keyStore(env, config),
    anthropic: anthropicFactory(config),
    openrouter: (input, init) => fetch(input, init),
    openrouterKeyUrl: config.openrouterKeyUrl ?? undefined,
    trustedOrigins: config.trustedOrigins,
    googleSignIn: config.google !== null,
    emailVerification,
    publicUrl: config.publicUrl,
  });
  apps.set(origin, app);
  return app;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    let app: App;
    try {
      app = appFor(env, new URL(request.url).origin);
    } catch (error) {
      // A setting is missing or wrong. Its message names the setting and never a value.
      console.error(error instanceof Error ? error.message : "The server's settings are wrong.");
      return Response.json({ error: "The server is not set up yet." }, { status: 500 });
    }
    // The header is this Worker's word to a room, so one sent from outside is dropped.
    const headers = new Headers(request.headers);
    headers.delete(IDENTITY_HEADER);
    return app.fetch(new Request(request, { headers }), env);
  },
};

/**
 * One live session. It relays between the WebSocket of the running command
 * and those of the open tabs, and answers the requests about the session. It
 * holds the session in memory only and never touches its storage, so nothing
 * about a canvas is kept: restarted or put to sleep, it has nothing, and the
 * command opens its session again with the canvas it saved.
 */
export class SessionObject extends DurableObject<Env> {
  private readonly room: SessionRoom;
  /** Whose session this is, once it is open, to find the account's directory. */
  private userId: string | null = null;
  private entry: DirectoryEntry | null = null;
  /** The socket to the account's directory, which lists this session while it is held open. */
  private directory: WebSocket | null = null;
  private dialing = false;
  private told = "";

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const config = loadConfig(env, "http://localhost");
    this.room = new SessionRoom({
      keys: keyStore(env, config),
      anthropic: anthropicFactory(config),
      offerSocket: () => {
        const pair = new WebSocketPair();
        pair[1].accept();
        return {
          socket: pair[1],
          response: new Response(null, { status: 101, webSocket: pair[0] }),
        };
      },
      announce: (entry) => {
        this.entry = entry;
        this.tellDirectory();
      },
    });
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.hostname === "room" && url.pathname === "/unlink") {
      this.room.unlinkDevice(url.searchParams.get("device") ?? "");
      return Response.json({ ok: true });
    }
    const identity = JSON.parse(request.headers.get(IDENTITY_HEADER) ?? "null") as Identity | null;
    if (identity === null) {
      return Response.json({ error: "You are not signed in." }, { status: 401 });
    }
    if (url.hostname === "room" && url.pathname === "/open") {
      const { id, body } = (await request.json()) as Parameters<
        SessionRoom["open"]
      >[2] extends infer B
        ? { id: string; body: B }
        : never;
      this.userId = identity.userId;
      return Response.json(this.room.open(id, identity, body));
    }
    return this.room.handle(request, identity);
  }

  /** Keeps the directory's entry for this session as it is now, or takes it away. */
  private tellDirectory(): void {
    const entry = this.entry;
    if (entry === null) {
      this.told = "";
      const socket = this.directory;
      this.directory = null;
      socket?.close(1000, "The session ended.");
      return;
    }
    const socket = this.directory;
    if (socket === null) {
      void this.dial();
      return;
    }
    const text = JSON.stringify(entry);
    if (text !== this.told) {
      this.told = text;
      socket.send(text);
    }
  }

  private async dial(): Promise<void> {
    const userId = this.userId;
    if (this.dialing || userId === null) {
      return;
    }
    this.dialing = true;
    try {
      const stub = this.env.DIRECTORY.get(this.env.DIRECTORY.idFromName(userId));
      const answer = await stub.fetch("https://directory/register", { headers: UPGRADE });
      const socket = (answer as unknown as Response).webSocket;
      if (socket === null) {
        throw new Error("The directory gave no socket.");
      }
      socket.accept();
      const lost = () => {
        if (this.directory === socket) {
          this.directory = null;
          this.told = "";
          // The directory restarted. It is told again, so the session stays listed.
          setTimeout(() => this.tellDirectory(), REDIAL_MS);
        }
      };
      socket.addEventListener("close", lost);
      socket.addEventListener("error", lost);
      this.directory = socket;
    } catch (error) {
      logError("Reaching a directory", error);
      setTimeout(() => this.tellDirectory(), REDIAL_MS);
    } finally {
      this.dialing = false;
    }
    if (this.directory !== null) {
      this.tellDirectory();
    }
  }
}

/**
 * The live sessions of one account, for the page that lists them and for
 * unlinking a computer. Each session's object holds a socket here for as
 * long as it has a session, and says what the session is. This holds that in
 * memory only, and never touches its storage either.
 */
export class DirectoryObject extends DurableObject<Env> {
  private readonly entries = new Map<WebSocket, DirectoryEntry>();

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/register") {
      const pair = new WebSocketPair();
      const socket = pair[1];
      socket.accept();
      socket.addEventListener("message", (message) => {
        if (typeof message.data === "string") {
          this.entries.set(socket, JSON.parse(message.data) as DirectoryEntry);
        }
      });
      const gone = () => {
        this.entries.delete(socket);
      };
      socket.addEventListener("close", gone);
      socket.addEventListener("error", gone);
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    if (url.pathname === "/sessions") {
      return Response.json({ sessions: [...this.entries.values()].map((entry) => entry.summary) });
    }
    if (url.pathname === "/unlink") {
      const deviceId = url.searchParams.get("device") ?? "";
      const rooms = [...this.entries.values()].filter((entry) => entry.deviceId === deviceId);
      await Promise.all(
        rooms.map((entry) =>
          this.env.SESSIONS.get(this.env.SESSIONS.idFromName(entry.summary.id)).fetch(
            `https://room/unlink?device=${encodeURIComponent(deviceId)}`,
            { method: "POST" },
          ),
        ),
      );
      return Response.json({ ok: true });
    }
    return Response.json({ error: "There is nothing at this address." }, { status: 404 });
  }
}
