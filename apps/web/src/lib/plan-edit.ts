import {
  type Author,
  type BringSettings,
  type Card,
  type CardColumnRef,
  type DerivedOrigin,
  type FileProposal,
  type Link,
  type MatchRule,
  nextMatchSlot,
  type OutputFile,
  type OutputFormat,
  type PartStatus,
  type Plan,
  type Sort,
  type Step,
  sameColumns,
} from "@crosswalk/contract";

/**
 * Every change the canvas can make to a plan, as a function from one plan to
 * the next. Each leaves its input untouched. The canvas makes confirmed parts
 * by the user; a caller such as the chat passes a proposed origin instead.
 */

export interface Origin {
  status: PartStatus;
  createdBy: Author;
}

export const BY_USER: Origin = { status: "confirmed", createdBy: "user" };

export function newId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`;
}

/** A step as the canvas makes it: everything but who made it. */
export type StepDraft = Step extends infer S
  ? S extends Step
    ? Omit<S, "id" | "status" | "createdBy">
    : never
  : never;

/** The plan with an entry for a dataset's card, which a dataset has before any step is added. */
function withCard(plan: Plan, cardId: string): Plan {
  if (plan.cards.some((card) => card.id === cardId)) {
    return plan;
  }
  const card: Card = {
    id: cardId,
    ...BY_USER,
    name: null,
    origin: { kind: "dataset", datasetId: cardId },
    steps: [],
  };
  return { ...plan, cards: [...plan.cards, card] };
}

function mapCard(plan: Plan, cardId: string, change: (card: Card) => Card): Plan {
  return { ...plan, cards: plan.cards.map((card) => (card.id === cardId ? change(card) : card)) };
}

/** Adds a step at the end of a card's list. */
export function addStep(
  plan: Plan,
  cardId: string,
  draft: StepDraft,
  origin: Origin = BY_USER,
): { plan: Plan; id: string } {
  const id = newId("step");
  const step = { ...draft, id, ...origin } as Step;
  return {
    plan: mapCard(withCard(plan, cardId), cardId, (card) => ({
      ...card,
      steps: [...card.steps, step],
    })),
    id,
  };
}

/** Changes a step's settings, keeping its place, id, and who made it. */
export function updateStep(plan: Plan, cardId: string, stepId: string, draft: StepDraft): Plan {
  return mapCard(plan, cardId, (card) => ({
    ...card,
    steps: card.steps.map((step) =>
      step.id === stepId
        ? ({ ...draft, id: step.id, status: step.status, createdBy: step.createdBy } as Step)
        : step,
    ),
  }));
}

/** Removes a step from a card's list. A dataset's card with no steps left has no entry. */
export function removeStep(plan: Plan, cardId: string, stepId: string): Plan {
  const next = mapCard(plan, cardId, (card) => ({
    ...card,
    steps: card.steps.filter((step) => step.id !== stepId),
  }));
  return {
    ...next,
    cards: next.cards.filter(
      (card) =>
        card.origin.kind !== "dataset" || card.steps.length > 0 || card.status !== "confirmed",
    ),
  };
}

/** Removes a card's last step, which is what undo on a card does. */
export function undoStep(plan: Plan, cardId: string): Plan {
  const last = plan.cards.find((card) => card.id === cardId)?.steps.at(-1);
  return last === undefined ? plan : removeStep(plan, cardId, last.id);
}

/** Brings back, or lets go again, a column a step replaced. */
export function toggleRestore(plan: Plan, cardId: string, stepId: string, columnId: string): Plan {
  return mapCard(plan, cardId, (card) => ({
    ...card,
    steps: card.steps.map((step) => {
      if (step.tool !== "clean" && step.tool !== "bring_over") {
        return step;
      }
      if (step.id !== stepId) {
        return step;
      }
      const restored = step.restored.includes(columnId)
        ? step.restored.filter((id) => id !== columnId)
        : [...step.restored, columnId];
      return { ...step, restored };
    }),
  }));
}

/** The id of a card's last step, where a card made from it now starts. */
export function lastStep(plan: Plan, cardId: string): string | null {
  return plan.cards.find((card) => card.id === cardId)?.steps.at(-1)?.id ?? null;
}

/** Adds a derived card, named as the canvas shows it. */
export function addDerivedCard(
  plan: Plan,
  origin: DerivedOrigin,
  name: string,
  origin_: Origin = BY_USER,
): { plan: Plan; id: string } {
  const id = newId("card");
  const card: Card = { id, ...origin_, name, origin, steps: [] };
  return { plan: { ...plan, cards: [...plan.cards, card] }, id };
}

/** Removes a derived card. Parts that used it stay, and planProblems names them. */
export function removeCard(plan: Plan, cardId: string): Plan {
  return { ...plan, cards: plan.cards.filter((card) => card.id !== cardId) };
}

export function renameCard(plan: Plan, cardId: string, name: string): Plan {
  return mapCard(plan, cardId, (card) => ({ ...card, name }));
}

/**
 * Adds a link between two columns of different cards, exact by default, with
 * the next free number and colour. Joining the same two columns again gives
 * back the link they already have.
 */
export function addLink(
  plan: Plan,
  left: CardColumnRef,
  right: CardColumnRef,
  rule: MatchRule,
  origin: Origin = BY_USER,
): { plan: Plan; id: string | null } {
  if (left.cardId === right.cardId) {
    return { plan, id: null };
  }
  const existing = plan.links.find((link) => sameColumns(link, { left, right }));
  if (existing !== undefined) {
    return { plan, id: existing.id };
  }
  const link: Link = {
    id: newId("link"),
    ...origin,
    ...nextMatchSlot(plan),
    left,
    right,
    rule,
    note: "",
  };
  return { plan: { ...plan, links: [...plan.links, link] }, id: link.id };
}

export function updateLink(
  plan: Plan,
  id: string,
  change: Partial<Pick<Link, "rule" | "note">>,
): Plan {
  return {
    ...plan,
    links: plan.links.map((link) => (link.id === id ? { ...link, ...change } : link)),
  };
}

export function removeLink(plan: Plan, id: string): Plan {
  return { ...plan, links: plan.links.filter((link) => link.id !== id) };
}

/** What the Bring over dialog asks for. */
export interface BringChoice {
  near: string;
  far: string;
  columns: string[];
  pairing: BringSettings["pairing"];
  multiple: BringSettings["multiple"];
  /** Only when every partner is kept: a new card beside the near card, or the near card grown in place. */
  allRows: "new_card" | "in_place";
}

/**
 * Adds a Bring over: a step on the near card, or, keeping every partner as a
 * new card, a derived card beside it. A pairing by its own rule takes the
 * next free number and colour; one through a link wears the link's.
 */
export function addBringOver(
  plan: Plan,
  choice: BringChoice,
  nearName: string,
  farName: string,
  origin: Origin = BY_USER,
): { plan: Plan; cardId: string; stepId: string | null; columnIds: string[] } {
  const link =
    choice.pairing.kind === "link"
      ? plan.links.find((item) => item.id === (choice.pairing as { linkId: string }).linkId)
      : undefined;
  const slot =
    link === undefined ? nextMatchSlot(plan) : { number: link.number, color: link.color };
  const settings: BringSettings = {
    far: choice.far,
    columns: choice.columns,
    pairing: choice.pairing,
    multiple: choice.multiple,
    ...slot,
  };
  const ids = (prefix: string) =>
    choice.multiple === "count"
      ? [`${prefix}:count`]
      : choice.columns.map((_, index) => `${prefix}:${index}`);
  if (choice.multiple === "all" && choice.allRows === "new_card") {
    const made = addDerivedCard(
      plan,
      {
        kind: "bring_over",
        from: { cardId: choice.near, afterStep: lastStep(plan, choice.near) },
        ...settings,
        restored: [],
      },
      `${nearName} with ${farName}`,
      origin,
    );
    return { plan: made.plan, cardId: made.id, stepId: null, columnIds: ids(made.id) };
  }
  const made = addStep(
    plan,
    choice.near,
    { tool: "bring_over", ...settings, restored: [] },
    origin,
  );
  return { plan: made.plan, cardId: choice.near, stepId: made.id, columnIds: ids(made.id) };
}

/** A file name no file of the plan has, ignoring case. */
export function freeFileName(plan: Plan, wanted = "output"): string {
  const taken = new Set(plan.outputs.map((file) => file.fileName.trim().toLowerCase()));
  if (!taken.has(wanted.toLowerCase())) {
    return wanted;
  }
  for (let number = 2; ; number += 1) {
    if (!taken.has(`${wanted} ${number}`.toLowerCase())) {
      return `${wanted} ${number}`;
    }
  }
}

/** Adds an empty output file, which the first column put on it ties to a card. */
export function addOutputFile(
  plan: Plan,
  origin: Origin = BY_USER,
  fileName = freeFileName(plan),
  format: OutputFormat = "csv",
): { plan: Plan; id: string } {
  const file: OutputFile = {
    id: newId("file"),
    ...origin,
    fileName,
    format,
    cardId: null,
    columns: [],
    order: [],
  };
  return { plan: { ...plan, outputs: [...plan.outputs, file] }, id: file.id };
}

function mapFile(plan: Plan, fileId: string, change: (file: OutputFile) => OutputFile): Plan {
  return {
    ...plan,
    outputs: plan.outputs.map((file) => (file.id === fileId ? change(file) : file)),
  };
}

/**
 * Puts columns of a card on a file. The first column sets the file's card; a
 * column of another card is not put on it, and `needsBringOver` says so, since
 * the Bring over dialog must ask how its rows pair. A column the file has
 * already is not added again.
 */
export function addOutputColumns(
  plan: Plan,
  fileId: string,
  cardId: string,
  columnIds: string[],
  origin: Origin = BY_USER,
): { plan: Plan; added: number; needsBringOver: boolean } {
  const file = plan.outputs.find((item) => item.id === fileId);
  if (file === undefined) {
    return { plan, added: 0, needsBringOver: false };
  }
  if (file.cardId !== null && file.cardId !== cardId && file.columns.length > 0) {
    return { plan, added: 0, needsBringOver: true };
  }
  const have = new Set(file.columns.map((column) => column.columnId));
  const fresh = columnIds.filter((id) => !have.has(id));
  return {
    plan: mapFile(plan, fileId, (item) => ({
      ...item,
      cardId,
      columns: [
        ...(item.cardId === cardId ? item.columns : []),
        ...fresh.map((columnId) => ({ id: newId("col"), ...origin, columnId, name: null })),
      ],
    })),
    added: fresh.length,
    needsBringOver: false,
  };
}

export function removeOutputColumn(plan: Plan, fileId: string, id: string): Plan {
  return mapFile(plan, fileId, (file) => {
    const columns = file.columns.filter((column) => column.id !== id);
    const removed = file.columns.find((column) => column.id === id);
    return {
      ...file,
      columns,
      order: file.order.filter((sort) => sort.columnId !== removed?.columnId),
      cardId: columns.length === 0 ? null : file.cardId,
    };
  });
}

export function moveOutputColumn(plan: Plan, fileId: string, id: string, delta: -1 | 1): Plan {
  return mapFile(plan, fileId, (file) => {
    const index = file.columns.findIndex((column) => column.id === id);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= file.columns.length) {
      return file;
    }
    const columns = [...file.columns];
    const [moved] = columns.splice(index, 1);
    if (moved !== undefined) {
      columns.splice(target, 0, moved);
    }
    return { ...file, columns };
  });
}

/** Names a column for this file only, or gives it back the card's name with null. */
export function renameOutputColumn(
  plan: Plan,
  fileId: string,
  id: string,
  name: string | null,
): Plan {
  return mapFile(plan, fileId, (file) => ({
    ...file,
    columns: file.columns.map((column) => (column.id === id ? { ...column, name } : column)),
  }));
}

export function setFile(
  plan: Plan,
  fileId: string,
  change: Partial<Pick<OutputFile, "fileName" | "format">>,
): Plan {
  return mapFile(plan, fileId, (file) => ({ ...file, ...change }));
}

export function setOrder(plan: Plan, fileId: string, order: Sort[]): Plan {
  return mapFile(plan, fileId, (file) => ({ ...file, order }));
}

export function removeOutputFile(plan: Plan, fileId: string): Plan {
  return { ...plan, outputs: plan.outputs.filter((file) => file.id !== fileId) };
}

/** Marks a card, or one of its columns, confidential, or takes the mark off again. */
export function toggleMark(plan: Plan, cardId: string, columnId: string | null): Plan {
  const existing = plan.marks.find((mark) => mark.cardId === cardId && mark.columnId === columnId);
  if (existing !== undefined) {
    return { ...plan, marks: plan.marks.filter((mark) => mark !== existing) };
  }
  return {
    ...plan,
    marks: [...plan.marks, { id: newId("mark"), ...BY_USER, cardId, columnId }],
  };
}

/** Every part a proposal can be, found by its id wherever it sits. */
function mapParts(plan: Plan, id: string, keep: boolean): Plan {
  const settle = <T extends { id: string; status: PartStatus }>(items: T[]): T[] =>
    keep
      ? items.map((item) => (item.id === id ? { ...item, status: "confirmed" } : item))
      : items.filter((item) => item.id !== id || item.status !== "proposed");
  const cards = settle(plan.cards).map((card) => ({ ...card, steps: settle(card.steps) }));
  return {
    ...plan,
    cards: cards.filter(
      (card) =>
        card.origin.kind !== "dataset" || card.steps.length > 0 || card.status !== "confirmed",
    ),
    links: settle(plan.links),
    outputs: settle(plan.outputs).map((file) => ({ ...file, columns: settle(file.columns) })),
    marks: settle(plan.marks),
  };
}

/** Accepts a proposed part: it becomes confirmed, as if the user had made it. */
export function acceptPart(plan: Plan, id: string): Plan {
  return mapParts(plan, id, true);
}

/** Rejects a proposed part: it is removed. A confirmed part is never removed this way. */
export function rejectPart(plan: Plan, id: string): Plan {
  return mapParts(plan, id, false);
}

/** Takes a proposed file name and format. */
export function acceptFile(plan: Plan, fileId: string): Plan {
  return mapFile(plan, fileId, (file) => {
    const { proposedFile, ...rest } = file;
    return proposedFile === undefined
      ? file
      : { ...rest, fileName: proposedFile.fileName, format: proposedFile.format };
  });
}

export function rejectFile(plan: Plan, fileId: string): Plan {
  return mapFile(plan, fileId, (file) => {
    const { proposedFile: _proposal, ...rest } = file;
    return rest;
  });
}

/** Proposes a file name and format, as the chat does. */
export function proposeFile(plan: Plan, fileId: string, proposal: FileProposal): Plan {
  return mapFile(plan, fileId, (file) => ({ ...file, proposedFile: proposal }));
}
