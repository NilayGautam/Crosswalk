import { emptyPlan, type StoredPlan } from "@crosswalk/contract";
import type { SessionSummary, SessionView } from "@crosswalk/contract/folder";
import { afterEach, describe, expect, it } from "vitest";
import {
  Browser,
  card,
  cliFetch,
  EventReader,
  FakeCommand,
  linkCli,
  ORIGIN,
  openBody,
  openCanvas,
  openSession,
  placed,
  planWithFile,
  savedCanvas,
  savedCanvasV1,
  startTestServer,
  type TestServer,
} from "./harness";

let server: TestServer;

afterEach(async () => {
  await server.close();
});

async function person(email = "ada@example.com") {
  const browser = new Browser(server);
  await browser.signUp(email);
  const send = cliFetch(server, await linkCli(server, browser));
  return { browser, send };
}

async function viewOf(browser: Browser, sessionId: string): Promise<SessionView> {
  const response = await browser.fetch(`/api/sessions/${sessionId}`);
  expect(response.status).toBe(200);
  return (await response.json()) as SessionView;
}

function approve(browser: Browser, sessionId: string, body: Record<string, unknown>) {
  return browser.json(`/api/sessions/${sessionId}/approve`, "POST", {
    name: null,
    confidentialKeys: [],
    ...body,
  });
}

