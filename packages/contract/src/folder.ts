import { z } from "zod";
import { KEY_MAX_LENGTH, WORKSPACE_ID_MAX_LENGTH } from "./ai";
import { AUDIT_GROUPS } from "./audit";
import { type CanvasFile, canvasChangeSchema, storedCanvasSchema } from "./canvas";
import { liveColumns, type PlanReader, resolveColumn } from "./cards";
import {
  CANVAS_NAME_MAX,
  type ColumnProfile,
  type Dataset,
  type DatasetCard,
  type DatasetHeader,
  datasetCardSchema,
  MAX_DATASETS_PER_REQUEST,
} from "./index";
import {
  AUDIT_KINDS,
  type CardOrigin,
  type MatchKind,
  type MatchRule,
  nameMatchSchema,
  normalizeSchema,
  orientedPairing,
  type Pairing,
  type Plan,
  pairingSchema,
  planSchema,
  startsOf,
} from "./plan";

/**
 * The live session between a running `crosswalk` command and the server.
 *
 * The command is the source of truth: it saves each canvas in the data
 * folder, as ./canvas.ts describes. The server holds a session in memory
 * only, to serve the browser and to call the AI, and writes nothing about it
 * to its database or its logs.
 *
 * 1. The command starts in a data folder and links the computer through the
 *    browser when it is not linked yet. The person chooses a saved canvas or
 *    a new one, then the files to send.
 * 2. It opens a session with `POST /api/sessions`, sending the cards it could
 *    read, the list of what it did not read, and the saved canvas when it
 *    resumes one, or null for a new one. The answer names the page to open.
 * 3. It holds a WebSocket to `/api/sessions/:id/commands` open for as long
 *    as it runs, reconnecting with a growing wait when it drops. While it is
 *    open, the canvas shows the command as connected. Each message is a
 *    `SocketMessage` as JSON text: the socket starts with `ready`, sends a
 *    `ping` when it has been quiet for a while, and carries each command as
 *    a `command` whose data is the command. An open tab holds a socket to
 *    `/api/sessions/:id/events` the same way, whose messages name the part
 *    of the session to read again and carry no data.
 * 4. Every change from the browser reaches the command as a `change` command.
 *    The command saves canvas.json and answers with
 *    `POST /api/sessions/:id/changes/:changeId`; only then is the change
 *    confirmed to the browser.
 * 5. Estimates and runs are `estimate` and `run` commands, which the command
 *    reports on with `POST /api/sessions/:id/reports`.
 * 6. Measuring how two cards' rows pair, for the Bring over dialog and the
 *    name match settings, is a `measure` command, which the command answers
 *    with counts only, with `POST /api/sessions/:id/measures/:measureId`.
 *    The browser asks for it with `POST /api/sessions/:id/measure`, which
 *    answers `{ answer }` once the command has. Match evidence, a measure
 *    under each cleaning, is kept in the session for the chat, counts only.
 * 7. Seeing examples of a finished run's name match is an `examples`
 *    command: the command draws them from the run's decisions, writes them
 *    to a file in the run's folder, opens it on the person's computer, and
 *    answers with counts and the file's name only, with
 *    `POST /api/sessions/:id/examples/:examplesId`. The browser asks for it
 *    with `POST /api/sessions/:id/examples`, which answers `{ answer }`.
 * 8. Seeing sample pairs of a link or Bring over before any run is a `pairs`
 *    command: the command pairs the two cards on the real files, draws
 *    seeded pairs, writes them to a file in the canvas's folder, opens it on
 *    the person's computer, and answers with counts and the file's name only,
 *    with `POST /api/sessions/:id/pairs/:pairsId`. The browser asks for it
 *    with `POST /api/sessions/:id/pairs`, which answers `{ answer }`.
 *
 * On the site each session is one Durable Object, named by the session's id,
 * which relays between those sockets and never writes the session to its
 * storage. The Offline page is served by the command itself, which keeps the
 * same addresses and sends the open tab its signals as server-sent events.
 *
 * When the command disconnects, the canvas is read-only. The server keeps the
 * session for 5 minutes, so a network blip or a laptop sleeping does not end
 * it, and then drops it. A command whose session was dropped, or whose server
 * restarted, opens it again with the same `sessionId` and its saved canvas,
 * so a tab that is still open finds the canvas again.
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

/**
 * The name of a run's folder in its canvas's runs/: when it started, to the
 * second, with -2, -3, ... when taken, for example 2026-11-27-140205.
 */
export const runFolderSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}-\d{6}(-\d+)?$/);

export const RUN_STATES = ["estimating", "estimated", "running", "succeeded", "failed"] as const;
export type RunState = (typeof RUN_STATES)[number];

/** What a Bring over did, in counts. Never a value. */
export const bringReportSchema = z.object({
  /** The Bring over's step, or its derived card when it made one. */
  stepId: z.string(),
  /** The card it brought columns onto. */
  cardId: z.string(),
  nearRows: z.number().int().min(0),
  /** Near rows that found a partner. */
  matchedRows: z.number().int().min(0),
  unmatchedRows: z.number().int().min(0),
  /** Near rows that found more than one partner. */
  multipleRows: z.number().int().min(0),
});
export type BringReport = z.infer<typeof bringReportSchema>;

