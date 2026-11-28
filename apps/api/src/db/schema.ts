import type { ColumnProfile, DatasetCard, DatasetFormat, Plan } from "@crosswalk/contract";
import type { NotRead, RunProgress, RunResult, RunState } from "@crosswalk/contract/folder";
import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

// The first five tables are owned by Better Auth. Their names and columns
// follow what its Drizzle adapter expects, so change them only together with
// the auth configuration in ../auth.ts.

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (table) => [index("session_user_id_idx").on(table.userId)],
);

export const account = pgTable(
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
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("account_user_id_idx").on(table.userId)],
);

export const verification = pgTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("verification_identifier_idx").on(table.identifier)],
);

export const deviceCode = pgTable("device_code", {
  id: text("id").primaryKey(),
  deviceCode: text("device_code").notNull().unique(),
  userCode: text("user_code").notNull().unique(),
  userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  status: text("status").notNull(),
  lastPolledAt: timestamp("last_polled_at", { withTimezone: true }),
  pollingInterval: integer("polling_interval"),
  clientId: text("client_id"),
  scope: text("scope"),
});

// Crosswalk's own tables.

export const project = pgTable(
  "project",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("project_user_id_idx").on(table.userId)],
);

export const dataset = pgTable(
  "dataset",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id, { onDelete: "cascade" }),
    /** Relative path, plus the sheet for workbooks. One card per key per project. */
    key: text("key").notNull(),
    name: text("name").notNull(),
    path: text("path").notNull(),
    sheet: text("sheet"),
    format: text("format").$type<DatasetFormat>().notNull(),
    rowCount: integer("row_count").notNull(),
    profiledRows: integer("profiled_rows").notNull(),
    columns: jsonb("columns").$type<ColumnProfile[]>().notNull(),
    x: doublePrecision("x").notNull(),
    y: doublePrecision("y").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    /** None of its values is ever sent to an AI provider. Chosen on the approval page. */
    confidential: boolean("confidential").notNull().default(false),
  },
  (table) => [uniqueIndex("dataset_project_key_idx").on(table.projectId, table.key)],
);

/**
 * A user's own key for an AI provider, sealed with a secret that is not in the
 * database. See ../ai/keys.ts.
 */
export const aiKey = pgTable(
  "ai_key",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    provider: text("provider").$type<"anthropic" | "openai" | "typesafe">().notNull(),
    sealed: text("sealed").notNull(),
    last4: text("last4").notNull(),
    /** The Anthropic workspace an organization-wide key is used in. Not a secret, so kept plain. */
    workspaceId: text("workspace_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.provider] })],
);

/** A folder the `crosswalk` command has run in, known by the key it keeps inside the folder. */
export const folder = pgTable(
  "folder",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    folderKey: text("folder_key").notNull(),
    name: text("name").notNull(),
    /** The project its datasets were last sent to. */
    projectId: text("project_id").references(() => project.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("folder_user_key_idx").on(table.userId, table.folderKey),
    index("folder_project_id_idx").on(table.projectId),
  ],
);

/** One start of the command: the scan it sent, held until the user approves it. */
export const folderSession = pgTable(
  "folder_session",
  {
    id: text("id").primaryKey(),
    folderId: text("folder_id")
      .notNull()
      .references(() => folder.id, { onDelete: "cascade" }),
    datasets: jsonb("datasets").$type<DatasetCard[]>().notNull(),
    notRead: jsonb("not_read").$type<NotRead[]>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    /** The run the folder can resume, until a run is started. Never a cell value. */
    incompleteRun: text("incomplete_run"),
  },
  (table) => [index("folder_session_folder_id_idx").on(table.folderId)],
);

/** One estimate or run the canvas asked a folder's command for, and what it reported. */
export const run = pgTable(
  "run",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id, { onDelete: "cascade" }),
    kind: text("kind").$type<"estimate" | "run">().notNull(),
    state: text("state").$type<RunState>().notNull(),
    step: text("step").notNull().default(""),
    /** Counts and times only, as runProgressSchema defines them. Never a cell value. */
    progress: jsonb("progress").$type<RunProgress>(),
    /** Counts only, as runResultSchema defines them. Never a cell value. */
    result: jsonb("result").$type<RunResult>(),
    error: text("error"),
    /** The plan as it was when the run was asked for. */
    plan: jsonb("plan").$type<Plan>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("run_project_id_idx").on(table.projectId, table.createdAt)],
);

/** A project's one Plan. A project without a row has the empty plan at revision 0. */
export const projectPlan = pgTable("project_plan", {
  projectId: text("project_id")
    .primaryKey()
    .references(() => project.id, { onDelete: "cascade" }),
  plan: jsonb("plan").$type<Plan>().notNull(),
  /** Bumped on every save, so a change made on an older revision is refused. */
  revision: integer("revision").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
