import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { createServer, request as forward } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { tmpdir } from "node:os";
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
import { FakeOpenRouter } from "./fake-openrouter";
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
let openrouter: FakeOpenRouter;
const before = {
  anthropic: process.env.CROSSWALK_ANTHROPIC_URL,
  openrouter: process.env.CROSSWALK_OPENROUTER_URL,
};
test.beforeAll(async () => {
  claude = await FakeAnthropic.start();
  openrouter = await FakeOpenRouter.start();
  process.env.CROSSWALK_ANTHROPIC_URL = `http://127.0.0.1:${FAKE_ANTHROPIC_PORT}`;
  process.env.CROSSWALK_OPENROUTER_URL = FakeOpenRouter.url;
});
test.afterAll(async () => {
  await claude.close();
  await openrouter.close();
  for (const [name, value] of [
    ["CROSSWALK_ANTHROPIC_URL", before.anthropic],
    ["CROSSWALK_OPENROUTER_URL", before.openrouter],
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
  // The command's socket is passed through as it is: nothing on it comes from the command.
  server.on("upgrade", (request, socket, head) => {
    const target = new URL(SERVER_URL);
    const upstream = connect(Number(target.port), target.hostname, () => {
      const headers = Object.entries({ ...request.headers, host: target.host }).map(
        ([name, value]) => `${name}: ${String(value)}`,
      );
      upstream.write(
        `${request.method} ${request.url} HTTP/1.1\r\n${headers.join("\r\n")}\r\n\r\n`,
      );
      upstream.write(head);
      socket.pipe(upstream);
      upstream.pipe(socket);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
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
// C-6's country is spelled a little differently, so a name match leaves it to the AI step.
const CASES = [
  "case_id,firm_id,filed,country",
  "C-1,F-1,2020-03-02,United States",
  "C-2,F-2,2021-05-10,United States",
  "C-3,F-3,2020-11-23,United States",
  "C-4,F-4,2019-07-01,United States",
  "C-5,F-1,2020-01-15,United States",
  "C-6,F-8,2022-02-14,United Statess",
  "",
].join("\n");
// Every firm is in the United States too, so pairing by country makes more pairs than are
// drawn; the seventh firm's name begins like a spreadsheet formula.
const FIRMS = [
  "firm_id,legacy_id,firm_name,country",
  "F-1,F-2,North,United States",
  "F-2,F-1,South,United States",
  "F-3,F-4,East,United States",
  "F-4,F-3,West,United States",
  "F-5,F-9,Fifth,United States",
  "F-6,F-9,Sixth,United States",
  "F-7,F-9,=1+2,United States",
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

/**
 * Stand-ins for the desktop's openers, first on the command's path and its browser: the
 * default opener (xdg-open, or open), and a known text editor (found through xdg-mime and
 * started with gio launch, or with open -a on a Mac) unless `editor` is false. Each notes
 * what it is asked to open, one a line, as `default <path>`, `text <editor> <path>`, or, on
 * a Mac with no editor, `failed text TextEdit <path>` for a text launch that was attempted
 * and refused (an attempt, not an opening), and opens nothing, so they cannot show that an
 * app then shows the file.
 */
function standInOpeners(editor = true): {
  env: Record<string, string>;
  textLine: (path: string) => string;
  failedLine: (path: string) => string;
  opened: () => string[];
} {
  const home = mkdtempSync(join(tmpdir(), "crosswalk-opener-"));
  const bin = join(home, "bin");
  const applications = join(home, "share", "applications");
  mkdirSync(bin);
  mkdirSync(applications, { recursive: true });
  const log = join(home, "opened.log");
  writeFileSync(log, "");
  const entry = join(applications, "org.gnome.TextEditor.desktop");
  if (editor) {
    writeFileSync(entry, "[Desktop Entry]\nType=Application\nName=Text\nExec=editor %f\n");
  }
  // Without a text editor, a Mac's `open -a TextEdit` fails, as it does when the app is missing.
  const text = editor
    ? `printf 'text %s %s\\n' "$2" "$3" >> '${log}'`
    : `printf 'failed text %s %s\\n' "$2" "$3" >> '${log}'; exit 1`;
  const open = `if [ "$1" = -a ]; then ${text}; else printf 'default %s\\n' "$1" >> '${log}'; fi`;
  const scripts = {
    "xdg-open": open,
    open,
    "xdg-mime": "echo org.gnome.TextEditor.desktop",
    gio: `[ "$1" = launch ] && printf 'text %s %s\\n' "$2" "$3" >> '${log}'`,
  };
  for (const [name, script] of Object.entries(scripts)) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const onMac = process.platform === "darwin";
  return {
    env: {
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      BROWSER: join(bin, "xdg-open"),
      XDG_DATA_HOME: join(home, "share"),
      XDG_DATA_DIRS: join(home, "none"),
    },
    // Linux names the editor's desktop entry; a Mac names the app.
    textLine: (path) => `text ${onMac ? "TextEdit" : entry} ${path}`,
    // A Mac's TextEdit is asked and fails; Linux finds no desktop entry, so nothing is asked.
    failedLine: (path) => `failed text TextEdit ${path}`,
    opened: () => readFileSync(log, "utf8").split("\n").filter(Boolean),
  };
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
  // The command starts as a person starts it, opening files with the desktop's openers.
  const opener = standInOpeners();
  const opened = await openCanvas(
    page,
    "Firm panel",
    { "cases.csv": CASES, "firms.csv": FIRMS },
    recorded.url,
    opener.env,
  );
  const cases = opened.ids["cases.csv"] ?? "";
  const firms = opened.ids["firms.csv"] ?? "";
  const canvasFolder = join(opened.terminal.folder, "crosswalk", "firm-panel");
  const samples = join(canvasFolder, "sample-pairs");
  await savePlan(page, opened.sessionId, legacyPlan(cases, firms));
  const saved = () => readFileSync(join(canvasFolder, "canvas.json"), "utf8");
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
  const savedPlans: Plan[] = [];
  const files: string[] = [];
  /**
   * Presses See sample pairs, waits for what it says, and gives the file it names. Looking
   * never changes the plan: the saved canvas is the same after the draw as before it.
   */
  async function draw(place: Locator, said: Locator, result: RegExp): Promise<string> {
    const before = saved();
    savedPlans.push((JSON.parse(before) as { plan: Plan }).plan);
    await place.getByRole("button", { name: "See sample pairs" }).click();
    await expect(said).toContainText(result);
    expect(saved()).toBe(before);
    const file = (await said.locator(".font-mono").textContent()) ?? "";
    files.push(file);
    return file;
  }
  const casesAndFirms = (file: string) =>
    rowsOf(join(samples, file)).map((pair) => [
      pair["cases.csv: case_id"],
      pair["firms.csv: firm_name"],
    ]);

  // On the proposed link, which pairs cases.csv after all its steps (C-4 and C-5 kept out):
  // case C-1 is paired with South, where its firm is North.
  await page.getByRole("button", { name: /^Link 1:/ }).click();
  const panel = page.getByRole("dialog", { name: "Link 1" });
  const notice = panel.getByRole("status");
  const linkFile = await draw(
    panel,
    notice,
    /^Opened 3 pairs, every pair there is, in cases-firms-\d+\.csv on your computer\.$/,
  );
  await waitForOutput(
    opened.running.output,
    new RegExp(
      `Opened 3 sample pairs of cases.csv and firms.csv in crosswalk/firm-panel/sample-pairs/${linkFile}`,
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
  // the cases C-1 to C-3 pair with all seven firms by country, 21 pairs, of which the button
  // draws 20 different ones by the rules alone. C-6, whose country the fuzzy step finds
  // close, is left for an AI step that is not asked, with no key. A firm's name begins like
  // a spreadsheet formula, so the pairs open as text in a text editor, every value as written.
  await page.getByRole("button", { name: /^Link 4:/ }).click();
  const named = page.getByRole("dialog", { name: "Link 4" });
  const namedFile = await draw(
    named,
    named.getByRole("status").last(),
    /^Opened 20 pairs, of 21, in cases-firms-\d+(-\d+)?\.txt in a text editor on your computer\. It is text, since some cells begin like a spreadsheet formula, so every value stays as written\.$/,
  );
  await waitForOutput(
    opened.running.output,
    new RegExp(
      `Opened 20 sample pairs of cases.csv and firms.csv in crosswalk/firm-panel/sample-pairs/${namedFile}, as text, since some cells begin like a spreadsheet formula`,
    ),
  );
  const drawn = rowsOf(join(samples, namedFile));
  expect(drawn).toHaveLength(20);
  expect(
    new Set(drawn.map((pair) => `${pair["Row in cases.csv"]}-${pair["Row in firms.csv"]}`)).size,
  ).toBe(20);
  expect(new Set(drawn.map((pair) => pair.Partners))).toEqual(new Set(["7"]));
  expect(new Set(drawn.map((pair) => pair["cases.csv: case_id"]))).toEqual(
    new Set(["C-1", "C-2", "C-3"]),
  );
  expect(drawn.map((pair) => pair["firms.csv: firm_name"])).toContain("=1+2");
  await named.getByRole("button", { name: "Done" }).click();
  await expect(named).toHaveCount(0);

  // On the proposed Bring over step: its card as it stood just before it, after the first
  // Keep and before the second, so C-4 is still there.
  const steps = cardOf(page, "cases.csv").getByRole("region", { name: "Steps of cases.csv" });
  const stepSaid = /^Opened 4 pairs in cases-firms-\d+(-\d+)?\.csv\.$/;
  const atStep = [
    ["C-1", "North"],
    ["C-2", "South"],
    ["C-3", "East"],
    ["C-4", "West"],
  ];
  const stepFile = await draw(steps, steps.getByRole("status"), stepSaid);
  expect(casesAndFirms(stepFile)).toEqual(atStep);
  await page.screenshot({ path: join(SCREENS, "pairs-step-1440.png") });

  // In the Bring over dialog, before the Bring over is made.
  await page.keyboard.press("b");
  await row(page, "firms.csv", "firm_name").click();
  await row(page, "cases.csv", "case_id").click();
  const bring = page.getByRole("dialog", { name: "Bring over from firms.csv onto cases.csv" });
  await bring.getByLabel("Through a link already drawn").check();
  await bring.getByLabel("Link 1", { exact: true }).check();
  const brought = bring.getByRole("status").last();
  const bringFile = await draw(
    bring,
    brought,
    /^Opened 3 pairs, every pair there is, in cases-firms-\d+(-\d+)?\.csv/,
  );
  await expect(bring.getByText("3", { exact: true }).first()).toBeVisible();
  // The dialog pairs cases.csv as it stands after all its steps, through the link.
  expect(casesAndFirms(bringFile)).toEqual([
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
  await draw(bring, brought, /^Opened 3 pairs, /);
  await bring.getByLabel("Key in firms.csv").selectOption({ label: "legacy_id" });
  await expect(bring.getByText(/^Opened \d+ pairs?, /)).toHaveCount(0);
  await bring.getByRole("button", { name: "Cancel" }).click();

  // On the card a Bring over made from cases.csv after its first Keep, through the link.
  const made = page.getByRole("region", { name: "How Every firm pairs its rows" });
  const madeFile = await draw(
    made,
    made.getByRole("status"),
    /^Opened 4 pairs in cases-firms-\d+(-\d+)?\.csv\.$/,
  );
  expect(casesAndFirms(madeFile)).toEqual([
    ["C-1", "South"],
    ["C-2", "North"],
    ["C-3", "West"],
    ["C-4", "East"],
  ]);
  await made.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(SCREENS, "pairs-made-card-1440.png") });

  // Once the Bring over step is accepted, it pairs the same rows as when it was proposed.
  const proposedPlan = saved();
  await steps.getByRole("button", { name: /^Accept step 2:/ }).click();
  await expect.poll(saved).not.toBe(proposedPlan);
  const acceptedFile = await draw(steps, steps.getByRole("status"), stepSaid);
  expect(casesAndFirms(acceptedFile)).toEqual(atStep);
  expect(savedPlans.at(-1)?.cards[0]?.steps[1]?.status).toBe("confirmed");

  // The browser sent the plan on screen, as saved, and which pairing to draw. The command
  // answered each with the file's name and counts, which the server passed back as they were.
  expect(asked).toHaveLength(7);
  const requests = asked.map((body, at) => {
    const { plan: sent, ...request } = JSON.parse(body) as { plan: Plan };
    expect(sent).toEqual(savedPlans[at]);
    return JSON.stringify(request);
  });
  expect(savedPlans.slice(0, 6)).toEqual(Array(6).fill(legacyPlan(cases, firms)));
  expect(recorded.replies).toHaveLength(7);
  expect(answers.map((text) => JSON.parse(text))).toEqual(
    recorded.replies.map((text) => ({ answer: JSON.parse(text) })),
  );
  for (const text of [...requests, ...recorded.replies, ...answers]) {
    for (const cell of CELLS) {
      expect(text).not.toContain(cell);
    }
  }
  recorded.close();
  // Each file was opened exactly as it was written: the text sample in the text editor,
  // chosen by name, and the others with the default opener.
  const folder = realpathSync(samples);
  expect(opener.opened().filter((line) => line.includes(folder))).toEqual(
    files.map((file) =>
      file.endsWith(".txt") ? opener.textLine(join(folder, file)) : `default ${join(folder, file)}`,
    ),
  );
  expect(files.filter((file) => file.endsWith(".txt"))).toEqual([namedFile]);
  // Neither AI provider was reached at all, on an account with no key.
  expect(claude.arrived).toEqual([]);
  expect(openrouter.arrived).toEqual([]);
  // Looking writes no run, and keeps every file it wrote.
  expect(readdirSync(canvasFolder)).not.toContain("runs");
  expect(readdirSync(samples).sort()).toEqual([...files].sort());
});

test("A sample opened as text with no known text editor stays saved, and the step says so", async ({
  page,
}) => {
  // The captain's choice: keep exact values and open risky samples as text; where no known
  // text editor can open one, it is never given to another app, and stays in the folder.
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUp(page);
  const opener = standInOpeners(false);
  const opened = await openCanvas(
    page,
    "Formula panel",
    {
      "cases.csv": "case_id,firm_id\nC-1,F-1\nC-2,F-2\n",
      "firms.csv": "firm_id,firm_name\nF-1,=1+2\nF-2,South\n",
    },
    SERVER_URL,
    opener.env,
  );
  const plan = emptyPlan();
  plan.cards.push({
    id: opened.ids["cases.csv"] ?? "",
    ...by,
    name: null,
    origin: { kind: "dataset", datasetId: opened.ids["cases.csv"] ?? "" },
    steps: [
      {
        id: "s1",
        ...proposed,
        tool: "bring_over",
        far: opened.ids["firms.csv"] ?? "",
        columns: ["firm_name"],
        pairing: { kind: "columns", left: "firm_id", right: "firm_id", rule: defaultRule("exact") },
        multiple: "first",
        number: 1,
        color: 0,
        restored: [],
      },
    ],
  });
  await savePlan(page, opened.sessionId, plan);
  const steps = cardOf(page, "cases.csv").getByRole("region", { name: "Steps of cases.csv" });
  await steps.getByRole("button", { name: "See sample pairs" }).click();
  const said = steps.getByRole("status");
  await expect(said).toHaveText(
    /^Wrote 2 pairs in cases-firms-\d+\.txt\. Open it in a text editor, not a spreadsheet\.$/,
  );
  const file = (await said.locator(".font-mono").textContent()) ?? "";
  const samples = join(opened.terminal.folder, "crosswalk", "formula-panel", "sample-pairs");
  expect(rowsOf(join(samples, file)).map((pair) => pair["firms.csv: firm_name"])).toEqual([
    "=1+2",
    "South",
  ]);
  await waitForOutput(
    opened.running.output,
    /Wrote 2 sample pairs of cases\.csv and firms\.csv in .*, as text, since some cells begin like a spreadsheet formula, but no text editor on this computer could open it/,
  );
  // No opener succeeded with the sample, and only a Mac's TextEdit was asked and failed.
  const written = join(realpathSync(samples), file);
  expect(opener.opened().filter((line) => line.includes(realpathSync(samples)))).toEqual(
    process.platform === "darwin" ? [opener.failedLine(written)] : [],
  );
});
