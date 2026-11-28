import { type Dataset, emptyPlan, type Plan } from "@crosswalk/contract";
import type { Command, ProjectFolder, RunRecord } from "@crosswalk/contract/folder";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  Browser,
  type CliFetch,
  card,
  cliFetch,
  EventReader,
  linkCli,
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

/** A person with one approved folder whose command is listening for commands. */
async function connected(email = "ada@example.com", incompleteRun: string | null = null) {
  const browser = new Browser(server);
  await browser.signUp(email);
  const projectId = await browser.createProject("Cases");
  const send = cliFetch(server, await linkCli(server, browser));
  const opened = await openSession(
    send,
    [card("cases.csv", ["case_id", "gvkey"])],
    FOLDER_KEY,
    [],
    "survey data",
    incompleteRun,
  );
  await browser.json(`/api/folder-sessions/${opened.sessionId}/approve`, "POST", {
    projectId,
    confidentialKeys: [],
  });
  const stream = await send(`/api/folder-sessions/${opened.sessionId}/commands`, "GET");
  const commands = new EventReader(stream);
  await commands.until("ready");
  const datasets = (
    (await (await browser.fetch(`/api/projects/${projectId}/datasets`)).json()) as {
      datasets: Dataset[];
    }
  ).datasets;
  return { browser, projectId, send, sessionId: opened.sessionId, commands, datasets };
}

function completePlan(datasetId: string): Plan {
  const plan = emptyPlan();
  plan.output.mainDatasetId = datasetId;
  plan.output.columns.push({
    id: "c1",
    status: "confirmed",
    createdBy: "user",
    name: "case_id",
    source: { kind: "column", from: { datasetId, column: "case_id" }, viaMatch: null },
  });
  return plan;
}

async function latest(browser: Browser, projectId: string): Promise<RunRecord | null> {
  const response = await browser.fetch(`/api/projects/${projectId}/runs/latest`);
  return ((await response.json()) as { run: RunRecord | null }).run;
}

function report(send: CliFetch, sessionId: string, body: unknown) {
  return send(`/api/folder-sessions/${sessionId}/reports`, "POST", body);
}

async function incompleteRunOf(browser: Browser, projectId: string): Promise<string | null> {
  const response = await browser.fetch(`/api/projects/${projectId}/folder`);
  return ((await response.json()) as ProjectFolder).incompleteRun;
}

