import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Plan } from "@crosswalk/contract";
import { expect, type Page, test } from "@playwright/test";
import { openCanvas, SCREENS, signUp, stopCommands } from "./helpers";

const CASES = ["case_id,gvkey,conm", "C-1,1001,Alpha", "C-2,1002,Beta", "C-3,9999,Gamma", ""].join(
  "\n",
);
const FIRMS = [
  "gvkey,tic,conm,sic,naics,region",
  "1001,AAA,Alpha Inc,111,N1,R1",
  "1002,BBB,Beta Inc,222,N2,R2",
  "",
].join("\n");
const RATINGS = ["firm_key,rating,outlook", "1001,AA,stable", "1002,BB,watch", ""].join("\n");

const card = (page: Page, name: string) => page.locator(`article[aria-label^="${name}"]`).first();
const row = (page: Page, cardName: string, column: string) =>
  card(page, cardName).locator("button[data-column-id]:not([disabled])", {
    hasText: new RegExp(`^(\\d+)?${column}`),
  });
const files = (page: Page) => page.getByRole("complementary", { name: "Files" });
const dialog = (page: Page) => page.getByRole("dialog");
const said = (page: Page, words: string) => page.getByText(words, { exact: false });

async function planOf(page: Page, sessionId: string): Promise<Plan> {
  const got = await page.request.get(`/api/sessions/${sessionId}/plan`);
  return ((await got.json()) as { plan: Plan }).plan;
}

/** The saved plan once it satisfies `ready`; the canvas saves a moment after an edit. */
async function savedPlan(page: Page, sessionId: string, ready: (plan: Plan) => boolean) {
  await expect.poll(async () => ready(await planOf(page, sessionId))).toBe(true);
  return planOf(page, sessionId);
}

/** Every Bring over step of the plan: its card, far card and columns. */
function brings(plan: Plan) {
  return plan.cards.flatMap((item) =>
    item.steps.flatMap((step) =>
      step.tool === "bring_over" ? [{ card: item.id, columns: step.columns }] : [],
    ),
  );
}

/** Brings tic of firms onto cases through the dialog, exactly on gvkey, taking the first. */
async function bringTic(page: Page) {
  await row(page, "Dataset firms.csv", "tic").click();
  const bring = dialog(page);
  await expect(bring).toBeVisible();
  await bring.getByLabel("Exactly").check();
  await bring.getByLabel("Key in cases.csv").selectOption({ label: "gvkey" });
  await bring.getByLabel("Key in firms.csv").selectOption({ label: "gvkey" });
  await bring.getByRole("radio", { name: /^Take the first/ }).check();
  await bring.getByRole("button", { name: "Bring over" }).click();
  await expect(dialog(page)).toHaveCount(0);
}

/** Makes a Bring over of one firms column onto cases through the tool, exactly on gvkey. */
async function bringVia(page: Page, column: string, several: RegExp) {
  await page.keyboard.press("b");
  await row(page, "Dataset firms.csv", column).click();
  await card(page, "Dataset cases.csv").locator("header button").first().click();
  const bring = dialog(page);
  await bring.getByLabel("Exactly").check();
  await bring.getByLabel("Key in cases.csv").selectOption({ label: "gvkey" });
  await bring.getByLabel("Key in firms.csv").selectOption({ label: "gvkey" });
  await bring.getByRole("radio", { name: several }).check();
  await bring.getByRole("button", { name: "Bring over" }).click();
  await expect(dialog(page)).toHaveCount(0);
}

async function writeFile(
  page: Page,
  folder: string,
  name: string,
  unaudited = false,
): Promise<string> {
  await files(page).getByRole("button", { name: "Run", exact: true }).click();
  await expect(files(page).getByRole("heading", { name: "The estimate" })).toBeVisible();
  // A name match asks how its judgments are audited before anything is written.
  if (unaudited) {
    await files(page)
      .getByRole("radio", { name: /^No audit/ })
      .check();
    // The choice changes the plan under the estimate, which is made again.
    await files(page).getByRole("button", { name: "Estimate again" }).click();
  }
  await files(page).getByRole("button", { name: "Write the files" }).click();
  await expect(files(page).getByRole("heading", { name: "The files are written" })).toBeVisible();
  const runs = join(folder, "crosswalk", "panel", "runs");
  const [run] = readdirSync(runs);
  return readFileSync(join(runs, run ?? "", name), "utf8");
}

test.afterEach(stopCommands);

