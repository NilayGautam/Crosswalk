import { MATCH_COLOR_COUNT, type Plan, type PlanOutput, sameColumns } from "@crosswalk/contract";
import {
  CHAT_HISTORY_MAX,
  CHAT_TEXT_MAX,
  type ChatDone,
  type ChatTurn,
} from "@crosswalk/contract/ai";
import { reroute } from "./plan-edit";

/** One message of the conversation as the chat panel shows it. */
export interface ChatEntry {
  role: "user" | "assistant";
  text: string;
  /** The model declined to help with the message before it. */
  refused?: boolean;
  /** The reply stopped before it finished: the person stopped it, or it broke off. */
  stopped?: boolean;
  /** How many changes a reply that stopped had proposed by then. They stay dashed on the canvas. */
  proposed?: number;
}

/**
 * The turns sent with a new message: each message that got a full reply, with
 * that reply, newest last. A declined or failed exchange is left out, so the
 * model sees only the conversation that worked.
 */
export function historyFor(entries: ChatEntry[]): ChatTurn[] {
  const turns: ChatTurn[] = [];
  entries.forEach((entry, index) => {
    const reply = entries[index + 1];
    if (
      entry.role === "user" &&
      reply?.role === "assistant" &&
      reply.refused !== true &&
      entry.text.trim() !== "" &&
      reply.text.trim() !== ""
    ) {
      turns.push(
        { role: "user", text: entry.text.slice(0, CHAT_TEXT_MAX) },
        { role: "assistant", text: reply.text.slice(0, CHAT_TEXT_MAX) },
      );
    }
  });
  // The limit is even, so the newest turns are whole exchanges that start with the person.
  return turns.slice(-CHAT_HISTORY_MAX);
}

type Part = { id: string; status: string };

/**
 * The list as it is now, with the parts the AI added since `base` appended,
 * and the parts it withdrew removed while they are still only proposed.
 */
function mergeParts<T extends Part>(current: T[], base: T[], proposed: T[]): T[] {
  const known = new Set([...base, ...current].map((part) => part.id));
  const kept = new Set(proposed.map((part) => part.id));
  const withdrawn = new Set(
    base.filter((part) => part.status === "proposed" && !kept.has(part.id)).map((part) => part.id),
  );
  return [
    ...current.filter((part) => !(withdrawn.has(part.id) && part.status === "proposed")),
    ...proposed.filter((part) => !known.has(part.id)),
  ];
}

/** What the chat can only propose: the file's name and format, the main dataset, and what one row is. */
const PROPOSALS = ["proposedFile", "proposedMainDataset", "proposedRowUnit"] as const;

/**
 * Applies what the chat proposed to the plan as it is now, which may have
 * changed while the reply was being written.
 *
 * `base` is the plan the chat was sent and `proposed` the plan it answered
 * with. Parts with new ids are added, and a part the AI withdrew is removed
 * if it is still only proposed. The file's name and format, the main
 * dataset, and what one row is never come from the chat: only its proposals
 * of them do, each only while the person has not accepted or rejected the one
 * there was when the chat started. A proposed main dataset or row unit is
 * left out once the person has chosen one. A new match on two columns that a
 * match of the plan as it is now already joins is left out. A new match whose
 * number was taken in the meantime gets the next free one. Every column
 * brought from a dataset is then pointed at the match it now comes through.
 * Answers `current` itself when nothing changes.
 */
