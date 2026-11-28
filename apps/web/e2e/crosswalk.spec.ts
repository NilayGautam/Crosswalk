import { expect, type Page, test } from "@playwright/test";
import { SERVER_URL } from "../playwright.config";
import { Terminal, waitForOutput } from "./cli";
import {
  APPROVAL_LINE,
  CONNECTED_LINE,
  createProject,
  expectNoAccessibilityViolations,
  LINK_LINE,
  openApproval,
  PASSWORD,
  signUp,
  startAndLink,
} from "./helpers";

async function storedDatasets(page: Page, projectId: string) {
  return page.evaluate(async (id) => {
    const response = await fetch(`/api/projects/${id}/datasets`);
    const data = (await response.json()) as {
      datasets: { key: string; x: number; y: number; confidential: boolean }[];
    };
    return data.datasets;
  }, projectId);
}

/** The page's own error message. Next.js keeps an empty alert of its own for route changes. */
function problem(page: Page) {
  return page.getByRole("main").getByRole("alert");
}

const FIRMS = [
  "firm_id,firm_name,first_year",
  "001001,Northwind Traders,2019",
  "001002,Contoso Ltd,2020",
  "020003,Fabrikam Inc,2021",
  "",
].join("\n");
const CASES = [
  "case_ref\tfiled_on\tamount",
  "AB-1001\t2020-01-05\t12.5",
  "CD-2002\t2021-03-09\t",
  "",
].join("\n");

test.describe("accounts", () => {
  test("a visitor is sent to log in and comes back to where they were going", async ({ page }) => {
    await page.goto("/devices/");
    await expect(page).toHaveURL(/\/login\/\?next=%2Fdevices%2F$/);
    await expect(page.getByRole("heading", { name: "Log in" })).toBeVisible();
    await expectNoAccessibilityViolations(page);
  });

  test("sign up, log out, and log in again", async ({ page }) => {
    const email = await signUp(page);
    await expectNoAccessibilityViolations(page);

    await page.getByRole("button", { name: "Log out" }).click();
    await expect(page.getByRole("heading", { name: "Log in" })).toBeVisible();

    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill("not the password");
    await page.getByRole("button", { name: "Log in" }).click();
    await expect(problem(page)).toContainText("do not match an account");

    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Log in" }).click();
    await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible();
  });

  test("sign up explains a short password and a taken email", async ({ page }) => {
    const email = await signUp(page);
    await page.getByRole("button", { name: "Log out" }).click();
    await page.getByRole("link", { name: "Create an account" }).click();

    await page.getByLabel("Name").fill("Ada");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill("short");
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByText("Use at least 8 characters.")).toBeVisible();

    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(problem(page)).toContainText("already an account");
    await expectNoAccessibilityViolations(page);
  });

  test("Google sign-in is hidden until it is configured", async ({ page }) => {
    await page.goto("/login/");
    await expect(page.getByRole("button", { name: "Log in" })).toBeVisible();
    await expect(page.getByRole("button", { name: /Google/ })).toHaveCount(0);
  });
});

test.describe("projects", () => {
  test("create, rename, and delete", async ({ page }) => {
    await signUp(page);
    await expect(page.getByText("You have no projects yet.")).toBeVisible();

    await page.getByRole("button", { name: "Create project" }).click();
    await expect(page.getByText("Give the project a name.")).toBeVisible();

    await createProject(page, "Supplier panel");
    await expect(page.getByText(/0 datasets, changed just now/)).toBeVisible();
    await expectNoAccessibilityViolations(page);

    await page.getByRole("button", { name: "Rename Supplier panel" }).click();
    await page.getByLabel("New name for Supplier panel").fill("Buyer panel");
    await page.getByRole("button", { name: "Save name" }).click();
    await expect(page.getByRole("link", { name: "Buyer panel" })).toBeVisible();

    await page.getByRole("button", { name: "Delete Buyer panel" }).click();
    await expectNoAccessibilityViolations(page);
    await page.getByRole("button", { name: "Keep it" }).click();
    await expect(page.getByRole("link", { name: "Buyer panel" })).toBeVisible();

    await page.getByRole("button", { name: "Delete Buyer panel" }).click();
    await page.getByRole("button", { name: "Delete project" }).click();
    await expect(page.getByText("You have no projects yet.")).toBeVisible();
  });

  test("a project that does not exist says so", async ({ page }) => {
    await signUp(page);
    await page.goto("/project/?id=not-a-project");
    await expect(page.getByRole("heading", { name: "That project does not exist" })).toBeVisible();
  });

  test("an unknown address shows the not-found page", async ({ page }) => {
    const response = await page.goto("/nowhere/");
    expect(response?.status()).toBe(404);
    await expect(page.getByRole("heading", { name: "There is no page here" })).toBeVisible();
  });
});