test.describe("a later column joins the file's Bring over", () => {
  test("by pointer, keyboard and the strip, through the one accepted link, written unchanged", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    const { sessionId, terminal } = await openCanvas(page, "Panel", {
      "cases.csv": CASES,
      "firms.csv": FIRMS,
    });
    await page.keyboard.press("l");
    await row(page, "Dataset cases.csv", "gvkey").click();
    await row(page, "Dataset firms.csv", "gvkey").click();
    await page.getByRole("button", { name: "Done" }).click();
    await page.keyboard.press("o");
    await row(page, "Dataset cases.csv", "case_id").click();

    // The first column of the other card opens the dialog with the one accepted link first, chosen.
    await row(page, "Dataset firms.csv", "tic").click();
    const bring = dialog(page);
    await expect(bring).toContainText("already says how the rows pair");
    const ways = bring.getByRole("radio", { name: /^(Exactly|By |Through)/ });
    await expect(ways.first()).toHaveAccessibleName(/^Through a link already drawn/);
    await expect(ways.first()).toBeChecked();
    await page.screenshot({ path: join(SCREENS, "join-link-first-1440.png") });
    await bring.getByRole("radio", { name: /^Take the first/ }).check();
    await bring.getByRole("button", { name: "Bring over" }).click();
    await expect(dialog(page)).toHaveCount(0);

    // A pointer click joins it with no dialog; so do the keyboard and a name the card has not.
    await row(page, "Dataset firms.csv", "sic").click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(said(page, "Brought sic of firms.csv")).toBeAttached();
    await expect(said(page, "match 1")).toBeAttached();
    await row(page, "Dataset firms.csv", "naics").focus();
    await page.keyboard.press("Enter");
    await expect(dialog(page)).toHaveCount(0);
    await expect(said(page, "Brought naics of firms.csv")).toBeAttached();

    // A name the file's card has opens the dialog and changes nothing.
    await row(page, "Dataset firms.csv", "conm").click();
    await expect(dialog(page)).toBeVisible();
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    // So does the strip, which would bring gvkey and conm too: all or none.
    await card(page, "Dataset firms.csv")
      .getByRole("button", { name: /^Put all/ })
      .click();
    await expect(dialog(page)).toBeVisible();
    await dialog(page).getByRole("button", { name: "Cancel" }).click();

    const plan = await savedPlan(page, sessionId, (p) => brings(p)[0]?.columns.length === 3);
    expect(brings(plan)).toHaveLength(1);
    expect(await writeFile(page, terminal.folder, "output.csv")).toBe(
      ["case_id,tic,sic,naics", "C-1,AAA,111,N1", "C-2,BBB,222,N2", "C-3,,,", ""].join("\n"),
    );
  });

  test("the strip joins every column of the card when none has a name the file's card has", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    const { sessionId, terminal } = await openCanvas(page, "Panel", {
      "cases.csv": CASES,
      "ratings.csv": RATINGS,
    });
    await page.keyboard.press("o");
    await row(page, "Dataset cases.csv", "case_id").click();
    await row(page, "Dataset ratings.csv", "rating").click();
    const bring = dialog(page);
    await bring.getByLabel("Exactly").check();
    await bring.getByLabel("Key in cases.csv").selectOption({ label: "gvkey" });
    await bring.getByLabel("Key in ratings.csv").selectOption({ label: "firm_key" });
    await bring.getByRole("radio", { name: /^Take the first/ }).check();
    await bring.getByRole("button", { name: "Bring over" }).click();
    await card(page, "Dataset ratings.csv")
      .getByRole("button", { name: /^Put all/ })
      .click();
    await expect(dialog(page)).toHaveCount(0);
    const plan = await savedPlan(page, sessionId, (p) => brings(p)[0]?.columns.length === 3);
    expect(brings(plan)).toHaveLength(1);
    const written = await writeFile(page, terminal.folder, "output.csv");
    expect(written.split("\n")[0]).toBe("case_id,rating,firm_key,outlook");
    expect(written).toContain("C-1,AA,1001,stable");
  });

  test("a card a Bring over made grows its own Bring over", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    const { sessionId, terminal } = await openCanvas(page, "Panel", {
      "cases.csv": CASES,
      "firms.csv": FIRMS,
    });
    await page.keyboard.press("b");
    await row(page, "Dataset firms.csv", "tic").click();
    await card(page, "Dataset cases.csv").locator("header button").first().click();
    const bring = dialog(page);
    await bring.getByLabel("Exactly").check();
    await bring.getByLabel("Key in cases.csv").selectOption({ label: "gvkey" });
    await bring.getByLabel("Key in firms.csv").selectOption({ label: "gvkey" });
    await bring.getByLabel("Keep them all as extra rows").check();
    await bring.getByLabel(/^A new card beside/).check();
    await bring.getByRole("button", { name: "Bring over" }).click();
    const made = "Card cases.csv with firms.csv";
    await expect(card(page, made)).toBeVisible();
    await page.keyboard.press("o");
    await row(page, made, "case_id").click();
    await row(page, made, "tic").click();
    await row(page, "Dataset firms.csv", "sic").click();
    await expect(dialog(page)).toHaveCount(0);
    const columns = (p: Plan) => {
      const origin = p.cards.find((item) => item.origin.kind === "bring_over")?.origin;
      return origin?.kind === "bring_over" ? origin.columns.length : 0;
    };
    const plan = await savedPlan(page, sessionId, (p) => columns(p) === 2);
    expect(brings(plan)).toHaveLength(0);
    // The column already brought keeps its values, and the new one sits after it.
    expect(await writeFile(page, terminal.folder, "output.csv")).toBe(
      ["case_id,tic,sic", "C-1,AAA,111", "C-2,BBB,222", "C-3,,", ""].join("\n"),
    );

    // A second Bring over onto the made card leaves two to choose from, so the next column asks.
    await page.keyboard.press("b");
    await row(page, "Dataset firms.csv", "naics").click();
    await card(page, made).locator("header button").first().click();
    const second = dialog(page);
    await second.getByLabel("Exactly").check();
    await second.getByLabel("Key in firms.csv").selectOption({ label: "gvkey" });
    await second.getByLabel(/^Key in cases\.csv with firms\.csv/).selectOption({ label: "gvkey" });
    await second.getByRole("radio", { name: /^Take the first/ }).check();
    await second.getByRole("button", { name: "Bring over" }).click();
    await expect(dialog(page)).toHaveCount(0);
    await page.keyboard.press("o");
    await row(page, "Dataset firms.csv", "region").click();
    await expect(dialog(page)).toBeVisible();
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
  });
});

