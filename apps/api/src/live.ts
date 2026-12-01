import { createHash, randomBytes, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  CARD_WIDTH,
  cardHeight,
  type Dataset,
  type DatasetCard,
  placeCards,
  sameCanvasName,
  suggestCanvasName,
} from "@crosswalk/contract";
import {
  CANVAS_SCHEMA_VERSION,
  type CanvasChange,
  type CanvasFile,
  type ChangeAnswer,
  upgradeCanvas,
} from "@crosswalk/contract/canvas";
import type {
  Command,
  ExamplesAnswer,
  MatchEvidence,
  MeasureAnswer,
  NotRead,
  OpenSessionBody,
  PairsAnswer,
  RunDataset,
  RunRecord,
  SessionSummary,
  SessionView,
} from "@crosswalk/contract/folder";

/**
 * Live sessions, held in memory only.
 *
 * A session is one start of the `crosswalk` command: the scan it sent, and
 * the canvas it saved in the data folder, while the command runs. Every
 * change from the browser is passed to the command, which saves it and
 * answers; only then is it taken here. Nothing in this file is ever written
 * to the database or a log.
 */

/** What changed in a session, sent to its open browser tabs as an event of the same name. */
export type SessionEvent = "session" | "plan" | "chat" | "folder" | "runs";

/** How the server reaches a connected command: its commands stream. */
export interface CommandLink {
  /** The linked computer's sign-in session, which is what the Your computers page unlinks. */
  deviceId: string;
  send: (command: Command) => void;
  /** Ends the stream once what was sent has been written. */
  close: () => void;
}

/** How a change ended, as the route that asked for it answers the browser. */
export type ChangeOutcome<T> =
  | { status: "saved"; value: T }
  /** Refused before it reached the command, with the status and body to answer. */
  | { status: "refused"; code: number; body: Record<string, unknown> }
  /** The command refused it because it was made on an older revision. */
  | { status: "stale" }
  /** The command could not save it, in its own words. */
  | { status: "failed"; error: string }
  | { status: "disconnected" }
  | { status: "timeout" };

type Answered = Extract<ChangeAnswer, { ok: true }>;

/** What a route builds a change from: the change to send, and what to do once it is saved. */
export type Prepared<T> =
  | { change: CanvasChange; commit: (answer: Answered) => T }
  | { refused: { code: number; body: Record<string, unknown> } };

interface Pending {
  commit: (answer: Answered) => unknown;
  settle: (outcome: ChangeOutcome<unknown>) => void;
}

/** How a question to the command ended, as the route that asked it answers the browser. */
export type AskOutcome<A> =
  | { status: "answered"; answer: A }
  | { status: "disconnected" }
  | { status: "timeout" };

/** The most pairs of columns whose match evidence a session keeps for the chat. */
export const EVIDENCE_KEPT = 20;

/** What the server asks the command and waits for: a measure's counts, or examples or pairs drawn. */
type AskKind = "measure" | "examples" | "pairs";

/** How a measure ended. */
export type MeasureOutcome = AskOutcome<MeasureAnswer>;

/** How drawing examples ended. */
export type ExamplesOutcome = AskOutcome<ExamplesAnswer>;

/** How drawing sample pairs ended. */
export type PairsOutcome = AskOutcome<PairsAnswer>;

/** An estimate or run as the server keeps it for the session. */
export interface StoredRun extends Omit<RunRecord, "updatedAt"> {
  updatedAt: Date;
}

/** A run that has not reported for this long is taken to have died with its command. */
export const STALE_RUN_MS = 10 * 60 * 1000;
const FINISHED_STATES = new Set(["estimated", "succeeded", "failed"]);

export function runFinished(run: StoredRun): boolean {
  return FINISHED_STATES.has(run.state);
}

export function runIsStale(run: StoredRun, now = Date.now()): boolean {
  return !runFinished(run) && now - run.updatedAt.getTime() > STALE_RUN_MS;
}

export function toRecord(run: StoredRun, now = Date.now()): RunRecord {
  const stale = runIsStale(run, now);
  return {
    ...run,
    state: stale ? "failed" : run.state,
    step: stale ? "" : run.step,
    progress: stale || runFinished(run) ? null : run.progress,
    error: stale
      ? "The canvas's command stopped answering. Start crosswalk in the folder and try again."
      : run.error,
    updatedAt: run.updatedAt.toISOString(),
  };
}

