"use client";

import {
  CARD_GAP,
  CARD_WIDTH,
  cardHeight,
  type Dataset,
  derivations,
  ORIGIN_LABELS,
  resolveColumn,
} from "@crosswalk/contract";
import {
  type Connection,
  ConnectionMode,
  Controls,
  type EdgeTypes,
  type NodeChangeset,
  type NodeTypes,
  ReactFlow,
  ReactFlowProvider,
  useConnection,
  useNodesInitialized,
  useNodesState,
  useReactFlow,
} from "@xyflow/react";
import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { api } from "@/lib/api";
import { plural } from "@/lib/format";
import { createPlanStore } from "@/lib/plan-store";
import { type RunFlow, useRunFlow } from "@/lib/run-flow";
import type { SessionSignals } from "@/lib/use-session";
import {
  columnName,
  resetCanvasUi,
  useCanvasUi,
  usePlan,
  useReader,
  useWorkspace,
  WorkspaceProvider,
} from "@/lib/workspace";
import { BringDialog } from "./bring-dialog";
import {
  type CardNode,
  CardView,
  DERIVED_IN,
  DERIVED_OUT,
  handleId,
  handleIndex,
} from "./card-node";
import { ChatPanel } from "./chat-panel";
import { ChoosePanel } from "./choose-panel";
import { LinkPanel } from "./link-panel";
import { type DerivationEdge, DerivationLine, type MatchEdge, MatchLine } from "./match-edge";
import { OutputPane } from "./output-pane";
import { toolCursor } from "./tool-icons";
import { ToolPanels } from "./tool-panels";
import { Toolbar, useToolShortcuts } from "./toolbar";
import { Button } from "./ui";

const NODE_TYPES: NodeTypes = { card: CardView };
const EDGE_TYPES: EdgeTypes = { match: MatchLine, derivation: DerivationLine };
const SAVE_DELAY_MS = 350;
const FIRST_CARD_MARGIN = 16;
// A fit never shrinks cards past the point where their column names can be read.
const FIT_OPTIONS = { padding: 0.12, minZoom: 0.9, maxZoom: 1, duration: 300 };

interface CanvasProps {
  sessionId: string;
  datasets: Dataset[];
  /** Where each derived card sits, as the canvas's command saved it. */
  cardPositions: Record<string, { x: number; y: number }>;
  /** True while the canvas's command is connected. The canvas is read-only otherwise. */
  connected: boolean;
  /** The run the canvas can resume, as the session says, or null. */
  incompleteRun: string | null;
  onRemoved: () => Promise<void>;
  /** What the server has said changed: the plan is read again on each plan signal, the run on each run signal. */
  signals: SessionSignals;
}

