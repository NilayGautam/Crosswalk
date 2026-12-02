"use client";

import { CANVAS_NAME_MAX, canvasNameSchema, type DatasetCard } from "@crosswalk/contract";
import type { NotRead, SessionView } from "@crosswalk/contract/folder";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { api } from "@/lib/api";
import { headerNote, plural } from "@/lib/format";
import { OFFLINE } from "@/lib/mode";
import { Button, Field, Problem } from "./ui";

const REASONS: Record<NotRead["reason"], string> = {
  format: "Not a data file",
  link: "A link",
  folder: "Not searched",
  unreadable: "Could not be opened",
  header: "Held back",
  limits: "Cannot be sent",
  hidden: "Hidden",
  locked: "Open in Office",
};

function message(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
}

export function FolderName({ children }: { children: ReactNode }) {
  return <code className="font-mono font-bold break-words text-ink">{children}</code>;
}

/** What the approval step's page is called, for a new canvas or one picked up again. */
export function approvalTitle(view: SessionView): string {
  if (view.canvas !== null) {
    return `${OFFLINE ? "Put the changed files on" : "Send the changed files to"} ${view.canvas.name}`;
  }
  return view.scan.datasets.length === 0 ? "Nothing here could be read" : "Name the canvas";
}

/**
 * What the browser does before a canvas opens: name a new canvas, with the
 * folder's name suggested, and send the files the command found, marking
 * any confidential. A canvas picked up again shows which files are new,
 * which changed, and which are gone since it was saved.
 */
