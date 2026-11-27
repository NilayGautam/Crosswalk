import { eq } from "drizzle-orm";
import type { Database } from "./db/client";
import { session as sessionTable } from "./db/schema";
import { CLI_USER_AGENT_PREFIX } from "./http";

/** True when the session was opened by a linked CLI rather than a browser. */
export async function fromCli(db: Database, sessionId: string): Promise<boolean> {
  const rows = await db
    .select({ userAgent: sessionTable.userAgent })
    .from(sessionTable)
    .where(eq(sessionTable.id, sessionId))
    .limit(1);
  return rows[0]?.userAgent?.startsWith(CLI_USER_AGENT_PREFIX) ?? false;
}