export class LiveSession {
  folderName: string;
  takenNames: string[];
  scan: {
    datasets: DatasetCard[];
    notRead: NotRead[];
    changedKeys: string[];
    missingKeys: string[];
  };
  canvas: CanvasFile | null;
  /**
   * The canvas the command sent, converted from the shape saved before
   * Canvas tools, for the command to save; null when nothing was converted.
   */
  readonly upgraded: CanvasFile | null;
  stage: "approve" | "canvas";
  incompleteRun: string | null;
  run: StoredRun | null;
  link: CommandLink | null = null;
  /** Set once the session is dropped, so nothing reaches it after. */
  gone = false;
  private readonly listeners = new Map<(event: SessionEvent) => void, () => void>();
  private readonly pending = new Map<string, Pending>();
  /** The measures and examples waiting for the command's answer, by their id. */
  private readonly asked = new Map<
    string,
    { kind: AskKind; settle: (outcome: AskOutcome<unknown>) => void }
  >();
  private queue: Promise<unknown> = Promise.resolve();
  /**
   * The latest match evidence measured for each pair of columns, newest
   * last, for the chat. Counts only, held for the live session like the rest.
   */
  private readonly measuredEvidence = new Map<string, MatchEvidence>();

  constructor(
    readonly id: string,
    readonly userId: string,
    public deviceId: string,
    body: OpenSessionBody,
    private readonly changeTimeoutMs: number,
    private readonly measureTimeoutMs: number = changeTimeoutMs,
  ) {
    this.folderName = body.folderName;
    this.takenNames = body.takenNames;
    const known = new Set(body.canvas?.datasets.map((dataset) => dataset.key) ?? []);
    this.scan = {
      datasets: body.datasets,
      notRead: body.notRead,
      changedKeys: body.changedKeys.filter((key) => known.has(key)),
      missingKeys: body.missingKeys.filter((key) => known.has(key)),
    };
    this.canvas = body.canvas === null ? null : upgradeCanvas(body.canvas);
    this.upgraded =
      body.canvas !== null && body.canvas.schemaVersion !== CANVAS_SCHEMA_VERSION
        ? this.canvas
        : null;
    this.incompleteRun = body.incompleteRun;
    this.run =
      body.run === null
        ? null
        : { ...body.run, progress: body.run.progress ?? null, updatedAt: new Date() };
    this.stage = body.canvas === null || this.hasMarks() ? "approve" : "canvas";
  }

  /** Keeps the latest match evidence for its two columns, in place of any before it. */
  keepEvidence(evidence: MatchEvidence): void {
    const key = JSON.stringify([evidence.near, evidence.left, evidence.far, evidence.right]);
    this.measuredEvidence.delete(key);
    this.measuredEvidence.set(key, evidence);
    while (this.measuredEvidence.size > EVIDENCE_KEPT) {
      const oldest = this.measuredEvidence.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.measuredEvidence.delete(oldest);
    }
  }

  /** The match evidence measured in this session, oldest first. */
  get evidence(): MatchEvidence[] {
    return [...this.measuredEvidence.values()];
  }

  get connected(): boolean {
    return this.link !== null;
  }

  /** Keys of the scan's datasets the canvas does not hold yet. */
  newKeys(): string[] {
    const known = new Set(this.canvas?.datasets.map((dataset) => dataset.key) ?? []);
    return this.scan.datasets.map((card) => card.key).filter((key) => !known.has(key));
  }

  private hasMarks(): boolean {
    return (
      this.newKeys().length > 0 ||
      this.scan.changedKeys.length > 0 ||
      this.scan.missingKeys.length > 0
    );
  }

  view(): SessionView {
    const canvas = this.canvas;
    return {
      id: this.id,
      folderName: this.folderName,
      connected: this.connected,
      stage: this.stage,
      canvas:
        canvas === null
          ? null
          : {
              name: canvas.name,
              createdAt: canvas.createdAt,
              updatedAt: canvas.updatedAt,
              datasets: canvas.datasets,
              cardPositions: canvas.cardPositions,
            },
      scan: { ...this.scan, newKeys: this.newKeys() },
      suggestedName: suggestCanvasName(this.folderName, this.takenNames),
      takenNames: this.takenNames,
      incompleteRun: this.incompleteRun,
    };
  }

