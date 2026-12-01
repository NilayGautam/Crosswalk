import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { defaultRule, emptyPlan, type Plan } from "@crosswalk/contract";
import { expect, type Page, test } from "@playwright/test";
import { waitForOutput } from "./cli";
import {
  expectNoAccessibilityViolations,
  openCanvas,
  openSessionPage,
  SCREENS,
  savePlan,
  signUp,
  stopCommands,
} from "./helpers";

const CASES = [
  "case_id,gvkey,filed_year",
  "C-1,001001,2019",
  "C-2,1002,2020",
  "C-3,009999,2021",
  "C-4,001001,2022",
  "",
].join("\n");

const FIRMS = ["gvkey,firm_name", "001001,Northwind Traders", "001002,Contoso Ltd", ""].join("\n");

/**
 * A person with a running `crosswalk` in a folder of made-up files, whose
 * datasets are on the project's canvas. Returns the datasets' ids by name.
 */
async function connectedFolder(page: Page, firms = FIRMS, cases = CASES) {
  await signUp(page);
  const opened = await openCanvas(page, "Firm panel", { "cases.csv": cases, "firms.csv": firms });
  return {
    ...opened,
    /** The canvas's own folder, inside the data folder. */
    canvasFolder: join(opened.terminal.folder, "crosswalk", "firm-panel"),
    cases: opened.ids["cases.csv"] ?? "",
    firms: opened.ids["firms.csv"] ?? "",
  };
}

/**
 * Cases with each firm's name brought over through a cleaned ID link on gvkey
 * padded to six digits, keeping cases filed from 2020, written as one file.
 */
function panelPlan(cases: string, firms: string): Plan {
  const by = { status: "confirmed", createdBy: "user" } as const;
  const plan = emptyPlan();
  plan.links.push({
    id: "l1",
    ...by,
    number: 1,
    color: 0,
    left: { cardId: cases, columnId: "gvkey" },
    right: { cardId: firms, columnId: "gvkey" },
    rule: {
      ...defaultRule("normalized_id"),
      normalize: { trim: true, stripPunctuation: false, case: "keep", padZerosTo: 6 },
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
        id: "s1",
        ...by,
        tool: "bring_over",
        far: firms,
        columns: ["firm_name"],
        pairing: { kind: "link", linkId: "l1" },
        multiple: "first",
        number: 1,
        color: 0,
        restored: [],
      },
      {
        id: "s2",
        ...by,
        tool: "keep",
        rule: { kind: "where", expression: "[filed_year] >= 2020" },
      },
    ],
  });
  plan.outputs.push({
    id: "f1",
    ...by,
    fileName: "panel",
    format: "csv",
    cardId: cases,
    columns: [
      { id: "o1", ...by, columnId: "case_id", name: null },
      { id: "o2", ...by, columnId: "s1:0", name: null },
    ],
    order: [],
  });
  return plan;
}

/** The same cases, with a Split card that cannot keep two columns aligned, as the file's card. */
function misalignedPlan(cases: string, aligned: boolean): Plan {
  const by = { status: "confirmed", createdBy: "user" } as const;
  const plan = emptyPlan();
  plan.cards.push({
    id: "split",
    ...by,
    name: aligned ? "aligned parts" : "cases by part",
    origin: {
      kind: "split",
      from: { cardId: cases, afterStep: null },
      column: "case_id",
      alongWith: aligned ? [] : ["gvkey"],
      separator: "-",
    },
    steps: [],
  });
  plan.outputs.push({
    id: "f1",
    ...by,
    fileName: aligned ? "parts_aligned" : "parts",
    format: "csv",
    cardId: "split",
    columns: [{ id: "o1", ...by, columnId: "case_id", name: null }],
    order: [],
  });
  return plan;
}

/** Made-up parties whose names pair with the firms only once cleaned, and one that never does. */
const PARTIES = [
  "case_id,party",
  "C-1,Northwind Traders Inc.",
  "C-2,contoso",
  "C-3,Fabrikam",
  "",
].join("\n");

