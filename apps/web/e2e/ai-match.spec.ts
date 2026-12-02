import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { FAKE_ANTHROPIC_PORT } from "../playwright.config";
import { FakeAnthropic } from "./fake-anthropic";
import { FakeOpenRouter } from "./fake-openrouter";
import {
  expectNoAccessibilityViolations,
  openCanvas,
  SCREENS,
  signUp,
  stopCommands,
} from "./helpers";

const OPENROUTER_KEY = "sk-or-v1-made-up-key-for-the-e2e-matcher-HJKL";
const ANTHROPIC_KEY = "sk-ant-api03-made-up-key-for-the-e2e-judge-QRST";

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

let fake: FakeOpenRouter;
let claude: FakeAnthropic;
const before = {
  openrouter: process.env.CROSSWALK_OPENROUTER_URL,
  anthropic: process.env.CROSSWALK_ANTHROPIC_URL,
};

test.beforeEach(async () => {
  fake = await FakeOpenRouter.start();
  fake.validKeys.add(OPENROUTER_KEY);
  claude = await FakeAnthropic.start();
  claude.validKeys.add(ANTHROPIC_KEY);
  // The command the test starts reads them, and calls the stand-ins instead of the providers.
  process.env.CROSSWALK_OPENROUTER_URL = FakeOpenRouter.url;
  process.env.CROSSWALK_ANTHROPIC_URL = `http://127.0.0.1:${FAKE_ANTHROPIC_PORT}`;
});

test.afterEach(async () => {
  await stopCommands();
  await fake.close();
  await claude.close();
  for (const [name, value] of [
    ["CROSSWALK_OPENROUTER_URL", before.openrouter],
    ["CROSSWALK_ANTHROPIC_URL", before.anthropic],
  ] as const) {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
});

/** Adds a key for a provider on the AI keys page, from the account's navigation. */
async function addKey(page: Page, provider: "OpenRouter" | "Anthropic", key: string) {
  await page
    .getByRole("navigation", { name: "Account" })
    .getByRole("link", { name: "AI keys" })
    .click();
  const item = page
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name: provider }) });
  await item.getByRole("button", { name: `Add a key for ${provider}` }).click();
  await item.getByRole("textbox", { name: `${provider} key` }).fill(key);
  await item.getByRole("button", { name: "Save" }).click();
  await expect(item).toContainText(new RegExp(`ending in\\s*${key.slice(-4)}`));
}

/** Draws a Bring over of firms onto people, paired by a name match that ends with the Decider. */
async function bringByTheMatcher(page: Page) {
  await page.keyboard.press("o");
  await row(page, "Dataset people.csv", "employer").click();
  await row(page, "Dataset firms.csv", "gvkey").click();
  const bring = page.getByRole("dialog", { name: "Bring over from firms.csv onto people.csv" });
  await bring.getByLabel("By the built-in name match").check();
  await bring.getByLabel("Key in people.csv").selectOption({ label: "employer" });
  await bring.getByLabel("Key in firms.csv").selectOption({ label: "firm_name" });
  const depth = bring.getByRole("group", { name: "How far should matching go?" });
  await depth.getByLabel(/^Also ask an AI/).check();
  const matcher = bring.getByRole("region", { name: "Which matcher?" });
  await matcher
    .getByRole("radio", { name: /^Perplexity Decider V1\.3 \(free\), OpenRouter/ })
    .check();
  await bring.getByLabel("Take the first").check();
  await bring.getByRole("button", { name: "Bring over" }).click();
  await expect(bring).toHaveCount(0);
}

