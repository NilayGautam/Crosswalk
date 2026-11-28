import type { Dataset } from "@crosswalk/contract";
import type { Command, FolderSession, ProjectFolder } from "@crosswalk/contract/folder";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { folderSession } from "../src/db/schema";
import {
  Browser,
  type CliFetch,
  card,
  cliFetch,
  EventReader,
  linkCli,
  ORIGIN,
  openSession,
  startTestServer,
  type TestServer,
} from "./harness";

let server: TestServer;

beforeEach(async () => {
  server = await startTestServer();
});

afterEach(async () => {
  await server.close();
});

const FOLDER_KEY = "0b7e6c2a-4f1d-4a3b-8c9e-5d6f7a8b9c0d";
const OTHER_FOLDER_KEY = "9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d";
const DAY_MS = 24 * 60 * 60 * 1000;

async function person(email = "ada@example.com") {
  const browser = new Browser(server);
  await browser.signUp(email);
  const projectId = await browser.createProject("Cases");
  const send = cliFetch(server, await linkCli(server, browser));
  return { browser, projectId, send };
}

async function sessionOf(browser: Browser, sessionId: string): Promise<FolderSession> {
  const response = await browser.fetch(`/api/folder-sessions/${sessionId}`);
  expect(response.status).toBe(200);
  return (await response.json()) as FolderSession;
}

async function datasetsOf(browser: Browser, projectId: string): Promise<Dataset[]> {
  const response = await browser.fetch(`/api/projects/${projectId}/datasets`);
  return ((await response.json()) as { datasets: Dataset[] }).datasets;
}

function approve(browser: Browser, sessionId: string, projectId: string, confidentialKeys = []) {
  return browser.json(`/api/folder-sessions/${sessionId}/approve`, "POST", {
    projectId,
    confidentialKeys,
  });
}

async function listen(send: CliFetch, sessionId: string): Promise<EventReader> {
  const response = await send(`/api/folder-sessions/${sessionId}/commands`, "GET");
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  const reader = new EventReader(response);
  await reader.until("ready");
  return reader;
}

async function nextCommand(reader: EventReader): Promise<Command> {
  return JSON.parse((await reader.until("command")).data) as Command;
}

async function folderOf(browser: Browser, projectId: string): Promise<ProjectFolder> {
  const response = await browser.fetch(`/api/projects/${projectId}/folder`);
  expect(response.status).toBe(200);
  return (await response.json()) as ProjectFolder;
}

describe("opening a folder session", () => {
  it("holds the scan for approval and points the browser at the approval page", async () => {
    const { browser, send } = await person();
    const notRead = [
      {
        path: "notes.txt",
        reason: "format" as const,
        detail: "Crosswalk does not read .txt files.",
      },
    ];
    const opened = await openSession(send, [card("a.csv")], FOLDER_KEY, notRead);
    expect(opened.upToDate).toBe(false);
    expect(opened.url).toBe(`${ORIGIN}/folder/?session=${opened.sessionId}`);

    const pending = await sessionOf(browser, opened.sessionId);
    expect(pending).toEqual({
      id: opened.sessionId,
      folderName: "survey data",
      projectId: null,
      datasets: [card("a.csv")],
      notRead,
      changedKeys: ["a.csv"],
      approvedAt: null,
      connected: false,
    });
  });

  it("is opened only by the command, not by a browser", async () => {
    const { browser } = await person();
    const response = await browser.json("/api/folder-sessions", "POST", {
      folderKey: FOLDER_KEY,
      folderName: "data",
      datasets: [],
      notRead: [],
    });
    expect(response.status).toBe(403);
  });

  it("refuses a folder key that is not a uuid and a reason it does not know", async () => {
    const { send } = await person();
    const body = { folderKey: FOLDER_KEY, folderName: "data", datasets: [], notRead: [] };
    expect(
      (await send("/api/folder-sessions", "POST", { ...body, folderKey: "../etc" })).status,
    ).toBe(400);
    const strange = [{ path: "a", reason: "gremlins", detail: "" }];
    expect((await send("/api/folder-sessions", "POST", { ...body, notRead: strange })).status).toBe(
      400,
    );
  });

  it("shows a session only to its owner", async () => {
    const { send } = await person();
    const opened = await openSession(send, [card("a.csv")], FOLDER_KEY);
    const grace = new Browser(server);
    await grace.signUp("grace@example.com");
    expect((await grace.fetch(`/api/folder-sessions/${opened.sessionId}`)).status).toBe(404);
    const graceProject = await grace.createProject("Mine");
    expect((await approve(grace, opened.sessionId, graceProject)).status).toBe(404);
    expect((await grace.fetch("/api/folder-sessions/not-a-session")).status).toBe(404);
  });
});