/** The parties with the firm's gvkey brought over by a name match, written as one file. */
function namePlan(cases: string, firms: string): Plan {
  const by = { status: "confirmed", createdBy: "user" } as const;
  const plan = emptyPlan();
  plan.cards.push({
    id: cases,
    ...by,
    name: null,
    origin: { kind: "dataset", datasetId: cases },
    steps: [
      {
        id: "s1",
        ...by,
        tool: "bring_over",
        far: firms,
        columns: ["gvkey"],
        pairing: {
          kind: "columns",
          left: "party",
          right: "firm_name",
          rule: defaultRule("name_match"),
        },
        multiple: "first",
        number: 1,
        color: 0,
        restored: [],
      },
    ],
  });
  plan.outputs.push({
    id: "f1",
    ...by,
    fileName: "parties",
    format: "csv",
    cardId: cases,
    columns: [
      { id: "o1", ...by, columnId: "case_id", name: null },
      { id: "o2", ...by, columnId: "s1:0", name: null },
    ],
    order: [],
  });
  return plan;
}

const files = (page: Page) => page.getByRole("complementary", { name: "Files" });
const button = (page: Page, name: string) => files(page).getByRole("button", { name, exact: true });
/** The value a dotted leader joins to its label, inside one labelled group of figures. */
function figure(page: Page, group: string, label: string) {
  return files(page)
    .getByLabel(group, { exact: true })
    .locator("div")
    .filter({ has: page.locator("dt", { hasText: new RegExp(`^${label}$`) }) })
    .locator("dd");
}

