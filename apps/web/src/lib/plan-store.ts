import { emptyPlan, type Plan, type StoredPlan } from "@crosswalk/contract";
import { createStore, type StoreApi } from "zustand/vanilla";
import { ApiError } from "./api";
import { samePlan } from "./run-flow";

/** What saving a plan can come back with. */
export type SaveResult = { ok: true; stored: StoredPlan } | { ok: false; current: StoredPlan };

/** Where the plan is saved: through the server, by the canvas's command, or a stand-in for it. */
export interface PlanBackend {
  load: () => Promise<StoredPlan>;
  /** Saves the plan; `keepalive` asks for a save that outlives the page it was sent from. */
  save: (plan: Plan, revision: number, keepalive: boolean) => Promise<SaveResult>;
}

export const CONFLICT_NOTICE =
  "Your last change conflicted with a change made in another window, so the plan now shows the saved version. Make the change again if you still want it.";

export interface PlanState {
  status: "loading" | "ready" | "error";
  plan: Plan;
  /** The revision the plan on screen was made from. */
  revision: number;
  /** True while a change has not been saved yet. */
  dirty: boolean;
  /** Shown once after a change was refused because the plan moved on elsewhere. */
  notice: string | null;
  /** Why the last save or load failed, until one works. */
  error: string | null;
  /** False while nothing can be saved, as when the canvas's command is not connected. */
  writable: boolean;
  /** Reads the plan from the backend, keeping a change that is still waiting to be saved. */
  load: () => Promise<void>;
  /**
   * Applies a change on screen at once and saves it shortly after. A change
   * before the saved plan has loaded, or while the canvas is read-only, is
   * not taken, since it could not be saved.
   */
  change: (edit: (plan: Plan) => Plan) => void;
  /** Sets whether changes can be saved; a change still waiting is sent once they can be again. */
  setWritable: (writable: boolean) => void;
  /** Sends a waiting change now, with `keepalive` when the page is going away. */
  flush: (options?: { keepalive?: boolean }) => Promise<void>;
  dismissNotice: () => void;
}

export type PlanStore = StoreApi<PlanState>;

export const SAVE_DELAY_MS = 400;
/** The wait before a failed save is sent again, doubled after each failure up to MAX_RETRY_MS. */
export const RETRY_DELAY_MS = 1000;
export const MAX_RETRY_MS = 30_000;

/**
 * True for a failure a later try can get past: no answer, a server fault, the
 * command's timeout, or a command that dropped before it saved the change.
 */
function transient(error: unknown): boolean {
  if (!(error instanceof ApiError) || error.status === 0 || error.status >= 500) {
    return true;
  }
  const body = error.body as { code?: unknown } | null;
  return body?.code === "disconnected";
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong.";
}

/**
 * The plan as the canvas holds it. Changes are shown at once and saved after a
 * short pause, one save at a time, each naming the revision it was made on.
 * When the server says the plan changed elsewhere first, the server's plan
 * wins and the user is told.
 */
export function createPlanStore(
  backend: PlanBackend,
  delayMs = SAVE_DELAY_MS,
  retryMs = RETRY_DELAY_MS,
): PlanStore {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight: Promise<void> | null = null;
  let failures = 0;
  /** Saves whose answer never came, any of which the command may still have saved. */
  let unanswered: { plan: Plan; revision: number }[] = [];

  const store = createStore<PlanState>((set, get) => {
    async function send(keepalive = false): Promise<void> {
      while (inFlight !== null) {
        await inFlight;
      }
      const { plan, revision, dirty } = get();
      if (!dirty) {
        return;
      }
      const attempt = (async () => {
        try {
          const result = await backend.save(plan, revision, keepalive);
          failures = 0;
          const lost = unanswered;
          unanswered = [];
          if (
            !result.ok &&
            lost.some(
              (item) =>
                result.current.revision === item.revision + 1 &&
                samePlan(result.current.plan, item.plan),
            )
          ) {
            const saved = samePlan(get().plan, result.current.plan);
            set({ revision: result.current.revision, dirty: !saved, error: null });
            if (!saved) {
              schedule();
            }
          } else if (result.ok) {
            const unchanged = get().plan === plan;
            set({ revision: result.stored.revision, dirty: !unchanged, error: null });
            if (!unchanged) {
              schedule();
            }
          } else {
            set({
              plan: result.current.plan,
              revision: result.current.revision,
              dirty: false,
              error: null,
              notice: CONFLICT_NOTICE,
            });
          }
        } catch (error) {
          set({ error: `The plan was not saved. ${messageOf(error)}` });
          failures += 1;
          if (transient(error)) {
            unanswered.push({ plan, revision });
          }
          if (get().writable && transient(error)) {
            schedule(Math.min(MAX_RETRY_MS, retryMs * 2 ** (failures - 1)));
          }
        }
      })();
      inFlight = attempt;
      await attempt;
      inFlight = null;
    }

    function schedule(wait = delayMs) {
      if (timer !== null) {
        clearTimeout(timer);
      }
      timer = setTimeout(() => {
        timer = null;
        void send();
      }, wait);
    }

    return {
      status: "loading",
      plan: emptyPlan(),
      revision: 0,
      dirty: false,
      notice: null,
      error: null,
      writable: true,
      load: async () => {
        try {
          const stored = await backend.load();
          const current = get();
          // A change still waiting is saved on the revision it was made on,
          // and the server refuses it if this newer plan should win.
          if (current.dirty || inFlight !== null) {
            set({ status: "ready" });
            return;
          }
          // A load that was answered before a later save arrives after it. Only a
          // newer revision replaces the plan on screen, never an older one.
          if (current.status !== "ready" || stored.revision > current.revision) {
            set({ status: "ready", plan: stored.plan, revision: stored.revision, error: null });
          }
        } catch (error) {
          if (get().status === "loading") {
            set({ status: "error", error: messageOf(error) });
          }
        }
      },
      change: (edit) => {
        const { status, writable } = get();
        if (status !== "ready" || !writable) {
          return;
        }
        const before = get().plan;
        const after = edit(before);
        if (after === before) {
          return;
        }
        set({ plan: after, dirty: true, notice: null });
        schedule();
      },
      flush: async (options) => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        await send(options?.keepalive ?? false);
      },
      setWritable: (writable) => {
        const reopened = writable && !get().writable;
        set({ writable });
        if (reopened && get().dirty) {
          schedule();
        }
      },
      dismissNotice: () => set({ notice: null }),
    };
  });
  return store;
}