describe("approving a scan", () => {
  it("adds the cards, marks the confidential ones, and remembers the folder's project", async () => {
    const { browser, projectId, send } = await person();
    const opened = await openSession(send, [card("a.csv"), card("b.csv")], FOLDER_KEY);
    const response = await browser.json(
      `/api/folder-sessions/${opened.sessionId}/approve`,
      "POST",
      {
        projectId,
        confidentialKeys: ["b.csv"],
      },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ projectId, added: 2, updated: 0 });

    const datasets = await datasetsOf(browser, projectId);
    expect(datasets.map((item) => [item.key, item.confidential])).toEqual([
      ["a.csv", false],
      ["b.csv", true],
    ]);
    const approved = await sessionOf(browser, opened.sessionId);
    expect(approved.projectId).toBe(projectId);
    expect(approved.approvedAt).not.toBeNull();
    expect(approved.changedKeys).toEqual([]);

    // The same scan again needs no approval and goes straight to the canvas.
    const again = await openSession(send, [card("a.csv"), card("b.csv")], FOLDER_KEY);
    expect(again.upToDate).toBe(true);
    expect(again.url).toBe(`${ORIGIN}/project/?id=${projectId}`);
    expect((await sessionOf(browser, again.sessionId)).approvedAt).not.toBeNull();
    expect((await approve(browser, again.sessionId, projectId)).status).toBe(409);
  });

  it("is refused a second time, from the command, and for a project that is not the user's", async () => {
    const { browser, projectId, send } = await person();
    const opened = await openSession(send, [card("a.csv")], FOLDER_KEY);

    const fromCli = await send(`/api/folder-sessions/${opened.sessionId}/approve`, "POST", {
      projectId,
      confidentialKeys: [],
    });
    expect(fromCli.status).toBe(403);

    const grace = new Browser(server);
    await grace.signUp("grace@example.com");
    const graceProject = await grace.createProject("Not Ada's");
    expect((await approve(browser, opened.sessionId, graceProject)).status).toBe(404);
    expect((await datasetsOf(grace, graceProject)).length).toBe(0);

    const unknown = await browser.json(`/api/folder-sessions/${opened.sessionId}/approve`, "POST", {
      projectId,
      confidentialKeys: ["missing.csv"],
    });
    expect(unknown.status).toBe(400);
    expect((await approve(browser, opened.sessionId, projectId, [])).status).toBe(200);
    expect((await approve(browser, opened.sessionId, projectId, [])).status).toBe(409);
    expect(await datasetsOf(browser, projectId)).toHaveLength(1);
  });

  it("names only the new and changed datasets on a later start", async () => {
    const { browser, projectId, send } = await person();
    const first = await openSession(send, [card("same.csv"), card("grows.csv")], FOLDER_KEY);
    await approve(browser, first.sessionId, projectId);

    const later = await openSession(
      send,
      [card("same.csv"), card("grows.csv", ["id", "name", "year"]), card("new.csv")],
      FOLDER_KEY,
    );
    expect(later.upToDate).toBe(false);
    expect(later.url).toBe(`${ORIGIN}/folder/?session=${later.sessionId}`);
    const pending = await sessionOf(browser, later.sessionId);
    expect(pending.projectId).toBe(projectId);
    expect(pending.changedKeys).toEqual(["grows.csv", "new.csv"]);

    // A row count that moved is a change too, even when the columns did not.
    const recounted = { ...card("same.csv"), rowCount: 11 };
    const counted = await openSession(send, [recounted], FOLDER_KEY);
    expect(counted.upToDate).toBe(false);
  });

  it("forgets the project when the project is deleted", async () => {
    const { browser, projectId, send } = await person();
    const first = await openSession(send, [card("a.csv")], FOLDER_KEY);
    await approve(browser, first.sessionId, projectId);
    await browser.json(`/api/projects/${projectId}`, "DELETE");
    const again = await openSession(send, [card("a.csv")], FOLDER_KEY);
    expect(again.upToDate).toBe(false);
    expect((await sessionOf(browser, again.sessionId)).projectId).toBeNull();
  });
});