test.describe("running the plan", () => {
  test.afterEach(stopCommands);

  test("estimate, then write the file with the folder's command", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const folder = await connectedFolder(page);
    await savePlan(page, folder.sessionId, panelPlan(folder.cases, folder.firms));
    await expect(button(page, "Run")).toBeEnabled();

    // Run asks for an estimate first, and writes nothing.
    await button(page, "Run").click();
    await expect(files(page).getByRole("heading", { name: "The estimate" })).toBeVisible();
    await expect(figure(page, "panel.csv", "Rows")).toHaveText("3");
    await expect(figure(page, "panel.csv", "Columns")).toHaveText("2");
    await expect(figure(page, "firms.csv onto cases.csv", "Paired")).toHaveText("3 rows");
    await expect(figure(page, "firms.csv onto cases.csv", "Not paired")).toHaveText("1 row");
    await expect(figure(page, "firms.csv onto cases.csv", "Pairing rate")).toHaveText("75%");
    const kept = files(page).getByRole("list", {
      name: "Rows left after each step that removes rows",
    });
    await expect(kept).toContainText("cases.csv: Step 2, Keep");
    await expect(kept.getByRole("definition")).toHaveText("3");
    await expect(files(page)).toContainText(
      "This run has no AI steps, so no cell value is sent to an AI provider.",
    );
    await expect(button(page, "Run")).toHaveCount(0);
    await expect(button(page, "Write the files")).toBeEnabled();
    // Only the cache of its steps is kept, in the canvas's folder; no run folder is made.
    expect(readdirSync(folder.canvasFolder).sort()).toEqual([
      "canvas.json",
      "canvas.lock",
      "estimate-cache",
    ]);
    await page.screenshot({ path: join(SCREENS, "estimate-1440.png") });
    await expectNoAccessibilityViolations(page);

    // Write the file. The output appears in the folder, and its path is shown.
    await button(page, "Write the files").click();
    await expect(files(page).getByRole("heading", { name: "The files are written" })).toBeVisible();
    const path = files(page).getByText(/^crosswalk\/.*\.csv$/);
    await expect(path).toHaveText(
      /^crosswalk\/firm-panel\/runs\/\d{4}-\d{2}-\d{2}-\d{6}\/panel\.csv$/,
    );
    const relative = (await path.textContent()) ?? "";
    const written = readFileSync(join(folder.terminal.folder, relative), "utf8");
    // Once the file is written, no cache is left: neither the run's nor the estimate's.
    expect(readdirSync(join(folder.canvasFolder, "runs"))).toEqual([relative.split("/")[3]]);
    expect(readdirSync(folder.canvasFolder)).not.toContain("estimate-cache");
    expect(readdirSync(join(folder.terminal.folder, dirname(relative))).sort()).toEqual([
      "log.txt",
      "panel.csv",
      "run.json",
      "script.py",
    ]);
    expect(written.split("\n")).toEqual([
      "case_id,firm_name",
      "C-2,Contoso Ltd",
      "C-3,",
      "C-4,Northwind Traders",
      "",
    ]);
    await expect(figure(page, "panel.csv", "Rows")).toHaveText("3");
    await expect(figure(page, "firms.csv onto cases.csv", "Pairing rate")).toHaveText("75%");
    await page.screenshot({ path: join(SCREENS, "result-1440.png") });
    await expectNoAccessibilityViolations(page);

    // On a phone the same screens sit in the output area along the bottom.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: join(SCREENS, "result-390.png") });
    await button(page, "Run again").click();
    await expect(files(page).getByRole("heading", { name: "The estimate" })).toBeVisible();
    await page.screenshot({ path: join(SCREENS, "estimate-390.png") });
    await expectNoAccessibilityViolations(page);
    await button(page, "Cancel").click();
    await expect(button(page, "Run")).toBeEnabled();
  });

  test("an estimate made before the plan changed must be made again", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const folder = await connectedFolder(page);
    await savePlan(page, folder.sessionId, panelPlan(folder.cases, folder.firms));
    await button(page, "Run").click();
    await expect(button(page, "Write the files")).toBeEnabled();

    // A column put on the file with the Output tool changes the plan under the estimate.
    await page.keyboard.press("o");
    await page
      .getByRole("article", { name: "Dataset cases.csv" })
      .locator("button[data-row]")
      .filter({ hasText: "filed_year" })
      .click();
    await expect(files(page).getByRole("alert")).toHaveText(
      "The plan changed after this estimate. Estimate again before writing the files.",
    );
    await expect(button(page, "Write the files")).toHaveCount(0);
    await button(page, "Estimate again").click();
    await expect(button(page, "Write the files")).toBeEnabled();
    await expect(figure(page, "panel.csv", "Columns")).toHaveText("3");
    await expect(files(page).getByRole("alert")).toHaveCount(0);

    // With the command stopped, starting says what to do.
    await button(page, "Cancel").click();
    await folder.running.stop();
    await expect(page.getByText("Command not connected")).toBeVisible();
    await expect(
      page.getByRole("status").filter({ hasText: /is not connected, so nothing can be changed/ }),
    ).toBeVisible();
    await button(page, "Run").click();
    await expect(files(page).getByRole("alert")).toHaveText(
      "The crosswalk command for this canvas is not connected, so nothing can be changed. Start crosswalk in its folder again.",
    );
  });

  test("an estimate that stops on the data says why and can be tried again", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const folder = await connectedFolder(page);
    await savePlan(page, folder.sessionId, misalignedPlan(folder.cases, false));
    await button(page, "Run").click();
    await expect(files(page).getByRole("heading", { name: "The estimate stopped" })).toBeVisible();
    await expect(files(page).getByRole("alert")).toContainText("cannot keep them aligned");
    await expect(files(page)).not.toContainText("001001");
    await expectNoAccessibilityViolations(page);

    // Fixed on the canvas, the same button tries again.
    await savePlan(page, folder.sessionId, misalignedPlan(folder.cases, true));
    await expect(page.getByRole("article", { name: "Card aligned parts" })).toBeVisible();
    await button(page, "Try again").click();
    await expect(
      files(page).getByRole("heading", { name: "The estimate", exact: true }),
    ).toBeVisible();
    await expect(figure(page, "parts_aligned.csv", "Rows")).toHaveText("8");
    await expect(button(page, "Write the files")).toBeEnabled();
  });

  test("a run started in another window is shown in this one too", async ({ page, context }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const folder = await connectedFolder(page);
    await savePlan(page, folder.sessionId, panelPlan(folder.cases, folder.firms));
    await button(page, "Run").click();
    await expect(button(page, "Write the files")).toBeEnabled();

    // A second window on the same project starts its own estimate.
    const other = await context.newPage();
    await other.setViewportSize({ width: 1440, height: 900 });
    await other.goto(folder.url);
    await button(other, "Run").click();
    await expect(files(other).getByRole("heading", { name: "The estimate" })).toBeVisible();

    // This window follows it, rather than falling back to the plan.
    await expect(files(page).getByRole("heading", { name: "The estimate" })).toBeVisible();
    await expect(figure(page, "panel.csv", "Rows")).toHaveText("3");
    await expect(button(page, "Run")).toHaveCount(0);
    // It was made from the plan this window shows, so it is not stale here, and it can be written.
    await expect(files(page).getByRole("alert")).toHaveCount(0);
    await button(page, "Write the files").click();
    await expect(files(page).getByRole("heading", { name: "The files are written" })).toBeVisible();
    await other.close();
  });

  test("the figures of a run name the parts of the plan that ran", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const folder = await connectedFolder(page);
    await savePlan(page, folder.sessionId, panelPlan(folder.cases, folder.firms));
    await button(page, "Run").click();
    await button(page, "Write the files").click();
    await expect(files(page).getByRole("heading", { name: "The files are written" })).toBeVisible();

    // The plan changes after the run: the link is numbered again and the rule rewritten.
    const changed = panelPlan(folder.cases, folder.firms);
    const [link] = changed.links;
    if (link !== undefined) {
      link.number = 7;
      link.color = 6;
    }
    const keep = changed.cards[0]?.steps[1];
    if (keep?.tool === "keep") {
      keep.rule = { kind: "where", expression: "[filed_year] >= 2021" };
    }
    await savePlan(page, folder.sessionId, changed);
    await expect(page.getByRole("button", { name: /^Link 7/ })).toBeVisible();

    // The figures still sit under the Bring over and the step that made them.
    await expect(figure(page, "firms.csv onto cases.csv", "Paired")).toHaveText("3 rows");
    await expect(files(page).getByRole("img", { name: "Bring over 1" })).toBeVisible();
    await expect(
      files(page).getByRole("list", { name: "Rows left after each step that removes rows" }),
    ).toContainText("cases.csv: Step 2, Keep");
  });
  test("a run shows its progress on the canvas while it works", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // Enough made-up cases that writing the file takes a moment.
    const many = ["case_id,gvkey,filed_year"];
    for (let row = 0; row < 600_000; row += 1) {
      many.push(`C-${row},00${1001 + (row % 2)},${2019 + (row % 3)}`);
    }
    const folder = await connectedFolder(page, FIRMS, `${many.join("\n")}\n`);
    await savePlan(page, folder.sessionId, panelPlan(folder.cases, folder.firms));
    await button(page, "Run").click();
    await expect(button(page, "Write the files")).toBeEnabled({ timeout: 30_000 });

    // The command is frozen as it starts writing, so the canvas shows the run partway.
    const frozen = folder.running.pauseAt(/Writing panel\.csv \(step (\d+) of \1\)\./);
    await button(page, "Write the files").click();
    await frozen;
    try {
      await expect(files(page).getByRole("heading", { name: "Writing the files" })).toBeVisible();
      await expect(files(page)).toContainText("Writing panel.csv.");
      const bar = files(page).getByRole("progressbar", { name: "Steps done" });
      const total = Number(await bar.getAttribute("aria-valuemax"));
      expect(total).toBeGreaterThan(3);
      await expect(bar).toHaveAttribute("aria-valuenow", String(total - 1));
      await expect(figure(page, "Progress", "Steps done")).toHaveText(`${total - 1} of ${total}`);
      await expect(figure(page, "Progress", "Rows so far")).toHaveText("400,000");
      await expect(figure(page, "Progress", "Time so far")).not.toBeEmpty();
      await expect(figure(page, "Progress", "Time left")).toHaveText(/^About |^Working it out$/);
      await expect(figure(page, "Progress", "Written so far")).toHaveText(/ (bytes|KB|MB)$/);
      // The estimate worked out every step before writing, so the run reuses them.
      await expect(figure(page, "Progress", "Reused from the cache")).toHaveText(
        `${total - 1} steps`,
      );
      // The bar grows smoothly; the picture is taken once it has.
      await page.screenshot({
        path: join(SCREENS, "run-progress-1440.png"),
        animations: "disabled",
      });
      await expectNoAccessibilityViolations(page);
    } finally {
      folder.running.resume();
    }
    await expect(files(page).getByRole("heading", { name: "The files are written" })).toBeVisible({
      timeout: 30_000,
    });
    await expect(figure(page, "panel.csv", "Rows")).toHaveText("400,000");
  });

  test("a run stopped while it writes stays stopped, and the canvas offers to resume it", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const many = ["case_id,gvkey,filed_year"];
    for (let row = 0; row < 600_000; row += 1) {
      many.push(`C-${row},00${1001 + (row % 2)},${2019 + (row % 3)}`);
    }
    const folder = await connectedFolder(page, FIRMS, `${many.join("\n")}\n`);
    // A workbook takes long enough to write that Ctrl+C lands while it is written.
    const plan = panelPlan(folder.cases, folder.firms);
    const [file] = plan.outputs;
    if (file !== undefined) {
      file.format = "xlsx";
    }
    await savePlan(page, folder.sessionId, plan);
    await button(page, "Run").click();
    await expect(button(page, "Write the files")).toBeEnabled({ timeout: 30_000 });

    const frozen = folder.running.pauseAt(/Writing panel\.xlsx \(step (\d+) of \1\)\./);
    await button(page, "Write the files").click();
    await frozen;
    const ended = folder.running.stop();
    folder.running.resume();
    const { output } = await ended;
    expect(output).toContain("Stopping the run before its next step.");
    expect(output).not.toMatch(/Wrote crosswalk/);
    await expect(files(page).getByRole("heading", { name: "The run stopped" })).toBeVisible();
    await expect(files(page)).toContainText("Stopped in the terminal.");
    const [stopped] = readdirSync(join(folder.canvasFolder, "runs"));
    const left = join(folder.canvasFolder, "runs", stopped ?? "");
    const record = JSON.parse(readFileSync(join(left, "run.json"), "utf8")) as {
      state: string;
      error: string;
    };
    expect(record).toMatchObject({ state: "stopped", error: "Stopped in the terminal." });
    expect(readdirSync(left)).toContain("cache");

    // Starting the command again resumes the canvas, says the run did not finish, and the
    // canvas offers it.
    const running = folder.terminal.start(["--no-browser"]);
    await waitForOutput(
      running.output,
      new RegExp(`The run in crosswalk/firm-panel/runs/${stopped} did not finish\\.`),
    );
    await openSessionPage(page, running);
    await expect(files(page)).toContainText(
      `The run in runs/${stopped}, in the canvas's folder, did not finish.`,
    );
    await page.screenshot({ path: join(SCREENS, "resume-offer-1440.png") });
    await expectNoAccessibilityViolations(page);
    await button(page, "Resume the run").click();
    await expect(files(page).getByRole("heading", { name: "The files are written" })).toBeVisible({
      timeout: 30_000,
    });
    await expect(files(page).getByText(/^crosswalk\/.*\.xlsx$/)).toHaveText(
      `crosswalk/firm-panel/runs/${stopped}/panel.xlsx`,
    );
    await expect(figure(page, "panel.xlsx", "Rows")).toHaveText("400,000");
    expect(readdirSync(left).sort()).toEqual(["log.txt", "panel.xlsx", "run.json", "script.py"]);
    expect(readFileSync(join(left, "log.txt"), "utf8")).toMatch(
      /Making panel: reused from the cache\./,
    );
    await button(page, "Back to the files").click();
    await expect(button(page, "Resume the run")).toHaveCount(0);
  });

  test("a run's name match shows examples on the person's computer", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const folder = await connectedFolder(page, FIRMS, PARTIES);
    await savePlan(page, folder.sessionId, namePlan(folder.cases, folder.firms));
    await button(page, "Run").click();
    // An estimate writes no decisions, so it offers no examples.
    await expect(files(page).getByRole("heading", { name: "The estimate" })).toBeVisible();
    await expect(button(page, "See examples")).toHaveCount(0);
    await button(page, "Write the files").click();
    await expect(files(page).getByRole("heading", { name: "The files are written" })).toBeVisible();
    const path =
      (await files(page)
        .getByText(/^crosswalk\/.*\.csv$/)
        .textContent()) ?? "";
    const runFolder = join(folder.terminal.folder, dirname(path));
    const written = readFileSync(join(folder.terminal.folder, path));

    await button(page, "See examples").click();
    const dialog = page.getByRole("dialog", { name: "See examples of Bring over 1" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel("Examples", { exact: true })).toHaveValue("20");
    await expect(dialog.getByRole("radio", { name: /^Both/ })).toBeChecked();
    await expect(dialog).toContainText("They are not sent anywhere");
    await page.screenshot({ path: join(SCREENS, "examples-ask-1440.png") });
    await expectNoAccessibilityViolations(page);

    // A count outside 1 to 500 is not asked for.
    await dialog.getByLabel("Examples", { exact: true }).fill("0");
    await expect(dialog.getByRole("button", { name: "Open the examples" })).toBeDisabled();
    await dialog.getByLabel("Examples", { exact: true }).fill("20");
    await dialog.getByRole("button", { name: "Open the examples" }).click();
    const notice = dialog.getByRole("status");
    // The command was started with --no-browser, so it writes the file and opens nothing.
    await expect(notice).toContainText(/^Wrote 3 examples in s1-both-\d+\.csv on your computer/);
    await expect(notice).toContainText("2 matches and 1 with no match.");
    await expect(notice.locator(".font-mono")).toHaveText(/^s1-both-\d+\.csv$/);
    const fileName = (await notice.locator(".font-mono").textContent()) ?? "";
    await waitForOutput(
      folder.running.output,
      new RegExp(`Wrote 3 examples of Bring over 1 in ${dirname(path)}/examples/${fileName}`),
    );
    const examples = readFileSync(join(runFolder, "examples", fileName), "utf8").replace(
      /^\uFEFF/,
      "",
    );
    expect(examples.split("\n")[0]).toBe(
      "Decision,Source,Reason,Score,Near name,Near key,Partner name,Partner key,Partners,Row on the card,Closest names,AI answer,Confidence,Model,Audit verdict,Audit reason",
    );
    expect(examples).toContain("Northwind Traders Inc.");
    // Drawing examples never changes an output.
    expect(readFileSync(join(folder.terminal.folder, path)).equals(written)).toBe(true);
    const record = JSON.parse(readFileSync(join(runFolder, "run.json"), "utf8"));
    expect(record.examples).toEqual([
      expect.objectContaining({
        stepId: "s1",
        kind: "both",
        count: 3,
        file: `examples/${fileName}`,
      }),
    ]);
    await page.screenshot({ path: join(SCREENS, "examples-done-1440.png") });
    await expectNoAccessibilityViolations(page);
    // Escape closes it, as it does every panel.
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    // On a phone the dialog opens over the output area along the bottom.
    await page.setViewportSize({ width: 390, height: 844 });
    await button(page, "See examples").click();
    await expect(dialog).toBeVisible();
    await page.screenshot({ path: join(SCREENS, "examples-ask-390.png") });
    await expectNoAccessibilityViolations(page);
  });
});
