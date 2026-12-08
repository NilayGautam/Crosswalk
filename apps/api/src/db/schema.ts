import { sql } from "drizzle-orm";
import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

// SQLite, as Cloudflare D1 runs it. A time is kept as whole milliseconds and a
// yes or no as 1 or 0, and Drizzle gives them back as a Date and a boolean.

const NOW = sql`(cast(unixepoch('subsecond') * 1000 as integer))`;

function time(name: string) {
  return integer(name, { mode: "timestamp_ms" });
}

function stamp(name: string) {
  return time(name).notNull().default(NOW);
}

// The first five tables are owned by Better Auth. Their names and columns
// follow what its Drizzle adapter expects, so change them only together with
// the auth configuration in ../auth.ts.

export const user = sqliteTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("email_verified", { mode: "boolean" }).notNull().default(false),
  image: text("image"),
  createdAt: stamp("created_at"),
  updatedAt: stamp("updated_at"),
});

export const session = sqliteTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: time("expires_at").notNull(),
    token: text("token").notNull().unique(),
    createdAt: stamp("created_at"),
    updatedAt: stamp("updated_at"),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (table) => [index("session_user_id_idx").on(table.userId)],
);

export const account = sqliteTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: time("access_token_expires_at"),
    refreshTokenExpiresAt: time("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: stamp("created_at"),
    updatedAt: stamp("updated_at"),
  },
  (table) => [index("account_user_id_idx").on(table.userId)],
);

export const verification = sqliteTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: time("expires_at").notNull(),
    createdAt: stamp("created_at"),
    updatedAt: stamp("updated_at"),
  },
  (table) => [index("verification_identifier_idx").on(table.identifier)],
);

export const deviceCode = sqliteTable("device_code", {
  id: text("id").primaryKey(),
  deviceCode: text("device_code").notNull().unique(),
  userCode: text("user_code").notNull().unique(),
  userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
  expiresAt: time("expires_at").notNull(),
  status: text("status").notNull(),
  lastPolledAt: time("last_polled_at"),
  pollingInterval: integer("polling_interval"),
  clientId: text("client_id"),
  scope: text("scope"),
});

// Crosswalk's own table. The database holds only accounts, sign-in sessions,
// linked computers (sessions opened by the CLI), and sealed AI keys. Nothing
// about a canvas is ever written here: canvases are saved in the user's data
// folder by the command, and the server holds a live session in memory only.

/**
 * A user's own key for an AI provider, sealed with a secret that is not in the
 * database. See ../ai/keys.ts.
 */
export const aiKey = sqliteTable(
  "ai_key",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    provider: text("provider").$type<"anthropic" | "openai" | "openrouter">().notNull(),
    sealed: text("sealed").notNull(),
    last4: text("last4").notNull(),
    /** The Anthropic workspace an organization-wide key is used in. Not a secret, so kept plain. */
    workspaceId: text("workspace_id"),
    createdAt: stamp("created_at"),
    updatedAt: stamp("updated_at"),
  },
  (table) => [primaryKey({ columns: [table.userId, table.provider] })],
);