describe("resuming a run that did not finish", () => {
  const STOPPED = "2026-11-27-140205";

  it("offers the folder's incomplete run until a run resumes it", async () => {
    const { browser, projectId, commands, datasets } = await connected(undefined, STOPPED);
    expect(await incompleteRunOf(browser, projectId)).toBe(STOPPED);
    const plan = completePlan(datasets[0]?.id ?? "");
    const estimated = await browser.json(`/api/projects/${projectId}/runs`, "POST", {
      kind: "estimate",
      plan,
    });
    expect(estimated.status).toBe(201);
    // An estimate leaves the offer standing.
    expect(await incompleteRunOf(browser, projectId)).toBe(STOPPED);
    await commands.until("command");

    const resumed = await browser.json(`/api/projects/${projectId}/runs`, "POST", {
      kind: "run",
      plan,
      resume: STOPPED,
    });
    expect(resumed.status).toBe(201);
    const command = JSON.parse((await commands.until("command")).data) as Command;
    expect(command).toMatchObject({ type: "run", resume: STOPPED, plan });
    expect(await incompleteRunOf(browser, projectId)).toBeNull();

    const again = await browser.json(`/api/projects/${projectId}/runs`, "POST", {
      kind: "run",
      plan,
      resume: STOPPED,
    });
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({
      error: "That run can no longer be resumed. Press Run to carry out the plan again.",
    });
    await commands.cancel();
  });

  it("drops the offer once a new run starts instead", async () => {
    const { browser, projectId, commands, datasets } = await connected(undefined, STOPPED);
    const plan = completePlan(datasets[0]?.id ?? "");
    const fresh = await browser.json(`/api/projects/${projectId}/runs`, "POST", {
      kind: "run",
      plan,
    });
    expect(fresh.status).toBe(201);
    const command = JSON.parse((await commands.until("command")).data) as Command;
    expect(command).toMatchObject({ type: "run", resume: null });
    expect(await incompleteRunOf(browser, projectId)).toBeNull();
    await commands.cancel();
  });

  it("drops an offer a reconnected command made, once the run it was carrying out succeeds", async () => {
    const { browser, projectId, send, commands, datasets } = await connected();
    const plan = completePlan(datasets[0]?.id ?? "");
    const started = await browser.json(`/api/projects/${projectId}/runs`, "POST", {
      kind: "run",
      plan,
    });
    const { run } = (await started.json()) as { run: RunRecord };
    await commands.cancel();
    // The command reconnects mid-run and, with a stale view of its folder, offers a run to resume.
    const reopened = await openSession(
      send,
      [card("cases.csv", ["case_id", "gvkey"])],
      FOLDER_KEY,
      [],
      "survey data",
      STOPPED,
    );
    const again = new EventReader(
      await send(`/api/folder-sessions/${reopened.sessionId}/commands`, "GET"),
    );
    await again.until("ready");
    expect(await incompleteRunOf(browser, projectId)).toBe(STOPPED);

    const done = {
      runId: run.id,
      state: "succeeded",
      step: "",
      result: {
        rows: 1,
        columns: 1,
        matches: [],
        rowsAfterRules: [],
        seconds: 0.1,
        outputPath: "crosswalk_out/2026-11-28-120000/output.csv",
      },
      error: null,
    };
    expect((await report(send, reopened.sessionId, done)).status).toBe(200);
    expect(await incompleteRunOf(browser, projectId)).toBeNull();
    await again.cancel();
  });

  it("refuses to resume an estimate, or a run the folder does not offer", async () => {
    const { browser, projectId, commands, datasets } = await connected();
    const plan = completePlan(datasets[0]?.id ?? "");
    expect(await incompleteRunOf(browser, projectId)).toBeNull();
    const estimate = await browser.json(`/api/projects/${projectId}/runs`, "POST", {
      kind: "estimate",
      plan,
      resume: STOPPED,
    });
    expect(estimate.status).toBe(400);
    expect(await estimate.json()).toEqual({ error: "Only a run can be resumed, not an estimate." });
    const unknown = await browser.json(`/api/projects/${projectId}/runs`, "POST", {
      kind: "run",
      plan,
      resume: STOPPED,
    });
    expect(unknown.status).toBe(409);
    const outside = await browser.json(`/api/projects/${projectId}/runs`, "POST", {
      kind: "run",
      plan,
      resume: "../elsewhere",
    });
    expect(outside.status).toBe(400);
    await commands.cancel();
  });
});

