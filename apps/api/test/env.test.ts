import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/env";

function folder(): string {
  return mkdtempSync(join(tmpdir(), "crosswalk-env-"));
}

describe("loadConfig", () => {
  it("takes a stand-in for OpenRouter's key check only on this machine", () => {
    // Every saved OpenRouter key is sent to this address when it is checked.
    const dataDir = folder();
    const local = "http://127.0.0.1:8897/api/v1/key";
    expect(
      loadConfig({ CROSSWALK_DATA_DIR: dataDir, CROSSWALK_OPENROUTER_KEY_URL: local })
        .openrouterKeyUrl,
    ).toBe(local);
    for (const elsewhere of ["https://keys.example.com/api/v1/key", "file:///etc/key", "nope"]) {
      expect(() =>
        loadConfig({ CROSSWALK_DATA_DIR: dataDir, CROSSWALK_OPENROUTER_KEY_URL: elsewhere }),
      ).toThrow("CROSSWALK_OPENROUTER_KEY_URL must be an http address on this machine.");
    }
  });

  it("keeps the embedded database and makes its secrets in the data folder by default", () => {
    const dataDir = folder();
    const config = loadConfig({ CROSSWALK_DATA_DIR: dataDir });
    expect(config.databaseUrl).toBeNull();
    expect(config.host).toBe("127.0.0.1");
    expect(readFileSync(join(dataDir, "auth-secret"), "utf8").trim()).toBe(config.secret);
    expect(loadConfig({ CROSSWALK_DATA_DIR: dataDir }).aiKeySecret).toBe(config.aiKeySecret);
    // Without an email service each email is printed, and no address needs confirming.
    expect(config.email).toBeNull();
  });

  it("takes a hosted server's database, address, and secrets from the environment", () => {
    const config = loadConfig({
      CROSSWALK_DATA_DIR: folder(),
      DATABASE_URL: "postgres://user:pass@db.example:5432/crosswalk",
      CROSSWALK_HOST: "0.0.0.0",
      CROSSWALK_AUTH_SECRET: "auth-from-env",
      CROSSWALK_AI_KEY_SECRET: "seal-from-env",
      CROSSWALK_RESEND_API_KEY: "re_test_key",
      CROSSWALK_EMAIL_FROM: "crosswalk@mail.example",
    });
    expect(config.email).toEqual({
      apiKey: "re_test_key",
      from: "crosswalk@mail.example",
    });
    expect(config.databaseUrl).toBe("postgres://user:pass@db.example:5432/crosswalk");
    expect(config.host).toBe("0.0.0.0");
    expect(config.secret).toBe("auth-from-env");
    expect(config.aiKeySecret).toBe("seal-from-env");
  });

  it("refuses to make up secrets on a hosted server, where they would not survive a restart", () => {
    expect(() =>
      loadConfig({
        CROSSWALK_DATA_DIR: folder(),
        DATABASE_URL: "postgres://user:pass@db.example:5432/crosswalk",
        CROSSWALK_AI_KEY_SECRET: "seal-from-env",
      }),
    ).toThrow("CROSSWALK_AUTH_SECRET must be set when DATABASE_URL is set.");
  });

  it("refuses to start a hosted server that cannot send email", () => {
    expect(() =>
      loadConfig({
        CROSSWALK_DATA_DIR: folder(),
        DATABASE_URL: "postgres://user:pass@db.example:5432/crosswalk",
        CROSSWALK_AUTH_SECRET: "auth-from-env",
        CROSSWALK_AI_KEY_SECRET: "seal-from-env",
      }),
    ).toThrow("CROSSWALK_RESEND_API_KEY must be set when DATABASE_URL is set.");
  });

  it("refuses a Resend key without the address the email comes from", () => {
    expect(() =>
      loadConfig({
        CROSSWALK_DATA_DIR: folder(),
        CROSSWALK_RESEND_API_KEY: "re_test_key",
      }),
    ).toThrow("CROSSWALK_EMAIL_FROM must be set when CROSSWALK_RESEND_API_KEY is set.");
  });
});
