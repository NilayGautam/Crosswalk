import { emptyPlan, type Plan } from "@crosswalk/contract";
import type { RunRecord, RunResult, SessionView } from "@crosswalk/contract/folder";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  Browser,
  card,
  EventReader,
  FakeCommand,
  openCanvas,
  planWithFile,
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

/** A person with a canvas whose command is listening for commands. */
async function connected(email = "ada@example.com", incompleteRun: string | null = null) {
  const opened = await openCanvas(server, [card("cases.csv", ["case_id", "gvkey"])], {
    email,
    incompleteRun,
  });
  const datasets = opened.command.canvas?.datasets ?? [];
  return { ...opened, datasets };
}

function completePlan(datasetId: string): Plan {
  return planWithFile("cases_out", { id: datasetId, column: "case_id" });
}

/** What a run that wrote two files reports. */
const written: RunResult = {
  files: [
    {
      outputId: "file-cases_out",
      fileName: "cases_out",
      format: "csv",
      cardId: "cases",
      rows: 3,
      columns: 1,
      path: "crosswalk/cases/runs/2026-11-27-120000/cases_out.csv",
    },
    {
      outputId: "file-by-firm",
      fileName: "by_firm",
      format: "xlsx",
      cardId: "count",
      rows: 2,
      columns: 2,
      path: "crosswalk/cases/runs/2026-11-27-120000/by_firm.xlsx",
    },
  ],
  bringOvers: [
    {
      stepId: "b1",
      cardId: "cases",
      nearRows: 3,
      matchedRows: 2,
      unmatchedRows: 1,
      multipleRows: 0,
    },
  ],
  decisions: [
    {
      stepId: "b1",
      cardId: "cases",
      bySource: { exact: 1, cleaned: 1, identifier: 0, reviewed: 0, fuzzy: 0, ai: 0, none: 1 },
    },
  ],
  aiMatches: [],
  aiSteps: [],
  audits: [],
  rowsAfter: [{ stepId: "k1", cardId: "cases", rows: 3 }],
  seconds: 0.4,
  folder: "crosswalk/cases/runs/2026-11-27-120000",
};

async function latest(browser: Browser, sessionId: string): Promise<RunRecord | null> {
  const response = await browser.fetch(`/api/sessions/${sessionId}/runs/latest`);
  return ((await response.json()) as { run: RunRecord | null }).run;
}

function report(command: FakeCommand, body: unknown, sessionId = command.sessionId) {
  return command.send(`/api/sessions/${sessionId}/reports`, "POST", body);
}

async function incompleteRunOf(browser: Browser, sessionId: string): Promise<string | null> {
  const response = await browser.fetch(`/api/sessions/${sessionId}`);
  return ((await response.json()) as SessionView).incompleteRun;
}

function start(browser: Browser, sessionId: string, body: Record<string, unknown>) {
  return browser.json(`/api/sessions/${sessionId}/runs`, "POST", body);
}

describe("resuming a run that did not finish", () => {
  const STOPPED = "2026-11-27-140205";

  it("offers the canvas's incomplete run until a run resumes it", async () => {
    const { browser, sessionId, command, datasets } = await connected(undefined, STOPPED);
    expect(await incompleteRunOf(browser, sessionId)).toBe(STOPPED);
    const plan = completePlan(datasets[0]?.id ?? "");
    expect((await start(browser, sessionId, { kind: "estimate", plan })).status).toBe(201);
    // An estimate leaves the offer standing.
    expect(await incompleteRunOf(browser, sessionId)).toBe(STOPPED);
    const estimate = await command.nextCommand(0);
    await report(command, {
      runId: (estimate as { runId: string }).runId,
      state: "estimated",
      step: "",
      result: null,
      error: null,
    });

    const resumed = await start(browser, sessionId, { kind: "run", plan, resume: STOPPED });
    expect(resumed.status).toBe(201);
    expect(await command.nextCommand(1)).toMatchObject({ type: "run", resume: STOPPED, plan });
    expect(await incompleteRunOf(browser, sessionId)).toBeNull();
  });

  it("drops the offer once a new run starts instead", async () => {
    const { browser, sessionId, command, datasets } = await connected(undefined, STOPPED);
    const plan = completePlan(datasets[0]?.id ?? "");
    expect((await start(browser, sessionId, { kind: "run", plan })).status).toBe(201);
    expect(await command.nextCommand(0)).toMatchObject({ type: "run", resume: null });
    expect(await incompleteRunOf(browser, sessionId)).toBeNull();
  });

  it("is withdrawn before anything waits, so two resumes that arrive together start one run", async () => {
    const { browser, sessionId, datasets } = await connected(undefined, STOPPED);
    const plan = completePlan(datasets[0]?.id ?? "");
    const answers = await Promise.all([
      start(browser, sessionId, { kind: "run", plan, resume: STOPPED }),
      start(browser, sessionId, { kind: "run", plan, resume: STOPPED }),
    ]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409]);
  });

  it("refuses to resume an estimate, or a run the canvas does not offer", async () => {
    const { browser, sessionId, datasets } = await connected();
    const plan = completePlan(datasets[0]?.id ?? "");
    expect(await incompleteRunOf(browser, sessionId)).toBeNull();
    const estimate = await start(browser, sessionId, { kind: "estimate", plan, resume: STOPPED });
    expect(estimate.status).toBe(400);
    expect(await estimate.json()).toEqual({ error: "Only a run can be resumed, not an estimate." });
    const unknown = await start(browser, sessionId, { kind: "run", plan, resume: STOPPED });
    expect(unknown.status).toBe(409);
    const outside = await start(browser, sessionId, { kind: "run", plan, resume: "../elsewhere" });
    expect(outside.status).toBe(400);
  });
});