  summary(): SessionSummary {
    return {
      id: this.id,
      folderName: this.folderName,
      name: this.canvas?.name ?? null,
      connected: this.connected,
    };
  }

  /** Whether a name is free among the folder's other canvases. */
  nameIsFree(name: string): boolean {
    return !this.takenNames.some((taken) => sameCanvasName(taken, name));
  }

  /** Tells `listener` what changes, and calls `gone` once the session is dropped. */
  subscribe(listener: (event: SessionEvent) => void, gone: () => void): () => void {
    if (this.gone) {
      gone();
      return () => undefined;
    }
    this.listeners.set(listener, gone);
    return () => {
      this.listeners.delete(listener);
    };
  }

  publish(event: SessionEvent): void {
    for (const listener of [...this.listeners.keys()]) {
      listener(event);
    }
  }

  /**
   * Sends a change to the command once every change before it has settled,
   * and settles when the command answers. `prepare` runs at that moment, so
   * it checks the state as the changes before it left it. A change the
   * command answers after it was given up on is still taken, since the
   * command saved it.
   */
  change<T>(prepare: () => Prepared<T>): Promise<ChangeOutcome<T>> {
    const attempt = (): Promise<ChangeOutcome<T>> => {
      if (this.gone) {
        return Promise.resolve({ status: "disconnected" });
      }
      const prepared = prepare();
      if ("refused" in prepared) {
        return Promise.resolve({ status: "refused", ...prepared.refused });
      }
      const link = this.link;
      if (link === null) {
        return Promise.resolve({ status: "disconnected" });
      }
      const changeId = randomUUID();
      return new Promise((resolve) => {
        let settled = false;
        const timer = setTimeout(() => settle({ status: "timeout" }), this.changeTimeoutMs);
        const settle = (outcome: ChangeOutcome<unknown>) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(outcome as ChangeOutcome<T>);
          }
        };
        this.pending.set(changeId, { commit: prepared.commit, settle });
        link.send({ type: "change", changeId, change: prepared.change });
      });
    };
    const outcome = this.queue.then(attempt, attempt);
    this.queue = outcome;
    return outcome;
  }

  /** The command's answer to a change. False when no change has that id. */
  answer(changeId: string, answer: ChangeAnswer): boolean {
    const pending = this.pending.get(changeId);
    if (pending === undefined) {
      return false;
    }
    this.pending.delete(changeId);
    if (answer.ok) {
      pending.settle({ status: "saved", value: pending.commit(answer) });
    } else {
      pending.settle(
        answer.stale ? { status: "stale" } : { status: "failed", error: answer.error },
      );
    }
    return true;
  }

  /** Settles every change waiting on a command that has gone. Their answers are still taken if they come. */
  abandonPending(): void {
    for (const pending of this.pending.values()) {
      pending.settle({ status: "disconnected" });
    }
    for (const { settle } of [...this.asked.values()]) {
      settle({ status: "disconnected" });
    }
  }

  /**
   * Asks the command to measure how two cards' rows pair, and settles with
   * its counts. Nothing about it is kept once it settles.
   */
  measure(build: (measureId: string) => Command): Promise<MeasureOutcome> {
    return this.ask<MeasureAnswer>("measure", build);
  }

  /** The command's answer to a measure. False when nothing with that id is waiting. */
  answerMeasure(measureId: string, answer: MeasureAnswer): boolean {
    return this.answerAsked("measure", measureId, answer);
  }

  /**
   * Asks the command to draw examples of a run's name match on the person's
   * computer, and settles with the file's name and counts. Nothing about it
   * is kept once it settles.
   */
  examples(build: (examplesId: string) => Command): Promise<ExamplesOutcome> {
    return this.ask<ExamplesAnswer>("examples", build);
  }

  /** The command's answer to examples. False when nothing with that id is waiting. */
  answerExamples(examplesId: string, answer: ExamplesAnswer): boolean {
    return this.answerAsked("examples", examplesId, answer);
  }

  /**
   * Asks the command to draw sample pairs of a pairing on the person's
   * computer, before any run, and settles with the file's name and counts.
   * Nothing about it is kept once it settles.
   */
  pairs(build: (pairsId: string) => Command): Promise<PairsOutcome> {
    return this.ask<PairsAnswer>("pairs", build);
  }

  /** The command's answer to sample pairs. False when nothing with that id is waiting. */
  answerPairs(pairsId: string, answer: PairsAnswer): boolean {
    return this.answerAsked("pairs", pairsId, answer);
  }

  /** Sends the command a question by a new id, and settles with its answer, or why there is none. */
  private ask<A>(kind: AskKind, build: (id: string) => Command): Promise<AskOutcome<A>> {
    const link = this.link;
    if (this.gone || link === null) {
      return Promise.resolve({ status: "disconnected" });
    }
    const id = randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => settle({ status: "timeout" }), this.measureTimeoutMs);
      const settle = (outcome: AskOutcome<unknown>) => {
        if (this.asked.delete(id)) {
          clearTimeout(timer);
          resolve(outcome as AskOutcome<A>);
        }
      };
      this.asked.set(id, { kind, settle });
      link.send(build(id));
    });
  }

  /** Settles the question `id` of this kind with the command's answer. False when none is waiting. */
  private answerAsked(kind: AskKind, id: string, answer: unknown): boolean {
    const asked = this.asked.get(id);
    if (asked === undefined || asked.kind !== kind) {
      return false;
    }
    asked.settle({ status: "answered", answer });
    return true;
  }

  drop(): void {
    this.gone = true;
    this.abandonPending();
    this.pending.clear();
    this.link = null;
    for (const gone of [...this.listeners.values()]) {
      gone();
    }
    this.listeners.clear();
  }
}