async function events(browser: Browser, sessionId: string): Promise<EventReader> {
  const response = await browser.fetch(`/api/sessions/${sessionId}/events`);
  expect(response.status).toBe(200);
  const reader = new EventReader(response);
  await reader.until("ready");
  return reader;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("opening a session", () => {
  it("asks the browser to name a new canvas, and suggests the folder's name", async () => {
    server = await startTestServer();
    const { browser, send } = await person();
    const opened = await openSession(send, {
      datasets: [card("cases.csv")],
      takenNames: ["survey data"],
    });
    expect(opened.needsApproval).toBe(true);
    expect(opened.url).toBe(`${ORIGIN}/canvas/?session=${opened.sessionId}`);
    const view = await viewOf(browser, opened.sessionId);
    expect(view).toMatchObject({
      folderName: "survey data",
      connected: false,
      stage: "approve",
      canvas: null,
      suggestedName: "survey data 2",
      takenNames: ["survey data"],
    });
    expect(view.scan.newKeys).toEqual(["cases.csv"]);
  });

  it("opens a resumed canvas whose files are unchanged straight away", async () => {
    server = await startTestServer();
    const { browser, send } = await person();
    const saved = savedCanvas({ datasets: [placed("cases.csv", ["id", "name"], { x: 400 })] });
    const opened = await openSession(send, { datasets: [card("cases.csv")], canvas: saved });
    expect(opened.needsApproval).toBe(false);
    const view = await viewOf(browser, opened.sessionId);
    expect(view.stage).toBe("canvas");
    expect(view.canvas?.name).toBe("Cases");
    expect(view.canvas?.datasets.map((dataset) => [dataset.key, dataset.x])).toEqual([
      ["cases.csv", 400],
    ]);
  });

  it("asks again for a resumed canvas whose files changed or went missing, and marks them", async () => {
    server = await startTestServer();
    const { browser, send } = await person();
    const saved = savedCanvas({
      datasets: [placed("cases.csv", ["id"]), placed("firms.csv", ["id"])],
    });
    const opened = await openSession(send, {
      datasets: [card("cases.csv", ["id", "year"]), card("new.csv")],
      canvas: saved,
      changedKeys: ["cases.csv"],
      missingKeys: ["firms.csv", "not-on-the-canvas.csv"],
    });
    expect(opened.needsApproval).toBe(true);
    const view = await viewOf(browser, opened.sessionId);
    expect(view.scan).toMatchObject({
      newKeys: ["new.csv"],
      changedKeys: ["cases.csv"],
      missingKeys: ["firms.csv"],
    });
  });

  it("is opened only by the command, and refuses what does not follow the contract", async () => {
    server = await startTestServer();
    const { browser, send } = await person();
    expect((await browser.json("/api/sessions", "POST", openBody())).status).toBe(403);
    expect(
      (await send("/api/sessions", "POST", openBody({ canvas: { name: "No plan" } }))).status,
    ).toBe(400);
    expect(
      (await send("/api/sessions", "POST", openBody({ datasets: [card("a.csv"), card("a.csv")] })))
        .status,
    ).toBe(400);
  });

  it("is shown only to its owner, and listed on their account", async () => {
    server = await startTestServer();
    const { browser, send } = await person();
    const opened = await openSession(send, { datasets: [card("cases.csv")] });
    const other = new Browser(server);
    await other.signUp("grace@example.com");
    expect((await other.fetch(`/api/sessions/${opened.sessionId}`)).status).toBe(404);
    const listed = (await (await browser.fetch("/api/sessions")).json()) as {
      sessions: SessionSummary[];
    };
    expect(listed.sessions).toEqual([
      { id: opened.sessionId, folderName: "survey data", name: null, connected: false },
    ]);
    const theirs = (await (await other.fetch("/api/sessions")).json()) as {
      sessions: SessionSummary[];
    };
    expect(theirs.sessions).toEqual([]);
  });
});

describe("naming and sending a new canvas", () => {
  it("is saved by the command first, and only then is the canvas open", async () => {
    server = await startTestServer();
    const { browser, send } = await person();
    const { command, opened } = await FakeCommand.start(send, {
      datasets: [card("cases.csv", ["id", "name", "year"]), card("firms.csv")],
      takenNames: ["Old panel"],
    });
    command.hold = true;
    const sent = approve(browser, opened.sessionId, {
      name: "  Firm panel  ",
      confidentialKeys: ["firms.csv"],
    });
    await command.until(() => command.held.length === 1);
    // Until the command answers, nothing has changed.
    expect((await viewOf(browser, opened.sessionId)).stage).toBe("approve");
    const [held] = command.held;
    if (held?.change.kind !== "create") {
      throw new Error("The command was not asked to make the canvas.");
    }
    const made = held.change.canvas;
    expect(made.name).toBe("Firm panel");
    expect(made.revision).toBe(0);
    expect(made.plan).toEqual(emptyPlan());
    expect(made.datasets.map((dataset) => [dataset.key, dataset.confidential])).toEqual([
      ["cases.csv", false],
      ["firms.csv", true],
    ]);
    const [a, b] = made.datasets;
    // The cards do not overlap.
    expect(a !== undefined && b !== undefined && (a.x !== b.x || a.y !== b.y)).toBe(true);

    await command.answer(held.changeId, command.save(held.change));
    expect((await sent).status).toBe(200);
    const view = await viewOf(browser, opened.sessionId);
    expect(view.stage).toBe("canvas");
    expect(view.canvas?.name).toBe("Firm panel");
    expect(view.canvas?.datasets.map((dataset) => dataset.id)).toEqual(
      made.datasets.map((dataset) => dataset.id),
    );
  });

  it("needs a name no other canvas of the folder has, ignoring case", async () => {
    server = await startTestServer();
    const { browser, send } = await person();
    const { command, opened } = await FakeCommand.start(send, {
      datasets: [card("cases.csv")],
      takenNames: ["Firm panel"],
    });
    const empty = await approve(browser, opened.sessionId, { name: "   " });
    expect(empty.status).toBe(400);
    expect(((await empty.json()) as { error: string }).error).toBe("Give the canvas a name.");
    const taken = await approve(browser, opened.sessionId, { name: "firm PANEL" });
    expect(taken.status).toBe(409);
    expect(((await taken.json()) as { error: string }).error).toContain("Another canvas");
    expect(command.changes).toEqual([]);
  });

  it("is refused from the command, a second time, and while the command is away", async () => {
    server = await startTestServer();
    const { browser, send } = await person();
    const away = await openSession(send, { datasets: [card("cases.csv")] });
    const refused = await approve(browser, away.sessionId, { name: "Cases" });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { code: string }).code).toBe("disconnected");

    const { opened } = await FakeCommand.start(send, { datasets: [card("cases.csv")] });
    expect((await send(`/api/sessions/${opened.sessionId}/approve`, "POST", {})).status).toBe(403);
    expect((await approve(browser, opened.sessionId, { name: "Cases" })).status).toBe(200);
    expect((await approve(browser, opened.sessionId, { name: "Cases" })).status).toBe(409);
  });

  it("says what the command could not save, in its words", async () => {
    server = await startTestServer();
    const { browser, send } = await person();
    const { command, opened } = await FakeCommand.start(send, { datasets: [card("cases.csv")] });
    command.hold = true;
    const sent = approve(browser, opened.sessionId, { name: "Cases" });
    await command.until(() => command.held.length === 1);
    await command.answer(command.held[0]?.changeId ?? "", {
      ok: false,
      error: "A canvas named Cases was just made in this folder. Choose another name.",
      stale: false,
    });
    const answered = await sent;
    expect(answered.status).toBe(409);
    expect(((await answered.json()) as { error: string }).error).toContain("just made");
    expect((await viewOf(browser, opened.sessionId)).stage).toBe("approve");
  });
});

