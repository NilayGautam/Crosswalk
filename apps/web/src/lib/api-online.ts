import type { PublicConfig } from "@crosswalk/contract";
import type {
  AiKeySummary,
  AiProvider,
  ChatEntry,
  MatchInstructionsAnswer,
  MatchInstructionsBody,
  PutKeyResponse,
} from "@crosswalk/contract/ai";
import type { SessionSummary } from "@crosswalk/contract/folder";
import type { ModelRegistry } from "@crosswalk/contract/models";
import { ApiError, at, call, request } from "./api";

// The requests only the hosted app makes: accounts, devices, AI keys and models, and chat.
// The offline build replaces this file with a stand-in (offline/overlay), so none of
// these addresses reach its files; the real one is kept beside it for its types only.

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

/** Posts a request whose answer is a server-sent event stream, and answers with the response. */
export function postStream(path: string, body: unknown, signal: AbortSignal): Promise<Response> {
  return call(path, "POST", body, { signal });
}

export const onlineApi = {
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
  chat: async (sessionId: string) =>
    (await request<{ entries: ChatEntry[] }>(at(sessionId, "/chat"))).entries,

  /** Asks Claude to write a matcher's instructions from a link's note; saves nothing. */
  matchInstructions: (sessionId: string, body: MatchInstructionsBody) =>
    request<MatchInstructionsAnswer>(at(sessionId, "/match-instructions"), "POST", body),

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
