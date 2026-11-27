"use client";

import { AI_PROVIDERS, type AiKeySummary, type AiProvider } from "@crosswalk/contract/ai";
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import { Page } from "@/components/top-bar";
import { Button, Problem, Skeleton } from "@/components/ui";
import { api } from "@/lib/api";
import { timeAgo } from "@/lib/format";
import { useAccount } from "@/lib/session";

const PROVIDERS: Record<AiProvider, { name: string; use: string }> = {
  anthropic: {
    name: "Anthropic",
    use: "Used by the chat on the canvas, which plans the output file with you.",
  },
  openai: {
    name: "OpenAI",
    use: "Not used in this version. Later versions use it for AI steps such as matching names.",
  },
  typesafe: {
    name: "TypeSafe",
    use: "Not used in this version. Later versions use it for AI steps such as matching names.",
  },
};

function message(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
}

export default function AccountPage() {
  const account = useAccount();
  const [keys, setKeys] = useState<AiKeySummary[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setKeys(await api.aiKeys());
      setProblem(null);
    } catch (error) {
      setProblem(message(error));
    }
  }, []);

  useEffect(() => {
    if (account !== null) {
      void load();
    }
  }, [account, load]);

  return (
    <Page
      account={account}
      title="AI keys"
      lede="Add your own key for each AI provider once, and it works in every project. A key is stored sealed and is never shown again after you save it, only its last four characters."
    >
      <h2 className="double-rule pb-2 text-lg font-bold">Your keys</h2>
      {problem !== null && (
        <div className="mt-4 flex flex-col items-start gap-3">
          <Problem>{problem}</Problem>
          <Button onClick={() => void load()}>Try again</Button>
        </div>
      )}
      {problem === null && keys === null && (
        <div aria-busy="true">
          <span className="sr-only">Loading your keys</span>
          {AI_PROVIDERS.map((provider) => (
            <div key={provider} className="border-b border-hair py-4">
              <Skeleton className="h-5 w-2/5" />
            </div>
          ))}
        </div>
      )}
      {keys !== null && (
        <ul>
          {AI_PROVIDERS.map((provider) => (
            <KeyRow
              key={provider}
              provider={provider}
              saved={keys.find((item) => item.provider === provider) ?? null}
              onChanged={(next) =>
                setKeys((current) => [
                  ...(current ?? []).filter((item) => item.provider !== provider),
                  ...(next === null ? [] : [next]),
                ])
              }
            />
          ))}
        </ul>
      )}
    </Page>
  );
}

function KeyRow({
  provider,
  saved,
  onChanged,
}: {
  provider: AiProvider;
  saved: AiKeySummary | null;
  onChanged: (key: AiKeySummary | null) => void;
}) {
  const { name, use } = PROVIDERS[provider];
  const [mode, setMode] = useState<"idle" | "editing" | "removing">("idle");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement>(null);

  function close() {
    setMode("idle");
    setError(null);
    // Focus goes back to the button that opened the form or the question.
    requestAnimationFrame(() => opener.current?.focus());
  }

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await api.removeAiKey(provider);
      onChanged(null);
      setNote(null);
      close();
    } catch (caught) {
      setError(message(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="border-b border-hair py-4">
      <div className="flex flex-col gap-y-1 sm:flex-row sm:items-baseline">
        <h3 className="text-lg font-bold">{name}</h3>
        <span className="leader hidden sm:block" aria-hidden="true" />
        <p className="shrink-0 text-sm text-mute">
          {saved === null ? (
            "Not added"
          ) : (
            <>
              Added {timeAgo(saved.addedAt)}, ending in{" "}
              <span className="font-mono font-bold text-ink">{saved.last4}</span>
            </>
          )}
        </p>
      </div>
      <p className="mt-1 max-w-[62ch] text-sm">{use}</p>
      {note !== null && mode === "idle" && (
        <p className="mt-2 text-sm text-mute" role="status">
          {note}
        </p>
      )}

      {mode === "idle" && (
        <div className="mt-2 flex gap-5">
          <button
            ref={opener}
            type="button"
            className="link text-sm"
            onClick={() => setMode("editing")}
            aria-label={saved === null ? `Add a key for ${name}` : `Replace the ${name} key`}
          >
            {saved === null ? "Add a key" : "Replace"}
          </button>
          {saved !== null && (
            <button
              type="button"
              className="link text-sm"
              onClick={() => setMode("removing")}
              aria-label={`Remove the ${name} key`}
            >
              Remove
            </button>
          )}
        </div>
      )}

      {mode === "editing" && (
        <KeyForm
          provider={provider}
          replacing={saved !== null}
          onSaved={(key, savedNote) => {
            onChanged(key);
            setNote(savedNote ?? `Saved. The key ending in ${key.last4} is in use.`);
            close();
          }}
          onCancel={close}
        />
      )}

      {mode === "removing" && saved !== null && (
        <div className="mt-3 border border-rubric bg-rubric-wash p-3">
          <p className="text-sm">
            Remove the {name} key ending in{" "}
            <span className="font-mono font-bold">{saved.last4}</span>?
            {provider === "anthropic" && " The chat stops working until you add another."}
          </p>
          <div className="mt-3 flex gap-2">
            <Button kind="danger" busy={busy} busyLabel="Removing" onClick={() => void remove()}>
              Remove
            </Button>
            <Button onClick={close} disabled={busy}>
              Keep it
            </Button>
          </div>
          {error !== null && <p className="mt-2 text-sm font-medium text-rubric-deep">{error}</p>}
        </div>
      )}
    </li>
  );
}

function KeyForm({
  provider,
  replacing,
  onSaved,
  onCancel,
}: {
  provider: AiProvider;
  replacing: boolean;
  onSaved: (key: AiKeySummary, note: string | null) => void;
  onCancel: () => void;
}) {
  const { name } = PROVIDERS[provider];
  const id = useId();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    field.current?.focus();
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (value.trim() === "") {
      setError("Paste the key.");
      field.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const saved = await api.putAiKey(provider, value);
      setValue("");
      onSaved(saved.key, saved.note);
    } catch (caught) {
      setError(message(caught));
      setBusy(false);
      field.current?.focus();
    }
  }

  return (
    <form
      onSubmit={save}
      aria-label={`${replacing ? "Replace" : "Add"} the ${name} key`}
      className="mt-3 flex flex-col gap-2"
    >
      <label htmlFor={id} className="text-sm font-semibold">
        {name} key
      </label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          ref={field}
          id={id}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              onCancel();
            }
          }}
          aria-invalid={error !== null || undefined}
          aria-describedby={`${id}-hint`}
          className={`min-h-11 min-w-0 flex-1 border bg-leaf px-3 font-mono ${
            error !== null ? "border-rubric" : "border-ink"
          }`}
        />
        <div className="flex gap-2">
          <Button
            type="submit"
            kind="primary"
            className="min-h-11"
            busy={busy}
            busyLabel={provider === "anthropic" ? "Checking" : "Saving"}
          >
            Save
          </Button>
          <Button className="min-h-11" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
        </div>
      </div>
      <p
        id={`${id}-hint`}
        className={`text-sm ${error !== null ? "font-medium text-rubric-deep" : "text-mute"}`}
      >
        {error ??
          (provider === "anthropic"
            ? "Crosswalk checks the key with Anthropic before saving it."
            : "Saved as it is. It is checked the first time Crosswalk uses it.")}
      </p>
    </form>
  );
}
