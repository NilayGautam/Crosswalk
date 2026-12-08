import type { OpenSessionBody, SocketMessage } from "@crosswalk/contract/folder";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { KeyStore } from "./ai/keys";
import type { DirectoryEntry, Identity, Opened } from "./gateway";
import { type AppEnv, logError, MAX_BODY_BYTES } from "./http";
import {
  type CommandLink,
  DEFAULT_ROOM_OPTIONS,
  LiveSession,
  type RoomOptions,
  type SessionLookup,
  UNLINKED,
} from "./live";
import { type AnthropicFactory, chatRoutes } from "./routes/ai";
import { runRoutes } from "./routes/runs";
import { NO_SESSION, sessionRoutes } from "./routes/sessions";

/** How often a quiet socket is sent a `ping`, so neither end mistakes it for a dead one. */
const HEARTBEAT_MS = 20_000;

/** The server's end of a socket to the command or to an open tab. */
export interface RoomSocket {
  send(text: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "close" | "error", listener: () => void): void;
}

/** A socket just made: the end the room keeps, and the answer that hands the other end over. */
export interface SocketOffer {
  socket: RoomSocket;
  response: Response;
}

export interface RoomDeps {
  /** The users' sealed AI keys, for the chat and for a run's AI steps. */
  keys: KeyStore;
  /** Makes the client the chat calls Anthropic with. */
  anthropic: AnthropicFactory;
  /** Makes a socket for a request that asked for one. */
  offerSocket: (request: Request) => SocketOffer;
  /** Tells the account's directory what this session is now, or that it is gone. */
  announce: (entry: DirectoryEntry | null) => void;
  options?: RoomOptions;
}

type RoomEnv = AppEnv & { Bindings: { identity: Identity } };

const TOO_OLD =
  "This version of crosswalk is too old for Crosswalk's server. Update it with the install command on the website, then run crosswalk again.";

/**
 * One live session and everything that reaches it: the command's socket, the
 * open tabs' sockets, and the requests about it. It holds the session in
 * memory only. On the site a room is a Durable Object, which never writes
 * the session to its storage, so a room that is restarted or put to sleep
 * has nothing, and the command opens its session again with what it saved.
 */
export class SessionRoom implements SessionLookup {
  private session: LiveSession | null = null;
  private expiry: ReturnType<typeof setTimeout> | null = null;
  private readonly options: RoomOptions;
  private readonly app: Hono<RoomEnv>;

  constructor(private readonly deps: RoomDeps) {
    this.options = deps.options ?? DEFAULT_ROOM_OPTIONS;
    this.app = this.routes();
  }

  get(userId: string, id: string): LiveSession | null {
    const session = this.session;
    return session !== null && session.userId === userId && session.id === id ? session : null;
  }

  /** The session, whoever asks. For the directory and the tests. */
  get current(): LiveSession | null {
    return this.session;
  }

  /**
   * Opens the session for a command. A command that opens the session it
   * held before takes its place, so an open tab finds the canvas again.
   */
  open(id: string, identity: Identity, body: OpenSessionBody): Opened {
    this.forget();
    const session = new LiveSession(
      id,
      identity.userId,
      identity.sessionId,
      body,
      this.options.changeTimeoutMs,
      this.options.measureTimeoutMs,
    );
    this.session = session;
    // The directory shows the canvas's name and whether its command is connected.
    session.subscribe(
      () => this.announce(),
      () => undefined,
    );
    this.expireLater(session);
    this.announce();
    return { needsApproval: session.stage === "approve", upgraded: session.upgraded };
  }

  /** Answers a request about the session, from the person the session check found. */
  async handle(request: Request, identity: Identity): Promise<Response> {
    return this.app.fetch(request, { identity });
  }

  /** Stops the command when its computer was unlinked, and drops the session. */
  unlinkDevice(deviceId: string): void {
    const session = this.session;
    if (session !== null && session.deviceId === deviceId) {
      session.link?.send({ type: "stop", reason: UNLINKED });
      this.forget();
    }
  }

  /** Drops the session, as a server that stops does. */
  close(): void {
    this.forget();
  }

