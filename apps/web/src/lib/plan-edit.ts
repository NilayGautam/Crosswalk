import {
  type Author,
  type BringSettings,
  bracketed,
  bringOvers,
  type Card,
  type CardColumnRef,
  type DerivedOrigin,
  type FileProposal,
  type Link,
  liveColumns,
  type MatchRule,
  nextMatchSlot,
  type OutputFile,
  type OutputFormat,
  type PartStatus,
  type Plan,
  type PlanDataset,
  PlanReader,
  resolveColumn,
  rewriteReferences,
  type Sort,
  type Start,
  type Step,
  sameColumns,
  startsOf,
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

/**
 * The plan without the links and marks on a card or step that is gone, or on
 * a column one of them made, since nothing on the canvas would show them.
 */
function withoutDependents(plan: Plan, gone: ReadonlySet<string>): Plan {
  const made = (columnId: string | null) =>
    columnId !== null &&
    (gone.has(columnId) || [...gone].some((id) => columnId.startsWith(`${id}:`)));
  const lost = (ref: CardColumnRef) => gone.has(ref.cardId) || made(ref.columnId);
  return {
    ...plan,
    links: plan.links.filter((link) => !lost(link.left) && !lost(link.right)),
    marks: plan.marks.filter((mark) => !gone.has(mark.cardId) && !made(mark.columnId)),
  };
}

/** A dataset's card with no steps left has no entry. */
function withoutEmptyCards(cards: Card[]): Card[] {
  return cards.filter(
    (card) =>
      card.origin.kind !== "dataset" || card.steps.length > 0 || card.status !== "confirmed",
  );
}

/** Removes a step from a card's list, with the links and marks on the columns it made. */
export function removeStep(plan: Plan, cardId: string, stepId: string): Plan {
  const next = mapCard(plan, cardId, (card) => ({
    ...card,
    steps: card.steps.filter((step) => step.id !== stepId),
  }));
  return withoutDependents({ ...next, cards: withoutEmptyCards(next.cards) }, new Set([stepId]));
}

/** Removes a card's last step, which is what undo on a card does. */
export function undoStep(plan: Plan, cardId: string): Plan {
  const last = plan.cards.find((card) => card.id === cardId)?.steps.at(-1);
  return last === undefined ? plan : removeStep(plan, cardId, last.id);
}

/**
 * Brings back, or lets go again, a column that a step, or the Bring over that
 * made the card, replaced. Its new column may be named apart from it then, so
 * each formula after it that names the new column is rewritten to keep using it.
 */
export function toggleRestore(
  plan: Plan,
  datasets: readonly PlanDataset[],
  cardId: string,
  madeBy: string,
  columnId: string,
): Plan {
  const flip = (restored: string[]) =>
    restored.includes(columnId)
      ? restored.filter((id) => id !== columnId)
      : [...restored, columnId];
  const next = mapCard(plan, cardId, (card) => {
    if (card.id === madeBy) {
      return card.origin.kind === "bring_over"
        ? { ...card, origin: { ...card.origin, restored: flip(card.origin.restored) } }
        : card;
    }
    return {
      ...card,
      steps: card.steps.map((step) =>
        step.id === madeBy && (step.tool === "clean" || step.tool === "bring_over")
          ? { ...step, restored: flip(step.restored) }
          : step,
      ),
    };
  });
  if (next === plan) {
    return plan;
  }
  return keepFormulasOn(plan, next, datasets, cardId, madeBy);
}

function nameKey(name: string): string {
  return name.trim().toLowerCase();
}

/** `next` with every formula that read a column `madeBy` made in `before` naming it as it is now called. */
function keepFormulasOn(
  before: Plan,
  next: Plan,
  datasets: readonly PlanDataset[],
  cardId: string,
  madeBy: string,
): Plan {
  const card = next.cards.find((item) => item.id === cardId);
  if (card === undefined) {
    return next;
  }
  const first = card.id === madeBy ? 0 : card.steps.findIndex((step) => step.id === madeBy) + 1;
  const madeNames = (plan: Plan) =>
    new Map(
      new PlanReader(plan, datasets)
        .at(cardId, first)
        .columns.filter((column) => column.madeBy === madeBy && column.replacedBy === null)
        .map((column) => [column.id, column.name]),
    );
  const was = madeNames(before);
  const renames = new Map<string, string>();
  for (const [id, name] of madeNames(next)) {
    const old = was.get(id);
    if (old !== undefined && nameKey(old) !== nameKey(name)) {
      renames.set(nameKey(old), name);
    }
  }
  if (renames.size === 0) {
    return next;
  }
  // The card's steps from `first` on, every card made from it after that point, and every
  // card that brings columns over from a card that sees them, see the new names; a Stack
  // does not, since it pairs columns by the names they had before the Restore.
  const beforeReader = new PlanReader(before, datasets);
  const nextReader = new PlanReader(next, datasets);
  const renamedAt = (id: string, index: number) => {
    const was = new Map(
      liveColumns(beforeReader.at(id, index)).map((column) => [column.id, column.name]),
    );
    const found = new Map<string, string>();
    for (const column of liveColumns(nextReader.at(id, index))) {
      const old = was.get(column.id);
      if (old !== undefined && nameKey(old) !== nameKey(column.name)) {
        found.set(nameKey(old), column.name);
      }
    }
    return found;
  };
  const reach = new Map([[cardId, first]]);
  const cardRenames = new Map([[cardId, renames]]);
  const touch = (id: string, index: number, found: Map<string, string>) => {
    const known = cardRenames.get(id) ?? new Map<string, string>();
    const merged = new Map([...known, ...found]);
    const at = Math.min(index, reach.get(id) ?? Number.POSITIVE_INFINITY);
    if (merged.size === known.size && at === reach.get(id)) {
      return false;
    }
    cardRenames.set(id, merged);
    reach.set(id, at);
    return true;
  };
  for (let grew = true; grew; ) {
    grew = false;
    for (const other of next.cards) {
      if (other.origin.kind === "stack" || other.id === cardId) {
        continue;
      }
      const points = [
        ...(startsOf(other.origin).some((start) => reach.has(start.cardId)) ||
        (other.origin.kind === "bring_over" && reach.has(other.origin.far))
          ? [0]
          : []),
        ...other.steps.flatMap((step, index) =>
          step.tool === "bring_over" && reach.has(step.far) ? [index + 1] : [],
        ),
      ];
      for (const point of points) {
        const found = renamedAt(other.id, point);
        if (found.size > 0 && touch(other.id, point, found)) {
          grew = true;
        }
      }
    }
  }
  const rewrite = (expression: string, name: string, renamed_: Map<string, string>) =>
    rewriteReferences(expression, (named, column) => {
      const renamed = renamed_.get(nameKey(column));
      if (renamed === undefined || (named !== null && named !== name)) {
        return null;
      }
      return named === null ? bracketed(renamed) : `${bracketed(named)}.${bracketed(renamed)}`;
    });
  return {
    ...next,
    cards: next.cards.map((item) => {
      const from = reach.get(item.id);
      if (from === undefined) {
        return item;
      }
      const name = nextReader.name(item.id);
      const found = cardRenames.get(item.id) ?? new Map<string, string>();
      return {
        ...item,
        steps: item.steps.map((step, index) => {
          if (index < from) {
            return step;
          }
          if (step.tool === "formula") {
            return { ...step, expression: rewrite(step.expression, name, found) };
          }
          if (step.tool === "keep" && step.rule.kind === "where") {
            return {
              ...step,
              rule: { ...step.rule, expression: rewrite(step.rule.expression, name, found) },
            };
          }
          return step;
        }),
      };
    }),
  };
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

/**
 * Removes a derived card, with the links and marks on it. Other parts that
 * used it stay, and planProblems names them.
 */
export function removeCard(plan: Plan, cardId: string): Plan {
  return withoutDependents(
    { ...plan, cards: plan.cards.filter((card) => card.id !== cardId) },
    new Set([cardId]),
  );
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
  change: Partial<Pick<Link, "rule" | "note" | "several">>,
): Plan {
  return {
    ...plan,
    links: plan.links.map((link) => (link.id === id ? { ...link, ...change } : link)),
  };
}

/**
 * Answers what comes over when a row of the link's left card has several
 * partners, and moves every Bring over onto the left card through the link to
 * that answer, so the two never disagree. A Bring over that counts or keeps
 * every partner has a different shape and keeps its own choice.
 */
export function setLinkSeveral(plan: Plan, linkId: string, several: "first" | "list"): Plan {
  const link = plan.links.find((item) => item.id === linkId);
  if (link === undefined) {
    return plan;
  }
  const follows = (step: Step) =>
    step.tool === "bring_over" &&
    step.pairing.kind === "link" &&
    step.pairing.linkId === linkId &&
    (step.multiple === "first" || step.multiple === "list");
  return {
    ...updateLink(plan, linkId, { several }),
    cards: plan.cards.map((card) =>
      card.id === link.left.cardId && card.steps.some(follows)
        ? {
            ...card,
            steps: card.steps.map((step) =>
              step.tool === "bring_over" && follows(step) ? { ...step, multiple: several } : step,
            ),
          }
        : card,
    ),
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
        multiple: "all",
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
 * the Bring over dialog must ask how its rows pair, unless `joinBringOver`
 * can add it to a Bring over the file's card already has. A column the file has
 * already, under any of the ids that name it now, is not added again.
 */
export function addOutputColumns(
  plan: Plan,
  datasets: readonly PlanDataset[],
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
  const state = new PlanReader(plan, datasets).final(cardId);
  const resolved = (columnId: string) => resolveColumn(state, columnId)?.id ?? columnId;
  const have = new Set(
    (file.cardId === cardId ? file.columns : []).map((column) => resolved(column.columnId)),
  );
  const fresh = columnIds.filter((id) => {
    const at = resolved(id);
    if (have.has(at)) {
      return false;
    }
    have.add(at);
    return true;
  });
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

/**
 * A Bring over asked for by putting a column of another card on a file, as
 * addBringOver makes it, with the brought columns put on the file. One that
 * makes a new card moves the file onto that card, which carries the file's
 * columns under the ids they resolve to now.
 */
export function bringOverOntoFile(
  plan: Plan,
  datasets: readonly PlanDataset[],
  fileId: string,
  choice: BringChoice,
  nearName: string,
  farName: string,
): ReturnType<typeof addBringOver> {
  const made = addBringOver(plan, choice, nearName, farName);
  const file = made.plan.outputs.find((item) => item.id === fileId);
  let next = made.plan;
  if (file !== undefined && made.stepId === null && file.cardId === choice.near) {
    const state = new PlanReader(plan, datasets).final(choice.near);
    const resolved = (columnId: string) => resolveColumn(state, columnId)?.id ?? columnId;
    next = mapFile(next, fileId, (item) => ({
      ...item,
      cardId: made.cardId,
      columns: item.columns.map((column) => ({ ...column, columnId: resolved(column.columnId) })),
      order: item.order.map((sort) => ({ ...sort, columnId: resolved(sort.columnId) })),
    }));
  }
  return {
    ...made,
    plan: addOutputColumns(next, datasets, fileId, made.cardId, made.columnIds).plan,
  };
}

/**
 * Puts columns of another card on a file by growing the one accepted Bring
 * over from that card that the file's card already has, a step on it or the
 * Bring over that made it, so the dialog is not asked again. Null when the
 * dialog must ask: no such Bring over or more than one (a counting one is not counted), one that runs only online (`onlineOnly`, by id), a column the Bring over
 * does not bring whose name the file's card has from the state the Bring over
 * runs on through its last step or any card made from it after the Bring over
 * has, or a column that is not on the far card. All or none of the columns join. A column the Bring
 * over already brings, under any id that names it now, is put back on the file.
 */
export function joinBringOver(
  plan: Plan,
  datasets: readonly PlanDataset[],
  fileId: string,
  cardId: string,
  columnIds: string[],
  onlineOnly: ReadonlySet<string> = new Set(),
): { plan: Plan; added: number; names: string[]; number: number } | null {
  const file = plan.outputs.find((item) => item.id === fileId);
  if (file === undefined || file.cardId === null || file.cardId === cardId) {
    return null;
  }
  const near = file.cardId;
  const card = plan.cards.find((item) => item.id === near);
  const found = bringOvers(plan).filter(
    (item) => item.cardId === near && item.far === cardId && item.multiple !== "count",
  );
  const bring = found[0];
  if (
    card === undefined ||
    found.length !== 1 ||
    bring === undefined ||
    (bring.derived ? card.status : card.steps.find((step) => step.id === bring.id)?.status) !==
      "confirmed" ||
    onlineOnly.has(bring.id)
  ) {
    return null;
  }
  const reader = new PlanReader(plan, datasets);
  const far = reader.final(cardId);
  // A new name must be one nothing already uses where the Bring over reaches: the card from the
  // state the Bring over runs on, and every card made from it after it, such as a Stack that
  // pairs same-named columns. Otherwise the append would change values or break a later step.
  const runsAt = bring.derived
    ? 0
    : Math.max(
        card.steps.findIndex((s) => s.id === bring.id),
        0,
      );
  // How many steps of its source a card starts after.
  const startCount = (start: Start) =>
    start.afterStep === null
      ? 0
      : (plan.cards
          .find((c) => c.id === start.cardId)
          ?.steps.findIndex((step) => step.id === start.afterStep) ?? -1) + 1;
  const reached: { cardId: string; from: number; seen: number }[] = [
    { cardId: near, from: runsAt, seen: bring.derived ? 0 : runsAt + 1 },
  ];
  for (const item of reached) {
    for (const made of plan.cards) {
      const downstream = startsOf(made.origin).some(
        (start) => start.cardId === item.cardId && startCount(start) >= item.seen,
      );
      if (downstream && !reached.some((other) => other.cardId === made.id)) {
        reached.push({ cardId: made.id, from: 0, seen: 0 });
      }
    }
  }
  const taken = new Set<string>();
  for (const item of reached) {
    const steps = plan.cards.find((c) => c.id === item.cardId)?.steps.length ?? 0;
    for (let count = item.from; count <= steps; count += 1) {
      for (const column of liveColumns(reader.at(item.cardId, count))) {
        taken.add(nameKey(column.name));
      }
    }
  }
  const brought = bring.columns.map((id) => resolveColumn(far, id)?.id ?? id);
  const columns = [...bring.columns];
  const onFile: string[] = [];
  for (const columnId of columnIds) {
    const column = resolveColumn(far, columnId);
    if (column === undefined) {
      return null;
    }
    let at = brought.indexOf(column.id);
    if (at < 0) {
      if (taken.has(nameKey(column.name))) {
        return null;
      }
      taken.add(nameKey(column.name));
      brought.push(column.id);
      columns.push(column.id);
      at = columns.length - 1;
    }
    onFile.push(`${bring.id}:${at}`);
  }
  const grown =
    columns.length === bring.columns.length
      ? plan
      : bring.derived
        ? mapCard(plan, near, (item) => ({
            ...item,
            origin: item.origin.kind === "bring_over" ? { ...item.origin, columns } : item.origin,
          }))
        : mapCard(plan, near, (item) => ({
            ...item,
            steps: item.steps.map((step) =>
              step.id === bring.id && step.tool === "bring_over" ? { ...step, columns } : step,
            ),
          }));
  const put = addOutputColumns(grown, datasets, fileId, near, onFile);
  // Only the columns the file did not have, as the card names them.
  const after = put.plan.outputs.find((item) => item.id === fileId)?.columns ?? [];
  const state = new PlanReader(grown, datasets).final(near);
  const addedNames = after
    .slice(after.length - put.added)
    .map((item) => resolveColumn(state, item.columnId)?.name ?? "");
  return { plan: put.plan, added: put.added, names: addedNames, number: bring.number };
}

/**
 * Whether a link can be used for a new Bring over on this page: offline, a name
 * match that ends with an AI step cannot run, so no new Bring over uses it.
 */
export function linkRunsHere(link: Link, offline: boolean): boolean {
  return !(offline && link.rule.kind === "name_match" && link.rule.nameMatch?.depth?.ai != null);
}

/**
 * Puts columns of another card on a file through the one accepted link that
 * joins the file's card (the link's left) and that card, when the link has an
 * answer to what comes over for several partners and runs here (`runsHere`):
 * a Bring over as the dialog would make it, with that answer. Null when the
 * dialog must ask.
 */
export function bringThroughLink(
  plan: Plan,
  datasets: readonly PlanDataset[],
  fileId: string,
  cardId: string,
  columnIds: string[],
  runsHere: (link: Link) => boolean = () => true,
): (ReturnType<typeof addBringOver> & { number: number }) | null {
  const file = plan.outputs.find((item) => item.id === fileId);
  if (file === undefined || file.cardId === null || file.cardId === cardId) {
    return null;
  }
  const near = file.cardId;
  // A card that has a Bring over from this one that brings columns is joined or asked about,
  // never given a second one in a click.
  if (
    bringOvers(plan).some(
      (item) => item.cardId === near && item.far === cardId && item.multiple !== "count",
    )
  ) {
    return null;
  }
  const between = plan.links.filter(
    (link) =>
      (link.left.cardId === near && link.right.cardId === cardId) ||
      (link.left.cardId === cardId && link.right.cardId === near),
  );
  const link = between[0];
  const reader = new PlanReader(plan, datasets);
  const far = reader.final(cardId);
  if (
    between.length !== 1 ||
    link === undefined ||
    link.status !== "confirmed" ||
    link.left.cardId !== near ||
    link.several == null ||
    !runsHere(link) ||
    columnIds.some((columnId) => resolveColumn(far, columnId) === undefined)
  ) {
    return null;
  }
  // A name the file's card already has would have the new column replace it, so the dialog asks.
  const taken = new Set(liveColumns(reader.final(near)).map((column) => nameKey(column.name)));
  if (columnIds.some((columnId) => taken.has(nameKey(resolveColumn(far, columnId)?.name ?? "")))) {
    return null;
  }
  const choice: BringChoice = {
    near,
    far: cardId,
    columns: columnIds.map((columnId) => resolveColumn(far, columnId)?.id ?? columnId),
    pairing: { kind: "link", linkId: link.id },
    multiple: link.several,
    allRows: "in_place",
  };
  const made = bringOverOntoFile(
    plan,
    datasets,
    fileId,
    choice,
    reader.name(near),
    reader.name(cardId),
  );
  return { ...made, number: link.number };
}

/** The file without this column, its sort on that column, or its card once no column is left. */
function withoutColumn(file: OutputFile, id: string): OutputFile {
  const removed = file.columns.find((column) => column.id === id);
  if (removed === undefined) {
    return file;
  }
  const columns = file.columns.filter((column) => column !== removed);
  return {
    ...file,
    columns,
    order: file.order.filter((sort) => sort.columnId !== removed.columnId),
    cardId: columns.length === 0 ? null : file.cardId,
  };
}

export function removeOutputColumn(plan: Plan, fileId: string, id: string): Plan {
  return mapFile(plan, fileId, (file) => withoutColumn(file, id));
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
  const next: Plan = {
    ...plan,
    cards: withoutEmptyCards(cards),
    links: settle(plan.links),
    outputs: settle(plan.outputs).map((file) =>
      keep
        ? { ...file, columns: settle(file.columns) }
        : file.columns.some((column) => column.id === id && column.status === "proposed")
          ? withoutColumn(file, id)
          : file,
    ),
    marks: settle(plan.marks),
  };
  const rejected = plan.cards.some(
    (card) =>
      (card.id === id && card.status === "proposed") ||
      card.steps.some((step) => step.id === id && step.status === "proposed"),
  );
  return !keep && rejected ? withoutDependents(next, new Set([id])) : next;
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
