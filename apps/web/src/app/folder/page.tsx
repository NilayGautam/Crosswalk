"use client";

import type { Dataset, DatasetCard, Project } from "@crosswalk/contract";
import type { FolderSession, NotRead } from "@crosswalk/contract/folder";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  type FormEvent,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Page } from "@/components/top-bar";
import { Button, Field, Problem, Skeleton } from "@/components/ui";
import { ApiError, api } from "@/lib/api";
import { plural } from "@/lib/format";
import { useAccount } from "@/lib/session";

type SessionState =
  | { status: "loading" }
  | { status: "ready"; session: FolderSession }
  | { status: "missing" }
  | { status: "error"; message: string };

const NEW_PROJECT = "new";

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

function FolderName({ children }: { children: ReactNode }) {
  return <code className="font-mono font-bold break-words text-ink">{children}</code>;
}

function Approval() {
  const account = useAccount();
  const sessionId = useSearchParams().get("session");
  const [state, setState] = useState<SessionState>({ status: "loading" });

  const load = useCallback(async () => {
    if (sessionId === null) {
      setState({ status: "missing" });
      return;
    }
    setState({ status: "loading" });
    try {
      setState({ status: "ready", session: await api.folderSession(sessionId) });
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        setState({ status: "missing" });
      } else if (!(error instanceof ApiError && error.status === 401)) {
        setState({ status: "error", message: message(error) });
      }
    }
  }, [sessionId]);

  useEffect(() => {
    document.title = "Send datasets - Crosswalk";
  }, []);

  useEffect(() => {
    if (account !== null) {
      void load();
    }
  }, [account, load]);

  if (state.status === "missing") {
    return (
      <Page
        account={account}
        title="This scan is not waiting"
        lede="It may be more than a day old, or it may belong to another account. Run crosswalk in the folder again to see what is in it now."
      >
        <Link href="/" className="link font-medium">
          Go to your projects
        </Link>
      </Page>
    );
  }

  if (state.status === "error") {
    return (
      <Page account={account} title="Send datasets to a project">
        <div className="flex flex-col items-start gap-3">
          <Problem>{state.message}</Problem>
          <Button onClick={() => void load()}>Try again</Button>
        </div>
      </Page>
    );
  }

  if (state.status === "loading") {
    return (
      <Page account={account} title="Send datasets to a project">
        <div aria-busy="true">
          <span className="sr-only">Loading what the folder holds</span>
          {["w-2/5", "w-3/5", "w-1/3"].map((width) => (
            <div key={width} className="border-b border-hair py-4">
              <Skeleton className={`h-5 ${width}`} />
            </div>
          ))}
        </div>
      </Page>
    );
  }

  const { session } = state;

  if (session.approvedAt !== null) {
    return (
      <Page
        account={account}
        title="These datasets were sent"
        lede={
          <>
            What the command found in <FolderName>{session.folderName}</FolderName> is already on
            its canvas.
          </>
        }
      >
        <Link
          href={session.projectId === null ? "/" : `/project/?id=${session.projectId}`}
          className="link font-medium"
        >
          {session.projectId === null ? "Go to your projects" : "Open the canvas"}
        </Link>
      </Page>
    );
  }

  if (session.datasets.length === 0) {
    return (
      <Page
        account={account}
        title="Nothing here could be read"
        lede={
          <>
            The command found no dataset it could read in{" "}
            <FolderName>{session.folderName}</FolderName>. Crosswalk reads CSV, TSV, XLSX, XLS,
            Parquet, and Stata .dta files. Add one to the folder and run crosswalk again.
          </>
        }
      >
        <NotReadList items={session.notRead} />
      </Page>
    );
  }

  return (
    <Page
      account={account}
      title="Send datasets to a project"
      lede={
        <>
          The command in <FolderName>{session.folderName}</FolderName> found these files. They are
          added to a project only when you press Send. Their names and a profile of each column are
          sent, never a cell value.
        </>
      }
    >
      <SendForm session={session} />
    </Page>
  );
}