describe("starting a run", () => {
  it("sends the plan and every dataset with its columns to the folder's command", async () => {
    const { browser, projectId, commands, datasets } = await connected();
    const plan = completePlan(datasets[0]?.id ?? "");
    const response = await browser.json(`/api/projects/${projectId}/runs`, "POST", {
      kind: "estimate",
      plan,
    });
    expect(response.status).toBe(201);
    const { run } = (await response.json()) as { run: RunRecord };
    expect(run).toMatchObject({ kind: "estimate", state: "estimating", result: null });

    const command = JSON.parse((await commands.until("command")).data) as Command;
    expect(command).toMatchObject({ type: "estimate", runId: run.id, plan });
    if (command.type !== "estimate") {
      throw new Error("Expected an estimate.");
    }
    expect(command.datasets).toEqual([
      expect.objectContaining({
        datasetId: datasets[0]?.id,
        key: "cases.csv",
        path: "cases.csv",
        name: "cases.csv",
        columns: datasets[0]?.columns,
      }),
    ]);
    expect(await latest(browser, projectId)).toMatchObject({ id: run.id });
    await commands.cancel();
  });

  it("refuses a plan with dashed suggestions or problems, and says why", async () => {
    const { browser, projectId, datasets, commands } = await connected();
    const plan = completePlan(datasets[0]?.id ?? "");
    const proposed = structuredClone(plan);
    proposed.output.columns[0] = {
      ...plan.output.columns[0],
      status: "proposed",
    } as Plan["output"]["columns"][number];
    const refused = await browser.json(`/api/projects/${projectId}/runs`, "POST", {
      kind: "run",
      plan: proposed,
    });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({
      error: "Accept or reject the dashed suggestions before running.",
    });
    const renamed = structuredClone(plan);
    renamed.output.proposedFile = {
      status: "proposed",
      createdBy: "ai",
      fileName: "panel",
      format: "xlsx",
    };
    const pending = await browser.json(`/api/projects/${projectId}/runs`, "POST", {
      kind: "estimate",
      plan: renamed,
    });
    expect(pending.status).toBe(409);
    expect(await pending.json()).toEqual({
      error: "Accept or reject the dashed suggestions before running.",
    });

    const broken = await browser.json(`/api/projects/${projectId}/runs`, "POST", {
      kind: "run",
      plan: emptyPlan(),
    });
    expect(broken.status).toBe(409);
    expect(((await broken.json()) as { error: string }).error).toContain("Choose the main dataset");

    // A formula on a column the folder no longer sends is refused too, before the folder fails on it.
    const formula = structuredClone(plan);
    formula.output.columns.push({
      id: "c2",
      status: "confirmed",
      createdBy: "user",
      name: "gone",
      source: { kind: "formula", expression: "[cases.csv].[filed_on]" },
    });
    const missing = await browser.json(`/api/projects/${projectId}/runs`, "POST", {
      kind: "run",
      plan: formula,
    });
    expect(missing.status).toBe(409);
    expect(((await missing.json()) as { error: string }).error).toContain("filed_on");
    expect(await latest(browser, projectId)).toBeNull();
    await commands.cancel();
  });

  it("says when no folder is connected, and stores nothing", async () => {
    const { browser, projectId, datasets, commands } = await connected();
    await commands.cancel();
    await expect
      .poll(async () => {
        const folder = (await (
          await browser.fetch(`/api/projects/${projectId}/folder`)
        ).json()) as {
          connected: boolean;
        };
        return folder.connected;
      })
      .toBe(false);
    const response = await browser.json(`/api/projects/${projectId}/runs`, "POST", {
      kind: "estimate",
      plan: completePlan(datasets[0]?.id ?? ""),
    });
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: string }).error).toContain("run crosswalk");
    expect(await latest(browser, projectId)).toBeNull();
  });

  it("is only for the project's owner", async () => {
    const { projectId, datasets, commands } = await connected();
    const grace = new Browser(server);
    await grace.signUp("grace@example.com");
    const response = await grace.json(`/api/projects/${projectId}/runs`, "POST", {
      kind: "run",
      plan: completePlan(datasets[0]?.id ?? ""),
    });
    expect(response.status).toBe(404);
    expect((await grace.fetch(`/api/projects/${projectId}/runs/latest`)).status).toBe(404);
    await commands.cancel();
  });
});

