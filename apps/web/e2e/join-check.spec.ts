import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { canvasOf, FakeAnthropic } from "./fake-anthropic";
import {
  expectNoAccessibilityViolations,
  openCanvas,
  SCREENS,
  signUp,
  stopCommands,
} from "./helpers";

// The firm files of the chat test bench's firm-name-by-id case: cases name
// their firm by firm_id, and firms also carry a legacy_id that pairs every
// case with the wrong firm. The join check is CROS-11's piece 2, warn as the
// plan's question on ambiguous joins was answered.
const CASES = [
  "case_id,firm_id,filed",
  "C-1,F-1,2020-03-02",
  "C-2,F-2,2021-05-10",
  "C-3,F-3,2020-11-23",
  "C-4,F-4,2019-07-01",
  "C-5,F-1,2020-01-15",
  "",
].join("\n");
const FIRMS = [
  "firm_id,legacy_id,firm_name",
  "F-1,F-2,North",
  "F-2,F-1,South",
  "F-3,F-4,East",
  "F-4,F-3,West",
  "",
].join("\n");
/** Every cell of the two files that could identify a row; none may leave the computer. */
const CELLS = ["C-1", "C-5", "F-1", "F-4", "North", "South", "2020-03-02"];
const WARNING = "firm_id also pairs 5 of 5 rows, as many as legacy_id pairs (5 of 5 rows)";

const KEY = "sk-ant-api03-made-up-key-for-the-e2e-tests-WXYZ";

let fake: FakeAnthropic;

test.beforeEach(async () => {
  fake = await FakeAnthropic.start();
  fake.validKeys.add(KEY);
});

test.afterEach(async () => {
  await stopCommands();
  await fake.close();
});

const card = (page: Page, name: string) => page.locator(`article[aria-label^="${name}"]`).first();
const row = (page: Page, cardName: string, column: string) =>
  card(page, cardName).locator("button[data-column-id]:not([disabled])", {
    hasText: new RegExp(`^(\\d+)?${column}`),
  });
const chat = (page: Page) => page.getByRole("region", { name: "Chat" });

/** The measure answers the page received, which are what the folder's command sent the server. */
function measureAnswers(page: Page): string[] {
  const answers: string[] = [];
  page.on("response", async (response) => {
    if (/\/api\/sessions\/[^/]+\/measure$/.test(response.url())) {
      answers.push(await response.text());
    }
  });
  return answers;
}

test.describe("the join check", () => {
  test("a drawn link warns when another column pairs as many rows, with no AI key", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    const answers = measureAnswers(page);
    await openCanvas(page, "Join check", { "cases.csv": CASES, "firms.csv": FIRMS });
    await page.keyboard.press("l");
    await row(page, "Dataset cases.csv", "firm_id").click();
    await row(page, "Dataset firms.csv", "legacy_id").click();
    const panel = page.getByRole("dialog");
    const note = panel.getByRole("note", { name: "Join check" });
    await expect(note).toContainText(WARNING);
    await expect(note).toContainText("Check which column is the key before you run.");
    await note.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SCREENS, "join-check-link-1440.png") });
    await expectNoAccessibilityViolations(page);

    // Only counts came back from the folder's command: no key or cell value.
    expect(answers.length).toBeGreaterThan(0);
    for (const answer of answers) {
      for (const cell of CELLS) {
        expect(answer).not.toContain(cell);
      }
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await note.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SCREENS, "join-check-link-390.png") });
  });

  test("a link the chat proposes carries the warning in its tool answer and its panel", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    expect((await page.request.put("/api/ai-keys/anthropic", { data: { key: KEY } })).ok()).toBe(
      true,
    );
    await openCanvas(page, "Chat join check", { "cases.csv": CASES, "firms.csv": FIRMS });
    let answer = "";
    fake.reply(
      (request) => {
        const cards = canvasOf(request).cards;
        const id = (name: string) => cards.find((item) => item.name === name)?.id;
        return {
          content: [
            {
              type: "tool_use",
              name: "add_link",
              input: {
                left: { cardId: id("cases.csv"), columnId: "firm_id" },
                right: { cardId: id("firms.csv"), columnId: "legacy_id" },
                rule: {
                  kind: "exact",
                  normalize: null,
                  confirmWith: null,
                  nameMatch: null,
                  window: null,
                },
                note: "",
              },
            },
          ],
          stopReason: "tool_use",
        };
      },
      (request) => {
        answer = JSON.stringify(request.body.messages.at(-1)?.content ?? "");
        return {
          content: [{ type: "text", text: `I proposed link 1. Warning: ${WARNING}.` }],
          stopReason: "end_turn",
        };
      },
    );
    await page.getByRole("button", { name: "Open the chat" }).click();
    const message = chat(page).getByLabel("Message");
    await message.fill("Make a file of each case with its firm's name.");
    await message.press("Enter");
    await expect(chat(page)).toContainText(`Warning: ${WARNING}`);

    // The tool answer gave the model the counts and the warning to repeat, and no cell value.
    expect(answer).toContain("legacy_id pairs 5 of 5 rows");
    expect(answer).toContain(WARNING);
    expect(answer).toContain("Repeat this warning in your reply");
    for (const cell of CELLS) {
      expect(answer).not.toContain(cell);
    }

    // The proposed link's panel shows the same warning.
    await page.locator("[data-link-id]").first().click();
    const note = page.getByRole("dialog").getByRole("note", { name: "Join check" });
    await expect(note).toContainText(WARNING);
    await note.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SCREENS, "join-check-proposed-1440.png") });
  });
});
