import type { z } from "zod";

/** Every CLI session announces itself with a user agent that starts like this. */
export const CLI_USER_AGENT_PREFIX = "crosswalk-cli/";

/** The largest request body the API reads. */
export const MAX_BODY_BYTES = 16 * 1024 * 1024;

/** What the session check puts on every API request. */
export type AppEnv = {
  Variables: {
    userId: string;
    userName: string;
    userEmail: string;
    sessionId: string;
    /** Whether the request comes from a linked `crosswalk` command rather than a browser. */
    cli: boolean;
  };
};

/** The first problem with a request body, said so a person can fix it. */
export function firstIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  if (issue === undefined) {
    return "The request is not valid.";
  }
  const where = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
  return `${where}${issue.message}`;
}

/** The request body as JSON, or undefined when it is not JSON. */
export async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
}

/**
 * Logs an unexpected error by its kind and where it was raised. Its message is
 * left out, because it may quote what a request held, and nothing about a
 * canvas is ever written to the server's logs.
 */
export function logError(where: string, error: unknown): void {
  if (error instanceof Error) {
    const frames = (error.stack ?? "").split("\n").filter((line) => /^\s+at /.test(line));
    console.error(`${where}: ${error.name}\n${frames.join("\n")}`);
  } else {
    console.error(`${where}: a thrown ${typeof error}`);
  }
}
