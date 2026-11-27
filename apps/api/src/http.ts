import type { z } from "zod";

/** Every CLI session announces itself with a user agent that starts like this. */
export const CLI_USER_AGENT_PREFIX = "crosswalk-cli/";

/** What the session check puts on every API request. */
export type AppEnv = {
  Variables: {
    userId: string;
    userName: string;
    userEmail: string;
    sessionId: string;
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
