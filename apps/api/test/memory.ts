import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SessionSummary, SocketMessage } from "@crosswalk/contract/folder";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import type { KeyStore } from "../src/ai/keys";
import type { Database } from "../src/db/client";
import * as schema from "../src/db/schema";
import type { Identity, Opened, SessionGateway } from "../src/gateway";
import { DEFAULT_ROOM_OPTIONS, type LiveSession, type RoomOptions } from "../src/live";
import { type RoomSocket, SessionRoom } from "../src/room";
import type { AnthropicFactory } from "../src/routes/ai";

/**
 * What the Worker gets from Cloudflare, held in memory for the tests: the
 * accounts database as SQLite with the same migrations, and the session rooms
 * that are Durable Objects on the site.
 */

const MIGRATIONS = join(import.meta.dirname, "..", "drizzle");

/** The migration files in the order the deploy applies them. */
export function migrationFiles(folder = MIGRATIONS): string[] {
  return readdirSync(folder)
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => join(folder, name));
}

/** Applies a migration file the way D1 does, one statement at a time. */
export function applyMigration(raw: DatabaseSync, path: string): void {
  for (const statement of readFileSync(path, "utf8").split("--> statement-breakpoint")) {
    if (statement.trim() !== "") {
      raw.exec(statement);
    }
  }
}

export interface MemoryDatabase {
  db: Database;
  raw: DatabaseSync;
  close: () => void;
}

/** An empty accounts database in memory, brought up to these migrations, or to the latest. */
export function openMemoryDatabase(migrations = migrationFiles()): MemoryDatabase {
  const raw = new DatabaseSync(":memory:");
  // D1 enforces foreign keys, so the tests' database does too.
  raw.exec("PRAGMA foreign_keys = ON");
  for (const path of migrations) {
    applyMigration(raw, path);
  }
  const db = drizzle(
    async (sql, params, method) => {
      const statement = raw.prepare(sql);
      if (method === "run") {
        statement.run(...(params as never[]));
        return { rows: [] };
      }
      statement.setReturnArrays(true);
      const rows = statement.all(...(params as never[])) as unknown as unknown[][];
      return { rows: method === "get" ? (rows[0] as unknown[]) : rows };
    },
    { schema },
  );
  return { db: db as unknown as Database, raw, close: () => raw.close() };
}

type Listener = (event: { data?: string }) => void;

/** One end of a socket held in memory. What it sends arrives at its peer in order, a moment later. */
class MemorySocket implements RoomSocket {
  peer: MemorySocket | null = null;
  private open = true;
  private readonly listeners = new Map<string, Listener[]>();
  private readonly waiting: { type: string; data?: string }[] = [];

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    // What arrived before anyone listened is given now, as a real socket's buffer would.
    for (const event of this.waiting.splice(0)) {
      this.deliver(event.type, event.data);
    }
  }

  send(text: string): void {
    if (!this.open) {
      throw new Error("The socket is closed.");
    }
    const peer = this.peer;
    queueMicrotask(() => peer?.deliver("message", text));
  }

  close(): void {
    if (!this.open) {
      return;
    }
    this.open = false;
    const peer = this.peer;
    queueMicrotask(() => {
      this.deliver("close");
      peer?.closed();
    });
  }

  private closed(): void {
    if (this.open) {
      this.open = false;
      this.deliver("close");
    }
  }

  private deliver(type: string, data?: string): void {
    const listeners = this.listeners.get(type);
    if (listeners === undefined && type === "message") {
      this.waiting.push({ type, data });
      return;
    }
    for (const listener of listeners ?? []) {
      listener({ data });
    }
  }
}

/** The browser's or the command's end of a socket the tests opened. */
export class ClientSocket {
  private readonly messages: SocketMessage[] = [];
  private ended = false;
  private wake: (() => void) | null = null;

  constructor(private readonly socket: MemorySocket) {
    socket.addEventListener("message", (event) => {
      this.messages.push(JSON.parse(event.data ?? "null") as SocketMessage);
      this.wake?.();
    });
    socket.addEventListener("close", () => {
      this.ended = true;
      this.wake?.();
    });
  }

  /** The next message, or null once the socket has closed and nothing is left. */
  async next(): Promise<SocketMessage | null> {
    for (;;) {
      const message = this.messages.shift();
      if (message !== undefined) {
        return message;
      }
      if (this.ended) {
        return null;
      }
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
      this.wake = null;
    }
  }

  close(): void {
    this.socket.close();
  }
}

/** Names the socket a response hands over, which the test then takes with `socketOf`. */
const SOCKET_HEADER = "x-memory-socket";
const handedOver = new Map<string, ClientSocket>();

/** The test's end of the socket a response handed over, or null when it handed over none. */
export function socketOf(response: Response): ClientSocket | null {
  const name = response.headers.get(SOCKET_HEADER) ?? "";
  const socket = handedOver.get(name) ?? null;
  handedOver.delete(name);
  return socket;
}

export interface MemorySessionDeps {
  keys: KeyStore;
  anthropic: AnthropicFactory;
  options?: Partial<RoomOptions>;
}

/** The session rooms, held in memory. */
export class MemorySessions implements SessionGateway {
  private readonly rooms = new Map<string, SessionRoom>();

  constructor(private readonly deps: MemorySessionDeps) {}

  private room(id: string): SessionRoom {
    let room = this.rooms.get(id);
    if (room === undefined) {
      room = new SessionRoom({
        keys: this.deps.keys,
        anthropic: this.deps.anthropic,
        options: { ...DEFAULT_ROOM_OPTIONS, ...this.deps.options },
        announce: () => undefined,
        offerSocket: () => {
          const server = new MemorySocket();
          const client = new MemorySocket();
          server.peer = client;
          client.peer = server;
          const name = crypto.randomUUID();
          handedOver.set(name, new ClientSocket(client));
          // Node cannot make a 101 answer, so the tests' answer says 200 and names the socket.
          return {
            socket: server,
            response: new Response(null, { headers: { [SOCKET_HEADER]: name } }),
          };
        },
      });
      this.rooms.set(id, room);
    }
    return room;
  }

  async open(
    id: string,
    identity: Identity,
    body: Parameters<SessionRoom["open"]>[2],
  ): Promise<Opened> {
    return this.room(id).open(id, identity, body);
  }

  async forward(id: string, identity: Identity, request: Request): Promise<Response> {
    return this.room(id).handle(request, identity);
  }

  async list(userId: string): Promise<SessionSummary[]> {
    return [...this.rooms.values()]
      .map((room) => room.current)
      .filter((session): session is LiveSession => session?.userId === userId)
      .map((session) => session.summary());
  }

  async unlinkDevice(_userId: string, deviceId: string): Promise<void> {
    for (const room of this.rooms.values()) {
      room.unlinkDevice(deviceId);
    }
  }

  /** The session, when it is live and belongs to the user, for a test to look inside. */
  get(userId: string, id: string): LiveSession | null {
    return this.rooms.get(id)?.get(userId, id) ?? null;
  }

  closeAll(): void {
    for (const room of this.rooms.values()) {
      room.close();
    }
  }
}
