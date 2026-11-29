import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/env";

function folder(): string {
  return mkdtempSync(join(tmpdir(), "crosswalk-env-"));
}

describe("loadConfig", () => {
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
      CROSSWALK_EMAIL_CONNECTION: "endpoint=https://mail.example/;accesskey=c2VjcmV0",
      CROSSWALK_EMAIL_FROM: "crosswalk@mail.example",
    });
    expect(config.email).toEqual({
      connection: "endpoint=https://mail.example/;accesskey=c2VjcmV0",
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
    ).toThrow("CROSSWALK_EMAIL_CONNECTION must be set when DATABASE_URL is set.");
  });

  it("refuses an email connection without the address the email comes from", () => {
    expect(() =>
      loadConfig({
        CROSSWALK_DATA_DIR: folder(),
        CROSSWALK_EMAIL_CONNECTION: "endpoint=https://mail.example/;accesskey=c2VjcmV0",
      }),
    ).toThrow("CROSSWALK_EMAIL_FROM must be set when CROSSWALK_EMAIL_CONNECTION is set.");
  });
});
