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

/** Whether two boxes on the screen overlap. */
async function overlaps(page: Page, a: string, b: string): Promise<boolean> {
  return page.evaluate(
    ([first, second]) => {
      const one = document.querySelector(first ?? "")?.getBoundingClientRect();
      const two = document.querySelector(second ?? "")?.getBoundingClientRect();
      if (one === undefined || two === undefined) {
        return true;
      }
      return (
        one.left < two.right && two.left < one.right && one.top < two.bottom && two.top < one.bottom
      );
    },
    [a, b],
  );
}

test.afterEach(stopCommands);

test.describe("the toolbar", () => {
  test("switches tools by click and by key, Classify and Extract among them, and Escape returns to Move", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    await openCanvas(page, "Tools", { "cases.csv": CASES, "firms.csv": FIRMS });
    const move = toolbar(page).getByRole("button", { name: "Move (V)" });
    await expect(move).toHaveAttribute("aria-pressed", "true");

    // Every tool shows its name, and pointing at one shows its key and what it does.
    for (const name of ["Move", "Link", "Bring over", "Spread over years", "Confidential"]) {
      await expect(toolbar(page).getByText(name, { exact: true })).toBeVisible();
    }
    await toolbar(page).getByRole("button", { name: "Dedupe (D)" }).hover();
    const tip = page.getByRole("tooltip");
    await expect(tip).toContainText("Dedupe");
    await expect(tip).toContainText("D");
    await expect(tip).toContainText("must not repeat");
    await page.mouse.move(700, 600);
    await expect(tip).toHaveCount(0);
    // The keyboard reaches the tools as one stop, and the arrow keys move between them with their tips.
    await move.focus();
    await page.keyboard.press("ArrowRight");
    const link = toolbar(page).getByRole("button", { name: "Link (L)" });
    await expect(link).toBeFocused();
    await expect(tip).toContainText("Link");
    await expect(link).toHaveAttribute("aria-describedby", /.+/);
    await page.keyboard.press("End");
    await expect(toolbar(page).getByRole("button", { name: "Output (O)" })).toBeFocused();
    await expect(move).toHaveAttribute("aria-pressed", "true");
    await move.focus();
    await move.blur();

    // The canvas carries no library's credit in its corner; the README gives it.
    await expect(page.getByRole("link", { name: "React Flow" })).toHaveCount(0);
    await expect(page.getByText("React Flow")).toHaveCount(0);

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

    // Classify and Extract, the AI steps, are switched on and picked up like any tool.
    const classify = toolbar(page).getByRole("button", { name: /^Classify \(I\)/ });
    const extract = toolbar(page).getByRole("button", { name: /^Extract \(X\)/ });
    await expect(classify).not.toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("i");
    await expect(classify).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("x");
    await expect(extract).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await expect(move).toHaveAttribute("aria-pressed", "true");
    await page.screenshot({ path: join(SCREENS, "toolbar-1440.png") });
    await expectNoAccessibilityViolations(page);

    // On a phone every tool is still named, and the strip scrolls sideways to the rest.
    await page.mouse.move(10, 600);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(toolbar(page).getByText("Move", { exact: true })).toBeVisible();
    await page.keyboard.press("o");
    await expect(toolbar(page).getByRole("button", { name: "Output (O)" })).toBeInViewport({
      ratio: 0.95,
    });
    await page.screenshot({ path: join(SCREENS, "toolbar-390.png") });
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
    // A long dialog opens at its top.
    await expect(bring.getByText("Which columns come over?")).toBeInViewport({ ratio: 1 });
    // Columns are check boxes, drawn square; ways of pairing are single choices, drawn round.
    const column = bring.getByRole("checkbox", { name: "firm_name" });
    await expect(column).toBeChecked();
    expect(await column.evaluate((box) => getComputedStyle(box).borderRadius)).toBe("0px");
    const exactly = bring.getByRole("radio", { name: /^Exactly/ });
    expect(await exactly.evaluate((box) => getComputedStyle(box).borderRadius)).toBe("50%");
    await bring.getByLabel("Exactly").check();
    await bring.getByLabel("Key in cases.csv").selectOption({ label: "gvkey" });
    await bring.getByLabel("Key in firms.csv").selectOption({ label: "gvkey" });
    // The counts come from the folder's command, and only counts.
    const paired = bring.locator("dl").first();
    await expect(paired).toContainText(/Pairs found\s*4/);
    await expect(paired).toContainText(/Rows with none\s*1/);
    // The arrow keys move between the answers of one question, as with any radio.
    await bring.getByRole("radio", { name: /^Count them/ }).check();
    await page.keyboard.press("ArrowUp");
    await expect(bring.getByRole("radio", { name: /^Keep them all/ })).toBeChecked();
    await page.keyboard.press("ArrowUp");
    await expect(bring.getByRole("radio", { name: /^Take the first/ })).toBeChecked();
    await expect(bring.getByRole("radio", { name: /^Count them/ })).not.toBeChecked();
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
    const groupBy = dialog(page).getByRole("group", { name: "Group by" });
    await expect(groupBy.getByRole("listitem")).toHaveText(["gvkey"]);
    await expect(groupBy.getByRole("checkbox")).toHaveCount(0);
    await dialog(page).getByRole("button", { name: "Make the card" }).click();
    const counted = card(page, "Card cases.csv by gvkey");
    await expect(counted).toBeVisible();
    // A new card is brought wholly into view.
    await expect(counted).toBeInViewport({ ratio: 1 });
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
    // It is placed with room to grow, so the Output tool's strip does not push it out of view.
    await expect(counted).toBeInViewport({ ratio: 1 });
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
    // The match evidence finds padding is in use, and a key on two firm rows is not a merge.
    const evidence = bring.getByRole("table", { name: "Rows with a partner under each cleaning" });
    await expect(evidence.getByRole("row", { name: /^All of these/ })).toContainText(/4\s*0/);
    await expect(bring).toContainText("Suggested: Padded with zeros to 6.");
    await evidence.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SCREENS, "bring-evidence-1440.png") });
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
    // The warning is brought fully into view, clear of the dialog's foot.
    await expect(bring.getByRole("note")).toBeInViewport({ ratio: 1 });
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
    // The panel opens at its top, and the canvas moves the two cards out from under it.
    await expect(panel.getByText("What kind of link is it?")).toBeInViewport({ ratio: 1 });
    for (const name of ["people.csv", "firms.csv"]) {
      await expect
        .poll(() => overlaps(page, `article[aria-label^="Dataset ${name}"]`, "[role='dialog']"))
        .toBe(false);
      await expect(card(page, `Dataset ${name}`)).toBeInViewport({ ratio: 1 });
    }
    await panel.getByLabel("Name match").check();
    // It first asks how far matching goes, as a ladder of radios the arrow keys move along.
    const reach = panel.getByRole("group", { name: "How far should matching go?" });
    const cleaned = reach.getByRole("radio", { name: /^Also after cleaning/ });
    await expect(cleaned).toBeChecked();
    await expect(panel.getByRole("checkbox", { name: "Strip punctuation" })).toBeChecked();
    await cleaned.focus();
    await page.keyboard.press("ArrowUp");
    await expect(reach.getByRole("radio", { name: /^Same name only/ })).toBeChecked();
    // Same name only cleans nothing, so the cleanings are not asked.
    await expect(panel.getByRole("checkbox", { name: "Strip punctuation" })).toHaveCount(0);
    await page.keyboard.press("ArrowDown");
    await expect(cleaned).toBeChecked();
    await expect(panel.getByRole("group", { name: "Which cleanings?" })).toBeVisible();
    // Taking off every cleaning compares names as written, which is Same name only.
    for (const cleaning of [
      "Ignore upper and lower case",
      "Strip punctuation",
      "Strip legal suffixes such as Inc, Corp, and LLC",
      "Collapse extra spaces",
    ]) {
      await panel.getByRole("checkbox", { name: cleaning }).click();
    }
    await expect(reach.getByRole("radio", { name: /^Same name only/ })).toBeChecked();
    await cleaned.check();
    await expect(panel.getByRole("checkbox", { name: "Strip punctuation" })).toBeChecked();
    // Reviewed pairs and where decisions are kept are folded under More options.
    const kept = panel.getByText("Where should each row's match decision be kept?");
    await expect(kept).toBeHidden();
    await panel.getByText("More options").click();
    await expect(kept).toBeVisible();
    // It stays open while its settings change, even back to the ones it opens closed on.
    await panel.getByLabel("Also add the match source and reason as columns").check();
    await panel.getByLabel("Keep each row's match decision in the run's folder").check();
    await expect(kept).toBeVisible();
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
    await panel.getByLabel("The identifiers alone, with no name match").check();
    await panel.getByRole("button", { name: "Remove identifier 1" }).click();
    await panel.getByRole("button", { name: "Add an identifier" }).click();
    await expect(panel.getByLabel("The name agrees and no identifier disagrees")).toBeChecked();
    await panel.getByLabel("In people.csv").selectOption({ label: "state" });
    await panel.getByLabel("In firms.csv").selectOption({ label: "state" });
    await expect(panel).toContainText(/Pairs found\s*\d/);
    await page.screenshot({ path: join(SCREENS, "name-match-1440.png") });
    await expectNoAccessibilityViolations(page);
    await panel.getByRole("button", { name: "Done" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // Clicking the line's number opens the same settings again.
    await page.locator("[data-link-id]").first().click();
    await expect(dialog(page)).toContainText("How far should matching go?");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: join(SCREENS, "name-match-390.png") });
  });

  test("a name match asks how far matching goes, and counts what fuzzy matching would add", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    const people = ["employer", "Northwind Trader", "Contosso", "Fabrikam", ""].join("\n");
    await openCanvas(page, "Depth", { "people.csv": people, "firms.csv": FIRMS });
    await page.keyboard.press("l");
    await row(page, "Dataset people.csv", "employer").click();
    await row(page, "Dataset firms.csv", "firm_name").click();
    const panel = dialog(page);
    await panel.getByLabel("Name match").check();
    const question = panel.getByRole("group", { name: "How far should matching go?" });
    await expect(question.getByLabel(/^Also after cleaning/)).toBeChecked();
    await expect(question.getByLabel(/^Also ask an AI/)).toBeEnabled();
    await question.getByLabel(/^Also close names/).check();
    const close = panel.getByRole("group", { name: "How similar is close enough?" });
    const similarity = close.getByLabel(/Match the closest name when it is at least/);
    await expect(similarity).toHaveValue("0.90");
    // The cleaning is asked before the similarity, in the order matching runs.
    await expect(panel.getByRole("group", { name: "Which cleanings?" })).toBeVisible();
    // Both misspellings are one letter off, which the typos scorer counts as alike.
    await expect(close).toContainText("At this similarity it would match 2 more rows.");
    await similarity.fill("2");
    await expect(close).toContainText("A similarity is from 0 to 1.");
    await similarity.fill("0.9");
    // The lexical matching plan: the kind of names is asked with Crosswalk's guess
    // from the column names, and each scorer has a switch and a weight.
    const kind = panel.getByRole("group", { name: "What kind of names are these?" });
    await expect(kind.getByLabel("Kind of names")).toHaveValue("organizations");
    await expect(kind).toContainText("Crosswalk guessed Companies and organizations");
    const scoring = panel.getByRole("group", { name: "How are close names scored?" });
    for (const scorer of ["Accents", "Word order", "Initials", "Nicknames", "Typos"]) {
      await expect(scoring.getByRole("checkbox", { name: new RegExp(`^${scorer}`) })).toBeChecked();
    }
    const typos = scoring.getByLabel("Weight of typos");
    await expect(typos).toHaveValue("0.92");
    await typos.fill("2");
    await expect(scoring).toContainText("A weight is from 0 to 1.");
    await typos.fill("0.92");
    // By spelling alone, only the nearer misspelling is at least 0.9 alike; at 0.8 the other one is too.
    await scoring.getByRole("checkbox", { name: /^Typos/ }).uncheck();
    await expect(typos).toBeDisabled();
    await expect(close).toContainText("At this similarity it would match 1 more row.");
    await similarity.fill("0.8");
    await expect(close).toContainText("At this similarity it would match 2 more rows.");
    await scoring.getByRole("checkbox", { name: /^Typos/ }).check();
    await close.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SCREENS, "match-depth-1440.png") });
    await expectNoAccessibilityViolations(page);
    // Ignoring case no longer, the misspellings are further from the firms' names.
    await panel.getByRole("checkbox", { name: "Ignore upper and lower case" }).uncheck();
    await expect(similarity).toHaveValue("0.80");
    await expect(close).toContainText(/At this similarity it would match/);
    await page.setViewportSize({ width: 390, height: 844 });
    await question.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SCREENS, "match-depth-390.png") });
    await close.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SCREENS, "match-depth-close-390.png") });
    // Asking an AI keeps the cleaning on, folded under Advanced with where close names are found.
    await page.setViewportSize({ width: 1440, height: 900 });
    await question.getByLabel(/^Also ask an AI/).check();
    await expect(similarity).toHaveCount(0);
    await expect(panel.getByRole("checkbox", { name: "Strip punctuation" })).toBeHidden();
    await panel.getByText("More options", { exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SCREENS, "match-ai-folded-1440.png") });
    await panel.getByText("Advanced", { exact: true }).click();
    await expect(panel.getByRole("checkbox", { name: "Strip punctuation" })).toBeChecked();
    await expect(panel.getByLabel("Find close names among")).toHaveValue("cleaned");
    await expect(scoring.getByLabel("Weight of typos")).toHaveValue("0.92");
    await panel.getByLabel("Find close names among").selectOption("raw");
    await panel.getByLabel("Find close names among").selectOption("cleaned");
    await expect(panel.getByRole("checkbox", { name: "Strip punctuation" })).toBeVisible();
    await panel.getByLabel("Find close names among").scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SCREENS, "match-ai-advanced-1440.png") });
    await question.getByLabel(/^Same name only/).check();
    await expect(panel.getByRole("checkbox", { name: "Strip punctuation" })).toHaveCount(0);
  });

  test("a link's panel shows the match evidence and applies the suggested cleaning in one click", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    await openCanvas(page, "Evidence", { "cases.csv": CASES, "firms.csv": FIRMS });
    await page.keyboard.press("l");
    await row(page, "Dataset cases.csv", "gvkey").click();
    await row(page, "Dataset firms.csv", "gvkey").click();
    const panel = dialog(page);
    await panel.getByLabel(/^Normalized ID/).check();
    const table = panel.getByRole("table", { name: "Rows with a partner under each cleaning" });
    // Only padding the keys to six digits pairs every case with a firm, so it is suggested.
    await expect(table.getByRole("row", { name: /^Padded with zeros to 6/ })).toContainText("4");
    await expect(table.getByRole("row", { name: /^As written/ })).toContainText("2");
    await expect(panel).toContainText("Suggested: Padded with zeros to 6.");
    await table.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SCREENS, "match-evidence-1440.png") });
    await expectNoAccessibilityViolations(page);
    await panel.getByRole("button", { name: "Use this cleaning" }).click();
    await expect(panel.getByLabel("Pad with zeros to")).toHaveValue("6");
    await expect(panel.getByRole("button", { name: "Use this cleaning" })).toHaveCount(0);
    await expect(
      table.getByRole("row", { name: /^Padded with zeros to 6\s*in use/ }),
    ).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await table.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SCREENS, "match-evidence-390.png") });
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
    // Only the chosen columns are listed, each with a cross; the rest wait in a select.
    const dedupe = dialog(page);
    await expect(dedupe.getByRole("listitem")).toHaveText(["gvkey"]);
    await expect(dedupe.getByRole("checkbox")).toHaveCount(0);
    const add = dedupe.getByLabel("Add another column");
    await expect(add.getByRole("option")).toHaveText(["Choose a column", "case_id", "filed_year"]);
    await add.selectOption({ label: "filed_year" });
    await dedupe.getByRole("button", { name: "Add", exact: true }).click();
    await expect(dedupe.getByRole("listitem")).toHaveText(["gvkey", "filed_year"]);
    await expect(add.getByRole("option")).toHaveText(["Choose a column", "case_id"]);
    await page.screenshot({ path: join(SCREENS, "columns-chosen-1440.png") });
    await expectNoAccessibilityViolations(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: join(SCREENS, "columns-chosen-390.png") });
    await page.setViewportSize({ width: 1440, height: 900 });
    await dedupe.getByRole("button", { name: "Remove filed_year" }).click();
    await expect(dedupe.getByRole("listitem")).toHaveText(["gvkey"]);
    await expect(add).toBeFocused();
    await dedupe.getByRole("button", { name: "Remove the repeats" }).click();
    await page.keyboard.press("r");
    await card(page, "Dataset cases.csv").locator("header button").first().click();
    await dialog(page).getByLabel("Seed").fill("7");
    // A field cleared is not a zero: nothing is drawn until it holds a number.
    await dialog(page).getByRole("spinbutton", { name: "Rows" }).fill("");
    await expect(dialog(page).getByRole("button", { name: "Draw the sample" })).toBeDisabled();
    await dialog(page).getByRole("spinbutton", { name: "Rows" }).fill("100");
    await dialog(page).getByRole("button", { name: "Draw the sample" }).click();
    await page.keyboard.press("s");
    await row(page, "Dataset more.csv", "case_id").click();
    // The column split is listed as chosen, with no cross, and others can be added to it.
    const split = dialog(page).getByRole("group", { name: "Columns to split" });
    await expect(split.getByRole("listitem")).toHaveText(["case_id"]);
    await expect(split.getByRole("button", { name: "Remove case_id" })).toHaveCount(0);
    await expect(split.getByLabel("Add another column").getByRole("option")).toHaveText([
      "Choose a column",
      "gvkey",
      "filed_year",
    ]);
    await dialog(page).getByLabel("A comma").check();
    await dialog(page).getByRole("button", { name: "Make the card" }).click();
    const steps = card(page, "Dataset cases.csv").getByRole("region", {
      name: "Steps of cases.csv",
    });
    await expect(steps.getByRole("listitem")).toHaveText([
      /Dedupe on gvkey/,
      /Sample 100 rows, seed 7/,
    ]);
    await expect(card(page, "Card more.csv by case_id")).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
    await page.screenshot({ path: join(SCREENS, "derived-cards-1440.png") });
    await expectNoAccessibilityViolations(page);
  });

  test("a new card dragged before its plan is saved stays where it was dropped", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    await openCanvas(page, "Early", { "cases.csv": CASES, "more.csv": CASES });
    // The plan that holds the new card is saved only when this is let go.
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/sessions/*/plan", async (route) => {
      if (route.request().method() === "PUT") {
        await gate;
      }
      await route.continue();
    });
    await page.keyboard.press("a");
    await card(page, "Dataset cases.csv").locator("header button").first().click();
    await card(page, "Dataset more.csv").locator("header button").first().click();
    await dialog(page).getByRole("button", { name: "Make the card" }).click();
    const made = card(page, "Card cases.csv and more.csv");
    await expect(made).toBeVisible();
    await page.keyboard.press("Escape");

    const offset = async () => {
      const [one, two] = await Promise.all([
        made.boundingBox(),
        card(page, "Dataset cases.csv").boundingBox(),
      ]);
      return (one?.y ?? 0) - (two?.y ?? 0);
    };
    const first = await made.boundingBox();
    if (first === null) {
      throw new Error("The new card has no position.");
    }
    const initial = await offset();
    await page.mouse.move(first.x + 60, first.y + 20);
    await page.mouse.down();
    await page.mouse.move(first.x + 60, first.y + 140, { steps: 8 });
    await page.mouse.move(first.x + 60, first.y + 260, { steps: 8 });
    await page.mouse.up();
    const dropped = await offset();
    expect(dropped - initial).toBeGreaterThan(100);

    const moved = page.waitForResponse(
      (response) => response.request().method() === "PATCH" && response.ok(),
    );
    release();
    await moved;
    await page.reload();
    await expect(card(page, "Card cases.csv and more.csv")).toBeVisible();
    expect(Math.abs((await offset()) - dropped)).toBeLessThan(20);
  });
});
