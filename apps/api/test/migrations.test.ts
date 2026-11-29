import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { describe, expect, it } from "vitest";
import * as schema from "../src/db/schema";

const MIGRATIONS = join(import.meta.dirname, "..", "drizzle");

/** A copy of the migrations folder that stops before the migration with this tag. */
function migrationsBefore(tag: string): string {
  const folder = join(mkdtempSync(join(tmpdir(), "crosswalk-migrations-")), "drizzle");
  cpSync(MIGRATIONS, folder, { recursive: true });
  const journalPath = join(folder, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
    entries: { tag: string }[];
  };
  const index = journal.entries.findIndex((entry) => entry.tag === tag);
  expect(index).toBeGreaterThan(0);
  journal.entries = journal.entries.slice(0, index);
  writeFileSync(journalPath, JSON.stringify(journal));
  return folder;
}

describe("migrations", () => {
  it("marks every account made before email verification as confirmed, so none is locked out", async () => {
    const client = new PGlite();
    const db = drizzle(client, { schema });
    try {
      await migrate(db, { migrationsFolder: migrationsBefore("0006_verify_existing_users") });
      await db.insert(schema.user).values([
        { id: "u1", name: "Ada", email: "ada@example.com", emailVerified: false },
        { id: "u2", name: "Grace", email: "grace@example.com", emailVerified: true },
      ]);

      await migrate(db, { migrationsFolder: MIGRATIONS });

      const users = await db
        .select({ id: schema.user.id, emailVerified: schema.user.emailVerified })
        .from(schema.user)
        .orderBy(schema.user.id);
      expect(users).toEqual([
        { id: "u1", emailVerified: true },
        { id: "u2", emailVerified: true },
      ]);
      // An account made afterwards still starts unconfirmed.
      await db.insert(schema.user).values({ id: "u3", name: "Lin", email: "lin@example.com" });
      const [later] = await db
        .select({ emailVerified: schema.user.emailVerified })
        .from(schema.user)
        .where(eq(schema.user.id, "u3"));
      expect(later?.emailVerified).toBe(false);
    } finally {
      await client.close();
    }
  });
});
