import type { CanvasFile } from "@crosswalk/contract/canvas";
import type { OpenSessionBody, SessionSummary } from "@crosswalk/contract/folder";

/** Who a request is from, as the session check found it. */
export interface Identity {
  userId: string;
  userName: string;
  userEmail: string;
  /** The sign-in session, which for a linked computer is what the Your computers page unlinks. */
  sessionId: string;
  /** Whether it is a linked `crosswalk` command rather than a browser. */
  cli: boolean;
}

/** What opening a session tells the command. */
export interface Opened {
  needsApproval: boolean;
  upgraded: CanvasFile | null;
}

/** One of an account's live sessions, as its directory knows it. */
export interface DirectoryEntry {
  summary: SessionSummary;
  /** The linked computer whose command opened it. */
  deviceId: string;
}

/**
 * How the API reaches the live sessions. On the site each session is a
 * Durable Object named by the session's id, and each account has one more
 * that knows which of its sessions are live. The tests hold the same rooms in
 * memory.
 */
export interface SessionGateway {
  /** Opens the session `id` for a command, in place of the one it held before. */
  open(id: string, identity: Identity, body: OpenSessionBody): Promise<Opened>;
  /** Passes a request about the session `id` to it, a socket's opening too. */
  forward(id: string, identity: Identity, request: Request): Promise<Response>;
  /** The account's live sessions. */
  list(userId: string): Promise<SessionSummary[]>;
  /** Stops every command a computer runs, once it has been unlinked, and drops its sessions. */
  unlinkDevice(userId: string, deviceId: string): Promise<void>;
}
