import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { emptyPlan, type Plan, type StoredPlan } from "@crosswalk/contract";
import type { RunRecord, RunResult, SessionView } from "@crosswalk/contract/folder";
import { expect, type Page, test } from "@playwright/test";
import { addOutputColumns, addOutputFile, addStep } from "../src/lib/plan-edit";

const SESSION = "offline-session";
/** Where the pictures a person reviews are saved. */
const SCREENS = join(import.meta.dirname, "..", "test-results", "offline-screens");
const NOW = "2026-11-30T12:00:00.000Z";

/** Copy that names an AI, as a person reads it on a page. */
const AI_WORDS = /\bAI\b|Anthropic|Claude|TypeSafe|System (?:1|One)|\bchat\b/i;

const PROFILE = { nullRate: 0, distinctCount: 3, uniqueRate: 1, shape: "6 digits" };
const CANVAS_DATASETS = [
  {
    id: "cases",
    key: "cases.csv",
    name: "cases.csv",
    path: "cases.csv",
    sheet: null,
    format: "csv" as const,
    rowCount: 120,
    profiledRows: 120,
    columns: [
      { name: "case_id", type: "text" as const, ...PROFILE },
      { name: "gvkey", type: "text" as const, ...PROFILE },
      { name: "firm_name", type: "text" as const, ...PROFILE },
    ],
    x: 40,
    y: 40,
    confidential: false,
    updatedAt: NOW,
  },
  {
    id: "firms",
    key: "firms.csv",
    name: "firms.csv",
    path: "firms.csv",
    sheet: null,
    format: "csv" as const,
    rowCount: 80,
    profiledRows: 80,
    columns: [
      { name: "gvkey", type: "text" as const, ...PROFILE },
      { name: "name", type: "text" as const, ...PROFILE },
    ],
    x: 420,
    y: 40,
    confidential: false,
    updatedAt: NOW,
  },
];
const PLAN_DATASETS = CANVAS_DATASETS.map((dataset) => ({
  id: dataset.id,
  name: dataset.name,
  columns: dataset.columns.map((column) => column.name),
}));

function view(stage: SessionView["stage"]): SessionView {
  return {
    id: SESSION,
    folderName: "cases-2026",
    connected: true,
    stage,
    canvas:
      stage === "canvas"
        ? {
            name: "Cases and firms",
            createdAt: NOW,
            updatedAt: NOW,
            datasets: CANVAS_DATASETS,
            cardPositions: {},
          }
        : null,
    scan: {
      datasets:
        stage === "canvas"
          ? []
          : CANVAS_DATASETS.map(({ id: _id, x: _x, y: _y, confidential: _c, ...card }) => card),
      notRead: [],
      newKeys: [],
      changedKeys: [],
      missingKeys: [],
    },
    suggestedName: "cases-2026",
    takenNames: [],
    incompleteRun: null,
  };
}

/** A plan that trims a key and writes one file from the cases card. */
function rulesPlan(): Plan {
  const trim = {
    restored: [] as string[],
    tool: "clean" as const,
    column: "gvkey",
    ops: {
      trim: true,
      case: null,
      padZerosTo: null,
      stripPunctuation: false,
      stripLegalSuffixes: false,
      standardizeNames: false,
      parseDate: null,
      takeYear: false,
      rename: null,
    },
  };
  const step = addStep(emptyPlan(), "cases", trim);
  const file = addOutputFile(step.plan);
  return addOutputColumns(file.plan, PLAN_DATASETS, file.id, "cases", ["case_id", "gvkey"]).plan;
}

/** The same plan with a step that asks a model, which the offline page can open but not run. */
function onlineOnlyPlan(): Plan {
  const step = addStep(rulesPlan(), "cases", {
    tool: "classify",
    name: "kind",
    categories: ["civil", "criminal"],
    allowUnsure: true,
    allowOther: false,
    columns: ["case_id"],
    note: "",
    keepDecisions: "run_folder",
    promptVersion: "1",
  });
  return step.plan;
}

