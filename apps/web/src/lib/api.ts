import type { Plan, StoredPlan } from "@crosswalk/contract";
import type {
  ExamplesAnswer,
  ExamplesRequest,
  MeasureAnswer,
  MeasureRequest,
  PairsAnswer,
  PairsBody,
  RunKind,
  RunRecord,
  SessionView,
} from "@crosswalk/contract/folder";
import type { SaveResult } from "./plan-store";

/** An error whose message is written for the person using the app. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** The response body, for a caller that needs more than the message. */
    readonly body: unknown = null,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

const OFFLINE_MESSAGE = "Crosswalk could not be reached. Check that the server is running.";

/** Picks the most useful sentence out of an error response body. */
export function errorMessage(body: unknown, status: number): string {
  if (typeof body === "object" && body !== null) {
    const record = body as Record<string, unknown>;
    for (const key of ["error_description", "message", "error"]) {
      const value = record[key];
      if (typeof value === "string" && value.trim() !== "") {
        return value;
      }
    }
  }
  return `Something went wrong (${status}).`;
}

function parse(text: string): unknown {
  if (text === "") {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Sends a request and answers with its response, or throws the ApiError its body describes. */
export async function call(
  path: string,
  method: string,
  body: unknown,
  options: { keepalive?: boolean; signal?: AbortSignal } = {},
): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: "same-origin",
      keepalive: options.keepalive ?? false,
      signal: options.signal,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    if (options.signal?.aborted) {
      throw error;
    }
    throw new ApiError(OFFLINE_MESSAGE, 0);
  }
  if (!response.ok) {
    const parsed = parse(await response.text());
    throw new ApiError(errorMessage(parsed, response.status), response.status, parsed);
  }
  return response;
}

export async function request<T>(
  path: string,
  method = "GET",
  body?: unknown,
  keepalive = false,
): Promise<T> {
  const response = await call(path, method, body, { keepalive });
  return parse(await response.text()) as T;
}

/** The address of a live session, or of one of its parts. */
export function at(sessionId: string, part = ""): string {
  return `/api/sessions/${encodeURIComponent(sessionId)}${part}`;
}

export const api = {
  session: (sessionId: string) => request<SessionView>(at(sessionId)),
  approve: (sessionId: string, name: string | null, confidentialKeys: string[]) =>
    request<unknown>(at(sessionId, "/approve"), "POST", { name, confidentialKeys }),

  moveCard: (sessionId: string, cardId: string, x: number, y: number) =>
    // A move may be sent as its page goes away, and must outlive it.
    request<unknown>(
      at(sessionId, `/cards/${encodeURIComponent(cardId)}`),
      "PATCH",
      { x, y },
      true,
    ),
  /** Asks the canvas's command to measure how two cards' rows pair, for each option. Counts only. */
  measure: async (sessionId: string, body: MeasureRequest & { plan: Plan }) =>
    (await request<{ answer: MeasureAnswer }>(at(sessionId, "/measure"), "POST", body)).answer,
  /**
   * Asks the canvas's command to draw examples of a run's name match, and to
   * open them on the person's computer. Only the file's name and counts come back.
   */
  examples: async (sessionId: string, body: ExamplesRequest) =>
    (await request<{ answer: ExamplesAnswer }>(at(sessionId, "/examples"), "POST", body)).answer,
  /**
   * Asks the canvas's command to draw sample pairs of a pairing before any
   * run, and to open them on the person's computer. Only the file's name and
   * counts come back.
   */
  pairs: async (sessionId: string, body: PairsBody) =>
    (await request<{ answer: PairsAnswer }>(at(sessionId, "/pairs"), "POST", body)).answer,
  removeDataset: (sessionId: string, datasetId: string) =>
    request<unknown>(at(sessionId, `/datasets/${datasetId}`), "DELETE"),

  plan: (sessionId: string) => request<StoredPlan>(at(sessionId, "/plan")),
  savePlan: async (
    sessionId: string,
    plan: Plan,
    revision: number,
    keepalive = false,
  ): Promise<SaveResult> => {
    try {
      const stored = await request<StoredPlan>(
        at(sessionId, "/plan"),
        "PUT",
        { plan, revision },
        keepalive,
      );
      return { ok: true, stored };
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        const current = (error.body as { current?: StoredPlan } | null)?.current;
        if (current !== undefined) {
          return { ok: false, current };
        }
      }
      throw error;
    }
  },

  latestRun: async (sessionId: string) =>
    (await request<{ run: RunRecord | null }>(at(sessionId, "/runs/latest"))).run,
  startRun: async (sessionId: string, kind: RunKind, plan: Plan, resume: string | null = null) =>
    (await request<{ run: RunRecord }>(at(sessionId, "/runs"), "POST", { kind, plan, resume })).run,
};
