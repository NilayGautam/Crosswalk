import type Anthropic from "@anthropic-ai/sdk";
import {
  type Card,
  type Link,
  MATCH_WRITER_VERSION,
  type MatchAudience,
  type Plan,
  PlanReader,
  resolveColumn,
  startsOf,
  type WrittenMatch,
  writtenMatchSchema,
} from "@crosswalk/contract";
import { CHAT_MODEL } from "./chat";
import type { ChatDataset } from "./plan-editor";

/** The model that writes a matcher's instructions: the chat's, on the same key. */
export const WRITER_MODEL = CHAT_MODEL;
const MAX_TOKENS = 8000;

/** A column the instructions are written about: its name and what its values look like, never a value. */
export interface WriterColumn {
  /** Which side of the link it is on, and what it is for. */
  role: "near name" | "far name" | "near identifier" | "far identifier";
  card: string;
  name: string;
  type: string | null;
  looksLike: string | null;
}

export interface WriterRequest {
  client: Anthropic;
  note: string;
  audience: MatchAudience;
  columns: WriterColumn[];
  signal?: AbortSignal;
}

/** Why no instructions were written, in a sentence for the person. */
export class WriterFailed extends Error {}

const WHAT_MATCHER_DOES = `Crosswalk matches the names in one file to the names in another. For each name, it finds the closest names in the other file and asks an AI matcher which one, if any, is the same entity, with the identifiers beside each name as evidence. The person who set up the match wrote a note about what makes it tricky. You turn that note into the part of the matcher's instructions that defines "the same".`;

const AUDIENCES: Record<MatchAudience, string> = {
  system1: `The matcher is a System 1 model: a small, fast model that answers in one pass and does not reason step by step. It follows short, concrete, literal rules and drifts on long or abstract ones. Write for it: plain words, a single clear test for "the same", at most three short exceptions, no nested conditions, and concrete kinds of difference ("a different strength", "a parent company") rather than principles. Put the most important rule first.`,
  smarter: `The matcher is a smarter model that reasons before it answers and handles nuance. Write for it: state the principle behind "the same" and the reasoning to use at the edges, include the exceptions and how to weigh them against the identifiers, and say when to prefer none. It can follow a fuller definition than a small model, so be complete but not padded.`,
};

const RULES = `Rules:
- Use only what the note says. Add no fact, name, or example from the columns or from your own knowledge of any dataset, and write no example names.
- Do not restate how the question is laid out, how identifiers count as evidence, or how the answer is given. Crosswalk's own fixed instructions say that. Write only the definition.
- Never tell the matcher to choose something that is not a candidate, or to answer outside the candidates and none. Crosswalk enforces that.
- If the note is thin, write the shortest definition it supports and leave the fields it does not support empty or minimal. Do not invent rules.
- Write in the second person to the matcher, in plain sentences.`;

const SCHEMA = {
  type: "object",
  properties: {
    sameWhen: {
      type: "string",
      description:
        "One or two sentences, at most 400 characters, saying when two names are the same entity, starting with 'Two names are the same entity when'.",
    },
    notSame: {
      type: "array",
      description:
        "Up to five short kinds of pair that are not the same, each at most 200 characters, taken from the note. Empty when the note names none.",
      items: { type: "string" },
    },
    identifiers: {
      type: "string",
      description:
        "At most 400 characters on how identifiers should count here, only if the note says so. Empty otherwise.",
    },
    unsure: {
      type: "string",
      description:
        "At most 300 characters on when to choose none because the names do not show enough. Empty if the note does not say.",
    },
  },
  required: ["sameWhen", "notSame", "identifiers", "unsure"],
  additionalProperties: false,
} as const;

/** The writer's instructions for one audience. Versioned by MATCH_WRITER_VERSION. */
export function writerSystem(audience: MatchAudience): string {
  return `${WHAT_MATCHER_DOES}\n\n${AUDIENCES[audience]}\n\n${RULES}`;
}

function describe(columns: readonly WriterColumn[]): string {
  return columns
    .map((column) => {
      const kind = column.type === null ? "" : `, ${column.type}`;
      const shape = column.looksLike === null ? "" : `, values look like: ${column.looksLike}`;
      return `- ${column.role}: "${column.name}" on the card "${column.card}"${kind}${shape}`;
    })
    .join("\n");
}

const clip = (text: string, max: number) => text.trim().slice(0, max);