  private routes(): Hono<RoomEnv> {
    const app = new Hono<RoomEnv>();
    app.onError((error, c) => {
      logError(`${c.req.method} request`, error);
      return c.json({ error: "Something went wrong on the server." }, 500);
    });
    app.use(async (c, next) => {
      const identity = c.env.identity;
      c.set("userId", identity.userId);
      c.set("userName", identity.userName);
      c.set("userEmail", identity.userEmail);
      c.set("sessionId", identity.sessionId);
      c.set("cli", identity.cli);
      await next();
    });
    app.use(bodyLimit({ maxSize: MAX_BODY_BYTES }));

    const api = new Hono<RoomEnv>();

    // The command holds this socket open for as long as it runs. While it is
    // open the canvas shows the command as connected, and every command the
    // server has for it goes down it.
    api.get("/sessions/:sessionId/commands", (c) => {
      if (!c.get("cli")) {
        return c.json({ error: "Only the crosswalk command listens for commands." }, 403);
      }
      const session = this.get(c.get("userId"), c.req.param("sessionId"));
      if (session === null) {
        return c.json({ error: NO_SESSION }, 404);
      }
      if (c.req.header("upgrade")?.toLowerCase() !== "websocket") {
        // A command from before the move to sockets asks for a stream here.
        return c.json({ error: TOO_OLD }, 426);
      }
      const { socket, response } = this.deps.offerSocket(c.req.raw);
      const sink = hold(socket, () => disconnect());
      const disconnect = this.connect(session, {
        deviceId: c.get("sessionId"),
        send: (command) => sink.send({ event: "command", data: command }),
        close: sink.close,
      });
      return response;
    });

    // One socket per open tab. It carries no data, only the signal that the
    // tab should read part of the session again. It ends when the session is
    // dropped.
    api.get("/sessions/:sessionId/events", (c) => {
      const session = this.get(c.get("userId"), c.req.param("sessionId"));
      if (session === null) {
        return c.json({ error: NO_SESSION }, 404);
      }
      if (c.req.header("upgrade")?.toLowerCase() !== "websocket") {
        return c.json({ error: "This address is a socket's." }, 426);
      }
      const { socket, response } = this.deps.offerSocket(c.req.raw);
      const sink = hold(socket, () => unsubscribe());
      const unsubscribe = session.subscribe((event) => sink.send({ event }), sink.close);
      return response;
    });

    api.route("/", sessionRoutes({ rooms: this }));
    api.route("/", runRoutes({ rooms: this, keys: this.deps.keys }));
    api.route(
      "/",
      chatRoutes({ rooms: this, keys: this.deps.keys, anthropic: this.deps.anthropic }),
    );
    app.route("/api", api);
    app.all("*", (c) => c.json({ error: "There is nothing at this address." }, 404));
    return app;
  }

  /** Records that the command holds its socket open, and returns what to call when it ends. */
  private connect(session: LiveSession, link: CommandLink): () => void {
    // The same command reconnected. Its old socket is already dead.
    session.link?.close();
    session.link = link;
    session.deviceId = link.deviceId;
    this.cancelExpiry();
    session.publish("folder");
    this.announce();
    return () => {
      if (session.link !== link) {
        return;
      }
      session.link = null;
      session.abandonPending();
      session.publish("folder");
      if (this.session === session) {
        this.expireLater(session);
        this.announce();
      }
    };
  }

  private announce(): void {
    const session = this.session;
    this.deps.announce(
      session === null ? null : { summary: session.summary(), deviceId: session.deviceId },
    );
  }

  private expireLater(session: LiveSession): void {
    this.cancelExpiry();
    const timer = setTimeout(() => {
      if (this.session === session && session.link === null) {
        this.forget();
      }
    }, this.options.reconnectWindowMs);
    // A session waiting to expire never keeps a server running.
    (timer as { unref?: () => void }).unref?.();
    this.expiry = timer;
  }

  private cancelExpiry(): void {
    if (this.expiry !== null) {
      clearTimeout(this.expiry);
      this.expiry = null;
    }
  }

  private forget(): void {
    this.cancelExpiry();
    const session = this.session;
    if (session === null) {
      return;
    }
    this.session = null;
    session.link?.close();
    session.drop();
    this.announce();
  }
}

/**
 * Holds a socket: says `ready`, sends a `ping` when it has been quiet, and
 * calls `ended` once when either end closes it.
 */
function hold(
  socket: RoomSocket,
  ended: () => void,
): { send: (message: SocketMessage) => void; close: () => void } {
  let open = true;
  let last = "";
  const finish = () => {
    if (open) {
      open = false;
      clearInterval(heartbeat);
      ended();
    }
  };
  const write = (message: SocketMessage) => {
    if (!open) {
      return;
    }
    try {
      socket.send(JSON.stringify(message));
    } catch {
      finish();
    }
  };
  const heartbeat = setInterval(() => write({ event: "ping" }), HEARTBEAT_MS);
  (heartbeat as { unref?: () => void }).unref?.();
  socket.addEventListener("close", finish);
  socket.addEventListener("error", finish);
  // The listeners are in place before anything is sent, so nothing is missed.
  queueMicrotask(() => write({ event: "ready" }));
  return {
    send: (message) => {
      // A tab told twice in a row to read the same part again is told once.
      const text = JSON.stringify(message);
      if (message.data === undefined && text === last) {
        return;
      }
      last = text;
      queueMicrotask(() => {
        if (last === text) {
          last = "";
        }
        write(message);
      });
    },
    close: () => {
      queueMicrotask(() => {
        if (open) {
          finish();
          try {
            socket.close(1000, "The session ended.");
          } catch {
            // It was closed already.
          }
        }
      });
    },
  };
}
