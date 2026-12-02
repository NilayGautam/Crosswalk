"""What the command does when the canvas asks it to estimate or carry out a run.

Plans run on one background thread, so the command keeps listening to the
server while a run reads and writes files, and a second request that arrives
during a run is answered at once instead of waiting.

While the work goes, each step is reported as it begins, and the figures
again every few seconds, so the canvas shows what the terminal shows. A
stop asked for in the terminal is reported at once, and the work stops
before its next step. Work asked to stop stays stopped, even when its last
step finishes meanwhile.

Runs are written in the canvas's own folder, crosswalk/<canvas>/runs/, and
estimates keep their steps in crosswalk/<canvas>/estimate-cache/.

The last report of an estimate or run that could not reach the server, as
during a restart of it, is kept and sent again once the command is connected
again. A command that opens its session again sends the work it carries out,
or carried out last, as it last reported it, so a server that restarted
shows it too, and a file that was written is never shown as lost.

Measuring how two cards' rows pair, for the Bring over dialog and the name
match settings, runs on a thread of its own, so a long run does not hold up
the counts, and its answer is counts only, or a plain sentence.

Examples of a finished run's name match are drawn on a thread of their own
too, from the decisions in the run's folder, with a seed chosen here. They
are written to a file in the run's folder and opened with the computer's
default app for it, unless the command was started with --no-browser. The
answer is the file's name and how many rows of each kind it holds, never a
value.

Once a run has written its files, each name match's audit is said in the
terminal: its accuracy, or the verdict sheet to fill in by hand, which is
opened as examples are; `crosswalk audit` then scores the filled sheet.

A run whose plan has AI steps is handed the user's keys for the providers
those steps use, on the run command. They are taken off the command before
anything keeps it, so the command a Job reports, carries, or resends never
holds them, and they are held in memory for that run only and passed to the
runtime's run as `AiKeys`, never written to run.json, log.txt, the cache, or
a traceback, and let go when the run ends.
A run that needs a key it was not handed fails and asks for it again.

Every report goes to the server, so nothing in one may quote a cell value:
the runtime's `PlanError` messages are written for that, and progress is
counts and times only. Any other failure is described by what was being
done, and its details are printed only here, in the terminal.
"""

from __future__ import annotations

import os
import secrets
import subprocess
import sys
import threading
import traceback
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Protocol

from crosswalk_runtime import (
    PlanError,
    Progress,
    Snapshot,
    Stopped,
    accuracy_line,
    draw_examples,
    estimate,
    measure,
    run,
    sample_pairs,
    synthetic_check,
)
from crosswalk_runtime.ai import AiKeys, providers_needed
from crosswalk_runtime.examples import bring_label

from crosswalk_cli.limits import shorten
from crosswalk_cli.workspace import Damaged, read_canvas

Report = Callable[[dict[str, Any]], None]


def with_saved_marks(datasets: list[dict[str, Any]], work: Path) -> list[dict[str, Any]]:
    """The run's datasets, each confidential when the server or the canvas's canvas.json says so.

    The canvas folder on this machine is the source of truth, so a dataset it
    saved as confidential stays so whatever the server sent, and the outbound
    gate never sends its values.
    """
    try:
        saved = read_canvas(work)
    except Damaged:
        saved = {}
    marked = {
        str(dataset["id"])
        for dataset in saved.get("datasets", [])
        if isinstance(dataset, dict) and dataset.get("confidential") is True
    }
    return [
        {
            **dataset,
            "confidential": dataset.get("confidential") is True
            or str(dataset.get("datasetId")) in marked,
        }
        for dataset in datasets
    ]


class Say(Protocol):
    """Says something in the terminal: news, something done, or a problem."""

    def __call__(self, text: str, *, kind: str = "info") -> None: ...


def _print(text: str, *, kind: str = "info") -> None:
    del kind
    print(text)


STOPPED = "Stopped in the terminal."
# How often the figures of the work going on are reported between its steps.
HEARTBEAT_SECONDS = 2.0

