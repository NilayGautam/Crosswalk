"use client";

import { useEffect, useRef, useState } from "react";

/**
 * A command that breaks only between its words, or inside an address after a
 * slash or a dot, so a narrow box never splits a flag like "-c" or a word in two.
 */
function Wrapped({ text }: { text: string }) {
  return text.split(" ").map((word, index) => {
    const key = `${index}-${word}`;
    const space = index > 0 ? " " : "";
    if (!word.includes("://")) {
      return (
        <span key={key}>
          {space}
          <span className="whitespace-nowrap">{word}</span>
        </span>
      );
    }
    // Each piece is keyed by where it starts in the word, which is unique.
    const pieces: { start: number; part: string }[] = [];
    let start = 0;
    for (const part of word.split(/(?<=[./])/)) {
      pieces.push({ start, part });
      start += part.length;
    }
    return (
      <span key={key}>
        {space}
        {pieces.map(({ start: at, part }) => (
          <span key={at}>
            {part}
            {at + part.length < word.length && <wbr />}
          </span>
        ))}
      </span>
    );
  });
}

export function Command({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) {
        clearTimeout(timer.current);
      }
    },
    [],
  );

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      timer.current = setTimeout(() => setCopied(false), 1800);
    } catch {
      // Without clipboard access the command can still be selected by hand.
    }
  }

  return (
    <div className="mt-2 flex items-stretch border border-ink bg-paper">
      <code className="min-w-0 flex-1 px-3 py-2 font-mono text-base">
        <Wrapped text={text} />
      </code>
      <button
        type="button"
        onClick={copy}
        aria-label={`Copy the command ${label}`}
        className="w-18 shrink-0 border-l border-ink bg-leaf px-3 text-sm font-semibold transition-colors duration-150 hover:bg-wash"
      >
        <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
      </button>
    </div>
  );
}

export const INSTALL_COMMAND =
  "curl -LsSf https://github.com/NilayGautam/Crosswalk/releases/latest/download/install.sh | sh";

const INSTALL_STEP = {
  title: "Install the command line tool, once",
  body: "Open a terminal and run this. It works on macOS and Linux.",
  command: INSTALL_COMMAND,
};

const STEPS = [
  INSTALL_STEP,
  {
    title: "Run it in your data folder",
    body: "Open a terminal in the folder that holds your data files and run this. It links the computer through this site if it needs to, lets you pick up a canvas saved there or start a new one, and opens it here.",
    command: "crosswalk",
  },
];

/**
 * How to start: install the command once, then run it in a data folder.
 * Someone who has linked a computer installed it already, so for them the
 * install step folds away under "Install crosswalk on another computer".
 */
export function LinkSteps({ installed = false }: { installed?: boolean }) {
  const steps = installed ? STEPS.filter((step) => step !== INSTALL_STEP) : STEPS;
  return (
    <section
      aria-labelledby="link-steps-title"
      className="w-full max-w-lg border border-ink bg-leaf"
    >
      <h2 id="link-steps-title" className="double-rule px-6 pt-5 pb-4 text-xl font-bold">
        Open a canvas
      </h2>
      <ol className="flex flex-col gap-5 px-6 py-5">
        {steps.map((step, index) => (
          <li key={step.command} className="grid grid-cols-[1.75rem_1fr] items-baseline">
            <span className="font-bold" aria-hidden="true">
              {index + 1}.
            </span>
            <div className="min-w-0">
              <h3 className="font-semibold">{step.title}</h3>
              <p className="text-sm text-mute">{step.body}</p>
              <Command text={step.command} label={step.command} />
            </div>
          </li>
        ))}
      </ol>
      {installed && (
        <details className="group border-t border-hair px-6 py-3">
          <summary className="cursor-pointer text-sm font-medium underline-offset-4 marker:text-mute hover:underline">
            Install crosswalk on another computer
          </summary>
          <p className="mt-2 text-sm text-mute">{INSTALL_STEP.body} Run it again to update.</p>
          <Command text={INSTALL_STEP.command} label="to install crosswalk" />
        </details>
      )}
      <p className="border-t border-hair px-6 py-4 text-sm text-mute">
        Only file names, column names, and a profile of each column are sent, and only while the
        command runs. Each canvas is saved in its data folder, in a folder called crosswalk.
      </p>
    </section>
  );
}
