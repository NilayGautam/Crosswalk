import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/env";

const ORIGIN = "http://localhost:8787";
const SECRETS = { CROSSWALK_AUTH_SECRET: "auth-secret", CROSSWALK_AI_KEY_SECRET: "seal-secret" };

describe("loadConfig", () => {
  it("takes a stand-in for OpenRouter's key check, or for email, only on this machine", () => {
    // Every saved OpenRouter key is sent to the first address, and every email to the second.
    for (const name of ["CROSSWALK_OPENROUTER_KEY_URL", "CROSSWALK_MAIL_OUTBOX_URL"] as const) {
      const local = "http://127.0.0.1:8897/api/v1/key";
      const config = loadConfig({ ...SECRETS, [name]: local }, ORIGIN);
      expect([config.openrouterKeyUrl, config.mailOutboxUrl]).toContain(local);
      for (const elsewhere of ["https://keys.example.com/api/v1/key", "file:///etc/key", "nope"]) {
        expect(() => loadConfig({ ...SECRETS, [name]: elsewhere }, ORIGIN)).toThrow(
          `${name} must be an http address on this machine.`,
        );
      }
    }
  });

  it("is open at the address it was asked at, with no email, on a laptop", () => {
    const config = loadConfig(SECRETS, ORIGIN);
    expect(config.publicUrl).toBe(ORIGIN);
    expect(config.trustedOrigins).toEqual([ORIGIN]);
    // Without an email service each email is printed, and no address needs confirming.
    expect(config.email).toBeNull();
    expect(config.google).toBeNull();
  });

  it("trusts the web app's own address too, when its dev server forwards here", () => {
    const config = loadConfig(
      { ...SECRETS, CROSSWALK_PUBLIC_URL: "http://localhost:3210/" },
      ORIGIN,
    );
    expect(config.publicUrl).toBe("http://localhost:3210");
    expect(config.trustedOrigins).toEqual(["http://localhost:3210", ORIGIN]);
  });

  it("takes the hosted site's address, secrets, and email from its settings", () => {
    const config = loadConfig(
      {
        CROSSWALK_HOSTED: "true",
        CROSSWALK_PUBLIC_URL: "https://crosswalk.example",
        CROSSWALK_AUTH_SECRET: "auth-from-env",
        CROSSWALK_AI_KEY_SECRET: "seal-from-env",
        CROSSWALK_RESEND_API_KEY: "re_test_key",
        CROSSWALK_EMAIL_FROM: "crosswalk@mail.example",
      },
      "https://crosswalk.example",
    );
    expect(config.email).toEqual({ apiKey: "re_test_key", from: "crosswalk@mail.example" });
    expect(config.trustedOrigins).toEqual(["https://crosswalk.example"]);
    expect(config.secret).toBe("auth-from-env");
    expect(config.aiKeySecret).toBe("seal-from-env");
  });

  it("never makes up a secret, which would differ in every copy of the Worker", () => {
    expect(() =>
      loadConfig({ CROSSWALK_HOSTED: "true", CROSSWALK_AI_KEY_SECRET: "seal-from-env" }, ORIGIN),
    ).toThrow("CROSSWALK_AUTH_SECRET must be set as a Worker secret.");
    expect(() => loadConfig({ CROSSWALK_AUTH_SECRET: "auth-secret" }, ORIGIN)).toThrow(
      "CROSSWALK_AI_KEY_SECRET is not set. Start the server with pnpm start or pnpm dev, which make it.",
    );
  });

  it("refuses to serve a hosted site that cannot send email", () => {
    expect(() => loadConfig({ ...SECRETS, CROSSWALK_HOSTED: "true" }, ORIGIN)).toThrow(
      "CROSSWALK_RESEND_API_KEY must be set on the hosted site.",
    );
  });

  it("refuses a Resend key without the address the email comes from", () => {
    expect(() =>
      loadConfig({ ...SECRETS, CROSSWALK_RESEND_API_KEY: "re_test_key" }, ORIGIN),
    ).toThrow("CROSSWALK_EMAIL_FROM must be set when CROSSWALK_RESEND_API_KEY is set.");
  });
});
