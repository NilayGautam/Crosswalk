import { CLI_CLIENT_ID } from "@crosswalk/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { describeDevice } from "../src/app";
import {
  Browser,
  card,
  cliFetch,
  linkCli,
  ORIGIN,
  openBody,
  startTestServer,
  type TestServer,
} from "./harness";

let server: TestServer;

beforeEach(async () => {
  server = await startTestServer();
});

afterEach(async () => {
  await server.close();
});

function cli(token: string) {
  return cliFetch(server, token);
}

describe("accounts", () => {
  it("signs a new account in right away", async () => {
    const browser = new Browser(server);
    await browser.signUp("ada@example.com");
    const me = await browser.fetch("/api/me");
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ email: "ada@example.com", name: "ada" });
  });

  it("refuses requests without a session", async () => {
    const response = await server.request("/api/projects");
    expect(response.status).toBe(401);
  });

  it("logs in with the password and out again", async () => {
    const first = new Browser(server);
    await first.signUp("ada@example.com", "a long password");

    const wrong = await new Browser(server).json("/api/auth/sign-in/email", "POST", {
      email: "ada@example.com",
      password: "not the password",
    });
    expect(wrong.status).toBe(401);

    const second = new Browser(server);
    const right = await second.json("/api/auth/sign-in/email", "POST", {
      email: "ada@example.com",
      password: "a long password",
    });
    expect(right.status).toBe(200);
    expect((await second.fetch("/api/me")).status).toBe(200);

    await second.json("/api/auth/sign-out", "POST", {});
    expect((await second.fetch("/api/me")).status).toBe(401);
  });

  it("refuses a second account for the same email", async () => {
    await new Browser(server).signUp("ada@example.com");
    const again = await new Browser(server).json("/api/auth/sign-up/email", "POST", {
      name: "Ada",
      email: "ada@example.com",
      password: "another password",
    });
    expect(again.ok).toBe(false);
  });

  it("refuses a short password", async () => {
    const response = await new Browser(server).json("/api/auth/sign-up/email", "POST", {
      name: "Ada",
      email: "ada@example.com",
      password: "short",
    });
    expect(response.status).toBe(400);
  });

  it("says whether Google sign-in and email verification are on", async () => {
    const response = await server.request("/api/config");
    expect(await response.json()).toEqual({
      googleSignIn: false,
      emailVerification: false,
      publicUrl: ORIGIN,
    });
  });
});

describe("what the account holds", () => {
  it("is sign-in, your computers, and AI keys: there are no projects or saved canvases", async () => {
    const browser = new Browser(server);
    await browser.signUp("ada@example.com");
    for (const path of ["/api/projects", "/api/projects/p1/datasets", "/api/folder-sessions"]) {
      expect((await browser.fetch(path)).status).toBe(404);
    }
    expect((await browser.fetch("/api/sessions")).status).toBe(200);
  });

  it("refuses a state-changing request from another site", async () => {
    const direct = await server.request("/api/ai-keys/openai", {
      method: "PUT",
      headers: { origin: "https://evil.example", "content-type": "application/json" },
      body: JSON.stringify({ key: "sk-made-up-key-for-tests-0000" }),
    });
    expect(direct.status).toBe(403);
  });
});