describe("starting a run", () => {
  it("sends the plan and every dataset with its columns to the canvas's command", async () => {
    const { browser, sessionId, command, datasets } = await connected();
    const plan = completePlan(datasets[0]?.id ?? "");
    const response = await start(browser, sessionId, { kind: "estimate", plan });
    expect(response.status).toBe(201);
    const { run } = (await response.json()) as { run: RunRecord };
    expect(run).toMatchObject({ kind: "estimate", state: "estimating", result: null });

    const sent = await command.nextCommand(0);
    expect(sent).toMatchObject({ type: "estimate", runId: run.id, plan });
    if (sent.type !== "estimate") {
      throw new Error("Expected an estimate.");
    }
    expect(sent.datasets).toEqual([
      expect.objectContaining({
        datasetId: datasets[0]?.id,
        key: "cases.csv",
        path: "cases.csv",
        name: "cases.csv",
        columns: datasets[0]?.columns,
        // The command's outbound gate keeps every column of a confidential dataset back.
        confidential: false,
      }),
    ]);
    expect(await latest(browser, sessionId)).toMatchObject({ id: run.id });
  });

  it("sends each dataset's chosen header row with it, so the command reads the file the same way", async () => {
    const opened = await openCanvas(server, [
      { ...card("cases.csv", ["case_id", "gvkey"]), header: { row: 3 } },
      { ...card("codes.csv", ["column_1", "column_2"]), header: { none: true } },
      card("firms.csv", ["gvkey", "name"]),
    ]);
    const { browser, sessionId, command } = opened;
    const datasets = command.canvas?.datasets ?? [];
    expect(datasets.map((dataset) => dataset.header)).toEqual([
      { row: 3 },
      { none: true },
      undefined,
    ]);
    const plan = completePlan(datasets[0]?.id ?? "");
    expect((await start(browser, sessionId, { kind: "estimate", plan })).status).toBe(201);
    const sent = await command.nextCommand(0);
    if (sent.type !== "estimate") {
      throw new Error("Expected an estimate.");
    }
    expect(sent.datasets.map((dataset) => dataset.header)).toEqual([
      { row: 3 },
      { none: true },
      undefined,
    ]);
    expect(sent.datasets[2]).not.toHaveProperty("header");
  });

  it("refuses a second estimate or run while one is going, until it finishes", async () => {
    const { browser, sessionId, command, datasets } = await connected();
    const plan = completePlan(datasets[0]?.id ?? "");
    const first = (await (await start(browser, sessionId, { kind: "run", plan })).json()) as {
      run: RunRecord;
    };
    const second = await start(browser, sessionId, { kind: "estimate", plan });
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({
      error: "A run is still going. Wait for it to finish, then try again.",
    });
    // The run in progress is still the one shown.
    expect(await latest(browser, sessionId)).toMatchObject({ id: first.run.id, state: "running" });
    await report(command, {
      runId: first.run.id,
      state: "failed",
      step: "",
      result: null,
      error: "Stopped in the terminal.",
    });
    expect((await start(browser, sessionId, { kind: "estimate", plan })).status).toBe(201);
  });

  it("refuses a plan with dashed suggestions or problems, and says why", async () => {
    const { browser, sessionId, datasets } = await connected();
    const plan = completePlan(datasets[0]?.id ?? "");
    const proposed = structuredClone(plan);
    const column = proposed.outputs[0]?.columns[0];
    if (column !== undefined) {
      column.status = "proposed";
    }
    const refused = await start(browser, sessionId, { kind: "run", plan: proposed });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({
      error: "Accept or reject the dashed suggestions before running.",
    });
    const renamed = structuredClone(plan);
    const file = renamed.outputs[0];
    if (file === undefined) {
      throw new Error("The plan has a file.");
    }
    file.proposedFile = {
      status: "proposed",
      createdBy: "ai",
      fileName: "panel",
      format: "xlsx",
    };
    const pending = await start(browser, sessionId, { kind: "estimate", plan: renamed });
    expect(pending.status).toBe(409);

    const broken = await start(browser, sessionId, { kind: "run", plan: emptyPlan() });
    expect(broken.status).toBe(409);
    expect(((await broken.json()) as { error: string }).error).toContain(
      "Make an output file: nothing would be written.",
    );

    // A formula on a column the folder no longer sends is refused too, before the folder fails on it.
    const formula = structuredClone(plan);
    formula.cards.push({
      id: datasets[0]?.id ?? "",
      status: "confirmed",
      createdBy: "user",
      name: null,
      origin: { kind: "dataset", datasetId: datasets[0]?.id ?? "" },
      steps: [
        {
          id: "f1",
          status: "confirmed",
          createdBy: "user",
          tool: "formula",
          name: "gone",
          expression: "[filed_on]",
        },
      ],
    });
    const missing = await start(browser, sessionId, { kind: "run", plan: formula });
    expect(missing.status).toBe(409);
    expect(((await missing.json()) as { error: string }).error).toContain("filed_on");
    expect(await latest(browser, sessionId)).toBeNull();
  });

  it("says when the command is not connected, and keeps nothing", async () => {
    const { browser, sessionId, command, datasets } = await connected();
    await command.disconnect();
    await expect
      .poll(async () => {
        const view = (await (
          await browser.fetch(`/api/sessions/${sessionId}`)
        ).json()) as SessionView;
        return view.connected;
      })
      .toBe(false);
    const response = await start(browser, sessionId, {
      kind: "estimate",
      plan: completePlan(datasets[0]?.id ?? ""),
    });
    expect(response.status).toBe(409);
    expect(((await response.json()) as { code: string }).code).toBe("disconnected");
    expect(await latest(browser, sessionId)).toBeNull();
  });

  it("is only for the session's owner, in a browser", async () => {
    const { sessionId, send, datasets } = await connected();
    const body = { kind: "run", plan: completePlan(datasets[0]?.id ?? "") };
    expect((await send(`/api/sessions/${sessionId}/runs`, "POST", body)).status).toBe(403);
    const grace = new Browser(server);
    await grace.signUp("grace@example.com");
    expect((await grace.json(`/api/sessions/${sessionId}/runs`, "POST", body)).status).toBe(404);
    expect((await grace.fetch(`/api/sessions/${sessionId}/runs/latest`)).status).toBe(404);
  });
});

