"use client";

import {
  Fragment,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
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

const TIP_DELAY_MS = 350;
const TIP_WIDTH = 288;

/** Which tool's tip shows, and where under the toolbar it starts. */
interface Tip {
  tool: Tool;
  left: number;
}

/**
 * The toolbar: one button per tool, its mark over its name, grouped by what
 * the tools do. Pointing at a tool, or reaching it with the keyboard, shows a
 * tip with its name, its key, and what it does. The tool in hand is filled in
 * Ink and named beside the toolbar with what to do next, so it never rests on
 * fill alone. The arrow keys, Home, and End move between the tools.
 */
export function Toolbar({ readOnly }: { readOnly: boolean }) {
  const active = useCanvasUi((state) => state.tool);
  const setTool = useCanvasUi((state) => state.setTool);
  const picked = useCanvasUi((state) => state.picked);
  const current = toolOf(active);
  const groups = [...new Set(TOOLS.map((tool) => tool.group))];
  const tipId = useId();
  const frame = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [tip, setTip] = useState<Tip | null>(null);

  const clearTimer = useCallback(() => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);
  useEffect(() => clearTimer, [clearTimer]);

  const tipFor = (tool: Tool, button: HTMLElement): Tip => {
    const outer = frame.current?.getBoundingClientRect();
    const box = button.getBoundingClientRect();
    if (outer === undefined) {
      return { tool, left: 0 };
    }
    const room = Math.max(8, outer.width - TIP_WIDTH - 8);
    return { tool, left: Math.min(Math.max(box.left - outer.left, 8), room) };
  };
  const show = (tool: Tool, button: HTMLElement, wait: boolean) => {
    clearTimer();
    if (!wait || tip !== null) {
      setTip(tipFor(tool, button));
      return;
    }
    timer.current = setTimeout(() => setTip(tipFor(tool, button)), TIP_DELAY_MS);
  };
  const hide = () => {
    clearTimer();
    setTip(null);
  };
  // Leaving one tool for its neighbour keeps the tip up, so it follows the pointer at once.
  const leave = () => {
    clearTimer();
    timer.current = setTimeout(() => setTip(null), 100);
  };

  // The tool in hand stays in sight on a narrow toolbar, however it was picked up.
  useEffect(() => {
    strip.current
      ?.querySelector<HTMLElement>(`[data-tool="${active}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      hide();
    }
    const buttons = [...(strip.current?.querySelectorAll<HTMLElement>("[data-tool]") ?? [])];
    const at = buttons.indexOf(document.activeElement as HTMLElement);
    if (at < 0) {
      return;
    }
    const next =
      event.key === "ArrowRight"
        ? (at + 1) % buttons.length
        : event.key === "ArrowLeft"
          ? (at - 1 + buttons.length) % buttons.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? buttons.length - 1
              : null;
    if (next === null) {
      return;
    }
    event.preventDefault();
    buttons[next]?.focus();
  };

  return (
    <div ref={frame} className="relative flex flex-wrap items-stretch border-b border-ink bg-leaf">
      <div
        ref={strip}
        role="toolbar"
        aria-label="Tools"
        aria-orientation="horizontal"
        className="flex max-w-full min-w-0 shrink-0 items-stretch overflow-x-auto"
        onKeyDown={onKeyDown}
        onScroll={hide}
      >
        {groups.map((group, index) => (
          <Fragment key={group}>
            {index > 0 && <span aria-hidden="true" className="my-2 w-px shrink-0 bg-hair" />}
            <div className="flex shrink-0 gap-px px-1 py-1">
              {TOOLS.filter((tool) => tool.group === group).map((tool) => (
                <ToolButton
                  key={tool.id}
                  tool={tool}
                  active={tool.id === active}
                  disabled={readOnly && tool.id !== "move"}
                  described={tip?.tool.id === tool.id ? tipId : undefined}
                  onChoose={() => {
                    hide();
                    setTool(tool.id);
                  }}
                  onShow={(button, wait) => show(tool, button, wait)}
                  onLeave={leave}
                  onHide={hide}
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
      {tip !== null && (
        <div
          id={tipId}
          role="tooltip"
          className="pointer-events-none absolute top-full z-40 mt-1 flex flex-col gap-0.5 bg-ink px-2.5 py-1.5 text-xs text-leaf"
          style={{ left: tip.left, maxWidth: TIP_WIDTH }}
        >
          <span className="flex items-center gap-2 font-semibold">
            {tip.tool.name}
            <kbd className="inline-grid h-4 min-w-4 place-items-center border border-leaf/60 px-0.5 font-sans text-[0.625rem] leading-none font-semibold">
              {tip.tool.key}
            </kbd>
          </span>
          <span className="text-leaf/80">
            {tip.tool.enabled ? tip.tool.hint : "Comes with AI steps in v3."}
          </span>
        </div>
      )}
    </div>
  );
}

function ToolButton({
  tool,
  active,
  disabled,
  described,
  onChoose,
  onShow,
  onLeave,
  onHide,
}: {
  tool: Tool;
  active: boolean;
  disabled: boolean;
  described: string | undefined;
  onChoose: () => void;
  onShow: (button: HTMLElement, wait: boolean) => void;
  onLeave: () => void;
  onHide: () => void;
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
      aria-describedby={described}
      tabIndex={active ? 0 : -1}
      data-tool={tool.id}
      className={`flex h-11 min-w-11 shrink-0 flex-col items-center justify-center gap-1 px-1.5 ${
        active
          ? "bg-ink text-leaf"
          : off
            ? "cursor-not-allowed text-ink opacity-55"
            : "text-ink hover:bg-wash"
      }`}
      onPointerEnter={(event) => {
        if (event.pointerType !== "touch") {
          onShow(event.currentTarget, true);
        }
      }}
      onPointerLeave={onLeave}
      onFocus={(event) => {
        if (event.currentTarget.matches(":focus-visible")) {
          onShow(event.currentTarget, false);
        }
      }}
      onBlur={onHide}
      onClick={() => {
        if (!off) {
          onChoose();
        } else {
          onHide();
        }
      }}
    >
      <ToolIcon tool={tool.id} />
      <span
        aria-hidden="true"
        className="text-[0.6875rem] leading-none font-medium whitespace-nowrap"
      >
        {tool.name}
      </span>
    </button>
  );
}
