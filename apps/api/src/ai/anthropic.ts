import Anthropic, { type ClientOptions } from "@anthropic-ai/sdk";

/** What the server calls Anthropic with on a user's behalf: their key, and the workspace it is for. */
export interface AnthropicCredentials {
  apiKey: string;
  /**
   * The workspace a key that belongs to the whole organization should use,
   * or null for a key made inside a workspace, which needs none.
   */
  workspaceId: string | null;
}

/** The header Anthropic reads the workspace from, for a key that is not scoped to one. */
export const WORKSPACE_HEADER = "anthropic-workspace-id";

/**
 * An Anthropic client for one user's credentials. Every client the server
 * builds for a user comes from here, so the workspace, when there is one,
 * goes with every request: the key check and the chat alike.
 */
export function anthropicClient(
  credentials: AnthropicCredentials,
  options: Omit<ClientOptions, "apiKey" | "defaultHeaders"> = {},
): Anthropic {
  return new Anthropic({
    ...options,
    apiKey: credentials.apiKey,
    defaultHeaders:
      credentials.workspaceId === null
        ? undefined
        : { [WORKSPACE_HEADER]: credentials.workspaceId },
  });
}

/** The message in an Anthropic error body, `{ type: "error", error: { type, message } }`, if any. */
function bodyMessage(error: InstanceType<typeof Anthropic.APIError>): string | null {
  const body: unknown = error.error;
  if (typeof body !== "object" || body === null || !("error" in body)) {
    return null;
  }
  const inner: unknown = body.error;
  if (typeof inner !== "object" || inner === null || !("message" in inner)) {
    return null;
  }
  return typeof inner.message === "string" ? inner.message : null;
}

/**
 * True when Anthropic refused a request because the key belongs to the whole
 * organization, not one workspace, and the request did not say which
 * workspace to use. The refusal is a client error the SDK types as a bad
 * request, an authentication, or a permission error. No field of the body
 * names this case on its own, so its message is matched, narrowly, on the
 * phrase that asks for the workspace header.
 */
export function needsWorkspace(error: unknown): boolean {
  if (
    !(
      error instanceof Anthropic.BadRequestError ||
      error instanceof Anthropic.AuthenticationError ||
      error instanceof Anthropic.PermissionDeniedError
    )
  ) {
    return false;
  }
  return bodyMessage(error)?.includes(`must include the ${WORKSPACE_HEADER} header`) === true;
}
