import Anthropic from "@anthropic-ai/sdk";
import { sse } from "../test/anthropic";
import { resultText, toolResults, watchRequests } from "./bench";
import type { Replay } from "./case";

/** Scripted tool uses carry their call number after this, so each result can be found again. */
const CALL = "toolu_bench_";

/**
 * Fills {{n}} with the id call n's result named, and {{n:column}} with the
 * id of the column of that name it said it made.
 */
function fill(value: unknown, results: Map<number, string>): unknown {
  if (typeof value === "string") {
    return value.replace(
      /\{\{(\d+)(?::([^}]+))?\}\}/g,
      (whole, number: string, column?: string) => {
        const said = results.get(Number(number));
        const found =
          said === undefined
            ? undefined
            : column === undefined
              ? /\(id ([^)]+)\)/.exec(said)?.[1]
              : new RegExp(`"${column}" \\(column id ([^)]+)\\)`).exec(said)?.[1];
        if (found === undefined) {
          throw new Error(`The replay names ${whole}, which no earlier result gave.`);
        }
        return found;
      },
    );
  }
  if (Array.isArray(value)) {
    return value.map((item) => fill(item, results));
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, fill(item, results)]),
    );
  }
  return value;
}

/**
 * A fetch that answers the chat's requests with a scripted reply: each
 * request gets the next turn's tool calls, filled in from the results the
 * chat sent back, and the last gets the reply text. Requests are counted
 * here, not read from the body, because the SDK's tool runner keeps the
 * conversation in a thread and sends only what is new.
 */
export function replayFetch(replay: Replay): typeof globalThis.fetch {
  let turn = 0;
  const results = new Map<number, string>();
  const answer: typeof globalThis.fetch = async (_url, init) => {
    for (const result of toolResults(JSON.parse(String(init?.body)))) {
      results.set(Number(result.tool_use_id.slice(CALL.length)), resultText(result));
    }
    turn += 1;
    const calls = replay.turns[turn - 1];
    if (calls === undefined) {
      return sse([{ type: "text", text: replay.reply }], "end_turn");
    }
    const before = replay.turns.slice(0, turn - 1).flat().length;
    return sse(
      calls.map((call, index) => ({
        type: "tool_use",
        id: `${CALL}${before + index + 1}`,
        name: call.name,
        input: fill(call.input, results),
      })),
      "tool_use",
    );
  };
  return answer;
}

/** An Anthropic client that answers the chat with a scripted reply and never reaches the network. */
export function replayClient(replay: Replay) {
  const { fetch, seen } = watchRequests(replayFetch(replay));
  return { client: new Anthropic({ apiKey: "sk-ant-bench", maxRetries: 0, fetch }), seen };
}
