import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { canvasOf, FakeAnthropic } from "./fake-anthropic";
import {
  createProject,
  expectNoAccessibilityViolations,
  SCREENS,
  seedDatasets,
  signUp,
} from "./helpers";

const KEY = "sk-ant-api03-made-up-key-for-the-e2e-tests-WXYZ";
const SECOND_KEY = "sk-ant-api03-another-made-up-key-for-e2e-LMNO";
const REJECTED_KEY = "sk-ant-api03-a-key-the-fake-does-not-know-0000";
/** A key that belongs to the whole organization, and the workspace it must be used in. */
const ORGANIZATION_KEY = "sk-ant-api03-a-made-up-organization-key-QRST";
const WORKSPACE = "wrkspc_01MadeUpWorkspace42";

let fake: FakeAnthropic;

test.beforeEach(async () => {
  fake = await FakeAnthropic.start();
  fake.validKeys.add(KEY);
  fake.validKeys.add(SECOND_KEY);
  fake.validKeys.add(ORGANIZATION_KEY);
  fake.organizationKeys.set(ORGANIZATION_KEY, WORKSPACE);
});

test.afterEach(async () => {
  await fake.close();
});

const row = (page: Page, provider: string) =>
  page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: provider }) });

test.describe("AI keys", () => {
  test("add, replace, and remove a key, which is never shown again", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    await page
      .getByRole("navigation", { name: "Account" })
      .getByRole("link", { name: "AI keys" })
      .click();
    await expect(page.getByRole("heading", { name: "AI keys", level: 1 })).toBeVisible();
    for (const provider of ["Anthropic", "OpenAI", "TypeSafe"]) {
      await expect(row(page, provider)).toContainText("Not added");
    }
    await expect(row(page, "Anthropic")).toContainText("Used by the chat on the canvas");
    await expect(row(page, "OpenAI")).toContainText("Not used in this version.");
    await expectNoAccessibilityViolations(page);

    // A key Anthropic refuses is not kept.
    const anthropic = row(page, "Anthropic");
    await anthropic.getByRole("button", { name: "Add a key for Anthropic" }).click();
    const field = anthropic.getByRole("textbox", { name: "Anthropic key" });
    await expect(field).toBeFocused();
    await field.fill(REJECTED_KEY);
    await anthropic.getByRole("button", { name: "Save" }).click();
    await expect(anthropic).toContainText(
      "Anthropic did not accept this key. Check that you copied all of it and that it has not been turned off.",
    );
    await expect(field).toHaveAttribute("aria-invalid", "true");

    // A key it accepts is kept, and only its last four characters come back.
    await field.fill(`  ${KEY}  `);
    await anthropic.getByRole("button", { name: "Save" }).click();
    await expect(anthropic).toContainText(/Added just now, ending in\s*WXYZ/);
    await expect(anthropic.getByRole("status")).toHaveText(
      "Saved. The key ending in WXYZ is in use.",
    );
    await expect(page.getByRole("button", { name: "Replace the Anthropic key" })).toBeFocused();

    const openai = row(page, "OpenAI");
    await openai.getByRole("button", { name: "Add a key for OpenAI" }).click();
    await openai
      .getByRole("textbox", { name: "OpenAI key" })
      .fill("sk-proj-made-up-openai-key-for-e2e-1234");
    await openai.getByRole("button", { name: "Save" }).click();
    await expect(openai.getByRole("status")).toHaveText(
      "Saved. OpenAI keys are checked the first time Crosswalk uses them.",
    );
    await page.screenshot({ path: join(SCREENS, "ai-keys-1440.png") });
    await expectNoAccessibilityViolations(page);

    // Replacing asks Anthropic again.
    await anthropic.getByRole("button", { name: "Replace the Anthropic key" }).click();
    await expect(anthropic.getByRole("form", { name: "Replace the Anthropic key" })).toBeVisible();
    await anthropic.getByRole("textbox", { name: "Anthropic key" }).fill(SECOND_KEY);
    await anthropic.getByRole("button", { name: "Save" }).click();
    await expect(anthropic).toContainText(/ending in\s*LMNO/);

    // Removing asks first, and keeping it changes nothing.
    await openai.getByRole("button", { name: "Remove the OpenAI key" }).click();
    await expect(openai).toContainText("Remove the OpenAI key ending in 1234?");
    await openai.getByRole("button", { name: "Keep it" }).click();
    await expect(openai).toContainText(/ending in\s*1234/);
    await openai.getByRole("button", { name: "Remove the OpenAI key" }).click();
    await openai.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(openai).toContainText("Not added");

    // What is on the page is what is stored, and no key is ever on it.
    await page.reload();
    await expect(row(page, "Anthropic")).toContainText(/ending in\s*LMNO/);
    await expect(row(page, "OpenAI")).toContainText("Not added");
    const html = await page.content();
    for (const key of [KEY, SECOND_KEY, "made-up-openai-key"]) {
      expect(html).not.toContain(key);
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: join(SCREENS, "ai-keys-390.png"), fullPage: true });
    await expectNoAccessibilityViolations(page);
  });
});

