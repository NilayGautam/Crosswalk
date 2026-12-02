import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { SERVER_URL } from "../playwright.config";
import { Terminal, waitForOutput } from "./cli";
import {
  CONNECTED_LINE,
  expectNoAccessibilityViolations,
  LINK_LINE,
  NAME_LINE,
  openApproval,
  openSessionPage,
  PASSWORD,
  SCREENS,
  signUp,
  startAndLink,
  stopCommands,
} from "./helpers";

test.afterEach(stopCommands);

interface SavedDataset {
  key: string;
  x: number;
  y: number;
  confidential: boolean;
  columns: unknown[];
}

/** The canvas as the command saved it in the data folder. */
function savedCanvas(terminal: Terminal, folder: string) {
  return JSON.parse(
    readFileSync(join(terminal.folder, "crosswalk", folder, "canvas.json"), "utf8"),
  ) as {
    name: string;
    datasets: SavedDataset[];
    plan: unknown;
    revision: number;
  };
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

test.describe("the home page", () => {
  test("explains Crosswalk to a visitor, and sends someone signed in to their canvases", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "Describe the dataset you need. Crosswalk builds it.",
    );
    await expect(
      page.getByText(
        "curl -LsSf https://github.com/NilayGautam/Crosswalk/releases/latest/download/install.sh | sh",
      ),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Log in" })).toBeVisible();
    await expectNoAccessibilityViolations(page);

    await page.getByRole("main").getByRole("link", { name: "Create an account" }).click();
    await expect(page).toHaveURL(/\/signup\/$/);

    await signUp(page);
    await page.goto("/");
    await page.getByRole("link", { name: "Go to your canvases" }).click();
    await expect(
      page.getByRole("heading", { name: "Your canvases", exact: true, level: 1 }),
    ).toBeVisible();
  });
});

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
    await expect(
      page.getByRole("heading", { name: "Your canvases", exact: true, level: 1 }),
    ).toBeVisible();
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

test.describe("the account", () => {
  test("holds keys and devices, keeps no work, and says to run crosswalk", async ({ page }) => {
    await signUp(page);
    await expect(page.getByText("No canvas is open.")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Open a canvas" })).toBeVisible();
    await expect(page.getByText("crosswalk", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("None added. The chat needs an Anthropic key.")).toBeVisible();
    await expect(page.getByText("No computer is linked yet.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Projects" })).toHaveCount(0);
    await page.screenshot({ path: join(SCREENS, "account-1440.png"), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: join(SCREENS, "account-390.png"), fullPage: true });
    await expectNoAccessibilityViolations(page);
  });

  test("an old project address and an unknown one show the not-found page", async ({ page }) => {
    await signUp(page);
    for (const address of ["/project/?id=p1", "/folder/?session=s1", "/nowhere/"]) {
      const response = await page.goto(address);
      expect(response?.status()).toBe(404);
      await expect(page.getByRole("heading", { name: "There is no page here" })).toBeVisible();
    }
  });

  test("a canvas that is not open says how to open it", async ({ page }) => {
    await signUp(page);
    await page.goto("/canvas/?session=00000000-0000-4000-8000-000000000000");
    await expect(page.getByRole("heading", { name: "This canvas is not open" })).toBeVisible();
    await expect(page.getByText(/run crosswalk to open it again/)).toBeVisible();
    await expectNoAccessibilityViolations(page);
  });

  test("a canvas link with no canvas in it says so, and does not promise to look", async ({
    page,
  }) => {
    await signUp(page);
    await page.goto("/canvas/");
    await expect(
      page.getByRole("heading", { name: "This link has no canvas in it" }),
    ).toBeVisible();
    await expect(page.getByText(/every few seconds/)).toHaveCount(0);
    await expect(page.getByText(/comes back on its own/)).toHaveCount(0);
    await expectNoAccessibilityViolations(page);
  });

  test("one part of the account that cannot be read hides none of the others", async ({ page }) => {
    await signUp(page);
    await page.route("**/api/ai-keys", (route) =>
      route.fulfill({ status: 500, contentType: "application/json", body: "{}" }),
    );
    await page.goto("/canvases/");
    await expect(page.getByText(/^Your keys could not be read\./)).toBeVisible();
    await expect(page.getByText("Reading your keys.")).toHaveCount(0);
    await expect(
      page.getByText("No computer is linked yet. The first run of crosswalk links it."),
    ).toBeVisible();
    await expect(page.getByText(/No canvas is open\./)).toBeVisible();
  });

  test("the install step folds away only once a computer is linked", async ({ page }) => {
    await signUp(page);
    const install = page.getByRole("heading", { name: "Install the command line tool, once" });
    const folded = page.getByText("Install crosswalk on another computer");
    await expect(page.getByText("No computer is linked yet.")).toBeVisible();
    await expect(install).toBeVisible();
    await expect(folded).toHaveCount(0);

    // Devices that cannot be read are no sign that crosswalk was installed.
    await page.route("**/api/devices", (route) =>
      route.fulfill({ status: 500, contentType: "application/json", body: "{}" }),
    );
    await page.goto("/canvases/");
    await expect(page.getByText(/^Your computers could not be read\./)).toBeVisible();
    await expect(install).toBeVisible();
    await expect(folded).toHaveCount(0);

    await page.unroute("**/api/devices");
    await page.route("**/api/devices", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          devices: [
            {
              id: "d1",
              label: "crosswalk on macOS",
              linkedAt: "2026-11-28T09:00:00.000Z",
              lastUsedAt: "2026-11-29T09:00:00.000Z",
              current: false,
            },
          ],
        }),
      }),
    );
    await page.goto("/canvases/");
    await expect(page.getByRole("heading", { name: "Run it in your data folder" })).toBeVisible();
    await expect(install).toHaveCount(0);
    await expect(folded).toBeVisible();
    await folded.click();
    await expect(
      page.getByText(/It works on macOS and Linux\. Run it again to update\./),
    ).toBeVisible();
  });
});