test.describe("the dialog opens when existing output would change", () => {
  test("a later Clean renamed the name away, or a Stack made after has it", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    await openCanvas(page, "Panel", { "cases.csv": CASES, "firms.csv": FIRMS });
    await page.keyboard.press("o");
    await row(page, "Dataset cases.csv", "case_id").click();
    await bringTic(page);
    await page.keyboard.press("e");
    await row(page, "Dataset cases.csv", "conm").click();
    await dialog(page).getByLabel("Rename to").fill("old_conm");
    await dialog(page).getByRole("button", { name: "Clean", exact: true }).click();
    const before = await files(page).getByRole("article").allInnerTexts();
    await page.keyboard.press("o");
    await row(page, "Dataset firms.csv", "conm").click();
    await expect(dialog(page)).toBeVisible();
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    expect(await files(page).getByRole("article").allInnerTexts()).toEqual(before);

    // A Stack made after the Bring over, from cases and firms, has firms' sic.
    await page.keyboard.press("a");
    await card(page, "Dataset cases.csv").locator("header button").first().click();
    await card(page, "Dataset firms.csv").locator("header button").first().click();
    await dialog(page).getByRole("button", { name: "Make the card" }).click();
    await page.keyboard.press("o");
    await row(page, "Dataset firms.csv", "sic").click();
    await expect(dialog(page)).toBeVisible();
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    expect(await files(page).getByRole("article").allInnerTexts()).toEqual(before);
  });

  test("a counting Bring over is not one to grow, so the dialog opens", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    const { sessionId } = await openCanvas(page, "Panel", {
      "cases.csv": CASES,
      "firms.csv": FIRMS,
    });
    await page.keyboard.press("o");
    await row(page, "Dataset cases.csv", "case_id").click();
    await bringVia(page, "tic", /^Count them/);
    await page.keyboard.press("o");
    await row(page, "Dataset firms.csv", "sic").click();
    await expect(dialog(page)).toBeVisible();
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    const plan = await savedPlan(page, sessionId, (p) => brings(p).length === 1);
    expect(brings(plan).map((item) => item.columns.length)).toEqual([1]);
  });

  test("two Bring overs from the same card are not one to grow, so the dialog opens", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    const { sessionId } = await openCanvas(page, "Panel", {
      "cases.csv": CASES,
      "firms.csv": FIRMS,
    });
    await page.keyboard.press("o");
    await row(page, "Dataset cases.csv", "case_id").click();
    await bringVia(page, "sic", /^Take the first/);
    await bringVia(page, "naics", /^Take the first/);
    await page.keyboard.press("o");
    await row(page, "Dataset firms.csv", "tic").click();
    await expect(dialog(page)).toBeVisible();
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    const plan = await savedPlan(page, sessionId, (p) => brings(p).length === 2);
    expect(brings(plan).map((item) => item.columns.length)).toEqual([1, 1]);
  });

  test("a name renamed away before the Bring over joins in one click", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    const { sessionId, terminal } = await openCanvas(page, "Panel", {
      "cases.csv": CASES,
      "firms.csv": FIRMS,
    });
    await page.keyboard.press("e");
    await row(page, "Dataset cases.csv", "conm").click();
    await dialog(page).getByLabel("Rename to").fill("old_conm");
    await dialog(page).getByRole("button", { name: "Clean", exact: true }).click();
    await page.keyboard.press("o");
    await row(page, "Dataset cases.csv", "case_id").click();
    await bringTic(page);
    await row(page, "Dataset firms.csv", "conm").click();
    await expect(dialog(page)).toHaveCount(0);
    const plan = await savedPlan(page, sessionId, (p) => brings(p)[0]?.columns.length === 2);
    expect(brings(plan)).toHaveLength(1);
    const written = await writeFile(page, terminal.folder, "output.csv");
    expect(written).toContain("case_id,tic,conm");
    expect(written).toContain("C-1,AAA,Alpha Inc");
  });

  test("a Stack made before the Bring over does not stop the one click", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    const { sessionId } = await openCanvas(page, "Panel", {
      "cases.csv": CASES,
      "firms.csv": FIRMS,
    });
    await page.keyboard.press("a");
    await card(page, "Dataset cases.csv").locator("header button").first().click();
    await card(page, "Dataset firms.csv").locator("header button").first().click();
    await dialog(page).getByRole("button", { name: "Make the card" }).click();
    await page.keyboard.press("o");
    await row(page, "Dataset cases.csv", "case_id").click();
    await bringTic(page);
    await row(page, "Dataset firms.csv", "sic").click();
    await expect(dialog(page)).toHaveCount(0);
    const plan = await savedPlan(page, sessionId, (p) => brings(p)[0]?.columns.length === 2);
    expect(brings(plan)).toHaveLength(1);
    expect(plan.cards.filter((item) => item.origin.kind === "stack")).toHaveLength(1);
  });
});