function estimateResult(): RunResult {
  return {
    files: [
      {
        outputId: "file",
        fileName: "output",
        format: "csv",
        cardId: "cases",
        rows: 120,
        columns: 2,
        path: null,
      },
    ],
    bringOvers: [],
    decisions: [],
    aiMatches: [],
    aiSteps: [],
    audits: [],
    rowsAfter: [],
    seconds: 0.4,
    folder: null,
  } as RunResult;
}

interface Canvas {
  /** Every request the page made to a canvas address, as "METHOD path". */
  requests: string[];
}

/** Answers the canvas's addresses the way the command's page server will, from a plan held here. */
async function openCanvas(page: Page, stage: SessionView["stage"], plan: Plan): Promise<Canvas> {
  const canvas: Canvas = { requests: [] };
  let stored: StoredPlan = { plan, revision: 1, updatedAt: NOW };
  let latest: RunRecord | null = null;
  const json = (body: unknown, status = 200) => ({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(`/api/sessions/${SESSION}`, "") || "/";
    canvas.requests.push(`${request.method()} ${new URL(request.url()).pathname}`);
    const method = request.method();
    if (path === "/events") {
      return route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: "retry: 600000\nevent: ready\ndata: {}\n\n",
      });
    }
    if (path === "/" && method === "GET") {
      return route.fulfill(json(view(stage)));
    }
    if (path === "/plan" && method === "GET") {
      return route.fulfill(json(stored));
    }
    if (path === "/plan" && method === "PUT") {
      const body = request.postDataJSON() as { plan: Plan };
      stored = { plan: body.plan, revision: stored.revision + 1, updatedAt: NOW };
      return route.fulfill(json(stored));
    }
    if (path === "/runs/latest") {
      return route.fulfill(json({ run: latest }));
    }
    if (path === "/runs" && method === "POST") {
      const body = request.postDataJSON() as { kind: RunRecord["kind"]; plan: Plan };
      latest = {
        id: `run-${canvas.requests.length}`,
        kind: body.kind,
        state: body.kind === "estimate" ? "estimated" : "succeeded",
        step: "",
        progress: null,
        result: {
          ...estimateResult(),
          folder: body.kind === "run" ? "runs/2026-11-30-120000" : null,
        },
        error: null,
        plan: body.plan,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      return route.fulfill(json({ run: latest }));
    }
    if (path === "/approve" && method === "POST") {
      return route.fulfill(json({}));
    }
    return route.fulfill(json({ error: "Not found." }, 404));
  });
  await page.goto(`/canvas/?session=${SESSION}`);
  return canvas;
}

async function expectNoAiWords(page: Page): Promise<void> {
  // biome-ignore lint/performance/useDomNodeTextContent: the words a person sees are the rendered ones
  const text = await page.locator("body").innerText();
  expect(text.match(AI_WORDS)).toBeNull();
  // Labels a screen reader reads count as copy too.
  const labels = await page
    .locator("[aria-label], [title], [placeholder]")
    .evaluateAll((nodes) =>
      nodes.flatMap((node) =>
        ["aria-label", "title", "placeholder"].flatMap((name) => node.getAttribute(name) ?? []),
      ),
    );
  expect(labels.filter((label) => AI_WORDS.test(label))).toEqual([]);
}

test.beforeAll(() => mkdirSync(SCREENS, { recursive: true }));

