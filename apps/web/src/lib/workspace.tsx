"use client";

import type { ColumnRef, Dataset, Plan } from "@crosswalk/contract";
import { createContext, type ReactNode, useContext, useMemo } from "react";
import { useStore } from "zustand";
import { create } from "zustand/react";
import { addMatch, addSourceColumn } from "./plan-edit";
import type { PlanState, PlanStore } from "./plan-store";

/**
 * What the canvas is showing besides the plan: which match is open, which
 * output column is pointed at, and the last thing said to screen readers.
 * None of it is saved.
 */
interface CanvasUi {
  openMatchId: string | null;
  /** The output column under the pointer or holding focus. */
  pointedColumnId: string | null;
  /** The output column clicked to keep its line drawn. */
  selectedColumnId: string | null;
  announcement: string;
  /** Bumped when something that moves output rows on screen scrolls. */
  layoutTick: number;
  openMatch: (id: string | null) => void;
  pointColumn: (id: string | null) => void;
  selectColumn: (id: string | null) => void;
  announce: (message: string) => void;
  relayout: () => void;
}

export const useCanvasUi = create<CanvasUi>((set) => ({
  openMatchId: null,
  pointedColumnId: null,
  selectedColumnId: null,
  announcement: "",
  layoutTick: 0,
  openMatch: (id) => set({ openMatchId: id }),
  pointColumn: (id) => set({ pointedColumnId: id }),
  selectColumn: (id) => set({ selectedColumnId: id }),
  announce: (message) => set({ announcement: message }),
  relayout: () => set((state) => ({ layoutTick: state.layoutTick + 1 })),
}));

interface Workspace {
  store: PlanStore;
  datasets: Dataset[];
  /** Matches two columns, opens the new match, and says so. */
  matchColumns: (left: ColumnRef, right: ColumnRef) => void;
  /** Adds a dataset's column to the end of the output, and says so. */
  addToOutput: (ref: ColumnRef) => void;
}

const WorkspaceContext = createContext<Workspace | null>(null);

export function columnName(name: string): string {
  return name === "" ? "(no name)" : name;
}

export function WorkspaceProvider({
  store,
  datasets,
  children,
}: {
  store: PlanStore;
  datasets: Dataset[];
  children: ReactNode;
}) {
  const value = useMemo<Workspace>(() => {
    const nameOf = (id: string) => datasets.find((item) => item.id === id)?.name ?? "";
    return {
      store,
      datasets,
      matchColumns: (left, right) => {
        const before = store.getState().plan;
        const { plan, id } = addMatch(before, left, right);
        const match = plan.matches.find((item) => item.id === id);
        if (match === undefined) {
          return;
        }
        store.getState().change(() => plan);
        const ui = useCanvasUi.getState();
        ui.openMatch(match.id);
        ui.announce(
          before.matches.includes(match)
            ? `Those columns are already match ${match.number}.`
            : `Match ${match.number} joins ${columnName(left.column)} of ${nameOf(left.datasetId)} and ${columnName(right.column)} of ${nameOf(right.datasetId)}.`,
        );
      },
      addToOutput: (ref) => {
        const { plan, id } = addSourceColumn(store.getState().plan, ref, nameOf(ref.datasetId));
        store.getState().change(() => plan);
        const column = plan.output.columns.find((item) => item.id === id);
        useCanvasUi.getState().announce(`Added ${column?.name ?? ref.column} to the output.`);
      },
    };
  }, [store, datasets]);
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

/** The output column whose line is drawn: the one pointed at, or else the one selected. */
export function useShownColumnId(): string | null {
  return useCanvasUi((state) => state.pointedColumnId ?? state.selectedColumnId);
}