describe("sending changed files onto a resumed canvas", () => {
  it("keeps every card's place and id, updates the changed ones, and keeps the missing ones", async () => {
    server = await startTestServer();
    const { browser, send } = await person();
    const saved = savedCanvas({
      datasets: [
        placed("cases.csv", ["id"], { x: 700, y: 50, confidential: true }),
        placed("gone.csv", ["id"], { x: 0, y: 0 }),
      ],
    });
    const { command, opened } = await FakeCommand.start(send, {
      datasets: [card("cases.csv", ["id", "year"]), card("firms.csv")],
      canvas: saved,
      changedKeys: ["cases.csv"],
      missingKeys: ["gone.csv"],
    });
    expect((await approve(browser, opened.sessionId, { confidentialKeys: ["cases.csv"] })).ok).toBe(
      true,
    );
    expect(command.changes.map((change) => change.kind)).toEqual(["datasets"]);
    const datasets = command.canvas?.datasets ?? [];
    expect(
      datasets.map((dataset) => [
        dataset.key,
        dataset.id,
        dataset.x,
        dataset.columns.length,
        dataset.confidential,
      ]),
    ).toEqual([
      ["cases.csv", "id-cases.csv", 700, 2, true],
      ["gone.csv", "id-gone.csv", 0, 1, false],
      ["firms.csv", expect.any(String), expect.any(Number), 2, false],
    ]);
    // Only what changed is newer than the estimates made before.
    expect(datasets[1]?.updatedAt).toBe("2026-11-27T09:00:00.000Z");
    expect(datasets[0]?.updatedAt).not.toBe("2026-11-27T09:00:00.000Z");
    expect((await viewOf(browser, opened.sessionId)).stage).toBe("canvas");
  });
});

