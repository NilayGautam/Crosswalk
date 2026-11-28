"use client";

import { CARD_WIDTH, cardHeight, type Dataset } from "@crosswalk/contract";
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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api";
import { plural } from "@/lib/format";
import { createPlanStore } from "@/lib/plan-store";
import { type RunFlow, useRunFlow } from "@/lib/run-flow";
import type { SessionSignals } from "@/lib/use-session";
import { columnName, useCanvasUi, usePlan, useWorkspace, WorkspaceProvider } from "@/lib/workspace";
import { ChatPanel } from "./chat-panel";
import { DatasetCard, type DatasetNode, handleId, handleIndex } from "./dataset-card";
import { type MatchEdge, MatchLine } from "./match-edge";
import { MatchPanel } from "./match-panel";
import { OutputArea } from "./output-area";
import { OutputLine } from "./output-line";
import { Button } from "./ui";

const NODE_TYPES: NodeTypes = { dataset: DatasetCard };
const EDGE_TYPES: EdgeTypes = { match: MatchLine };
const SAVE_DELAY_MS = 350;
const FIRST_CARD_MARGIN = 16;
// A fit never shrinks cards past the point where their column names can be read.
const FIT_OPTIONS = { padding: 0.12, minZoom: 0.9, maxZoom: 1, duration: 300 };

interface CanvasProps {
  sessionId: string;
  datasets: Dataset[];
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
    useCanvasUi.setState({
      openMatchId: null,
      pointedColumnId: null,
      selectedColumnId: null,
      announcement: "",
    });
  }, [sessionId]);

  return (
    <WorkspaceProvider store={store} datasets={datasets}>
      <ReactFlowProvider>
        <Workspace
          sessionId={sessionId}
          datasets={datasets}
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
  connected,
  onRemoved,
  run,
  chatSignal,
}: Pick<CanvasProps, "sessionId" | "datasets" | "connected" | "onRemoved"> & {
  run: RunFlow;
  chatSignal: number;
}) {
  const root = useRef<HTMLDivElement>(null);
  const announcement = useCanvasUi((state) => state.announcement);
  return (
    <div ref={root} className="relative flex h-full w-full flex-col md:flex-row">
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        {!connected && (
          <p role="status" className="border-b border-ink bg-leaf px-4 py-2 text-sm">
            The crosswalk command for this canvas is not connected, so nothing can be changed. Start
            crosswalk in its folder again to carry on.
          </p>
        )}
        <div className="relative min-h-0 flex-1">
          <CardsCanvas
            sessionId={sessionId}
            datasets={datasets}
            connected={connected}
            onRemoved={onRemoved}
          />
          <MatchPanel />
        </div>
      </div>
      <ChatPanel sessionId={sessionId} signal={chatSignal} connected={connected} />
      <OutputArea run={run} />
      <OutputLine root={root} />
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
    </div>
  );
}