/** Asks the writing model for instructions from the note, for one audience. Nothing is saved here. */
export async function writeInstructions(request: WriterRequest): Promise<WrittenMatch> {
  const user = `<note>\n${request.note}\n</note>\n\n<columns>\n${describe(request.columns)}\n</columns>`;
  let message: Anthropic.Beta.BetaMessage;
  try {
    message = await request.client.beta.messages.create(
      {
        model: WRITER_MODEL,
        max_tokens: MAX_TOKENS,
        system: writerSystem(request.audience),
        output_config: { effort: "high", format: { type: "json_schema", schema: SCHEMA } },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        messages: [{ role: "user", content: user }],
      },
      { signal: request.signal ?? null },
    );
  } catch (error) {
    throw new WriterFailed(
      "Anthropic could not write the instructions. Try again, or run with your note as written.",
      { cause: error },
    );
  }
  if (message.stop_reason === "refusal") {
    throw new WriterFailed(
      "Claude declined to write instructions from this note. Your note will be sent as written.",
    );
  }
  const text = message.content.find((block) => block.type === "text");
  let raw: unknown;
  try {
    raw = text?.type === "text" ? JSON.parse(text.text) : null;
  } catch {
    raw = null;
  }
  const fields = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null;
  if (
    fields === null ||
    typeof fields.sameWhen !== "string" ||
    fields.sameWhen.trim() === "" ||
    !Array.isArray(fields.notSame)
  ) {
    throw new WriterFailed(
      "Claude's answer could not be read as instructions. Try again, or run with your note as written.",
    );
  }
  // The model is asked to stay under the limits, but a long answer is cut, not refused.
  return writtenMatchSchema.parse({
    writerVersion: MATCH_WRITER_VERSION,
    model: WRITER_MODEL,
    audience: request.audience,
    note: request.note,
    sameWhen: clip(fields.sameWhen, 400),
    notSame: fields.notSame
      .filter((item): item is string => typeof item === "string" && item.trim() !== "")
      .slice(0, 5)
      .map((item) => clip(item, 200)),
    identifiers: typeof fields.identifiers === "string" ? clip(fields.identifiers, 400) : "",
    unsure: typeof fields.unsure === "string" ? clip(fields.unsure, 300) : "",
  });
}

/**
 * The columns a link's instructions are written about: its two name columns
 * and the identifiers that confirm a match, by name, type, and the shape of
 * their values. Confidential columns are left out whole.
 */
export function linkColumns(plan: Plan, link: Link, datasets: ChatDataset[]): WriterColumn[] {
  const byId = new Map(datasets.map((dataset) => [dataset.id, dataset]));
  const reader = new PlanReader(
    plan,
    datasets.map((dataset) => ({
      id: dataset.id,
      name: dataset.name,
      columns: dataset.columns.map((column) => column.name),
      confidential: dataset.confidential,
    })),
  );
  const rootOf = (cardId: string): ChatDataset | undefined => {
    const seen = new Set<string>();
    let id: string | undefined = cardId;
    while (id !== undefined && !seen.has(id)) {
      seen.add(id);
      const origin: Card["origin"] | undefined = reader.card(id)?.card.origin;
      if (origin === undefined) {
        return undefined;
      }
      if (origin.kind === "dataset") {
        return byId.get(origin.datasetId);
      }
      id = startsOf(origin)[0]?.cardId;
    }
    return undefined;
  };
  const describe = (
    cardId: string,
    columnId: string,
    role: WriterColumn["role"],
  ): WriterColumn[] => {
    const column = resolveColumn(reader.final(cardId), columnId);
    if (column === undefined || column.confidential) {
      return [];
    }
    const profile = rootOf(cardId)?.columns.find((item) => item.name === column.name);
    return [
      {
        role,
        card: reader.name(cardId),
        name: column.name,
        type: profile?.type ?? null,
        looksLike: profile?.shape ?? null,
      },
    ];
  };
  const match = link.rule.nameMatch;
  return [
    ...describe(link.left.cardId, link.left.columnId, "near name"),
    ...describe(link.right.cardId, link.right.columnId, "far name"),
    ...(match?.identifiers ?? []).flatMap((pair) => [
      ...describe(link.left.cardId, pair.left, "near identifier"),
      ...describe(link.right.cardId, pair.right, "far identifier"),
    ]),
  ];
}