/**
 * How a name match's rows ended, counted by where each decision came from:
 * equal names, names equal after cleaning, an identifier alone, a reviewed
 * pair, a fuzzy step, an AI step, or no match.
 * Counts only, never a value; the decisions themselves stay in the run's folder.
 */
export const decisionReportSchema = z.object({
  /** The Bring over's step, or its derived card when it made one. */
  stepId: z.string(),
  /** The card whose rows were decided. */
  cardId: z.string(),
  bySource: z.object({
    exact: z.number().int().min(0),
    cleaned: z.number().int().min(0),
    identifier: z.number().int().min(0),
    /** Decided by a pair the user already checked. A result from before reviewed pairs has none. */
    reviewed: z.number().int().min(0).default(0),
    /** Matched by a fuzzy step, the closest name at its similarity. A result from before fuzzy steps has none. */
    fuzzy: z.number().int().min(0).default(0),
    /**
     * Decided by an AI step, a match or no match. A result from before the AI
     * matcher has none.
     */
    ai: z.number().int().min(0).default(0),
    none: z.number().int().min(0),
  }),
});
export type DecisionReport = z.infer<typeof decisionReportSchema>;

/**
 * What a name match's AI step asked, or would ask, in counts and money only.
 * An estimate asks nothing: it counts the questions a run would ask and
 * prices them from the model registry, with `estimated` true.
 */
export const aiMatchReportSchema = z.object({
  /** The Bring over's step, or its derived card when it made one. */
  stepId: z.string(),
  cardId: z.string(),
  /** The provider and model chosen, or null while none is. */
  provider: z.string().max(50).nullable(),
  model: z.string().max(200).nullable(),
  /** Distinct questions: rows that would send the same thing are asked once. */
  questions: z.number().int().min(0),
  /** Questions sent to the provider in this run. */
  asked: z.number().int().min(0),
  /** Questions answered from the AI cache, paid for before. */
  cached: z.number().int().min(0),
  inputTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
  /** In US dollars, or null when the price is not confirmed or no model is chosen. */
  cost: z.number().min(0).nullable(),
  estimated: z.boolean(),
  /**
   * The instructions as the matcher was sent them, the model that wrote them
   * from the person's note, and the writer's version. Left out when the
   * matcher was sent the note as written, and in a result saved before them.
   */
  instructions: z.string().max(10_000).nullable().optional(),
  writerModel: z.string().max(100).nullable().optional(),
  writerVersion: z.string().max(20).nullable().optional(),
});
export type AiMatchReport = z.infer<typeof aiMatchReportSchema>;

/**
 * What a Classify or Extract step asked, or would ask, in counts and money
 * only, with how its rows ended: answered, left blank, or with nothing to
 * read because every column it reads was blank. An estimate asks nothing, so
 * it counts `rows` and its questions, and answers none.
 */
export const aiStepReportSchema = aiMatchReportSchema.extend({
  tool: z.enum(["classify", "extract"]),
  /** Rows with something to read, which a run asks about. */
  rows: z.number().int().min(0),
  answered: z.number().int().min(0),
  /** Asked, and left blank: no answer, an answer that is not one it may give, or one that did not read. */
  blank: z.number().int().min(0),
  /** Rows left blank without asking, since every column the step reads is blank there. */
  nothing: z.number().int().min(0),
});
export type AiStepReport = z.infer<typeof aiStepReportSchema>;

/** A 95% Wilson interval of an accuracy, from its low end to its high end. */
const intervalSchema = z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]);

/** One group of an audit's sample, in counts: its rows, those sampled, and their verdicts. */
export const auditGroupReportSchema = z.object({
  group: z.enum(AUDIT_GROUPS),
  /** The group's rows in the name match's decisions. */
  size: z.number().int().min(0),
  sampled: z.number().int().min(0),
  correct: z.number().int().min(0),
  wrong: z.number().int().min(0),
  /** Left out of the accuracy, and counted on their own. */
  unsure: z.number().int().min(0),
  /** Correct among those judged correct or wrong, or null when none was. */
  accuracy: z.number().min(0).max(1).nullable(),
  interval: intervalSchema.nullable(),
});
export type AuditGroupReport = z.infer<typeof auditGroupReportSchema>;

/** Where an audit is: judged and scored, waiting for a verdict sheet, failed, or not chosen. */
export const AUDIT_STATES = ["judged", "waiting", "failed", "none"] as const;
export type AuditState = (typeof AUDIT_STATES)[number];

/**
 * An audit after a run, of a name match or an AI row step, in counts only: the choice it was made
 * with, each group's verdicts, and the accuracy over all groups, weighted by
 * their size, with its 95% interval. Never a value; the sample and its
 * verdicts stay in the run's folder.
 */
