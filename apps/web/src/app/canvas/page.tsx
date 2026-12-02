"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect } from "react";
import { Approval, approvalTitle, FolderName } from "@/components/approval";
import { Canvas } from "@/components/canvas";
import { FolderStatus } from "@/components/folder-status";
import { Page, TopBar } from "@/components/top-bar";
import { Button, Problem, Skeleton } from "@/components/ui";
import { OFFLINE } from "@/lib/mode";
import { useAccount } from "@/lib/session";
import { useLiveSession } from "@/lib/use-session";

function LiveStatus({ live }: { live: boolean }) {
  return (
    <p className="flex items-center gap-2 text-sm" role="status">
      <span
        aria-hidden="true"
        className={`size-2 rounded-full ${live ? "bg-live" : "border border-mute bg-transparent"}`}
      />
      <span className={live ? "text-ink" : "text-mute"}>{live ? "Live" : "Reconnecting"}</span>
    </p>
  );
}

function CanvasPage() {
  const account = useAccount();
  const sessionId = useSearchParams().get("session");
  const { state, live, reload, signals, ended } = useLiveSession(
    account === null ? null : sessionId,
  );
  const view = state.status === "ready" ? state.view : null;
  const name = view?.canvas?.name ?? null;

  useEffect(() => {
    if (view === null) {
      return;
    }
    document.title =
      view.stage === "canvas" && name !== null ? `${name} - Crosswalk` : "New canvas - Crosswalk";
  }, [view, name]);

  if (sessionId === null) {
    return (
      <Page
        account={account}
        title="This link has no canvas in it"
        lede="A canvas opens from the link its crosswalk command prints or opens in the browser."
      >
        <div className="flex flex-col items-start gap-4">
          <p className="max-w-[62ch]">
            Open a terminal in the data folder and run <code className="font-mono">crosswalk</code>,
            or use the link it printed.
          </p>
          {!OFFLINE && (
            <Link href="/canvases/" className="link font-medium">
              Go to your canvases
            </Link>
          )}
        </div>
      </Page>
    );
  }

  if (state.status === "gone") {
    return (
      <Page
        account={account}
        title="This canvas is not open"
        lede="Its crosswalk command has stopped, or Crosswalk restarted. The canvas is saved in its data folder, so nothing is lost."
      >
        <div className="flex flex-col items-start gap-4">
          <p className="max-w-[62ch]">
            Open a terminal in the data folder and run <code className="font-mono">crosswalk</code>{" "}
            to open it again. If that terminal is still running, this page comes back on its own
            when it reconnects.
          </p>
          <p role="status" className="text-sm text-mute">
            Looking for the canvas every few seconds.
          </p>
          {!OFFLINE && (
            <Link href="/canvases/" className="link font-medium">
              Go to your canvases
            </Link>
          )}
        </div>
      </Page>
    );
  }

  if (state.status === "error") {
    return (
      <Page account={account} title="The canvas could not be read">
        <div className="flex flex-col items-start gap-3">
          <Problem>{state.message}</Problem>
          <Button onClick={() => void reload()}>Try again</Button>
        </div>
      </Page>
    );
  }

  if (view === null) {
    return (
      <Page account={account} title="Opening the canvas">
        <div aria-busy="true">
          <span className="sr-only">Reading what the command sent</span>
          {["w-2/5", "w-3/5", "w-1/3"].map((width) => (
            <div key={width} className="border-b border-hair py-4">
              <Skeleton className={`h-5 ${width}`} />
            </div>
          ))}
        </div>
      </Page>
    );
  }

  if (view.stage === "approve" || view.canvas === null) {
    return (
      <Page
        account={account}
        title={approvalTitle(view)}
        lede={
          view.canvas === null && view.scan.datasets.length === 0 ? (
            <>
              The command found no dataset it could read in{" "}
              <FolderName>{view.folderName}</FolderName>. Crosswalk reads CSV, TSV, XLSX, XLS,
              Parquet, and Stata .dta files. Add one to the folder and run crosswalk again.
            </>
          ) : (
            <>
              The command in <FolderName>{view.folderName}</FolderName> found these files.{" "}
              {OFFLINE
                ? "They go onto the canvas only when you press Put on the canvas. Nothing leaves this computer."
                : "They go onto the canvas only when you press Send. Their names and a profile of each column are sent, never a cell value."}
            </>
          )
        }
      >
        <Approval key={view.id} view={view} onSent={reload} />
      </Page>
    );
  }

  return (
    <div className="flex h-dvh flex-col">
      <TopBar
        account={account}
        place={
          <>
            <span aria-hidden="true">/</span>
            <h1 className="min-w-0 truncate text-base font-bold text-ink">{view.canvas.name}</h1>
          </>
        }
        status={
          <>
            <FolderStatus connected={view.connected} folderName={view.folderName} />
            <LiveStatus live={live} />
          </>
        }
      />
      <main className="relative min-h-0 flex-1">
        <Canvas
          sessionId={view.id}
          datasets={view.canvas.datasets}
          cardPositions={view.canvas.cardPositions}
          connected={view.connected}
          incompleteRun={view.incompleteRun}
          onRemoved={reload}
          signals={signals}
          ended={ended}
        />
        {view.canvas.datasets.length === 0 && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center p-4">
            <p className="max-w-md border border-ink bg-leaf px-4 py-3 text-sm">
              This canvas has no datasets. Add files to the folder, then stop crosswalk and run it
              again to send them.
            </p>
          </div>
        )}
      </main>
    </div>
  );
}

export default function CanvasRoute() {
  return (
    <Suspense>
      <CanvasPage />
    </Suspense>
  );
}