# The longest step and error the server takes in a report (reportBodySchema in folder.ts).
MOST_STEP = 200
MOST_ERROR = 2000
# The longest error a measure's answer, or one of its counts, may carry (measureAnswerSchema).
MOST_MEASURE_ERROR = 1000
# The most of each list, and the longest of each text, a run's result may hold (runResultSchema).
MOST_FILES = 100
MOST_BRING_OVERS = 2000
MOST_DECISIONS = 2000
MOST_ROWS_AFTER = 5000
MOST_FILE_NAME = 200
MOST_FORMAT = 10
MOST_PATH = 1000


class Watch(Protocol):
    """How the terminal shows an estimate or run while it works."""

    def begin(self, what: str, progress: Progress) -> None: ...

    def step(self, snapshot: Snapshot) -> None: ...

    def end(self) -> None: ...


class PlainWatch:
    """A line for each step, for a terminal that cannot redraw, such as a log."""

    def __init__(self, say: Say) -> None:
        self.say = say

    def begin(self, what: str, progress: Progress) -> None:
        del what, progress

    def step(self, snapshot: Snapshot) -> None:
        number = snapshot.steps_done + 1
        self.say(f"{snapshot.step} (step {number} of {snapshot.steps_total}).")

    def end(self) -> None:
        return None


def _body(
    run_id: str,
    state: str,
    step: str,
    result=None,
    error=None,
    progress: Snapshot | None = None,
) -> dict[str, Any]:
    return {
        "runId": run_id,
        "state": state,
        "step": shorten(step, MOST_STEP),
        "progress": None if progress is None else progress.to_json(),
        "result": None if result is None else _fitted(result),
        "error": None if error is None else shorten(error, MOST_ERROR),
    }


def _fitted(result: dict[str, Any]) -> dict[str, Any]:
    """The result cut to what the server takes, so a report of it is never refused."""

    def path(text: str | None) -> str | None:
        return None if text is None else shorten(text, MOST_PATH)

    return {
        **result,
        "files": [
            {
                **item,
                "fileName": shorten(item["fileName"], MOST_FILE_NAME),
                "format": shorten(item["format"], MOST_FORMAT),
                "path": path(item["path"]),
            }
            for item in result["files"][:MOST_FILES]
        ],
        "bringOvers": result["bringOvers"][:MOST_BRING_OVERS],
        "rowsAfter": result["rowsAfter"][:MOST_ROWS_AFTER],
        "folder": path(result["folder"]),
        # A runtime from before name match decisions gives none, and the server reads that as [].
        **({"decisions": result["decisions"][:MOST_DECISIONS]} if "decisions" in result else {}),
    }


PROVIDER_NAMES = {"anthropic": "Anthropic", "openrouter": "OpenRouter"}


def take_keys(command: dict[str, Any]) -> tuple[AiKeys, str | None]:
    """The AI keys taken off a command, and why they could not be read, if they could not."""
    try:
        return AiKeys.take(command), None
    except ValueError as error:
        return AiKeys(), f"{error} Press Run again."


def missing_keys(plan: dict[str, Any], keys: AiKeys) -> str | None:
    """Why the run cannot start for want of a key it was not handed, or None."""
    missing = sorted(providers_needed(plan) - keys.providers)
    if not missing:
        return None
    names = " and ".join(PROVIDER_NAMES.get(provider, provider) for provider in missing)
    return (
        f"This run's AI steps use {names}, and Crosswalk did not hand this computer the key. "
        "Check it on the AI keys page, then press Run again."
    )


