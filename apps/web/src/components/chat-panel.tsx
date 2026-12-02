"use client";

import { newProposals, type Plan } from "@crosswalk/contract";
import { CHAT_TEXT_MAX, type ChatDone, type ChatEntry } from "@crosswalk/contract/ai";
import Link from "next/link";
import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { ApiError, at } from "@/lib/api";
import { onlineApi, postStream } from "@/lib/api-online";
import { loadChatOpen, mergeChatPlan, readEvents, saveChatOpen } from "@/lib/chat";
import { plural } from "@/lib/format";
import { useWorkspace } from "@/lib/workspace";
import { SmallButton } from "./plan-ui";
import { Button, Problem } from "./ui";

const BROKE_OFF = "The reply stopped before it finished.";
const NOT_SAVED =
  "Your last change to the plan is not saved yet, so the message was not sent. Send it again once the plan is saved.";
const STOPPED_EARLY = `${BROKE_OFF} Send your message again.`;

/** The chat icon of the folded panel: a ruled speech box. */
function ChatIcon() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none">
      <path d="M2.5 2.5h11v8h-6l-3 3v-3h-2z" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

/**
 * The planning chat, at the left edge of the canvas, or above the output
 * pane's bar on a phone. The person describes the files in words; what the AI
 * proposes arrives dashed on the canvas, to be accepted or rejected there.
 * The conversation is the canvas's own: the command saves each finished turn
 * in canvas.json, and `signal` counts the server's word that it did.
 */
