"use client";

import { Fragment, useEffect } from "react";
import { TOOLS, type Tool, toolForKey, toolOf } from "@/lib/tools";
import { useCanvasUi } from "@/lib/workspace";
import { ToolIcon } from "./tool-icons";

/** Whether a key press belongs to a field being typed in rather than to the canvas. */
function typing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  return (
    target.isContentEditable ||
    target.closest("input, textarea, select, [role='dialog'] [contenteditable]") !== null
  );
}

/**
 * The shortcuts: a tool's letter picks it up, and Escape puts it down again
 * for Move, wherever the focus is but in a field being typed in.
 */
export function useToolShortcuts(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) {
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        typing(event.target)
      ) {
        return;
      }
      const ui = useCanvasUi.getState();
      if (event.key === "Escape") {
        if (ui.tool !== "move" || ui.picked !== null) {
          ui.setTool("move");
          ui.announce("Move is in hand.");
        }
        return;
      }
      if (event.key.length !== 1) {
        return;
      }
      const tool = toolForKey(event.key);
      if (tool === null) {
        return;
      }
      event.preventDefault();
      if (!tool.enabled) {
        ui.announce(`${tool.name} comes with AI steps in v3.`);
        return;
      }
      ui.setTool(tool.id);
      ui.announce(`${tool.name} is in hand. ${tool.hint}`);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled]);
}

/**
 * The toolbar: one square per tool, grouped by what the tools do, with the
 * shortcut printed in each. The tool in hand is filled in Ink and named
 * beside the toolbar with what to do next, so it never rests on fill alone.
 */
export function Toolbar({ readOnly }: { readOnly: boolean }) {
  const active = useCanvasUi((state) => state.tool);
  const setTool = useCanvasUi((state) => state.setTool);
  const picked = useCanvasUi((state) => state.picked);
  const current = toolOf(active);
  const groups = [...new Set(TOOLS.map((tool) => tool.group))];

  return (
    <div className="flex flex-wrap items-stretch border-b border-ink bg-leaf">
      <div
        role="toolbar"
        aria-label="Tools"
        aria-orientation="horizontal"
        className="flex max-w-full min-w-0 shrink-0 items-stretch overflow-x-auto"
      >
        {groups.map((group, index) => (
          <Fragment key={group}>
            {index > 0 && <span aria-hidden="true" className="my-2 w-px shrink-0 bg-hair" />}
            <div className="flex shrink-0 px-1 py-1">
              {TOOLS.filter((tool) => tool.group === group).map((tool) => (
                <ToolButton
                  key={tool.id}
                  tool={tool}
                  active={tool.id === active}
                  disabled={readOnly && tool.id !== "move"}
                  onChoose={() => setTool(tool.id)}
                />
              ))}
            </div>
          </Fragment>
        ))}
      </div>
      <p
        className="flex min-w-0 grow basis-72 items-center gap-2 px-3 py-1.5 text-sm max-md:text-xs"
        aria-live="polite"
      >
        <span className="shrink-0 font-bold">{current.name}</span>
        <span className="min-w-0 text-mute max-md:truncate">
          {picked !== null && (active === "link" || active === "bring")
            ? active === "link"
              ? "Now click a column of another card. Escape lets go."
              : "Now drop it on another card, or click one. Escape lets go."
            : current.hint}
        </span>
      </p>
    </div>
  );
}

function ToolButton({
  tool,
  active,
  disabled,
  onChoose,
}: {
  tool: Tool;
  active: boolean;
  disabled: boolean;
  onChoose: () => void;
}) {
  const off = !tool.enabled || disabled;
  const label = tool.enabled
    ? `${tool.name} (${tool.key})`
    : `${tool.name} (${tool.key}), comes with AI steps in v3`;
  return (
    <button
      type="button"
      aria-pressed={active}
      aria-disabled={off || undefined}
      aria-keyshortcuts={tool.key}
      aria-label={label}
      title={tool.enabled ? `${tool.name}, ${tool.key}` : `${tool.name} comes with AI steps in v3`}
      data-tool={tool.id}
      className={`relative grid size-9 shrink-0 place-items-center ${
        active ? "bg-ink text-leaf" : "text-ink hover:bg-wash"
      } ${off ? "cursor-not-allowed opacity-55 hover:bg-transparent" : ""}`}
      onClick={() => {
        if (!off) {
          onChoose();
        }
      }}
    >
      <ToolIcon tool={tool.id} />
      <span
        aria-hidden="true"
        className={`absolute right-0.5 bottom-0 text-[0.625rem] leading-3 font-semibold ${
          active ? "text-leaf" : "text-mute"
        }`}
      >
        {tool.key}
      </span>
    </button>
  );
}
