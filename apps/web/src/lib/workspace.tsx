"use client";

import {
  aiStepsOf,
  type CardColumn,
  type Dataset,
  defaultRule,
  liveColumns,
  type Plan,
  type PlanDataset,
  PlanReader,
  resolveColumn,
} from "@crosswalk/contract";
import { createContext, type ReactNode, useContext, useMemo } from "react";
import { useStore } from "zustand";
import { create } from "zustand/react";
import { OFFLINE } from "./mode";
import {
  addLink,
  addOutputColumns,
  addOutputFile,
  joinBringOver,
  toggleMark,
  updateLink,
} from "./plan-edit";
import type { PlanState, PlanStore } from "./plan-store";
import { dropArm, type PendingArm } from "./second-pair";
import { TOOLS, type ToolId } from "./tools";

/** A column of a card, as the tools name it. */
export interface Picked {
  cardId: string;
  columnId: string;
}

/** The panel a tool opened, with what it has gathered from clicks so far. */
export type Panel =
  | { kind: "clean"; cardId: string; columnId: string }
  | { kind: "split"; cardId: string; columnId: string }
  | { kind: "keep"; cardId: string; columnId: string }
  | { kind: "formula"; cardId: string; expression: string }
  | { kind: "count"; cardId: string; groupBy: string[] }
  | { kind: "spread"; cardId: string; start: string }
  | { kind: "dedupe"; cardId: string; columns: string[] }
  /** Classify or Extract, with the columns the AI reads so far. */
  | { kind: "classify" | "extract"; cardId: string; columns: string[] }
  | { kind: "sample"; cardId: string }
  | { kind: "stack"; cards: string[] }
  | { kind: "link"; linkId: string }
  | { kind: "bring"; near: string; far: string; columns: string[]; fileId: string | null }
  /** The list a two-column tool opens from the keyboard, to choose the second column or card. */
  | { kind: "choose"; tool: "link" | "bring"; picked: Picked };

/**
 * What the canvas is showing besides the plan: the tool in hand, the panel
 * it opened, the file the Output tool puts columns on, and the last thing
 * said to screen readers. None of it is saved.
 */
interface CanvasUi {
  tool: ToolId;
  /** The first column of a two-column tool, Link or Bring over, until the second is chosen. */
  picked: Picked | null;
  panel: Panel | null;
  /** The first arm of a link's second pair, held until the other card's is dropped. */
  arm: PendingArm | null;
  /** The output file the Output tool puts columns on. */
  currentFileId: string | null;
  announcement: string;
  setTool: (tool: ToolId) => void;
  pick: (picked: Picked | null) => void;
  openPanel: (panel: Panel | null) => void;
  holdArm: (arm: PendingArm | null) => void;
  setCurrentFile: (id: string | null) => void;
  announce: (message: string) => void;
}

export const useCanvasUi = create<CanvasUi>((set) => ({
  tool: "move",
  picked: null,
  panel: null,
  arm: null,
  currentFileId: null,
  announcement: "",
  setTool: (tool) => {
    if (!TOOLS.some((item) => item.id === tool)) {
      return;
    }
    set((state) => ({
      tool,
      picked: null,
      arm: null,
      // A panel the old tool opened stays only while the tool that fills it is in hand.
      panel: state.panel?.kind === "link" || state.panel?.kind === "bring" ? state.panel : null,
    }));
  },
  pick: (picked) => set({ picked }),
  openPanel: (panel) => set({ panel }),
  holdArm: (arm) => set({ arm }),
  setCurrentFile: (currentFileId) => set({ currentFileId }),
  announce: (announcement) => set({ announcement }),
}));

/** Resets what the canvas shows when another canvas is opened. */
export function resetCanvasUi(): void {
  useCanvasUi.setState({
    tool: "move",
    picked: null,
    panel: null,
    arm: null,
    currentFileId: null,
    announcement: "",
  });
}

