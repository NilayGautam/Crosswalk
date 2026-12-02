import { join } from "node:path";
import {
  DEFAULT_AI_MATCH,
  DEFAULT_FUZZY,
  DEFAULT_NAME_MATCH,
  emptyPlan,
  type Plan,
} from "@crosswalk/contract";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { FAKE_ANTHROPIC_PORT } from "../playwright.config";
import { FakeAnthropic } from "./fake-anthropic";
import { FakeOpenRouter } from "./fake-openrouter";
import {
  expectNoAccessibilityViolations,
  openCanvas,
  SCREENS,
  savePlan,
  signUp,
  stopCommands,
} from "./helpers";

const OPENROUTER_KEY = "sk-or-v1-made-up-key-for-the-e2e-writer-HJKL";
const ANTHROPIC_KEY = "sk-ant-api03-made-up-key-for-the-e2e-writer-QRST";
/** Scrolls the panel to its end, where the note and the instructions are. */
const toEnd = (panel: Locator) =>
  panel
    .locator("[data-match-instructions]")
    .evaluate((element) => element.scrollIntoView({ block: "end" }));

const NOTE = "Same active ingredient, whatever the brand or the maker.";
const WRITTEN = {
  sameWhen: "Two names are the same entity when they name the same active ingredient.",
  notSame: ["A combination product", "A different ingredient with a similar name"],
  identifiers: "",
  unsure: "Choose none when the names do not show the ingredient.",
};

const DRUGS = ["brand", "Tylenol", "Advil", ""].join("\n");
const PRODUCTS = ["product,code", "Acetaminophen 500 mg,001", "Ibuprofen 200 mg,002", ""].join(
  "\n",
);
const by = { status: "confirmed", createdBy: "user" } as const;

let fake: FakeOpenRouter;
let claude: FakeAnthropic;
const before = process.env.CROSSWALK_ANTHROPIC_URL;

test.beforeEach(async () => {
  fake = await FakeOpenRouter.start();
  fake.validKeys.add(OPENROUTER_KEY);
  claude = await FakeAnthropic.start();
  claude.validKeys.add(ANTHROPIC_KEY);
  claude.answer = () => WRITTEN;
  process.env.CROSSWALK_ANTHROPIC_URL = `http://127.0.0.1:${FAKE_ANTHROPIC_PORT}`;
});

test.afterEach(async () => {
  await stopCommands();
  await fake.close();
  await claude.close();
  if (before === undefined) {
    delete process.env.CROSSWALK_ANTHROPIC_URL;
  } else {
    process.env.CROSSWALK_ANTHROPIC_URL = before;
  }
});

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

/** A name match link of the brands to the products with an AI step, and a Bring over through it. */
function plan(drugs: string, products: string): Plan {
  const made = emptyPlan();
  made.links.push({
    id: "l1",
    ...by,
    number: 1,
    color: 0,
    left: { cardId: drugs, columnId: "brand" },
    right: { cardId: products, columnId: "product" },
    rule: {
      kind: "name_match",
      normalize: null,
      confirmWith: null,
      nameMatch: {
        ...DEFAULT_NAME_MATCH,
        depth: { fuzzy: { ...DEFAULT_FUZZY, matchAt: null }, ai: DEFAULT_AI_MATCH },
      },
      window: null,
    },
    note: "",
  });
  made.cards.push({
    id: drugs,
    ...by,
    name: null,
    origin: { kind: "dataset", datasetId: drugs },
    steps: [
      {
        id: "b1",
        ...by,
        tool: "bring_over",
        far: products,
        columns: ["code"],
        pairing: { kind: "link", linkId: "l1" },
        multiple: "first",
        number: 1,
        color: 0,
        restored: [],
      },
    ],
  });
  made.runChoices = {
    aiSteps: {
      b1: {
        provider: "openrouter",
        model: "perplexity/pplx-decider-v1.3:free",
        columns: [
          { columnId: "brand", send: "value" },
          { columnId: "product", send: "value" },
        ],
      },
    },
    audits: { b1: { kind: "none", judge: null, seed: 1 } },
  };
  return made;
}

test("a link's note is written into instructions for its matcher, read before any run, and out of date once the note changes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUp(page);
  await addKey(page, "OpenRouter", OPENROUTER_KEY);
  const { sessionId, ids } = await openCanvas(page, "Instructions", {
    "drugs.csv": DRUGS,
    "products.csv": PRODUCTS,
  });
  await savePlan(page, sessionId, plan(ids["drugs.csv"] ?? "", ids["products.csv"] ?? ""));
  await page.reload();

  await page.getByRole("button", { name: /^Link 1:/ }).click();
  const panel = page.getByRole("dialog", { name: "Link 1" });
  const note = panel.getByLabel("What counts as a match");
  await note.fill(NOTE);
  const write = panel.getByRole("button", { name: "Write instructions from this note" });

  // With no Anthropic key, the matcher is sent the note as written, and says so.
  await expect(write).toBeDisabled();
  await expect(panel).toContainText("Add an Anthropic key on the AI keys page");
  await toEnd(panel);
  await page.screenshot({ path: join(SCREENS, "instructions-no-key-1440.png") });

  await page.goto("/");
  await addKey(page, "Anthropic", ANTHROPIC_KEY);
  await page.goBack();
  await page.goBack();
  await page.getByRole("button", { name: /^Link 1:/ }).click();
  await expect(write).toBeEnabled();
  // The cost line comes from the registry: 1,800 tokens in and 3,000 out on Opus 5.5.
  await expect(panel).toContainText(
    "Claude Opus 5.5 writes instructions for System 1 from your note",
  );
  await expect(panel).toContainText("on your Anthropic key");
  await expect(panel).toContainText("No cell values go");
  await toEnd(panel);
  await page.screenshot({ path: join(SCREENS, "instructions-before-1440.png") });

  await write.click();
  await expect(panel.getByText("Instructions for System 1", { exact: true })).toBeVisible();
  await expect(panel).toContainText(WRITTEN.sameWhen);
  await expect(panel).toContainText("Not the same: A combination product; A different");
  await expect(panel).toContainText("Written by Claude Opus 5.5 from your note.");
  await expect(panel.getByRole("button", { name: "Write again" })).toBeVisible();
  const asked = claude.requests.filter((request) => request.body.stream !== true);
  expect(asked).toHaveLength(1);
  expect(asked[0]?.body.model).toBe("claude-opus-5-5");
  expect(asked[0]?.body.system).toContain("System 1 model");
  expect(JSON.stringify(asked[0]?.body.messages)).not.toContain("Tylenol");
  await toEnd(panel);
  await page.screenshot({ path: join(SCREENS, "instructions-written-1440.png") });
  await expectNoAccessibilityViolations(page);

  // Editing the note leaves them out of date, and says what to do.
  await note.fill(`${NOTE} A salt of it counts too.`);
  await expect(panel.getByRole("alert")).toContainText(
    "These were written from an earlier note. Write them again, or put the note back, before you run.",
  );
  await toEnd(panel);
  await page.screenshot({ path: join(SCREENS, "instructions-out-of-date-1440.png") });
});
