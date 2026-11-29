import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { FakeTypeSafe } from "./fake-typesafe";
import {
  expectNoAccessibilityViolations,
  openCanvas,
  SCREENS,
  signUp,
  stopCommands,
} from "./helpers";

const TYPESAFE_KEY = "ts-made-up-key-for-the-e2e-matcher-HJKL";

const PEOPLE = ["employer", "Northwind Trader", "Contosso", "Fabrikam", ""].join("\n");
const FIRMS = [
  "gvkey,firm_name,state",
  "001001,Northwind Traders Inc,WA",
  "001002,Contoso Ltd,NY",
  "",
].join("\n");

const card = (page: Page, name: string) => page.locator(`article[aria-label^="${name}"]`).first();
const row = (page: Page, cardName: string, column: string) =>
  card(page, cardName).locator("button[data-column-id]:not([disabled])", {
    hasText: new RegExp(`^(\\d+)?${column}`),
  });
const files = (page: Page) => page.getByRole("complementary", { name: "Files" });
const button = (page: Page, name: string) => files(page).getByRole("button", { name });

let fake: FakeTypeSafe;
const before = process.env.CROSSWALK_TYPESAFE_URL;

test.beforeEach(async () => {
  fake = await FakeTypeSafe.start();
  fake.validKeys.add(TYPESAFE_KEY);
  // The command the test starts reads it, and calls the stand-in instead of TypeSafe.
  process.env.CROSSWALK_TYPESAFE_URL = FakeTypeSafe.url;
});

test.afterEach(async () => {
  await stopCommands();
  await fake.close();
  if (before === undefined) {
    delete process.env.CROSSWALK_TYPESAFE_URL;
  } else {
    process.env.CROSSWALK_TYPESAFE_URL = before;
  }
});

test.describe("the AI matcher", () => {
  test("is chosen on the deeper panel, estimated, and run through a stand-in for System One", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    await page
      .getByRole("navigation", { name: "Account" })
      .getByRole("link", { name: "AI keys" })
      .click();
    const typesafe = page
      .getByRole("listitem")
      .filter({ has: page.getByRole("heading", { name: "TypeSafe" }) });
    await typesafe.getByRole("button", { name: "Add a key for TypeSafe" }).click();
    await typesafe.getByRole("textbox", { name: "TypeSafe key" }).fill(TYPESAFE_KEY);
    await typesafe.getByRole("button", { name: "Save" }).click();
    await expect(typesafe).toContainText(/ending in\s*HJKL/);

    const { terminal } = await openCanvas(page, "Matcher", {
      "people.csv": PEOPLE,
      "firms.csv": FIRMS,
    });
    await page.keyboard.press("o");
    await row(page, "Dataset people.csv", "employer").click();
    await row(page, "Dataset firms.csv", "gvkey").click();
    const bring = page.getByRole("dialog", { name: "Bring over from firms.csv onto people.csv" });
    await bring.getByLabel("By the built-in name match").check();
    await bring.getByLabel("Key in people.csv").selectOption({ label: "employer" });
    await bring.getByLabel("Key in firms.csv").selectOption({ label: "firm_name" });
    const depth = bring.getByRole("group", { name: "How far should matching go?" });
    await depth.getByLabel(/^Then an AI step/).check();

    // The deeper panel: three kinds of matcher, each model with its requests and cost.
    const matcher = bring.getByRole("region", { name: "Which matcher?" });
    await expect(matcher.getByRole("group", { name: "System 1 matches" })).toBeVisible();
    await expect(
      matcher.getByRole("group", { name: "Cheaper models that explain each decision" }),
    ).toBeVisible();
    await expect(
      matcher.getByRole("group", { name: "More expensive models that explain each decision" }),
    ).toBeVisible();
    const systemOne = matcher.getByRole("radio", { name: /^TypeSafe System One, TypeSafe/ });
    // The rules leave all three names without a partner: about one request each.
    await expect(matcher).toContainText("About 3 requests for this match");
    await expect(matcher).toContainText("Its price per request is not confirmed yet.");
    await expect(
      matcher.getByRole("radio", { name: /^Claude Haiku 5\.5, Anthropic/ }),
    ).toBeDisabled();
    await expect(matcher).toContainText(
      "Needs your Anthropic key, which you can add on the AI keys page.",
    );
    await systemOne.check();
    await expect(
      depth.getByLabel(/^Match the closest name without asking the AI/),
    ).not.toBeChecked();
    await matcher.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SCREENS, "ai-matcher-1440.png") });
    await expectNoAccessibilityViolations(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await depth.getByLabel(/^Then an AI step/).scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SCREENS, "ai-step-390.png") });
    await matcher.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SCREENS, "ai-matcher-390.png") });
    await expectNoAccessibilityViolations(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await bring.getByLabel("Take the first").check();
    await bring.getByRole("button", { name: "Bring over" }).click();
    await expect(bring).toHaveCount(0);

    // The estimate lists the columns the matcher would send, and asks for each.
    await button(page, "Run").click();
    await expect(files(page).getByRole("heading", { name: "The estimate" })).toBeVisible();
    const sends = files(page).getByRole("list", { name: "What each AI step sends" });
    await expect(sends).toContainText("Bring over 1 from firms.csv onto people.csv (AI match)");
    await expect(sends).toContainText("TypeSafe System One, TypeSafe");
    await expect(sends).toContainText(
      "This estimate found 2 distinct names to ask the AI about. Its price per request is not confirmed yet, so the cost is not shown.",
    );
    expect(fake.requests).toEqual([]);
    for (const column of ["employer", "firm_name"]) {
      await sends
        .getByRole("group", { name: column })
        .getByRole("radio", { name: "Send values" })
        .check();
    }
    await sends.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SCREENS, "ai-match-estimate-1440.png") });
    await button(page, "Estimate again").click();
    await expect(files(page).getByRole("heading", { name: "The estimate" })).toBeVisible();
    await expect(button(page, "Write the files")).toBeEnabled();
    expect(fake.requests).toEqual([]);

    // The run asks the stand-in once for each name, and the matches it chose are written.
    await button(page, "Write the files").click();
    await expect(files(page).getByRole("heading", { name: "The files are written" })).toBeVisible();
    await expect(files(page)).toContainText("2 by the AI");
    expect(fake.requests).toHaveLength(2);
    for (const request of fake.requests) {
      expect(request.key).toBe(TYPESAFE_KEY);
      expect(Object.keys(request.body.state.rows[0] ?? {})).toEqual(
        expect.arrayContaining(["near: employer", "candidate 1: firm_name"]),
      );
    }
    const path =
      (await files(page)
        .getByText(/^crosswalk\/.*\.csv$/)
        .textContent()) ?? "";
    const written = readFileSync(join(terminal.folder, path), "utf8").trim().split("\n");
    expect(written).toEqual([
      "employer,gvkey",
      "Northwind Trader,001001",
      "Contosso,001002",
      "Fabrikam,",
    ]);
  });
});