test.describe("a key for the whole organization", () => {
  test("is explained, then works in the workspace it is given", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    await page.goto("/account/");
    const anthropic = row(page, "Anthropic");
    await anthropic.getByRole("button", { name: "Add a key for Anthropic" }).click();
    await anthropic.getByRole("textbox", { name: "Anthropic key" }).fill(ORGANIZATION_KEY);
    await anthropic.getByRole("button", { name: "Save" }).click();

    // Anthropic asks which workspace to use, and the page says what that means and what to do.
    const workspace = anthropic.getByRole("textbox", {
      name: "Workspace ID, if the key needs one",
    });
    await expect(workspace).toBeFocused();
    await expect(workspace).toHaveAttribute("aria-invalid", "true");
    await expect(anthropic).toContainText(
      "This key belongs to your whole Anthropic organization rather than to one workspace, so Anthropic needs to be told which workspace to use. Either create a key inside a workspace in the Claude Console and use that instead, or enter the workspace ID along with the key. You find it in the Console's workspace settings, and it starts with wrkspc_.",
    );
    await expect(anthropic).toContainText("Not added");
    await page.screenshot({ path: join(SCREENS, "ai-keys-workspace-1440.png") });
    await expectNoAccessibilityViolations(page);

    await workspace.fill("my workspace");
    await anthropic.getByRole("button", { name: "Save" }).click();
    await expect(anthropic).toContainText(
      "A workspace ID starts with wrkspc_ followed by letters and digits.",
    );

    await workspace.fill(WORKSPACE);
    await anthropic.getByRole("button", { name: "Save" }).click();
    await expect(anthropic).toContainText(
      new RegExp(`ending in\\s*QRST, in workspace\\s*${WORKSPACE}`),
    );
    await page.reload();
    await expect(row(page, "Anthropic")).toContainText(WORKSPACE);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: join(SCREENS, "ai-keys-workspace-390.png"), fullPage: true });

    // The chat calls Anthropic in that workspace too.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    const projectId = await createProject(page, "Workspace panel");
    await seedDatasets(page, projectId);
    await page.goto(`/project/?id=${projectId}`);
    await page.getByRole("button", { name: "Open the chat" }).click();
    fake.reply(() => ({
      content: [{ type: "text", text: "Which datasets should the file start from?" }],
      stopReason: "end_turn",
    }));
    const message = chat(page).getByLabel("Message");
    await message.fill("Make me a panel.");
    await message.press("Enter");
    await expect(chat(page)).toContainText("Which datasets should the file start from?");
    expect(fake.requests.map((request) => [request.key, request.workspace])).toEqual([
      [ORGANIZATION_KEY, WORKSPACE],
    ]);
  });
});

const outputArea = (page: Page) => page.getByRole("complementary", { name: "The output file" });
const chat = (page: Page) => page.getByRole("region", { name: "Chat" });

