import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import type { DatasetCard } from "@crosswalk/contract";
import { expect, type Page, request } from "@playwright/test";
import { SERVER_URL } from "../playwright.config";
import { type Running, type Terminal, waitForOutput } from "./cli";

/** Where the tests save the screenshots a person reviews. */
export const SCREENS = join(import.meta.dirname, "..", "test-results", "screens");

export const PASSWORD = "a long enough password";
let counter = 0;

function newEmail(): string {
  counter += 1;
  return `researcher${Date.now()}${counter}@example.com`;
}

export async function signUp(page: Page, email = newEmail()): Promise<string> {
  await page.goto("/signup/");
  await page.getByLabel("Name").fill("Ada Researcher");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible();
  return email;
}

export async function createProject(page: Page, name: string): Promise<string> {
  await page.getByLabel("New project").fill(name);
  await page.getByRole("button", { name: "Create project" }).click();
  const link = page.getByRole("link", { name });
  await expect(link).toBeVisible();
  const href = await link.getAttribute("href");
  const id = new URL(href ?? "", SERVER_URL).searchParams.get("id");
  expect(id).toBeTruthy();
  return id as string;
}

export const LINK_LINE = /Confirm the code (\S+) in the browser to link it: (http\S+)/;
export const APPROVAL_LINE = /send the datasets in the browser: (http\S+)/;
export const CONNECTED_LINE = /Connected\. Keep this running/;

/**
 * Starts `crosswalk` in the terminal's folder and confirms its code in the
 * browser, like a person would. The command opens no browser itself here, so
 * the test opens the pages it prints.
 */
export async function startAndLink(page: Page, terminal: Terminal): Promise<Running> {
  const running = terminal.start(["--no-browser"]);
  const [, shown, url] = await waitForOutput(running.output, LINK_LINE);
  await page.goto(url as string);
  await expect(page.getByText(shown as string, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Link this computer" }).click();
  await expect(page.getByText("The computer is linked.")).toBeVisible();
  await waitForOutput(running.output, /Linked to /);
  return running;
}

/** Waits for the approval page the command printed, once it is connected, and opens it. */
export async function openApproval(page: Page, running: Running, from = 0): Promise<string> {
  const [, url] = await waitForOutput(running.output, APPROVAL_LINE, from);
  await waitForOutput(running.output, CONNECTED_LINE, from);
  await page.goto(url as string);
  await expect(page.getByRole("heading", { name: "Send datasets to a project" })).toBeVisible();
  return url as string;
}

export async function expectNoAccessibilityViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(results.violations.map((violation) => `${violation.id}: ${violation.help}`)).toEqual([]);
}

export function card(name: string, columns: string[]): DatasetCard {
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
export async function seedDatasets(
  page: Page,
  projectId: string,
  datasets: DatasetCard[] = [
    card("cases.csv", ["case_id", "gvkey", "filed_year"]),
    card("firms.csv", ["gvkey", "firm_name", "sic"]),
    card("sp500.csv", ["gvkey", "ticker"]),
  ],
): Promise<Record<string, string>> {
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
      datasets,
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
  const stored = (await listed.json()) as { datasets: { id: string; name: string }[] };
  return Object.fromEntries(stored.datasets.map((dataset) => [dataset.name, dataset.id]));
}
