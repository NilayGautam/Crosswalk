// Copies the accounts from the Postgres database the site used on Azure into
// SQL that D1 loads, once, when the site moves to Cloudflare Workers.
//
//   DATABASE_URL=postgres://... pnpm --filter @crosswalk/api copy-accounts accounts.sql
//   wrangler d1 execute crosswalk --remote --file accounts.sql
//
// It only reads Postgres. The file it writes holds password hashes, sign-in
// tokens, and sealed AI keys, so delete it once it is loaded. The sealed keys
// open on the Worker only with the same CROSSWALK_AI_KEY_SECRET as on Azure.
// infra/README.md has every step of the move.

import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import pg from "pg";

/** The tables to copy, an account before what belongs to it, with the columns D1 has. */
export const TABLES: Record<string, string[]> = {
  user: ["id", "name", "email", "email_verified", "image", "created_at", "updated_at"],
  account: [
    "id",
    "account_id",
    "provider_id",
    "user_id",
    "access_token",
    "refresh_token",
    "id_token",
    "access_token_expires_at",
    "refresh_token_expires_at",
    "scope",
    "password",
    "created_at",
    "updated_at",
  ],
  session: [
    "id",
    "expires_at",
    "token",
    "created_at",
    "updated_at",
    "ip_address",
    "user_agent",
    "user_id",
  ],
  verification: ["id", "identifier", "value", "expires_at", "created_at", "updated_at"],
  device_code: [
    "id",
    "device_code",
    "user_code",
    "user_id",
    "expires_at",
    "status",
    "last_polled_at",
    "polling_interval",
    "client_id",
    "scope",
  ],
  ai_key: ["user_id", "provider", "sealed", "last4", "workspace_id", "created_at", "updated_at"],
};

/** A Postgres value as SQLite keeps it: a time as whole milliseconds, a yes or no as 1 or 0. */
export function literal(value: unknown): string {
  if (value === null || value === undefined) {
    return "NULL";
  }
  if (value instanceof Date) {
    return String(value.getTime());
  }
  if (typeof value === "boolean") {
    return value ? "1" : "0";
  }
  if (typeof value === "number" || typeof value === "bigint") {
    return String(value);
  }
  return `'${String(value).replaceAll("'", "''")}'`;
}

/** The statements that put these rows of a table into D1. */
export function insertsFor(table: string, rows: Record<string, unknown>[]): string[] {
  const columns = TABLES[table];
  if (columns === undefined) {
    throw new Error(`${table} is not a table that is copied.`);
  }
  const names = columns.map((column) => `"${column}"`).join(", ");
  return rows.map(
    (row) =>
      `INSERT INTO "${table}" (${names}) VALUES (${columns.map((column) => literal(row[column])).join(", ")});`,
  );
}

async function main(): Promise<number> {
  const out = process.argv[2];
  const url = process.env.DATABASE_URL?.trim();
  if (out === undefined || !url) {
    console.error("Usage: DATABASE_URL=postgres://... pnpm copy-accounts <file.sql>");
    return 2;
  }
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const statements: string[] = [];
    // One snapshot, so an account and what belongs to it are copied as they were together.
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    for (const table of Object.keys(TABLES)) {
      const { rows } = await client.query(`SELECT * FROM "${table}"`);
      statements.push(...insertsFor(table, rows));
      console.log(`${table}: ${rows.length}`);
    }
    await client.query("COMMIT");
    writeFileSync(out, `${statements.join("\n")}\n`, { mode: 0o600 });
    console.log(`Wrote ${out}. Load it into D1, then delete it.`);
    return 0;
  } finally {
    await client.end();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exit(await main());
}
