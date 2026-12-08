import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { OUTBOX_PORT } from "../playwright.config";
import { expectNoAccessibilityViolations, PASSWORD, SCREENS, signUp } from "./helpers";

interface SentEmail {
  to: string;
  subject: string;
  text: string;
}

/** Every email the server would have sent, which it posts to this stand-in instead. */
const sent: SentEmail[] = [];
let outbox: Server;

test.beforeAll(async () => {
  outbox = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      sent.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as SentEmail);
      response.writeHead(204).end();
    });
  });
  await new Promise<void>((resolve) => outbox.listen(OUTBOX_PORT, "127.0.0.1", resolve));
});

test.afterAll(async () => {
  await new Promise((resolve) => outbox.close(resolve));
});

/** The link in the newest email the server would have sent to this address, once it is there. */
async function linkSentTo(address: string, subject: string): Promise<string> {
  let link: string | undefined;
  await expect
    .poll(() => {
      const email = sent.filter((one) => one.to === address && one.subject === subject).at(-1);
      link = email?.text.match(/https?:\/\/\S+/)?.[0];
      return link;
    })
    .toBeTruthy();
  return link as string;
}

test("a forgotten password is reset from the emailed link", async ({ page, browser }) => {
  const email = await signUp(page);

  // Someone who is not signed in asks for the link from the log in page.
  const context = await browser.newContext();
  const visitor = await context.newPage();
  await visitor.goto("/login/");
  await visitor.getByRole("link", { name: "Forgot your password?" }).click();
  await expect(
    visitor.getByRole("heading", { name: "Reset your password", level: 1 }),
  ).toBeVisible();
  await expectNoAccessibilityViolations(visitor);
  await visitor.getByLabel("Email").fill(email);
  await visitor.getByRole("button", { name: "Send the link" }).click();
  await expect(visitor.getByRole("heading", { name: "Check your email", level: 1 })).toBeVisible();
  await expect(visitor.getByText(email)).toBeVisible();
  await visitor.screenshot({ path: join(SCREENS, "forgot-password-sent-1440.png") });

  const link = await linkSentTo(email, "Reset your Crosswalk password");
  expect(new URL(link).pathname).toBe("/reset-password/");
  await visitor.goto(link);
  await expect(
    visitor.getByRole("heading", { name: "Choose a new password", level: 1 }),
  ).toBeVisible();
  await expectNoAccessibilityViolations(visitor);

  // The two passwords must match.
  await visitor.getByLabel("New password").fill("a new long password");
  await visitor.getByLabel("Type it again").fill("a new long passwort");
  await visitor.getByRole("button", { name: "Save the new password" }).click();
  await expect(visitor.getByText("The two passwords do not match.")).toBeVisible();
  await visitor.screenshot({ path: join(SCREENS, "reset-password-1440.png"), fullPage: true });

  await visitor.getByLabel("Type it again").fill("a new long password");
  await visitor.getByRole("button", { name: "Save the new password" }).click();
  await expect(visitor.getByRole("heading", { name: "Log in", level: 1 })).toBeVisible();
  await expect(
    visitor.getByText("Your password was changed. Log in with the new one."),
  ).toBeVisible();

  // The old password no longer works, and the new one does.
  await visitor.getByLabel("Email").fill(email);
  await visitor.getByLabel("Password").fill(PASSWORD);
  await visitor.getByRole("button", { name: "Log in" }).click();
  await expect(visitor.getByText("That email and password do not match an account.")).toBeVisible();
  await visitor.getByLabel("Password").fill("a new long password");
  await visitor.getByRole("button", { name: "Log in" }).click();
  await expect(
    visitor.getByRole("heading", { name: "Your canvases", exact: true, level: 1 }),
  ).toBeVisible();

  // The browser that was signed in with the old password is signed out.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Log in", level: 1 })).toBeVisible();

  // A link works once, and a used one offers a new one.
  await visitor.goto(link);
  await visitor.getByLabel("New password").fill("a third long password");
  await visitor.getByLabel("Type it again").fill("a third long password");
  await visitor.getByRole("button", { name: "Save the new password" }).click();
  await expect(visitor.getByText("This reset link no longer works.")).toBeVisible();
  await visitor.getByRole("link", { name: "Send a new link" }).click();
  await expect(
    visitor.getByRole("heading", { name: "Reset your password", level: 1 }),
  ).toBeVisible();
  await context.close();
});
