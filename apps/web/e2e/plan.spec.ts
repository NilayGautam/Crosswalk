import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import type { DatasetCard, Plan } from "@crosswalk/contract";
import { emptyPlan } from "@crosswalk/contract";
import { expect, type Locator, type Page, request, test } from "@playwright/test";
import { SERVER_URL } from "../playwright.config";

const PASSWORD = "a long enough password";
const SCREENS = join(import.meta.dirname, "..", "test-results", "screens");
let counter = 0;

async function signUpWithProject(page: Page, name: string): Promise<string> {
  counter += 1;
  await page.goto("/signup/");
  await page.getByLabel("Name").fill("Ada Researcher");
  await page.getByLabel("Email").fill(`planner${Date.now()}${counter}@example.com`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible();
  await page.getByLabel("New project").fill(name);
  await page.getByRole("button", { name: "Create project" }).click();
  const link = page.getByRole("link", { name });
  await expect(link).toBeVisible();
  const id = new URL((await link.getAttribute("href")) ?? "", SERVER_URL).searchParams.get("id");
  expect(id).toBeTruthy();
  return id as string;
}

function card(name: string, columns: string[]): DatasetCard {
  return {
    key: name,
    name,
    path: name,
    sheet: null,
    format: "csv",
    rowCount: 40,
    profiledRows: 40,
    columns: columns.map((column) => ({
      name: column,
      type: "text",
      nullRate: 0,
      distinctCount: 40,
      uniqueRate: 1,
      shape: "text, 4 to 9 characters",
    })),
  };
}

const CLI = { "user-agent": "crosswalk-cli/0.1.0 (Test Laptop; macOS)" };

/**
 * Puts made-up datasets on the project's canvas the way the command line tool
 * does: it links a device, opens a folder session, and the browser approves it.
 * Returns the datasets' ids by name.
 */
async function seedDatasets(page: Page, projectId: string): Promise<Record<string, string>> {
  // The command line tool has no browser cookies, so it gets a context of its own.
  const cli = await request.newContext({ baseURL: SERVER_URL, extraHTTPHeaders: CLI });
  const code = (await (
    await cli.post("/api/auth/device/code", {
      data: { client_id: "crosswalk-cli" },
    })
  ).json()) as { device_code: string; user_code: string };
  // The signed-in page confirms the code, as a person would on the device page.
  await page.evaluate(async (userCode) => {
    await fetch(`/api/auth/device?user_code=${userCode}`);
    await fetch("/api/auth/device/approve", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userCode }),
    });
  }, code.user_code);
  const token = (await (
    await cli.post("/api/auth/device/token", {
      data: {
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: code.device_code,
        client_id: "crosswalk-cli",
      },
    })
  ).json()) as { access_token: string };
  const opened = await cli.post("/api/folder-sessions", {
    headers: { authorization: `Bearer ${token.access_token}` },
    data: {
      folderKey: crypto.randomUUID(),
      folderName: "data",
      datasets: [
        card("cases.csv", ["case_id", "gvkey", "filed_year"]),
        card("firms.csv", ["gvkey", "firm_name", "sic"]),
        card("sp500.csv", ["gvkey", "ticker"]),
      ],
      notRead: [],
    },
  });
  expect(opened.status()).toBe(201);
  const { sessionId } = (await opened.json()) as { sessionId: string };
  await cli.dispose();
  const approved = await page.evaluate(
    async ([session, project]) =>
      (
        await fetch(`/api/folder-sessions/${session}/approve`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ projectId: project, confidentialKeys: [] }),
        })
      ).ok,
    [sessionId, projectId] as const,
  );
  expect(approved).toBe(true);
  const listed = await page.request.get(`/api/projects/${projectId}/datasets`);
  const { datasets } = (await listed.json()) as { datasets: { id: string; name: string }[] };
  return Object.fromEntries(datasets.map((dataset) => [dataset.name, dataset.id]));
}

async function expectNoAccessibilityViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(results.violations.map((violation) => `${violation.id}: ${violation.help}`)).toEqual([]);
}

function cardOf(page: Page, name: string): Locator {
  return page.getByRole("article", { name: `Dataset ${name}` });
}