describe("expiry", () => {
  async function age(sessionId: string, ms: number) {
    await server.db
      .update(folderSession)
      .set({ createdAt: new Date(Date.now() - ms) })
      .where(eq(folderSession.id, sessionId));
  }

  async function exists(sessionId: string): Promise<boolean> {
    const rows = await server.db
      .select({ id: folderSession.id })
      .from(folderSession)
      .where(eq(folderSession.id, sessionId));
    return rows.length > 0;
  }

  it("treats a scan left unapproved for a day as gone, and clears it out", async () => {
    const { browser, projectId, send } = await person();
    const stale = await openSession(send, [card("a.csv")], FOLDER_KEY);
    await age(stale.sessionId, DAY_MS + 60_000);
    expect((await browser.fetch(`/api/folder-sessions/${stale.sessionId}`)).status).toBe(404);
    expect((await approve(browser, stale.sessionId, projectId)).status).toBe(404);
    expect((await send(`/api/folder-sessions/${stale.sessionId}/commands`, "GET")).status).toBe(
      404,
    );

    const fresh = await openSession(send, [card("a.csv")], OTHER_FOLDER_KEY);
    expect(await exists(stale.sessionId)).toBe(false);
    expect(await exists(fresh.sessionId)).toBe(true);
  });

  it("keeps an old session whose command is still connected", async () => {
    const { browser, projectId, send } = await person();
    const running = await openSession(send, [card("a.csv")], FOLDER_KEY);
    await approve(browser, running.sessionId, projectId);
    const reader = await listen(send, running.sessionId);
    await age(running.sessionId, 3 * DAY_MS);

    await openSession(send, [card("b.csv")], OTHER_FOLDER_KEY);
    expect(await exists(running.sessionId)).toBe(true);
    // An approved session stays usable however old it is.
    expect((await browser.fetch(`/api/folder-sessions/${running.sessionId}`)).status).toBe(200);
    await reader.cancel();
  });

  it("keeps an approved session however old, even while its command is away", async () => {
    const { browser, projectId, send } = await person();
    const approved = await openSession(send, [card("a.csv")], FOLDER_KEY);
    await approve(browser, approved.sessionId, projectId);
    await age(approved.sessionId, 3 * DAY_MS);

    await openSession(send, [card("b.csv")], OTHER_FOLDER_KEY);
    expect(await exists(approved.sessionId)).toBe(true);
    // Its command, briefly disconnected, can come back to it.
    const reader = await listen(send, approved.sessionId);
    expect((await sessionOf(browser, approved.sessionId)).connected).toBe(true);
    await reader.cancel();
  });

  it("does not clear another user's old scans", async () => {
    const ada = await person();
    const stale = await openSession(ada.send, [card("a.csv")], FOLDER_KEY);
    await age(stale.sessionId, 2 * DAY_MS);
    const grace = await person("grace@example.com");
    await openSession(grace.send, [card("a.csv")], FOLDER_KEY);
    expect(await exists(stale.sessionId)).toBe(true);
  });
});

