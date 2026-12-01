import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { FAKE_ANTHROPIC_PORT } from "../playwright.config";
import { FakeAnthropic, type FakeRequest } from "./fake-anthropic";
import {
  expectNoAccessibilityViolations,
  openCanvas,
  SCREENS,
  signUp,
  stopCommands,
} from "./helpers";

const ANTHROPIC_KEY = "sk-ant-api03-made-up-key-for-the-e2e-classify-WXYZ";

const PARTIES = [
  "party,role",
  "Acme Corp,defendant",
  "Jane Roe,plaintiff",
  "Acme Corp,defendant",
  "",
].join("\n");

const toolbar = (page: Page) => page.getByRole("toolbar", { name: "Tools" });
const card = (page: Page, name: string) => page.locator(`article[aria-label^="${name}"]`).first();
const row = (page: Page, cardName: string, column: string) =>
  card(page, cardName).locator("button[data-column-id]:not([disabled])", {
    hasText: new RegExp(`^(\\d+)?${column}`),
  });
const files = (page: Page) => page.getByRole("complementary", { name: "Files" });
const button = (page: Page, name: string) => files(page).getByRole("button", { name });

/** The one row a Classify request sends, as the step's Claude model was asked about it. */
function sentRow(request: FakeRequest): Record<string, string | null> {
  const content = request.body.messages[0]?.content;
  const text = typeof content === "string" ? content : (content?.[0]?.text ?? "{}");
  return (JSON.parse(text) as { rows: Record<string, string | null>[] }).rows[0] ?? {};
}

let claude: FakeAnthropic;
const before = process.env.CROSSWALK_ANTHROPIC_URL;

test.beforeEach(async () => {
  claude = await FakeAnthropic.start();
  claude.validKeys.add(ANTHROPIC_KEY);
  // The step's model puts a person in "person" and anything else in "company"; the judge agrees.
  claude.answer = (request) =>
    request.body.model === "claude-haiku-5-5"
      ? {
          choice: sentRow(request).party === "Jane Roe" ? "person" : "company",
          confidence: 0.9,
          reason: "By the name.",
        }
      : { choice: "correct", confidence: 0.9, reason: "The category fits." };
  // The command the test starts reads it, and calls the stand-in instead of Anthropic.
  process.env.CROSSWALK_ANTHROPIC_URL = `http://127.0.0.1:${FAKE_ANTHROPIC_PORT}`;
});

test.afterEach(async () => {
  await stopCommands();
  await claude.close();
  if (before === undefined) {
    delete process.env.CROSSWALK_ANTHROPIC_URL;
  } else {
    process.env.CROSSWALK_ANTHROPIC_URL = before;
  }
});