describe("reports", () => {
  it("record the run's progress and result, and tell the canvas", async () => {
    const { browser, projectId, send, sessionId, commands, datasets } = await connected();
    const canvas = new EventReader(await browser.fetch(`/api/projects/${projectId}/events`));
    await canvas.until("ready");
    const plan = completePlan(datasets[0]?.id ?? "");
    const started = await browser.json(`/api/projects/${projectId}/runs`, "POST", {
      kind: "run",
      plan,
    });
    const { run } = (await started.json()) as { run: RunRecord };
    await canvas.until("runs");

    const result = {
      rows: 3,
      columns: 1,
      matches: [],
      rowsAfterRules: [],
      seconds: 0.4,
      outputPath: "crosswalk_out/2026-11-27-120000/output.csv",
    };
    const body = { runId: run.id, state: "succeeded", step: "", result, error: null };
    expect((await report(send, sessionId, { ...body, state: "exploded" })).status).toBe(400);
    expect((await report(send, sessionId, "nonsense")).status).toBe(400);
    expect((await report(send, sessionId, body)).status).toBe(200);
    await canvas.until("runs");
    // The plan the run was made from comes with it, so its figures are named from that plan.
    expect(await latest(browser, projectId)).toMatchObject({
      id: run.id,
      state: "succeeded",
      result,
      plan,
    });
    await canvas.cancel();
    await commands.cancel();
  });

  it("carry the run's progress while it goes, in counts only, and drop it once it finishes", async () => {
    const { browser, projectId, send, sessionId, commands, datasets } = await connected();
    const started = await browser.json(`/api/projects/${projectId}/runs`, "POST", {
      kind: "run",
      plan: completePlan(datasets[0]?.id ?? ""),
    });
    const { run } = (await started.json()) as { run: RunRecord };
    expect(await latest(browser, projectId)).toMatchObject({ progress: null });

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
    expect((await report(send, sessionId, body)).status).toBe(200);
    expect(await latest(browser, projectId)).toMatchObject({
      state: "running",
      step: "Match 1: joining firms.csv",
      progress,
    });

    // Anything but counts is refused, and so is a negative count.
    const worded = { ...progress, rows: "1,200" };
    expect((await report(send, sessionId, { ...body, progress: worded })).status).toBe(400);
    const negative = { ...progress, stepsDone: -1 };
    expect((await report(send, sessionId, { ...body, progress: negative })).status).toBe(400);
    // A command that does not tell its progress leaves it out.
    expect((await report(send, sessionId, { ...going, result: null, error: null })).status).toBe(
      200,
    );
    expect(await latest(browser, projectId)).toMatchObject({ progress: null });

    expect((await report(send, sessionId, body)).status).toBe(200);
    const stopped = { ...going, state: "failed", step: "", progress, result: null };
    const failed = { ...stopped, error: "Stopped in the terminal." };
    expect((await report(send, sessionId, failed)).status).toBe(200);
    expect(await latest(browser, projectId)).toMatchObject({
      state: "failed",
      error: "Stopped in the terminal.",
      progress: null,
    });
    await commands.cancel();
  });

  it("leave a finished run as it finished", async () => {
    const { browser, projectId, send, sessionId, commands, datasets } = await connected();
    const started = await browser.json(`/api/projects/${projectId}/runs`, "POST", {
      kind: "run",
      plan: completePlan(datasets[0]?.id ?? ""),
    });
    const { run } = (await started.json()) as { run: RunRecord };
    const failed = { runId: run.id, state: "failed", step: "", result: null, error: "Stopped." };
    expect((await report(send, sessionId, failed)).status).toBe(200);

    // A step report that was slow on the way arrives after the run finished.
    const late = { runId: run.id, state: "running", step: "Reading the files", result: null };
    expect((await report(send, sessionId, { ...late, error: null })).status).toBe(200);
    expect(await latest(browser, projectId)).toMatchObject({
      id: run.id,
      state: "failed",
      step: "",
      error: "Stopped.",
    });
    await commands.cancel();
  });

  it("are taken only from the command that owns the session, and only for its project's runs", async () => {
    const ada = await connected();
    const started = await ada.browser.json(`/api/projects/${ada.projectId}/runs`, "POST", {
      kind: "estimate",
      plan: completePlan(ada.datasets[0]?.id ?? ""),
    });
    const { run } = (await started.json()) as { run: RunRecord };
    const body = { runId: run.id, state: "failed", step: "", result: null, error: "No." };

    expect(
      (await ada.browser.json(`/api/folder-sessions/${ada.sessionId}/reports`, "POST", body))
        .status,
    ).toBe(403);
    const grace = await connected("grace@example.com");
    expect((await report(grace.send, ada.sessionId, body)).status).toBe(404);
    // Grace's own session cannot touch Ada's run either.
    expect((await report(grace.send, grace.sessionId, body)).status).toBe(200);
    expect(await latest(ada.browser, ada.projectId)).toMatchObject({ state: "estimating" });
    await ada.commands.cancel();
    await grace.commands.cancel();
  });
});
