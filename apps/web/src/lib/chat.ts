import {
  type BringSettings,
  bringOvers,
  type Card,
  MATCH_COLOR_COUNT,
  type OutputFile,
  type Plan,
  sameColumns,
  startsOf,
} from "@crosswalk/contract";
import type { ChatDone } from "@crosswalk/contract/ai";

type Part = { id: string; status: string };

/** How a list of parts merges: see `mergeParts`. */
interface Merge<T> {
  /** Merges what a part holds that the AI can add to, such as a card's steps, for a part that was there before. */
  inner?: (now: T, before: T | undefined, after: T) => T;
  /** A part new to the plan as the AI may add it, or null when it adds nothing of the AI's. */
  fresh?: (part: T) => T | null;
  /** True when the person has built on a part as it is now, so it stays even if the AI withdrew it. */
  builtOn?: (now: T) => boolean;
}

/**
 * The list as it is now, with the proposals the AI added since `base`
 * appended, and the parts it withdrew removed while they are still only
 * proposed and nothing the person made rests on them.
 */
function mergeParts<T extends Part>(
  current: T[],
  base: T[],
  proposed: T[],
  {
    inner = (now) => now,
    fresh = (part) => (part.status === "proposed" ? part : null),
    builtOn = () => false,
  }: Merge<T> = {},
): T[] {
  const known = new Set([...base, ...current].map((part) => part.id));
  const kept = new Map(proposed.map((part) => [part.id, part]));
  const withdrawn = new Set(
    base.filter((part) => part.status === "proposed" && !kept.has(part.id)).map((part) => part.id),
  );
  return [
    ...current
      .filter((part) => !(withdrawn.has(part.id) && part.status === "proposed" && !builtOn(part)))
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
    ...proposed.flatMap((part) => {
      const added = known.has(part.id) ? null : fresh(part);
      return added === null ? [] : [added];
    }),
  ];
}

/** True when a part the person made or accepted, other than the card itself, refers to the card. */
function referredTo(plan: Plan, cardId: string): boolean {
  const made = (part: Part) => part.status !== "proposed";
  return (
    plan.cards.some(
      (card) =>
        card.id !== cardId &&
        ((made(card) &&
          (startsOf(card.origin).some((start) => start.cardId === cardId) ||
            (card.origin.kind === "bring_over" && card.origin.far === cardId))) ||
          card.steps.some(
            (step) => made(step) && step.tool === "bring_over" && step.far === cardId,
          )),
    ) ||
    plan.links.some(
      (link) => made(link) && (link.left.cardId === cardId || link.right.cardId === cardId),
    ) ||
    plan.outputs.some(
      (file) => file.cardId === cardId && (made(file) || file.columns.some(made)),
    ) ||
    plan.marks.some((mark) => made(mark) && mark.cardId === cardId)
  );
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
  const mergedCards = same(
    mergeParts([...current.cards, ...emptied], base.cards, proposed.cards, {
      inner: (now, before, after) => {
        const steps = same(mergeParts(now.steps, before?.steps ?? [], after.steps), now.steps);
        return steps === now.steps ? now : { ...now, steps };
      },
      // A dataset's card new to the plan holds what the AI put on it, and nothing else.
      fresh: (card) => {
        if (card.status === "proposed") {
          return card;
        }
        const steps = card.steps.filter((step) => step.status === "proposed");
        return card.origin.kind === "dataset" &&
          datasetIds.has(card.origin.datasetId) &&
          steps.length > 0
          ? { ...card, steps }
          : null;
      },
      builtOn: (card) =>
        card.steps.some((step) => step.status !== "proposed") || referredTo(current, card.id),
    }).filter((card) => !emptied.includes(card)),
    current.cards,
  );
  // A dataset's card the chat added a step to is new to the plan, but not to the canvas.
  // A new link on columns a current link already joins is dropped; what paired through it follows the current one.
  const droppedFor = new Map<string, string>();
  const links = mergeParts(current.links, base.links, proposed.links).filter((link) => {
    if (current.links.includes(link)) {
      return true;
    }
    const twin = current.links.find((now) => now.id !== link.id && sameColumns(now, link));
    if (twin !== undefined) {
      droppedFor.set(link.id, twin.id);
    }
    return twin === undefined;
  });
  // Links and Bring overs that pair by their own rule share one sequence of numbers.
  const taken = new Set([...current.links, ...bringOvers(current)].map((item) => item.number));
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
  const known = new Set(bringOvers(current).map((bring) => bring.id));
  const settle = <T extends BringSettings>(bring: T): T => {
    if (bring.pairing.kind === "link") {
      const now = droppedFor.get(bring.pairing.linkId);
      return now === undefined ? bring : { ...bring, pairing: { kind: "link", linkId: now } };
    }
    if (!taken.has(bring.number)) {
      taken.add(bring.number);
      return bring;
    }
    const number = Math.max(0, ...taken) + 1;
    taken.add(number);
    return { ...bring, number, color: (number - 1) % MATCH_COLOR_COUNT };
  };
  const cards = same(
    mergedCards.map((card): Card => {
      const origin =
        card.origin.kind === "bring_over" && !known.has(card.id)
          ? settle(card.origin)
          : card.origin;
      const steps = card.steps.map((step) =>
        step.tool === "bring_over" && !known.has(step.id) ? settle(step) : step,
      );
      const stepsSame = steps.every((step, index) => step === card.steps[index]);
      return origin === card.origin && stepsSame
        ? card
        : { ...card, origin, ...(stepsSame ? {} : { steps }) };
    }),
    mergedCards,
  );
  const outputs = same(
    mergeParts(current.outputs, base.outputs, proposed.outputs, {
      builtOn: (file) => file.columns.some((column) => column.status !== "proposed"),
      inner: (now, before, after) => {
        const of = (file: OutputFile | undefined) => JSON.stringify(file?.proposedFile ?? null);
        const fresh = of(after) !== of(before) && of(now) === of(before);
        // The chat's columns belong to the card it made the file from, which it may have set
        // on a file that had none. A file the person pointed elsewhere meanwhile keeps their card and takes none of them.
        const chosen = after.cardId !== (before?.cardId ?? null);
        const moved = now.cardId !== null && now.cardId !== before?.cardId;
        const columns = moved
          ? now.columns
          : same(mergeParts(now.columns, before?.columns ?? [], after.columns), now.columns);
        const cardId = chosen && !moved ? after.cardId : now.cardId;
        if (columns === now.columns && cardId === now.cardId && !fresh) {
          return now;
        }
        const file: OutputFile = { ...now, columns, cardId };
        if (fresh) {
          if (after.proposedFile === undefined) {
            delete file.proposedFile;
          } else {
            file.proposedFile = after.proposedFile;
          }
        }
        return file;
      },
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
