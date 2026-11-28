import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { emptyPlan, type Match, type Plan } from "@crosswalk/contract";
import { expect, type Page, test } from "@playwright/test";
import { type Running, waitForOutput } from "./cli";
import {
  expectNoAccessibilityViolations,
  openCanvas,
  openSessionPage,
  SCREENS,
  savePlan,
  signUp,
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

/** The same firms, with one identifier listed twice. */
const FIRMS_TWICE = [
  "gvkey,firm_name",
  "001001,Northwind Traders",
  "001001,Northwind Holdings",
  "001002,Contoso Ltd",
  "",
].join("\n");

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

/** Cases joined to firms on gvkey padded to six digits, keeping cases filed from 2020. */
function panelPlan(cases: string, firms: string, multiple: Match["multiple"] = "first"): Plan {
  const plan = emptyPlan();
  plan.output.mainDatasetId = cases;
  plan.output.rowUnit = "one case";
  plan.output.fileName = "panel";
  plan.matches.push({
    id: "m1",
    status: "confirmed",
    createdBy: "user",
    number: 1,
    color: 0,
    left: { datasetId: cases, column: "gvkey" },
    right: { datasetId: firms, column: "gvkey" },
    kind: "normalized_id",
    normalize: { trim: true, stripPunctuation: false, case: "keep", padZerosTo: 6 },
    confirmWith: null,
    note: "",
    unmatched: "keep",
    multiple,
  });
  plan.output.columns.push(
    {
      id: "c1",
      status: "confirmed",
      createdBy: "user",
      name: "case_id",
      source: { kind: "column", from: { datasetId: cases, column: "case_id" }, viaMatch: null },
    },
    {
      id: "c2",
      status: "confirmed",
      createdBy: "user",
      name: "firm_name",
      source: { kind: "column", from: { datasetId: firms, column: "firm_name" }, viaMatch: "m1" },
    },
  );
  plan.output.rows.push({
    id: "r1",
    status: "confirmed",
    createdBy: "user",
    kind: "where",
    expression: "[cases.csv].[filed_year] >= 2020",
  });
  return plan;
}

const outputArea = (page: Page) => page.getByRole("complementary", { name: "The output file" });
const button = (page: Page, name: string) =>
  outputArea(page).getByRole("button", { name, exact: true });
/** The value a dotted leader joins to its label, inside one labelled group of figures. */
function figure(page: Page, group: string, label: string) {
  return outputArea(page)
    .getByLabel(group, { exact: true })
    .locator("div")
    .filter({ has: page.locator("dt", { hasText: new RegExp(`^${label}$`) }) })
    .locator("dd");
}

test.describe("running the plan", () => {
  let running: Running | null = null;

  test.afterEach(async () => {
    await running?.stop();
    running = null;
  });

  test("estimate, then write the file with the folder's command", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const folder = await connectedFolder(page);
    running = folder.running;
    await savePlan(page, folder.sessionId, panelPlan(folder.cases, folder.firms));
    await expect(button(page, "Run")).toBeEnabled();

    // Run asks for an estimate first, and writes nothing.
    await button(page, "Run").click();
    await expect(outputArea(page).getByRole("heading", { name: "The estimate" })).toBeVisible();
    await expect(figure(page, "The file", "Rows")).toHaveText("3");
    await expect(figure(page, "The file", "Columns")).toHaveText("2");
    await expect(figure(page, "Match 1", "Matched")).toHaveText("3 rows");
    await expect(figure(page, "Match 1", "No match")).toHaveText("1 row");
    await expect(figure(page, "Match 1", "Match rate")).toHaveText("75%");
    await expect(
      outputArea(page).getByRole("list", { name: "Rows kept by each rule" }),
    ).toContainText("Keep rows where [cases.csv].[filed_year] >= 2020");
    await expect(
      outputArea(page)
        .getByRole("list", { name: "Rows kept by each rule" })
        .getByRole("definition"),
    ).toHaveText("3");
    await expect(outputArea(page)).toContainText(
      "This run has no AI steps, so no data leaves your computer.",
    );
    await expect(button(page, "Run")).toHaveCount(0);
    await expect(button(page, "Write the file")).toBeEnabled();
    // Only the cache of its steps is kept, in the canvas's folder; no run folder is made.
    expect(readdirSync(folder.canvasFolder).sort()).toEqual([
      "canvas.json",
      "canvas.lock",
      "estimate-cache",
    ]);
    await page.screenshot({ path: join(SCREENS, "estimate-1440.png") });
    await expectNoAccessibilityViolations(page);

    // Write the file. The output appears in the folder, and its path is shown.
    await button(page, "Write the file").click();
    await expect(
      outputArea(page).getByRole("heading", { name: "The file is written" }),
    ).toBeVisible();
    const path = outputArea(page).getByText(/^crosswalk\//);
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
    await expect(figure(page, "The file", "Rows")).toHaveText("3");
    await expect(figure(page, "Match 1", "Match rate")).toHaveText("75%");
    await page.screenshot({ path: join(SCREENS, "result-1440.png") });
    await expectNoAccessibilityViolations(page);

    // On a phone the same screens sit in the output area along the bottom.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: join(SCREENS, "result-390.png") });
    await button(page, "Run again").click();
    await expect(outputArea(page).getByRole("heading", { name: "The estimate" })).toBeVisible();
    await page.screenshot({ path: join(SCREENS, "estimate-390.png") });
    await expectNoAccessibilityViolations(page);
    await button(page, "Cancel").click();
    await expect(button(page, "Run")).toBeEnabled();
  });

  test("an estimate made before the plan changed must be made again", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const folder = await connectedFolder(page);
    running = folder.running;
    await savePlan(page, folder.sessionId, panelPlan(folder.cases, folder.firms));
    await button(page, "Run").click();
    await expect(button(page, "Write the file")).toBeEnabled();

    // A column added on the canvas changes the plan under the estimate.
    await page
      .getByRole("article", { name: "Dataset cases.csv" })
      .locator("button[data-row]")
      .filter({ hasText: "filed_year" })
      .focus();
    await page.keyboard.press("a");
    await expect(outputArea(page).getByRole("alert")).toHaveText(
      "The plan changed after this estimate. Estimate again before writing the file.",
    );
    await expect(button(page, "Write the file")).toHaveCount(0);
    await button(page, "Estimate again").click();
    await expect(button(page, "Write the file")).toBeEnabled();
    await expect(figure(page, "The file", "Columns")).toHaveText("3");
    await expect(outputArea(page).getByRole("alert")).toHaveCount(0);

    // With the command stopped, starting says what to do.
    await button(page, "Cancel").click();
    await folder.running.stop();
    running = null;
    await expect(page.getByText("Command not connected")).toBeVisible();
    await expect(
      page.getByRole("status").filter({ hasText: /is not connected, so nothing can be changed/ }),
    ).toBeVisible();
    await button(page, "Run").click();
    await expect(outputArea(page).getByRole("alert")).toHaveText(
      "The crosswalk command for this canvas is not connected, so nothing can be changed. Start crosswalk in its folder again.",
    );
  });

  test("an estimate that stops on the data says why and can be tried again", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const folder = await connectedFolder(page, FIRMS_TWICE);
    running = folder.running;
    await savePlan(page, folder.sessionId, panelPlan(folder.cases, folder.firms, "refuse"));
    await button(page, "Run").click();
    await expect(
      outputArea(page).getByRole("heading", { name: "The estimate stopped" }),
    ).toBeVisible();
    await expect(outputArea(page).getByRole("alert")).toHaveText(
      "Match 1 found more than one partner in firms.csv for row 1 of cases.csv, and it is set to refuse that.",
    );
    await expect(outputArea(page)).not.toContainText("Northwind");
    await expectNoAccessibilityViolations(page);

    // Fixed on the canvas, the same button tries again. The new name in the output area's
    // header shows the canvas holds the fixed plan before it is tried.
    const fixed = panelPlan(folder.cases, folder.firms, "first");
    fixed.output.fileName = "panel_first";
    await savePlan(page, folder.sessionId, fixed);
    await expect(outputArea(page).getByText("panel_first.csv")).toBeVisible();
    await button(page, "Try again").click();
    await expect(
      outputArea(page).getByRole("heading", { name: "The estimate", exact: true }),
    ).toBeVisible();
    await expect(button(page, "Write the file")).toBeEnabled();
  });

  test("a run started in another window is shown in this one too", async ({ page, context }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const folder = await connectedFolder(page);
    running = folder.running;
    await savePlan(page, folder.sessionId, panelPlan(folder.cases, folder.firms));
    await button(page, "Run").click();
    await expect(button(page, "Write the file")).toBeEnabled();

    // A second window on the same project starts its own estimate.
    const other = await context.newPage();
    await other.setViewportSize({ width: 1440, height: 900 });
    await other.goto(folder.url);
    await button(other, "Run").click();
    await expect(outputArea(other).getByRole("heading", { name: "The estimate" })).toBeVisible();

    // This window follows it, rather than falling back to the plan.
    await expect(outputArea(page).getByRole("heading", { name: "The estimate" })).toBeVisible();
    await expect(figure(page, "The file", "Rows")).toHaveText("3");
    await expect(button(page, "Run")).toHaveCount(0);
    // It was made from the plan this window shows, so it is not stale here, and it can be written.
    await expect(outputArea(page).getByRole("alert")).toHaveCount(0);
    await button(page, "Write the file").click();
    await expect(
      outputArea(page).getByRole("heading", { name: "The file is written" }),
    ).toBeVisible();
    await other.close();
  });

  test("the figures of a run name the parts of the plan that ran", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const folder = await connectedFolder(page);
    running = folder.running;
    await savePlan(page, folder.sessionId, panelPlan(folder.cases, folder.firms));
    await button(page, "Run").click();
    await button(page, "Write the file").click();
    await expect(
      outputArea(page).getByRole("heading", { name: "The file is written" }),
    ).toBeVisible();

    // The plan changes after the run: the match is numbered again and the rule rewritten.
    const changed = panelPlan(folder.cases, folder.firms);
    changed.matches[0] = { ...(changed.matches[0] as Match), number: 7, color: 6 };
    changed.output.rows[0] = {
      id: "r1",
      status: "confirmed",
      createdBy: "user",
      kind: "where",
      expression: "[cases.csv].[filed_year] >= 2021",
    };
    await savePlan(page, folder.sessionId, changed);
    await expect(page.getByRole("button", { name: /^Match 7/ })).toBeVisible();

    // The figures still sit under the match and the rule that made them.
    await expect(figure(page, "Match 1", "Matched")).toHaveText("3 rows");
    await expect(outputArea(page).getByLabel("Match 7", { exact: true })).toHaveCount(0);
    await expect(
      outputArea(page).getByRole("list", { name: "Rows kept by each rule" }),
    ).toContainText("Keep rows where [cases.csv].[filed_year] >= 2020");
  });
  test("a run shows its progress on the canvas while it works", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // Enough made-up cases that writing the file takes a moment.
    const many = ["case_id,gvkey,filed_year"];
    for (let row = 0; row < 600_000; row += 1) {
      many.push(`C-${row},00${1001 + (row % 2)},${2019 + (row % 3)}`);
    }
    const folder = await connectedFolder(page, FIRMS, `${many.join("\n")}\n`);
    running = folder.running;
    await savePlan(page, folder.sessionId, panelPlan(folder.cases, folder.firms));
    await button(page, "Run").click();
    await expect(button(page, "Write the file")).toBeEnabled({ timeout: 30_000 });

    // The command is frozen as it starts writing, so the canvas shows the run partway.
    const frozen = folder.running.pauseAt(/Writing panel\.csv \(step 6 of 6\)\./);
    await button(page, "Write the file").click();
    await frozen;
    try {
      await expect(
        outputArea(page).getByRole("heading", { name: "Writing the file" }),
      ).toBeVisible();
      await expect(outputArea(page)).toContainText("Writing panel.csv.");
      const bar = outputArea(page).getByRole("progressbar", { name: "Steps done" });
      await expect(bar).toHaveAttribute("aria-valuenow", "5");
      await expect(bar).toHaveAttribute("aria-valuemax", "6");
      await expect(bar.locator("span")).toHaveAttribute("style", /width: 83\.3/);
      await expect(figure(page, "Progress", "Steps done")).toHaveText("5 of 6");
      await expect(figure(page, "Progress", "Rows so far")).toHaveText("400,000");
      await expect(figure(page, "Progress", "Time so far")).not.toBeEmpty();
      await expect(figure(page, "Progress", "Time left")).toHaveText(/^About |^Working it out$/);
      await expect(figure(page, "Progress", "Written so far")).toHaveText(/ (bytes|KB|MB)$/);
      // The estimate worked out every step before writing, so the run reuses them.
      await expect(figure(page, "Progress", "Reused from the cache")).toHaveText("5 steps");
      // The bar grows smoothly; the picture is taken once it has.
      await page.screenshot({
        path: join(SCREENS, "run-progress-1440.png"),
        animations: "disabled",
      });
      await expectNoAccessibilityViolations(page);
    } finally {
      folder.running.resume();
    }
    await expect(
      outputArea(page).getByRole("heading", { name: "The file is written" }),
    ).toBeVisible({ timeout: 30_000 });
    await expect(figure(page, "The file", "Rows")).toHaveText("400,000");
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
    running = folder.running;
    // A workbook takes long enough to write that Ctrl+C lands while it is written.
    const plan = panelPlan(folder.cases, folder.firms);
    plan.output.format = "xlsx";
    await savePlan(page, folder.sessionId, plan);
    await button(page, "Run").click();
    await expect(button(page, "Write the file")).toBeEnabled({ timeout: 30_000 });

    const frozen = folder.running.pauseAt(/Writing panel\.xlsx \(step 6 of 6\)\./);
    await button(page, "Write the file").click();
    await frozen;
    const ended = folder.running.stop();
    folder.running.resume();
    const { output } = await ended;
    running = null;
    expect(output).toContain("Stopping the run before its next step.");
    expect(output).not.toMatch(/Wrote crosswalk/);
    await expect(outputArea(page).getByRole("heading", { name: "The run stopped" })).toBeVisible();
    await expect(outputArea(page)).toContainText("Stopped in the terminal.");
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
    running = folder.terminal.start(["--no-browser"]);
    await waitForOutput(
      running.output,
      new RegExp(`The run in crosswalk/firm-panel/runs/${stopped} did not finish\\.`),
    );
    await openSessionPage(page, running);
    await expect(outputArea(page)).toContainText(
      `The run in runs/${stopped}, in the canvas's folder, did not finish.`,
    );
    await page.screenshot({ path: join(SCREENS, "resume-offer-1440.png") });
    await expectNoAccessibilityViolations(page);
    await button(page, "Resume the run").click();
    await expect(
      outputArea(page).getByRole("heading", { name: "The file is written" }),
    ).toBeVisible({ timeout: 30_000 });
    await expect(outputArea(page).getByText(/^crosswalk\//)).toHaveText(
      `crosswalk/firm-panel/runs/${stopped}/panel.xlsx`,
    );
    await expect(figure(page, "The file", "Rows")).toHaveText("400,000");
    expect(readdirSync(left).sort()).toEqual(["log.txt", "panel.xlsx", "run.json", "script.py"]);
    expect(readFileSync(join(left, "log.txt"), "utf8")).toContain(
      "Making the output columns: reused from the cache.",
    );
    await button(page, "Back to the plan").click();
    await expect(button(page, "Resume the run")).toHaveCount(0);
  });
});