export function ChatPanel({
  sessionId,
  signal,
  connected,
}: {
  sessionId: string;
  signal: number;
  /** False while the canvas's command is not connected, so no turn could be saved. */
  connected: boolean;
}) {
  const { store, datasets } = useWorkspace();
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<ChatEntry[]>([]);
  const [restored, setRestored] = useState(false);
  const [hasKey, setHasKey] = useState<boolean | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [reply, setReply] = useState("");
  const [changes, setChanges] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const abort = useRef<AbortController | null>(null);
  const sendingRef = useRef(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setOpen(loadChatOpen(sessionId));
    setRestored(true);
  }, [sessionId]);

  useEffect(() => {
    if (restored) {
      saveChatOpen(sessionId, open);
    }
  }, [sessionId, open, restored]);

  // The saved conversation is read when the canvas opens and each time a turn is saved. A
  // turn this tab already shows is kept as it is shown.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each signal is a reason to read it again
  useEffect(() => {
    let current = true;
    onlineApi
      .chat(sessionId)
      .then((saved) => {
        if (current && !sendingRef.current) {
          setEntries((shown) => (shown.length === saved.length ? shown : saved));
        }
      })
      .catch(() => {
        // The next signal tries again; a session that is gone is reported by the page.
      });
    return () => {
      current = false;
    };
  }, [sessionId, signal]);

  // Whether the chat can be used is known from the account's keys, read each time it opens.
  useEffect(() => {
    if (!open) {
      return;
    }
    let current = true;
    onlineApi
      .aiKeys()
      .then((keys) => {
        if (current) {
          setHasKey(keys.some((key) => key.provider === "anthropic"));
        }
      })
      .catch(() => {
        // Unknown: the text box shows, and sending says what is wrong.
      });
    return () => {
      current = false;
    };
  }, [open]);

  // A reply that is cut off in the middle is not left running in the background.
  useEffect(() => () => abort.current?.abort(), []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: each new piece of the conversation scrolls it into view
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [entries.length, reply]);

  async function send(event?: FormEvent) {
    event?.preventDefault();
    const message = draft.trim();
    if (message === "" || sending) {
      return;
    }
    setProblem(null);
    setSending(true);
    sendingRef.current = true;
    setReply("");
    setChanges(0);
    setSaid("Crosswalk is writing a reply.");
    // The chat works on the saved plan, so a change still waiting is saved first.
    await store.getState().flush();
    const { plan: base, revision, dirty } = store.getState();
    if (dirty) {
      setProblem(NOT_SAVED);
      setSaid(NOT_SAVED);
      sendingRef.current = false;
      setSending(false);
      return;
    }
    const datasetIds = new Set(datasets.map((dataset) => dataset.id));
    const before = entries;
    setEntries([...before, { role: "user", text: message }]);
    setDraft("");

    const controller = new AbortController();
    abort.current = controller;
    let text = "";
    let latest: Plan | null = null;
    let done: ChatDone | null = null;
    let failure: string | null = null;
    const apply = (proposed: Plan) =>
      store.getState().change((current) => mergeChatPlan(current, base, proposed, datasetIds));
    const putBack = (why: string) => {
      setEntries(before);
      setDraft(message);
      setProblem(why);
      setSaid(why);
    };
    /**
     * Ends a reply that stopped early, because the person pressed Stop or
     * because it broke off with `failure`, the server's words when it gave
     * any. What it proposed stays on the canvas, so the turn stays in the
     * conversation and the message is not offered again. With nothing
     * proposed, and nothing written before a Stop, the message goes back in
     * the box instead.
     */
    const cutShort = (stopped: boolean, failure: string | null) => {
      if (latest !== null) {
        apply(latest);
      }
      // What it proposed and the canvas still shows dashed: not what it withdrew, and not a
      // part the merge left out.
      const proposals = newProposals(base, store.getState().plan);
      if (latest === null && (!stopped || text.trim() === "")) {
        putBack(
          stopped
            ? "Stopped. Nothing was written yet, so the message is back in the box."
            : (failure ?? STOPPED_EARLY),
        );
        return;
      }
      setEntries([
        ...before,
        { role: "user", text: message },
        { role: "assistant", text, stopped: true, proposed: proposals },
      ]);
      const why = stopped ? "Stopped." : (failure ?? BROKE_OFF);
      if (!stopped) {
        setProblem(why);
      }
      const kept =
        proposals === 0
          ? ""
          : ` ${plural(proposals, "change")} it proposed ${proposals === 1 ? "is" : "are"} dashed on the canvas.`;
      setSaid(`${why}${kept}`);
    };

    try {
      const response = await postStream(
        at(sessionId, "/chat"),
        { message, revision },
        controller.signal,
      );
      if (response.body === null) {
        throw new ApiError(STOPPED_EARLY, 0);
      }
      await readEvents(response.body, (item) => {
        if (item.event === "text") {
          text += item.data.delta;
          setReply(text);
        } else if (item.event === "plan") {
          latest = item.data.plan;
          setChanges(newProposals(base, item.data.plan));
        } else if (item.event === "done") {
          done = item.data;
        } else {
          failure = item.data.message;
        }
      });
      const finished = done as ChatDone | null;
      if (finished !== null) {
        if (finished.changed) {
          apply(finished.plan);
        }
        setEntries([
          ...before,
          { role: "user", text: message },
          finished.requested.length > 0 && !finished.refused
            ? { role: "assistant", text: finished.reply, requested: finished.requested }
            : { role: "assistant", text: finished.reply, refused: finished.refused },
        ]);
        setSaid(
          finished.refused
            ? "The assistant declined this request."
            : `Crosswalk replied: ${finished.reply}`,
        );
      } else {
        cutShort(false, failure);
      }
    } catch (error) {
      if (controller.signal.aborted) {
        cutShort(true, null);
      } else if (latest !== null) {
        cutShort(false, error instanceof Error ? error.message : null);
      } else if (error instanceof ApiError && error.status === 409) {
        const code = (error.body as { code?: string } | null)?.code;
        if (code === "no_key") {
          setHasKey(false);
        } else {
          void store.getState().load();
        }
        putBack(error.message);
      } else {
        putBack(error instanceof Error ? error.message : STOPPED_EARLY);
      }
    } finally {
      abort.current = null;
      sendingRef.current = false;
      setSending(false);
      setReply("");
      requestAnimationFrame(() => field.current?.focus());
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  }

  if (!open) {
    return (
      <div className="flex shrink-0 border-ink bg-leaf md:-order-1 max-md:items-center max-md:justify-between max-md:border-t max-md:px-4 max-md:py-2 md:w-11 md:flex-col md:items-center md:border-r md:pt-3">
        <p className="text-sm font-bold md:sr-only">Chat</p>
        <button
          type="button"
          aria-expanded={false}
          onClick={() => setOpen(true)}
          className="inline-flex h-7 items-center gap-2 border border-ink bg-leaf px-2.5 text-xs font-semibold transition-colors duration-150 hover:bg-wash md:h-auto md:flex-col md:px-1.5 md:py-2.5"
        >
          <ChatIcon />
          <span className="md:[writing-mode:vertical-rl]">Open the chat</span>
        </button>
      </div>
    );
  }

  return (
    <section
      id="chat-panel"
      aria-labelledby="chat-title"
      className="flex min-h-0 shrink-0 flex-col border-ink bg-leaf md:-order-1 max-md:max-h-[46%] max-md:border-t md:w-[21rem] md:border-r lg:w-[22.5rem]"
    >
      <header className="double-rule flex items-end gap-3 px-4 pt-3 pb-2.5">
        <div className="min-w-0 flex-1">
          <h2 id="chat-title" className="text-lg leading-6 font-bold">
            Chat
          </h2>
          <p className="text-xs text-mute">Describe the files in words.</p>
        </div>
        <SmallButton aria-expanded={true} aria-controls="chat-panel" onClick={() => setOpen(false)}>
          Hide
        </SmallButton>
      </header>

      {/* Focusable, so the conversation can be scrolled from the keyboard. */}
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region must take focus to be scrolled by keys */}
      <div tabIndex={0} className="min-h-0 flex-1 overflow-y-auto px-4 py-3 outline-offset-[-2px]">
        {entries.length === 0 && !sending && (
          <div className="flex flex-col gap-2 text-sm">
            <p>
              Say what files you want, the way you would write it in an email. The assistant
              proposes links, steps, new cards, and files, and they appear dashed on the canvas
              until you accept them.
            </p>
            <p className="text-mute">
              It sees dataset names, column names, and column profiles. It never sees a cell value.
            </p>
          </div>
        )}
        <ol aria-label="Conversation" className="flex flex-col gap-3">
          {entries.map((entry, index) => (
            // A conversation only grows at its end, so a message's place is its identity.
            // biome-ignore lint/suspicious/noArrayIndexKey: see above
            <Message key={index} entry={entry} />
          ))}
          {sending && (
            <li className="text-sm" aria-busy="true">
              <p className="text-xs font-semibold text-mute">Crosswalk</p>
              <p className="whitespace-pre-wrap break-words">
                {reply === "" ? <span className="text-mute">Writing a reply</span> : reply}
              </p>
              {changes > 0 && (
                <p className="mt-1 text-xs text-mute">
                  {plural(changes, "change")} proposed so far.
                </p>
              )}
            </li>
          )}
        </ol>
        <div ref={end} />
      </div>
      <p className="sr-only" aria-live="polite">
        {said}
      </p>

      <div className="border-t-[3px] border-double border-ink px-4 pt-3 pb-3.5">
        {!connected ? (
          <p className="text-sm text-mute">
            The chat waits for the crosswalk command, which saves the conversation in the canvas's
            folder. Start crosswalk in the folder again to carry on.
          </p>
        ) : hasKey === false ? (
          <p className="text-sm">
            The chat uses your own Anthropic key, and none is added yet.{" "}
            <Link href="/account/" className="link font-medium">
              Add one on the AI keys page
            </Link>
            .
          </p>
        ) : (
          <form onSubmit={(event) => void send(event)} className="flex flex-col gap-2">
            {problem !== null && <Problem>{problem}</Problem>}
            <label htmlFor="chat-message" className="text-xs font-semibold">
              Message
            </label>
            <textarea
              ref={field}
              id="chat-message"
              rows={2}
              maxLength={CHAT_TEXT_MAX}
              value={draft}
              disabled={sending}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={onKeyDown}
              aria-describedby="chat-hint"
              placeholder="For example: one row per case, with the firm's name from firms.csv"
              className="min-h-20 w-full resize-y max-md:min-h-14 max-md:resize-none border border-ink bg-leaf px-2.5 py-2 text-sm placeholder:text-mute disabled:opacity-55"
            />
            <div className="flex items-center gap-3">
              {sending ? (
                <Button onClick={() => abort.current?.abort()}>Stop</Button>
              ) : (
                <Button type="submit" disabled={draft.trim() === ""}>
                  Send
                </Button>
              )}
              <p id="chat-hint" className="text-xs text-mute max-md:sr-only">
                {sending
                  ? "Stop keeps what was written so far."
                  : "Enter sends, Shift+Enter starts a new line."}
              </p>
            </div>
          </form>
        )}
      </div>
    </section>
  );
}

