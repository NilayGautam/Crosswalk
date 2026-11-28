import type { Command } from "@crosswalk/contract/folder";
import type { ProjectEvents } from "./events";

/** One running `crosswalk` command, holding its commands stream open. */
export interface FolderConnection {
  sessionId: string;
  /** The linked computer's sign-in session, which is what the Linked devices page unlinks. */
  deviceId: string;
  folderId: string;
  folderName: string;
  /** The project the folder is linked to, or null before its first approval. */
  projectId: string | null;
  /** The run the folder can resume, as its folder in crosswalk_out, until a run is started. */
  incompleteRun: string | null;
  send: (command: Command) => void;
  /** Ends the stream once what was sent has been written. */
  close: () => void;
}

const RESTARTED = "This folder was started again, in another terminal.";
const REPLACED = "Another folder is now connected to this project.";
const UNLINKED = "This computer was unlinked from Crosswalk.";

/**
 * Which folders have their command running. A folder has at most one
 * connected session, and so does a project: a newer one tells the older one
 * to stop. Connecting and disconnecting is told to the project's open
 * canvases. It lives in memory, which is enough while one server process
 * serves everyone.
 */
export class FolderHub {
  private readonly connections = new Map<string, FolderConnection>();

  constructor(private readonly events: ProjectEvents) {}

  /** Adds a connection and returns what to call when its stream ends. */
  connect(connection: FolderConnection): () => void {
    for (const other of [...this.connections.values()]) {
      if (other.sessionId === connection.sessionId) {
        // The same command reconnected. Its old stream is already dead.
        this.drop(other);
      } else if (other.folderId === connection.folderId) {
        this.stop(other, RESTARTED);
      } else if (connection.projectId !== null && other.projectId === connection.projectId) {
        this.stop(other, REPLACED);
      }
    }
    this.connections.set(connection.sessionId, connection);
    this.announce(connection.projectId);
    return () => {
      if (this.connections.get(connection.sessionId) === connection) {
        this.connections.delete(connection.sessionId);
        this.announce(connection.projectId);
      }
    };
  }

  /**
   * Records that a folder is now linked to a project, on whichever of its
   * sessions is connected: the one approved, or a newer start of the same folder.
   */
  link(folderId: string, projectId: string): void {
    const connection = this.forFolder(folderId);
    if (connection === null || connection.projectId === projectId) {
      return;
    }
    for (const other of [...this.connections.values()]) {
      if (other !== connection && other.projectId === projectId) {
        this.stop(other, REPLACED);
      }
    }
    const before = connection.projectId;
    connection.projectId = projectId;
    this.announce(before);
    this.announce(projectId);
  }

  /** Stops every command a computer runs, once it has been unlinked. */
  unlinkDevice(deviceId: string): void {
    for (const connection of [...this.connections.values()]) {
      if (connection.deviceId === deviceId) {
        this.stop(connection, UNLINKED);
      }
    }
  }

  /** Sends a command to the folder connected to a project. False when none is connected. */
  send(projectId: string, command: Command): boolean {
    const connection = this.forProject(projectId);
    if (connection === null) {
      return false;
    }
    connection.send(command);
    return true;
  }

  /**
   * Records that a run was started on the project's folder, so the run it
   * could resume is resumed or replaced. Gives the session that could resume
   * one, or null when none could.
   */
  ranOnce(projectId: string): string | null {
    const connection = this.forProject(projectId);
    if (connection === null || connection.incompleteRun === null) {
      return null;
    }
    connection.incompleteRun = null;
    this.announce(projectId);
    return connection.sessionId;
  }

  /** Sends a command to the folder's connected session. False when none is connected. */
  sendToFolder(folderId: string, command: Command): boolean {
    const connection = this.forFolder(folderId);
    if (connection === null) {
      return false;
    }
    connection.send(command);
    return true;
  }

  private forFolder(folderId: string): FolderConnection | null {
    for (const connection of this.connections.values()) {
      if (connection.folderId === folderId) {
        return connection;
      }
    }
    return null;
  }

  forProject(projectId: string): FolderConnection | null {
    for (const connection of this.connections.values()) {
      if (connection.projectId === projectId) {
        return connection;
      }
    }
    return null;
  }

  isConnected(sessionId: string): boolean {
    return this.connections.has(sessionId);
  }

  connectedSessionIds(): string[] {
    return [...this.connections.keys()];
  }

  private stop(connection: FolderConnection, reason: string): void {
    connection.send({ type: "stop", reason });
    this.drop(connection);
  }

  private drop(connection: FolderConnection): void {
    connection.close();
    this.connections.delete(connection.sessionId);
    this.announce(connection.projectId);
  }

  private announce(projectId: string | null): void {
    if (projectId !== null) {
      this.events.publish(projectId, "folder");
    }
  }
}
