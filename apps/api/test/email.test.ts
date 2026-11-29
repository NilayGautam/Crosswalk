import { like } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { verification } from "../src/db/schema";
import { Browser, ORIGIN, startTestServer, type TestServer } from "./harness";

let server: TestServer;

afterEach(async () => {
  await server.close();
});

const PASSWORD = "correct horse battery";
const NEXT = "/device/?user_code=ABCD1234";
const CALLBACK = `/verify-email/?next=${encodeURIComponent(NEXT)}`;

/** The path and query of a link in an email, to open on the test server. */
function pathOf(link: string): string {
  const url = new URL(link);
  expect(url.origin).toBe(ORIGIN);
  return `${url.pathname}${url.search}`;
}

function signUp(browser: Browser, email: string, callbackURL = CALLBACK) {
  return browser.json("/api/auth/sign-up/email", "POST", {
    name: "Ada",
    email,
    password: PASSWORD,
    callbackURL,
  });
}

function logIn(browser: Browser, email: string, password = PASSWORD) {
  return browser.json("/api/auth/sign-in/email", "POST", { email, password });
}

function askForReset(email: string) {
  return new Browser(server).json("/api/auth/request-password-reset", "POST", { email });
}

describe("email verification on the hosted site", () => {
  it("sends one email on sign up whose link confirms the address and signs the person in", async () => {
    server = await startTestServer({ emailVerification: true });
    const browser = new Browser(server);
    const created = await signUp(browser, "ada@example.com");
    expect(created.status).toBe(200);
    expect(((await created.json()) as { token: unknown }).token).toBeNull();
    expect((await browser.fetch("/api/me")).status).toBe(401);

    const sent = server.mail.to("ada@example.com");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.subject).toBe("Confirm your email for Crosswalk");
    expect(sent[0]?.html).toContain("Confirm your email");

    // The link may be opened in another browser than the one that signed up.
    const elsewhere = new Browser(server);
    const opened = await elsewhere.fetch(pathOf(server.mail.lastLink("ada@example.com")));
    expect(opened.status).toBe(302);
    expect(opened.headers.get("location")).toBe(CALLBACK);
    const me = await elsewhere.fetch("/api/me");
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ email: "ada@example.com" });

    expect((await logIn(new Browser(server), "ada@example.com")).status).toBe(200);
  });

  it("refuses to log in before the address is confirmed, and sends the link again on request", async () => {
    server = await startTestServer({ emailVerification: true });
    await signUp(new Browser(server), "ada@example.com");

    const browser = new Browser(server);
    const refused = await logIn(browser, "ada@example.com");
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: "EMAIL_NOT_VERIFIED" });
    expect((await browser.fetch("/api/me")).status).toBe(401);
    // Logging in does not send another email on its own.
    expect(server.mail.to("ada@example.com")).toHaveLength(1);

    const again = await browser.json("/api/auth/send-verification-email", "POST", {
      email: "ada@example.com",
      callbackURL: CALLBACK,
    });
    expect(again.status).toBe(200);
    expect(server.mail.to("ada@example.com")).toHaveLength(2);

    await browser.fetch(pathOf(server.mail.lastLink("ada@example.com")));
    expect((await browser.fetch("/api/me")).status).toBe(200);
  });

  it("answers a request for a link the same way for an address with no account", async () => {
    server = await startTestServer({ emailVerification: true });
    const response = await new Browser(server).json("/api/auth/send-verification-email", "POST", {
      email: "nobody@example.com",
      callbackURL: CALLBACK,
    });
    expect(response.status).toBe(200);
    expect(server.mail.sent).toHaveLength(0);
  });

  it("sends a link that was tampered with back to the page with the reason", async () => {
    server = await startTestServer({ emailVerification: true });
    const browser = new Browser(server);
    await signUp(browser, "ada@example.com");
    const link = new URL(server.mail.lastLink("ada@example.com"));
    link.searchParams.set("token", `${link.searchParams.get("token")}x`);
    const opened = await browser.fetch(`${link.pathname}${link.search}`);
    expect(opened.status).toBe(302);
    const landed = new URL(opened.headers.get("location") ?? "", ORIGIN);
    expect(landed.pathname).toBe("/verify-email/");
    expect(landed.searchParams.get("next")).toBe(NEXT);
    expect(landed.searchParams.get("error")).toBe("INVALID_TOKEN");
    expect((await browser.fetch("/api/me")).status).toBe(401);
  });

  it("answers a second sign up for an address the same way, and tells its owner by email", async () => {
    server = await startTestServer({ emailVerification: true });
    const first = await signUp(new Browser(server), "ada@example.com");
    const second = await signUp(new Browser(server), "ada@example.com");
    expect(second.status).toBe(first.status);
    const sent = server.mail.to("ada@example.com");
    expect(sent.map((email) => email.subject)).toEqual([
      "Confirm your email for Crosswalk",
      "You already have a Crosswalk account",
    ]);
    expect(server.mail.lastLink("ada@example.com")).toBe(`${ORIGIN}/login/`);
  });

  it("says in the public config that verification is on", async () => {
    server = await startTestServer({ emailVerification: true });
    const config = await server.request("/api/config");
    expect(await config.json()).toMatchObject({ emailVerification: true });
  });
});

