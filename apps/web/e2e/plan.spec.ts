import { join } from "node:path";
import { defaultRule, emptyPlan, type Plan } from "@crosswalk/contract";
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  expectNoAccessibilityViolations,
  openCanvas,
  SCREENS,
  signUp,
  stopCommands,
} from "./helpers";

test.afterEach(stopCommands);

/** A new account with a canvas of the made-up datasets, open in the browser. */
async function signUpWithCanvas(page: Page, name: string) {
  await signUp(page);
  return openCanvas(page, name);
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

function handle(page: Page, datasetId: string, side: "l" | "r", index: number): Locator {
  return page.locator(
    `.react-flow__node[data-id="${datasetId}"] [data-handleid="${side}:${index}"]`,
  );
}

/** Drags from one column's square to another's, as a person draws a line. */
async function drawMatch(page: Page, from: Locator, to: Locator): Promise<void> {
  const start = await from.boundingBox();
  if (start === null) {
    throw new Error("The starting square is not on screen.");
  }
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  // The far square only shows once a line is being drawn.
  await page.mouse.move(start.x + 60, start.y + 10, { steps: 5 });
  const end = await to.boundingBox();
  if (end === null) {
    throw new Error("The ending square is not on screen.");
  }
  await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 12 });
  await page.mouse.up();
}

const files = (page: Page) => page.getByRole("complementary", { name: "Files" });
const runButton = (page: Page) => files(page).getByRole("button", { name: "Run", exact: true });
const by = { status: "confirmed", createdBy: "user" } as const;