export function Approval({ view, onSent }: { view: SessionView; onSent: () => Promise<void> }) {
  const resumed = view.canvas;
  const [name, setName] = useState(view.suggestedName);
  const [nameError, setNameError] = useState<string | null>(null);
  const [confidential, setConfidential] = useState<Set<string>>(
    () =>
      new Set(
        (resumed?.datasets ?? [])
          .filter((dataset) => dataset.confidential)
          .map((dataset) => dataset.key),
      ),
  );
  const [sending, setSending] = useState(false);
  const [sendProblem, setSendProblem] = useState<string | null>(null);
  const { scan } = view;

  if (resumed === null && scan.datasets.length === 0) {
    return <NotReadList items={scan.notRead} />;
  }

  function mark(card: DatasetCard): "New" | "Changed" | null {
    if (resumed === null) {
      return null;
    }
    if (scan.newKeys.includes(card.key)) {
      return "New";
    }
    return scan.changedKeys.includes(card.key) ? "Changed" : null;
  }

  function toggle(key: string, on: boolean) {
    setConfidential((current) => {
      const next = new Set(current);
      if (on) {
        next.add(key);
      } else {
        next.delete(key);
      }
      return next;
    });
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    let chosen: string | null = null;
    if (resumed === null) {
      const parsed = canvasNameSchema.safeParse(name);
      if (!parsed.success) {
        setNameError(parsed.error.issues[0]?.message ?? "Give the canvas a name.");
        return;
      }
      if (
        view.takenNames.some((taken) => taken.trim().toLowerCase() === parsed.data.toLowerCase())
      ) {
        setNameError("Another canvas in this folder has that name. Choose another one.");
        return;
      }
      chosen = parsed.data;
    }
    setNameError(null);
    setSending(true);
    setSendProblem(null);
    try {
      const keys = new Set(scan.datasets.map((card) => card.key));
      await api.approve(
        view.id,
        chosen,
        [...confidential].filter((key) => keys.has(key)),
      );
      await onSent();
    } catch (error) {
      setSendProblem(message(error));
      setSending(false);
    }
  }

  const columnCount = scan.datasets.reduce((total, card) => total + card.columns.length, 0);
  const marked = scan.datasets.filter((card) => mark(card) !== null).length;
  const missing = (resumed?.datasets ?? []).filter((dataset) =>
    scan.missingKeys.includes(dataset.key),
  );

  return (
    <form onSubmit={send} className="flex flex-col gap-10">
      {resumed === null && (
        <section aria-labelledby="name-heading">
          <h2 id="name-heading" className="double-rule pb-2 text-lg font-bold">
            Canvas
          </h2>
          <div className="mt-4 max-w-md">
            <Field
              id="canvas-name"
              label="Name of this canvas"
              value={name}
              maxLength={CANVAS_NAME_MAX}
              onChange={(change) => setName(change.target.value)}
              error={nameError}
            />
            <p className="mt-1.5 text-sm text-mute">
              It is saved in <FolderName>{view.folderName}</FolderName>, in a folder called
              crosswalk, so you can come back to it by running crosswalk there again.
            </p>
          </div>
        </section>
      )}

      {scan.datasets.length > 0 && (
        <section aria-labelledby="datasets-heading">
          <div className="double-rule flex flex-wrap items-baseline gap-x-3 pb-2">
            <h2 id="datasets-heading" className="text-lg font-bold">
              Datasets
            </h2>
            <p className="text-sm text-mute">
              {plural(scan.datasets.length, "dataset")} with {plural(columnCount, "column")}
              {marked > 0 && `, ${marked} new or changed`}
            </p>
          </div>
          <ul>
            {scan.datasets.map((card) => (
              <DatasetRow
                key={card.key}
                card={card}
                mark={mark(card)}
                confidential={confidential.has(card.key)}
                onConfidential={(on) => toggle(card.key, on)}
                disabled={sending}
              />
            ))}
          </ul>
        </section>
      )}

      {missing.length > 0 && (
        <section aria-labelledby="missing-heading">
          <div className="double-rule flex flex-wrap items-baseline gap-x-3 pb-2">
            <h2 id="missing-heading" className="text-lg font-bold">
              Missing
            </h2>
            <p className="text-sm text-mute">
              Gone from the folder, or no longer readable, since the canvas was saved. Their cards
              stay on the canvas.
            </p>
          </div>
          <ul>
            {missing.map((dataset) => (
              <li key={dataset.key} className="border-b border-hair py-3">
                <span className="font-mono text-sm font-bold break-words">{dataset.path}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {scan.notRead.length > 0 && <NotReadList items={scan.notRead} />}

      <div className="flex flex-col items-start gap-3">
        {!view.connected && (
          <Problem>
            The crosswalk command for this canvas is not connected, so nothing can be{" "}
            {OFFLINE ? "put on the canvas" : "sent"}. Start crosswalk in the folder again.
          </Problem>
        )}
        {sendProblem !== null && <Problem>{sendProblem}</Problem>}
        <Button
          type="submit"
          kind="primary"
          className="min-h-11"
          busy={sending}
          busyLabel={OFFLINE ? "Putting them on" : "Sending"}
          disabled={!view.connected}
        >
          {OFFLINE ? "Put on the canvas" : "Send"}
        </Button>
      </div>
    </form>
  );
}

function DatasetRow({
  card,
  mark,
  confidential,
  onConfidential,
  disabled,
}: {
  card: DatasetCard;
  mark: "New" | "Changed" | null;
  confidential: boolean;
  onConfidential: (on: boolean) => void;
  disabled: boolean;
}) {
  const inputId = useId();
  const hintId = useId();
  const note = headerNote(card);
  return (
    <li className="border-b border-hair py-4">
      <div className="flex flex-col gap-y-1 sm:flex-row sm:items-baseline">
        <div className="flex min-w-0 items-baseline gap-2">
          <h3 className="min-w-0 font-mono text-base font-bold break-words">{card.name}</h3>
          {mark !== null && (
            <span className="shrink-0 border border-ink px-1.5 text-xs leading-5 font-semibold">
              {mark}
            </span>
          )}
        </div>
        <span className="leader hidden sm:block" aria-hidden="true" />
        <span className="shrink-0 text-sm text-mute">
          {plural(card.rowCount, "row")}, {plural(card.columns.length, "column")}
        </span>
      </div>
      {card.path !== card.name && (
        <p className="mt-0.5 font-mono text-sm break-words text-mute">{card.path}</p>
      )}
      {note !== null && <p className="mt-0.5 text-sm text-mute">{note}</p>}
      <ul aria-label={`Columns of ${card.name}`} className="mt-2 flex flex-wrap gap-x-4 gap-y-0.5">
        {card.columns.map((column, index) => (
          // Two columns can share a name, so the position keeps them apart.
          // biome-ignore lint/suspicious/noArrayIndexKey: the order of columns never changes
          <li key={index} className="text-sm">
            {column.name.trim() === "" ? (
              <span className="text-mute">(no name)</span>
            ) : (
              <span className="font-mono">{column.name}</span>
            )}
          </li>
        ))}
      </ul>
      <div className="mt-3 flex items-baseline gap-2 text-sm">
        <input
          id={inputId}
          type="checkbox"
          checked={confidential}
          disabled={disabled}
          onChange={(event) => onConfidential(event.target.checked)}
          aria-label={`Confidential: ${card.name}`}
          aria-describedby={hintId}
          className="size-4 shrink-0 translate-y-0.5 cursor-pointer accent-ink"
        />
        <p>
          <label htmlFor={inputId} className="cursor-pointer font-semibold">
            Confidential
          </label>{" "}
          <span id={hintId} className="text-mute">
            {OFFLINE
              ? "The mark covers every column of this file and stays on the canvas, so it stays protected if the canvas is opened online."
              : "Its cell values are never sent to an AI model. A step can send a token for each value instead, if you choose that."}
          </span>
        </p>
      </div>
    </li>
  );
}

export function NotReadList({ items }: { items: NotRead[] }) {
  if (items.length === 0) {
    return null;
  }
  return (
    <section aria-labelledby="not-read-heading">
      <div className="double-rule flex flex-wrap items-baseline gap-x-3 pb-2">
        <h2 id="not-read-heading" className="text-lg font-bold">
          Not read
        </h2>
        <p className="text-sm text-mute">
          {OFFLINE
            ? "Only their names and why they were left out are shown."
            : "Only their names and why they were left out are sent."}
        </p>
      </div>
      <ul>
        {items.map((item) => (
          <li key={`${item.path}:${item.reason}`} className="border-b border-hair py-3">
            <div className="flex flex-col gap-y-0.5 sm:flex-row sm:items-baseline">
              <span className="min-w-0 font-mono text-sm font-bold break-words">{item.path}</span>
              <span className="leader hidden sm:block" aria-hidden="true" />
              <span className="shrink-0 text-sm font-semibold">{REASONS[item.reason]}</span>
            </div>
            <p className="mt-0.5 max-w-[62ch] text-sm text-mute">{item.detail}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
