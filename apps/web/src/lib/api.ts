import type { Dataset, Plan, Project, PublicConfig, StoredPlan } from "@crosswalk/contract";
import type { FolderSession, ProjectFolder } from "@crosswalk/contract/folder";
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

async function request<T>(
  path: string,
  method = "GET",
  body?: unknown,
  keepalive = false,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: "same-origin",
      keepalive,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(OFFLINE_MESSAGE, 0);
  }
  const text = await response.text();
  let parsed: unknown = null;
  if (text !== "") {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  if (!response.ok) {
    throw new ApiError(errorMessage(parsed, response.status), response.status, parsed);
  }
  return parsed as T;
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

  signUp: (name: string, email: string, password: string) =>
    request<unknown>("/api/auth/sign-up/email", "POST", { name, email, password }),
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

  projects: async () => (await request<{ projects: Project[] }>("/api/projects")).projects,
  project: async (id: string) =>
    (await request<{ project: { id: string; name: string } }>(`/api/projects/${id}`)).project,
  createProject: async (name: string) =>
    (await request<{ project: Project }>("/api/projects", "POST", { name })).project,
  renameProject: (id: string, name: string) =>
    request<unknown>(`/api/projects/${id}`, "PATCH", { name }),
  deleteProject: (id: string) => request<unknown>(`/api/projects/${id}`, "DELETE"),

  datasets: async (projectId: string) =>
    (await request<{ datasets: Dataset[] }>(`/api/projects/${projectId}/datasets`)).datasets,
  moveDataset: (projectId: string, datasetId: string, x: number, y: number) =>
    // A move may be sent as its page goes away, and must outlive it.
    request<unknown>(`/api/projects/${projectId}/datasets/${datasetId}`, "PATCH", { x, y }, true),
  removeDataset: (projectId: string, datasetId: string) =>
    request<unknown>(`/api/projects/${projectId}/datasets/${datasetId}`, "DELETE"),

  projectFolder: (projectId: string) => request<ProjectFolder>(`/api/projects/${projectId}/folder`),

  folderSession: (sessionId: string) =>
    request<FolderSession>(`/api/folder-sessions/${encodeURIComponent(sessionId)}`),
  approveFolderSession: (sessionId: string, projectId: string, confidentialKeys: string[]) =>
    request<unknown>(`/api/folder-sessions/${encodeURIComponent(sessionId)}/approve`, "POST", {
      projectId,
      confidentialKeys,
    }),

  plan: (projectId: string) => request<StoredPlan>(`/api/projects/${projectId}/plan`),
  savePlan: async (projectId: string, plan: Plan, revision: number): Promise<SaveResult> => {
    try {
      const stored = await request<StoredPlan>(`/api/projects/${projectId}/plan`, "PUT", {
        plan,
        revision,
      });
      return { ok: true, stored };
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        return { ok: false, current: (error.body as { current: StoredPlan }).current };
      }
      throw error;
    }
  },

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