function Message({ entry }: { entry: ChatEntry }) {
  if (entry.role === "user") {
    return (
      <li className="border-l-2 border-ink pl-3 text-sm">
        <p className="text-xs font-semibold text-mute">You</p>
        <p className="whitespace-pre-wrap break-words">{entry.text}</p>
      </li>
    );
  }
  return (
    <li className="text-sm">
      <p className="text-xs font-semibold text-mute">
        Crosswalk
        {entry.refused === true && <span className="ml-2 text-ink">Declined</span>}
        {entry.stopped === true && <span className="ml-2 text-ink">Stopped</span>}
      </p>
      {entry.refused === true ? (
        <p className="text-mute">
          The assistant declined this request, so nothing was changed. Ask in another way, or draw
          it on the canvas.
          {entry.text.trim() !== "" && (
            <span className="mt-1 block whitespace-pre-wrap break-words text-ink">
              {entry.text}
            </span>
          )}
        </p>
      ) : (
        entry.text.trim() !== "" && <p className="whitespace-pre-wrap break-words">{entry.text}</p>
      )}
      {(entry.requested ?? []).length > 0 && (
        <div className="mt-2 border border-hair bg-paper px-3 py-2 text-xs">
          <p className="font-semibold">Crosswalk cannot do this yet</p>
          <ul className="mt-1 list-disc pl-4 text-mute">
            {(entry.requested ?? []).map((request) => (
              <li key={request}>{request}</li>
            ))}
          </ul>
          <p className="mt-1 text-mute">Saved as a request in this canvas's folder.</p>
        </div>
      )}
      {entry.stopped === true && (entry.proposed ?? 0) > 0 && (
        <p className="mt-1 text-xs text-mute">
          {plural(entry.proposed ?? 0, "change")} proposed before it stopped.{" "}
          {entry.proposed === 1 ? "It is" : "They are"} dashed on the canvas.
        </p>
      )}
    </li>
  );
}