export const auditReportSchema = z.object({
  /** The Bring over's step, or its derived card when it made one, or the Classify or Extract step. */
  stepId: z.string(),
  /** What was audited: a name match's decisions, or a Classify or Extract step's answers. */
  step: z.enum(["name_match", "classify", "extract"]).default("name_match"),
  cardId: z.string(),
  kind: z.enum(AUDIT_KINDS),
  seed: z.number().int().min(0),
  /** The model that judged, or null for an audit by hand or none. */
  judge: z.object({ provider: z.string().max(50), model: z.string().max(200) }).nullable(),
  state: z.enum(AUDIT_STATES),
  groups: z.array(auditGroupReportSchema).max(AUDIT_GROUPS.length),
  /**
   * Rows no audit judges: reviewed pairs, which are trusted, rows with no
   * close name, and, for Classify or Extract, rows with nothing to read.
   */
  notAudited: z.object({
    reviewed: z.number().int().min(0),
    noCloseName: z.number().int().min(0),
    nothingToRead: z.number().int().min(0).default(0),
  }),
  correct: z.number().int().min(0),
  wrong: z.number().int().min(0),
  unsure: z.number().int().min(0),
  accuracy: z.number().min(0).max(1).nullable(),
  interval: intervalSchema.nullable(),
  /** Questions sent to the judge in this run, those answered from the AI cache, and their cost. */
  asked: z.number().int().min(0),
  cached: z.number().int().min(0),
  cost: z.number().min(0).nullable(),
  /** The sheet in the run's audits/ folder: the verdicts, or the one to fill in by hand. */
  sheet: z.string().max(300).nullable(),
  /** A plain sentence when it failed. Never a value. */
  error: z.string().max(1000).nullable(),
});
export type AuditReport = z.infer<typeof auditReportSchema>;

/** The rows a card has after a step that removes rows: Keep, Dedupe, or Sample. */
export const rowsAfterSchema = z.object({
  stepId: z.string(),
  cardId: z.string(),
  rows: z.number().int().min(0),
});

/** One output file an estimate or run made. */
export const fileResultSchema = z.object({
  outputId: z.string(),
  fileName: z.string().max(200),
  format: z.string().max(10),
  cardId: z.string(),
  rows: z.number().int().min(0),
  columns: z.number().int().min(0),
  /** The written file, relative to the data folder, such as crosswalk/panel/runs/2026-11-27-140205/firms.csv; null for an estimate. */
  path: z.string().max(1000).nullable(),
});
export type FileResult = z.infer<typeof fileResultSchema>;