test.describe("the Bring over dialog's way of pairing", () => {
  test("lists the link first and chooses none with two links, and no link way with none", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    await openCanvas(page, "Panel", { "cases.csv": CASES, "firms.csv": FIRMS });
    const open = async () => {
      await page.keyboard.press("b");
      await row(page, "Dataset firms.csv", "tic").click();
      await card(page, "Dataset cases.csv").locator("header button").first().click();
      return dialog(page);
    };
    let bring = await open();
    await expect(bring.getByLabel("Through a link already drawn")).toHaveCount(0);
    await expect(bring.getByRole("button", { name: "Bring over" })).toBeDisabled();
    await expect(
      bring.getByRole("radio", { name: /^(Exactly|By |Within)/ }).first(),
    ).not.toBeChecked();
    await bring.getByRole("button", { name: "Cancel" }).click();

    await page.keyboard.press("l");
    await row(page, "Dataset cases.csv", "gvkey").click();
    await row(page, "Dataset firms.csv", "gvkey").click();
    await page.getByRole("button", { name: "Done" }).click();
    await page.keyboard.press("l");
    await row(page, "Dataset cases.csv", "conm").click();
    await row(page, "Dataset firms.csv", "conm").click();
    await page.getByRole("button", { name: "Done" }).click();
    bring = await open();
    const ways = bring.getByRole("radio", { name: /^(Exactly|By |Within|Through)/ });
    await expect(ways.first()).toHaveAccessibleName(/^Through a link already drawn/);
    await expect(ways.first()).not.toBeChecked();
    await expect(bring.getByRole("button", { name: "Bring over" })).toBeDisabled();
  });
});