test.describe("the offline page", () => {
  test("a new canvas is named and put on the canvas with no mention of sending or AI", async ({
    page,
  }) => {
    await openCanvas(page, "approve", emptyPlan());
    await expect(page.getByRole("heading", { name: "Name the canvas", level: 1 })).toBeVisible();
    await expect(page.getByRole("button", { name: "Put on the canvas" })).toBeEnabled();
    await expect(page.getByRole("button", { name: "Send", exact: true })).toHaveCount(0);
    await expect(page.getByText("Offline", { exact: true })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Account" })).toHaveCount(0);
    await expectNoAiWords(page);
    await page.screenshot({ path: join(SCREENS, "approve.png") });
  });

  test("the canvas has every rule-based tool and no chat, Classify, Extract or account link", async ({
    page,
  }) => {
    const canvas = await openCanvas(page, "canvas", rulesPlan());
    await expect(page.getByRole("heading", { name: "Cases and firms", level: 1 })).toBeVisible();
    const toolbar = page.getByRole("toolbar");
    for (const name of [
      "Move",
      "Link",
      "Bring over",
      "Clean",
      "Formula",
      "Keep",
      "Dedupe",
      "Sample",
      "Split",
      "Count",
      "Spread over years",
      "Stack",
      "Confidential",
      "Output",
    ]) {
      await expect(toolbar.getByRole("button", { name })).toBeVisible();
    }
    await expect(toolbar.getByRole("button", { name: "Classify" })).toHaveCount(0);
    await expect(toolbar.getByRole("button", { name: "Extract" })).toHaveCount(0);
    await expect(page.getByRole("complementary", { name: /chat/i })).toHaveCount(0);
    await expect(page.getByText("Offline", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "AI keys" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Canvases" })).toHaveCount(0);
    await expectNoAiWords(page);
    await page.screenshot({ path: join(SCREENS, "canvas.png") });
    // Nothing the page asked for is an account, key, model or chat address.
    expect(
      canvas.requests.filter((request) => /\/api\/(me|auth|ai-|devices)|\/chat/.test(request)),
    ).toEqual([]);
  });

  test("Run estimates and writes the files, and the estimate and the result name no AI", async ({
    page,
  }) => {
    await openCanvas(page, "canvas", rulesPlan());
    const run = page.getByRole("button", { name: "Run", exact: true });
    await expect(run).toBeEnabled();
    await run.click();
    await expect(page.getByRole("heading", { name: "The estimate" })).toBeVisible();
    await expect(page.getByText(/No cell value leaves this computer/)).toBeVisible();
    await expectNoAiWords(page);
    await page.screenshot({ path: join(SCREENS, "estimate.png") });
    await page.getByRole("button", { name: "Write the files" }).click();
    await expect(page.getByRole("heading", { name: "The files are written" })).toBeVisible();
    await expectNoAiWords(page);
    await page.screenshot({ path: join(SCREENS, "written.png") });
  });

  test("the tool panels a rules plan opens name no AI", async ({ page }) => {
    await openCanvas(page, "canvas", rulesPlan());
    const toolbar = page.getByRole("toolbar");
    for (const name of [
      "Link",
      "Clean",
      "Formula",
      "Keep",
      "Dedupe",
      "Sample",
      "Count",
      "Confidential",
      "Output",
    ]) {
      await toolbar.getByRole("button", { name }).click();
      await expectNoAiWords(page);
    }
  });

  test("a canvas with a step that runs only online opens, marks the step, and Run waits", async ({
    page,
  }) => {
    await openCanvas(page, "canvas", onlineOnlyPlan());
    await expect(page.getByRole("heading", { name: "Cases and firms", level: 1 })).toBeVisible();
    await expect(page.getByText("Online only", { exact: true }).first()).toBeVisible();
    await expect(page.getByRole("list", { name: "Steps that run only online" })).toBeVisible();
    const run = page.getByRole("button", { name: "Run", exact: true });
    await expect(run).toBeDisabled();
    await expect(page.getByText(/Run waits: a step runs only online/)).toBeVisible();
    await expectNoAiWords(page);
    await page.screenshot({ path: join(SCREENS, "online-only.png") });
  });

  test("removing the online-only step lets Run go again", async ({ page }) => {
    await openCanvas(page, "canvas", onlineOnlyPlan());
    const run = page.getByRole("button", { name: "Run", exact: true });
    await expect(run).toBeDisabled();
    await page.getByRole("button", { name: /^Remove step 2: / }).click();
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(run).toBeEnabled();
    await expect(page.getByText("Online only", { exact: true })).toHaveCount(0);
  });

  test("a page with no canvas in its address, and an unknown page, name no AI or account", async ({
    page,
  }) => {
    await page.goto("/canvas/");
    await expect(
      page.getByRole("heading", { name: "This link has no canvas in it" }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Go to your canvases" })).toHaveCount(0);
    await expectNoAiWords(page);
    for (const address of ["/", "/account/", "/login/", "/canvases/", "/signup/"]) {
      const response = await page.goto(address);
      if (address === "/") {
        expect(response?.status()).toBe(200);
      } else {
        expect(response?.status()).toBe(404);
      }
      await expectNoAiWords(page);
    }
  });
});