export const runResultSchema = z.object({
  /** Every output file of the canvas, in the Plan's order. */
  files: z.array(fileResultSchema).max(100),
  /** Every Bring over that was carried out, in the order it was. */
  bringOvers: z.array(bringReportSchema).max(2000),
  /** Every name match's decisions in counts, in the order they were made; empty in a result made before them. */
  decisions: z.array(decisionReportSchema).max(2000).default([]),
  /** Every AI name match, in the order it was made; empty in a result made before them. */
  aiMatches: z.array(aiMatchReportSchema).max(2000).default([]),
  /** Every Classify and Extract step, in the order it was carried out; empty in a result made before them. */
  aiSteps: z.array(aiStepReportSchema).max(2000).default([]),
  /** Every audit after a run, in counts; empty for an estimate and a result made before them. */
  audits: z.array(auditReportSchema).max(2000).default([]),
  /** The rows left after each step that removes rows, in the order they were carried out. */
  rowsAfter: z.array(rowsAfterSchema).max(5000),
  seconds: z.number().min(0),
  /** The run's folder, relative to the data folder; null for an estimate. */
  folder: z.string().max(1000).nullable(),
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

/**
 * The estimate or run a command carries out, or carried out last, as it last
 * reported it, with the run's kind, plan, and when it was asked for. A command
 * that opens its session again sends it, so the canvas still shows a run that
 * was going, or that finished, while the server could not be told.
 */
export const carriedRunSchema = reportBodySchema.omit({ runId: true }).extend({
  id: z.string(),
  kind: z.enum(RUN_KINDS),
  plan: planSchema,
  createdAt: z.string().datetime(),
});
export type CarriedRun = z.infer<typeof carriedRunSchema>;

const datasetKey = z.string().min(1).max(1000);

export const openSessionBodySchema = z.object({
  /**
   * The session this command held before, when it opens it again after the
   * server dropped it or restarted. Null for a new start.
   */
  sessionId: z.string().uuid().nullable().default(null),
  /** The data folder's own name, shown to the user. Never its full path. */
  folderName: z.string().min(1).max(255),
  /** The names of the folder's other saved canvases, which a new canvas's name must differ from. */
  takenNames: z.array(z.string().max(CANVAS_NAME_MAX)).max(10_000).default([]),
  datasets: z.array(datasetCardSchema).max(MAX_DATASETS_PER_REQUEST),
  notRead: z.array(notReadSchema).max(5000),
  /**
   * The saved canvas the command resumes, or null for a new canvas. One saved
   * before Canvas tools is converted by the server, which answers with the
   * converted canvas for the command to save.
   */
  canvas: storedCanvasSchema.nullable(),
  /** Keys of the saved canvas's datasets whose files changed since it was saved. */
  changedKeys: z.array(datasetKey).max(MAX_DATASETS_PER_REQUEST).default([]),
  /** Keys of the saved canvas's datasets whose files are gone or can no longer be read. */
  missingKeys: z.array(datasetKey).max(MAX_DATASETS_PER_REQUEST).default([]),
  /**
   * The folder in the canvas's runs/ of the most recent run that stopped or
   * failed and can be resumed, such as 2026-11-27-140205, or null when there is none.
   */
  incompleteRun: runFolderSchema.nullable().default(null),
  /** The estimate or run this command carries out, or carried out last, or null for none. */
  run: carriedRunSchema.nullable().default(null),
});
export type OpenSessionBody = z.infer<typeof openSessionBodySchema>;

export interface OpenSessionResponse {
  sessionId: string;
  /** The full address the browser should open. */
  url: string;
  /** True when the browser must name the canvas or send changed files before it opens. */
  needsApproval: boolean;
  /**
   * The canvas the command sent, converted from the shape saved before
   * Canvas tools, for the command to save in place of the old file, which it
   * keeps beside it until a change is saved. Null when nothing was converted.
   */
  upgraded: CanvasFile | null;
}

/**
 * A live session as the browser reads it. `stage` is "approve" until a new
 * canvas is named and sent, or until a resumed canvas whose files changed is
 * sent again; then it is "canvas".
 */
export interface SessionView {
  id: string;
  folderName: string;
  /** True while the command is running and connected. The canvas is read-only otherwise. */
  connected: boolean;
  stage: "approve" | "canvas";
  /** The saved canvas, or null for a new one not named yet. */
  canvas: {
    name: string;
    createdAt: string;
    updatedAt: string;
    datasets: Dataset[];
    /** Where each derived card sits, by its id. */
    cardPositions: Record<string, { x: number; y: number }>;
  } | null;
  /** What the command found this time. */
  scan: {
    datasets: DatasetCard[];
    notRead: NotRead[];
    /** Keys of the scan's datasets the canvas does not have yet. */
    newKeys: string[];
    changedKeys: string[];
    /** Keys of the canvas's datasets whose files are gone. */
    missingKeys: string[];
  };
  /** The name a new canvas is offered: the folder's name, unless another canvas has it. */
  suggestedName: string;
  /** The names of the folder's other canvases. */
  takenNames: string[];
  /** The run of the canvas that can be resumed, until a run is started, or null. */
  incompleteRun: string | null;
}

/** One message down a session's socket, sent as JSON text. */
export interface SocketMessage {
  /** `ready`, `ping`, `command`, or the part of the session an open tab should read again. */
  event: string;
  /** The command, for a `command`. */
  data?: unknown;
}

/** A live session, as the account page lists them. */
export interface SessionSummary {
  id: string;
  folderName: string;
  /** The canvas's name, or null while a new one is not named yet. */
  name: string | null;
  connected: boolean;
}

export const approveSessionBodySchema = z.object({
  /** The name of a new canvas. Left null for a canvas that has one. */
  name: z.string().max(1000).nullable().default(null),
  /** Dataset keys to mark confidential. Their cards are added like any other. */
  confidentialKeys: z.array(datasetKey).max(MAX_DATASETS_PER_REQUEST),
});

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
  /** Which row holds the column names, when the person chose it; left out for the first row. */
  header?: DatasetHeader;
  /**
   * Sent as confidential, which makes every column of its card confidential.
   * The command also keeps a dataset confidential that its own canvas.json saved so.
   */
  confidential?: boolean;
}

/**
 * Which examples of a name match to see: rows it matched, rows it left with
 * no match, both, or the rows its audit judged, with their verdicts.
 */
export const EXAMPLE_KINDS = ["match", "no_match", "both", "audited"] as const;
export type ExampleKind = (typeof EXAMPLE_KINDS)[number];

/** The most examples drawn at once, and how many the dialog offers first. */
export const EXAMPLES_MAX = 500;
export const EXAMPLES_DEFAULT = 20;

/**
 * Which examples to draw: from the decisions of the name match `stepId`
 * made in the run `runFolder` of the canvas's runs/, `count` of `kind`.
 * For both, the count is split fairly between matches and rows with no match.
 */
export const examplesRequestSchema = z.object({
  runFolder: runFolderSchema,
  stepId: z.string().min(1).max(200),
  kind: z.enum(EXAMPLE_KINDS),
  count: z.number().int().min(1).max(EXAMPLES_MAX),
});
export type ExamplesRequest = z.infer<typeof examplesRequestSchema>;

/**
 * What the command answers examples with: the name of the file it wrote in
 * the run's folder, how many of each kind it holds, and whether the file was
 * opened on the person's computer; or why there are none. Never a value.
 */
export const examplesAnswerSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    fileName: z.string().min(1).max(300),
    matches: z.number().int().min(0).max(EXAMPLES_MAX),
    noMatches: z.number().int().min(0).max(EXAMPLES_MAX),
    /** False when the command was started with --no-browser, or nothing could open the file. */
    opened: z.boolean(),
  }),
  z.object({ ok: z.literal(false), error: z.string().min(1).max(1000) }),
]);
export type ExamplesAnswer = z.infer<typeof examplesAnswerSchema>;