test.describe("a link's answer to several partners", () => {
  // CROS-63 part 2: the link asks once; each linked column then takes one click.
  test("is asked on the link, brings columns in one click, and a changed answer reaches the Bring over", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    const { sessionId, terminal } = await openCanvas(page, "Panel", {
      "cases.csv": CASES,
      "firms.csv": FIRMS,
    });
    await page.keyboard.press("l");
    await row(page, "Dataset cases.csv", "gvkey").click();
    await row(page, "Dataset firms.csv", "gvkey").click();
    const question = page.getByRole("group", { name: /more than one partner, what comes over\?/ });
    await expect(question).toBeVisible();
    await expect(question.getByRole("radio", { checked: true })).toHaveCount(0);
    await question.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SCREENS, "link-several-question-1440.png") });
    await question.getByRole("radio", { name: /^The first partner's value/ }).check();
    await page.getByRole("button", { name: "Done" }).click();

    await page.keyboard.press("o");
    await row(page, "Dataset cases.csv", "case_id").click();
    await row(page, "Dataset firms.csv", "tic").click();
    await expect(dialog(page)).toHaveCount(0);
    await row(page, "Dataset firms.csv", "sic").click();
    await expect(dialog(page)).toHaveCount(0);
    const made = await savedPlan(page, sessionId, (p) => brings(p)[0]?.columns.length === 2);
    expect(brings(made)).toHaveLength(1);
    expect(made.links[0]?.several).toBe("first");

    await page.locator("[data-link-id]").first().click();
    await page.getByRole("radio", { name: /^Every partner's value, listed in one cell/ }).check();
    await page.getByRole("button", { name: "Done" }).click();
    const changed = await savedPlan(page, sessionId, (p) =>
      p.cards.some((c) => c.steps.some((s) => s.tool === "bring_over" && s.multiple === "list")),
    );
    expect(changed.links[0]?.several).toBe("list");
    // The file the run writes has the columns the one clicks brought, paired through the link.
    expect(await writeFile(page, terminal.folder, "output.csv")).toBe(
      ["case_id,tic,sic", "C-1,AAA,111", "C-2,BBB,222", "C-3,,", ""].join("\n"),
    );
  });

  test("a first Bring over made in the dialog through the link is the link's answer", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    const { sessionId } = await openCanvas(page, "Panel", {
      "cases.csv": CASES,
      "firms.csv": FIRMS,
    });
    await page.keyboard.press("l");
    await row(page, "Dataset cases.csv", "gvkey").click();
    await row(page, "Dataset firms.csv", "gvkey").click();
    await page.getByRole("button", { name: "Done" }).click();
    await page.keyboard.press("o");
    await row(page, "Dataset cases.csv", "case_id").click();
    await row(page, "Dataset firms.csv", "tic").click();
    const bring = dialog(page);
    await expect(bring).toContainText("becomes link 1's answer, and its other Bring overs");
    await bring.getByText(/becomes link 1's answer/).scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SCREENS, "bring-hint-link-answer-1440.png") });
    await bring.getByRole("radio", { name: /^Take the first/ }).check();
    await bring.getByRole("button", { name: "Bring over" }).click();
    const plan = await savedPlan(page, sessionId, (p) => brings(p).length === 1);
    expect(plan.links[0]?.several).toBe("first");
  });

  test("through a name match with close names, each column takes one click and the run writes the file", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    const defendants = [
      "case_id,defendant",
      "D-1,Northwind Trader",
      "D-2,Contosso",
      "D-3,Nobody Corp",
      "",
    ].join("\n");
    const companies = [
      "company_name,tic,sic",
      "Northwind Trader,AAA,111",
      "Contoso,BBB,222",
      "",
    ].join("\n");
    const { terminal } = await openCanvas(page, "Panel", {
      "defendants.csv": defendants,
      "companies.csv": companies,
    });
    await page.keyboard.press("l");
    await row(page, "Dataset defendants.csv", "defendant").click();
    await row(page, "Dataset companies.csv", "company_name").click();
    const panel = dialog(page);
    await panel.getByLabel("Name match").check();
    await panel.getByLabel(/^Also close names/).check();
    await panel
      .getByRole("group", { name: /more than one partner, what comes over\?/ })
      .getByRole("radio", { name: /^The first partner's value/ })
      .check();
    await page.getByRole("button", { name: "Done" }).click();

    await page.keyboard.press("o");
    await row(page, "Dataset defendants.csv", "case_id").click();
    await row(page, "Dataset companies.csv", "tic").click();
    await expect(dialog(page)).toHaveCount(0);
    await row(page, "Dataset companies.csv", "sic").click();
    await expect(dialog(page)).toHaveCount(0);
    expect(await writeFile(page, terminal.folder, "output.csv", true)).toBe(
      ["case_id,tic,sic", "D-1,AAA,111", "D-2,BBB,222", "D-3,,", ""].join("\n"),
    );
  });
});