function SendForm({ session }: { session: FolderSession }) {
  const router = useRouter();
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [projectsProblem, setProjectsProblem] = useState<string | null>(null);
  const [choice, setChoice] = useState<string | null>(null);
  const [newName, setNewName] = useState(session.folderName.slice(0, 80));
  const [nameError, setNameError] = useState<string | null>(null);
  const [existing, setExisting] = useState<Map<string, Dataset> | null>(null);
  // Why the chosen project's datasets could not be read, and how many times that was tried.
  const [existingProblem, setExistingProblem] = useState<string | null>(null);
  const [existingTries, setExistingTries] = useState(0);
  const [confidential, setConfidential] = useState<Set<string>>(new Set());
  const [sending, setSending] = useState(false);
  const [sendProblem, setSendProblem] = useState<string | null>(null);
  /** The project this form just made, whose datasets are the ones being sent. */
  const made = useRef<string | null>(null);

  const loadProjects = useCallback(async () => {
    try {
      const list = await api.projects();
      setProjects(list);
      setProjectsProblem(null);
      return list;
    } catch (error) {
      setProjectsProblem(message(error));
      return null;
    }
  }, []);

  useEffect(() => {
    void loadProjects().then((list) => {
      if (list === null) {
        return;
      }
      const linked = list.find((project) => project.id === session.projectId);
      setChoice((current) => current ?? linked?.id ?? NEW_PROJECT);
    });
  }, [loadProjects, session.projectId]);

  // What the chosen project already holds decides which datasets are new and
  // which are confidential to begin with. The project this form just made
  // holds nothing yet, so what the person marked stands. Until it is known,
  // nothing is sent, so a confidential mark is never lost by sending too soon.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each try is a reason to read again
  useEffect(() => {
    setExistingProblem(null);
    if (choice !== null && choice === made.current) {
      made.current = null;
      setExisting(new Map());
      return;
    }
    if (choice === null || choice === NEW_PROJECT) {
      setExisting(new Map());
      setConfidential(new Set());
      return;
    }
    let current = true;
    setExisting(null);
    api
      .datasets(choice)
      .then((datasets) => {
        if (!current) {
          return;
        }
        const byKey = new Map(datasets.map((dataset) => [dataset.key, dataset]));
        setExisting(byKey);
        setConfidential(
          new Set(
            session.datasets
              .filter((card) => byKey.get(card.key)?.confidential === true)
              .map((card) => card.key),
          ),
        );
      })
      .catch((error: unknown) => {
        if (current) {
          setExistingProblem(
            `The datasets this project already holds could not be read, so which are confidential is not known yet. ${message(error)}`,
          );
        }
      });
    return () => {
      current = false;
    };
  }, [choice, session.datasets, existingTries]);

  function mark(card: DatasetCard): "New" | "Changed" | null {
    if (choice === null || choice === NEW_PROJECT || existing === null) {
      return null;
    }
    if (!existing.has(card.key)) {
      return "New";
    }
    return choice === session.projectId && session.changedKeys.includes(card.key)
      ? "Changed"
      : null;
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
    if (choice === null || existing === null) {
      return;
    }
    if (choice === NEW_PROJECT && newName.trim() === "") {
      setNameError("Give the project a name.");
      return;
    }
    setSending(true);
    setSendProblem(null);
    setNameError(null);
    let projectId = choice;
    try {
      if (choice === NEW_PROJECT) {
        const created = await api.createProject(newName);
        projectId = created.id;
        // A send that fails after this point is tried again on the same project.
        made.current = created.id;
        setChoice(created.id);
        void loadProjects();
      }
      await api.approveFolderSession(session.id, projectId, [...confidential]);
      router.push(`/project/?id=${projectId}`);
    } catch (error) {
      setSendProblem(message(error));
      setSending(false);
    }
  }

  const columnCount = session.datasets.reduce((total, card) => total + card.columns.length, 0);
  const marked = session.datasets.filter((card) => mark(card) !== null).length;

  return (
    <form onSubmit={send} className="flex flex-col gap-10">
      <section aria-labelledby="project-heading">
        <h2 id="project-heading" className="double-rule pb-2 text-lg font-bold">
          Project
        </h2>
        {projectsProblem !== null && (
          <div className="mt-4 flex flex-col items-start gap-3">
            <Problem>{projectsProblem}</Problem>
            <Button onClick={() => void loadProjects()}>Try again</Button>
          </div>
        )}
        {projectsProblem === null && projects === null && (
          <div aria-busy="true">
            <span className="sr-only">Loading your projects</span>
            <div className="border-b border-hair py-4">
              <Skeleton className="h-5 w-2/5" />
            </div>
          </div>
        )}
        {projects !== null && (
          <fieldset>
            <legend className="sr-only">The project to send the datasets to</legend>
            <ul>
              {projects.map((project) => (
                <li key={project.id} className="border-b border-hair">
                  <label className="flex cursor-pointer items-baseline gap-3 py-3.5">
                    <input
                      type="radio"
                      name="project"
                      value={project.id}
                      checked={choice === project.id}
                      onChange={() => setChoice(project.id)}
                      className="size-4 shrink-0 translate-y-0.5 accent-ink"
                    />
                    <span className="min-w-0 truncate font-semibold">{project.name}</span>
                    <span className="leader hidden sm:block" aria-hidden="true" />
                    <span className="hidden shrink-0 text-sm text-mute sm:inline">
                      {project.id === session.projectId
                        ? "This folder's project"
                        : plural(project.datasetCount, "dataset")}
                    </span>
                  </label>
                </li>
              ))}
              <li className="border-b border-hair">
                <label className="flex cursor-pointer items-baseline gap-3 py-3.5">
                  <input
                    type="radio"
                    name="project"
                    value={NEW_PROJECT}
                    checked={choice === NEW_PROJECT}
                    onChange={() => setChoice(NEW_PROJECT)}
                    className="size-4 shrink-0 translate-y-0.5 accent-ink"
                  />
                  <span className="font-semibold">A new project</span>
                </label>
                {choice === NEW_PROJECT && (
                  <div className="max-w-md pb-4 pl-7">
                    <Field
                      id="new-project-name"
                      label="Name of the new project"
                      value={newName}
                      maxLength={80}
                      onChange={(event) => setNewName(event.target.value)}
                      error={nameError}
                    />
                  </div>
                )}
              </li>
            </ul>
          </fieldset>
        )}
      </section>

      <section aria-labelledby="datasets-heading">
        <div className="double-rule flex flex-wrap items-baseline gap-x-3 pb-2">
          <h2 id="datasets-heading" className="text-lg font-bold">
            Datasets
          </h2>
          <p className="text-sm text-mute">
            {plural(session.datasets.length, "dataset")} with {plural(columnCount, "column")}
            {marked > 0 && `, ${marked} new or changed`}
          </p>
        </div>
        {existingProblem !== null && (
          <div className="mt-4 flex flex-col items-start gap-3">
            <Problem>{existingProblem}</Problem>
            <Button onClick={() => setExistingTries((tries) => tries + 1)}>Try again</Button>
          </div>
        )}
        <ul>
          {session.datasets.map((card) => (
            <DatasetRow
              key={card.key}
              card={card}
              mark={mark(card)}
              confidential={confidential.has(card.key)}
              onConfidential={(on) => toggle(card.key, on)}
              disabled={sending || existing === null}
            />
          ))}
        </ul>
      </section>

      {session.notRead.length > 0 && <NotReadList items={session.notRead} />}

      <div className="flex flex-col items-start gap-3">
        {sendProblem !== null && <Problem>{sendProblem}</Problem>}
        <Button
          type="submit"
          kind="primary"
          className="min-h-11"
          busy={sending}
          busyLabel="Sending"
          disabled={choice === null || existing === null}
        >
          Send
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
            No value from this dataset is ever sent to an AI model.
          </span>
        </p>
      </div>
    </li>
  );
}

function NotReadList({ items }: { items: NotRead[] }) {
  if (items.length === 0) {
    return null;
  }
  return (
    <section aria-labelledby="not-read-heading">
      <div className="double-rule flex flex-wrap items-baseline gap-x-3 pb-2">
        <h2 id="not-read-heading" className="text-lg font-bold">
          Not read
        </h2>
        <p className="text-sm text-mute">Only their names and why they were left out are sent.</p>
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

export default function FolderPage() {
  return (
    <Suspense>
      <Approval />
    </Suspense>
  );
}