/**
 * The AI keys a run is handed for the providers its AI steps use, and no
 * others. They ride on the run command only: the server unseals them as it
 * sends the command, keeps no copy, and never sends them again, and the
 * command holds them in memory for that run alone. Nothing that is saved,
 * logged, or reported ever holds them.
 */
export const runKeysSchema = z
  .object({
    anthropic: z
      .object({
        apiKey: z.string().min(1).max(KEY_MAX_LENGTH),
        /** The workspace a key that belongs to the whole organization is used in, or null. */
        workspaceId: z.string().min(1).max(WORKSPACE_ID_MAX_LENGTH).nullable(),
      })
      .optional(),
    openrouter: z.object({ apiKey: z.string().min(1).max(KEY_MAX_LENGTH) }).optional(),
  })
  .strict();
export type RunKeys = z.infer<typeof runKeysSchema>;

/** Commands the server sends to the running command. */
export const commandSchema = z.discriminatedUnion("type", [
  /** Save a change to the canvas, then answer it by its id. */
  z.object({ type: z.literal("change"), changeId: z.string().min(1), change: canvasChangeSchema }),
  /** Estimate a run: check the plan against the real files without writing anything. */
  z.object({
    type: z.literal("estimate"),
    runId: z.string(),
    plan: planSchema,
    datasets: z.array(z.custom<RunDataset>()),
  }),
  /**
   * Carry out a run the user agreed to. With `resume`, the run that did not
   * finish in that folder of the canvas's runs/ is carried out again there,
   * reusing what it worked out.
   */
  z.object({
    type: z.literal("run"),
    runId: z.string(),
    plan: planSchema,
    datasets: z.array(z.custom<RunDataset>()),
    resume: runFolderSchema.nullable(),
    /** Left out when the plan has no AI step. Never on any other command. */
    aiKeys: runKeysSchema.optional(),
  }),
  /**
   * Measure how rows of two cards pair, for each option, on the real files.
   * The command answers with counts only, by the measure's id.
   */
  z.object({
    type: z.literal("measure"),
    measureId: z.string().min(1),
    plan: planSchema,
    datasets: z.array(z.custom<RunDataset>()),
    request: z.lazy(() => measureRequestSchema),
  }),
  /**
   * Draw examples of a finished run's name match, write them to a file in
   * the run's folder, and open it. The command answers by the examples' id.
   */
  examplesRequestSchema.extend({
    type: z.literal("examples"),
    examplesId: z.string().min(1),
  }),
  /**
   * Draw sample pairs a pairing makes, before any run, write them to a file
   * in the canvas's folder, and open it. The command answers by the pairs' id.
   */
  z.object({
    type: z.literal("pairs"),
    pairsId: z.string().min(1),
    plan: planSchema,
    datasets: z.array(z.custom<RunDataset>()),
    request: z.lazy(() => pairsRequestSchema),
  }),
  /** The computer was unlinked, or the session was closed. */
  z.object({ type: z.literal("stop"), reason: z.string() }),
]);
export type Command = z.infer<typeof commandSchema>;

/** Ask the canvas's command to estimate or carry out the plan. */
export const startRunBodySchema = z
  .object({
    kind: z.enum(RUN_KINDS),
    plan: planSchema,
    /** The canvas's incomplete run to resume, for a run; null or left out for a new one. */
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

/** The most sample pairs drawn at once, and how many the dialog offers first. */
export const SAMPLE_PAIRS_MAX = 500;
export const SAMPLE_PAIRS_DEFAULT = 20;

/**
 * Which sample pairs to draw: `count` of the pairs `pairing` makes between
 * the near card and the far card, by its rules alone, never an AI step. The
 * near card is paired as it stands after its step `afterStep`, before any
 * of its steps when null, or after all of them when left out, so a Bring
 * over's pairs are drawn from its card as it stood just before it.
 */
const pairsRequestShape = {
  near: z.string().min(1).max(64),
  far: z.string().min(1).max(64),
  pairing: pairingSchema,
  afterStep: z.string().min(1).max(64).nullable().optional(),
  count: z.number().int().min(1).max(SAMPLE_PAIRS_MAX),
};
export const pairsRequestSchema = z.object(pairsRequestShape);
export type PairsRequest = z.infer<typeof pairsRequestSchema>;

/** The browser asks the canvas's command for sample pairs, on the Plan as it is on screen. */
export const pairsBodySchema = z.object({ ...pairsRequestShape, plan: planSchema });
export type PairsBody = z.infer<typeof pairsBodySchema>;

/**
 * What the command answers sample pairs with: the name of the file it wrote
 * in the canvas's sample-pairs folder, how many pairs it holds out of how
 * many the pairing makes, and whether the file was opened on the person's
 * computer; or why there are none. Never a value.
 */
export const pairsAnswerSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    fileName: z.string().min(1).max(300),
    pairs: z.number().int().min(1).max(SAMPLE_PAIRS_MAX),
    total: z.number().int().min(1),
    /** False when the command was started with --no-browser, or nothing could open the file. */
    opened: z.boolean(),
    /**
     * True when a cell or heading begins like a spreadsheet formula: the file is
     * the same CSV named .txt, opened in a known text editor, never a spreadsheet, so
     * no formula is run.
     */
    asText: z.boolean(),
  }),
  z.object({ ok: z.literal(false), error: z.string().min(1).max(1000) }),
]);
export type PairsAnswer = z.infer<typeof pairsAnswerSchema>;