describe("reports", () => {
  it("record the run's progress and result, and tell the canvas", async () => {
    const { browser, sessionId, command, datasets } = await connected();
    const tab = new EventReader(await browser.fetch(`/api/sessions/${sessionId}/events`));
    await tab.until("ready");
    const plan = completePlan(datasets[0]?.id ?? "");
    const started = await start(browser, sessionId, { kind: "run", plan });
    const { run } = (await started.json()) as { run: RunRecord };
    await tab.until("runs");

    const result = written;
    const body = { runId: run.id, state: "succeeded", step: "", result, error: null };
    expect((await report(command, { ...body, state: "exploded" })).status).toBe(400);
    expect((await report(command, "nonsense")).status).toBe(400);
    expect((await report(command, body)).status).toBe(200);
    await tab.until("runs");
    // The plan the run was made from comes with it, so its figures are named from that plan.
    expect(await latest(browser, sessionId)).toMatchObject({
      id: run.id,
      state: "succeeded",
      result,
      plan,
    });
    await tab.cancel();
  });

  it("reach a run going in a session its command opened again, and show how it finished", async () => {
    const { browser, sessionId, command, datasets, send } = await connected();
    const plan = completePlan(datasets[0]?.id ?? "");
    const { run } = (await (await start(browser, sessionId, { kind: "run", plan })).json()) as {
      run: RunRecord;
    };
    const going = {
      state: "running",
      step: "Making the output columns",
      result: null,
      error: null,
    };
    expect((await report(command, { runId: run.id, ...going })).status).toBe(200);
    await command.disconnect();

    // The server forgot the session, as one that restarted has, so the command opens it again.
    const { command: again } = await FakeCommand.start(send, {
      sessionId,
      datasets: [card("cases.csv", ["case_id", "gvkey"])],
      canvas: command.canvas,
      run: { ...going, id: run.id, kind: "run", plan, createdAt: run.createdAt, progress: null },
    });
    expect(await latest(browser, sessionId)).toMatchObject({ id: run.id, ...going, plan });

    const result = written;
    const body = { runId: run.id, state: "succeeded", step: "", result, error: null };
    expect((await report(again, body)).status).toBe(200);
    expect(await latest(browser, sessionId)).toMatchObject({
      id: run.id,
      state: "succeeded",
      result,
    });
    await again.disconnect();
  });

  it("refuse a second run while a run carried into a session opened again is going", async () => {
    const { browser, sessionId, command, datasets, send } = await connected();
    const plan = completePlan(datasets[0]?.id ?? "");
    await command.disconnect();
    const { command: again } = await FakeCommand.start(send, {
      sessionId,
      datasets: [card("cases.csv", ["case_id", "gvkey"])],
      canvas: command.canvas,
      run: {
        id: "run-carried",
        kind: "run",
        plan,
        createdAt: new Date().toISOString(),
        state: "running",
        step: "Reading cases.csv",
        progress: null,
        result: null,
        error: null,
      },
    });
    expect((await start(browser, sessionId, { kind: "run", plan })).status).toBe(409);
    expect(again.commands).toEqual([]);
    await again.disconnect();
  });

  it("carry the run's progress while it goes, in counts only, and drop it once it finishes", async () => {
    const { browser, sessionId, command, datasets } = await connected();
    const started = await start(browser, sessionId, {
      kind: "run",
      plan: completePlan(datasets[0]?.id ?? ""),
    });
    const { run } = (await started.json()) as { run: RunRecord };
    expect(await latest(browser, sessionId)).toMatchObject({ progress: null });

    const progress = {
      stepsDone: 2,
      stepsTotal: 5,
      cachedSteps: 1,
      rows: 1200,
      seconds: 3.5,
      secondsLeft: 4,
      outputBytes: 2048,
    };
    const going = { runId: run.id, state: "running", step: "Match 1: joining firms.csv" };
    const body = { ...going, progress, result: null, error: null };
    expect((await report(command, body)).status).toBe(200);
    expect(await latest(browser, sessionId)).toMatchObject({
      state: "running",
      step: "Match 1: joining firms.csv",
      progress,
    });

    // Anything but counts is refused, and so is a negative count.
    const worded = { ...progress, rows: "1,200" };
    expect((await report(command, { ...body, progress: worded })).status).toBe(400);
    const negative = { ...progress, stepsDone: -1 };
    expect((await report(command, { ...body, progress: negative })).status).toBe(400);
    // A command that does not tell its progress leaves it out.
    expect((await report(command, { ...going, result: null, error: null })).status).toBe(200);
    expect(await latest(browser, sessionId)).toMatchObject({ progress: null });

    expect((await report(command, body)).status).toBe(200);
    const failed = {
      ...going,
      state: "failed",
      step: "",
      progress,
      result: null,
      error: "Stopped in the terminal.",
    };
    expect((await report(command, failed)).status).toBe(200);
    expect(await latest(browser, sessionId)).toMatchObject({
      state: "failed",
      error: "Stopped in the terminal.",
      progress: null,
    });
  });

  it("leave a finished run as it finished", async () => {
    const { browser, sessionId, command, datasets } = await connected();
    const started = await start(browser, sessionId, {
      kind: "run",
      plan: completePlan(datasets[0]?.id ?? ""),
    });
    const { run } = (await started.json()) as { run: RunRecord };
    const failed = { runId: run.id, state: "failed", step: "", result: null, error: "Stopped." };
    expect((await report(command, failed)).status).toBe(200);

    // A step report that was slow on the way arrives after the run finished.
    const late = { runId: run.id, state: "running", step: "Reading the files", result: null };
    expect((await report(command, { ...late, error: null })).status).toBe(200);
    expect(await latest(browser, sessionId)).toMatchObject({
      id: run.id,
      state: "failed",
      step: "",
      error: "Stopped.",
    });
  });

  it("are taken only from the command that owns the session, and only for its runs", async () => {
    const ada = await connected();
    const started = await start(ada.browser, ada.sessionId, {
      kind: "estimate",
      plan: completePlan(ada.datasets[0]?.id ?? ""),
    });
    const { run } = (await started.json()) as { run: RunRecord };
    const body = { runId: run.id, state: "failed", step: "", result: null, error: "No." };

    expect(
      (await ada.browser.json(`/api/sessions/${ada.sessionId}/reports`, "POST", body)).status,
    ).toBe(403);
    const grace = await connected("grace@example.com");
    expect((await report(grace.command, body, ada.sessionId)).status).toBe(404);
    // Grace's own session cannot touch Ada's run either.
    expect((await report(grace.command, body)).status).toBe(200);
    expect(await latest(ada.browser, ada.sessionId)).toMatchObject({ state: "estimating" });
  });
});
