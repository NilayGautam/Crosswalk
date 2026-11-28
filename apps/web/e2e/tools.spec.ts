import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import {
  expectNoAccessibilityViolations,
  openCanvas,
  SCREENS,
  signUp,
  stopCommands,
} from "./helpers";

const CASES = [
  "case_id,gvkey,filed_year",
  "C-1,1001,2019",
  "C-2,001002,2020",
  "C-3,9999,2021",
  "C-4,1001,2022",
  "C-5,001002,2023",
  "",
].join("\n");

const FIRMS = [
  "gvkey,firm_name,state",
  "001001,Northwind Traders Inc,WA",
  "001002,Contoso Ltd,NY",
  "",
].join("\n");

const toolbar = (page: Page) => page.getByRole("toolbar", { name: "Tools" });
const card = (page: Page, name: string) => page.locator(`article[aria-label^="${name}"]`).first();
const row = (page: Page, cardName: string, column: string) =>
  card(page, cardName).locator("button[data-column-id]:not([disabled])", {
    hasText: new RegExp(`^(\\d+)?${column}`),
  });
const files = (page: Page) => page.getByRole("complementary", { name: "Files" });
const dialog = (page: Page) => page.getByRole("dialog");

test.afterEach(stopCommands);

test.describe("the toolbar", () => {
  test("switches tools by click and by key, shows Classify switched off, and Escape returns to Move", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    await openCanvas(page, "Tools", { "cases.csv": CASES, "firms.csv": FIRMS });
    const move = toolbar(page).getByRole("button", { name: "Move (V)" });
    await expect(move).toHaveAttribute("aria-pressed", "true");

    await page.keyboard.press("e");
    await expect(toolbar(page).getByRole("button", { name: "Clean (E)" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.locator(".tool-canvas")).toHaveAttribute("data-tool", "clean");
    // The cursor shows the tool in hand.
    const cursor = await row(page, "Dataset cases.csv", "gvkey").evaluate(
      (element) => getComputedStyle(element).cursor,
    );
    expect(cursor).toContain("data:image/svg+xml");

    await toolbar(page).getByRole("button", { name: "Output (O)" }).click();
    await expect(page.getByText("Output", { exact: true }).first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(move).toHaveAttribute("aria-pressed", "true");

    const classify = toolbar(page).getByRole("button", { name: /^Classify \(I\)/ });
    await expect(classify).toHaveAttribute("aria-disabled", "true");
    // A tool that is switched off cannot be clicked into hand, nor picked up by its key.
    await classify.dispatchEvent("click");
    await page.keyboard.press("i");
    await expect(move).toHaveAttribute("aria-pressed", "true");
    await expect(classify).toHaveAttribute("title", "Classify comes with AI steps in v3");
    await page.screenshot({ path: join(SCREENS, "toolbar-1440.png") });
    await expectNoAccessibilityViolations(page);
  });
});

test.describe("shaping cards with the tools", () => {
  test("from cards through several tools to two output files written", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    const { terminal } = await openCanvas(page, "Firm panel", {
      "cases.csv": CASES,
      "firms.csv": FIRMS,
    });
    await expect(card(page, "Dataset cases.csv")).toBeVisible();

    // Clean pads gvkey, and the cleaned column goes beside the old one, which is going away.
    await page.keyboard.press("e");
    await row(page, "Dataset cases.csv", "gvkey").click();
    await expect(dialog(page)).toContainText("Clean gvkey");
    await dialog(page).getByLabel("Pad with zeros to this many characters").fill("6");
    await dialog(page).getByRole("button", { name: "Clean", exact: true }).click();
    const cases = card(page, "Dataset cases.csv");
    await expect(cases.getByRole("button", { name: /^gvkey\W+going away$/ })).toBeDisabled();
    await expect(cases.getByRole("button", { name: /^gvkey New cleaned$/ })).toBeVisible();
    await expect(cases.getByText("New", { exact: true })).toBeVisible();
    await page.screenshot({ path: join(SCREENS, "changed-column-1440.png") });
    // One click restores the old column, and removing the step takes the new one away again.
    await cases.getByRole("button", { name: "Restore gvkey" }).click();
    await expect(cases.getByRole("button", { name: /^gvkey \(cleaned\)/ })).toBeVisible();
    await cases.getByRole("button", { name: "Undo the last step of cases.csv" }).click();
    await expect(cases.getByRole("button", { name: /^gvkey Text$/ })).toBeEnabled();
    await expect(cases.getByRole("button", { name: /going away/ })).toHaveCount(0);
    await page.keyboard.press("e");
    await row(page, "Dataset cases.csv", "gvkey").click();
    await dialog(page).getByLabel("Pad with zeros to this many characters").fill("6");
    await dialog(page).getByRole("button", { name: "Clean", exact: true }).click();
    await expect(cases.getByRole("region", { name: "Steps of cases.csv" })).toContainText(
      "pad to 6",
    );

    // Bring over the firm's name: the dialog asks how rows pair and what to do with several.
    await page.keyboard.press("b");
    await row(page, "Dataset firms.csv", "firm_name").click();
    await cases.locator("header button").first().click();
    const bring = dialog(page);
    await expect(bring).toContainText("Crosswalk recommends neither.");
    await expect(bring.getByRole("button", { name: "Bring over" })).toBeDisabled();
    await bring.getByLabel("Exactly").check();
    await bring.getByLabel("Key in cases.csv").selectOption({ label: "gvkey" });
    await bring.getByLabel("Key in firms.csv").selectOption({ label: "gvkey" });
    // The counts come from the folder's command, and only counts.
    const paired = bring.locator("dl").first();
    await expect(paired).toContainText(/Pairs found\s*4/);
    await expect(paired).toContainText(/Rows with none\s*1/);
    await bring.getByLabel("Take the first").check();
    await page.screenshot({ path: join(SCREENS, "bring-over-1440.png") });
    await expectNoAccessibilityViolations(page);
    await bring.getByRole("button", { name: "Bring over" }).click();
    await expect(
      row(page, "Dataset cases.csv", "firm_name").getByRole("img", { name: "Through 1" }),
    ).toBeVisible();

    // Keep the cases filed from 2020.
    await page.keyboard.press("k");
    await row(page, "Dataset cases.csv", "filed_year").click();
    await dialog(page).getByLabel("Rows where a rule holds").check();
    await dialog(page).getByLabel("Formula").fill("[filed_year] >= 2020");
    await dialog(page).getByRole("button", { name: "Keep these rows" }).click();

    // Count makes a new card beside the source, joined by a derivation line.
    await page.keyboard.press("g");
    await row(page, "Dataset cases.csv", "gvkey").click();
    await dialog(page).getByRole("button", { name: "Make the card" }).click();
    const counted = card(page, "Card cases.csv by gvkey");
    await expect(counted).toBeVisible();
    await expect(page.locator(".derivation-label", { hasText: "Count" })).toBeVisible();

    // Two output files: one made by the Output tool, one from the pane's New file control.
    await expect(files(page)).toContainText("None yet");
    await page.keyboard.press("o");
    await row(page, "Dataset cases.csv", "case_id").click();
    await row(page, "Dataset cases.csv", "firm_name").click();
    await files(page).getByLabel("File name").first().fill("cases_with_firms");
    await files(page).getByRole("button", { name: "New file" }).click();
    await counted.getByRole("button", { name: /^Put all 2 columns into/ }).click();
    await files(page).getByLabel("File name").nth(1).fill("cases_by_firm");
    await expect(files(page).getByRole("article")).toHaveCount(2);
    await expect(files(page)).toContainText("One row per gvkey.");
    await page.keyboard.press("Escape");
    await page.screenshot({ path: join(SCREENS, "two-files-1440.png") });
    await expectNoAccessibilityViolations(page);

    // The estimate and the run cover both files, written together in one run folder.
    await files(page).getByRole("button", { name: "Run", exact: true }).click();
    await expect(files(page).getByRole("heading", { name: "The estimate" })).toBeVisible();
    await files(page).getByRole("button", { name: "Write the files" }).click();
    await expect(files(page).getByRole("heading", { name: "The files are written" })).toBeVisible();
    await page.screenshot({ path: join(SCREENS, "written-1440.png") });

    const runs = join(terminal.folder, "crosswalk", "firm-panel", "runs");
    const [run] = readdirSync(runs);
    const folder = join(runs, run ?? "");
    expect(readFileSync(join(folder, "cases_with_firms.csv"), "utf8")).toBe(
      [
        "case_id,firm_name",
        "C-2,Contoso Ltd",
        "C-3,",
        "C-4,Northwind Traders Inc",
        "C-5,Contoso Ltd",
        "",
      ].join("\n"),
    );
    expect(readFileSync(join(folder, "cases_by_firm.csv"), "utf8")).toBe(
      ["gvkey,rows", "001002,2", "009999,1", "001001,1", ""].join("\n"),
    );

    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: join(SCREENS, "written-390.png") });
  });

  test("keeping every partner asks where the rows go, with pictures, counts, and a warning", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    const twice = `${FIRMS}001001,Northwind Holdings,OR\n`;
    await openCanvas(page, "Partners", { "cases.csv": CASES, "firms.csv": twice });
    await page.keyboard.press("b");
    await row(page, "Dataset firms.csv", "firm_name").click();
    await card(page, "Dataset cases.csv").locator("header button").first().click();
    const bring = dialog(page);
    await bring.getByLabel("By a cleaned identifier").check();
    await bring.getByLabel("Key in cases.csv").selectOption({ label: "gvkey" });
    await bring.getByLabel("Key in firms.csv").selectOption({ label: "gvkey" });
    await bring.getByLabel("Pad with zeros to").fill("6");
    await bring.getByLabel("Keep them all as extra rows").check();
    await expect(bring.getByRole("img", { name: /a new card beside it has 4/ })).toBeVisible();
    await expect(bring.getByRole("img", { name: /the same card has 4/ })).toBeVisible();
    const newCard = bring
      .locator("div")
      .filter({ has: page.getByLabel(/^A new card beside/) })
      .last();
    await expect(newCard).toContainText(/Rows now\s*5/);
    await expect(newCard).toContainText(/Rows after\s*7/);
    await expect(newCard).toContainText(/Rows with more than one partner\s*2/);
    await bring.getByLabel(/^Grow cases\.csv in place/).check();
    await expect(bring.getByRole("note")).toContainText("will count one row per pair");
    await page.screenshot({ path: join(SCREENS, "keep-all-1440.png") });
    await expectNoAccessibilityViolations(page);
    await bring.getByLabel(/^A new card beside/).check();
    await bring.getByRole("button", { name: "Bring over" }).click();
    await expect(card(page, "Card cases.csv with firms.csv")).toBeVisible();
    await expect(page.locator(".derivation-label", { hasText: "Bring over" })).toBeVisible();
  });

  test("a name match shows its settings with counts for each way of combining, from a Link's line too", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    const people = [
      "employer,state",
      "Northwind Traders,WA",
      "CONTOSO LIMITED,NY",
      "Contoso Ltd.,CA",
      "Fabrikam,TX",
      "",
    ].join("\n");
    await openCanvas(page, "Names", { "people.csv": people, "firms.csv": FIRMS });
    await page.keyboard.press("l");
    await row(page, "Dataset people.csv", "employer").click();
    await row(page, "Dataset firms.csv", "firm_name").click();
    const panel = dialog(page);
    await expect(panel).toContainText("Link 1");
    await panel.getByLabel("Name match").check();
    await expect(panel).toContainText("Do you expect exact matches?");
    await panel.getByRole("button", { name: "Add an identifier" }).click();
    await panel.getByLabel("In people.csv").selectOption({ label: "state" });
    await panel.getByLabel("In firms.csv").selectOption({ label: "state" });
    await expect(panel.getByLabel("The name agrees and no identifier disagrees")).toBeVisible();
    for (const mode of [
      "The name agrees and no identifier disagrees",
      "The name and every identifier agree",
      "The name or any identifier agrees",
      "The identifiers alone, with no name match",
    ]) {
      await expect(panel.getByLabel(mode)).toBeVisible();
    }
    await expect(panel).toContainText(/Pairs found\s*\d/);
    await page.screenshot({ path: join(SCREENS, "name-match-1440.png") });
    await expectNoAccessibilityViolations(page);
    await panel.getByRole("button", { name: "Done" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // Clicking the line's number opens the same settings again.
    await page.locator("[data-link-id]").first().click();
    await expect(dialog(page)).toContainText("Do you expect exact matches?");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: join(SCREENS, "name-match-390.png") });
  });

  test("Confidential marks a column and a card, and Split, Stack, Dedupe, and Sample are steps or cards", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    await openCanvas(page, "Marks", { "cases.csv": CASES, "more.csv": CASES });
    await page.keyboard.press("c");
    await row(page, "Dataset cases.csv", "case_id").click();
    await expect(
      row(page, "Dataset cases.csv", "case_id").getByTitle("Confidential"),
    ).toBeVisible();
    await card(page, "Dataset more.csv").locator("header button").first().click();
    await expect(card(page, "Dataset more.csv").getByTitle("Confidential").first()).toBeVisible();

    await page.keyboard.press("a");
    await card(page, "Dataset cases.csv").locator("header button").first().click();
    await card(page, "Dataset more.csv").locator("header button").first().click();
    await dialog(page).getByRole("button", { name: "Make the card" }).click();
    await expect(card(page, "Card cases.csv and more.csv")).toBeVisible();

    await page.keyboard.press("d");
    await row(page, "Dataset cases.csv", "gvkey").click();
    await dialog(page).getByRole("button", { name: "Remove the repeats" }).click();
    await page.keyboard.press("r");
    await card(page, "Dataset cases.csv").locator("header button").first().click();
    await dialog(page).getByLabel("Seed").fill("7");
    await dialog(page).getByRole("button", { name: "Draw the sample" }).click();
    await page.keyboard.press("s");
    await row(page, "Dataset more.csv", "case_id").click();
    await dialog(page).getByLabel("A comma").check();
    await dialog(page).getByRole("button", { name: "Make the card" }).click();
    const steps = card(page, "Dataset cases.csv").getByRole("region", {
      name: "Steps of cases.csv",
    });
    await expect(steps.getByRole("listitem")).toHaveText([
      /Dedupe on gvkey/,
      /Sample 100 rows, seed 7/,
    ]);
    await expect(card(page, "Card more.csv by case_id")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.screenshot({ path: join(SCREENS, "derived-cards-1440.png") });
    await expectNoAccessibilityViolations(page);
  });
});
