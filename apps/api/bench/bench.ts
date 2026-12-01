import type Anthropic from "@anthropic-ai/sdk";
import { emptyPlan, type Plan, planParts } from "@crosswalk/contract";
import { runChat } from "../src/ai/chat";
import { formulaChecker } from "../src/routes/ai";
import type { BenchCase, Score } from "./case";
import { type RunJob, runPlans } from "./runtime";
import { score, type Turn } from "./score";

/** A tool result as the chat sends it back to the model. */
interface ToolResult {
  type: "tool_result";
  tool_use_id: string;
  content: string | { type: string; text?: string }[];
  is_error?: boolean;
}

export function resultText(result: ToolResult): string {
  return typeof result.content === "string"
    ? result.content
    : result.content.map((block) => block.text ?? "").join("");
}

/** Every tool result in a Messages request body, in order. */
export function toolResults(body: unknown): ToolResult[] {
  const messages = (body as { messages?: { content: unknown }[] }).messages ?? [];
  return messages.flatMap((message) =>
    Array.isArray(message.content)
      ? (message.content as { type: string }[]).filter(
          (block): block is ToolResult => block.type === "tool_result",
        )
      : [],
  );
}

/** Whether the plan checks, or the tool's own input check, turned a call down. */
export function wasRefused(result: ToolResult): boolean {
  return result.is_error === true || resultText(result).startsWith("Not done:");
}

/** The tool results the chat has sent the model, by tool use, for the turn under way. */
export interface Seen {
  results: Map<string, ToolResult>;
}

/**
 * Wraps a fetch so the bench sees every tool result the chat sends the
 * model. They are gathered across requests, since the SDK's tool runner
 * sends only what is new, and kept by tool use, since a resent history
 * holds them again.
 */
export function watchRequests(fetch: typeof globalThis.fetch) {
  const seen: Seen = { results: new Map() };
  const watched: typeof globalThis.fetch = async (url, init) => {
    if (typeof init?.body === "string") {
      for (const result of toolResults(JSON.parse(init.body))) {
        seen.results.set(result.tool_use_id, result);
      }
    }
    return fetch(url, init);
  };
  return { fetch: watched, seen };
}

/** One chat turn on the case's request, from an empty canvas, through the real chat code. */
export async function chatTurn(
  benchCase: BenchCase,
  client: Anthropic,
  seen: Seen,
): Promise<Omit<Turn, "run">> {
  seen.results.clear();
  const result = await runChat({
    client,
    plan: emptyPlan(),
    datasets: benchCase.datasets,
    history: [],
    message: benchCase.request,
    checkFormula: formulaChecker,
    onText: () => {},
    onPlan: () => {},
  });
  return {
    plan: result.plan,
    reply: result.reply,
    refused: [...seen.results.values()].filter(wasRefused).length,
  };
}

/** The plan as it stands once the researcher accepts every proposal, as Accept does on the canvas. */
export function acceptAll(plan: Plan): Plan {
  const accepted = structuredClone(plan);
  for (const part of planParts(accepted)) {
    part.status = "confirmed";
  }
  for (const file of accepted.outputs) {
    if (file.proposedFile !== undefined) {
      file.fileName = file.proposedFile.fileName;
      file.format = file.proposedFile.format;
      delete file.proposedFile;
    }
  }
  return accepted;
}

export interface Scored {
  caseId: string;
  /** The replay's name, or the live run's number. */
  name: string;
  turn: Turn;
  score: Score;
}

/** Runs every turn's accepted plan that makes a file with the local runner, then scores each. */
export function scoreTurns(
  turns: { benchCase: BenchCase; name: string; turn: Omit<Turn, "run"> }[],
): Scored[] {
  const jobs: RunJob[] = turns
    .map(({ benchCase, turn }, index) => ({
      id: String(index),
      benchCase,
      plan: acceptAll(turn.plan),
    }))
    .filter((job) => job.plan.outputs.length > 0);
  const runs = runPlans(jobs);
  return turns.map(({ benchCase, name, turn }, index) => {
    const full: Turn = { ...turn, run: runs.get(String(index)) ?? null };
    return { caseId: benchCase.id, name, turn: full, score: score(benchCase.answer, full) };
  });
}

/** The scores as a table, one row per turn, with each measure's total at the foot. */
export function table(scored: Scored[]): string {
  const mark = (value: boolean | null) => (value === null ? "-" : value ? "yes" : "NO");
  const rows = scored.map(({ caseId, name, score: s }) =>
    [
      `${caseId} / ${name}`,
      mark(s.valid),
      mark(s.tool),
      mark(s.asked),
      mark(s.rows),
      String(s.unrequested),
    ].join("\t"),
  );
  const rate = (pick: (s: Score) => boolean | null) => {
    const marked = scored.map((item) => pick(item.score)).filter((value) => value !== null);
    return `${marked.filter(Boolean).length}/${marked.length}`;
  };
  const foot = [
    "total",
    rate((s) => s.valid),
    rate((s) => s.tool),
    rate((s) => s.asked),
    rate((s) => s.rows),
    String(scored.reduce((sum, item) => sum + item.score.unrequested, 0)),
  ].join("\t");
  return [["case", "valid", "tool", "asked", "rows", "unrequested"].join("\t"), ...rows, foot].join(
    "\n",
  );
}