/**
 * A scan sent onto a canvas: a dataset the canvas has keeps its place and is
 * brought up to date, a new one gets a free spot, and one the scan does not
 * have stays as it is. Each card of the scan is confidential exactly when
 * its key is in `confidentialKeys`. A card whose content changed, or a new
 * one, is stamped `now`, so an estimate made before it is out of date.
 */
export function sendScan(
  existing: Dataset[],
  cards: DatasetCard[],
  confidentialKeys: ReadonlySet<string>,
  now: string,
): Dataset[] {
  const byKey = new Map(cards.map((card) => [card.key, card]));
  const kept = existing.map((dataset): Dataset => {
    const card = byKey.get(dataset.key);
    if (card === undefined) {
      return dataset;
    }
    const { id, x, y, confidential: _confidential, updatedAt, ...before } = dataset;
    const changed = !isDeepStrictEqual(before, card);
    return {
      ...card,
      id,
      x,
      y,
      confidential: confidentialKeys.has(card.key),
      updatedAt: changed ? now : updatedAt,
    };
  });
  const known = new Set(existing.map((dataset) => dataset.key));
  const fresh = cards.filter((card) => !known.has(card.key));
  const spots = placeCards(
    existing.map((dataset) => ({
      x: dataset.x,
      y: dataset.y,
      width: CARD_WIDTH,
      height: cardHeight(dataset.columns.length),
    })),
    fresh.map((card) => cardHeight(card.columns.length)),
  );
  return [
    ...kept,
    ...fresh.map((card, index): Dataset => {
      const spot = spots[index] ?? { x: 0, y: 0 };
      return {
        ...card,
        id: randomUUID(),
        x: spot.x,
        y: spot.y,
        confidential: confidentialKeys.has(card.key),
        updatedAt: now,
      };
    }),
  ];
}

export interface HubOptions {
  /** How long a session is kept after its command disconnects, or before it first connects. */
  reconnectWindowMs: number;
  /** How long a change waits for the command to answer. */
  changeTimeoutMs: number;
  /** How long a measure or examples wait for the command, which reads the files in full. */
  measureTimeoutMs: number;
}

export const DEFAULT_HUB_OPTIONS: HubOptions = {
  reconnectWindowMs: 5 * 60 * 1000,
  changeTimeoutMs: 30 * 1000,
  measureTimeoutMs: 120 * 1000,
};

const UNLINKED = "This computer was unlinked from Crosswalk.";

function ownersHalf(userId: string, firstHalf: Buffer): Buffer {
  return createHash("sha256")
    .update(`${userId}:${firstHalf.toString("hex")}`)
    .digest()
    .subarray(0, 8);
}

/**
 * A new session id that only its user can open again: a UUID whose second
 * half is worked out from the user and its first half. It needs no secret,
 * since an account can only ever open ids for itself.
 */