test.describe("the AI matcher", () => {
  test("is chosen on the deeper panel, estimated, and run through a stand-in for OpenRouter", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    await page
      .getByRole("navigation", { name: "Account" })
      .getByRole("link", { name: "AI keys" })
      .click();
    const openrouter = page
      .getByRole("listitem")
      .filter({ has: page.getByRole("heading", { name: "OpenRouter" }) });
    await expect(openrouter).toContainText(
      "Used by AI name matching through Perplexity's Decider.",
    );
    // A key OpenRouter refuses is not kept, and the reason is said in plain words.
    await openrouter.getByRole("button", { name: "Add a key for OpenRouter" }).click();
    await openrouter
      .getByRole("textbox", { name: "OpenRouter key" })
      .fill("sk-or-v1-made-up-key-openrouter-refuses-ZZZZ");
    await openrouter.getByRole("button", { name: "Save" }).click();
    await expect(openrouter).toContainText(
      "OpenRouter did not accept this key. Check that you copied all of it and that it has not been turned off.",
    );
    await openrouter.getByRole("textbox", { name: "OpenRouter key" }).fill(OPENROUTER_KEY);
    await openrouter.getByRole("button", { name: "Save" }).click();
    await expect(openrouter).toContainText(/ending in\s*HJKL/);
    await page.screenshot({ path: join(SCREENS, "ai-keys-openrouter-1440.png") });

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
    await depth.getByLabel(/^Also ask an AI/).check();

    // The deeper panel: three kinds of matcher, each model with its requests and cost.
    const matcher = bring.getByRole("region", { name: "Which matcher?" });
    await expect(matcher.getByRole("group", { name: "System 1 matches" })).toBeVisible();
    await expect(
      matcher.getByRole("group", { name: "Cheaper models that explain each decision" }),
    ).toBeVisible();
    await expect(
      matcher.getByRole("group", { name: "More expensive models that explain each decision" }),
    ).toBeVisible();
    const decider = matcher.getByRole("radio", {
      name: /^Perplexity Decider V1\.3 \(free\), OpenRouter/,
    });
    // The rules leave all three names without a partner: about one request each.
    await expect(matcher).toContainText("About 3 requests for this match");
    await expect(matcher).toContainText("About 3 requests for this match, free; 50 a day.");
    await expect(matcher).toContainText(
      "A crosswalk command installed before OpenRouter was added cannot run it; install the command again to update it.",
    );
    await expect(
      matcher.getByRole("radio", { name: /^Claude Haiku 5\.5, Anthropic/ }),
    ).toBeDisabled();
    await expect(matcher).toContainText(
      "Needs your Anthropic key, which you can add on the AI keys page.",
    );
    await decider.check();
    // With an AI step, fuzzy matching only finds candidates: there is no similarity to match at.
    await expect(bring.getByLabel(/Match the closest name when it is at least/)).toHaveCount(0);
    await matcher.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SCREENS, "ai-matcher-1440.png") });
    await expectNoAccessibilityViolations(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await depth.getByLabel(/^Also ask an AI/).scrollIntoViewIfNeeded();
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
    await expect(sends).toContainText("Perplexity Decider V1.3 (free), OpenRouter");
    await expect(sends).toContainText(
      "OpenRouter passes these columns on to Perplexity, which makes this model.",
    );
    await expect(sends).toContainText(
      "This estimate found 2 distinct names to ask the AI about, at no cost with the model it was made with.",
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
    // A match with AI decisions has no audit until one is chosen.
    const audits = files(page).getByRole("list", { name: "How each step is audited" });
    await audits.getByRole("radio", { name: /^No audit/ }).check();
    await button(page, "Estimate again").click();
    await expect(files(page).getByRole("heading", { name: "The estimate" })).toBeVisible();
    await expect(button(page, "Write the files")).toBeEnabled();
    expect(fake.requests).toEqual([]);

    // The free daily limit is met after one answer: the run stops and says what to do.
    fake.answersLeftToday = 1;
    await button(page, "Write the files").click();
    await expect(files(page)).toContainText(
      "OpenRouter's free limit for today is used up. Try again tomorrow; questions already answered are not asked again.",
    );
    expect(fake.requests).toHaveLength(1);
    expect(fake.limited).toBe(1);
    await page.screenshot({ path: join(SCREENS, "ai-match-daily-limit-1440.png") });

    // The next day Try again asks only the name still unanswered.
    fake.answersLeftToday = null;
    await button(page, "Try again").click();
    await expect(files(page).getByRole("heading", { name: "The estimate" })).toBeVisible();
    // The run asks the stand-in once for each name, and the matches it chose are written.
    await button(page, "Write the files").click();
    await expect(files(page).getByRole("heading", { name: "The files are written" })).toBeVisible();
    await expect(files(page)).toContainText("2 by the AI");
    expect(fake.requests).toHaveLength(2);
    expect(fake.limited).toBe(1);
    for (const request of fake.requests) {
      expect(request.key).toBe(OPENROUTER_KEY);
      expect(request.body.model).toBe("perplexity/pplx-decider-v1.3:free");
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
    await expect(files(page)).toContainText("Not audited.");
  });

  test("a link with an AI step brings a column in one click, and its matcher is asked for on the estimate screen and offered on the link", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    await addKey(page, "OpenRouter", OPENROUTER_KEY);
    await openCanvas(page, "Linked", { "people.csv": PEOPLE, "firms.csv": FIRMS });
    await page.keyboard.press("l");
    await row(page, "Dataset people.csv", "employer").click();
    await row(page, "Dataset firms.csv", "firm_name").click();
    const panel = page.getByRole("dialog", { name: "Link 1" });
    await panel.getByLabel("Name match").check();
    await panel
      .getByRole("group", { name: "How far should matching go?" })
      .getByLabel(/^Also ask an AI/)
      .check();
    await panel
      .getByRole("group", { name: /more than one partner, what comes over\?/ })
      .getByRole("radio", { name: /^The first partner's value/ })
      .check();
    await panel.getByRole("button", { name: "Done" }).click();

    await page.keyboard.press("o");
    await row(page, "Dataset people.csv", "employer").click();
    await row(page, "Dataset firms.csv", "gvkey").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // The one-click Bring over has no matcher yet, so the estimate screen asks for it.
    await button(page, "Run").click();
    await expect(files(page).getByRole("heading", { name: "The estimate" })).toBeVisible();
    const sends = files(page).getByRole("list", { name: "What each AI step sends" });
    await expect(sends).toContainText("Bring over 1 from firms.csv onto people.csv (AI match)");

    // The link's panel now offers the matcher, since a Bring over uses the link.
    await page.getByRole("button", { name: /^Link 1:/ }).click();
    await expect(
      page.getByRole("dialog", { name: "Link 1" }).getByRole("region", { name: "Which matcher?" }),
    ).toBeVisible();
  });

  test("is audited wide by a second model, and its accuracy is shown in the output pane", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    await addKey(page, "OpenRouter", OPENROUTER_KEY);
    await addKey(page, "Anthropic", ANTHROPIC_KEY);
    const { terminal } = await openCanvas(page, "Audited", {
      "people.csv": PEOPLE,
      "firms.csv": FIRMS,
    });
    await bringByTheMatcher(page);

    await button(page, "Run").click();
    await expect(files(page).getByRole("heading", { name: "The estimate" })).toBeVisible();
    const sends = files(page).getByRole("list", { name: "What each AI step sends" });
    for (const column of ["employer", "firm_name"]) {
      await sends
        .getByRole("group", { name: column })
        .getByRole("radio", { name: "Send values" })
        .check();
    }
    // Every audit is offered with its sample and cost, and none is chosen for it.
    const audits = files(page).getByRole("list", { name: "How each step is audited" });
    const choices = audits.getByRole("radiogroup", {
      name: "Audit of Bring over 1 from firms.csv onto people.csv",
    });
    for (const kind of ["Deep", "Wide", "Custom", "By hand", "No audit"]) {
      await expect(choices.getByRole("radio", { name: new RegExp(`^${kind}`) })).not.toBeChecked();
    }
    await expect(audits).toContainText("Choose how this match is audited.");
    await choices.getByRole("radio", { name: /^Wide/ }).check();
    await expect(audits.getByLabel("Judge", { exact: true })).toHaveValue(
      "anthropic/claude-haiku-5-5",
    );
    await expect(audits).toContainText("judged by Claude Haiku 5.5, less than $0.01.");
    await expect(audits).toContainText(
      "The matcher, Perplexity Decider V1.3 (free), OpenRouter, cannot judge its own answers.",
    );
    await audits.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SCREENS, "audit-choices-1440.png") });
    await expectNoAccessibilityViolations(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await audits.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SCREENS, "audit-choices-390.png") });
    await page.setViewportSize({ width: 1440, height: 900 });
    await button(page, "Estimate again").click();
    await expect(files(page).getByRole("heading", { name: "The estimate" })).toBeVisible();
    await expect(button(page, "Write the files")).toBeEnabled();
    expect(fake.requests).toEqual([]);
    expect(claude.requests).toEqual([]);

    // The run matches through the Decider, then the judge sees the same columns, with the key.
    await button(page, "Write the files").click();
    await expect(files(page).getByRole("heading", { name: "The files are written" })).toBeVisible();
    await expect(files(page)).toContainText(
      "Accuracy 100% (34 to 100%), judged by Claude Haiku 5.5 on 2 sampled rows.",
    );
    expect(claude.requests).toHaveLength(2);
    for (const request of claude.requests) {
      expect(request.key).toBe(ANTHROPIC_KEY);
      expect(request.body.model).toBe("claude-haiku-5-5");
      expect(JSON.stringify(request.body.messages)).toContain("candidate 1: firm_name");
    }
    await files(page).getByText("By group").click();
    await expect(files(page)).toContainText("Matches the AI made");
    await expect(files(page)).toContainText("No close name");
    const record = JSON.parse(
      readFileSync(
        join(
          terminal.folder,
          (
            (await files(page)
              .getByText(/^crosswalk\/.*\/runs\/[^/]+$/)
              .textContent()) ?? ""
          ).trim(),
          "run.json",
        ),
        "utf8",
      ),
    ) as { audits: { kind: string; seed: number; correct: number }[] };
    expect(record.audits[0]).toMatchObject({ kind: "wide", correct: 2 });
    expect(JSON.stringify(record)).not.toContain(ANTHROPIC_KEY);
    await files(page)
      .getByText(/^Accuracy 100%/)
      .scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SCREENS, "audit-accuracy-1440.png") });
    await expectNoAccessibilityViolations(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await files(page)
      .getByText(/^Accuracy 100%/)
      .scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SCREENS, "audit-accuracy-390.png") });
  });
});