interface Workspace {
  /** The live session the canvas belongs to, for asking its command to measure. */
  sessionId: string;
  store: PlanStore;
  datasets: Dataset[];
  /** The datasets as the Plan reads them. */
  planDatasets: PlanDataset[];
  /**
   * Applies the tool in hand to a column of a card, as a click or Enter on
   * its row does. From the keyboard, a tool that needs a second column or
   * card opens a list to choose it from.
   */
  applyToColumn: (cardId: string, columnId: string, via?: "pointer" | "keyboard") => void;
  /** Draws a link between two columns of different cards and opens it. */
  linkColumns: (left: Picked, right: Picked) => void;
  /**
   * Drops an arm of a link on a column of one of its cards, named by its id or
   * its row: the two arms are the link's second pair, which must agree too.
   */
  armColumn: (linkId: string, cardId: string, column: string | number) => void;
  /** Applies the tool in hand to a whole card, as a click on its header does. */
  applyToCard: (cardId: string) => void;
  /** Puts every column of a card on the current file, as the Output strip does. */
  pickAll: (cardId: string) => void;
}

const WorkspaceContext = createContext<Workspace | null>(null);

export function columnName(name: string): string {
  return name === "" ? "(no name)" : name;
}

/** The datasets as the Plan reads them: ids, names, column names, and the confidential mark. */
export function toPlanDatasets(datasets: readonly Dataset[]): PlanDataset[] {
  return datasets.map((dataset) => ({
    id: dataset.id,
    name: dataset.name,
    columns: dataset.columns.map((column) => column.name),
    confidential: dataset.confidential,
  }));
}