function CardsCanvas({
  sessionId,
  datasets,
  connected,
  onRemoved,
}: Pick<CanvasProps, "sessionId" | "datasets" | "connected" | "onRemoved">) {
  const [nodes, setNodes, applyChanges] = useNodesState<DatasetNode>([]);
  const [arrivals, setArrivals] = useState<string[]>([]);
  const [saveFailed, setSaveFailed] = useState(false);
  const flow = useReactFlow<DatasetNode>();
  const initialized = useNodesInitialized();
  const connecting = useConnection((connection) => connection.inProgress);
  const { matchColumns, store } = useWorkspace();
  const matches = usePlan((state) => state.plan.matches);
  const notice = usePlan((state) => state.notice);
  const planError = usePlan((state) => (state.status === "ready" ? state.error : null));
  const openMatch = useCanvasUi((state) => state.openMatch);
  const seen = useRef<Set<string> | null>(null);
  const fitted = useRef(false);
  const pending = useRef(
    new Map<string, { timer: ReturnType<typeof setTimeout>; send: () => void }>(),
  );

  const remove = useCallback(
    async (datasetId: string) => {
      await api.removeDataset(sessionId, datasetId);
      await onRemoved();
    },
    [sessionId, onRemoved],
  );

  // The server's list decides which cards exist. Where a card sits is decided
  // here, so a refresh never pulls a card out from under the pointer.
  useEffect(() => {
    const known = seen.current;
    const fresh = known === null ? [] : datasets.filter((item) => !known.has(item.id));
    seen.current = new Set(datasets.map((item) => item.id));
    if (fresh.length > 0) {
      setArrivals((current) => [...current, ...fresh.map((item) => item.id)]);
    }
    setNodes((current) => {
      const byId = new Map(current.map((node) => [node.id, node]));
      return datasets.map((item): DatasetNode => {
        const existing = byId.get(item.id);
        return {
          ...existing,
          id: item.id,
          type: "dataset",
          position: existing?.position ?? { x: item.x, y: item.y },
          ariaLabel: `Dataset ${item.name}. Press Enter to select it, then use the arrow keys to move it.`,
          data: {
            dataset: item,
            arrived: existing?.data.arrived ?? fresh.includes(item),
            onRemove: remove,
            readOnly: !connected,
          },
        };
      });
    });
  }, [datasets, remove, setNodes, connected]);

  // A match line runs between the facing sides of its two cards.
  const edges = useMemo(() => {
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const named = new Map(datasets.map((item) => [item.id, item]));
    return matches.flatMap((match): MatchEdge[] => {
      const leftNode = byId.get(match.left.datasetId);
      const rightNode = byId.get(match.right.datasetId);
      const leftData = named.get(match.left.datasetId);
      const rightData = named.get(match.right.datasetId);
      if (!leftNode || !rightNode || !leftData || !rightData) {
        return [];
      }
      const leftIndex = leftData.columns.findIndex((item) => item.name === match.left.column);
      const rightIndex = rightData.columns.findIndex((item) => item.name === match.right.column);
      if (leftIndex < 0 || rightIndex < 0) {
        return [];
      }
      const leftFirst = leftNode.position.x <= rightNode.position.x;
      const obstacles = nodes
        .filter((node) => node.id !== leftNode.id && node.id !== rightNode.id)
        .map((node) => ({
          ...node.position,
          width: node.measured?.width ?? CARD_WIDTH,
          height: node.measured?.height ?? cardHeight(node.data.dataset.columns.length),
        }));
      return [
        {
          id: match.id,
          type: "match",
          ariaLabel: `Line of match ${match.number}`,
          source: leftNode.id,
          sourceHandle: handleId(leftFirst ? "right" : "left", leftIndex),
          target: rightNode.id,
          targetHandle: handleId(leftFirst ? "left" : "right", rightIndex),
          data: {
            match,
            obstacles,
            description: `Match ${match.number}: ${columnName(match.left.column)} of ${leftData.name} and ${columnName(match.right.column)} of ${rightData.name}`,
          },
        },
      ];
    });
  }, [matches, nodes, datasets]);

  const onConnect = useCallback(
    (connection: Connection) => {
      const left = datasets.find((item) => item.id === connection.source);
      const right = datasets.find((item) => item.id === connection.target);
      const leftColumn = left?.columns[handleIndex(connection.sourceHandle) ?? -1];
      const rightColumn = right?.columns[handleIndex(connection.targetHandle) ?? -1];
      if (left && right && leftColumn && rightColumn) {
        matchColumns(
          { datasetId: left.id, column: leftColumn.name },
          { datasetId: right.id, column: rightColumn.name },
        );
      }
    },
    [datasets, matchColumns],
  );

  // The first time cards are on screen, bring them all into view. On a small
  // window they cannot all fit at a readable size, so start at the first card
  // instead of at the middle of the layout, which may be empty space.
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
      const zoom = 1;
      const bounds = flow.getNodesBounds(flow.getNodes());
      const tooWide = bounds.width * zoom > pane.clientWidth;
      const tooTall = bounds.height * zoom > pane.clientHeight;
      if (tooWide || tooTall) {
        const view = flow.getViewport();
        void flow.setViewport({
          x: tooWide ? FIRST_CARD_MARGIN - bounds.x * zoom : view.x,
          y: FIRST_CARD_MARGIN - bounds.y * zoom,
          zoom,
        });
      }
    });
  }, [initialized, nodes.length, flow]);

  // A move still waiting to be saved is sent at once when the canvas or the
  // page goes away, so leaving right after a drag does not lose it.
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

  const save = useCallback(
    (id: string, x: number, y: number) => {
      const moves = pending.current;
      const waiting = moves.get(id);
      if (waiting !== undefined) {
        clearTimeout(waiting.timer);
      }
      const send = () => {
        moves.delete(id);
        api.moveDataset(sessionId, id, x, y).then(
          () => setSaveFailed(false),
          () => setSaveFailed(true),
        );
      };
      moves.set(id, { timer: setTimeout(send, SAVE_DELAY_MS), send });
    },
    [sessionId],
  );

  const onNodesChange = useCallback(
    (changes: NodeChangeset<DatasetNode>) => {
      applyChanges(changes);
      for (const change of changes.getByType("position")) {
        // A drag reports many positions and only the last one is worth keeping.
        // A move with the arrow keys reports each step as final.
        if (change.dragging !== true && change.position) {
          save(change.id, change.position.x, change.position.y);
        }
      }
    },
    [applyChanges, save],
  );

  const arrivedNodes = useMemo(
    () => nodes.filter((node) => arrivals.includes(node.id)),
    [nodes, arrivals],
  );

  return (
    <div className={`relative h-full w-full ${connecting ? "is-connecting" : ""}`}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        nodesDraggable={connected}
        nodesConnectable={connected}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        connectionMode={ConnectionMode.Loose}
        onConnect={onConnect}
        isValidConnection={(connection) => connection.source !== connection.target}
        onEdgeClick={(_event, edge) => openMatch(edge.id)}
        connectionLineStyle={{ stroke: "var(--color-ink)", strokeWidth: 2 }}
        edgesFocusable={false}
        // Lines and their labels stay under the cards. The card in use is
        // raised by the stylesheet instead.
        zIndexMode="manual"
        deleteKeyCode={null}
        minZoom={0.2}
        maxZoom={1.5}
        defaultViewport={{ x: 48, y: 48, zoom: 1 }}
        nodeDragThreshold={2}
        aria-label="Canvas of datasets"
      >
        <Controls showInteractive={false} position="bottom-left" fitViewOptions={FIT_OPTIONS} />
      </ReactFlow>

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