test.describe("Classify", () => {
  test("is added with the toolbar, its model chosen and its columns agreed to, and its column written", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    await page
      .getByRole("navigation", { name: "Account" })
      .getByRole("link", { name: "AI keys" })
      .click();
    const anthropic = page
      .getByRole("listitem")
      .filter({ has: page.getByRole("heading", { name: "Anthropic" }) });
    await anthropic.getByRole("button", { name: "Add a key for Anthropic" }).click();
    await anthropic.getByRole("textbox", { name: "Anthropic key" }).fill(ANTHROPIC_KEY);
    await anthropic.getByRole("button", { name: "Save" }).click();
    await expect(anthropic).toContainText(/ending in\s*WXYZ/);
    const { terminal } = await openCanvas(page, "Parties", { "parties.csv": PARTIES });

    // The tool in hand, a click on a column opens the panel with that column chosen.
    await toolbar(page)
      .getByRole("button", { name: /^Classify \(I\)/ })
      .click();
    await row(page, "Dataset parties.csv", "party").click();
    const panel = page.getByRole("dialog", { name: "Classify on parties.csv" });
    // Only the chosen column is listed; the others wait in the select to be added.
    const reads = panel.getByRole("group", { name: /^It reads/ });
    await expect(reads).toHaveAccessibleName("It reads 1 column");
    await expect(reads.getByRole("listitem")).toHaveText(["party"]);
    await expect(reads.getByRole("checkbox")).toHaveCount(0);
    const add = panel.getByLabel("Add another column");
    await expect(add.getByRole("option")).toHaveText(["Choose a column", "role"]);
    // The keyboard adds one and takes it out again, the focus kept in the list.
    await add.focus();
    await add.selectOption({ label: "role" });
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(reads).toHaveAccessibleName("It reads 2 columns");
    // With every column chosen there is nothing to add, so the focus moves to the last cross.
    await expect(add).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "Remove role" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(reads.getByRole("listitem")).toHaveText(["party"]);
    await expect(add).toBeFocused();
    await expect(panel.getByRole("button", { name: "Add the step" })).toBeDisabled();
    await panel.getByLabel("Categories, one a line").fill("company\nperson");
    await panel.getByLabel("Your note").fill("A trust counts as a company.");
    // The fixed prompt is shown as it is sent, with the note at its end.
    const prompt = panel.getByRole("region", { name: "The prompt it sends" });
    await expect(prompt).toContainText("Put the row into the one category that fits it best.");
    await expect(prompt).toContainText(
      "The person who set up this step noted: A trust counts as a company.",
    );
    await expect(prompt.getByRole("list", { name: "The answers it may give" })).toHaveText(
      /company\s*person\s*Unsure/,
    );
    await page.screenshot({ path: join(SCREENS, "classify-panel-1440.png") });
    await expectNoAccessibilityViolations(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await prompt.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SCREENS, "classify-panel-390.png") });
    await page.setViewportSize({ width: 1440, height: 900 });
    await panel.getByRole("button", { name: "Add the step" }).click();
    await expect(panel).toHaveCount(0);
    await expect(card(page, "Dataset parties.csv")).toContainText(
      "Classify party into company, person, Unsure, as category",
    );

    // The new column goes into a file like any other.
    await page.keyboard.press("o");
    await row(page, "Dataset parties.csv", "party").click();
    await row(page, "Dataset parties.csv", "category").click();

    // The estimate asks nothing, and lists what the step would send, for the person to agree to.
    await button(page, "Run").click();
    await expect(files(page).getByRole("heading", { name: "The estimate" })).toBeVisible();
    const sends = files(page).getByRole("list", { name: "What each AI step sends" });
    await expect(sends).toContainText("Step 1 on parties.csv (Classify)");
    await expect(sends).toContainText(
      "This estimate found 2 distinct rows to ask the AI about. Choose a model to see the cost.",
    );
    await sends.getByRole("radio", { name: /^Claude Haiku 5\.5, Anthropic/ }).check();
    await sends
      .getByRole("group", { name: "party" })
      .getByRole("radio", { name: "Send values" })
      .check();
    const audits = files(page).getByRole("list", { name: "How each step is audited" });
    const choices = audits.getByRole("radiogroup", {
      name: "Audit of Step 1 on parties.csv (Classify)",
    });
    await expect(audits).toContainText("Choose how this step is audited.");
    await choices.getByRole("radio", { name: /^Wide/ }).check();
    await expect(audits.getByLabel("Judge", { exact: true })).toHaveValue(
      "anthropic/claude-opus-5-5",
    );
    await button(page, "Estimate again").click();
    await expect(files(page).getByRole("heading", { name: "The estimate" })).toBeVisible();
    await expect(sends).toContainText(
      "This estimate found 2 distinct rows to ask the AI about, less than $0.01 with the model it was made with.",
    );
    await expect(button(page, "Write the files")).toBeEnabled();
    expect(claude.requests).toEqual([]);

    // The run asks once for each distinct row, then the judge checks the answers.
    await button(page, "Write the files").click();
    await expect(files(page).getByRole("heading", { name: "The files are written" })).toBeVisible();
    const asked = claude.requests.filter((request) => request.body.model === "claude-haiku-5-5");
    expect(asked.map((request) => sentRow(request).party).sort()).toEqual([
      "Acme Corp",
      "Jane Roe",
    ]);
    for (const request of claude.requests) {
      expect(request.key).toBe(ANTHROPIC_KEY);
      expect(Object.keys(sentRow(request))).not.toContain("role");
    }
    const answered = files(page).getByRole("list", { name: "What each AI step answered" });
    await expect(answered).toContainText("Put in a category");
    await expect(answered).toContainText(
      "Accuracy 100% (34 to 100%), judged by Claude Opus 5.5 on 2 sampled rows.",
    );
    const path =
      (await files(page)
        .getByText(/^crosswalk\/.*\.csv$/)
        .textContent()) ?? "";
    expect(readFileSync(join(terminal.folder, path), "utf8").trim().split("\n")).toEqual([
      "party,category",
      "Acme Corp,company",
      "Jane Roe,person",
      "Acme Corp,company",
    ]);
    await answered.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SCREENS, "classify-written-1440.png") });
    await expectNoAccessibilityViolations(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await answered.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SCREENS, "classify-written-390.png") });
  });
});
