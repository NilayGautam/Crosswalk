"use client";

import { liveColumns, resolveColumn } from "@crosswalk/contract";
import { useState } from "react";
import { columnName, type Picked, useCanvasUi, useReader, useWorkspace } from "@/lib/workspace";
import { ToolPanel } from "./panel";

/**
 * The keyboard path of a tool that needs a second column or card: Link asks
 * for a column of another card, Bring over for the card to bring onto. A
 * search field narrows the list, and each entry joins its name to its card
 * with a dotted leader.
 */
export function ChoosePanel({ tool, picked }: { tool: "link" | "bring"; picked: Picked }) {
  const reader = useReader();
  const { linkColumns } = useWorkspace();
  const [query, setQuery] = useState("");
  const from = resolveColumn(reader.final(picked.cardId), picked.columnId);
  const others = reader.cards.filter((info) => info.card.id !== picked.cardId);
  const wanted = query.trim().toLowerCase();
  const close = () => {
    const ui = useCanvasUi.getState();
    ui.openPanel(null);
    ui.pick(null);
  };
  const entries =
    tool === "link"
      ? others.flatMap((info) =>
          liveColumns(reader.final(info.card.id)).map((column) => ({
            key: `${info.card.id}\u0000${column.id}`,
            name: columnName(column.name),
            card: info.name,
            choose: () => {
              useCanvasUi.getState().pick(null);
              linkColumns(picked, { cardId: info.card.id, columnId: column.id });
            },
          })),
        )
      : others.map((info) => ({
          key: info.card.id,
          name: info.name,
          card: "",
          choose: () => {
            const ui = useCanvasUi.getState();
            ui.pick(null);
            ui.openPanel({
              kind: "bring",
              near: info.card.id,
              far: picked.cardId,
              columns: [picked.columnId],
              fileId: null,
            });
          },
        }));
  const shown = entries.filter(
    (entry) => wanted === "" || `${entry.name} ${entry.card}`.toLowerCase().includes(wanted),
  );
  return (
    <ToolPanel
      label={tool === "link" ? "Link with" : "Bring onto"}
      title={tool === "link" ? "Link with" : "Bring onto"}
      subtitle={
        <>
          <span className="font-mono text-ink">{columnName(from?.name ?? "")}</span> of{" "}
          {reader.name(picked.cardId)}
        </>
      }
      onClose={close}
    >
      <label htmlFor="choose-search" className="text-xs font-semibold">
        {tool === "link" ? "Find a column" : "Find a card"}
      </label>
      <input
        id="choose-search"
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        className="mt-1 min-h-9 w-full border border-ink bg-leaf px-2 text-sm"
      />
      <ul className="mt-3 flex flex-col">
        {shown.map((entry) => (
          <li key={entry.key} className="border-t border-hair first:border-t-0">
            <button
              type="button"
              className="flex w-full items-baseline px-1 py-1.5 text-left text-sm hover:bg-wash"
              onClick={entry.choose}
            >
              <span className={`min-w-0 truncate ${tool === "link" ? "font-mono" : ""}`}>
                {entry.name}
              </span>
              {entry.card !== "" && (
                <>
                  <span className="leader" aria-hidden="true" />
                  <span className="shrink-0 text-xs text-mute">{entry.card}</span>
                </>
              )}
            </button>
          </li>
        ))}
        {shown.length === 0 && <li className="py-2 text-sm text-mute">Nothing matches.</li>}
      </ul>
    </ToolPanel>
  );
}
