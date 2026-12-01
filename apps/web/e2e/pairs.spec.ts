import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defaultRule, emptyPlan, type Plan } from "@crosswalk/contract";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { waitForOutput } from "./cli";
import { FakeAnthropic } from "./fake-anthropic";
import {
  expectNoAccessibilityViolations,
  openCanvas,
  SCREENS,
  savePlan,
  signUp,
  stopCommands,
} from "./helpers";

test.afterEach(stopCommands);

let fake: FakeAnthropic;
test.beforeAll(async () => {
  fake = await FakeAnthropic.start();
});
test.afterAll(async () => {
  await fake.close();
});

// The approved plan's sample pairs: seeded pairs a link or Bring over makes, opened on the
// person's computer before any run, with no AI and no key; only the file's name is sent.
const CASES = [
  "case_id,firm_id,filed",
  "C-1,F-1,2020-03-02",
  "C-2,F-2,2021-05-10",
  "C-3,F-3,2020-11-23",
  "C-4,F-4,2019-07-01",
  "C-5,F-1,2020-01-15",
  "",
].join("\n");
const FIRMS = [
  "firm_id,legacy_id,firm_name",
  "F-1,F-2,North",
  "F-2,F-1,South",
  "F-3,F-4,East",
  "F-4,F-3,West",
  "",
].join("\n");
/** Every cell of both files, none of which may pass through the server. */
const CELLS = [
  ...new Set(
    [CASES, FIRMS].flatMap((file) =>
      file
        .trim()
        .split("\n")
        .slice(1)
        .flatMap((line) => line.split(",")),
    ),
  ),
];

const by = { status: "confirmed", createdBy: "user" } as const;
const proposed = { status: "proposed", createdBy: "ai" } as const;

/** A proposed link from each case's firm_id to the firms' legacy_id, and a Bring over through it. */
function legacyPlan(cases: string, firms: string): Plan {
  const plan = emptyPlan();
  plan.links.push({
    id: "l1",
    ...proposed,
    number: 1,
    color: 0,
    left: { cardId: cases, columnId: "firm_id" },
    right: { cardId: firms, columnId: "legacy_id" },
    rule: defaultRule("exact"),
    note: "",
  });
  plan.cards.push({
    id: cases,
    ...by,
    name: null,
    origin: { kind: "dataset", datasetId: cases },
    steps: [
      {
        id: "k1",
        ...by,
        tool: "keep",
        rule: { kind: "where", expression: '[case_id] <> "C-5"' },
      },
      {
        id: "s1",
        ...proposed,
        tool: "bring_over",
        far: firms,
        columns: ["firm_name"],
        pairing: { kind: "columns", left: "firm_id", right: "firm_id", rule: defaultRule("exact") },
        multiple: "first",
        number: 2,
        color: 1,
        restored: [],
      },
      {
        id: "k2",
        ...by,
        tool: "keep",
        rule: { kind: "where", expression: '[case_id] <> "C-4"' },
      },
    ],
  });
  plan.cards.push({
    id: "every-firm",
    ...by,
    name: "Every firm",
    origin: {
      kind: "bring_over",
      from: { cardId: cases, afterStep: "k1" },
      far: firms,
      columns: ["firm_name"],
      pairing: { kind: "link", linkId: "l1" },
      multiple: "all",
      number: 3,
      color: 2,
      restored: [],
    },
    steps: [],
  });
  return plan;
}

/** The rows of a file of sample pairs, each by its headers. */
function rowsOf(path: string): Record<string, string>[] {
  const [head, ...lines] = readFileSync(path, "utf8").replace(/^﻿/, "").trim().split("\n");
  const headers = (head ?? "").split(",");
  return lines.map((line) =>
    Object.fromEntries(line.split(",").map((cell, at) => [headers[at], cell])),
  );
}

function cardOf(page: Page, name: string): Locator {
  return page.getByRole("article", { name: `Dataset ${name}` });
}

function row(page: Page, dataset: string, column: string): Locator {
  return cardOf(page, dataset)
    .locator("button[data-row]:not([disabled])")
    .filter({ hasText: new RegExp(`^(\\d+)?${column}`) })
    .first();
}

