import { z } from "zod";
import { type ColumnProfile, datasetCardSchema, MAX_DATASETS_PER_REQUEST } from "./index";
import { type Plan, planSchema } from "./plan";

/**
 * The link between a running `crosswalk` command and the server.
 *
 * 1. The command starts in a folder. When the computer is not linked it runs
 *    the device flow and opens the browser for it, asking nothing in the
 *    terminal.
 * 2. It scans the folder and opens a session with `POST /api/folder-sessions`,
 *    sending the cards it could read and the list of what it did not read.
 *    The scan is held by the server as pending. Nothing is added to a project
 *    until the user approves it, and a session never approved is deleted
 *    after a day.
 * 3. It opens the browser at the `url` the server answered with: the approval
 *    page, or the canvas when nothing needs approving.
 * 4. It holds `GET /api/folder-sessions/:id/commands` open as a server-sent
 *    event stream for as long as it runs. While it is open, the canvas of the
 *    folder's project shows the folder as connected. The stream starts with a
 *    `ready` event, sends a `ping` event when it has been quiet for a while,
 *    and carries each command as a `command` event whose data is the command
 *    as JSON.
 * 5. The server sends commands on that stream. The command answers each one
 *    with `POST /api/folder-sessions/:id/reports`.
 *
 * A folder is known by a random `folderKey` the command stores in
 * `.crosswalk/folder.json` inside the folder, so renaming or moving the folder
 * keeps its project.
 */

/**
 * Why something in the folder was not read: a file type Crosswalk does not
 * read, a file or folder that is a link, a hidden or tool folder, a file that
 * could not be opened, a table whose first row looks like data, a table
 * outside what the server accepts, a hidden file, or the lock file Office
 * keeps beside a workbook that is open.
 *
 * Files the user unticked in the terminal are not sent at all, so they are
 * never listed.
 */
export const NOT_READ_REASONS = [
  "format",
  "link",
  "folder",
  "unreadable",
  "header",
  "limits",
  "hidden",
  "locked",
] as const;

export const notReadSchema = z.object({
  /** Path relative to the folder, with " / sheet" for a single workbook sheet. */
  path: z.string().min(1).max(1000),
  reason: z.enum(NOT_READ_REASONS),
  /** The plain sentence the CLI wrote, shown on the approval page. */
  detail: z.string().max(500),
});
export type NotRead = z.infer<typeof notReadSchema>;

/** The name of a run's folder in crosswalk_out: when it started, with -2, -3, ... when taken. */
export const runFolderSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}-\d{6}(-\d+)?$/);

export const openSessionBodySchema = z.object({
  folderKey: z.string().uuid(),
  /** The folder's own name, shown to the user. Never its full path. */
  folderName: z.string().min(1).max(255),
  datasets: z.array(datasetCardSchema).max(MAX_DATASETS_PER_REQUEST),
  notRead: z.array(notReadSchema).max(5000),
  /**
   * The folder in crosswalk_out of the most recent run that stopped or failed
   * and can be resumed, such as 2026-11-27-140205, or null when there is none.
   */
  incompleteRun: runFolderSchema.nullable().default(null),
});
export type OpenSessionBody = z.infer<typeof openSessionBodySchema>;

export interface OpenSessionResponse {
  sessionId: string;
  /** The full address the browser should open: the approval page, or the canvas. */
  url: string;
  /** True when every dataset is already on the folder's project, unchanged. */
  upToDate: boolean;
}

/** A pending scan, as the approval page reads it. */
export interface FolderSession {
  id: string;
  folderName: string;
  /** The project the folder was linked to before, if any. */
  projectId: string | null;
  datasets: z.infer<typeof datasetCardSchema>[];
  notRead: NotRead[];
  /** Keys of datasets that are new or changed since the project last received them. */
  changedKeys: string[];
  approvedAt: string | null;
  /** True while the command in the folder is running and connected. */
  connected: boolean;
}

export const approveSessionBodySchema = z.object({
  projectId: z.string().min(1),
  /** Dataset keys to mark confidential. Their cards are added like any other. */
  confidentialKeys: z.array(z.string().max(1000)).max(MAX_DATASETS_PER_REQUEST),
});

/** Whether a project's folder has its command running, for the canvas. */
export interface ProjectFolder {
  connected: boolean;
  /** The connected folder, or else the folder last linked to the project. */
  folderName: string | null;
  /**
   * The run the connected folder can resume, as its folder in crosswalk_out,
   * until a run is started; null when there is none or no folder is connected.
   */
  incompleteRun: string | null;
}