export function mergeChatPlan(current: Plan, base: Plan, proposed: Plan): Plan {
  // A new match on two columns a match now joins, such as one the person drew
  // while the reply was written, would join the same dataset twice.
  const matches = mergeParts(current.matches, base.matches, proposed.matches).filter(
    (match) =>
      current.matches.includes(match) ||
      !current.matches.some((now) => now.id !== match.id && sameColumns(now, match)),
  );
  const columns = mergeParts(current.output.columns, base.output.columns, proposed.output.columns);
  const rows = mergeParts(current.output.rows, base.output.rows, proposed.output.rows);

  const kept = matches.filter((match) => current.matches.includes(match));
  const taken = new Set(kept.map((match) => match.number));
  const numbered = matches.map((match) => {
    if (kept.includes(match)) {
      return match;
    }
    if (!taken.has(match.number)) {
      taken.add(match.number);
      return match;
    }
    const number = Math.max(0, ...taken) + 1;
    taken.add(number);
    return { ...match, number, color: (number - 1) % MATCH_COLOR_COUNT };
  });

  const {
    proposedFile: _file,
    proposedMainDataset: _main,
    proposedRowUnit: _rowUnit,
    ...settled
  } = current.output;
  const output: PlanOutput = { ...settled, columns, rows };
  let proposalsChanged = false;
  for (const key of PROPOSALS) {
    const of = (from: Plan) => JSON.stringify(from.output[key] ?? null);
    const fresh = of(proposed) !== of(base) && of(current) === of(base);
    const proposal = fresh ? proposed.output[key] : current.output[key];
    if (proposal !== undefined) {
      Object.assign(output, { [key]: proposal });
    }
    proposalsChanged ||= fresh;
  }
  // A proposal for a value the person has chosen meanwhile has nothing left to fill.
  if (output.mainDatasetId !== null && output.proposedMainDataset !== undefined) {
    delete output.proposedMainDataset;
    proposalsChanged = true;
  }
  if (output.rowUnit.trim() !== "" && output.proposedRowUnit !== undefined) {
    delete output.proposedRowUnit;
    proposalsChanged = true;
  }

  const changed =
    proposalsChanged ||
    !sameItems(numbered, current.matches) ||
    !sameItems(columns, current.output.columns) ||
    !sameItems(rows, current.output.rows);
  // Matches added or withdrawn change the route a column is brought across, as on the canvas.
  return changed ? reroute({ ...current, matches: numbered, output }) : current;
}

/** Whether two lists hold the very same items in the same order. */
function sameItems<T>(next: T[], now: T[]): boolean {
  return next.length === now.length && next.every((item, index) => item === now[index]);
}

/** What a chat reply's stream can carry, as packages/contract/src/ai.ts describes it. */
export type ChatEvent =
  | { event: "text"; data: { delta: string } }
  | { event: "plan"; data: { plan: Plan } }
  | { event: "done"; data: ChatDone }
  | { event: "error"; data: { message: string } };

/** Reads a server-sent event stream to its end, handing on each event as it arrives. */
export async function readEvents(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: ChatEvent) => void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const handle = (block: string) => {
    let name = "message";
    const data: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("event:")) {
        name = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        data.push(line.slice(5).replace(/^ /, ""));
      }
    }
    if (data.length > 0 && ["text", "plan", "done", "error"].includes(name)) {
      onEvent({ event: name, data: JSON.parse(data.join("\n")) } as ChatEvent);
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    for (let end = buffer.search(/\r?\n\r?\n/); end >= 0; end = buffer.search(/\r?\n\r?\n/)) {
      handle(buffer.slice(0, end));
      buffer = buffer.slice(end).replace(/^\r?\n\r?\n/, "");
    }
  }
  if (buffer.trim() !== "") {
    handle(buffer);
  }
}

/** What the chat panel keeps for a project while the browser tab is open. */
export interface SavedChat {
  open: boolean;
  entries: ChatEntry[];
}

const storageKey = (projectId: string) => `crosswalk.chat.${projectId}`;

export function loadChat(projectId: string): SavedChat {
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey(projectId)) ?? "null") as SavedChat;
    if (saved !== null && Array.isArray(saved.entries)) {
      return { open: saved.open === true, entries: saved.entries };
    }
  } catch {
    // Storage that is off or holds something else starts the chat fresh.
  }
  return { open: false, entries: [] };
}

export function saveChat(projectId: string, chat: SavedChat): void {
  try {
    sessionStorage.setItem(storageKey(projectId), JSON.stringify(chat));
  } catch {
    // Without storage the conversation lasts as long as the page.
  }
}