class Job:
    """One estimate or run, from the command that asked for it to its last report.

    The AI keys of a run are taken off its command here, before the command
    is kept, and held until the run ends.
    """

    def __init__(
        self,
        command: dict[str, Any],
        folder: Path,
        work: Path,
        report: Report,
        say: Say,
        watch: Watch,
        keep: Callable[[dict[str, Any]], None] = lambda _body: None,
        opener: Callable[[Path], bool] | None = None,
        offline: bool = False,
    ) -> None:
        self._keys, self._keys_damaged = take_keys(command)
        self.offline = offline
        self.opener = opener
        self.command = command
        self.folder = folder
        self.work = work
        self._keep = keep
        self.say = say
        self.watch = watch
        self.run_id = command["runId"]
        self.estimating = command["type"] == "estimate"
        self.what = "estimate" if self.estimating else "run"
        self.started = "estimating" if self.estimating else "running"
        self.progress = Progress(on_step=self._stepped)
        self._report = report
        self._lock = threading.Lock()
        self._finished = False
        self._done = threading.Event()
        now = datetime.now(UTC).isoformat(timespec="milliseconds")
        self.created_at = now.replace("+00:00", "Z")
        self._last = _body(self.run_id, self.started, "")

    def carried(self) -> dict[str, Any]:
        """The work as last reported, with its kind, plan, and when it was asked for."""
        with self._lock:
            last = dict(self._last)
        del last["runId"]
        return {
            **last,
            "id": self.run_id,
            "kind": self.what,
            "plan": self.command["plan"],
            "createdAt": self.created_at,
        }

    def send(self, body: dict[str, Any], *, last: bool = False) -> None:
        """Report to the server, unless the last report has been sent already.

        A report the server could not take is said in the terminal, never
        mistaken for the work failing.
        """
        with self._lock:
            if self._finished:
                return
            self._finished = last
            self._last = body
        try:
            self._report(body)
        except Exception as error:
            done = "finished" if last else "moved on"
            self.say(f"Crosswalk could not be told the {self.what} {done}: {error}", kind="problem")
            if last:
                # Sent again once the command is connected again.
                self._keep(body)

    def stop(self) -> None:
        """Stop before the next step, and tell the canvas now, unless the work has finished.

        Work asked to stop stays stopped, so nothing it reports after this is sent.
        """
        if self.progress.stop(STOPPED):
            self.send(_body(self.run_id, "failed", "", error=STOPPED), last=True)

    def carry_out(self) -> None:
        """Do the work on this thread, reporting as it goes, and send the last report."""
        beat = threading.Thread(target=self._beat, name="crosswalk-progress", daemon=True)
        beat.start()
        self.watch.begin(self.what, self.progress)
        try:
            final = self._final()
        finally:
            # The run has ended, so its keys go with it.
            self._keys.forget()
            self._done.set()
            self.watch.end()
        self.send(final, last=True)

    def _stepped(self, snapshot: Snapshot) -> None:
        self.send(_body(self.run_id, self.started, snapshot.step, progress=snapshot))
        self.watch.step(snapshot)

    def _beat(self) -> None:
        while not self._done.wait(HEARTBEAT_SECONDS):
            snapshot = self.progress.snapshot()
            if snapshot.steps_total > 0 and not self._done.is_set():
                self.send(_body(self.run_id, self.started, snapshot.step, progress=snapshot))

    def _audited(self, result: dict[str, Any]) -> None:
        """Says how each audit went, and opens each verdict sheet to fill in by hand."""
        for audit in result.get("audits") or []:
            label = bring_label(self.command["plan"], str(audit["stepId"]))
            if audit["state"] == "judged":
                self.say(f"{label}: {accuracy_line(audit)}", kind="done")
            elif audit["state"] == "failed":
                self.say(f"{label}: the audit stopped. {audit['error']}", kind="problem")
            elif audit["state"] == "waiting" and audit.get("sheet") and result.get("folder"):
                sheet = self.folder / str(result["folder"]) / "audits" / str(audit["sheet"])
                where = _shown(sheet, self.folder)
                opened = self.opener is not None and self.opener(sheet)
                self.say(
                    f"{label}: {'opened' if opened else 'wrote'} the verdict sheet {where}. "
                    "Write correct, wrong, or unsure in each row's Verdict, save it as CSV, then "
                    "run crosswalk audit in this folder to score it."
                )

    def _final(self) -> dict[str, Any]:
        """Carry out the command, and give its last report."""
        run_id, plan = self.run_id, self.command["plan"]
        datasets = with_saved_marks(self.command["datasets"], self.work)
        # Offline needs no keys; the page session and the runtime refuse a plan with an AI step.
        if not self.offline and not self.estimating:
            unkeyed = self._keys_damaged or missing_keys(plan, self._keys)
            if unkeyed is not None:
                return _body(run_id, "failed", "", error=unkeyed)
        try:
            self.send(_body(run_id, self.started, "Checking the plan on made-up rows"))
            # The made-up rows are shaped by each dataset's profiled columns.
            cards = [{**dataset, "id": dataset["datasetId"]} for dataset in datasets]
            problems = synthetic_check(plan, cards)
            if problems:
                return _body(run_id, "failed", "", error=" ".join(problems))
            if self.estimating:
                result = estimate(
                    plan,
                    datasets,
                    self.folder,
                    self.work,
                    progress=self.progress,
                    offline=self.offline,
                )
                return _body(run_id, "estimated", "", result=result)
            result = run(
                plan,
                datasets,
                self.folder,
                self.work,
                datetime.now(),
                progress=self.progress,
                resume=self.command.get("resume"),
                # For this run only: the runtime never shows, writes, or keeps them.
                ai_keys=self._keys,
                offline=self.offline,
            )
            for written in result["files"]:
                self.say(f"Wrote {written['path']}", kind="done")
            self._audited(result)
            return _body(run_id, "succeeded", "", result=result)
        except (Stopped, KeyboardInterrupt) as stopped:
            # Polars raises Ctrl+C in the thread that is collecting, which is this one.
            reason = stopped.reason if isinstance(stopped, Stopped) else STOPPED
            where = (
                ""
                if self.estimating
                else " Its folder in the canvas's runs keeps what it worked out, to resume it."
            )
            self.say(f"The {self.what} stopped.{where}")
            return _body(run_id, "failed", "", error=reason)
        except PlanError as error:
            return _body(run_id, "failed", "", error=" ".join(error.problems) or str(error))
        except Exception:
            # The details may quote a cell, so they stay in this terminal.
            self.say(traceback.format_exc(), kind="problem")
            return _body(
                run_id,
                "failed",
                "",
                error=f"The {self.what} stopped because of a problem reading or writing the "
                "files. The terminal where crosswalk is running shows the details.",
            )