test.describe("the plan", () => {
  test("draw a link, put columns in a file, and get both back after a reload", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const { ids } = await signUpWithCanvas(page, "Panel of cases");
    await expect(cardOf(page, "sp500.csv")).toBeVisible();

    // An empty plan cannot run, and says why.
    await expect(files(page)).toContainText("None yet");
    await expect(runButton(page)).toBeDisabled();
    await expect(files(page)).toContainText("Make a file first, with the Output tool or New file.");

    // With the Link tool, drag from gvkey on cases.csv to gvkey on firms.csv.
    await page.keyboard.press("l");
    await drawMatch(
      page,
      handle(page, ids["cases.csv"] ?? "", "r", 1),
      handle(page, ids["firms.csv"] ?? "", "l", 0),
    );
    const label = page.getByRole("button", {
      name: /^Link 1: gvkey of cases\.csv and gvkey of firms\.csv/,
    });
    await expect(label).toBeVisible();

    // The new link opens. Make it a normalized ID that pads to 6 characters.
    const panel = page.getByRole("dialog", { name: "Link 1" });
    await expect(panel.getByRole("radio", { name: /^Exact/ })).toBeChecked();
    await panel.getByRole("radio", { name: /^Normalized ID/ }).check();
    await panel.getByLabel("Pad with zeros to").fill("6");
    await panel.getByRole("button", { name: "Done" }).click();
    await expect(panel).toHaveCount(0);
    await label.click();
    await expect(panel.getByRole("radio", { name: /^Normalized ID/ })).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);

    // The Output tool puts columns in a file, by click and by Enter on a focused row.
    await page.keyboard.press("o");
    await row(page, "cases.csv", "case_id").click();
    await row(page, "cases.csv", "filed_year").focus();
    await page.keyboard.press("Enter");
    const columns = files(page).getByRole("list", { name: "Columns of output" });
    await expect(columns.getByRole("listitem")).toHaveCount(2);
    await columns.locator("[data-file-column]").filter({ hasText: "filed_year" }).focus();
    await page.keyboard.press("Alt+ArrowUp");
    await expect(columns.getByRole("listitem").first()).toContainText("filed_year");

    // A column of another card opens the Bring over dialog, which asks how rows pair.
    await row(page, "firms.csv", "firm_name").click();
    const bring = page.getByRole("dialog", { name: "Bring over from firms.csv onto cases.csv" });
    await expect(bring).toBeVisible();
    await bring.getByLabel("Through a link already drawn").check();
    await bring.getByLabel("Take the first").check();
    await bring.getByRole("button", { name: "Bring over" }).click();
    await expect(columns.getByRole("listitem")).toHaveCount(3);
    await expect(columns.getByRole("img", { name: "Brought over through 1" })).toBeVisible();

    // Link with the keyboard: sp500.csv's gvkey with cases.csv's gvkey, from a list.
    await page.keyboard.press("l");
    await row(page, "sp500.csv", "gvkey").focus();
    await page.keyboard.press("Enter");
    const chooser = page.getByRole("dialog", { name: "Link with" });
    await chooser.getByLabel("Find a column").fill("gvkey");
    await chooser.getByRole("button", { name: /^gvkey\s*firms\.csv$/ }).click();
    await expect(page.getByRole("button", { name: /^Link 2: gvkey of sp500\.csv/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page.screenshot({ path: join(SCREENS, "plan-1440.png") });
    await expectNoAccessibilityViolations(page);

    // Everything comes back after a reload, saved by the folder's command.
    await page.reload();
    await expect(page.getByRole("button", { name: /^Link 1:/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Link 2:/ })).toBeVisible();
    await expect(columns.getByRole("listitem")).toHaveCount(3);
    await expect(runButton(page)).toBeEnabled();
  });

  test("proposed parts are dashed until accepted, and a removed card shows as problems", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const { sessionId, ids } = await signUpWithCanvas(page, "Proposals");
    const cases = ids["cases.csv"] ?? "";
    const firms = ids["firms.csv"] ?? "";
    const plan: Plan = emptyPlan();
    const ai = { status: "proposed", createdBy: "ai" } as const;
    plan.links.push({
      id: "l1",
      ...ai,
      number: 1,
      color: 0,
      left: { cardId: cases, columnId: "gvkey" },
      right: { cardId: firms, columnId: "gvkey" },
      rule: defaultRule("exact"),
      note: "",
    });
    plan.cards.push(
      {
        id: cases,
        ...by,
        name: null,
        origin: { kind: "dataset", datasetId: cases },
        steps: [
          { id: "s1", ...ai, tool: "formula", name: "next_year", expression: "[filed_year] + 1" },
        ],
      },
      {
        id: "count",
        ...ai,
        name: "firms counted",
        origin: {
          kind: "count",
          from: { cardId: firms, afterStep: null },
          groupBy: ["sic"],
          summaries: [{ id: "n", kind: "rows", column: null, name: "firms" }],
        },
        steps: [],
      },
    );
    plan.outputs.push({
      id: "f1",
      ...by,
      fileName: "panel",
      format: "csv",
      cardId: cases,
      columns: [{ id: "o1", ...ai, columnId: "case_id", name: null }],
      order: [],
      proposedFile: {
        status: "proposed",
        createdBy: "ai",
        fileName: "cases_panel",
        format: "xlsx",
      },
    });
    const current = await page.request.get(`/api/sessions/${sessionId}/plan`);
    const { revision } = (await current.json()) as { revision: number };
    expect(
      (
        await page.request.put(`/api/sessions/${sessionId}/plan`, { data: { plan, revision } })
      ).ok(),
    ).toBe(true);

    // Dashed: the line, the step, the derived card, and the file's column.
    await expect(page.getByRole("button", { name: /^Link 1: .*, proposed/ })).toBeVisible();
    const step = cardOf(page, "cases.csv")
      .getByRole("region", { name: "Steps of cases.csv" })
      .getByRole("listitem");
    await expect(step).toHaveClass(/border-dashed/);
    await expect(page.getByRole("article", { name: "Card firms counted, proposed" })).toHaveClass(
      /border-dashed/,
    );
    await expect(files(page)).toContainText(/Accept or reject the 5 dashed parts first\./);
    await page.screenshot({ path: join(SCREENS, "proposed-1440.png") });
    await expectNoAccessibilityViolations(page);

    await step.getByRole("button", { name: /^Accept step 1/ }).click();
    await expect(
      cardOf(page, "cases.csv").getByRole("button", { name: /^next_year/ }),
    ).toBeVisible();
    await page.getByRole("button", { name: /^Link 1:/ }).click();
    await page
      .getByRole("dialog", { name: "Link 1" })
      .getByRole("button", { name: "Reject link 1" })
      .click();
    await expect(page.getByRole("button", { name: /^Link 1:/ })).toHaveCount(0);
    await expect(files(page)).toContainText(/Accept or reject the 3 dashed parts first\./);

    // Removing the dataset a file is made from leaves the file, and the problems name it.
    await cardOf(page, "cases.csv")
      .getByRole("button", { name: "Remove cases.csv from the canvas" })
      .click();
    await cardOf(page, "cases.csv").getByRole("button", { name: "Remove", exact: true }).click();
    await expect(cardOf(page, "cases.csv")).toHaveCount(0);
    await expect(files(page).getByRole("list", { name: "Problems with the plan" })).toContainText(
      "is made from a dataset that is no longer on the canvas.",
    );
  });

  test("on a phone the output pane sits along the bottom and opens", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signUpWithCanvas(page, "Phone");
    await expect(cardOf(page, "cases.csv")).toBeVisible();
    await expect(files(page).getByRole("heading", { name: "Files" })).toBeVisible();
    await page.screenshot({ path: join(SCREENS, "plan-390.png") });
    await page.keyboard.press("o");
    await row(page, "cases.csv", "case_id").focus();
    await page.keyboard.press("Enter");
    await files(page).getByRole("button", { name: "Show" }).click();
    await expect(
      files(page).getByRole("list", { name: "Columns of output" }).getByRole("listitem"),
    ).toHaveCount(1);
    await page.screenshot({ path: join(SCREENS, "plan-390-open.png") });
    await expectNoAccessibilityViolations(page);
  });
});
