import type Anthropic from "@anthropic-ai/sdk";
import { emptyPlan, type Plan, planParts, proposedCount } from "@crosswalk/contract";
import { mergeChatPlan } from "../../web/src/lib/chat";
import { acceptFile, acceptPart } from "../../web/src/lib/plan-edit";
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

/**
 * One chat turn on the case's request, from an empty canvas, through the
 * real chat code, merged into the canvas as the browser merges a reply. A
 * turn that does not finish, such as on a lost connection, is kept as
 * failed, so a run cannot score better by dropping it.
 */
export async function chatTurn(
  benchCase: BenchCase,
  client: Anthropic,
  seen: Seen,
): Promise<Omit<Turn, "run">> {
  seen.results.clear();
  const base = emptyPlan();
  const refused = () => [...seen.results.values()].filter(wasRefused).length;
  try {
    const result = await runChat({
      client,
      plan: base,
      datasets: benchCase.datasets,
      history: [],
      message: benchCase.request,
      checkFormula: formulaChecker,
      onText: () => {},
      onPlan: () => {},
    });
    const merged = mergeChatPlan(
      base,
      base,
      result.plan,
      new Set(benchCase.datasets.map((dataset) => dataset.id)),
    );
    return {
      plan: merged,
      reply: result.reply,
      refused: refused(),
      modelRefused: result.refused,
      lost: proposedCount(result.plan) - proposedCount(merged),
      failed: null,
      requested: result.requested,
    };
  } catch (error) {
    return {
      plan: base,
      reply: "",
      refused: refused(),
      modelRefused: false,
      lost: 0,
      failed: error instanceof Error ? error.message : String(error),
      requested: [],
    };
  }
}

/** The plan as it stands once the researcher accepts every proposal, with the canvas's own Accept. */
export function acceptAll(plan: Plan): Plan {
  let accepted = plan;
  for (const part of planParts(plan)) {
    if (part.status === "proposed") {
      accepted = acceptPart(accepted, part.id);
    }
  }
  for (const file of plan.outputs) {
    if (file.proposedFile !== undefined) {
      accepted = acceptFile(accepted, file.id);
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
    const datasets = benchCase.datasets.map((dataset) => ({
      id: dataset.id,
      name: dataset.name,
      columns: dataset.columns.map((column) => column.name),
      confidential: dataset.confidential,
    }));
    return {
      caseId: benchCase.id,
      name,
      turn: full,
      score: score(benchCase.answer, full, datasets),
    };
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
