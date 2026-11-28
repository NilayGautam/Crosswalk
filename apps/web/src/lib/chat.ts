import {
  type Card,
  MATCH_COLOR_COUNT,
  type OutputFile,
  type Plan,
  sameColumns,
} from "@crosswalk/contract";
import type { ChatDone } from "@crosswalk/contract/ai";

type Part = { id: string; status: string };

/**
 * The list as it is now, with the parts the AI added since `base` appended,
 * and the parts it withdrew removed while they are still only proposed.
 * `inner` merges what a part holds that the AI can add to, such as a card's
 * steps, for a part that was there before.
 */
function mergeParts<T extends Part>(
  current: T[],
  base: T[],
  proposed: T[],
  inner: (now: T, before: T | undefined, after: T) => T = (now) => now,
): T[] {
  const known = new Set([...base, ...current].map((part) => part.id));
  const kept = new Map(proposed.map((part) => [part.id, part]));
  const withdrawn = new Set(
    base.filter((part) => part.status === "proposed" && !kept.has(part.id)).map((part) => part.id),
  );
  return [
    ...current
      .filter((part) => !(withdrawn.has(part.id) && part.status === "proposed"))
      .map((part) => {
        const after = kept.get(part.id);
        return after === undefined
          ? part
          : inner(
              part,
              base.find((item) => item.id === part.id),
              after,
            );
      }),
    ...proposed.filter((part) => !known.has(part.id)),
  ];
}

/** The same list when nothing in it changed, so a merge that adds nothing changes nothing. */
function same<T>(next: T[], now: T[]): T[] {
  return next.length === now.length && next.every((item, index) => item === now[index])
    ? now
    : next;
}

/**
 * Applies what the chat proposed to the plan as it is now, which may have
 * changed while the reply was being written.
 *
 * `base` is the plan the chat was sent and `proposed` the plan it answered
 * with. Parts with new ids are added: cards, steps on a card, links, output
 * files, columns on a file, and confidential marks. A part the AI withdrew
 * is removed if it is still only proposed. A step on a card the person has
 * removed is left out with its card; a dataset's card whose steps were all
 * undone is still on the canvas while its dataset is, so it takes the step. A new link on two columns a link of the
 * plan as it is now already joins is left out, and one whose number was
 * taken in the meantime gets the next free one. A file's proposed name and
 * format is taken only while the person has not accepted or rejected the one
 * there was when the chat started. Answers `current` itself when nothing changes.
 */
export function mergeChatPlan(
  current: Plan,
  base: Plan,
  proposed: Plan,
  datasetIds: ReadonlySet<string>,
): Plan {
  // A dataset's card whose last step was undone has no entry, but the card is still there.
  const emptied = base.cards
    .filter(
      (card) =>
        card.origin.kind === "dataset" &&
        datasetIds.has(card.origin.datasetId) &&
        !current.cards.some((now) => now.id === card.id),
    )
    .map((card): Card => ({ ...card, steps: [] }));
  const cards = same(
    mergeParts([...current.cards, ...emptied], base.cards, proposed.cards, (now, before, after) => {
      const steps = same(mergeParts(now.steps, before?.steps ?? [], after.steps), now.steps);
      return steps === now.steps ? now : { ...now, steps };
    }).filter((card) => !emptied.includes(card)),
    current.cards,
  );
  // A dataset's card the chat added a step to is new to the plan, but not to the canvas.
  const links = mergeParts(current.links, base.links, proposed.links).filter(
    (link) =>
      current.links.includes(link) ||
      !current.links.some((now) => now.id !== link.id && sameColumns(now, link)),
  );
  const taken = new Set(current.links.map((link) => link.number));
  const numbered = same(
    links.map((link) => {
      if (current.links.includes(link)) {
        return link;
      }
      if (!taken.has(link.number)) {
        taken.add(link.number);
        return link;
      }
      const number = Math.max(0, ...taken) + 1;
      taken.add(number);
      return { ...link, number, color: (number - 1) % MATCH_COLOR_COUNT };
    }),
    current.links,
  );
  const outputs = same(
    mergeParts(current.outputs, base.outputs, proposed.outputs, (now, before, after) => {
      const columns = same(
        mergeParts(now.columns, before?.columns ?? [], after.columns),
        now.columns,
      );
      const of = (file: OutputFile | undefined) => JSON.stringify(file?.proposedFile ?? null);
      const fresh = of(after) !== of(before) && of(now) === of(before);
      if (columns === now.columns && !fresh) {
        return now;
      }
      const file: OutputFile = { ...now, columns };
      if (fresh) {
        if (after.proposedFile === undefined) {
          delete file.proposedFile;
        } else {
          file.proposedFile = after.proposedFile;
        }
      }
      return file;
    }),
    current.outputs,
  );
  const marks = same(mergeParts(current.marks, base.marks, proposed.marks), current.marks);
  if (
    cards === current.cards &&
    numbered === current.links &&
    outputs === current.outputs &&
    marks === current.marks
  ) {
    return current;
  }
  return { ...current, cards, links: numbered, outputs, marks };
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

const storageKey = (sessionId: string) => `crosswalk.chat-open.${sessionId}`;

/** Whether the chat panel was open on this canvas, in this browser tab. */
export function loadChatOpen(sessionId: string): boolean {
  try {
    return sessionStorage.getItem(storageKey(sessionId)) === "true";
  } catch {
    // Storage that is off starts with the chat folded away.
    return false;
  }
}

export function saveChatOpen(sessionId: string, open: boolean): void {
  try {
    sessionStorage.setItem(storageKey(sessionId), String(open));
  } catch {
    // Without storage the panel stays as it is for as long as the page.
  }
}
