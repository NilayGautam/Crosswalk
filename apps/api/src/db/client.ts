import type { D1Database } from "@cloudflare/workers-types";
import { drizzle } from "drizzle-orm/d1";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";
import * as schema from "./schema";

/**
 * The accounts database: SQLite, reached without blocking. On the site and on
 * a laptop it is Cloudflare D1; the tests open the same tables in memory.
 * Its migrations are applied by the deploy, never when the server starts.
 */
export type Database = BaseSQLiteDatabase<"async", unknown, typeof schema>;

/** The D1 database a Worker was given, with Crosswalk's tables. */
export function d1Database(d1: D1Database): Database {
  return drizzle(d1, { schema });
}
