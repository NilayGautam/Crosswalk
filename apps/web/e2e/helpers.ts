import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import type { Plan } from "@crosswalk/contract";
import { expect, type Page } from "@playwright/test";
import { SERVER_URL } from "../playwright.config";
import { type Running, stopEveryCommand, Terminal, waitForOutput } from "./cli";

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
  await expect(
    page.getByRole("heading", { name: "Your canvases", exact: true, level: 1 }),
  ).toBeVisible();
  return email;
}

export const LINK_LINE = /Confirm the code (\S+) in the browser to link it: (http\S+)/;
/** What the command prints once its session is open: the page for the browser. */
export const SESSION_LINE =
  /(?:Name the canvas and send the datasets|Send them onto the canvas|The canvas is open) in the browser: (http\S+)/;
export const NAME_LINE = /Name the canvas and send the datasets in the browser: (http\S+)/;
export const CONNECTED_LINE = /Connected\. Keep this running/;

/**
 * Starts `crosswalk` in the terminal's folder and confirms its code in the
 * browser, like a person would. The test opens the pages it prints, so the
 * command opens nothing itself unless `opens` lets it, as it starts without
 * --no-browser, for a terminal whose environment gives it a stand-in opener.
 */
export async function startAndLink(
  page: Page,
  terminal: Terminal,
  args: string[] = [],
  opens = false,
): Promise<Running> {
  const running = terminal.start([...(opens ? [] : ["--no-browser"]), ...args]);
  const [, shown, url] = await waitForOutput(running.output, LINK_LINE);
  await page.goto(url as string);
  await expect(page.getByText(shown as string, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Link this computer" }).click();
  await expect(page.getByText("The computer is linked.")).toBeVisible();
  await waitForOutput(running.output, /Linked to /);
  return running;
}

/** Waits for the page the command printed, once it is connected, and opens it. Gives its address. */
export async function openSessionPage(page: Page, running: Running, from = 0): Promise<string> {
  const [, url] = await waitForOutput(running.output, SESSION_LINE, from);
  await waitForOutput(running.output, CONNECTED_LINE, from);
  await page.goto(url as string);
  return url as string;
}

/** Opens the page where a new canvas is named, once the command is connected. */
export async function openApproval(page: Page, running: Running, from = 0): Promise<string> {
  const url = await openSessionPage(page, running, from);
  await expect(page.getByRole("heading", { name: "Name the canvas", level: 1 })).toBeVisible();
  return url;
}

export function sessionOf(url: string): string {
  return new URL(url).searchParams.get("session") ?? "";
}

export async function expectNoAccessibilityViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(
    results.violations.map(
      (violation) =>
        `${violation.id}: ${violation.help} (${violation.nodes.map((node) => node.target.join(" ")).join(", ")})`,
    ),
  ).toEqual([]);
}

/** A small made-up CSV file with these columns and forty rows of made-up values. */
export function csv(columns: string[], rows = 40): string {
  const value = (column: string, row: number) => {
    if (column === "gvkey") {
      return String(1000 + (row % 7)).padStart(6, "0");
    }
    if (column.endsWith("year")) {
      return String(2005 + (row % 15));
    }
    return `${column.slice(0, 3).toUpperCase()}-${row}`;
  };
  const lines = Array.from({ length: rows }, (_, row) =>
    columns.map((column) => value(column, row)).join(","),
  );
  return [columns.join(","), ...lines, ""].join("\n");
}

export const DEFAULT_FILES: Record<string, string[]> = {
  "cases.csv": ["case_id", "gvkey", "filed_year"],
  "firms.csv": ["gvkey", "firm_name", "sic"],
  "sp500.csv": ["gvkey", "ticker"],
};

/** Stops every command the test started that is still running, however it was started. */
export async function stopCommands(): Promise<void> {
  await stopEveryCommand();
}

/**
 * Opens a new canvas the way a person does: made-up files in a folder, the
 * real `crosswalk` command, the computer linked in the browser, the canvas
 * named, and the files sent. Leaves the page on the canvas, and gives its
 * session, the datasets' ids by name, and the running command.
 */
export async function openCanvas(
  page: Page,
  name = "Panel",
  files: Record<string, string> = Object.fromEntries(
    Object.entries(DEFAULT_FILES).map(([file, columns]) => [file, csv(columns)]),
  ),
  /** Where the command reaches the server, such as a recorder in front of it. */
  server = SERVER_URL,
  /** More of the command's environment; with it, the command starts as a person starts it. */
  env?: Record<string, string>,
) {
  const terminal = new Terminal(server);
  Object.assign(terminal.env, env);
  for (const [file, content] of Object.entries(files)) {
    terminal.write(file, content);
  }
  const running = await startAndLink(page, terminal, [], env !== undefined);
  const url = await openApproval(page, running);
  await page.getByLabel("Name of this canvas").fill(name);
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  await expect(page.getByText("Folder connected:")).toBeVisible();
  const sessionId = sessionOf(url);
  const view = (await (await page.request.get(`/api/sessions/${sessionId}`)).json()) as {
    canvas: { datasets: { id: string; name: string }[] };
  };
  const ids = Object.fromEntries(view.canvas.datasets.map((item) => [item.name, item.id]));
  return { sessionId, url, ids, terminal, running };
}

/** Saves a plan the way the canvas does, on the revision the canvas holds now. */
export async function savePlan(page: Page, sessionId: string, plan: Plan): Promise<void> {
  const current = await page.request.get(`/api/sessions/${sessionId}/plan`);
  const { revision } = (await current.json()) as { revision: number };
  const saved = await page.request.put(`/api/sessions/${sessionId}/plan`, {
    data: { plan, revision },
  });
  expect(saved.ok()).toBe(true);
}