test.describe("the chat", () => {
  test("describe the file in words, then accept what the AI proposed", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    const projectId = await createProject(page, "Typed panel");
    const ids = await seedDatasets(page, projectId);
    await page.goto(`/project/?id=${projectId}`);
    await expect(page.getByRole("article", { name: "Dataset cases.csv" })).toBeVisible();

    // Without a key the chat says where to add one.
    await page.getByRole("button", { name: "Open the chat" }).click();
    await expect(chat(page)).toContainText("The chat uses your own Anthropic key");
    const keyLink = chat(page).getByRole("link", { name: "Add one on the AI keys page" });
    await expect(keyLink).toHaveAttribute("href", "/account/");
    await expect(chat(page).getByLabel("Message")).toHaveCount(0);
    await expectNoAccessibilityViolations(page);

    const added = await page.request.put("/api/ai-keys/anthropic", { data: { key: KEY } });
    expect(added.ok()).toBe(true);
    await page.reload();
    await expect(chat(page).getByLabel("Message")).toBeVisible();

    // The model proposes through tool calls, then says what it did.
    fake.reply(
      (request) => {
        const cases = canvasOf(request).datasets.find((item) => item.name === "cases.csv");
        return {
          content: [
            { type: "tool_use", name: "set_main_dataset", input: { datasetId: cases?.id } },
            {
              type: "tool_use",
              name: "add_output_column",
              input: {
                name: "case_id",
                from: { datasetId: cases?.id, column: "case_id" },
                formula: null,
              },
            },
          ],
          stopReason: "tool_use",
        };
      },
      () => ({
        content: [
          {
            type: "text",
            text: "I started the file from cases.csv and proposed its case_id column. Accept it on the canvas to keep it.",
          },
        ],
        stopReason: "end_turn",
      }),
    );
    const message = chat(page).getByLabel("Message");
    await message.fill("One row per case, with the case id.");
    await message.press("Enter");
    const conversation = chat(page).getByRole("list", { name: "Conversation" });
    await expect(conversation.getByRole("listitem")).toHaveText([
      /You\s*One row per case, with the case id\./,
      /Crosswalk\s*I started the file from cases\.csv and proposed its case_id column\./,
    ]);
    await expect(message).toBeEnabled();
    expect(fake.requests).toHaveLength(2);
    expect(fake.requests.every((request) => request.key === KEY)).toBe(true);
    expect(fake.requests[0]?.body.model).toBe("claude-opus-5-5");

    // What the AI added is dashed in the output area until it is accepted.
    const proposedColumn = outputArea(page)
      .getByRole("list", { name: "Output columns" })
      .getByRole("listitem")
      .filter({ hasText: "case_id" });
    await expect(proposedColumn).toHaveClass(/border-dashed/);
    // The main dataset it chose is only recommended: nothing starts from it until it is accepted.
    const rowsStartFrom = outputArea(page).getByLabel("Rows start from");
    await expect(rowsStartFrom).toHaveValue("");
    await expect(
      rowsStartFrom.locator("option", { hasText: "cases.csv (recommended)" }),
    ).toHaveCount(1);
    const mainProposal = outputArea(page).locator("[data-main-proposal]");
    await expect(mainProposal).toContainText("Start from every row of cases.csv (recommended).");
    await expect(outputArea(page)).toContainText("Accept or reject the 2 dashed parts first.");
    await page.screenshot({ path: join(SCREENS, "chat-1440.png") });
    await expectNoAccessibilityViolations(page);

    await outputArea(page).getByRole("button", { name: "Accept the main dataset" }).click();
    await expect(mainProposal).toHaveCount(0);
    await expect(rowsStartFrom).toHaveValue(ids["cases.csv"] ?? "");
    await expect(outputArea(page)).toContainText("Accept or reject the dashed part first.");
    await outputArea(page).getByRole("button", { name: "Accept the column case_id" }).click();
    await expect(proposedColumn).not.toHaveClass(/border-dashed/);
    await expect(outputArea(page)).toContainText("The plan is complete and ready to run.");

    // A declined request is shown as such, and changes nothing.
    fake.reply(() => ({ content: [], stopReason: "refusal" }));
    await message.fill("Something the model will not help with.");
    await chat(page).getByRole("button", { name: "Send" }).click();
    await expect(conversation.getByRole("listitem").last()).toContainText(
      "The assistant declined this request, so nothing was changed.",
    );
    // The history sent with it held the first exchange.
    const third = fake.requests[2]?.body.messages.map((item) => item.role);
    expect(third).toEqual(["user", "assistant", "user"]);

    // Stop ends a reply that is still being written, and keeps what was written.
    fake.reply(() => ({
      content: [{ type: "text", text: "Let me look at the firms first." }],
      stopReason: "end_turn",
      hold: true,
    }));
    await message.fill("Now add the firm name.");
    await message.press("Enter");
    await expect(message).toBeDisabled();
    await expect(chat(page).getByRole("list", { name: "Conversation" })).toContainText(
      "Let me look at the firms first.",
    );
    await chat(page).getByRole("button", { name: "Stop" }).click();
    await expect(conversation.getByRole("listitem").last()).toHaveText(
      /Crosswalk\s*Stopped\s*Let me look at the firms first\./,
    );
    await expect(message).toBeEnabled();
    await expect.poll(() => fake.cutOff).toBe(1);

    // The conversation stays with the project while the tab is open.
    await expect
      .poll(async () => {
        const stored = await page.request.get(`/api/projects/${projectId}/plan`);
        const { plan } = (await stored.json()) as {
          plan: { output: { columns: { status: string }[] } };
        };
        return plan.output.columns.map((item) => item.status);
      })
      .toEqual(["confirmed"]);
    await page.reload();
    await expect(conversation.getByRole("listitem")).toHaveCount(6);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: join(SCREENS, "chat-390.png") });
    await expectNoAccessibilityViolations(page);
  });
});

