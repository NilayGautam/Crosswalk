import { emptyPlan, type Plan, type StoredPlan } from "@crosswalk/contract";
import { describe, expect, it } from "vitest";
import { addOutputFile } from "./plan-edit";

/** The plan with one file of this name, which these tests use to tell plans apart. */
function setName(plan: Plan, fileName: string): Plan {
  return addOutputFile({ ...plan, outputs: [] }, undefined, fileName).plan;
}

/** The name of the plan's one file, or "output" when it has none. */
function nameOf(plan: Plan): string {
  return plan.outputs[0]?.fileName ?? "output";
}

import { ApiError } from "./api";
import { CONFLICT_NOTICE, createPlanStore, type PlanBackend } from "./plan-store";

/** A stand-in for the server that keeps one plan and refuses stale revisions, as the server does. */
class FakeServer implements PlanBackend {
  stored: StoredPlan = { plan: emptyPlan(), revision: 0, updatedAt: "" };
  saves: { fileName: string; revision: number }[] = [];
  keepalives: boolean[] = [];
  failNext = false;
  /** How many saves after failNext to refuse as well. */
  failMore = 0;

  load = async (): Promise<StoredPlan> => structuredClone(this.stored);

  save = async (plan: Plan, revision: number, keepalive: boolean) => {
    this.keepalives.push(keepalive);
    await new Promise((resolve) => setTimeout(resolve, 5));
    if (this.failNext) {
      this.failNext = this.failMore > 0;
      this.failMore = Math.max(0, this.failMore - 1);
      throw new Error("Crosswalk could not be reached.");
    }
    this.saves.push({ fileName: nameOf(plan), revision });
    if (revision !== this.stored.revision) {
      return { ok: false as const, current: structuredClone(this.stored) };
    }
    this.stored = { plan: structuredClone(plan), revision: revision + 1, updatedAt: "" };
    return { ok: true as const, stored: structuredClone(this.stored) };
  };

  /** Another window saves a plan. */
  elsewhere(fileName: string) {
    this.stored = {
      plan: setName(this.stored.plan, fileName),
      revision: this.stored.revision + 1,
      updatedAt: "",
    };
  }
}

const named = (fileName: string) => (plan: Plan) => setName(plan, fileName);

async function settle(store: ReturnType<typeof createPlanStore>) {
  await store.getState().flush();
}