/** The most pairing options measured at once. */
export const MEASURE_OPTIONS_MAX = 12;

/**
 * What to measure: how the rows of the near card, as it stands after all
 * its steps, pair with the far card's under each option.
 */
const measureRequestShape = {
  near: z.string().min(1).max(64),
  far: z.string().min(1).max(64),
  options: z.array(pairingSchema).min(1).max(MEASURE_OPTIONS_MAX),
  /**
   * Measure the one option, a name match or normalized ID by its own
   * columns, under each cleaning of CLEANINGS that fits its kind instead:
   * match evidence. Left out, each option is measured as it is.
   */
  cleanings: z.boolean().optional(),
};

const ONE_OPTION_TO_CLEAN = "Cleanings are measured for one option that pairs by its own columns.";

function cleaningsOfOne(request: { options: Pairing[]; cleanings?: boolean | undefined }): boolean {
  return (
    request.cleanings !== true ||
    (request.options.length === 1 && request.options[0]?.kind === "columns")
  );
}

export const measureRequestSchema = z
  .object(measureRequestShape)
  .refine(cleaningsOfOne, { message: ONE_OPTION_TO_CLEAN });
export type MeasureRequest = z.infer<typeof measureRequestSchema>;

/** The browser asks the canvas's command to measure, on the Plan as it is on screen. */
export const measureBodySchema = z
  .object({ ...measureRequestShape, plan: planSchema })
  .refine(cleaningsOfOne, { message: ONE_OPTION_TO_CLEAN });

/**
 * The cleanings match evidence is measured under, weakest first: as read,
 * trimmed and case-folded, punctuation stripped, legal suffixes stripped
 * (names only), padded with zeros to the longest key (identifiers only),
 * and all of them together.
 */
export const CLEANINGS = [
  "as_is",
  "trim_case",
  "punctuation",
  "legal_suffixes",
  "pad_zeros",
  "all",
] as const;
export type Cleaning = (typeof CLEANINGS)[number];

/** How many cleanings each is made of, so fewer win at equal counts. */
export const CLEANING_STRENGTH: Record<Cleaning, number> = {
  as_is: 0,
  trim_case: 1,
  punctuation: 1,
  legal_suffixes: 1,
  pad_zeros: 1,
  all: 3,
};

/** The settings one cleaning measured, to apply it with one click. Settings only, never a key. */
export const measuredCleaningSchema = z.object({
  cleaning: z.enum(CLEANINGS),
  /** A normalized ID's key cleaning, or null for a name match. */
  normalize: normalizeSchema.nullable(),
  /** A name match's cleaning, or null for a normalized ID. */
  names: nameMatchSchema.pick({ expectExact: true, clean: true }).nullable(),
});
export type MeasuredCleaning = z.infer<typeof measuredCleaningSchema>;

/** How one option pairs the rows, in counts. Never a key or a cell. */
export const measureCountSchema = z.object({
  /** The near card's rows now. */
  nearRows: z.number().int().min(0),
  farRows: z.number().int().min(0),
  /** Pairs of a near row and a far row that agree. */
  pairs: z.number().int().min(0),
  /** Near rows with at least one partner. */
  matchedRows: z.number().int().min(0),
  /** Near rows with more than one partner. */
  multipleRows: z.number().int().min(0),
  /** Near rows with none. */
  unmatchedRows: z.number().int().min(0),
  /** The rows the near card would have keeping every partner: one per pair, and one per near row with none. */
  rowsWithAll: z.number().int().min(0),
  /** Distinct key values on each side, as read: blank keys are not counted. */
  nearKeys: z.number().int().min(0).optional(),
  farKeys: z.number().int().min(0).optional(),
  /** Distinct near keys with at least one partner. */
  matchedKeys: z.number().int().min(0).optional(),
  /**
   * Distinct near keys whose partners hold more than one distinct far key:
   * names or identifiers a cleaning merged that were written apart.
   */
  multipleKeys: z.number().int().min(0).optional(),
  /** For a name match with a fuzzy step, the near rows it would match at its similarity. */
  fuzzyRows: z.number().int().min(0).optional(),
  /** For match evidence, the cleaning these counts are for. */
  cleaning: measuredCleaningSchema.optional(),
  /** Why this option could not be measured, in a plain sentence, or null. */
  error: z.string().max(1000).nullable(),
});
export type MeasureCount = z.infer<typeof measureCountSchema>;