export function WorkspaceProvider({
  sessionId,
  store,
  datasets,
  children,
}: {
  sessionId: string;
  store: PlanStore;
  datasets: Dataset[];
  children: ReactNode;
}) {
  const value = useMemo<Workspace>(() => {
    const planDatasets = toPlanDatasets(datasets);
    const reader = () => new PlanReader(store.getState().plan, planDatasets);
    const change = (edit: (plan: Plan) => Plan) => store.getState().change(edit);
    const ui = () => useCanvasUi.getState();

    /** The file the Output tool fills: the current one, or a new one made now. */
    const targetFile = (): string => {
      const plan = store.getState().plan;
      const current = ui().currentFileId;
      if (current !== null && plan.outputs.some((file) => file.id === current)) {
        return current;
      }
      const made = addOutputFile(plan);
      change(() => made.plan);
      ui().setCurrentFile(made.id);
      return made.id;
    };

    const output = (cardId: string, columnIds: string[]) => {
      const fileId = targetFile();
      const plan = store.getState().plan;
      const result = addOutputColumns(plan, planDatasets, fileId, cardId, columnIds);
      const file = plan.outputs.find((item) => item.id === fileId);
      if (result.needsBringOver && file?.cardId) {
        // A Bring over that runs only online is not grown offline, so nothing new depends on it.
        const onlineOnly = OFFLINE
          ? new Set(aiStepsOf(plan, planDatasets).map((step) => step.stepId))
          : undefined;
        const joined = joinBringOver(plan, planDatasets, fileId, cardId, columnIds, onlineOnly);
        if (joined !== null) {
          change(() => joined.plan);
          const name = file.fileName;
          const source = reader().name(cardId);
          ui().announce(
            joined.added === 0
              ? `${name} has those columns already.`
              : `Brought ${joined.names.map(columnName).join(", ")} of ${source} over onto ${name}, match ${joined.number}.`,
          );
          return;
        }
        ui().openPanel({
          kind: "bring",
          near: file.cardId,
          far: cardId,
          columns: columnIds,
          fileId,
        });
        return;
      }
      change(() => result.plan);
      const name = file?.fileName ?? "the file";
      ui().announce(
        result.added === 0
          ? `${name} has those columns already.`
          : `Put ${result.added === 1 ? "1 column" : `${result.added} columns`} on ${name}.`,
      );
    };

    const toggle = (list: string[], id: string) =>
      list.includes(id) ? list.filter((item) => item !== id) : [...list, id];

    const linkColumns = (left: Picked, right: Picked) => {
      const before = store.getState().plan;
      const made = addLink(before, left, right, defaultRule("exact"));
      if (made.id === null) {
        return;
      }
      change(() => made.plan);
      const link = made.plan.links.find((item) => item.id === made.id);
      ui().openPanel({ kind: "link", linkId: made.id });
      const r = reader();
      const nameOf = (ref: Picked) =>
        columnName(resolveColumn(r.final(ref.cardId), ref.columnId)?.name ?? "");
      ui().announce(
        before.links.some((item) => item.id === made.id)
          ? `Those columns are already link ${link?.number}.`
          : `Link ${link?.number} joins ${nameOf(left)} of ${r.name(left.cardId)} and ${nameOf(right)} of ${r.name(right.cardId)}.`,
      );
    };

    const armColumn = (linkId: string, cardId: string, column: string | number) => {
      const link = store.getState().plan.links.find((item) => item.id === linkId);
      if (link === undefined) {
        return;
      }
      const r = reader();
      const side = (id: string) => ({ name: r.name(id), state: r.final(id) });
      const columnId = typeof column === "number" ? r.final(cardId).columns[column]?.id : column;
      if (columnId === undefined) {
        return;
      }
      const made = dropArm(
        link,
        side(link.left.cardId),
        side(link.right.cardId),
        { cardId, columnId },
        ui().arm,
      );
      if (made.outcome === "pending") {
        ui().holdArm(made.arm);
      }
      if (made.outcome === "set") {
        change((plan) => {
          const now = plan.links.find((item) => item.id === linkId) ?? link;
          return updateLink(plan, linkId, {
            rule: { ...now.rule, confirmWith: made.confirmWith },
          });
        });
        ui().holdArm(null);
        ui().openPanel({ kind: "link", linkId });
      }
      ui().announce(made.message);
    };

    const applyToCard = (cardId: string) => {
      const { tool, panel } = ui();
      const r = reader();
      const name = r.name(cardId);
      switch (tool) {
        case "stack": {
          const cards = panel?.kind === "stack" ? toggle(panel.cards, cardId) : [cardId];
          ui().openPanel({ kind: "stack", cards });
          ui().announce(`${cards.length} cards chosen to stack.`);
          return;
        }
        case "sample":
          ui().openPanel({ kind: "sample", cardId });
          return;
        case "confidential":
          change((plan) => toggleMark(plan, cardId, null));
          ui().announce(`Changed the confidential mark on ${name}.`);
          return;
        case "formula":
          ui().openPanel({ kind: "formula", cardId, expression: "" });
          return;
        case "count":
          ui().openPanel({ kind: "count", cardId, groupBy: [] });
          return;
        case "classify":
        case "extract":
          if (OFFLINE) {
            return;
          }
          if (panel?.kind !== tool || panel.cardId !== cardId) {
            ui().openPanel({ kind: tool, cardId, columns: [] });
          }
          return;
        case "dedupe":
          ui().openPanel({
            kind: "dedupe",
            cardId,
            columns: liveColumns(r.final(cardId)).map((column) => column.id),
          });
          return;
        case "bring": {
          const picked = ui().picked;
          if (picked !== null && picked.cardId !== cardId) {
            ui().pick(null);
            ui().openPanel({
              kind: "bring",
              near: cardId,
              far: picked.cardId,
              columns: [picked.columnId],
              fileId: null,
            });
          }
          return;
        }
        case "output":
          return;
        default:
          return;
      }
    };

    const applyToColumn = (
      cardId: string,
      columnId: string,
      via: "pointer" | "keyboard" = "pointer",
    ) => {
      const { tool, panel, picked } = ui();
      const r = reader();
      const column: CardColumn | undefined = resolveColumn(r.final(cardId), columnId);
      if (column === undefined) {
        return;
      }
      switch (tool) {
        case "move":
          return;
        case "link":
        case "bring": {
          if (via === "keyboard" && (picked === null || picked.cardId === cardId)) {
            ui().pick({ cardId, columnId: column.id });
            ui().openPanel({ kind: "choose", tool, picked: { cardId, columnId: column.id } });
            return;
          }
          if (picked === null || picked.cardId === cardId) {
            ui().pick({ cardId, columnId: column.id });
            ui().announce(
              tool === "link"
                ? `Chose ${columnName(column.name)} of ${r.name(cardId)}. Now choose a column of another card to link it to.`
                : `Picked up ${columnName(column.name)} of ${r.name(cardId)}. Now choose the card to bring it onto.`,
            );
            return;
          }
          ui().pick(null);
          if (tool === "bring") {
            ui().openPanel({
              kind: "bring",
              near: cardId,
              far: picked.cardId,
              columns: [picked.columnId],
              fileId: null,
            });
            return;
          }
          linkColumns(picked, { cardId, columnId: column.id });
          return;
        }
        case "clean":
          ui().openPanel({ kind: "clean", cardId, columnId: column.id });
          return;
        case "split":
          ui().openPanel({ kind: "split", cardId, columnId: column.id });
          return;
        case "keep":
          ui().openPanel({ kind: "keep", cardId, columnId: column.id });
          return;
        case "formula": {
          const token = `[${column.name.replaceAll("]", "]]")}]`;
          const expression =
            panel?.kind === "formula" && panel.cardId === cardId
              ? `${panel.expression}${panel.expression === "" || panel.expression.endsWith(" ") ? "" : " "}${token}`
              : token;
          ui().openPanel({ kind: "formula", cardId, expression });
          return;
        }
        case "count": {
          const groupBy =
            panel?.kind === "count" && panel.cardId === cardId
              ? toggle(panel.groupBy, column.id)
              : [column.id];
          ui().openPanel({ kind: "count", cardId, groupBy });
          return;
        }
        case "spread":
          ui().openPanel({ kind: "spread", cardId, start: column.id });
          return;
        case "dedupe": {
          const columns =
            panel?.kind === "dedupe" && panel.cardId === cardId
              ? toggle(panel.columns, column.id)
              : [column.id];
          ui().openPanel({ kind: "dedupe", cardId, columns });
          return;
        }
        case "sample":
        case "stack":
          applyToCard(cardId);
          return;
        case "confidential":
          change((plan) => toggleMark(plan, cardId, column.id));
          ui().announce(`Changed the confidential mark on ${columnName(column.name)}.`);
          return;
        case "output":
          output(cardId, [column.id]);
          return;
        case "classify":
        case "extract": {
          if (OFFLINE) {
            return;
          }
          const columns =
            panel?.kind === tool && panel.cardId === cardId
              ? toggle(panel.columns, column.id)
              : [column.id];
          ui().openPanel({ kind: tool, cardId, columns });
          ui().announce(
            `${columns.includes(column.id) ? "Chose" : "Took out"} ${columnName(column.name)}: the AI reads ${columns.length === 1 ? "1 column" : `${columns.length} columns`} of ${r.name(cardId)}.`,
          );
          return;
        }
      }
    };

    return {
      sessionId,
      store,
      datasets,
      planDatasets,
      applyToCard,
      applyToColumn,
      linkColumns,
      armColumn,
      pickAll: (cardId) => {
        const columns = liveColumns(reader().final(cardId)).map((column) => column.id);
        if (columns.length > 0) {
          output(cardId, columns);
        }
      },
    };
  }, [sessionId, store, datasets]);
  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): Workspace {
  const workspace = useContext(WorkspaceContext);
  if (workspace === null) {
    throw new Error("useWorkspace is used outside the canvas.");
  }
  return workspace;
}

/** Reads part of the plan state and re-renders when it changes. */
export function usePlan<T>(select: (state: PlanState) => T): T {
  return useStore(useWorkspace().store, select);
}

/** Applies a plan edit. */
export function usePlanChange(): (edit: (plan: Plan) => Plan) => void {
  const store = useWorkspace().store;
  return store.getState().change;
}

/** The plan read for its cards, worked out once each time the plan or the datasets change. */
export function useReader(): PlanReader {
  const { planDatasets } = useWorkspace();
  const plan = usePlan((state) => state.plan);
  return useMemo(() => new PlanReader(plan, planDatasets), [plan, planDatasets]);
}