describe("the plan store", () => {
  it("takes no change before the saved plan has loaded, so none is lost to the load", async () => {
    const server = new FakeServer();
    server.elsewhere("saved");
    const store = createPlanStore(server, 5);
    store.getState().change(named("too soon"));
    expect(store.getState()).toMatchObject({ dirty: false, status: "loading" });
    await store.getState().load();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(server.saves).toEqual([]);
    expect(nameOf(store.getState().plan)).toBe("saved");
    expect(store.getState().notice).toBeNull();
  });

  it("takes no change while the canvas is read-only, and takes them again once it is not", async () => {
    const server = new FakeServer();
    const store = createPlanStore(server, 5);
    await store.getState().load();
    store.getState().setWritable(false);
    store.getState().change(named("away"));
    expect(nameOf(store.getState().plan)).toBe("output");
    store.getState().setWritable(true);
    store.getState().change(named("back"));
    await settle(store);
    expect(server.saves).toEqual([{ fileName: "back", revision: 0 }]);
  });

  it("shows a change at once and saves a burst of changes as one", async () => {
    const server = new FakeServer();
    const store = createPlanStore(server, 20);
    await store.getState().load();
    store.getState().change(named("a"));
    store.getState().change(named("ab"));
    store.getState().change(named("abc"));
    expect(nameOf(store.getState().plan)).toBe("abc");
    expect(store.getState().dirty).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(server.saves).toEqual([{ fileName: "abc", revision: 0 }]);
    expect(store.getState()).toMatchObject({ revision: 1, dirty: false });
  });

  it("saves a change made while the last save was on its way, on the new revision", async () => {
    const server = new FakeServer();
    const store = createPlanStore(server, 0);
    await store.getState().load();
    store.getState().change(named("first"));
    const flushing = store.getState().flush();
    store.getState().change(named("second"));
    await flushing;
    await settle(store);
    expect(server.saves).toEqual([
      { fileName: "first", revision: 0 },
      { fileName: "second", revision: 1 },
    ]);
    expect(nameOf(server.stored.plan)).toBe("second");
    expect(store.getState().revision).toBe(2);
  });

  it("takes the server's plan when a change conflicts, and says so", async () => {
    const server = new FakeServer();
    const store = createPlanStore(server, 0);
    await store.getState().load();
    server.elsewhere("theirs");
    store.getState().change(named("mine"));
    await settle(store);
    expect(store.getState()).toMatchObject({ revision: 1, dirty: false, notice: CONFLICT_NOTICE });
    expect(nameOf(store.getState().plan)).toBe("theirs");
    store.getState().change(named("again"));
    expect(store.getState().notice).toBeNull();
    await settle(store);
    expect(nameOf(server.stored.plan)).toBe("again");
  });

  it("picks up a plan saved elsewhere, but not over a change still waiting", async () => {
    const server = new FakeServer();
    const store = createPlanStore(server, 1000);
    await store.getState().load();
    server.elsewhere("theirs");
    await store.getState().load();
    expect(nameOf(store.getState().plan)).toBe("theirs");

    store.getState().change(named("mine"));
    server.elsewhere("later");
    await store.getState().load();
    expect(nameOf(store.getState().plan)).toBe("mine");
  });

  it("never goes back to an older revision when a slow load arrives after a save", async () => {
    const server = new FakeServer();
    const store = createPlanStore(server, 0);
    await store.getState().load();
    // The server answers this load with revision 0, but the answer is slow to arrive.
    let arrive: () => void = () => {};
    const slow = server.load();
    server.load = () =>
      new Promise<StoredPlan>((resolve) => {
        arrive = () => void slow.then(resolve);
      });
    const loading = store.getState().load();
    store.getState().change(named("mine"));
    await settle(store);
    expect(store.getState()).toMatchObject({ revision: 1, dirty: false });

    arrive();
    await loading;
    expect(store.getState().revision).toBe(1);
    expect(nameOf(store.getState().plan)).toBe("mine");
  });

  it("keeps a change that could not be sent and sends it on the next try", async () => {
    const server = new FakeServer();
    const store = createPlanStore(server, 0);
    await store.getState().load();
    server.failNext = true;
    store.getState().change(named("kept"));
    await settle(store);
    expect(store.getState().error).toBe("The plan was not saved. Crosswalk could not be reached.");
    expect(store.getState().dirty).toBe(true);
    await settle(store);
    expect(store.getState().error).toBeNull();
    expect(nameOf(server.stored.plan)).toBe("kept");
  });

  it("sends a change that failed while the command was away once the command is back", async () => {
    const server = new FakeServer();
    const store = createPlanStore(server, 0);
    await store.getState().load();
    server.failNext = true;
    store.getState().change(named("kept"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(store.getState().dirty).toBe(true);
    store.getState().setWritable(false);
    store.getState().setWritable(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(store.getState()).toMatchObject({ dirty: false, error: null, revision: 1 });
    expect(nameOf(server.stored.plan)).toBe("kept");
  });

  it("asks for a save that outlives the page only when the page is going away", async () => {
    const server = new FakeServer();
    const store = createPlanStore(server, 1000);
    await store.getState().load();
    store.getState().change(named("first"));
    await store.getState().flush();
    store.getState().change(named("leaving"));
    await store.getState().flush({ keepalive: true });
    expect(server.keepalives).toEqual([false, true]);
    expect(nameOf(server.stored.plan)).toBe("leaving");
  });

  it("sends a change again on its own when a save fails while the command stays connected", async () => {
    const server = new FakeServer();
    const store = createPlanStore(server, 0, 5);
    await store.getState().load();
    server.failNext = true;
    server.failMore = 1;
    store.getState().change(named("kept"));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(store.getState()).toMatchObject({ dirty: false, error: null, revision: 1 });
    expect(nameOf(server.stored.plan)).toBe("kept");
    expect(server.keepalives).toHaveLength(3);
  });

  it("does not send again a change the server refused as wrong", async () => {
    const server = new FakeServer();
    let tries = 0;
    const store = createPlanStore(
      {
        load: server.load,
        save: async () => {
          tries += 1;
          throw new ApiError("That plan is not valid.", 400);
        },
      },
      0,
      5,
    );
    await store.getState().load();
    store.getState().change(named("bad"));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(tries).toBe(1);
    expect(store.getState()).toMatchObject({
      dirty: true,
      error: "The plan was not saved. That plan is not valid.",
    });
  });

  it("sends nothing more once the canvas has gone, even after a save that failed", async () => {
    const server = new FakeServer();
    let tries = 0;
    const store = createPlanStore(
      {
        load: server.load,
        save: async () => {
          tries += 1;
          await new Promise((resolve) => setTimeout(resolve, 5));
          throw new ApiError("Crosswalk could not be reached.", 0);
        },
      },
      1000,
      5,
    );
    await store.getState().load();
    store.getState().change(named("left"));
    const leaving = store.getState().flush();
    store.getState().setWritable(false);
    await leaving;
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(tries).toBe(1);
  });

  it("sends a change again when the command dropped before saving it", async () => {
    const server = new FakeServer();
    let refused = false;
    const store = createPlanStore(
      {
        load: server.load,
        save: async (plan, revision, keepalive) => {
          if (!refused) {
            refused = true;
            throw new ApiError("The command is not connected.", 409, { code: "disconnected" });
          }
          return server.save(plan, revision, keepalive);
        },
      },
      0,
      5,
    );
    await store.getState().load();
    store.getState().change(named("kept"));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(store.getState()).toMatchObject({ dirty: false, error: null, revision: 1 });
    expect(nameOf(server.stored.plan)).toBe("kept");
  });

  it("takes a save whose answer was lost for saved, and keeps the change made after it", async () => {
    const server = new FakeServer();
    let first = true;
    const store = createPlanStore(
      {
        load: server.load,
        save: async (plan, revision, keepalive) => {
          const answer = await server.save(plan, revision, keepalive);
          if (first) {
            first = false;
            // The command saved the change, but its answer came after the server gave up waiting.
            throw new ApiError("The folder's command did not answer in time.", 504);
          }
          return answer;
        },
      },
      0,
      1000,
    );
    await store.getState().load();
    store.getState().change(named("first"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    store.getState().change(named("second"));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(store.getState()).toMatchObject({
      dirty: false,
      error: null,
      notice: null,
      revision: 2,
    });
    expect(nameOf(store.getState().plan)).toBe("second");
    expect(nameOf(server.stored.plan)).toBe("second");
  });
});
