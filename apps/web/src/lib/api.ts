import type { Plan, PublicConfig, StoredPlan } from "@crosswalk/contract";
import type { AiKeySummary, AiProvider, ChatEntry, PutKeyResponse } from "@crosswalk/contract/ai";
import type {
  ExamplesAnswer,
  ExamplesRequest,
  MeasureAnswer,
  MeasureRequest,
  PairsAnswer,
  PairsBody,
  RunKind,
  RunRecord,
  SessionSummary,
  SessionView,
} from "@crosswalk/contract/folder";
import type { ModelRegistry } from "@crosswalk/contract/models";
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
async function call(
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

async function request<T>(
  path: string,
  method = "GET",
  body?: unknown,
  keepalive = false,
): Promise<T> {
  const response = await call(path, method, body, { keepalive });
  return parse(await response.text()) as T;
}

/** Posts a request whose answer is a server-sent event stream, and answers with the response. */
export function postStream(path: string, body: unknown, signal: AbortSignal): Promise<Response> {
  return call(path, "POST", body, { signal });
}

/** The address of a live session, or of one of its parts. */
export function at(sessionId: string, part = ""): string {
  return `/api/sessions/${encodeURIComponent(sessionId)}${part}`;
}

export interface Account {
  id: string;
  name: string;
  email: string;
}

export interface Device {
  id: string;
  label: string;
  linkedAt: string;
  lastUsedAt: string;
  current: boolean;
}

export const api = {
  config: () => request<PublicConfig>("/api/config"),
  me: () => request<Account>("/api/me"),

  /**
   * Makes an account. The answer has no token when the address must be
   * confirmed first: the emailed link signs the person in and opens callbackURL.
   */
  signUp: (name: string, email: string, password: string, callbackURL: string) =>
    request<{ token: string | null }>("/api/auth/sign-up/email", "POST", {
      name,
      email,
      password,
      callbackURL,
    }),
  sendVerificationEmail: (email: string, callbackURL: string) =>
    request<unknown>("/api/auth/send-verification-email", "POST", { email, callbackURL }),
  /** Answers the same whether or not the address has an account. */
  requestPasswordReset: (email: string) =>
    request<unknown>("/api/auth/request-password-reset", "POST", { email }),
  resetPassword: (token: string, newPassword: string) =>
    request<unknown>("/api/auth/reset-password", "POST", { token, newPassword }),
  signIn: (email: string, password: string) =>
    request<unknown>("/api/auth/sign-in/email", "POST", { email, password }),
  signOut: () => request<unknown>("/api/auth/sign-out", "POST", {}),
  googleSignInUrl: async (callbackURL: string) => {
    const result = await request<{ url?: string }>("/api/auth/sign-in/social", "POST", {
      provider: "google",
      callbackURL,
      disableRedirect: true,
    });
    if (result.url === undefined) {
      throw new ApiError("Google sign-in did not start. Try again.", 500);
    }
    return result.url;
  },

  sessions: async () => (await request<{ sessions: SessionSummary[] }>("/api/sessions")).sessions,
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

  chat: async (sessionId: string) =>
    (await request<{ entries: ChatEntry[] }>(at(sessionId, "/chat"))).entries,

  latestRun: async (sessionId: string) =>
    (await request<{ run: RunRecord | null }>(at(sessionId, "/runs/latest"))).run,
  startRun: async (sessionId: string, kind: RunKind, plan: Plan, resume: string | null = null) =>
    (await request<{ run: RunRecord }>(at(sessionId, "/runs"), "POST", { kind, plan, resume })).run,

  aiKeys: async () => (await request<{ keys: AiKeySummary[] }>("/api/ai-keys")).keys,
  putAiKey: (provider: AiProvider, key: string, workspaceId: string | null) =>
    request<PutKeyResponse>(`/api/ai-keys/${provider}`, "PUT", {
      key,
      ...(workspaceId === null ? {} : { workspaceId }),
    }),
  removeAiKey: (provider: AiProvider) => request<unknown>(`/api/ai-keys/${provider}`, "DELETE"),
  /** The run-time models of the providers the user has a key for. */
  aiModels: () => request<ModelRegistry>("/api/ai-models"),

  devices: async () => (await request<{ devices: Device[] }>("/api/devices")).devices,
  unlinkDevice: (id: string) => request<unknown>(`/api/devices/${id}`, "DELETE"),

  deviceRequest: (userCode: string) =>
    request<{ user_code: string; status: string }>(
      `/api/auth/device?user_code=${encodeURIComponent(userCode)}`,
    ),
  approveDevice: (userCode: string) =>
    request<unknown>("/api/auth/device/approve", "POST", { userCode }),
  denyDevice: (userCode: string) => request<unknown>("/api/auth/device/deny", "POST", { userCode }),
};
