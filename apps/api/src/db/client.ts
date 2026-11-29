import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePostgres } from "drizzle-orm/node-postgres";
import { migrate as migratePostgres } from "drizzle-orm/node-postgres/migrator";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import pg from "pg";
import * as schema from "./schema";

const MIGRATIONS_FOLDER = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "drizzle");

export type Database = ReturnType<typeof drizzle<typeof schema>>;

export interface DatabaseHandle {
  db: Database;
  close: () => Promise<void>;
}

/**
 * Opens the embedded Postgres and brings it up to the latest migration.
 * Pass a folder to keep the data, or nothing for a throwaway database in
 * memory, which is what the tests use. Given `from`, the database starts
 * as a copy of that one, which is much faster than starting an empty one.
 */
export async function openDatabase(dataDir?: string, from?: PGlite): Promise<DatabaseHandle> {
  if (dataDir !== undefined) {
    mkdirSync(dataDir, { recursive: true });
  }
  const client =
    from !== undefined
      ? ((await from.clone()) as PGlite)
      : dataDir === undefined
        ? new PGlite()
        : new PGlite(dataDir);
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  return { db, close: () => client.close() };
}

/**
 * Connects to a Postgres server, as the hosted site does, and brings it up to
 * the latest migration. The tables and queries are the same as the embedded one's.
 */
export async function openPostgres(url: string): Promise<DatabaseHandle> {
  const pool = new pg.Pool({ connectionString: url, max: 5 });
  // An idle connection the server drops (a restart, a failover, a network
  // blip) is reported here; without a listener it would crash the process.
  // The pool replaces it on the next query.
  pool.on("error", (error) => {
    console.error(`A database connection was lost: ${error.message}`);
  });
  const db = drizzlePostgres(pool, { schema });
  await migratePostgres(db, { migrationsFolder: MIGRATIONS_FOLDER });
  return { db: db as unknown as Database, close: () => pool.end() };
}

/**
 * Opens the database the configuration names: the Postgres server at
 * `databaseUrl` when one is set, as on the hosted site, and the embedded one
 * in `dataDir` otherwise. The server and the reset-password script both open
 * it this way, so they always use the same accounts.
 */
export function openConfiguredDatabase(
  databaseUrl: string | null,
  dataDir?: string,
): Promise<DatabaseHandle> {
  return databaseUrl !== null ? openPostgres(databaseUrl) : openDatabase(dataDir);
}