describe("the plan", () => {
  it("is confirmed only once the command has saved it, with the revision it answered", async () => {
    server = await startTestServer();
    const { browser, command, sessionId, ids } = await openCanvas(server);
    const plan = planWithFile("cases", { id: ids["cases.csv"] ?? "", column: "case_id" });
    command.hold = true;
    const saving = browser.json(`/api/sessions/${sessionId}/plan`, "PUT", { plan, revision: 0 });
    await command.until(() => command.held.length === 1);
    const before = (await (
      await browser.fetch(`/api/sessions/${sessionId}/plan`)
    ).json()) as StoredPlan;
    expect(before.revision).toBe(0);
    const held = command.held[0];
    await command.answer(
      held?.changeId ?? "",
      command.save(held?.change ?? { kind: "chat", entries: [] }),
    );
    const saved = (await (await saving).json()) as StoredPlan;
    expect(saved.revision).toBe(1);
    expect(saved.plan).toEqual(plan);
    const after = (await (
      await browser.fetch(`/api/sessions/${sessionId}/plan`)
    ).json()) as StoredPlan;
    expect(after).toEqual(saved);
  });

  it("refuses a save on an older revision with the current plan, before or at the command", async () => {
    server = await startTestServer();
    const { browser, command, sessionId } = await openCanvas(server);
    const first = planWithFile("one case");
    expect(
      (await browser.json(`/api/sessions/${sessionId}/plan`, "PUT", { plan: first, revision: 0 }))
        .status,
    ).toBe(200);
    const stale = await browser.json(`/api/sessions/${sessionId}/plan`, "PUT", {
      plan: emptyPlan(),
      revision: 0,
    });
    expect(stale.status).toBe(409);
    const body = (await stale.json()) as { current: StoredPlan };
    expect(body.current.revision).toBe(1);
    expect(body.current.plan.outputs[0]?.fileName).toBe("one case");
    expect(command.changes.filter((change) => change.kind === "plan")).toHaveLength(1);

    // The command refuses a plan its own file has moved past, and the browser is told the same.
    command.hold = true;
    const racing = browser.json(`/api/sessions/${sessionId}/plan`, "PUT", {
      plan: emptyPlan(),
      revision: 1,
    });
    await command.until(() => command.held.length === 1);
    await command.answer(command.held[0]?.changeId ?? "", {
      ok: false,
      error: "The plan moved on.",
      stale: true,
    });
    const raced = await racing;
    expect(raced.status).toBe(409);
    expect(((await raced.json()) as { current: StoredPlan }).current.revision).toBe(1);
  });

  it("saves two windows' changes one after the other, so the second sees the first", async () => {
    server = await startTestServer();
    const { browser, sessionId } = await openCanvas(server);
    const [one, two] = await Promise.all(
      ["a", "b"].map((unit) => {
        const plan = planWithFile(unit);
        return browser.json(`/api/sessions/${sessionId}/plan`, "PUT", { plan, revision: 0 });
      }),
    );
    expect([one?.status, two?.status].sort()).toEqual([200, 409]);
  });

  it("cannot be changed while the command is away, and the canvas is told it went", async () => {
    server = await startTestServer();
    const { browser, command, sessionId } = await openCanvas(server);
    const tab = await events(browser, sessionId);
    await command.disconnect();
    await tab.until("folder");
    expect((await viewOf(browser, sessionId)).connected).toBe(false);
    const refused = await browser.json(`/api/sessions/${sessionId}/plan`, "PUT", {
      plan: emptyPlan(),
      revision: 0,
    });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { code: string }).code).toBe("disconnected");
  });

  it("gives up on a command that does not answer, and still takes its answer when it comes", async () => {
    server = await startTestServer({ hub: { changeTimeoutMs: 50 } });
    const { browser, command, sessionId } = await openCanvas(server);
    command.hold = true;
    const plan = planWithFile("late");
    const saving = await browser.json(`/api/sessions/${sessionId}/plan`, "PUT", {
      plan,
      revision: 0,
    });
    expect(saving.status).toBe(504);
    const held = command.held[0];
    const late = await command.answer(
      held?.changeId ?? "",
      command.save(held?.change ?? { kind: "chat", entries: [] }),
    );
    expect(late.status).toBe(200);
    const stored = (await (
      await browser.fetch(`/api/sessions/${sessionId}/plan`)
    ).json()) as StoredPlan;
    expect([stored.revision, stored.plan.outputs[0]?.fileName]).toEqual([1, "late"]);
  });

  it("tells the session's open tabs that it changed", async () => {
    server = await startTestServer();
    const { browser, sessionId } = await openCanvas(server);
    const tab = await events(browser, sessionId);
    await browser.json(`/api/sessions/${sessionId}/plan`, "PUT", {
      plan: emptyPlan(),
      revision: 0,
    });
    expect((await tab.until("plan")).event).toBe("plan");
  });

  it("is changed only by a signed-in browser on a trusted page", async () => {
    server = await startTestServer();
    const { browser, send, sessionId } = await openCanvas(server);
    const body = { plan: emptyPlan(), revision: 0 };
    expect((await send(`/api/sessions/${sessionId}/plan`, "PUT", body)).status).toBe(403);
    const foreign = await server.request(`/api/sessions/${sessionId}/plan`, {
      method: "PUT",
      headers: {
        origin: "https://elsewhere.example",
        cookie: browser.cookieHeader(),
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
    expect(foreign.status).toBe(403);
    const bad = await browser.json(`/api/sessions/${sessionId}/plan`, "PUT", {
      plan: { version: 1 },
      revision: 0,
    });
    expect(bad.status).toBe(400);
  });
});

describe("cards", () => {
  it("move and are removed through the command", async () => {
    server = await startTestServer();
    const { browser, command, sessionId, ids } = await openCanvas(server, [
      card("cases.csv"),
      card("firms.csv"),
    ]);
    const cases = ids["cases.csv"] ?? "";
    const moved = await browser.json(`/api/sessions/${sessionId}/cards/${cases}`, "PATCH", {
      x: 512,
      y: -40,
    });
    expect(moved.status).toBe(200);
    expect(await moved.json()).toEqual({ card: { cardId: cases, x: 512, y: -40 } });
    expect(command.changes.at(-1)).toEqual({ kind: "move", cardId: cases, x: 512, y: -40 });
    expect(command.canvas?.datasets.find((dataset) => dataset.id === cases)).toMatchObject({
      x: 512,
      y: -40,
    });
    expect(
      (await browser.json(`/api/sessions/${sessionId}/cards/${cases}`, "PATCH", { x: "far" }))
        .status,
    ).toBe(400);

    const tab = await events(browser, sessionId);
    expect(
      (await browser.fetch(`/api/sessions/${sessionId}/datasets/${cases}`, { method: "DELETE" }))
        .status,
    ).toBe(200);
    await tab.until("session");
    expect(command.canvas?.datasets.map((dataset) => dataset.key)).toEqual(["firms.csv"]);
    expect(
      (await viewOf(browser, sessionId)).canvas?.datasets.map((dataset) => dataset.key),
    ).toEqual(["firms.csv"]);
    expect(
      (await browser.fetch(`/api/sessions/${sessionId}/datasets/${cases}`, { method: "DELETE" }))
        .status,
    ).toBe(404);
  });

  it("puts a derived card where it was moved, and refuses a card the canvas does not have", async () => {
    server = await startTestServer();
    const { browser, command, sessionId, ids } = await openCanvas(server);
    const cases = ids["cases.csv"] ?? "";
    const plan = emptyPlan();
    plan.cards.push({
      id: "by-firm",
      status: "confirmed",
      createdBy: "user",
      name: "cases by firm",
      origin: {
        kind: "count",
        from: { cardId: cases, afterStep: null },
        groupBy: ["gvkey"],
        summaries: [{ id: "n", kind: "rows", column: null, name: "cases" }],
      },
      steps: [],
    });
    expect(
      (await browser.json(`/api/sessions/${sessionId}/plan`, "PUT", { plan, revision: 0 })).status,
    ).toBe(200);
    const moved = await browser.json(`/api/sessions/${sessionId}/cards/by-firm`, "PATCH", {
      x: 40,
      y: 80,
    });
    expect(moved.status).toBe(200);
    expect(command.canvas?.cardPositions).toEqual({ "by-firm": { x: 40, y: 80 } });
    expect((await viewOf(browser, sessionId)).canvas?.cardPositions).toEqual({
      "by-firm": { x: 40, y: 80 },
    });
    const unknown = await browser.json(`/api/sessions/${sessionId}/cards/nowhere`, "PATCH", {
      x: 0,
      y: 0,
    });
    expect(unknown.status).toBe(404);
  });
});

describe("a canvas saved before Canvas tools", () => {
  it("is converted once by the server, which answers with it for the command to save", async () => {
    server = await startTestServer();
    const { browser, send } = await person();
    const dataset = placed("cases.csv", ["case_id", "gvkey"]);
    const old = savedCanvasV1({ datasets: [dataset], revision: 3 });
    old.plan.output.mainDatasetId = dataset.id;
    old.plan.output.columns.push({
      id: "c1",
      status: "confirmed",
      createdBy: "user",
      name: "case_id",
      source: {
        kind: "column",
        from: { datasetId: dataset.id, column: "case_id" },
        viaMatch: null,
      },
    });
    const { key, name, path, sheet, format, rowCount, profiledRows, columns } = dataset;
    const { command, opened } = await FakeCommand.start(send, {
      canvas: old,
      datasets: [{ key, name, path, sheet, format, rowCount, profiledRows, columns }],
    });
    expect(opened.needsApproval).toBe(false);
    expect(opened.upgraded?.schemaVersion).toBe(2);
    expect(opened.upgraded?.revision).toBe(4);
    expect(opened.upgraded?.plan.outputs.map((file) => file.cardId)).toEqual([dataset.id]);
    const stored = (await (
      await browser.fetch(`/api/sessions/${opened.sessionId}/plan`)
    ).json()) as StoredPlan;
    expect(stored.revision).toBe(4);
    expect(stored.plan).toEqual(opened.upgraded?.plan);
    // A save is made on the converted revision.
    const saved = await browser.json(`/api/sessions/${opened.sessionId}/plan`, "PUT", {
      plan: stored.plan,
      revision: 4,
    });
    expect(saved.status).toBe(200);
    expect(command.canvas?.revision).toBe(5);
  });

  it("is not converted when it is already in the shape saved now", async () => {
    server = await startTestServer();
    const { send } = await person();
    const opened = await openSession(send, { canvas: savedCanvas() });
    expect(opened.upgraded).toBeNull();
  });
});

describe("measuring", () => {
  const request = {
    near: "cases",
    far: "firms",
    options: [
      {
        kind: "columns",
        left: "gvkey",
        right: "gvkey",
        rule: { kind: "exact", normalize: null, confirmWith: null, nameMatch: null, window: null },
      },
    ],
  };
  const counts = {
    nearRows: 10,
    farRows: 4,
    pairs: 9,
    matchedRows: 8,
    multipleRows: 1,
    unmatchedRows: 2,
    rowsWithAll: 11,
    error: null,
  };

  it("asks the command, with the canvas's datasets, and answers the browser its counts", async () => {
    server = await startTestServer();
    const { browser, command, sessionId, ids } = await openCanvas(server);
    const asking = browser.json(`/api/sessions/${sessionId}/measure`, "POST", {
      ...request,
      plan: emptyPlan(),
    });
    const sent = await command.nextCommand(0);
    if (sent.type !== "measure") {
      throw new Error(`Expected a measure, got ${sent.type}.`);
    }
    expect(sent.request).toEqual(request);
    expect(sent.plan).toEqual(emptyPlan());
    expect(sent.datasets.map((dataset) => dataset.datasetId)).toEqual([ids["cases.csv"]]);
    const answered = await command.answerMeasure(sent.measureId, { ok: true, counts: [counts] });
    expect(answered.status).toBe(200);
    const response = await asking;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ answer: { ok: true, counts: [counts] } });
    // A measure is answered once, and then forgotten.
    expect(
      (await command.answerMeasure(sent.measureId, { ok: true, counts: [counts] })).status,
    ).toBe(404);
  });

  it("passes on the command's plain sentence when it could not measure", async () => {
    server = await startTestServer();
    const { browser, command, sessionId } = await openCanvas(server);
    const asking = browser.json(`/api/sessions/${sessionId}/measure`, "POST", {
      ...request,
      plan: emptyPlan(),
    });
    const sent = await command.nextCommand(0);
    if (sent.type !== "measure") {
      throw new Error("Expected a measure.");
    }
    await command.answerMeasure(sent.measureId, { ok: false, error: "cases.csv is gone." });
    expect(await (await asking).json()).toEqual({
      answer: { ok: false, error: "cases.csv is gone." },
    });
  });

  it("is refused while the command is away, and given up on when it does not answer", async () => {
    server = await startTestServer({ hub: { measureTimeoutMs: 50 } });
    const { browser, command, sessionId } = await openCanvas(server);
    const late = await browser.json(`/api/sessions/${sessionId}/measure`, "POST", {
      ...request,
      plan: emptyPlan(),
    });
    expect(late.status).toBe(504);
    await command.disconnect();
    await command.until(() => command.commands.length === 1);
    const away = await browser.json(`/api/sessions/${sessionId}/measure`, "POST", {
      ...request,
      plan: emptyPlan(),
    });
    expect(away.status).toBe(409);
    expect(((await away.json()) as { code: string }).code).toBe("disconnected");
  });

  it("is asked for only by the browser, and answered only by the command", async () => {
    server = await startTestServer();
    const { browser, send, sessionId } = await openCanvas(server);
    expect(
      (await send(`/api/sessions/${sessionId}/measure`, "POST", { ...request, plan: emptyPlan() }))
        .status,
    ).toBe(403);
    expect(
      (
        await browser.json(`/api/sessions/${sessionId}/measures/x`, "POST", {
          ok: true,
          counts: [],
        })
      ).status,
    ).toBe(403);
    expect(
      (await send(`/api/sessions/${sessionId}/measures/unknown`, "POST", { ok: true, counts: [] }))
        .status,
    ).toBe(404);
    expect(
      (await browser.json(`/api/sessions/${sessionId}/measure`, "POST", { near: "cases" })).status,
    ).toBe(400);
  });
});