export function Canvas({
  sessionId,
  datasets,
  cardPositions,
  connected,
  incompleteRun,
  onRemoved,
  signals,
}: CanvasProps) {
  const store = useMemo(
    () =>
      createPlanStore({
        load: () => api.plan(sessionId),
        save: (plan, revision) => api.savePlan(sessionId, plan, revision),
      }),
    [sessionId],
  );

  const changes = signals.plan;
  // biome-ignore lint/correctness/useExhaustiveDependencies: every change the server announces is a reason to read the plan again
  useEffect(() => {
    void store.getState().load();
  }, [store, changes]);
  useEffect(() => {
    store.getState().setWritable(connected);
  }, [store, connected]);
  const run = useRunFlow(sessionId, signals.runs, store, incompleteRun);

  // A change still waiting to be saved is sent when the page goes away.
  useEffect(() => {
    const flush = () => void store.getState().flush();
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [store]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: another canvas starts with nothing open
  useEffect(() => {
    resetCanvasUi();
  }, [sessionId]);

  return (
    <WorkspaceProvider sessionId={sessionId} store={store} datasets={datasets}>
      <ReactFlowProvider>
        <Workspace
          sessionId={sessionId}
          datasets={datasets}
          cardPositions={cardPositions}
          connected={connected}
          onRemoved={onRemoved}
          run={run}
          chatSignal={signals.chat}
        />
      </ReactFlowProvider>
    </WorkspaceProvider>
  );
}

function Workspace({
  sessionId,
  datasets,
  cardPositions,
  connected,
  onRemoved,
  run,
  chatSignal,
}: Pick<CanvasProps, "sessionId" | "datasets" | "cardPositions" | "connected" | "onRemoved"> & {
  run: RunFlow;
  chatSignal: number;
}) {
  const announcement = useCanvasUi((state) => state.announcement);
  const panel = useCanvasUi((state) => state.panel);
  useToolShortcuts(connected);
  // A command that goes away leaves only Move in hand, since nothing can change.
  useEffect(() => {
    if (!connected) {
      useCanvasUi.getState().setTool("move");
      useCanvasUi.getState().openPanel(null);
    }
  }, [connected]);
  return (
    <div className="relative flex h-full w-full flex-col md:flex-row">
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        {!connected && (
          <p role="status" className="border-b border-ink bg-leaf px-4 py-2 text-sm">
            The crosswalk command for this canvas is not connected, so nothing can be changed. Start
            crosswalk in its folder again to carry on.
          </p>
        )}
        <Toolbar readOnly={!connected} />
        <div className="relative min-h-0 flex-1">
          <CardsCanvas
            sessionId={sessionId}
            datasets={datasets}
            cardPositions={cardPositions}
            connected={connected}
            onRemoved={onRemoved}
          />
          {panel?.kind === "link" && <LinkPanel linkId={panel.linkId} />}
          {panel?.kind === "bring" && (
            <BringDialog
              key={`${panel.near}:${panel.far}:${panel.columns.join(",")}`}
              near={panel.near}
              far={panel.far}
              columns={panel.columns}
              fileId={panel.fileId}
            />
          )}
          {panel?.kind === "choose" && <ChoosePanel tool={panel.tool} picked={panel.picked} />}
          <ToolPanels panel={panel} />
        </div>
      </div>
      <ChatPanel sessionId={sessionId} signal={chatSignal} connected={connected} />
      <OutputPane run={run} />
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
    </div>
  );
}

/** A column being carried by the Bring over tool, and where the pointer is. */
interface Carry {
  cardId: string;
  columnId: string;
  name: string;
  x: number;
  y: number;
}

function CardsCanvas({
  sessionId,
  datasets,
  cardPositions,
  connected,
  onRemoved,
}: Pick<CanvasProps, "sessionId" | "datasets" | "cardPositions" | "connected" | "onRemoved">) {
  const [nodes, setNodes, applyChanges] = useNodesState<CardNode>([]);
  const [arrivals, setArrivals] = useState<string[]>([]);
  const [saveFailed, setSaveFailed] = useState(false);
  const [carry, setCarry] = useState<Carry | null>(null);
  const flow = useReactFlow<CardNode>();
  const initialized = useNodesInitialized();
  const connecting = useConnection((connection) => connection.inProgress);
  const { store, linkColumns } = useWorkspace();
  const reader = useReader();
  const plan = usePlan((state) => state.plan);
  const notice = usePlan((state) => state.notice);
  const planError = usePlan((state) => (state.status === "ready" ? state.error : null));
  const tool = useCanvasUi((state) => state.tool);
  const seen = useRef<Set<string> | null>(null);
  const fitted = useRef(false);
  const placed = useRef(new Map<string, { x: number; y: number }>());
  const pending = useRef(
    new Map<string, { timer: ReturnType<typeof setTimeout>; send: () => void }>(),
  );
  const awaiting = useRef(new Map<string, { x: number; y: number }>());

  const removeDataset = useCallback(
    async (datasetId: string) => {
      await api.removeDataset(sessionId, datasetId);
      await onRemoved();
    },
    [sessionId, onRemoved],
  );

  const save = useCallback(
    (id: string, x: number, y: number) => {
      const moves = pending.current;
      const waiting = moves.get(id);
      if (waiting !== undefined) {
        clearTimeout(waiting.timer);
      }
      const send = () => {
        moves.delete(id);
        api.moveCard(sessionId, id, x, y).then(
          () => setSaveFailed(false),
          () => setSaveFailed(true),
        );
      };
      moves.set(id, { timer: setTimeout(send, SAVE_DELAY_MS), send });
    },
    [sessionId],
  );

  // Which cards exist comes from the datasets and the plan. Where a card sits
  // is decided here, so a refresh never pulls a card out from under the
  // pointer. A derived card with no saved position goes beside its source.
  useEffect(() => {
    const known = seen.current;
    const fresh = known === null ? [] : datasets.filter((item) => !known.has(item.id));
    seen.current = new Set(datasets.map((item) => item.id));
    if (fresh.length > 0) {
      setArrivals((current) => [...current, ...fresh.map((item) => item.id)]);
    }
    const byDataset = new Map(datasets.map((item) => [item.id, item]));
    setNodes((current) => {
      const byId = new Map(current.map((node) => [node.id, node]));
      const where = (id: string) => byId.get(id)?.position ?? placed.current.get(id);
      const cards = reader.cards.filter(
        (info) => info.card.origin.kind !== "dataset" || byDataset.has(info.card.origin.datasetId),
      );
      return cards.map((info): CardNode => {
        const id = info.card.id;
        const existing = byId.get(id);
        const dataset = info.card.origin.kind === "dataset" ? (byDataset.get(id) ?? null) : null;
        let position =
          existing?.position ??
          (dataset !== null ? { x: dataset.x, y: dataset.y } : cardPositions[id]);
        if (position === undefined) {
          position = placed.current.get(id);
        }
        if (position === undefined) {
          const origin = info.card.origin;
          // A card made from several sits beside the rightmost of them, so every line runs right.
          const starts =
            "from" in origin ? (Array.isArray(origin.from) ? origin.from : [origin.from]) : [];
          const source = [...starts].sort(
            (a, b) => (where(b.cardId)?.x ?? 0) - (where(a.cardId)?.x ?? 0),
          )[0];
          const from = source === undefined ? undefined : where(source.cardId);
          const siblings = derivations(plan).filter(
            (line) => line.from === source?.cardId && line.to !== id && placed.current.has(line.to),
          ).length;
          // Beside the source, then lower until it covers no other card.
          const height = cardHeight(reader.final(id).columns.length) + 120;
          const taken = [...byId.values()].map((node) => ({
            x: node.position.x,
            y: node.position.y,
            width: node.measured?.width ?? CARD_WIDTH,
            height: node.measured?.height ?? cardHeight(6),
          }));
          for (const spot of placed.current.values()) {
            taken.push({ ...spot, width: CARD_WIDTH, height: cardHeight(6) });
          }
          for (const item of datasets) {
            taken.push({
              x: item.x,
              y: item.y,
              width: CARD_WIDTH,
              height: cardHeight(item.columns.length) + 120,
            });
          }
          const x = (from?.x ?? 0) + CARD_WIDTH + CARD_GAP * 2;
          let y = (from?.y ?? 0) + siblings * CARD_GAP;
          const clashes = (top: number) =>
            taken.some(
              (box) =>
                x < box.x + box.width + CARD_GAP &&
                box.x < x + CARD_WIDTH + CARD_GAP &&
                top < box.y + box.height + CARD_GAP &&
                box.y < top + height + CARD_GAP,
            );
          for (let tries = 0; tries < 400 && clashes(y); tries += 1) {
            y += 24;
          }
          position = { x, y };
          placed.current.set(id, position);
          // Saved once the plan that holds the new card is saved, since a move names a card the command knows.
          awaiting.current.set(id, position);
        }
        return {
          ...existing,
          id,
          type: "card",
          position,
          ariaLabel: `${dataset === null ? "Card" : "Dataset"} ${info.name}. Press Enter to select it, then use the arrow keys to move it.`,
          data: {
            cardId: id,
            dataset,
            arrived: existing?.data.arrived ?? fresh.some((item) => item.id === id),
            onRemoveDataset: removeDataset,
            readOnly: !connected,
          },
        };
      });
    });
  }, [datasets, reader, plan, cardPositions, removeDataset, setNodes, connected]);

  // A new card's place is saved once the plan that holds it has been saved.
  useEffect(() => {
    const sendWaiting = () => {
      const state = store.getState();
      if (state.dirty) {
        return;
      }
      for (const [id, spot] of awaiting.current) {
        if (state.plan.cards.some((card) => card.id === id)) {
          awaiting.current.delete(id);
          save(id, spot.x, spot.y);
        }
      }
    };
    sendWaiting();
    return store.subscribe(sendWaiting);
  }, [store, save]);

  const obstaclesFor = useCallback(
    (ids: string[]) =>
      nodes
        .filter((node) => !ids.includes(node.id))
        .map((node) => ({
          ...node.position,
          width: node.measured?.width ?? CARD_WIDTH,
          height: node.measured?.height ?? cardHeight(6),
        })),
    [nodes],
  );

  // A link's line runs between the facing sides of its two cards; a
  // derivation line from the source's header to the derived card's.
  const edges = useMemo(() => {
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const matchEdges = plan.links.flatMap((link): MatchEdge[] => {
      const leftNode = byId.get(link.left.cardId);
      const rightNode = byId.get(link.right.cardId);
      if (!leftNode || !rightNode) {
        return [];
      }
      const leftState = reader.final(link.left.cardId);
      const rightState = reader.final(link.right.cardId);
      const leftColumn = resolveColumn(leftState, link.left.columnId);
      const rightColumn = resolveColumn(rightState, link.right.columnId);
      const leftIndex = leftColumn === undefined ? -1 : leftState.columns.indexOf(leftColumn);
      const rightIndex = rightColumn === undefined ? -1 : rightState.columns.indexOf(rightColumn);
      if (leftIndex < 0 || rightIndex < 0) {
        return [];
      }
      const leftFirst = leftNode.position.x <= rightNode.position.x;
      return [
        {
          id: link.id,
          type: "match",
          ariaLabel: `Line of link ${link.number}`,
          source: leftNode.id,
          sourceHandle: handleId(leftFirst ? "right" : "left", leftIndex),
          target: rightNode.id,
          targetHandle: handleId(leftFirst ? "left" : "right", rightIndex),
          data: {
            match: link,
            obstacles: obstaclesFor([leftNode.id, rightNode.id]),
            description: `Link ${link.number}: ${columnName(leftColumn?.name ?? "")} of ${reader.name(link.left.cardId)} and ${columnName(rightColumn?.name ?? "")} of ${reader.name(link.right.cardId)}`,
          },
        },
      ];
    });
    const derivationEdges = derivations(plan).flatMap((line): DerivationEdge[] => {
      const card = plan.cards.find((item) => item.id === line.to);
      if (
        card === undefined ||
        card.origin.kind === "dataset" ||
        !byId.has(line.from) ||
        !byId.has(line.to)
      ) {
        return [];
      }
      return [
        {
          id: `derived:${line.id}`,
          type: "derivation",
          source: line.from,
          sourceHandle: DERIVED_OUT,
          target: line.to,
          targetHandle: DERIVED_IN,
          focusable: false,
          data: {
            tool: ORIGIN_LABELS[card.origin.kind],
            proposed: card.status === "proposed",
            obstacles: obstaclesFor([line.from, line.to]),
          },
        },
      ];
    });
    return [...derivationEdges, ...matchEdges];
  }, [plan, nodes, reader, obstaclesFor]);

  const onConnect = useCallback(
    (connection: Connection) => {
      const leftColumns = reader.final(connection.source).columns;
      const rightColumns = reader.final(connection.target).columns;
      const left = leftColumns[handleIndex(connection.sourceHandle) ?? -1];
      const right = rightColumns[handleIndex(connection.targetHandle) ?? -1];
      if (left && right && left.replacedBy === null && right.replacedBy === null) {
        linkColumns(
          { cardId: connection.source, columnId: left.id },
          { cardId: connection.target, columnId: right.id },
        );
      }
    },
    [reader, linkColumns],
  );

  // The first time cards are on screen, bring them all into view. On a small
  // window they cannot all fit at a readable size, so start at the first card.
  useEffect(() => {
    if (!initialized || fitted.current || nodes.length === 0) {
      return;
    }
    fitted.current = true;
    void flow.fitView({ ...FIT_OPTIONS, duration: 0 }).then(() => {
      const pane = document.querySelector<HTMLElement>(".react-flow");
      if (pane === null) {
        return;
      }
      const bounds = flow.getNodesBounds(flow.getNodes());
      const tooWide = bounds.width > pane.clientWidth;
      const tooTall = bounds.height > pane.clientHeight;
      if (tooWide || tooTall) {
        const view = flow.getViewport();
        void flow.setViewport({
          x: tooWide ? FIRST_CARD_MARGIN - bounds.x : view.x,
          y: FIRST_CARD_MARGIN - bounds.y,
          zoom: 1,
        });
      }
    });
  }, [initialized, nodes.length, flow]);

  // A move still waiting to be saved is sent at once when the canvas or the page goes away.
  useEffect(() => {
    const moves = pending.current;
    const flush = () => {
      for (const move of [...moves.values()]) {
        clearTimeout(move.timer);
        move.send();
      }
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, []);

  const onNodesChange = useCallback(
    (changes: NodeChangeset<CardNode>) => {
      applyChanges(changes);
      for (const change of changes.getByType("position")) {
        if (change.dragging !== true && change.position) {
          save(change.id, change.position.x, change.position.y);
        }
      }
    },
    [applyChanges, save],
  );

  // The Bring over tool carries a column from one card and drops it on another.
  const onPointerDown = (event: ReactPointerEvent) => {
    if (tool !== "bring" || !connected || event.button !== 0) {
      return;
    }
    const row = (event.target as HTMLElement).closest<HTMLElement>("[data-column-id]");
    const card = row?.closest<HTMLElement>("[data-card-id]");
    const columnId = row?.dataset.columnId;
    const cardId = card?.dataset.cardId;
    if (columnId === undefined || cardId === undefined || row?.hasAttribute("disabled")) {
      return;
    }
    const column = resolveColumn(reader.final(cardId), columnId);
    setCarry({
      cardId,
      columnId,
      name: columnName(column?.name ?? ""),
      x: event.clientX,
      y: event.clientY,
    });
  };
  useEffect(() => {
    if (carry === null) {
      return;
    }
    const move = (event: PointerEvent) =>
      setCarry((current) =>
        current === null ? null : { ...current, x: event.clientX, y: event.clientY },
      );
    const up = (event: PointerEvent) => {
      const target = document.elementFromPoint(event.clientX, event.clientY);
      const onto = target?.closest<HTMLElement>("[data-card-id]")?.dataset.cardId;
      if (onto !== undefined && onto !== carry.cardId) {
        const ui = useCanvasUi.getState();
        ui.pick(null);
        ui.openPanel({
          kind: "bring",
          near: onto,
          far: carry.cardId,
          columns: [carry.columnId],
          fileId: null,
        });
      }
      setCarry(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up, { once: true });
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, [carry]);

  const arrivedNodes = useMemo(
    () => nodes.filter((node) => arrivals.includes(node.id)),
    [nodes, arrivals],
  );
  const cursor = toolCursor(tool);

  return (
    <div
      className={`tool-canvas relative h-full w-full ${connecting ? "is-connecting" : ""} ${carry !== null ? "is-carrying" : ""}`}
      data-tool={tool}
      style={{ "--tool-cursor": cursor } as React.CSSProperties}
      onPointerDownCapture={onPointerDown}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        nodesDraggable={connected && tool === "move"}
        nodesConnectable={connected && tool === "link"}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        connectionMode={ConnectionMode.Loose}
        onConnect={onConnect}
        isValidConnection={(connection) => connection.source !== connection.target}
        onEdgeClick={(_event, edge) => {
          if (edge.type === "match") {
            useCanvasUi.getState().openPanel({ kind: "link", linkId: edge.id });
          }
        }}
        connectionLineStyle={{ stroke: "var(--color-ink)", strokeWidth: 2 }}
        edgesFocusable={false}
        zIndexMode="manual"
        deleteKeyCode={null}
        minZoom={0.2}
        maxZoom={1.5}
        defaultViewport={{ x: 48, y: 48, zoom: 1 }}
        nodeDragThreshold={2}
        aria-label="Canvas of cards"
      >
        <Controls showInteractive={false} position="bottom-left" fitViewOptions={FIT_OPTIONS} />
      </ReactFlow>

      {carry !== null && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed z-50 border border-ink bg-leaf px-2 py-0.5 font-mono text-sm shadow-lifted"
          style={{ left: carry.x + 14, top: carry.y + 10 }}
        >
          {carry.name}
        </div>
      )}

      {nodes.length > 0 && (
        <p className="pointer-events-none absolute right-4 bottom-4 left-18 max-w-md text-xs text-mute max-md:hidden">
          These cards hold file names, column names, and column profiles. No cell values left your
          computer.
        </p>
      )}

      <div
        className="pointer-events-none absolute top-4 left-1/2 flex w-max max-w-[calc(100%-2rem)] -translate-x-1/2 flex-col items-center gap-2"
        aria-live="polite"
      >
        {arrivedNodes.length > 0 && (
          <div className="pointer-events-auto flex items-center gap-3 border border-ink bg-leaf py-1.5 pr-1.5 pl-3.5 text-sm">
            <span>{plural(arrivedNodes.length, "new dataset")} from the terminal</span>
            <Button
              className="min-h-8 px-3"
              onClick={() => {
                void flow.fitView({ ...FIT_OPTIONS, nodes: arrivedNodes });
                setArrivals([]);
              }}
            >
              Show
            </Button>
            <Button kind="quiet" onClick={() => setArrivals([])}>
              Dismiss
            </Button>
          </div>
        )}
        {saveFailed && (
          <p
            role="alert"
            className="border border-rubric bg-rubric-wash px-3.5 py-2 text-sm font-medium text-rubric-deep"
          >
            The last move was not saved. Check that the server is running, then move the card again.
          </p>
        )}
        {notice !== null && (
          <div
            role="alert"
            className="pointer-events-auto flex max-w-xl items-start gap-3 border border-ink bg-leaf py-2 pr-1.5 pl-3.5 text-sm"
          >
            <p className="py-1">{notice}</p>
            <Button kind="quiet" onClick={() => store.getState().dismissNotice()}>
              Dismiss
            </Button>
          </div>
        )}
        {planError !== null && (
          <div
            role="alert"
            className="pointer-events-auto flex max-w-xl items-center gap-3 border border-rubric bg-rubric-wash py-1.5 pr-1.5 pl-3.5 text-sm font-medium text-rubric-deep"
          >
            <p>{planError}</p>
            <Button className="min-h-8 px-3" onClick={() => void store.getState().flush()}>
              Try again
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