describe("without an email service, as on a laptop", () => {
  it("signs a new account in right away and sends nothing", async () => {
    server = await startTestServer();
    const browser = new Browser(server);
    expect((await signUp(browser, "ada@example.com")).status).toBe(200);
    expect((await browser.fetch("/api/me")).status).toBe(200);
    expect(server.mail.sent).toHaveLength(0);
    const config = await server.request("/api/config");
    expect(await config.json()).toMatchObject({ emailVerification: false });
  });
});

describe("password reset", () => {
  it("emails a link that sets a new password, after which the old one stops working", async () => {
    server = await startTestServer({ emailVerification: true });
    const browser = new Browser(server);
    await signUp(browser, "ada@example.com");
    await browser.fetch(pathOf(server.mail.lastLink("ada@example.com")));
    expect((await browser.fetch("/api/me")).status).toBe(200);

    expect((await askForReset("ada@example.com")).status).toBe(200);
    const email = server.mail.to("ada@example.com").at(-1);
    expect(email?.subject).toBe("Reset your Crosswalk password");
    const link = new URL(server.mail.lastLink("ada@example.com"));
    expect(link.origin).toBe(ORIGIN);
    expect(link.pathname).toBe("/reset-password/");
    const token = link.searchParams.get("token");
    expect(token).toBeTruthy();

    const reset = await new Browser(server).json("/api/auth/reset-password", "POST", {
      newPassword: "a brand new password",
      token,
    });
    expect(reset.status).toBe(200);

    // Every browser that was signed in signs in again.
    expect((await browser.fetch("/api/me")).status).toBe(401);
    expect((await logIn(new Browser(server), "ada@example.com")).status).toBe(401);
    expect(
      (await logIn(new Browser(server), "ada@example.com", "a brand new password")).status,
    ).toBe(200);

    // A link works once.
    const reused = await new Browser(server).json("/api/auth/reset-password", "POST", {
      newPassword: "yet another password",
      token,
    });
    expect(reused.status).toBe(400);
    expect(await reused.json()).toMatchObject({ code: "INVALID_TOKEN" });
  });

  it("confirms the address of an account that had not confirmed it yet", async () => {
    server = await startTestServer({ emailVerification: true });
    await signUp(new Browser(server), "ada@example.com");
    await askForReset("ada@example.com");
    const token = new URL(server.mail.lastLink("ada@example.com")).searchParams.get("token");
    await new Browser(server).json("/api/auth/reset-password", "POST", {
      newPassword: "a brand new password",
      token,
    });
    expect(
      (await logIn(new Browser(server), "ada@example.com", "a brand new password")).status,
    ).toBe(200);
  });

  it("answers the same way for an address with no account, and sends nothing to it", async () => {
    server = await startTestServer();
    await new Browser(server).signUp("ada@example.com");
    const known = await askForReset("ada@example.com");
    const unknown = await askForReset("nobody@example.com");
    expect(unknown.status).toBe(known.status);
    expect(await unknown.json()).toEqual(await known.json());
    expect(server.mail.to("nobody@example.com")).toHaveLength(0);
    expect(server.mail.to("ada@example.com")).toHaveLength(1);
  });

  it("works on a laptop too, and its link lasts an hour", async () => {
    server = await startTestServer();
    await new Browser(server).signUp("ada@example.com");
    const before = Date.now();
    await askForReset("ada@example.com");
    const [row] = await server.db
      .select({ expiresAt: verification.expiresAt })
      .from(verification)
      .where(like(verification.identifier, "reset-password:%"));
    const lasts = (row?.expiresAt.getTime() ?? 0) - before;
    expect(lasts).toBeGreaterThan(59 * 60 * 1000);
    expect(lasts).toBeLessThanOrEqual(61 * 60 * 1000);
  });

  it("refuses a short new password", async () => {
    server = await startTestServer();
    await new Browser(server).signUp("ada@example.com");
    await askForReset("ada@example.com");
    const token = new URL(server.mail.lastLink("ada@example.com")).searchParams.get("token");
    const reset = await new Browser(server).json("/api/auth/reset-password", "POST", {
      newPassword: "short",
      token,
    });
    expect(reset.status).toBe(400);
    expect(await reset.json()).toMatchObject({ code: "PASSWORD_TOO_SHORT" });
  });
});
