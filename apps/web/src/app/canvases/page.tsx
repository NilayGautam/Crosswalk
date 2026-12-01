"use client";

import type { AiKeySummary } from "@crosswalk/contract/ai";
import type { SessionSummary } from "@crosswalk/contract/folder";
import Link from "next/link";
import { useEffect, useState } from "react";
import { LinkSteps } from "@/components/link-steps";
import { Page } from "@/components/top-bar";
import { Problem } from "@/components/ui";
import { type Device, onlineApi } from "@/lib/api-online";
import { plural } from "@/lib/format";
import { useAccount } from "@/lib/session";

const PROVIDERS = { anthropic: "Anthropic", openai: "OpenAI", openrouter: "OpenRouter" } as const;

/** One part of the account, while it is read, once read, or why it could not be. */
type Part<T> =
  | { state: "reading" }
  | { state: "read"; value: T }
  | { state: "failed"; why: string };

/** Reads one part of the account for a signed-in person, on its own so one failure hides nothing else. */
function usePart<T>(signedIn: boolean, read: () => Promise<T>): Part<T> {
  const [part, setPart] = useState<Part<T>>({ state: "reading" });
  // biome-ignore lint/correctness/useExhaustiveDependencies: each part is read once per sign-in
  useEffect(() => {
    if (!signedIn) {
      return;
    }
    let current = true;
    setPart({ state: "reading" });
    read().then(
      (value) => {
        if (current) {
          setPart({ state: "read", value });
        }
      },
      (error: unknown) => {
        if (current) {
          setPart({
            state: "failed",
            why: error instanceof Error ? error.message : "Something went wrong.",
          });
        }
      },
    );
    return () => {
      current = false;
    };
  }, [signedIn]);
  return part;
}

/**
 * The account: what it holds, which is AI keys and linked computers, and how
 * to open a canvas, which is always from a terminal in a data folder. A
 * canvas a command has open now is listed so its tab can be found again.
 */
export default function CanvasesPage() {
  const account = useAccount();
  const signedIn = account !== null;
  const sessions = usePart<SessionSummary[]>(signedIn, onlineApi.sessions);
  const keys = usePart<AiKeySummary[]>(signedIn, onlineApi.aiKeys);
  const devices = usePart<Device[]>(signedIn, onlineApi.devices);

  return (
    <Page
      account={account}
      title="Your canvases"
      lede="Your canvases are kept in your data folders, never here. The account keeps your AI keys and the computers you linked."
    >
      {sessions.state === "failed" && (
        <Problem>The canvases open now could not be read. {sessions.why}</Problem>
      )}
      {sessions.state === "read" && sessions.value.length > 0 && (
        <section aria-labelledby="open-now" className="mb-10">
          <h2 id="open-now" className="double-rule pb-2 text-lg font-bold">
            Open now
          </h2>
          <ul>
            {sessions.value.map((session) => (
              <li key={session.id} className="border-b border-hair py-3.5">
                <div className="flex flex-col gap-y-0.5 sm:flex-row sm:items-baseline">
                  <Link
                    href={`/canvas/?session=${encodeURIComponent(session.id)}`}
                    className="min-w-0 font-bold break-words underline-offset-4 hover:underline"
                  >
                    {session.name ?? "A new canvas, not named yet"}
                  </Link>
                  <span className="leader hidden sm:block" aria-hidden="true" />
                  <span className="shrink-0 text-sm text-mute">
                    in <span className="font-mono">{session.folderName}</span>
                    {session.connected ? "" : ", command not connected"}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {sessions.state === "read" && sessions.value.length === 0 && (
        <p className="mb-6 max-w-[62ch]">
          No canvas is open. To open one, run <code className="font-mono">crosswalk</code> in a
          terminal, in the folder with your data.
        </p>
      )}
      {/* A linked computer means crosswalk was installed, so the install step folds away. */}
      <LinkSteps installed={devices.state === "read" && devices.value.length > 0} />
      <section aria-labelledby="account-holds" className="mt-12 grid gap-8 sm:grid-cols-2">
        <h2 id="account-holds" className="sr-only">
          What the account holds
        </h2>
        <div>
          <h3 className="double-rule pb-2 font-bold">AI keys</h3>
          <p className="mt-3 text-sm text-mute">
            {keys.state === "reading"
              ? "Reading your keys."
              : keys.state === "failed"
                ? `Your keys could not be read. ${keys.why}`
                : keys.value.length === 0
                  ? "None added. The chat needs an Anthropic key."
                  : keys.value
                      .map((key) => `${PROVIDERS[key.provider]}, ending ${key.last4}`)
                      .join("; ")}
          </p>
          <Link href="/account/" className="link mt-2 inline-block text-sm font-medium">
            Manage AI keys
          </Link>
        </div>
        <div>
          <h3 className="double-rule pb-2 font-bold">Your computers</h3>
          <p className="mt-3 text-sm text-mute">
            {devices.state === "reading"
              ? "Reading your computers."
              : devices.state === "failed"
                ? `Your computers could not be read. ${devices.why}`
                : devices.value.length === 0
                  ? "No computer is linked yet. The first run of crosswalk links it."
                  : `${plural(devices.value.length, "computer")} linked.`}
          </p>
          <Link href="/devices/" className="link mt-2 inline-block text-sm font-medium">
            Manage your computers
          </Link>
        </div>
      </section>
    </Page>
  );
}