describe("examples of a name match", () => {
  const request = { runFolder: "2026-11-27-140205", stepId: "b1", kind: "both", count: 20 };
  const written = { ok: true, fileName: "b1-both-7.csv", matches: 10, noMatches: 10, opened: true };

  it("asks the command, and answers the browser the file's name and counts", async () => {
    server = await startTestServer();
    const { browser, command, sessionId } = await openCanvas(server);
    const asking = browser.json(`/api/sessions/${sessionId}/examples`, "POST", request);
    const sent = await command.nextCommand(0);
    if (sent.type !== "examples") {
      throw new Error(`Expected examples, got ${sent.type}.`);
    }
    expect(sent).toEqual({ type: "examples", examplesId: sent.examplesId, ...request });
    expect((await command.answerExamples(sent.examplesId, written)).status).toBe(200);
    const response = await asking;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ answer: written });
    // Examples are answered once, and then forgotten, and never as a measure.
    expect((await command.answerExamples(sent.examplesId, written)).status).toBe(404);
  });

  it("passes on the command's plain sentence when it could not draw them", async () => {
    server = await startTestServer();
    const { browser, command, sessionId } = await openCanvas(server);
    const asking = browser.json(`/api/sessions/${sessionId}/examples`, "POST", request);
    const sent = await command.nextCommand(0);
    if (sent.type !== "examples") {
      throw new Error("Expected examples.");
    }
    const gone = { ok: false, error: "This run's decisions are no longer in its folder." };
    // An answer meant for a measure does not settle examples.
    expect((await command.answerMeasure(sent.examplesId, { ok: true, counts: [] })).status).toBe(
      404,
    );
    await command.answerExamples(sent.examplesId, gone);
    expect(await (await asking).json()).toEqual({ answer: gone });
  });

  it("is refused while the command is away, and given up on when it does not answer", async () => {
    server = await startTestServer({ hub: { measureTimeoutMs: 50 } });
    const { browser, command, sessionId } = await openCanvas(server);
    const late = await browser.json(`/api/sessions/${sessionId}/examples`, "POST", request);
    expect(late.status).toBe(504);
    await command.disconnect();
    await command.until(() => command.commands.length === 1);
    const away = await browser.json(`/api/sessions/${sessionId}/examples`, "POST", request);
    expect(away.status).toBe(409);
    expect(((await away.json()) as { code: string }).code).toBe("disconnected");
  });

  it("is asked for only by the browser, answered only by the command, and checked", async () => {
    server = await startTestServer();
    const { browser, send, sessionId } = await openCanvas(server);
    expect((await send(`/api/sessions/${sessionId}/examples`, "POST", request)).status).toBe(403);
    expect(
      (await browser.json(`/api/sessions/${sessionId}/examples/x`, "POST", written)).status,
    ).toBe(403);
    expect(
      (await send(`/api/sessions/${sessionId}/examples/unknown`, "POST", written)).status,
    ).toBe(404);
    for (const body of [
      { ...request, count: 0 },
      { ...request, count: 501 },
      { ...request, kind: "all" },
      { ...request, runFolder: "../elsewhere" },
    ]) {
      expect((await browser.json(`/api/sessions/${sessionId}/examples`, "POST", body)).status).toBe(
        400,
      );
    }
    // An answer without the file's name is refused.
    expect(
      (
        await send(`/api/sessions/${sessionId}/examples/unknown`, "POST", {
          ok: true,
          fileName: "",
          matches: 1,
          noMatches: 0,
          opened: true,
        })
      ).status,
    ).toBe(400);
  });
});

