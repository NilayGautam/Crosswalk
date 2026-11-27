import { emptyPlan, type Plan, type StoredPlan } from "@crosswalk/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Browser, startTestServer, type TestServer } from "./harness";

let server: TestServer;

beforeEach(async () => {
  server = await startTestServer();
});

afterEach(async () => {
  await server.close();
});

async function owner(): Promise<{ browser: Browser; projectId: string }> {
  const browser = new Browser(server);
  await browser.signUp("ada@example.com");
  return { browser, projectId: await browser.createProject("Panel") };
}

function planNamed(fileName: string): Plan {
  const plan = emptyPlan();
  plan.output.fileName = fileName;
  plan.output.mainDatasetId = "cases";
  return plan;
}

async function save(browser: Browser, projectId: string, plan: Plan, revision: number) {
  return browser.json(`/api/projects/${projectId}/plan`, "PUT", { plan, revision });
}

describe("plans", () => {
  it("starts every project with the empty plan at revision 0", async () => {
    const { browser, projectId } = await owner();
    const response = await browser.fetch(`/api/projects/${projectId}/plan`);
    expect(response.status).toBe(200);
    const stored = (await response.json()) as StoredPlan;
    expect(stored.plan).toEqual(emptyPlan());
    expect(stored.revision).toBe(0);
  });

  it("stores a plan, bumps the revision, and returns it on the next read", async () => {
    const { browser, projectId } = await owner();
    const first = await save(browser, projectId, planNamed("first"), 0);
    expect(first.status).toBe(200);
    expect(((await first.json()) as StoredPlan).revision).toBe(1);

    const second = await save(browser, projectId, planNamed("second"), 1);
    expect(((await second.json()) as StoredPlan).revision).toBe(2);

    const read = (await (
      await browser.fetch(`/api/projects/${projectId}/plan`)
    ).json()) as StoredPlan;
    expect(read.revision).toBe(2);
    expect(read.plan).toEqual(planNamed("second"));
  });

  it("refuses a save on a stale revision and answers with the stored plan", async () => {
    const { browser, projectId } = await owner();
    await save(browser, projectId, planNamed("mine"), 0);

    for (const stale of [0, 5]) {
      const refused = await save(browser, projectId, planNamed("theirs"), stale);
      expect(refused.status).toBe(409);
      const body = (await refused.json()) as { error: string; current: StoredPlan };
      expect(body.current.revision).toBe(1);
      expect(body.current.plan.output.fileName).toBe("mine");
    }
  });

  it("refuses a plan that does not follow the schema and stores nothing", async () => {
    const { browser, projectId } = await owner();
    const broken = { ...emptyPlan(), output: { ...emptyPlan().output, fileName: "a/b" } };
    const response = await save(browser, projectId, broken, 0);
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toContain("output.fileName");

    const missing = await browser.json(`/api/projects/${projectId}/plan`, "PUT", { revision: 0 });
    expect(missing.status).toBe(400);

    const read = (await (
      await browser.fetch(`/api/projects/${projectId}/plan`)
    ).json()) as StoredPlan;
    expect(read.revision).toBe(0);
  });

  it("hides a project's plan from everyone but its owner", async () => {
    const { browser, projectId } = await owner();
    await save(browser, projectId, planNamed("mine"), 0);

    const other = new Browser(server);
    await other.signUp("eve@example.com");
    expect((await other.fetch(`/api/projects/${projectId}/plan`)).status).toBe(404);
    expect((await save(other, projectId, planNamed("hers"), 1)).status).toBe(404);
    expect((await server.request(`/api/projects/${projectId}/plan`)).status).toBe(401);

    const read = (await (
      await browser.fetch(`/api/projects/${projectId}/plan`)
    ).json()) as StoredPlan;
    expect(read.plan.output.fileName).toBe("mine");
  });

  it("refuses a save from a page Crosswalk does not trust", async () => {
    const { browser, projectId } = await owner();
    const response = await server.request(`/api/projects/${projectId}/plan`, {
      method: "PUT",
      headers: { origin: "https://elsewhere.example", "content-type": "application/json" },
      body: JSON.stringify({ plan: planNamed("x"), revision: 0 }),
    });
    expect(response.status).toBe(403);
    const read = (await (
      await browser.fetch(`/api/projects/${projectId}/plan`)
    ).json()) as StoredPlan;
    expect(read.revision).toBe(0);
  });

  it("tells the project's open canvases that the plan changed", async () => {
    const { browser, projectId } = await owner();
    let told = 0;
    server.events.subscribe(projectId, () => {
      told += 1;
    });
    await save(browser, projectId, planNamed("mine"), 0);
    expect(told).toBe(1);
    await save(browser, projectId, planNamed("stale"), 0);
    expect(told).toBe(1);
  });
});