test("See sample pairs opens real pairs on the person's computer before any run", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // A new account has no AI key: sample pairs need none.
  await signUp(page);
  const opened = await openCanvas(page, "Firm panel", { "cases.csv": CASES, "firms.csv": FIRMS });
  const cases = opened.ids["cases.csv"] ?? "";
  const firms = opened.ids["firms.csv"] ?? "";
  const canvasFolder = join(opened.terminal.folder, "crosswalk", "firm-panel");
  const samples = join(canvasFolder, "sample-pairs");
  await savePlan(page, opened.sessionId, legacyPlan(cases, firms));
  const savedBefore = readFileSync(join(canvasFolder, "canvas.json"), "utf8");
  const asked: string[] = [];
  const answers: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/pairs")) {
      asked.push(request.postData() ?? "");
    }
  });
  page.on("response", async (response) => {
    if (response.url().endsWith("/pairs")) {
      answers.push(await response.text());
    }
  });

  // On the proposed link, which pairs cases.csv after all its steps (C-4 and C-5 kept out):
  // case C-1 is paired with South, where its firm is North.
  await page.getByRole("button", { name: /^Link 1:/ }).click();
  const panel = page.getByRole("dialog", { name: "Link 1" });
  await panel.getByRole("button", { name: "See sample pairs" }).click();
  const notice = panel.getByRole("status");
  await expect(notice).toContainText(
    /^Wrote 3 pairs, every pair there is, in cases-firms-\d+\.csv/,
  );
  const linkFile = (await notice.locator(".font-mono").textContent()) ?? "";
  await waitForOutput(
    opened.running.output,
    new RegExp(
      `Wrote 3 sample pairs of cases.csv and firms.csv in crosswalk/firm-panel/sample-pairs/${linkFile}`,
    ),
  );
  const linked = rowsOf(join(samples, linkFile));
  expect(
    linked.find((pair) => pair["cases.csv: case_id"] === "C-1")?.["firms.csv: firm_name"],
  ).toBe("South");
  // The pictures wait for the measured counts beside the button.
  await expect(panel.getByText("3", { exact: true }).first()).toBeVisible();
  await notice.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(SCREENS, "pairs-link-1440.png") });
  await expectNoAccessibilityViolations(page);
  await panel.getByRole("button", { name: "Done" }).click();
  await expect(panel).toHaveCount(0);

  // On the proposed Bring over step: its card as it stood just before it, after the first
  // Keep and before the second, so C-4 is still there.
  const step = cardOf(page, "cases.csv").getByRole("region", { name: "Steps of cases.csv" });
  await step.getByRole("button", { name: "See sample pairs" }).click();
  const said = step.getByRole("status");
  await expect(said).toContainText(/^Wrote 4 pairs in cases-firms-\d+(-\d+)?\.csv\.$/);
  const stepFile = (await said.locator(".font-mono").textContent()) ?? "";
  const stepped = rowsOf(join(samples, stepFile));
  expect(stepped.map((pair) => [pair["cases.csv: case_id"], pair["firms.csv: firm_name"]])).toEqual(
    [
      ["C-1", "North"],
      ["C-2", "South"],
      ["C-3", "East"],
      ["C-4", "West"],
    ],
  );
  await page.screenshot({ path: join(SCREENS, "pairs-step-1440.png") });

  // In the Bring over dialog, before the Bring over is made.
  await page.keyboard.press("b");
  await row(page, "firms.csv", "firm_name").click();
  await row(page, "cases.csv", "case_id").click();
  const bring = page.getByRole("dialog", { name: "Bring over from firms.csv onto cases.csv" });
  await bring.getByLabel("Through a link already drawn").check();
  await bring.getByRole("button", { name: "See sample pairs" }).click();
  const brought = bring.getByRole("status").last();
  await expect(brought).toContainText(
    /^Wrote 3 pairs, every pair there is, in cases-firms-\d+(-\d+)?\.csv/,
  );
  await expect(bring.getByText("3", { exact: true }).first()).toBeVisible();
  const bringFile = (await brought.locator(".font-mono").textContent()) ?? "";
  // The dialog pairs cases.csv as it stands after all its steps, through the link.
  expect(
    rowsOf(join(samples, bringFile)).map((pair) => [
      pair["cases.csv: case_id"],
      pair["firms.csv: firm_name"],
    ]),
  ).toEqual([
    ["C-1", "South"],
    ["C-2", "North"],
    ["C-3", "West"],
  ]);
  await brought.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(SCREENS, "pairs-bring-1440.png") });
  await expectNoAccessibilityViolations(page);
  // Pairs drawn for one pairing are not shown once the pairing changes.
  await bring.getByLabel("Exactly").check();
  await bring.getByLabel("Key in cases.csv").selectOption({ label: "firm_id" });
  await bring.getByLabel("Key in firms.csv").selectOption({ label: "firm_id" });
  await bring.getByRole("button", { name: "See sample pairs" }).click();
  await expect(bring.getByText(/^Wrote 3 pairs, /)).toBeVisible();
  await bring.getByLabel("Key in firms.csv").selectOption({ label: "legacy_id" });
  await expect(bring.getByText(/^Wrote \d+ pairs?, /)).toHaveCount(0);
  await bring.getByRole("button", { name: "Cancel" }).click();

  // On the card a Bring over made from cases.csv after its first Keep, through the link.
  const made = page.getByRole("region", { name: "How Every firm pairs its rows" });
  await made.getByRole("button", { name: "See sample pairs" }).click();
  const madeSaid = made.getByRole("status");
  await expect(madeSaid).toContainText(/^Wrote 4 pairs in cases-firms-\d+(-\d+)?\.csv\.$/);
  const madeFile = (await madeSaid.locator(".font-mono").textContent()) ?? "";
  expect(
    rowsOf(join(samples, madeFile)).map((pair) => [
      pair["cases.csv: case_id"],
      pair["firms.csv: firm_name"],
    ]),
  ).toEqual([
    ["C-1", "South"],
    ["C-2", "North"],
    ["C-3", "West"],
    ["C-4", "East"],
  ]);
  await made.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(SCREENS, "pairs-made-card-1440.png") });

  // Beside the plan on screen, the browser sent only which pairing to draw, and the command's
  // answers, which the server passes back as they are, held only the file's name and counts.
  expect(asked.length).toBe(5);
  expect(answers.length).toBe(5);
  const requests = asked.map((body) => {
    const { plan: _plan, ...request } = JSON.parse(body) as { plan: Plan };
    return JSON.stringify(request);
  });
  for (const text of [...requests, ...answers]) {
    for (const cell of CELLS) {
      expect(text).not.toContain(cell);
    }
  }
  // No AI step was asked, on an account with no key.
  expect(fake.requests).toHaveLength(0);
  // Looking never changes the plan, and writes no run.
  expect(readFileSync(join(canvasFolder, "canvas.json"), "utf8")).toBe(savedBefore);
  expect(readdirSync(canvasFolder)).not.toContain("runs");
  expect(readdirSync(samples)).toHaveLength(5);
});