describe("sample pairs before a run", () => {
  // The approved plan's sample pairs: only the request and the file's name pass through the server.
  const request = {
    near: "cases",
    far: "firms",
    pairing: { kind: "link", linkId: "l1" },
    afterStep: null,
    count: 20,
  };
  const written = {
    ok: true,
    fileName: "cases-firms-7.csv",
    pairs: 5,
    total: 5,
    opened: true,
    asText: false,
  };

  it("asks the command, with the canvas's datasets, and answers the file's name and counts", async () => {
    server = await startTestServer();
    const { browser, command, sessionId, ids } = await openCanvas(server);
    const asking = browser.json(`/api/sessions/${sessionId}/pairs`, "POST", {
      ...request,
      plan: emptyPlan(),
    });
    const sent = await command.nextCommand(0);
    if (sent.type !== "pairs") {
      throw new Error(`Expected sample pairs, got ${sent.type}.`);
    }
    expect(sent.request).toEqual(request);
    expect(sent.plan).toEqual(emptyPlan());
    expect(sent.datasets.map((dataset) => dataset.datasetId)).toEqual([ids["cases.csv"]]);
    // An answer meant for a measure does not settle sample pairs.
    expect((await command.answerMeasure(sent.pairsId, { ok: true, counts: [] })).status).toBe(404);
    expect((await command.answerPairs(sent.pairsId, written)).status).toBe(200);
    const response = await asking;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ answer: written });
    expect((await command.answerPairs(sent.pairsId, written)).status).toBe(404);
  });

  it("is refused while the command is away, and given up on when it does not answer", async () => {
    server = await startTestServer({ hub: { measureTimeoutMs: 50 } });
    const { browser, command, sessionId } = await openCanvas(server);
    const body = { ...request, plan: emptyPlan() };
    expect((await browser.json(`/api/sessions/${sessionId}/pairs`, "POST", body)).status).toBe(504);
    await command.disconnect();
    await command.until(() => command.commands.length === 1);
    const away = await browser.json(`/api/sessions/${sessionId}/pairs`, "POST", body);
    expect(away.status).toBe(409);
    expect(((await away.json()) as { code: string }).code).toBe("disconnected");
  });

  it("is asked for only by the browser, answered only by the command, and checked", async () => {
    server = await startTestServer();
    const { browser, send, sessionId } = await openCanvas(server);
    const body = { ...request, plan: emptyPlan() };
    expect((await send(`/api/sessions/${sessionId}/pairs`, "POST", body)).status).toBe(403);
    expect((await browser.json(`/api/sessions/${sessionId}/pairs/x`, "POST", written)).status).toBe(
      403,
    );
    expect((await send(`/api/sessions/${sessionId}/pairs/unknown`, "POST", written)).status).toBe(
      404,
    );
    for (const wrong of [
      { ...body, count: 0 },
      { ...body, count: 501 },
      { ...body, pairing: { kind: "link" } },
    ]) {
      expect((await browser.json(`/api/sessions/${sessionId}/pairs`, "POST", wrong)).status).toBe(
        400,
      );
    }
    // An answer without the file's name is refused.
    expect(
      (await send(`/api/sessions/${sessionId}/pairs/unknown`, "POST", { ...written, fileName: "" }))
        .status,
    ).toBe(400);
  });
});