test.describe("stopping the chat", () => {
  test("after it proposed a change keeps the turn and says what was proposed", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    const projectId = await createProject(page, "Stopped panel");
    await seedDatasets(page, projectId);
    expect((await page.request.put("/api/ai-keys/anthropic", { data: { key: KEY } })).ok()).toBe(
      true,
    );
    await page.goto(`/project/?id=${projectId}`);
    await expect(page.getByRole("article", { name: "Dataset cases.csv" })).toBeVisible();
    await page.getByRole("button", { name: "Open the chat" }).click();

    // The model proposes a column, then is still thinking, with no words yet, when Stop is pressed.
    fake.reply(
      (request) => {
        const cases = canvasOf(request).datasets.find((item) => item.name === "cases.csv");
        return {
          content: [
            {
              type: "tool_use",
              name: "add_output_column",
              input: {
                name: "case_id",
                from: { datasetId: cases?.id, column: "case_id" },
                formula: null,
              },
            },
          ],
          stopReason: "tool_use",
        };
      },
      () => ({ content: [], stopReason: "end_turn", hold: true }),
    );
    const message = chat(page).getByLabel("Message");
    await message.fill("Add the case id.");
    await message.press("Enter");
    await expect(chat(page)).toContainText("1 change proposed so far.");
    await chat(page).getByRole("button", { name: "Stop" }).click();

    // The proposal stays dashed on the canvas, and the conversation says so, so it is not sent twice.
    const conversation = chat(page).getByRole("list", { name: "Conversation" });
    await expect(conversation.getByRole("listitem")).toHaveText([
      /You\s*Add the case id\./,
      /Crosswalk\s*Stopped\s*1 change proposed before it stopped\. It is dashed on the canvas\./,
    ]);
    await expect(message).toHaveValue("");
    await expect(message).toBeEnabled();
    await expect(chat(page)).not.toContainText("Nothing was written yet");
    await expect(
      outputArea(page)
        .getByRole("list", { name: "Output columns" })
        .getByRole("listitem")
        .filter({ hasText: "case_id" }),
    ).toHaveClass(/border-dashed/);
    await expect.poll(() => fake.cutOff).toBe(1);
    await page.screenshot({ path: join(SCREENS, "chat-stopped-1440.png") });
    await expectNoAccessibilityViolations(page);
  });
});