function row(page: Page, dataset: string, column: string): Locator {
  return cardOf(page, dataset).locator("button[data-row]").filter({ hasText: column }).first();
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

const outputArea = (page: Page) => page.getByRole("complementary", { name: "The output file" });
const outputRows = (page: Page) => outputArea(page).getByRole("list", { name: "Output columns" });
const runButton = (page: Page) =>
  outputArea(page).getByRole("button", { name: "Run", exact: true });

test.describe("the plan", () => {
  test("draw a match, describe the file, and get it back after a reload", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const projectId = await signUpWithProject(page, "Panel of cases");
    const ids = await seedDatasets(page, projectId);
    await page.goto(`/project/?id=${projectId}`);
    await expect(cardOf(page, "sp500.csv")).toBeVisible();

    // An empty plan cannot run, and says why.
    await expect(outputArea(page).getByRole("heading", { name: "The output file" })).toBeVisible();
    await expect(runButton(page)).toBeDisabled();
    await expect(outputArea(page)).toContainText("Choose the main dataset");

    // Draw a match from gvkey on cases.csv to gvkey on firms.csv.
    await row(page, "cases.csv", "gvkey").hover();
    await drawMatch(
      page,
      handle(page, ids["cases.csv"] ?? "", "r", 1),
      handle(page, ids["firms.csv"] ?? "", "l", 0),
    );
    const label = page.getByRole("button", {
      name: /^Match 1: gvkey of cases\.csv and gvkey of firms\.csv/,
    });
    await expect(label).toBeVisible();

    // The new match opens. Make it a normalized ID that pads to 6 characters.
    const panel = page.getByRole("complementary", { name: "Match 1" });
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("radio", { name: /^Exact/ })).toBeChecked();
    await panel.getByRole("radio", { name: /^Normalized ID/ }).check();
    await panel.getByRole("checkbox", { name: "Padding with zeros to" }).check();
    await panel.getByRole("radio", { name: "Drop them" }).check();
    await panel.getByRole("button", { name: "Close the match" }).click();
    await expect(panel).toHaveCount(0);
    await label.click();
    await expect(panel.getByRole("radio", { name: /^Normalized ID/ })).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);

    // Add a column by clicking its Output button, and another with the keyboard.
    await row(page, "cases.csv", "case_id").hover();
    await cardOf(page, "cases.csv")
      .getByRole("button", { name: "Add case_id to the output" })
      .click();
    await row(page, "firms.csv", "firm_name").focus();
    await page.keyboard.press("a");
    await expect(outputRows(page).getByRole("listitem")).toHaveCount(2);
    const caseRow = outputRows(page).getByRole("listitem").filter({ hasText: "case_id" });
    const firmRow = outputRows(page).getByRole("listitem").filter({ hasText: "firm_name" });
    await expect(caseRow.getByRole("img", { name: "From the main dataset" })).toBeVisible();
    await expect(firmRow.getByRole("img", { name: "Through match 1" })).toBeVisible();

    // The output line shows only for the column pointed at.
    const line = page.locator("[data-output-line]");
    await expect(line).toHaveCount(0);
    await firmRow.hover();
    await expect(line).toHaveCount(1);
    await expect(line).toHaveAttribute("data-output-line", /.+/);
    await page.mouse.move(400, 820);
    await expect(line).toHaveCount(0);

    // Reorder with the keyboard: firm_name moves above case_id.
    await firmRow
      .getByRole("button", { name: /firm_name/ })
      .first()
      .focus();
    await expect(line).toHaveCount(1);
    await page.keyboard.press("Alt+ArrowUp");
    await expect(outputRows(page).getByRole("listitem").first()).toContainText("firm_name");

    // Match with the keyboard: sp500.csv's gvkey with cases.csv's gvkey.
    await row(page, "sp500.csv", "gvkey").focus();
    await page.keyboard.press("m");
    const finder = page.getByRole("combobox", { name: "Find a column" });
    await expect(finder).toBeFocused();
    await finder.fill("gvkey");
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("button", { name: /^Match 2: gvkey of sp500\.csv and gvkey of cases\.csv/ }),
    ).toBeVisible();
    await page.keyboard.press("Escape");

    // A formula column is checked while it is typed.
    await outputArea(page).getByRole("button", { name: "Add a formula column" }).click();
    const formulaForm = outputArea(page).getByRole("form", { name: "Add a formula column" });
    await formulaForm.getByLabel("Name").fill("late");
    await formulaForm.getByLabel("Formula").fill("[filed_year] >");
    await expect(formulaForm).toContainText("The formula ends too soon.");
    await expect(formulaForm.getByRole("button", { name: "Add the column" })).toBeDisabled();
    await formulaForm.getByLabel("Formula").fill("[filed_year] > 2015");
    await expect(formulaForm).toContainText("There is no output column called [filed_year]");
    await formulaForm.getByLabel("Formula").fill("[cases.csv].[filed_year] > 2015");
    await expect(formulaForm).toContainText("The formula reads correctly.");
    await formulaForm.getByRole("button", { name: "Add the column" }).click();
    await expect(outputRows(page).getByRole("listitem")).toHaveCount(3);
    await expect(
      outputRows(page).getByRole("listitem").filter({ hasText: "late" }).getByRole("img", {
        name: "A formula",
      }),
    ).toBeVisible();

    // A row rule.
    const ruleForm = outputArea(page).getByRole("form", {
      name: "Keep rows where a formula is true",
    });
    await ruleForm.getByLabel("Keep rows where").fill("[cases.csv].[filed_year] >= 2010");
    await ruleForm.getByRole("button", { name: "Add the rule" }).click();
    await expect(outputArea(page).getByRole("list", { name: "Row rules" })).toContainText(
      "Keep rows where [cases.csv].[filed_year] >= 2010",
    );

    // The first column chose the main dataset, so the plan is complete.
    await expect(outputArea(page).getByLabel("Rows start from")).toHaveValue(
      ids["cases.csv"] ?? "",
    );
    await outputArea(page).getByLabel("One row is").fill("one case");
    await expect(runButton(page)).toBeEnabled();
    await expect(outputArea(page)).toContainText("The plan is complete and ready to run.");

    // The plan reads back in plain words.
    await outputArea(page).getByText("Read the plan in plain words").click();
    await expect(outputArea(page)).toContainText("Start from every row of cases.csv.");
    await expect(outputArea(page)).toContainText(
      "Bring in firms.csv where cases.csv's gvkey equals firms.csv's gvkey after trimming spaces",
    );
    await expect(outputArea(page)).toContainText("(match 1); drop rows with no match");

    await row(page, "cases.csv", "gvkey").hover();
    await page.screenshot({ path: join(SCREENS, "plan-1440.png") });
    await firmRow.hover();
    await page.screenshot({ path: join(SCREENS, "plan-1440-output-line.png") });
    await expectNoAccessibilityViolations(page);
    await label.click();
    await page.screenshot({ path: join(SCREENS, "plan-1440-match-panel.png") });
    await expectNoAccessibilityViolations(page);

    // Everything is still there after a reload, once the last change is saved.
    await expect
      .poll(async () => {
        const stored = await page.request.get(`/api/projects/${projectId}/plan`);
        const { plan } = (await stored.json()) as { plan: Plan };
        return [plan.output.rowUnit, plan.output.columns.length, plan.output.rows.length];
      })
      .toEqual(["one case", 3, 1]);
    await page.reload();
    await expect(cardOf(page, "cases.csv")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Match 1: / })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Match 2: / })).toBeVisible();
    await expect(outputRows(page).getByRole("listitem")).toHaveText([
      /firm_name/,
      /case_id/,
      /late/,
    ]);
    await expect(outputArea(page).getByRole("list", { name: "Row rules" })).toContainText(
      "[cases.csv].[filed_year] >= 2010",
    );
    await expect(outputArea(page).getByLabel("One row is")).toHaveValue("one case");
    await expect(runButton(page)).toBeEnabled();
    await page.getByRole("button", { name: /^Match 1: / }).click();
    await expect(
      page
        .getByRole("complementary", { name: "Match 1" })
        .getByRole("radio", { name: /^Normalized ID/ }),
    ).toBeChecked();
  });

  test("proposed parts are dashed until accepted, and a removed card shows as problems", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const projectId = await signUpWithProject(page, "Proposals");
    const ids = await seedDatasets(page, projectId);
    const cases = ids["cases.csv"] ?? "";
    const firms = ids["firms.csv"] ?? "";
    const sp500 = ids["sp500.csv"] ?? "";
    const ai = { status: "proposed", createdBy: "ai" } as const;
    const plan: Plan = emptyPlan();
    plan.output.mainDatasetId = cases;
    plan.matches.push(
      {
        id: "m1",
        status: "confirmed",
        createdBy: "user",
        number: 1,
        color: 0,
        left: { datasetId: cases, column: "gvkey" },
        right: { datasetId: sp500, column: "gvkey" },
        kind: "exact",
        normalize: null,
        confirmWith: null,
        note: "",
        unmatched: "keep",
        multiple: "all",
      },
      {
        id: "m2",
        ...ai,
        number: 2,
        color: 1,
        left: { datasetId: cases, column: "gvkey" },
        right: { datasetId: firms, column: "gvkey" },
        kind: "exact",
        normalize: null,
        confirmWith: null,
        note: "",
        unmatched: "keep",
        multiple: "all",
      },
    );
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
        ...ai,
        name: "firm_name",
        source: { kind: "column", from: { datasetId: firms, column: "firm_name" }, viaMatch: "m2" },
      },
      {
        id: "c3",
        status: "confirmed",
        createdBy: "user",
        name: "ticker",
        source: { kind: "column", from: { datasetId: sp500, column: "ticker" }, viaMatch: "m1" },
      },
    );
    plan.output.rows.push({
      id: "r1",
      ...ai,
      kind: "where",
      expression: "[cases.csv].[gvkey] <> blank",
    });
    const saved = await page.request.put(`/api/projects/${projectId}/plan`, {
      data: { plan, revision: 0 },
    });
    expect(saved.ok()).toBe(true);

    await page.goto(`/project/?id=${projectId}`);
    const proposedLabel = page.getByRole("button", { name: /^Match 2: .*, proposed\./ });
    await expect(proposedLabel).toBeVisible();
    await expect(
      page
        .locator(".react-flow__edge")
        .filter({ has: page.locator('[style*="stroke-dasharray"]') }),
    ).toHaveCount(1);
    await expect(runButton(page)).toBeDisabled();
    await expect(outputArea(page)).toContainText("Accept or reject the 3 dashed parts first.");
    await page.screenshot({ path: join(SCREENS, "proposed-1440.png") });
    await expectNoAccessibilityViolations(page);

    await outputArea(page).getByRole("button", { name: "Accept the row rule" }).click();
    await outputArea(page).getByRole("button", { name: "Reject the column firm_name" }).click();
    await proposedLabel.click();
    await page.getByRole("button", { name: "Accept match 2" }).click();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("complementary", { name: "Match 2" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Match 2: .*, proposed\./ })).toHaveCount(0);
    await expect(runButton(page)).toBeEnabled();

    // Removing a card that the plan uses leaves problems that say so.
    const sp500Card = cardOf(page, "sp500.csv");
    await sp500Card.getByRole("button", { name: "Remove sp500.csv from the canvas" }).click();
    await sp500Card.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(sp500Card).toHaveCount(0);
    await expect(runButton(page)).toBeDisabled();
    await expect(outputArea(page)).toContainText(
      "Match 1 uses a dataset that is no longer on the canvas.",
    );
    await expect(outputArea(page)).toContainText(
      'Output column "ticker" uses a dataset that is no longer on the canvas.',
    );
    await expect(
      outputRows(page).getByRole("listitem").filter({ hasText: "ticker" }).getByRole("img", {
        name: "From a dataset that was removed",
      }),
    ).toBeVisible();
    await outputArea(page).getByRole("button", { name: "Remove match 1" }).click();
    await outputRows(page)
      .getByRole("listitem")
      .filter({ hasText: "ticker" })
      .getByRole("button", { name: "Remove ticker from the output" })
      .click();
    await expect(runButton(page)).toBeEnabled();
  });

  test("on a phone the output area sits along the bottom and opens", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const projectId = await signUpWithProject(page, "Phone");
    await seedDatasets(page, projectId);
    await page.goto(`/project/?id=${projectId}`);
    await expect(cardOf(page, "cases.csv")).toBeVisible();
    const area = outputArea(page);
    await expect(area.getByRole("heading", { name: "The output file" })).toBeVisible();
    await expect(runButton(page)).toBeVisible();
    await page.screenshot({ path: join(SCREENS, "plan-390.png") });
    await row(page, "cases.csv", "case_id").focus();
    await page.keyboard.press("a");
    await area.getByRole("button", { name: "Show" }).click();
    await expect(outputRows(page).getByRole("listitem")).toHaveCount(1);
    await page.screenshot({ path: join(SCREENS, "plan-390-open.png") });
    await expectNoAccessibilityViolations(page);
  });
});