describe("the reconnect window", () => {
  it("keeps a session whose command went away, so the command can come back to it", async () => {
    server = await startTestServer({ hub: { reconnectWindowMs: 200 } });
    const { browser, command, sessionId } = await openCanvas(server);
    await command.disconnect();
    await wait(50);
    expect((await viewOf(browser, sessionId)).connected).toBe(false);
    await command.connect();
    expect((await viewOf(browser, sessionId)).connected).toBe(true);
    await wait(300);
    expect((await viewOf(browser, sessionId)).canvas?.name).toBe("Cases");
  });

  it("drops a session once its command has been away for the window, and ends its tabs' sockets", async () => {
    server = await startTestServer({ hub: { reconnectWindowMs: 100 } });
    const { browser, command, sessionId } = await openCanvas(server);
    const tab = await events(browser, sessionId);
    await command.disconnect();
    await wait(200);
    expect((await browser.fetch(`/api/sessions/${sessionId}`)).status).toBe(404);
    await expect(tab.until("never")).rejects.toThrow("It ended before");
    expect((await command.send(`/api/sessions/${sessionId}/commands`, "GET")).status).toBe(404);
  });

  it("gives a command that opens again after being forgotten its old session id, never another account's", async () => {
    server = await startTestServer({ hub: { reconnectWindowMs: 50 } });
    const { browser, send, command, sessionId } = await openCanvas(server);
    await command.disconnect();
    await wait(100);
    const again = await openSession(send, {
      sessionId,
      canvas: command.canvas,
      datasets: command.canvas?.datasets.map(
        ({ id, x, y, confidential, updatedAt, ...rest }) => rest,
      ),
    });
    expect(again.sessionId).toBe(sessionId);
    expect(again.needsApproval).toBe(false);
    expect((await viewOf(browser, sessionId)).canvas?.name).toBe("Cases");

    await command.connect();
    const other = await person("grace@example.com");
    const theirs = await openSession(other.send, { sessionId });
    expect(theirs.sessionId).not.toBe(sessionId);
    expect((await viewOf(browser, sessionId)).canvas?.name).toBe("Cases");
  });

  it("never gives a forgotten session's id to another account, so its own command gets it back", async () => {
    server = await startTestServer({ hub: { reconnectWindowMs: 50 } });
    const { browser, send, command, sessionId } = await openCanvas(server);
    await command.disconnect();
    await wait(100);
    expect((await browser.fetch(`/api/sessions/${sessionId}`)).status).toBe(404);
    const other = await person("grace@example.com");
    const theirs = await openSession(other.send, { sessionId });
    expect(theirs.sessionId).not.toBe(sessionId);

    const again = await openSession(send, {
      sessionId,
      canvas: command.canvas,
      datasets: command.canvas?.datasets.map(
        ({ id, x, y, confidential, updatedAt, ...rest }) => rest,
      ),
    });
    expect(again.sessionId).toBe(sessionId);
    expect((await viewOf(browser, sessionId)).canvas?.name).toBe("Cases");
    expect((await other.browser.fetch(`/api/sessions/${sessionId}`)).status).toBe(404);
  });
  it("reopens the same session for its id written in capitals", async () => {
    server = await startTestServer();
    const { send, command, sessionId } = await openCanvas(server);
    const again = await openSession(send, {
      sessionId: sessionId.toUpperCase(),
      canvas: command.canvas,
      datasets: command.canvas?.datasets.map(
        ({ id, x, y, confidential, updatedAt, ...rest }) => rest,
      ),
    });
    expect(again.sessionId).toBe(sessionId);
  });
});