/** What the command answers a measure with: a count for each option, in order, or why it could not. */
export const measureAnswerSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), counts: z.array(measureCountSchema).max(MEASURE_OPTIONS_MAX) }),
  z.object({ ok: z.literal(false), error: z.string().min(1).max(1000) }),
]);
export type MeasureAnswer = z.infer<typeof measureAnswerSchema>;

/**
 * How far the distinct near keys with more than one far key may rise above
 * the as-read count before a cleaning is said to merge names written apart:
 * more than 1% of the distinct near keys, and always more than one.
 */
export function collisionLimit(count: MeasureCount): number {
  return Math.max(1, Math.floor((count.nearKeys ?? count.nearRows) / 100));
}

/** What the match evidence suggests. */
export interface CleaningSuggestion {
  /** The cleaning that pairs the most near rows without merging names, or null when none pairs any. */
  best: Cleaning | null;
  /** The cleanings that merge keys written apart, compared with measuring them as read. */
  merging: Cleaning[];
  /** A merging cleaning that would pair more rows than the best, or null. */
  passedOver: Cleaning | null;
}

/**
 * The cleaning that fits best, from match evidence: the most near rows with
 * a partner, among the cleanings whose many-to-one collisions (distinct near
 * keys meeting more than one distinct far key) do not jump above the
 * as-read count by more than collisionLimit. At equal counts, the fewer
 * cleanings win, then the earlier in CLEANINGS. Counts only, deterministic.
 */
export function suggestCleaning(counts: readonly MeasureCount[]): CleaningSuggestion {
  const measured = counts.filter(
    (count): count is MeasureCount & { cleaning: MeasuredCleaning } =>
      count.cleaning !== undefined && count.error === null,
  );
  const collisions = (count: MeasureCount) => count.multipleKeys ?? count.multipleRows;
  const baseline = measured.find((count) => count.cleaning.cleaning === "as_is");
  const merges = (count: MeasureCount) =>
    baseline !== undefined && collisions(count) - collisions(baseline) > collisionLimit(baseline);
  const order = (a: (typeof measured)[number], b: (typeof measured)[number]) =>
    b.matchedRows - a.matchedRows ||
    CLEANING_STRENGTH[a.cleaning.cleaning] - CLEANING_STRENGTH[b.cleaning.cleaning] ||
    CLEANINGS.indexOf(a.cleaning.cleaning) - CLEANINGS.indexOf(b.cleaning.cleaning);
  const merging = measured.filter(merges);
  const kept = measured.filter((count) => !merges(count)).sort(order);
  const top = kept[0];
  const best = top === undefined || top.matchedRows === 0 ? null : top;
  const tempting = [...merging].sort(order)[0];
  return {
    best: best?.cleaning.cleaning ?? null,
    merging: merging.map((count) => count.cleaning.cleaning),
    passedOver:
      tempting !== undefined && tempting.matchedRows > (best?.matchedRows ?? 0)
        ? tempting.cleaning.cleaning
        : null,
  };
}

/**
 * The latest match evidence measured for two columns, as the server keeps
 * it for the live session, so the chat can explain or choose a cleaning.
 * Counts only: `left` and `right` are column ids, never a key or a cell.
 */
export interface MatchEvidence {
  near: string;
  far: string;
  left: string;
  right: string;
  kind: MatchKind;
  counts: MeasureCount[];
}

/**
 * The join check: for an exact or normalized ID pairing, the far card's other
 * columns that look like its key are measured too, as extra options of the
 * same measure, so a key that pairs as well as another column is not taken
 * for the only one. Counts only, like any measure.
 */
export interface JoinCheck {
  /** The far columns measured beside the pairing's own, in the order of the options after it. */
  others: string[];
  /** The measure's options: the pairing's own first, then one per other column. */
  options: Pairing[];
}

/** The kinds of match the join check measures other columns for: identifiers, not names or dates. */
export function checksJoin(kind: MatchKind): boolean {
  return kind === "exact" || kind === "normalized_id";
}

/**
 * The far card's columns that look like the far key, by their profile: the
 * same type and the same value shape. `profileOf` answers a column's profile
 * by its id, or undefined for a column with none, such as one a step made.
 */
export function joinCheck(
  pairing: { left: string; right: string; rule: MatchRule },
  farColumns: readonly string[],
  profileOf: (columnId: string) => KeyProfile | undefined,
): JoinCheck {
  const own: Pairing = { kind: "columns", ...pairing };
  const key = profileOf(pairing.right);
  if (!checksJoin(pairing.rule.kind) || key === undefined) {
    return { others: [], options: [own] };
  }
  const others = farColumns
    .filter((column) => column !== pairing.right)
    .filter((column) => {
      const profile = profileOf(column);
      return (
        profile !== undefined &&
        profile.nullRate < 1 &&
        profile.type === key.type &&
        profile.shape === key.shape
      );
    })
    .slice(0, MEASURE_OPTIONS_MAX - 1);
  return {
    others,
    options: [own, ...others.map((right): Pairing => ({ ...own, right }))],
  };
}

