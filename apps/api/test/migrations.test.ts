import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { insertsFor, TABLES } from "../scripts/copy-from-postgres";
import * as schema from "../src/db/schema";
import { openMemoryDatabase } from "./memory";

describe("migrations", () => {
  it("make the accounts tables and nothing else, so nothing about a canvas has a place to go", () => {
    const database = openMemoryDatabase();
    try {
      const tables = database.raw
        .prepare("select name from sqlite_master where type = 'table' order by name")
        .all()
        .map((row) => row.name);
      expect(tables).toEqual([
        "account",
        "ai_key",
        "device_code",
        "session",
        "user",
        "verification",
      ]);
      expect(Object.keys(TABLES).sort()).toEqual(tables);
    } finally {
      database.close();
    }
  });

  it("start a new account unconfirmed, with the time it was made", async () => {
    const database = openMemoryDatabase();
    try {
      const before = Date.now();
      await database.db
        .insert(schema.user)
        .values({ id: "u1", name: "Lin", email: "lin@example.com" });
      const [made] = await database.db.select().from(schema.user).where(eq(schema.user.id, "u1"));
      expect(made?.emailVerified).toBe(false);
      expect(made?.createdAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
      expect(made?.createdAt.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    } finally {
      database.close();
    }
  });
});

describe("copying the accounts from Postgres", () => {
  const linked = new Date("2026-11-30T10:15:30.123Z");
  // Rows as the Postgres driver gives them: times as dates, a yes or no as a boolean.
  const rows = {
    user: [
      {
        id: "u1",
        name: "Ada O'Neil",
        email: "ada@example.com",
        email_verified: true,
        image: null,
        created_at: linked,
        updated_at: linked,
      },
    ],
    account: [
      {
        id: "a1",
        account_id: "u1",
        provider_id: "credential",
        user_id: "u1",
        access_token: null,
        refresh_token: null,
        id_token: null,
        access_token_expires_at: null,
        refresh_token_expires_at: null,
        scope: null,
        password: "salt:hash",
        created_at: linked,
        updated_at: linked,
      },
    ],
    session: [
      {
        id: "s1",
        expires_at: new Date("2027-02-28T10:15:30.000Z"),
        token: "token-1",
        created_at: linked,
        updated_at: linked,
        ip_address: null,
        user_agent: "crosswalk-cli/0.9.0 (Ada's MacBook; macOS)",
        user_id: "u1",
      },
    ],
    ai_key: [
      {
        user_id: "u1",
        provider: "anthropic",
        sealed: "iv.tag.body",
        last4: "WXYZ",
        workspace_id: null,
        created_at: linked,
        updated_at: linked,
      },
    ],
  };

  it("keeps every account, linked computer, and sealed key as it was", async () => {
    const database = openMemoryDatabase();
    try {
      for (const [table, tableRows] of Object.entries(rows)) {
        for (const statement of insertsFor(table, tableRows)) {
          database.raw.exec(statement);
        }
      }
      const [user] = await database.db.select().from(schema.user);
      expect(user).toMatchObject({ name: "Ada O'Neil", emailVerified: true, createdAt: linked });
      const [account] = await database.db.select().from(schema.account);
      expect(account).toMatchObject({ providerId: "credential", password: "salt:hash" });
      const [session] = await database.db.select().from(schema.session);
      expect(session).toMatchObject({
        token: "token-1",
        userAgent: "crosswalk-cli/0.9.0 (Ada's MacBook; macOS)",
        expiresAt: new Date("2027-02-28T10:15:30.000Z"),
      });
      const [key] = await database.db.select().from(schema.aiKey);
      expect(key).toMatchObject({ sealed: "iv.tag.body", last4: "WXYZ", updatedAt: linked });
    } finally {
      database.close();
    }
  });

  it("copies every column the tables have", () => {
    const database = openMemoryDatabase();
    try {
      for (const [table, columns] of Object.entries(TABLES)) {
        const made = database.raw
          .prepare(`select name from pragma_table_info('${table}')`)
          .all()
          .map((row) => row.name);
        expect([...columns].sort(), table).toEqual(made.sort());
      }
    } finally {
      database.close();
    }
  });
});