describe("unlinking the computer", () => {
  it("stops its command and closes its sessions", async () => {
    server = await startTestServer();
    const { browser, command, sessionId } = await openCanvas(server);
    const devices = (await (await browser.fetch("/api/devices")).json()) as {
      devices: { id: string }[];
    };
    const device = devices.devices[0]?.id ?? "";
    expect((await browser.fetch(`/api/devices/${device}`, { method: "DELETE" })).status).toBe(200);
    const stop = await command.nextCommand(0);
    expect(stop).toEqual({ type: "stop", reason: "This computer was unlinked from Crosswalk." });
    expect((await browser.fetch(`/api/sessions/${sessionId}`)).status).toBe(404);
  });
});

describe("the sockets", () => {
  it("tell a command from before sockets to update, in one plain sentence", async () => {
    server = await startTestServer();
    const browser = new Browser(server);
    await browser.signUp("ada@example.com");
    const token = await linkCli(server, browser);
    const opened = await openSession(cliFetch(server, token));
    // That command asks for a stream of events at the address that is now a socket's.
    const response = await server.request(`/api/sessions/${opened.sessionId}/commands`, {
      headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" },
    });
    expect(response.status).toBe(426);
    expect(((await response.json()) as { error: string }).error).toBe(
      "This version of crosswalk is too old for Crosswalk's server. Update it with the install command on the website, then run crosswalk again.",
    );
  });

  it("are for the session's own account: the command's for its command, and a tab's for anyone signed in to it", async () => {
    server = await startTestServer();
    const { browser, sessionId } = await openCanvas(server);
    const commands = `/api/sessions/${sessionId}/commands`;
    expect((await browser.fetch(commands, { headers: { upgrade: "websocket" } })).status).toBe(403);
    const other = await person("grace@example.com");
    expect((await other.send(commands, "GET")).status).toBe(404);
    expect((await other.browser.fetch(`/api/sessions/${sessionId}/events`)).status).toBe(404);
    // Nobody who is not signed in is handed a socket.
    const unsigned = await server.request(`/api/sessions/${sessionId}/events`, {
      headers: { upgrade: "websocket" },
    });
    expect(unsigned.status).toBe(401);
  });

  it("say ready, then carry each signal once, to every open tab", async () => {
    server = await startTestServer();
    const { browser, sessionId } = await openCanvas(server);
    const first = await events(browser, sessionId);
    const second = await events(browser, sessionId);
    const saved = await browser.json(`/api/sessions/${sessionId}/plan`, "PUT", {
      plan: planWithFile("first"),
      revision: 0,
    });
    expect(saved.status).toBe(200);
    expect((await first.until("plan")).data).toBe("");
    expect((await second.until("plan")).data).toBe("");
  });
});