test.describe("a file name from the chat", () => {
  test("is a dashed suggestion that changes nothing until it is accepted", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signUp(page);
    const projectId = await createProject(page, "Named panel");
    await seedDatasets(page, projectId);
    expect((await page.request.put("/api/ai-keys/anthropic", { data: { key: KEY } })).ok()).toBe(
      true,
    );
    await page.goto(`/project/?id=${projectId}`);
    await expect(page.getByRole("article", { name: "Dataset cases.csv" })).toBeVisible();

    // The person names the file first.
    const name = outputArea(page).getByRole("textbox", { name: "File name" });
    await name.fill("mine");
    await name.blur();
    await expect(outputArea(page).getByRole("combobox", { name: "Format" })).toHaveValue("csv");

    const propose = (fileName: string, format: string) =>
      fake.reply(
        () => ({
          content: [{ type: "tool_use", name: "set_output_file", input: { fileName, format } }],
          stopReason: "tool_use",
        }),
        () => ({
          content: [{ type: "text", text: `I proposed ${fileName}.${format}.` }],
          stopReason: "end_turn",
        }),
      );
    const send = async (text: string) => {
      const message = chat(page).getByLabel("Message");
      await message.fill(text);
      await message.press("Enter");
      await expect(chat(page).getByRole("list", { name: "Conversation" })).toContainText(
        "I proposed",
      );
      await expect(message).toBeEnabled();
    };
    const suggestion = outputArea(page).locator("[data-file-proposal]");
    const heading = outputArea(page).getByRole("heading", { name: "The output file" });

    await page.getByRole("button", { name: "Open the chat" }).click();
    propose("cases_panel", "xlsx");
    await send("Call it cases_panel, as a workbook.");

    // The name the person chose stays until they accept the dashed suggestion.
    await expect(suggestion).toHaveClass(/border-dashed/);
    await expect(suggestion).toHaveText(
      /Write it as cases_panel\.xlsx, Excel workbook, instead\.\s*Proposed\s*Accept\s*Reject/,
    );
    await expect(heading.locator("xpath=following-sibling::p")).toContainText("mine.csv");
    await expect(name).toHaveValue("mine");
    await expect(outputArea(page)).toContainText("Accept or reject the dashed part first.");
    await page.screenshot({ path: join(SCREENS, "chat-file-1440.png") });
    await expectNoAccessibilityViolations(page);

    await outputArea(page).getByRole("button", { name: "Reject the file name and format" }).click();
    await expect(suggestion).toHaveCount(0);
    await expect(heading.locator("xpath=following-sibling::p")).toContainText("mine.csv");

    propose("firm_panel", "dta");
    await send("A Stata file called firm_panel, then.");
    await outputArea(page).getByRole("button", { name: "Accept the file name and format" }).click();
    await expect(suggestion).toHaveCount(0);
    await expect(heading.locator("xpath=following-sibling::p")).toContainText("firm_panel.dta");
    await expect(name).toHaveValue("firm_panel");
    await expect(outputArea(page).getByRole("combobox", { name: "Format" })).toHaveValue("dta");
    await expect
      .poll(async () => {
        const stored = await page.request.get(`/api/projects/${projectId}/plan`);
        const { plan } = (await stored.json()) as {
          plan: { output: { fileName: string; format: string; proposedFile?: object } };
        };
        return plan.output;
      })
      .toMatchObject({ fileName: "firm_panel", format: "dta" });
    const stored = await page.request.get(`/api/projects/${projectId}/plan`);
    expect(((await stored.json()) as { plan: { output: object } }).plan.output).not.toHaveProperty(
      "proposedFile",
    );
  });
});