test.describe("the command line tool and the canvas", () => {
  test("one command links the computer, sends the approved datasets, and stays connected", async ({
    page,
    context,
  }) => {
    await signUp(page);
    const projectId = await createProject(page, "Litigation");
    const terminal = new Terminal(SERVER_URL);
    terminal.write("firms.csv", FIRMS);
    terminal.write("nested/cases.tsv", CASES);
    terminal.write("notes.txt", "not a dataset");
    terminal.write("raw.csv", "001001,Northwind,2019\n001002,Contoso,2020\n");
    // Excel keeps a lock file beside a workbook it has open, and macOS a hidden file in a folder.
    terminal.write("~$firms.xlsx", "lock");
    terminal.write(".DS_Store", "hidden");

    // --show prints what would be sent and sends nothing, even before linking.
    const preview = await terminal.run(["--show"]);
    expect(preview.code).toBe(0);
    const body = JSON.parse(preview.output) as {
      folderName: string;
      datasets: { key: string }[];
      notRead: { path: string; reason: string }[];
    };
    expect(body.folderName).toBe("data");
    expect(body.datasets.map((dataset) => dataset.key)).toEqual(["firms.csv", "nested/cases.tsv"]);
    expect(body.notRead.map((item) => [item.path, item.reason])).toEqual([
      [".DS_Store", "hidden"],
      ["notes.txt", "format"],
      ["~$firms.xlsx", "locked"],
      ["raw.csv", "header"],
    ]);
    for (const value of ["Northwind", "Contoso", "001001", "AB-1001", "2020-01-05"]) {
      expect(preview.output).not.toContain(value);
    }

    // An open canvas waits for the datasets, live.
    const canvas = await context.newPage();
    await canvas.goto(`/project/?id=${projectId}`);
    await expect(
      canvas.getByRole("heading", { name: "Put your datasets on this canvas" }),
    ).toBeVisible();
    await expect(canvas.getByText("Live", { exact: true })).toBeVisible();
    await expect(canvas.getByText("No folder connected")).toBeVisible();
    await expectNoAccessibilityViolations(canvas);

    // One command: the computer is linked in the browser, and the approval page follows.
    const running = await startAndLink(page, terminal);
    const approval = await openApproval(page, running);
    await expect(page.getByText("data", { exact: true }).first()).toBeVisible();
    const firmsRow = page.getByRole("listitem").filter({
      has: page.getByRole("heading", { name: "firms.csv" }),
    });
    await expect(firmsRow.getByText("3 rows, 3 columns")).toBeVisible();
    await expect(
      firmsRow.getByRole("list", { name: "Columns of firms.csv" }).getByRole("listitem"),
    ).toHaveText(["firm_id", "firm_name", "first_year"]);
    await expect(page.getByText("nested/cases.tsv")).toBeVisible();
    const notRead = page.getByRole("region", { name: "Not read" });
    await expect(notRead.getByText("notes.txt")).toBeVisible();
    await expect(notRead.getByText("Not a data file")).toBeVisible();
    await expect(notRead.getByText("raw.csv")).toBeVisible();
    await expect(notRead.getByText("Held back")).toBeVisible();
    // Nothing is passed over quietly: the lock file says to close the workbook.
    await expect(notRead.getByText("~$firms.xlsx")).toBeVisible();
    await expect(notRead.getByText("Open in Office")).toBeVisible();
    await expect(
      notRead.getByText(/Close it in Excel, then start crosswalk again\./),
    ).toBeVisible();
    await expect(notRead.getByText(".DS_Store")).toBeVisible();
    await expect(notRead.getByText("Hidden", { exact: true })).toBeVisible();
    await expect(page.getByText("Northwind")).toHaveCount(0);
    // A folder with no project yet starts a new one, named after the folder, unless told otherwise.
    await expect(page.getByRole("radio", { name: "A new project" })).toBeChecked();
    await expect(page.getByLabel("Name of the new project")).toHaveValue("data");
    await expectNoAccessibilityViolations(page);

    await page.getByRole("radio", { name: /^Litigation/ }).check();
    await page.getByRole("checkbox", { name: "Confidential: cases.tsv" }).check();
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page).toHaveURL(new RegExp(`/project/\\?id=${projectId}$`));
    await waitForOutput(
      running.output,
      /Sent\. The datasets are on the canvas: \S+\/project\/\?id=/,
    );

    // The cards appear on the open canvas with no reload, and the folder shows as connected.
    const firms = canvas.getByRole("article", { name: "Dataset firms.csv" });
    const cases = canvas.getByRole("article", { name: "Dataset cases.tsv" });
    await expect(firms).toBeVisible();
    await expect(cases).toBeVisible();
    await expect(canvas.getByText("2 new datasets from the terminal")).toBeVisible();
    await expect(canvas.getByText("Folder connected:")).toBeVisible();
    await expect(canvas.getByText("data", { exact: true })).toBeVisible();
    await canvas.close();

    const stored = await storedDatasets(page, projectId);
    expect(stored.map((dataset) => [dataset.key, dataset.confidential])).toEqual([
      ["firms.csv", false],
      ["nested/cases.tsv", true],
    ]);

    // The approval page, opened again, says the scan was sent.
    await page.goto(approval);
    await expect(page.getByRole("heading", { name: "These datasets were sent" })).toBeVisible();
    await page.getByRole("link", { name: "Open the canvas" }).click();

    const cardFirms = page.getByRole("article", { name: "Dataset firms.csv" });
    const cardCases = page.getByRole("article", { name: "Dataset cases.tsv" });
    await expect(cardFirms.getByText("3 rows, 3 columns")).toBeVisible();
    await expect(page.getByText("Folder connected:")).toBeVisible();

    // A column shows its profile, and no cell value is on the page.
    await cardFirms.getByRole("button", { name: /^firm_id/ }).hover();
    const entry = page.getByRole("tooltip");
    await expect(entry).toContainText("6 digits, some with leading zeros.");
    await expect(entry).toContainText("3, all different");
    await expect(page.getByText("Northwind")).toHaveCount(0);
    await page.mouse.move(5, 300);
    await expect(entry).toHaveCount(0);

    // The cards do not overlap.
    const firmsBox = await cardFirms.boundingBox();
    const casesBox = await cardCases.boundingBox();
    if (firmsBox === null || casesBox === null) {
      throw new Error("The cards have no position.");
    }
    const apart =
      firmsBox.x + firmsBox.width <= casesBox.x ||
      casesBox.x + casesBox.width <= firmsBox.x ||
      firmsBox.y + firmsBox.height <= casesBox.y ||
      casesBox.y + casesBox.height <= firmsBox.y;
    expect(apart).toBe(true);
    await expectNoAccessibilityViolations(page);

    // Drag a card, reload, and it is where it was left.
    const saved = page.waitForResponse(
      (response) => response.request().method() === "PATCH" && response.ok(),
    );
    await page.mouse.move(firmsBox.x + 60, firmsBox.y + 20);
    await page.mouse.down();
    await page.mouse.move(firmsBox.x + 160, firmsBox.y + 120, { steps: 8 });
    await page.mouse.move(firmsBox.x + 260, firmsBox.y + 270, { steps: 8 });
    await page.mouse.up();
    await saved;
    const moved = await cardFirms.boundingBox();
    // The card follows the pointer, less the few pixels it takes to tell a drag from a click.
    expect(Math.abs((moved?.x ?? 0) - firmsBox.x - 200)).toBeLessThan(20);
    expect(Math.abs((moved?.y ?? 0) - firmsBox.y - 250)).toBeLessThan(20);

    const beforeReload = await storedDatasets(page, projectId);
    const storedFirms = beforeReload.find((dataset) => dataset.key === "firms.csv");
    const storedCases = beforeReload.find((dataset) => dataset.key === "nested/cases.tsv");

    await page.reload();
    await expect(cardFirms).toBeVisible();
    const after = await storedDatasets(page, projectId);
    expect(after.find((dataset) => dataset.key === "firms.csv")).toEqual(storedFirms);
    // On screen, the two cards keep the same offset from each other after the reload.
    const firmsAfter = await cardFirms.boundingBox();
    const casesAfter = await cardCases.boundingBox();
    const scale = (firmsAfter?.width ?? 0) / firmsBox.width;
    const expectedX = ((storedFirms?.x ?? 0) - (storedCases?.x ?? 0)) * scale;
    const expectedY = ((storedFirms?.y ?? 0) - (storedCases?.y ?? 0)) * scale;
    expect(Math.abs((firmsAfter?.x ?? 0) - (casesAfter?.x ?? 0) - expectedX)).toBeLessThan(2);
    expect(Math.abs((firmsAfter?.y ?? 0) - (casesAfter?.y ?? 0) - expectedY)).toBeLessThan(2);

    // Starting again in the same folder takes over from the running command, and only
    // the changed file is marked. The moved card keeps its place.
    terminal.write("firms.csv", FIRMS.replace("first_year", "first_year,sector"));
    const second = terminal.start(["--no-browser"]);
    const first = await running.done;
    expect(first.output).toContain("Stopped. This folder was started again, in another terminal.");
    expect(first.code).toBe(0);
    await openApproval(page, second);
    await expect(page.getByRole("radio", { name: /^Litigation/ })).toBeChecked();
    const changedRow = page.getByRole("listitem").filter({
      has: page.getByRole("heading", { name: "firms.csv" }),
    });
    await expect(changedRow.getByText("Changed", { exact: true })).toBeVisible();
    const sameRow = page.getByRole("listitem").filter({
      has: page.getByRole("heading", { name: "cases.tsv" }),
    });
    await expect(sameRow.getByText("Changed", { exact: true })).toHaveCount(0);
    // What was marked confidential before stays marked.
    await expect(page.getByRole("checkbox", { name: "Confidential: cases.tsv" })).toBeChecked();
    await expect(page.getByText("2 datasets with 7 columns, 1 new or changed")).toBeVisible();
    await page.getByRole("button", { name: "Send" }).click();
    await expect(cardFirms.getByText("3 rows, 4 columns")).toBeVisible();
    const afterUpdate = await cardFirms.boundingBox();
    expect(Math.abs((afterUpdate?.x ?? 0) - (firmsAfter?.x ?? 0))).toBeLessThan(2);

    // Stopping the command disconnects the folder.
    const stopped = await second.stop();
    expect(stopped.output).toContain("Stopped. The folder is no longer connected.");
    await expect(page.getByText("No folder connected")).toBeVisible();

    // With nothing new, a start goes straight to the canvas.
    const third = terminal.start(["--no-browser"]);
    const [, canvasUrl] = await waitForOutput(
      third.output,
      /Every dataset is already on the canvas: (http\S+)/,
    );
    expect(canvasUrl).toBe(`${SERVER_URL}/project/?id=${projectId}`);
    await waitForOutput(third.output, CONNECTED_LINE);
    await expect(page.getByText("Folder connected:")).toBeVisible();

    // The keyboard moves a card too, and the move is saved.
    const keyboardSave = page.waitForResponse(
      (response) => response.request().method() === "PATCH" && response.ok(),
    );
    await page
      .getByRole("group", { name: /^Dataset cases\.tsv\. Press Enter to select it/ })
      .focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowRight");
    await keyboardSave;

    // The arrow keys inside a card walk its columns instead of moving it.
    await cardFirms.getByRole("button", { name: /^firm_id/ }).focus();
    await page.keyboard.press("ArrowDown");
    await expect(cardFirms.getByRole("button", { name: /^firm_name/ })).toBeFocused();
    await expect(page.getByRole("tooltip")).toContainText("firm_name");

    // Remove a card, with a way back.
    await cardCases.getByRole("button", { name: "Remove cases.tsv from the canvas" }).click();
    await cardCases.getByRole("button", { name: "Keep" }).click();
    await expect(cardCases).toBeVisible();
    await cardCases.getByRole("button", { name: "Remove cases.tsv from the canvas" }).click();
    await cardCases.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(cardCases).toHaveCount(0);
    await expect(cardFirms).toBeVisible();

    // Unlinking the computer stops its running command.
    await page.getByRole("link", { name: "Linked devices" }).click();
    await expect(page.getByText(/linked .*, last used /)).toBeVisible();
    await expectNoAccessibilityViolations(page);
    await page.getByRole("button", { name: /^Unlink / }).click();
    await page.getByRole("button", { name: "Unlink", exact: true }).click();
    await expect(page.getByText("No computer is linked yet.")).toBeVisible();
    const unlinked = await third.done;
    expect(unlinked.output).toContain("Stopped. This computer was unlinked from Crosswalk.");

    // The next start links the computer again through the browser, and asks nothing.
    const relink = terminal.start(["--no-browser"]);
    await waitForOutput(relink.output, LINK_LINE);
    expect(relink.output()).toContain("This computer is not linked to Crosswalk yet.");
    await relink.stop();
  });

  test("a new project can be made on the approval page", async ({ page }) => {
    await signUp(page);
    const terminal = new Terminal(SERVER_URL);
    terminal.write("firms.csv", FIRMS);
    const running = await startAndLink(page, terminal);
    await openApproval(page, running);
    await page.getByLabel("Name of the new project").fill("");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText("Give the project a name.")).toBeVisible();
    await page.getByLabel("Name of the new project").fill("Supplier panel");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByRole("heading", { name: "Supplier panel", level: 1 })).toBeVisible();
    await expect(page.getByRole("article", { name: "Dataset firms.csv" })).toBeVisible();
    await expect(page.getByText("Folder connected:")).toBeVisible();
    await running.stop();
  });

  test("a send tried again after the new project was made keeps what was confidential", async ({
    page,
  }) => {
    await signUp(page);
    const terminal = new Terminal(SERVER_URL);
    terminal.write("firms.csv", FIRMS);
    terminal.write("cases.tsv", CASES);
    const running = await startAndLink(page, terminal);
    await openApproval(page, running);
    await page.getByLabel("Name of the new project").fill("Supplier panel");
    await page.getByRole("checkbox", { name: "Confidential: cases.tsv" }).check();

    // The project is made, and then the connection drops before the datasets are sent.
    let refused = 0;
    await page.route("**/api/folder-sessions/*/approve", async (route) => {
      if (refused === 0) {
        refused += 1;
        await route.abort("connectionreset");
        return;
      }
      await route.continue();
    });
    await page.getByRole("button", { name: "Send" }).click();
    await expect(problem(page)).toBeVisible();
    await expect(page.getByRole("radio", { name: /^Supplier panel/ })).toBeChecked();
    await expect(page.getByRole("checkbox", { name: "Confidential: cases.tsv" })).toBeChecked();
    await expect(page.getByRole("checkbox", { name: "Confidential: firms.csv" })).not.toBeChecked();

    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByRole("heading", { name: "Supplier panel", level: 1 })).toBeVisible();
    const projectId = new URL(page.url()).searchParams.get("id") ?? "";
    const stored = await storedDatasets(page, projectId);
    expect(stored.map((dataset) => [dataset.key, dataset.confidential])).toEqual([
      ["cases.tsv", true],
      ["firms.csv", false],
    ]);
    await running.stop();
  });

  test("a project whose datasets cannot be read sends nothing until they are", async ({ page }) => {
    await signUp(page);
    const projectId = await createProject(page, "Litigation");
    const terminal = new Terminal(SERVER_URL);
    terminal.write("firms.csv", FIRMS);
    terminal.write("cases.tsv", CASES);
    const first = await startAndLink(page, terminal);
    await openApproval(page, first);
    await page.getByRole("radio", { name: /^Litigation/ }).check();
    await page.getByRole("checkbox", { name: "Confidential: cases.tsv" }).check();
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page).toHaveURL(new RegExp(`/project/\\?id=${projectId}$`));
    await first.stop();
    await page.goto("/");

    // On the next start, reading what the project holds fails once.
    let failed = 0;
    await page.route(`**/api/projects/${projectId}/datasets`, async (route) => {
      if (failed === 0) {
        failed += 1;
        await route.abort("connectionreset");
        return;
      }
      await route.continue();
    });
    terminal.write("firms.csv", FIRMS.replace("first_year", "first_year,sector"));
    const second = terminal.start(["--no-browser"]);
    await openApproval(page, second);
    await expect(problem(page)).toContainText(
      "The datasets this project already holds could not be read, so which are confidential is not known yet.",
    );
    await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
    await expectNoAccessibilityViolations(page);

    await page.getByRole("button", { name: "Try again" }).click();
    await expect(problem(page)).toHaveCount(0);
    await expect(page.getByRole("checkbox", { name: "Confidential: cases.tsv" })).toBeChecked();
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page).toHaveURL(new RegExp(`/project/\\?id=${projectId}$`));
    const stored = await storedDatasets(page, projectId);
    expect(stored.map((dataset) => [dataset.key, dataset.confidential])).toEqual([
      ["cases.tsv", true],
      ["firms.csv", false],
    ]);
    await second.stop();
  });

  test("a folder with nothing readable says so and lists what it left out", async ({ page }) => {
    await signUp(page);
    const terminal = new Terminal(SERVER_URL);
    terminal.write("notes.txt", "not a dataset");
    const running = await startAndLink(page, terminal);
    const [, url] = await waitForOutput(running.output, APPROVAL_LINE);
    expect(running.output()).toContain("No datasets were found in this folder.");
    await page.goto(url as string);
    await expect(page.getByRole("heading", { name: "Nothing here could be read" })).toBeVisible();
    await expect(page.getByText("notes.txt")).toBeVisible();
    await expect(page.getByRole("button", { name: "Send" })).toHaveCount(0);
    await expectNoAccessibilityViolations(page);
    await running.stop();

    await page.goto("/folder/?session=not-a-session");
    await expect(page.getByRole("heading", { name: "This scan is not waiting" })).toBeVisible();
  });

  test("a refused code links nothing", async ({ page }) => {
    await signUp(page);
    const terminal = new Terminal(SERVER_URL);
    const running = terminal.start(["--no-browser"]);
    const [, , url] = await waitForOutput(running.output, LINK_LINE);
    await page.goto(url as string);
    await expectNoAccessibilityViolations(page);
    await page.getByRole("button", { name: "Refuse" }).click();
    await expect(page.getByText("The request was refused.")).toBeVisible();
    const result = await running.done;
    expect(result.code).toBe(1);
    expect(result.output).toContain("refused in the browser");
  });

  test("a code that is not waiting is explained, and one can be typed by hand", async ({
    page,
  }) => {
    await signUp(page);
    await page.goto("/device/?user_code=ZZZZ9999");
    await expect(problem(page)).toContainText("not waiting to be confirmed");
    await page.getByRole("button", { name: "Type a code" }).click();

    const terminal = new Terminal(SERVER_URL);
    terminal.write("firms.csv", FIRMS);
    const running = terminal.start(["--no-browser"]);
    const [, shown] = await waitForOutput(running.output, LINK_LINE);
    await page.getByLabel("Code from the terminal").fill((shown as string).toLowerCase());
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Link this computer" }).click();
    await expect(page.getByText("The computer is linked.")).toBeVisible();
    await waitForOutput(running.output, APPROVAL_LINE);
    await running.stop();
  });
});