/** A column's profile as the join check compares it. */
export type KeyProfile = { type: string; shape: string; nullRate: number };

/**
 * The dataset a card's rows come from, following the first source of a
 * derived card, or null when there is none.
 */
export function rootDatasetId(reader: PlanReader, cardId: string): string | null {
  const seen = new Set<string>();
  let id: string | undefined = cardId;
  while (id !== undefined && !seen.has(id)) {
    seen.add(id);
    const origin: CardOrigin | undefined = reader.card(id)?.card.origin;
    if (origin === undefined) {
      return null;
    }
    if (origin.kind === "dataset") {
      return origin.datasetId;
    }
    id = startsOf(origin)[0]?.cardId;
  }
  return null;
}

/** A join check as a panel or the chat uses it: what to measure, the key, and how to name columns. */
export interface JoinCheckFor {
  check: JoinCheck;
  /** The far key's column id. */
  key: string;
  nameOf: (columnId: string) => string;
}

/**
 * The join check for pairing a near card's rows with a far card's, on the
 * plan the reader reads: the far card's columns are profiled by their
 * dataset's columns of the same name, as the chat's canvas JSON profiles
 * them. Null for a pairing it does not check, such as a name match, or one
 * whose cards, columns or link are gone.
 */
export function joinCheckFor(
  reader: PlanReader,
  near: string,
  far: string,
  pairing: Pairing,
  datasetColumns: (datasetId: string) => readonly ({ name: string } & KeyProfile)[] | undefined,
): JoinCheckFor | null {
  if (reader.card(near) === undefined || reader.card(far) === undefined) {
    return null;
  }
  const oriented = orientedPairing(reader.plan, pairing, near, far);
  if (oriented === null || !checksJoin(oriented.rule.kind)) {
    return null;
  }
  const farState = reader.final(far);
  const left = resolveColumn(reader.final(near), oriented.left)?.id;
  const right = resolveColumn(farState, oriented.right)?.id;
  if (left === undefined || right === undefined) {
    return null;
  }
  const root = rootDatasetId(reader, far);
  const profiles = new Map(
    ((root === null ? undefined : datasetColumns(root)) ?? []).map((column) => [
      column.name,
      column,
    ]),
  );
  return {
    check: joinCheck(
      { left, right, rule: oriented.rule },
      liveColumns(farState).map((column) => column.id),
      (columnId) => profiles.get(columnId),
    ),
    key: right,
    nameOf: (columnId) => resolveColumn(farState, columnId)?.name ?? columnId,
  };
}

/** What the join check found worth a warning, from its measure's counts. */
export interface JoinWarning {
  /** The pairing's own counts. */
  own: MeasureCount;
  /** Other far columns that pair at least as many near rows, with their counts. */
  alike: { column: string; count: MeasureCount }[];
  /** Near rows with more than one partner, when nothing settles which to keep; 0 otherwise. */
  several: number;
}

/**
 * The warning a join check's counts call for, or null when there is none:
 * another far column pairs at least as many near rows as the key, or near
 * rows have several partners and `settled` is false, as for a link, or a
 * Bring over that silently keeps the first.
 */
export function joinWarning(
  check: JoinCheck,
  counts: readonly MeasureCount[],
  settled: boolean,
): JoinWarning | null {
  const own = counts[0];
  if (own === undefined || own.error !== null) {
    return null;
  }
  const alike = check.others.flatMap((column, index) => {
    const count = counts[index + 1];
    return count !== undefined &&
      count.error === null &&
      count.matchedRows > 0 &&
      count.matchedRows >= own.matchedRows
      ? [{ column, count }]
      : [];
  });
  const several = settled ? 0 : own.multipleRows;
  return alike.length === 0 && several === 0 ? null : { own, alike, several };
}

/** The warning in plain sentences, naming columns as `nameOf` says. Counts and names only. */
export function joinWarningWords(
  warning: JoinWarning,
  key: string,
  nameOf: (columnId: string) => string,
): string[] {
  const { own } = warning;
  const of = (count: MeasureCount) =>
    `${count.matchedRows} of ${count.nearRows} row${count.nearRows === 1 ? "" : "s"}`;
  return [
    ...warning.alike.map(
      ({ column, count }) =>
        `${nameOf(column)} also pairs ${of(count)}, as many as ${nameOf(key)} pairs (${of(own)}), so either could be the key.`,
    ),
    ...(warning.several > 0
      ? [
          `${warning.several} of ${own.nearRows} row${own.nearRows === 1 ? "" : "s"} ${warning.several === 1 ? "has" : "have"} more than one partner by ${nameOf(key)}.`,
        ]
      : []),
  ];
}