/** Where a dataset's file is, so the command can find it for a run. */
export interface RunDataset {
  datasetId: string;
  key: string;
  path: string;
  sheet: string | null;
  format: string;
  /** The name the canvas shows, used by formulas as `[name].[column]`. */
  name: string;
  /** The profiled columns, so the command can try the plan on made-up rows first. */
  columns: ColumnProfile[];
}

/** Commands the server sends to the running command. */
export const commandSchema = z.discriminatedUnion("type", [
  /** The user approved the scan. The command prints where to look. */
  z.object({ type: z.literal("approved"), projectId: z.string(), url: z.string() }),
  /** Estimate a run: check the plan against the real files without writing anything. */
  z.object({
    type: z.literal("estimate"),
    runId: z.string(),
    plan: planSchema,
    datasets: z.array(z.custom<RunDataset>()),
  }),
  /**
   * Carry out a run the user agreed to. With `resume`, the run that did not
   * finish in that folder of crosswalk_out is carried out again there,
   * reusing what it worked out.
   */
  z.object({
    type: z.literal("run"),
    runId: z.string(),
    plan: planSchema,
    datasets: z.array(z.custom<RunDataset>()),
    resume: runFolderSchema.nullable(),
  }),
  /** Another session took over this folder, or the user unlinked the computer. */
  z.object({ type: z.literal("stop"), reason: z.string() }),
]);
export type Command = z.infer<typeof commandSchema>;

export const RUN_STATES = ["estimating", "estimated", "running", "succeeded", "failed"] as const;
export type RunState = (typeof RUN_STATES)[number];

/** What a match did, in counts. Never a value. */
export const matchReportSchema = z.object({
  matchId: z.string(),
  nearRows: z.number().int().min(0),
  matchedRows: z.number().int().min(0),
  unmatchedRows: z.number().int().min(0),
  /** Near rows that found more than one partner. */
  multipleRows: z.number().int().min(0),
});

export const runResultSchema = z.object({
  rows: z.number().int().min(0),
  columns: z.number().int().min(0),
  matches: z.array(matchReportSchema),
  /** Rows kept after each row rule, in order. */
  rowsAfterRules: z.array(z.number().int().min(0)),
  seconds: z.number().min(0),
  /** The output file, relative to the folder, for example crosswalk_out/2026-11-27-1402/output.csv */
  outputPath: z.string().max(1000).nullable(),
});
export type RunResult = z.infer<typeof runResultSchema>;

/**
 * Where an estimate or run is, while it works. Counts and times only, never a
 * value. The step's own name is the report's `step`.
 */
export const runProgressSchema = z.object({
  stepsDone: z.number().int().min(0),
  stepsTotal: z.number().int().min(0),
  /** Steps taken from the command's cache instead of being worked out again. */
  cachedSteps: z.number().int().min(0),
  /** Rows in the result of the last step that finished, once one has. */
  rows: z.number().int().min(0).nullable(),
  /** Time so far. */
  seconds: z.number().min(0),
  /** The estimated time left, once the command can tell. */
  secondsLeft: z.number().min(0).nullable(),
  /** The size on disk of what a run has written so far; null for an estimate. */
  outputBytes: z.number().int().min(0).nullable(),
});
export type RunProgress = z.infer<typeof runProgressSchema>;

/** What the command reports back, for a run. */
export const reportBodySchema = z.object({
  runId: z.string(),
  state: z.enum(RUN_STATES),
  /** A short line about the current step, for the canvas. */
  step: z.string().max(200),
  /** Where the work is, while it is going. Left out by commands that do not tell. */
  progress: runProgressSchema.nullable().optional(),
  /** Filled for estimated, succeeded, and for failed when the failure came from the data. */
  result: runResultSchema.nullable(),
  /** A plain sentence when failed. Never contains a cell value. */
  error: z.string().max(2000).nullable(),
});
export type ReportBody = z.infer<typeof reportBodySchema>;

export const RUN_KINDS = ["estimate", "run"] as const;
export type RunKind = (typeof RUN_KINDS)[number];

/** Ask the folder's command to estimate or carry out the plan. */
export const startRunBodySchema = z
  .object({
    kind: z.enum(RUN_KINDS),
    plan: planSchema,
    /** The folder's incomplete run to resume, for a run; null or left out for a new one. */
    resume: runFolderSchema.nullable().default(null),
  })
  .refine((body) => body.kind === "run" || body.resume === null, {
    message: "Only a run can be resumed, not an estimate.",
  });

/** An estimate or run as the canvas shows it. */
export interface RunRecord {
  id: string;
  kind: RunKind;
  state: RunState;
  step: string;
  /** Where the work is while it is going, as last reported; null otherwise. */
  progress: RunProgress | null;
  result: RunResult | null;
  error: string | null;
  /** The plan as it was when the run was asked for, which its result describes. */
  plan: Plan;
  createdAt: string;
  updatedAt: string;
}