class PlanWorker:
    """Runs one plan at a time on a background thread, in the canvas's folder."""

    def __init__(
        self,
        folder: Path,
        work: Callable[[], Path | None],
        say: Say = _print,
        watch: Watch | None = None,
        opener: Callable[[Path], bool] | None = None,
        offline: bool = False,
    ) -> None:
        self.folder = folder
        self.work = work
        self.say = say
        self.watch = PlainWatch(say) if watch is None else watch
        # Offline, no plan that calls a model is carried out.
        self.offline = offline
        # Opens a verdict sheet to fill in by hand, or None when nothing is to be opened.
        self.opener = opener
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self._job: Job | None = None
        self._unsent: list[dict[str, Any]] = []

    def resend(self, report: Report) -> None:
        """Sends again the last reports that could not be sent. Those that still fail are kept."""
        with self._lock:
            waiting, self._unsent = self._unsent, []
        for body in waiting:
            try:
                report(body)
            except Exception:
                with self._lock:
                    self._unsent.append(body)

    def carried(self) -> dict[str, Any] | None:
        """The work going on, or the last done, as last reported, or None before any."""
        job = self._job
        return None if job is None else job.carried()

    def _keep(self, body: dict[str, Any]) -> None:
        with self._lock:
            self._unsent.append(body)

    def submit(self, command: dict[str, Any], report: Report) -> bool:
        """Start the command, or report that another one is still going. True when started."""
        work = self.work()
        with self._lock:
            if work is None or self.busy:
                # A run refused here lets its keys go at once.
                take_keys(command)[0].forget()
                error = (
                    "Send the datasets onto the canvas first."
                    if work is None
                    else "Another estimate or run is still going in this canvas. "
                    "Wait for it to finish, then try again."
                )
                try:
                    report(
                        _body(
                            command["runId"],
                            "failed",
                            "",
                            error=error,
                        )
                    )
                except Exception as error:
                    self.say(
                        f"Crosswalk could not be told the folder is busy: {error}", kind="problem"
                    )
                return False
            self._job = Job(
                command,
                self.folder,
                work,
                report,
                self.say,
                self.watch,
                keep=self._keep,
                opener=self.opener,
                offline=self.offline,
            )
            self._thread = threading.Thread(
                target=self._job.carry_out, name="crosswalk-run", daemon=True
            )
            self._thread.start()
            return True

    @property
    def busy(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    @property
    def doing(self) -> str | None:
        """ "estimate" or "run" while one is going, else None."""
        job = self._job
        return job.what if job is not None and self.busy else None

    def stop(self) -> bool:
        """Stop the work going on before its next step, and report it stopped. True if any was."""
        job = self._job
        if job is None or not self.busy:
            return False
        job.stop()
        return True

    def join(self, timeout: float | None = None) -> None:
        thread = self._thread
        if thread is not None:
            thread.join(timeout)


Answer = Callable[[dict[str, Any]], None]


class MeasureWorker:
    """Measures how two cards' rows pair, each on a thread of its own, and answers with counts."""

    def __init__(self, folder: Path, work: Callable[[], Path | None], say: Say = _print) -> None:
        self.folder = folder
        self.work = work
        self.say = say
        self._threads: list[threading.Thread] = []

    def submit(self, command: dict[str, Any], answer: Answer) -> None:
        thread = threading.Thread(
            target=self._measure, args=(command, answer), name="crosswalk-measure", daemon=True
        )
        self._threads = [*(item for item in self._threads if item.is_alive()), thread]
        thread.start()

    @property
    def busy(self) -> bool:
        return any(thread.is_alive() for thread in self._threads)

    def join(self, timeout: float | None = None) -> None:
        for thread in list(self._threads):
            thread.join(timeout)

    def _measure(self, command: dict[str, Any], answer: Answer) -> None:
        body = self._counts(command)
        try:
            answer(body)
        except Exception as error:
            self.say(f"Crosswalk could not be told the counts: {error}", kind="problem")

    def _counts(self, command: dict[str, Any]) -> dict[str, Any]:
        """The counts for each option, or why there are none (measureAnswerSchema in folder.ts)."""
        work = self.work()
        if work is None:
            return {"ok": False, "error": "Send the datasets onto the canvas first."}
        try:
            counts = measure(
                command["plan"], command["datasets"], self.folder, work, command["request"]
            )
        except PlanError as error:
            message = " ".join(error.problems) or str(error)
            return {"ok": False, "error": shorten(message, MOST_MEASURE_ERROR)}
        except Exception:
            # The details may quote a cell, so they stay in this terminal.
            self.say(traceback.format_exc(), kind="problem")
            return {
                "ok": False,
                "error": "The rows could not be counted because of a problem reading the files. "
                "The terminal where crosswalk is running shows the details.",
            }
        return {
            "ok": True,
            "counts": [
                {
                    **count,
                    "error": None
                    if count["error"] is None
                    else shorten(count["error"], MOST_MEASURE_ERROR),
                }
                for count in counts["counts"]
            ],
        }


# The seeds examples are drawn with: short enough to read in the file's name.
MOST_SEED = 1_000_000
# How long opening a file may take before it is left to open on its own.
OPEN_SECONDS = 15


def open_file(path: Path) -> bool:
    """Opens a file with the computer's default app for it. False when nothing could."""
    if sys.platform == "win32":
        try:
            os.startfile(path)
        except OSError:
            return False
        return True
    return _launch(["open" if sys.platform == "darwin" else "xdg-open", str(path)])


# The Linux text editors a sample is opened with, by desktop entry name. A text editor is
# only ever one of these: an app plain text is tied to that is not here, such as a
# spreadsheet, is never given a sample whose cells could run as formulas.
KNOWN_TEXT_EDITORS = (
    "org.gnome.TextEditor",
    "org.gnome.gedit",
    "gedit",
    "org.kde.kate",
    "org.kde.kwrite",
    "kate",
    "kwrite",
    "org.xfce.mousepad",
    "mousepad",
    "xed",
    "pluma",
)


def open_as_text(path: Path) -> bool:
    """Opens a file in a known text editor, which shows each cell as written.

    False, with the file left as it is, when no known editor was found or its start
    could not be confirmed. The app a file's name is tied to may be a spreadsheet,
    which could run a cell as a formula, so it is never used.
    """
    if sys.platform == "win32":
        try:
            subprocess.Popen(["notepad.exe", str(path)])
        except OSError:
            return False
        return True
    if sys.platform == "darwin":
        return _launch(["open", "-a", "TextEdit", str(path)], timeout_means_open=False)
    entry = _text_editor()
    return entry is not None and _launch(
        ["gio", "launch", str(entry), str(path)], timeout_means_open=False
    )


def _text_editor() -> Path | None:
    """The desktop entry of a known text editor on Linux, the one plain text opens with first."""
    preferred = ""
    try:
        asked = subprocess.run(
            ["xdg-mime", "query", "default", "text/plain"],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=OPEN_SECONDS,
            check=False,
        )
        if asked.returncode == 0:
            preferred = asked.stdout.strip().removesuffix(".desktop")
    except (OSError, subprocess.SubprocessError, ValueError):
        # The preference is optional: a computer without xdg-mime still has editors installed.
        pass
    order = [preferred] if preferred in KNOWN_TEXT_EDITORS else []
    home = os.environ.get("XDG_DATA_HOME") or str(Path.home() / ".local" / "share")
    shared = os.environ.get("XDG_DATA_DIRS") or "/usr/local/share:/usr/share"
    try:
        for name in [*order, *KNOWN_TEXT_EDITORS]:
            for folder in [home, *shared.split(":")]:
                entry = Path(folder) / "applications" / f"{name}.desktop"
                if entry.is_file():
                    return entry
    except OSError:
        return None
    return None


def _launch(command: list[str], *, timeout_means_open: bool = True) -> bool:
    """Runs an opener and says whether it opened the file.

    An opener that outlasts OPEN_SECONDS counts as having opened it when it waits for
    its app, as `open` and `xdg-open` may; one that returns at once does not, so
    `timeout_means_open` is false for it.
    """
    try:
        done = subprocess.run(
            command,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=OPEN_SECONDS,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return timeout_means_open
    except OSError:
        return False
    return done.returncode == 0


def _examples(number: int) -> str:
    return f"{number} example" if number == 1 else f"{number} examples"


class ExamplesWorker:
    """Draws examples of a run's name match, each draw on a thread of its own, and opens them.

    `opener` opens a file and says whether it could, or is None when the
    command was asked not to open anything, and `seed` gives each draw its seed.
    """

    def __init__(
        self,
        folder: Path,
        work: Callable[[], Path | None],
        say: Say = _print,
        opener: Callable[[Path], bool] | None = open_file,
        seed: Callable[[], int] = lambda: secrets.randbelow(MOST_SEED),
    ) -> None:
        self.folder = folder
        self.work = work
        self.say = say
        self.opener = opener
        self.seed = seed
        self._threads: list[threading.Thread] = []

    def submit(self, command: dict[str, Any], answer: Answer) -> None:
        thread = threading.Thread(
            target=self._draw, args=(command, answer), name="crosswalk-examples", daemon=True
        )
        self._threads = [*(item for item in self._threads if item.is_alive()), thread]
        thread.start()

    @property
    def busy(self) -> bool:
        return any(thread.is_alive() for thread in self._threads)

    def join(self, timeout: float | None = None) -> None:
        for thread in list(self._threads):
            thread.join(timeout)

    def _draw(self, command: dict[str, Any], answer: Answer) -> None:
        body = self._answer(command)
        try:
            answer(body)
        except Exception as error:
            self.say(f"Crosswalk could not be told about the examples: {error}", kind="problem")

    def _answer(self, command: dict[str, Any]) -> dict[str, Any]:
        """The file's name and counts, or why there is none (examplesAnswerSchema in folder.ts)."""
        work = self.work()
        if work is None:
            return {"ok": False, "error": "Send the datasets onto the canvas first."}
        try:
            drawn = draw_examples(
                work,
                command["runFolder"],
                command["stepId"],
                command["kind"],
                command["count"],
                self.seed(),
                datetime.now(UTC),
            )
        except PlanError as error:
            message = " ".join(error.problems) or str(error)
            return {"ok": False, "error": shorten(message, MOST_MEASURE_ERROR)}
        except Exception:
            # The details may quote a cell, so they stay in this terminal.
            self.say(traceback.format_exc(), kind="problem")
            return {
                "ok": False,
                "error": "The examples could not be drawn because of a problem reading the "
                "run's folder. The terminal where crosswalk is running shows the details.",
            }
        where = _shown(drawn.path, self.folder)
        what = f"{_examples(drawn.count)} of {drawn.label}"
        opened = self.opener is not None and self.opener(drawn.path)
        if opened:
            self.say(f"Opened {what} in {where}", kind="done")
        elif self.opener is None:
            self.say(f"Wrote {what} in {where}", kind="done")
        else:
            self.say(
                f"Wrote {what} in {where}, but nothing on this computer could open it. "
                "Open it from the folder.",
                kind="problem",
            )
        return {
            "ok": True,
            "fileName": drawn.path.name,
            "matches": drawn.matches,
            "noMatches": drawn.no_matches,
            "opened": opened,
        }


def _pairs(number: int) -> str:
    return f"{number} sample pair" if number == 1 else f"{number} sample pairs"


class PairsWorker:
    """Draws sample pairs before any run, each draw on a thread of its own, and opens them.

    `opener` opens a file and says whether it could, or is None when the
    command was asked not to open anything, `seed` gives each draw its seed, and
    `text_opener` opens, in the same way, a sample that is text because a cell
    begins like a spreadsheet formula.
    """

    def __init__(
        self,
        folder: Path,
        work: Callable[[], Path | None],
        say: Say = _print,
        opener: Callable[[Path], bool] | None = open_file,
        seed: Callable[[], int] = lambda: secrets.randbelow(MOST_SEED),
        text_opener: Callable[[Path], bool] | None = open_as_text,
    ) -> None:
        self.folder = folder
        self.work = work
        self.say = say
        self.opener = opener
        self.text_opener = text_opener
        self.seed = seed
        self._threads: list[threading.Thread] = []

    def submit(self, command: dict[str, Any], answer: Answer) -> None:
        thread = threading.Thread(
            target=self._draw, args=(command, answer), name="crosswalk-pairs", daemon=True
        )
        self._threads = [*(item for item in self._threads if item.is_alive()), thread]
        thread.start()

    @property
    def busy(self) -> bool:
        return any(thread.is_alive() for thread in self._threads)

    def join(self, timeout: float | None = None) -> None:
        for thread in list(self._threads):
            thread.join(timeout)

    def _draw(self, command: dict[str, Any], answer: Answer) -> None:
        body = self._answer(command)
        try:
            answer(body)
        except Exception as error:
            self.say(f"Crosswalk could not be told about the sample pairs: {error}", kind="problem")

    def _answer(self, command: dict[str, Any]) -> dict[str, Any]:
        """The file's name and counts, or why there is none (pairsAnswerSchema in folder.ts)."""
        work = self.work()
        if work is None:
            return {"ok": False, "error": "Send the datasets onto the canvas first."}
        try:
            drawn = sample_pairs(
                command["plan"],
                command["datasets"],
                self.folder,
                work,
                command["request"],
                self.seed(),
            )
        except PlanError as error:
            message = " ".join(error.problems) or str(error)
            return {"ok": False, "error": shorten(message, MOST_MEASURE_ERROR)}
        except Exception:
            # The details may quote a cell, so they stay in this terminal.
            self.say(traceback.format_exc(), kind="problem")
            return {
                "ok": False,
                "error": "The sample pairs could not be drawn because of a problem reading the "
                "files. The terminal where crosswalk is running shows the details.",
            }
        where = _shown(drawn.path, self.folder)
        if drawn.as_text:
            where += ", as text, since some cells begin like a spreadsheet formula"
        what = f"{_pairs(drawn.pairs)} of {drawn.label}"
        opener = self.text_opener if drawn.as_text else self.opener
        opened = opener is not None and opener(drawn.path)
        if opened:
            self.say(f"Opened {what} in {where}", kind="done")
        elif opener is None:
            self.say(f"Wrote {what} in {where}", kind="done")
        elif drawn.as_text:
            self.say(
                f"Wrote {what} in {where}, but no text editor on this computer could open it. "
                "Open it in a text editor from the folder, not a spreadsheet.",
                kind="problem",
            )
        else:
            self.say(
                f"Wrote {what} in {where}, but nothing on this computer could open it. "
                "Open it from the folder.",
                kind="problem",
            )
        return {
            "ok": True,
            "fileName": drawn.path.name,
            "pairs": drawn.pairs,
            "total": drawn.total,
            "opened": opened,
            "asText": drawn.as_text,
        }


def _shown(path: Path, folder: Path) -> str:
    """The file as the terminal names it: from the data folder, where crosswalk runs."""
    try:
        return path.resolve().relative_to(folder.resolve()).as_posix()
    except ValueError:
        return str(path)