describe("linking the CLI", () => {
  it("hands the CLI a token once the user approves the code", async () => {
    const browser = new Browser(server);
    await browser.signUp("ada@example.com");
    const token = await linkCli(server, browser);
    const me = await cli(token)("/api/me", "GET");
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ email: "ada@example.com" });
  });

  it("points the user at the device page", async () => {
    const response = await server.request("/api/auth/device/code", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_id: CLI_CLIENT_ID }),
    });
    const body = (await response.json()) as {
      user_code: string;
      verification_uri: string;
      verification_uri_complete: string;
      interval: number;
    };
    expect(body.verification_uri).toBe(`${ORIGIN}/device`);
    expect(body.verification_uri_complete).toBe(`${ORIGIN}/device?user_code=${body.user_code}`);
    expect(body.interval).toBe(2);
  });

  it("keeps the CLI waiting until the code is approved", async () => {
    const codeResponse = await server.request("/api/auth/device/code", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_id: CLI_CLIENT_ID }),
    });
    const code = (await codeResponse.json()) as { device_code: string };
    const tokenResponse = await server.request("/api/auth/device/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: code.device_code,
        client_id: CLI_CLIENT_ID,
      }),
    });
    expect(tokenResponse.status).toBe(400);
    expect(await tokenResponse.json()).toMatchObject({ error: "authorization_pending" });
  });

  it("refuses a client that is not the CLI", async () => {
    const response = await server.request("/api/auth/device/code", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_id: "someone-else" }),
    });
    expect(response.status).toBe(400);
  });

  it("lists your computers and unlinks one", async () => {
    const browser = new Browser(server);
    await browser.signUp("ada@example.com");
    const token = await linkCli(server, browser, "crosswalk-cli/0.1.0 (Ada's MacBook; macOS)");

    const list = (await (await browser.fetch("/api/devices")).json()) as {
      devices: { id: string; label: string; current: boolean }[];
    };
    expect(list.devices).toHaveLength(1);
    expect(list.devices[0]).toMatchObject({ label: "Ada's MacBook, macOS", current: false });

    const other = new Browser(server);
    await other.signUp("grace@example.com");
    const deviceId = list.devices[0]?.id as string;
    expect((await other.json(`/api/devices/${deviceId}`, "DELETE")).status).toBe(404);

    expect((await browser.json(`/api/devices/${deviceId}`, "DELETE")).status).toBe(200);
    expect((await cli(token)("/api/me", "GET")).status).toBe(401);
    expect((await browser.fetch("/api/me")).status).toBe(200);
  });

  it("does not let the device list unlink the browser session", async () => {
    const browser = new Browser(server);
    await browser.signUp("ada@example.com");
    const list = (await (await browser.fetch("/api/devices")).json()) as { devices: unknown[] };
    expect(list.devices).toEqual([]);

    const current = (await (await browser.fetch("/api/auth/get-session")).json()) as {
      session: { id: string };
    };
    const refused = await browser.json(`/api/devices/${current.session.id}`, "DELETE");
    expect(refused.status).toBe(404);
    expect((await browser.fetch("/api/me")).status).toBe(200);
  });
});

describe("a scan", () => {
  async function linked() {
    const browser = new Browser(server);
    await browser.signUp("ada@example.com");
    return { browser, send: cli(await linkCli(server, browser)) };
  }

  it("refuses a NUL character with a message instead of a server error", async () => {
    const { send } = await linked();
    const bad = card("a.csv", ["ok", "bro\u0000ken"]);
    const response = await send("/api/sessions", "POST", openBody({ datasets: [bad] }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("NUL") });
  });

  it("refuses a malformed scan", async () => {
    const { send } = await linked();
    const scan = (datasets: unknown[]) => send("/api/sessions", "POST", openBody({ datasets }));
    expect((await scan([{ ...card("a.csv"), rowCount: 2_147_483_648 }])).status).toBe(400);
    expect((await scan([{ ...card("a.csv"), rowCount: -1 }])).status).toBe(400);
    expect((await scan([card("a.csv"), card("a.csv")])).status).toBe(400);
    expect((await send("/api/sessions", "POST", "nonsense")).status).toBe(400);
  });
});

describe("describeDevice", () => {
  it("reads the machine out of the CLI's user agent", () => {
    expect(describeDevice("crosswalk-cli/0.1.0 (Ada's MacBook; macOS)")).toBe(
      "Ada's MacBook, macOS",
    );
    expect(describeDevice("crosswalk-cli/0.1.0")).toBe("Crosswalk CLI");
  });
});
