import { readdirSync, readFileSync } from "node:fs";
import { createServer, request as forward } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import {
  DEFAULT_AI_MATCH,
  DEFAULT_FUZZY,
  DEFAULT_NAME_MATCH,
  defaultRule,
  emptyPlan,
  type Plan,
} from "@crosswalk/contract";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { FAKE_ANTHROPIC_PORT, SERVER_URL } from "../playwright.config";
import { waitForOutput } from "./cli";
import { FakeAnthropic } from "./fake-anthropic";
import { FakeTypeSafe } from "./fake-typesafe";
import {
  expectNoAccessibilityViolations,
  openCanvas,
  SCREENS,
  savePlan,
  signUp,
  stopCommands,
} from "./helpers";

test.afterEach(stopCommands);

// Stand-ins for both AI providers, which the command is pointed at: a draw must ask neither.
let claude: FakeAnthropic;
let typesafe: FakeTypeSafe;
const before = {
  anthropic: process.env.CROSSWALK_ANTHROPIC_URL,
  typesafe: process.env.CROSSWALK_TYPESAFE_URL,
};
test.beforeAll(async () => {
  claude = await FakeAnthropic.start();
  typesafe = await FakeTypeSafe.start();
  process.env.CROSSWALK_ANTHROPIC_URL = `http://127.0.0.1:${FAKE_ANTHROPIC_PORT}`;
  process.env.CROSSWALK_TYPESAFE_URL = FakeTypeSafe.url;
});
test.afterAll(async () => {
  await claude.close();
  await typesafe.close();
  for (const [name, value] of [
    ["CROSSWALK_ANTHROPIC_URL", before.anthropic],
    ["CROSSWALK_TYPESAFE_URL", before.typesafe],
  ] as const) {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
});

/**
 * Passes the command's requests on to the server as they are, and keeps what the
 * command answered each sample pairs request with.
 */
async function recorder(): Promise<{ url: string; replies: string[]; close: () => void }> {
  const replies: string[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks);
      if (request.method === "POST" && /\/pairs\/[^/]+$/.test(request.url ?? "")) {
        replies.push(body.toString("utf8"));
      }
      const target = new URL(request.url ?? "/", SERVER_URL);
      const out = forward(
        target,
        { method: request.method, headers: { ...request.headers, host: target.host } },
        (answer) => {
          response.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(response);
        },
      );
      out.on("error", () => response.destroy());
      out.end(body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    replies,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

// The approved plan's sample pairs: seeded pairs a link or Bring over makes, opened on the
// person's computer before any run, with no AI and no key; only the file's name is sent.
const CASES = [
  "case_id,firm_id,filed,country",
  "C-1,F-1,2020-03-02,US",
  "C-2,F-2,2021-05-10,US",
  "C-3,F-3,2020-11-23,US",
  "C-4,F-4,2019-07-01,US",
  "C-5,F-1,2020-01-15,US",
  "",
].join("\n");
// Every firm is in the US too, so pairing by country makes more pairs than are drawn.
const FIRMS = [
  "firm_id,legacy_id,firm_name,country",
  "F-1,F-2,North,US",
  "F-2,F-1,South,US",
  "F-3,F-4,East,US",
  "F-4,F-3,West,US",
  "F-5,F-9,Fifth,US",
  "F-6,F-9,Sixth,US",
  "F-7,F-9,Seventh,US",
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
  // An accepted name match of the countries, whose fuzzy step hands its candidates to an AI step.
  plan.links.push({
    id: "l2",
    ...by,
    number: 4,
    color: 3,
    left: { cardId: cases, columnId: "country" },
    right: { cardId: firms, columnId: "country" },
    rule: {
      ...defaultRule("name_match"),
      nameMatch: {
        ...DEFAULT_NAME_MATCH,
        depth: { fuzzy: { ...DEFAULT_FUZZY, matchAt: null }, ai: DEFAULT_AI_MATCH },
      },
    },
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
  const recorded = await recorder();
  const opened = await openCanvas(
    page,
    "Firm panel",
    { "cases.csv": CASES, "firms.csv": FIRMS },
    recorded.url,
  );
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

  // On the accepted link, a name match whose fuzzy step hands its candidates to an AI step:
  // the three cases left pair with all seven firms by country, 21 pairs, of which the
  // button draws 20 different ones by the rules alone, with no key and no AI step asked.
  await page.getByRole("button", { name: /^Link 4:/ }).click();
  const named = page.getByRole("dialog", { name: "Link 4" });
  await named.getByRole("button", { name: "See sample pairs" }).click();
  const namedSaid = named.getByRole("status").last();
  await expect(namedSaid).toContainText(/^Wrote 20 pairs, of 21, in cases-firms-\d+(-\d+)?\.csv/);
  const namedFile = (await namedSaid.locator(".font-mono").textContent()) ?? "";
  const drawn = rowsOf(join(samples, namedFile));
  expect(drawn).toHaveLength(20);
  expect(
    new Set(drawn.map((pair) => `${pair["Row in cases.csv"]}-${pair["Row in firms.csv"]}`)).size,
  ).toBe(20);
  expect(new Set(drawn.map((pair) => pair.Partners))).toEqual(new Set(["7"]));
  await named.getByRole("button", { name: "Done" }).click();
  await expect(named).toHaveCount(0);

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
  await bring.getByLabel("Link 1", { exact: true }).check();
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

  // The browser sent the plan on screen and which pairing to draw. The command answered
  // each with the file's name and counts, which the server passed back as they were.
  expect(asked).toHaveLength(6);
  const requests = asked.map((body) => {
    const { plan: sent, ...request } = JSON.parse(body) as { plan: Plan };
    expect(sent).toEqual(legacyPlan(cases, firms));
    return JSON.stringify(request);
  });
  expect(recorded.replies).toHaveLength(6);
  expect(answers.map((text) => JSON.parse(text))).toEqual(
    recorded.replies.map((text) => ({ answer: JSON.parse(text) })),
  );
  for (const text of [...requests, ...recorded.replies, ...answers]) {
    for (const cell of CELLS) {
      expect(text).not.toContain(cell);
    }
  }
  recorded.close();
  // No AI step was asked, on an account with no key.
  expect(claude.requests).toHaveLength(0);
  expect(typesafe.requests).toHaveLength(0);
  // Looking never changes the plan, and writes no run.
  expect(readFileSync(join(canvasFolder, "canvas.json"), "utf8")).toBe(savedBefore);
  expect(readdirSync(canvasFolder)).not.toContain("runs");
  expect(readdirSync(samples)).toHaveLength(6);
});