test.describe("the command line tool and the canvas", () => {
  test("a canvas is named, saved in the folder, stopped, and picked up again", async ({
    page,
    context,
  }) => {
    test.setTimeout(120_000);
    await signUp(page);
    const terminal = new Terminal(SERVER_URL);
    terminal.write("firms.csv", FIRMS);
    terminal.write("nested/cases.tsv", CASES);
    terminal.write("notes.txt", "not a dataset");
    terminal.write("raw.csv", "001001,Northwind,2019\n001002,Contoso,2020\n");
    // Excel keeps a lock file beside a workbook it has open, and macOS a hidden file in a folder.
    terminal.write("~$firms.xlsx", "lock");
    terminal.write(".DS_Store", "hidden");
    // A folder named crosswalk deeper down is the person's own data.
    terminal.write("studies/crosswalk/judges.csv", "judge_id,court\nJ1,North\nJ2,South\n");

    // --show prints what would be sent, sends nothing, and writes nothing, even before linking.
    const preview = await terminal.run(["--show"]);
    expect(preview.code).toBe(0);
    const body = JSON.parse(preview.output) as {
      folderName: string;
      canvas: unknown;
      datasets: { key: string }[];
      notRead: { path: string; reason: string }[];
    };
    expect(body.folderName).toBe("data");
    expect(body.canvas).toBeNull();
    expect(body.datasets.map((dataset) => dataset.key)).toEqual([
      "firms.csv",
      "nested/cases.tsv",
      "studies/crosswalk/judges.csv",
    ]);
    expect(body.notRead.map((item) => [item.path, item.reason])).toEqual([
      [".DS_Store", "hidden"],
      ["notes.txt", "format"],
      ["~$firms.xlsx", "locked"],
      ["raw.csv", "header"],
    ]);
    for (const value of ["Northwind", "Contoso", "001001", "AB-1001", "2020-01-05"]) {
      expect(preview.output).not.toContain(value);
    }
    expect(existsSync(join(terminal.folder, "crosswalk"))).toBe(false);

    // One command: the computer is linked in the browser, and the canvas is named next.
    const running = await startAndLink(page, terminal);
    expect(running.output()).toContain("Starting the first canvas here.");
    const approval = await openApproval(page, running);
    // The folder's name is offered as the canvas's name.
    await expect(page.getByLabel("Name of this canvas")).toHaveValue("data");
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
    await page.screenshot({ path: join(SCREENS, "name-canvas-1440.png"), fullPage: true });
    await expectNoAccessibilityViolations(page);

    // A name is needed.
    await page.getByLabel("Name of this canvas").fill("   ");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText("Give the canvas a name.")).toBeVisible();
    await page.getByLabel("Name of this canvas").fill("Litigation panel");
    await page.getByRole("checkbox", { name: "Confidential: cases.tsv" }).check();
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByRole("heading", { name: "Litigation panel", level: 1 })).toBeVisible();
    await waitForOutput(
      running.output,
      /Saved the canvas Litigation panel in crosswalk\/litigation-panel\./,
    );

    // The canvas is saved in the data folder, with what was marked confidential.
    const saved = savedCanvas(terminal, "litigation-panel");
    expect(saved.name).toBe("Litigation panel");
    expect(saved.datasets.map((dataset) => [dataset.key, dataset.confidential])).toEqual([
      ["firms.csv", false],
      ["nested/cases.tsv", true],
      ["studies/crosswalk/judges.csv", false],
    ]);

    const cardFirms = page.getByRole("article", { name: "Dataset firms.csv" });
    const cardCases = page.getByRole("article", { name: "Dataset cases.tsv" });
    await expect(cardFirms.getByText("3 rows, 3 columns")).toBeVisible();
    await expect(page.getByText("Folder connected:")).toBeVisible();

    // A second tab on the same canvas is live too.
    const other = await context.newPage();
    await other.goto(approval);
    await expect(other.getByRole("heading", { name: "Litigation panel", level: 1 })).toBeVisible();
    await expect(other.getByText("Live", { exact: true })).toBeVisible();
    await other.close();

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

    // Drag a card, and its place is saved by the command, in the folder.
    const before = savedCanvas(terminal, "litigation-panel").datasets[0];
    const moved = page.waitForResponse(
      (response) => response.request().method() === "PATCH" && response.ok(),
    );
    await page.mouse.move(firmsBox.x + 60, firmsBox.y + 20);
    await page.mouse.down();
    await page.mouse.move(firmsBox.x + 160, firmsBox.y + 120, { steps: 8 });
    await page.mouse.move(firmsBox.x + 260, firmsBox.y + 270, { steps: 8 });
    await page.mouse.up();
    await moved;
    const after = savedCanvas(terminal, "litigation-panel").datasets[0];
    expect(Math.abs((after?.x ?? 0) - (before?.x ?? 0) - 200)).toBeLessThan(20);
    expect(Math.abs((after?.y ?? 0) - (before?.y ?? 0) - 250)).toBeLessThan(20);

    // Stopping the command leaves the canvas read-only, and says so.
    const stopped = await running.stop();
    expect(stopped.output).toContain("Stopped. The canvas is no longer connected.");
    await expect(page.getByText("Command not connected")).toBeVisible();
    await expect(
      page.getByRole("status").filter({ hasText: /is not connected, so nothing can be changed/ }),
    ).toBeVisible();
    await expect(
      cardCases.getByRole("button", { name: "Remove cases.tsv from the canvas" }),
    ).toHaveCount(0);
    await page.screenshot({ path: join(SCREENS, "canvas-read-only-1440.png") });
    await expectNoAccessibilityViolations(page);

    // Run again the next day: with no one at the terminal, the most recent canvas is picked up,
    // and with its files unchanged it opens straight on the canvas, where it was left.
    const again = terminal.start(["--no-browser"]);
    await waitForOutput(again.output, /Opening the canvas Litigation panel\./);
    const [, reopened] = await waitForOutput(
      again.output,
      /The canvas is open in the browser: (http\S+)/,
    );
    expect(reopened).not.toBe(approval);
    await openSessionPage(page, again);
    await expect(page.getByRole("heading", { name: "Litigation panel", level: 1 })).toBeVisible();
    await expect(page.getByText("Folder connected:")).toBeVisible();
    await expect(cardFirms).toBeVisible();
    const firmsAgain = await cardFirms.boundingBox();
    const casesAgain = await cardCases.boundingBox();
    const scale = (firmsAgain?.width ?? 0) / firmsBox.width;
    expect(
      Math.abs(
        (firmsAgain?.x ?? 0) -
          (casesAgain?.x ?? 0) -
          ((after?.x ?? 0) - (saved.datasets[1]?.x ?? 0)) * scale,
      ),
    ).toBeLessThan(2);

    // A second command for the same canvas is refused, in plain words.
    const second = await terminal.run(["--no-browser"]);
    expect(second.code).toBe(1);
    expect(second.output).toContain("This canvas is open in another crosswalk command.");
    await again.stop();

    // A file that changed is marked, and its confidential neighbour stays marked.
    terminal.write("firms.csv", FIRMS.replace("first_year", "first_year,sector"));
    const third = terminal.start(["--no-browser"]);
    await waitForOutput(third.output, /Some files changed\. Send them onto the canvas/);
    await openSessionPage(page, third);
    await expect(
      page.getByRole("heading", { name: "Send the changed files to Litigation panel" }),
    ).toBeVisible();
    const changedRow = page.getByRole("listitem").filter({
      has: page.getByRole("heading", { name: "firms.csv" }),
    });
    await expect(changedRow.getByText("Changed", { exact: true })).toBeVisible();
    const sameRow = page.getByRole("listitem").filter({
      has: page.getByRole("heading", { name: "cases.tsv" }),
    });
    await expect(sameRow.getByText("Changed", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("checkbox", { name: "Confidential: cases.tsv" })).toBeChecked();
    await expect(page.getByText("3 datasets with 9 columns, 1 new or changed")).toBeVisible();
    await page.screenshot({ path: join(SCREENS, "changed-files-1440.png"), fullPage: true });
    await expectNoAccessibilityViolations(page);
    await page.getByRole("button", { name: "Send" }).click();
    await expect(cardFirms.getByText("3 rows, 4 columns")).toBeVisible();
    expect(savedCanvas(terminal, "litigation-panel").datasets[0]?.columns).toHaveLength(4);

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

    // Remove a card, with a way back.
    await cardCases.getByRole("button", { name: "Remove cases.tsv from the canvas" }).click();
    await cardCases.getByRole("button", { name: "Keep" }).click();
    await expect(cardCases).toBeVisible();
    await cardCases.getByRole("button", { name: "Remove cases.tsv from the canvas" }).click();
    await cardCases.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(cardCases).toHaveCount(0);
    await expect(cardFirms).toBeVisible();
    expect(savedCanvas(terminal, "litigation-panel").datasets.map((item) => item.key)).toEqual([
      "firms.csv",
      "studies/crosswalk/judges.csv",
    ]);

    // Unlinking the computer stops its running command.
    await page.getByRole("link", { name: "Your computers" }).click();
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

  test("a new canvas beside a saved one needs a name of its own", async ({ page }) => {
    await signUp(page);
    const terminal = new Terminal(SERVER_URL);
    terminal.write("firms.csv", FIRMS);
    const first = await startAndLink(page, terminal);
    await openApproval(page, first);
    await page.getByLabel("Name of this canvas").fill("Firm panel");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByRole("heading", { name: "Firm panel", level: 1 })).toBeVisible();
    await first.stop();

    const second = terminal.start(["--no-browser", "--new"]);
    await waitForOutput(second.output, NAME_LINE);
    expect(second.output()).toContain("Starting a new canvas.");
    await openApproval(page, second);
    await page.getByLabel("Name of this canvas").fill("firm PANEL");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText("Another canvas in this folder has that name. Choose another one."),
    ).toBeVisible();
    await page.getByLabel("Name of this canvas").fill("Firm panel: 2020");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByRole("heading", { name: "Firm panel: 2020", level: 1 })).toBeVisible();
    await waitForOutput(second.output, /in crosswalk\/firm-panel-2020\./);
    await second.stop();
  });

  test("a folder named crosswalk that is not Crosswalk's stops the command", async ({ page }) => {
    await signUp(page);
    const terminal = new Terminal(SERVER_URL);
    terminal.write("crosswalk/mine.csv", "a,b\nx,y\n");
    const result = await terminal.run(["--no-browser"]);
    expect(result.code).toBe(1);
    expect(result.output).toContain("rename yours, then run crosswalk again");
    expect(result.output).not.toContain("Traceback");
  });

  test("a folder with nothing readable says so and lists what it left out", async ({ page }) => {
    await signUp(page);
    const terminal = new Terminal(SERVER_URL);
    terminal.write("notes.txt", "not a dataset");
    const running = await startAndLink(page, terminal);
    const [, url] = await waitForOutput(running.output, NAME_LINE);
    await waitForOutput(running.output, CONNECTED_LINE);
    expect(running.output()).toContain("No datasets were found in this folder.");
    await page.goto(url as string);
    await expect(page.getByRole("heading", { name: "Nothing here could be read" })).toBeVisible();
    await expect(page.getByText("notes.txt")).toBeVisible();
    await expect(page.getByRole("button", { name: "Send" })).toHaveCount(0);
    await expectNoAccessibilityViolations(page);
    await running.stop();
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
    await waitForOutput(running.output, NAME_LINE);
    await running.stop();
  });
});