describe("the commands stream", () => {
  it("tells the command that its scan was approved, and where to look", async () => {
    const { browser, projectId, send } = await person();
    const opened = await openSession(send, [card("a.csv")], FOLDER_KEY);
    const reader = await listen(send, opened.sessionId);
    expect((await sessionOf(browser, opened.sessionId)).connected).toBe(true);

    await approve(browser, opened.sessionId, projectId);
    expect(await nextCommand(reader)).toEqual({
      type: "approved",
      projectId,
      url: `${ORIGIN}/project/?id=${projectId}`,
    });
    await reader.cancel();
    await expect.poll(() => server.hub.isConnected(opened.sessionId)).toBe(false);
  });

  it("is open only to the command that owns the session", async () => {
    const { browser, send } = await person();
    const opened = await openSession(send, [card("a.csv")], FOLDER_KEY);
    expect((await browser.fetch(`/api/folder-sessions/${opened.sessionId}/commands`)).status).toBe(
      403,
    );
    const grace = await person("grace@example.com");
    expect(
      (await grace.send(`/api/folder-sessions/${opened.sessionId}/commands`, "GET")).status,
    ).toBe(404);
  });

  it("stops the older command when the folder is started again", async () => {
    const { browser, projectId, send } = await person();
    const first = await openSession(send, [card("a.csv")], FOLDER_KEY);
    await approve(browser, first.sessionId, projectId);
    const older = await listen(send, first.sessionId);

    const second = await openSession(send, [card("a.csv")], FOLDER_KEY);
    const newer = await listen(send, second.sessionId);
    expect(await nextCommand(older)).toEqual({
      type: "stop",
      reason: "This folder was started again, in another terminal.",
    });
    expect(await older.next()).toBeNull();

    // Commands for the project now reach the newer one.
    const stop: Command = { type: "stop", reason: "Testing." };
    expect(server.hub.send(projectId, stop)).toBe(true);
    expect(await nextCommand(newer)).toEqual(stop);
    await newer.cancel();
    await expect.poll(() => server.hub.send(projectId, stop)).toBe(false);
  });

  it("stops the older folder when another folder is approved into the same project", async () => {
    const { browser, projectId, send } = await person();
    const first = await openSession(send, [card("a.csv")], FOLDER_KEY);
    await approve(browser, first.sessionId, projectId);
    const older = await listen(send, first.sessionId);

    const other = await openSession(send, [card("b.csv")], OTHER_FOLDER_KEY);
    const newer = await listen(send, other.sessionId);
    await approve(browser, other.sessionId, projectId);
    expect(await nextCommand(older)).toEqual({
      type: "stop",
      reason: "Another folder is now connected to this project.",
    });
    expect((await nextCommand(newer)).type).toBe("approved");
    await newer.cancel();
  });

  it("links the folder's newer start when an older scan of it is approved", async () => {
    const { browser, projectId, send } = await person();
    const older = await openSession(send, [card("a.csv")], FOLDER_KEY);
    const newer = await openSession(send, [card("a.csv")], FOLDER_KEY);
    const reader = await listen(send, newer.sessionId);

    expect((await approve(browser, older.sessionId, projectId)).status).toBe(200);
    expect(await nextCommand(reader)).toEqual({
      type: "approved",
      projectId,
      url: `${ORIGIN}/project/?id=${projectId}`,
    });
    expect((await folderOf(browser, projectId)).connected).toBe(true);
    const stop: Command = { type: "stop", reason: "Testing." };
    expect(server.hub.send(projectId, stop)).toBe(true);
    expect(await nextCommand(reader)).toEqual(stop);
    await reader.cancel();
  });

  it("lets a command that lost its connection come back to the same session", async () => {
    const { browser, projectId, send } = await person();
    const opened = await openSession(send, [card("a.csv")], FOLDER_KEY);
    await approve(browser, opened.sessionId, projectId);
    const first = await listen(send, opened.sessionId);
    const second = await listen(send, opened.sessionId);
    // The first stream is closed without being told to stop.
    expect(await first.next()).toBeNull();
    expect(server.hub.isConnected(opened.sessionId)).toBe(true);
    await second.cancel();
  });

  it("stops the command when its computer is unlinked", async () => {
    const { browser, projectId, send } = await person();
    const opened = await openSession(send, [card("a.csv")], FOLDER_KEY);
    await approve(browser, opened.sessionId, projectId);
    const reader = await listen(send, opened.sessionId);
    const devices = (await (await browser.fetch("/api/devices")).json()) as {
      devices: { id: string }[];
    };
    await browser.json(`/api/devices/${devices.devices[0]?.id}`, "DELETE");
    expect(await nextCommand(reader)).toEqual({
      type: "stop",
      reason: "This computer was unlinked from Crosswalk.",
    });
    expect((await send("/api/folder-sessions", "POST", {})).status).toBe(401);
  });
});

describe("the folder on the canvas", () => {
  it("says whether the folder's command is connected and tells an open canvas", async () => {
    const { browser, projectId, send } = await person();
    expect(await folderOf(browser, projectId)).toEqual({
      connected: false,
      folderName: null,
      incompleteRun: null,
    });

    const canvas = new EventReader(await browser.fetch(`/api/projects/${projectId}/events`));
    await canvas.until("ready");
    const opened = await openSession(send, [card("a.csv")], FOLDER_KEY);
    const command = await listen(send, opened.sessionId);
    await approve(browser, opened.sessionId, projectId);
    await canvas.until("folder");
    expect(await folderOf(browser, projectId)).toEqual({
      connected: true,
      folderName: "survey data",
      incompleteRun: null,
    });

    await command.cancel();
    await canvas.until("folder");
    expect(await folderOf(browser, projectId)).toEqual({
      connected: false,
      folderName: "survey data",
      incompleteRun: null,
    });
    await canvas.cancel();
  });

  it("is shown only to the project's owner", async () => {
    const { projectId } = await person();
    const grace = new Browser(server);
    await grace.signUp("grace@example.com");
    expect((await grace.fetch(`/api/projects/${projectId}/folder`)).status).toBe(404);
  });
});