export function sessionIdFor(userId: string): string {
  const first = randomBytes(8);
  first[6] = ((first[6] ?? 0) & 0x0f) | 0x80;
  const bytes = Buffer.concat([first, ownersHalf(userId, first)]);
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Whether `id` is one `sessionIdFor` gave the user. */
export function isSessionIdOf(userId: string, id: string): boolean {
  const bytes = Buffer.from(id.replaceAll("-", ""), "hex");
  if (bytes.length !== 16) {
    return false;
  }
  const expected = ownersHalf(userId, bytes.subarray(0, 8));
  expected[0] = ((expected[0] ?? 0) & 0x3f) | 0x80;
  return expected.equals(bytes.subarray(8));
}

/** Every live session, by id. It lives in memory, which is enough while one server process serves everyone. */
export class SessionHub {
  private readonly sessions = new Map<string, LiveSession>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private readonly options: HubOptions = DEFAULT_HUB_OPTIONS) {}

  /**
   * Opens a session for a command. A command that opens the session it held
   * before, even after the server forgot it, gets the same id back, so an
   * open tab finds it again; an id made for another account is never given
   * out, live or not.
   */
  open(userId: string, deviceId: string, body: OpenSessionBody): LiveSession {
    const wanted = body.sessionId?.toLowerCase() ?? null;
    const id = wanted !== null && isSessionIdOf(userId, wanted) ? wanted : sessionIdFor(userId);
    const before = this.sessions.get(id);
    if (before !== undefined) {
      before.link?.close();
      this.forget(before);
    }
    const session = new LiveSession(
      id,
      userId,
      deviceId,
      body,
      this.options.changeTimeoutMs,
      this.options.measureTimeoutMs,
    );
    this.sessions.set(id, session);
    this.expireLater(session);
    return session;
  }

  /** The session, when it is live and belongs to the user. */
  get(userId: string, id: string): LiveSession | null {
    const session = this.sessions.get(id);
    return session !== undefined && session.userId === userId ? session : null;
  }

  forUser(userId: string): LiveSession[] {
    return [...this.sessions.values()].filter((session) => session.userId === userId);
  }

  /** Records that the session's command holds its stream open, and returns what to call when it ends. */
  connect(session: LiveSession, link: CommandLink): () => void {
    // The same command reconnected. Its old stream is already dead.
    session.link?.close();
    session.link = link;
    session.deviceId = link.deviceId;
    this.cancelExpiry(session.id);
    session.publish("folder");
    return () => {
      if (session.link !== link) {
        return;
      }
      session.link = null;
      session.abandonPending();
      session.publish("folder");
      this.expireLater(session);
    };
  }

  /** Stops every command a computer runs, once it has been unlinked, and drops its sessions. */
  unlinkDevice(deviceId: string): void {
    for (const session of [...this.sessions.values()]) {
      if (session.deviceId === deviceId) {
        session.link?.send({ type: "stop", reason: UNLINKED });
        session.link?.close();
        this.forget(session);
      }
    }
  }

  /** Drops every session, as a server that stops does. */
  closeAll(): void {
    for (const session of [...this.sessions.values()]) {
      session.link?.close();
      this.forget(session);
    }
  }

  private expireLater(session: LiveSession): void {
    this.cancelExpiry(session.id);
    const timer = setTimeout(() => {
      if (session.link === null) {
        this.forget(session);
      }
    }, this.options.reconnectWindowMs);
    // A session waiting to expire never keeps the server running.
    timer.unref?.();
    this.timers.set(session.id, timer);
  }

  private cancelExpiry(id: string): void {
    const timer = this.timers.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.timers.delete(id);
    }
  }

  private forget(session: LiveSession): void {
    this.cancelExpiry(session.id);
    if (this.sessions.get(session.id) === session) {
      this.sessions.delete(session.id);
    }
    session.drop();
  }
}

/** Where each of a canvas's datasets is, as the command reads them for a run or a measure. */
export function runDatasets(canvas: CanvasFile): RunDataset[] {
  return canvas.datasets.map((dataset) => ({
    datasetId: dataset.id,
    key: dataset.key,
    path: dataset.path,
    sheet: dataset.sheet,
    format: dataset.format,
    name: dataset.name,
    columns: dataset.columns,
    ...(dataset.header === undefined ? {} : { header: dataset.header }),
    confidential: dataset.confidential,
  }));
}
