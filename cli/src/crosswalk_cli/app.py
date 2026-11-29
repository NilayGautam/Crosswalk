"""The `crosswalk` command.

It is the only thing a person types. It links the computer when it needs to,
lets the person choose a saved canvas or a new one, scans the folder, lets
them choose which files to send, opens the browser on the canvas, and then
waits for the server's commands until it is stopped.

The command is the source of truth: it saves the canvas in the data folder's
crosswalk/ folder, and the server only passes on what the browser asks for.
Choosing the canvas, choosing the files, and saying whether a table's first
row is column names when only the person can tell, are the only things it
asks in the terminal, and only when a person is there to press keys.
"""

from __future__ import annotations

import json
import time
import webbrowser
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Any

import typer
from crosswalk_runtime import Progress as RunProgress
from crosswalk_runtime import Snapshot, incomplete_run
from rich.console import Console, Group
from rich.live import Live
from rich.progress import BarColumn, MofNCompleteColumn, Progress, TextColumn
from rich.progress_bar import ProgressBar
from rich.table import Table
from rich.text import Text

from crosswalk_cli import __version__, limits, picker, store
from crosswalk_cli.api import (
    ApiError,
    Client,
    Disconnected,
    NotSignedIn,
    Session,
    SessionGone,
    parse_command,
)
from crosswalk_cli.datasets import LIMITS, DatasetCard, NotRead, Unsure, find_files, scan
from crosswalk_cli.runs import MeasureWorker, PlainWatch, PlanWorker, Watch
from crosswalk_cli.workspace import (
    CanvasFolder,
    Damaged,
    Marks,
    Saved,
    Workspace,
    compare,
    in_use,
)

app = typer.Typer(
    help="Open the datasets in this folder on a Crosswalk canvas, and keep the canvas connected.",
    add_completion=False,
    rich_markup_mode=None,
)
# Names from the user's files and account are printed exactly as they are, so
# nothing that is printed is read as Rich markup or as an emoji code.
console = Console(highlight=False, markup=False, emoji=False)
errors = Console(stderr=True, highlight=False, markup=False, emoji=False)

# How long to wait before trying the server again, doubling up to the last.
RETRY_SECONDS = (1, 2, 4, 8, 16, 30)
MAX_FOLDER_NAME_LENGTH = 255
# The widest the bar of steps done is drawn, in cells.
BAR_WIDTH = 20


def main() -> None:
    try:
        app()
    except ApiError as error:
        errors.print(str(error), style="red", soft_wrap=True)
        raise SystemExit(1) from None


def _version(value: bool) -> None:
    if value:
        console.print(f"crosswalk {__version__}")
        raise typer.Exit


@app.command()
def crosswalk(
    server: Annotated[
        str | None,
        typer.Option(
            "--server",
            help="Address of the Crosswalk server. Without it, CROSSWALK_SERVER is used.",
        ),
    ] = None,
    show: Annotated[
        bool,
        typer.Option("--show", help="Print exactly what would be sent, then stop."),
    ] = False,
    follow_links: Annotated[
        bool,
        typer.Option(
            "--follow-links",
            help="Also read files and folders that are links to somewhere inside this folder.",
        ),
    ] = False,
    all_files: Annotated[
        bool,
        typer.Option(
            "--all",
            help="Send every file that can be sent, without choosing them in the terminal.",
        ),
    ] = False,
    no_browser: Annotated[
        bool,
        typer.Option("--no-browser", help="Print the pages to open instead of opening them."),
    ] = False,
    new: Annotated[
        bool,
        typer.Option("--new", help="Start a new canvas, without choosing among the saved ones."),
    ] = False,
    version: Annotated[
        bool,
        typer.Option("--version", callback=_version, is_eager=True, help="Print the version."),
    ] = False,
) -> None:
    """Choose a canvas, send the files you choose to it, and stay connected."""
    folder = Path.cwd()
    workspace = Workspace(folder)
    workspace.check()
    try:
        opened = _choose_canvas(workspace, new=new, ask=picker.interactive())
    except (KeyboardInterrupt, EOFError):
        errors.print("Stopped. Nothing was sent.")
        raise typer.Exit(130) from None
    try:
        _crosswalk(
            folder,
            workspace,
            opened,
            server=server,
            show=show,
            follow_links=follow_links,
            choose=not all_files and picker.interactive(),
            browser=not no_browser,
        )
    finally:
        if opened is not None:
            opened.release()


def _crosswalk(
    folder: Path,
    workspace: Workspace,
    opened: CanvasFolder | None,
    *,
    server: str | None,
    show: bool,
    follow_links: bool,
    choose: bool,
    browser: bool,
) -> None:
    canvas = None if opened is None else opened.canvas
    try:
        scanned = _scan_folder(
            folder, follow_links, choose=choose, ask=picker.interactive(), canvas=canvas
        )
    except (KeyboardInterrupt, EOFError):
        errors.print("Stopped. Nothing was sent.")
        raise typer.Exit(130) from None
    connection = Connection(
        store.server_url(server), folder, workspace, opened, scanned, browser=browser
    )
    if show:
        # Printed plainly, so it can be piped to a file and read in full.
        print(json.dumps(connection.body(), indent=2, ensure_ascii=False))
        return
    if opened is not None:
        _say("Opening the canvas ", (str(opened.canvas["name"]), "bold"), ".")
    else:
        _say("Starting a new canvas." if workspace.names() else "Starting the first canvas here.")
    _print_summary(scanned.fitted, scanned.unticked)
    incomplete = None if opened is None else incomplete_run(opened.path)
    if opened is not None and incomplete is not None:
        _say(
            f"The run in {_shown_path(folder, opened.path / 'runs' / incomplete)} did not finish. "
            "The canvas offers to resume it."
        )
    try:
        connection.run()
    except KeyboardInterrupt:
        connection.interrupted()
        errors.print("Stopped. The canvas is no longer connected.")
        raise typer.Exit(130) from None
    except ApiError:
        connection.interrupted()
        raise
    finally:
        if connection.canvas is not None:
            connection.canvas.release()


def _shown_path(folder: Path, path: Path) -> str:
    return path.relative_to(folder).as_posix()


def _choose_canvas(workspace: Workspace, *, new: bool, ask: bool) -> CanvasFolder | None:
    """The saved canvas to open, held open, or None for a new one.

    With saved canvases and someone at the terminal, they choose; without, the
    most recent is opened. `--new`, or a folder with none, starts a new one.
    """
    saved = workspace.saved()
    readable = [item for item in saved if item.canvas is not None]
    if new or not readable:
        return None
    chosen: Saved | None
    if ask:
        busy = [item for item in readable if in_use(item.path)]
        with closing(picker.terminal_keys()) as keys:
            chosen = picker.choose_canvas(picker.canvas_choices(saved, busy), keys, console)
    else:
        chosen = readable[0]
    if chosen is None:
        return None
    try:
        opened = CanvasFolder.open(chosen.path)
    except Damaged as damaged:
        raise ApiError(f"The canvas {chosen.name} cannot be opened. {damaged}") from None
    return opened


def _client(server: str, token: str | None = None) -> Client:
    return Client(server, token)


def _say(*parts: str | tuple[str, str]) -> None:
    # Lines are never broken, so an address stays whole and can be copied.
    console.print(Text.assemble(*parts), soft_wrap=True)


class Backoff:
    """The wait before the next try, which grows until a try works."""

    def __init__(self) -> None:
        self._tries = 0

    def reset(self) -> None:
        self._tries = 0

    def wait(self) -> None:
        seconds = RETRY_SECONDS[min(self._tries, len(RETRY_SECONDS) - 1)]
        self._tries += 1
        _say(f"Trying again in {_count(seconds, 'second')}.")
        time.sleep(seconds)


class LiveWatch:
    """One line that redraws itself while an estimate or run works, in a terminal that can."""

    def __init__(self) -> None:
        self._live: Live | None = None

    def begin(self, what: str, progress: RunProgress) -> None:
        heading = "Estimating" if what == "estimate" else "Running"

        class Drawn:
            def __rich__(self) -> Group:
                return Group(*_progress_lines(heading, progress.snapshot(), console.size.width))

        self._live = Live(Drawn(), console=console, refresh_per_second=4, transient=True)
        self._live.start()

    def step(self, snapshot: Snapshot) -> None:
        del snapshot

    def end(self) -> None:
        if self._live is not None:
            self._live.stop()
            self._live = None


def _clock(seconds: float) -> str:
    whole = round(seconds)
    hours, rest = divmod(whole, 3600)
    minutes, seconds_left = divmod(rest, 60)
    return f"{hours}:{minutes:02}:{seconds_left:02}" if hours else f"{minutes}:{seconds_left:02}"


def _size(count: int) -> str:
    """A size on disk, counting 1,000 to a unit as the canvas does."""
    if count < 1000:
        return f"{count:,} bytes"
    value, unit = count / 1000, "KB"
    for larger in ("MB", "GB", "TB"):
        if value < 1000:
            break
        value, unit = value / 1000, larger
    return f"{value:.1f} {unit}"


def _progress_lines(heading: str, snapshot: Snapshot, width: int) -> list[Text | Table]:
    """The step, a bar of the steps done, and the figures, each cut to the width so none wraps."""
    done, total = snapshot.steps_done, snapshot.steps_total
    figures = [f"step {min(done + 1, total)} of {total}"] if total else []
    if snapshot.rows is not None:
        figures.append(f"{snapshot.rows:,} rows")
    figures.append(f"{_clock(snapshot.seconds)} so far")
    if snapshot.seconds_left is not None:
        figures.append(f"about {_clock(snapshot.seconds_left)} left")
    if snapshot.output_bytes is not None:
        figures.append(f"{_size(snapshot.output_bytes)} written")
    if snapshot.cached_steps:
        figures.append(f"{_count(snapshot.cached_steps, 'step')} from the cache")
    step = Text.assemble((f"{heading}: ", "bold"), snapshot.step or "starting", no_wrap=True)
    step.truncate(width, overflow="ellipsis")
    bar_width = min(BAR_WIDTH, max(width // 4, 1))
    numbers = Text(", ".join(figures), style="dim", no_wrap=True)
    numbers.truncate(max(width - bar_width - 2, 1), overflow="ellipsis")
    row = Table.grid(padding=(0, 2))
    row.add_row(ProgressBar(total=max(total, 1), completed=done, width=bar_width), numbers)
    return [step, row]


class Connection:
    """One canvas held open against the server until a stop or Ctrl+C."""

    def __init__(
        self,
        server: str,
        folder: Path,
        workspace: Workspace,
        canvas: CanvasFolder | None,
        scanned: Scanned,
        *,
        browser: bool,
    ) -> None:
        self.server = server
        self.folder = folder
        self.workspace = workspace
        # The canvas this command holds open, once there is one.
        self.canvas = canvas
        self.scanned = scanned
        # A display that redraws itself needs a terminal that can move the cursor back.
        redraws = console.is_terminal and not console.is_dumb_terminal
        watch: Watch = LiveWatch() if redraws else PlainWatch(_say)
        self.worker = PlanWorker(
            folder, lambda: None if self.canvas is None else self.canvas.path, say=_say, watch=watch
        )
        self.measures = MeasureWorker(
            folder, lambda: None if self.canvas is None else self.canvas.path, say=_say
        )
        self.browser = browser
        self.backoff = Backoff()
        # The client and session the command holds now, which every report goes to,
        # including those of a run that started before the command reconnected.
        self.client: Client | None = None
        self.session: Session | None = None
        # Whether the scan has been sent onto the canvas, so the canvas as it is now is the scan.
        self.sent = False

    def body(self) -> dict[str, Any]:
        """What opening the session sends: the scan, the canvas as it is saved now, and the work."""
        canvas = None if self.canvas is None else self.canvas.canvas
        cards = self.scanned.fitted.cards
        if self.sent and canvas is not None:
            # A card removed from the canvas stays removed, and nothing is to be sent again.
            on_canvas = {dataset["key"] for dataset in canvas["datasets"]}
            cards = [card for card in cards if card.key in on_canvas]
            marks = Marks([], [])
        else:
            marks = compare(canvas, self.scanned.sendable)
        chosen = {card.key for card in cards}
        names = self.workspace.names()
        mine = None if canvas is None else str(canvas["name"])
        return {
            "sessionId": None if self.session is None else self.session.id,
            "folderName": _folder_name(self.folder),
            "takenNames": [name for name in names if name != mine],
            "datasets": [card.to_json() for card in cards],
            "notRead": [item.to_json() for item in self.scanned.fitted.not_read],
            "canvas": canvas,
            "changedKeys": [key for key in marks.changed if key in chosen],
            "missingKeys": marks.missing,
            "incompleteRun": None if self.canvas is None else incomplete_run(self.canvas.path),
            "run": self.worker.carried(),
        }

    def report(self, body: dict[str, Any]) -> None:
        if self.client is None or self.session is None:
            raise Disconnected("The command is not connected to Crosswalk.")
        self.client.report(self.session.id, body)

    def interrupted(self) -> None:
        """After Ctrl+C: stop the work going on before its next step, and wait for that.

        The canvas is told at once. A second Ctrl+C ends the command without waiting.
        """
        doing = self.worker.doing
        if doing is None:
            return
        _say(f"Stopping the {doing} before its next step. Press Ctrl+C again to stop at once.")
        self.worker.stop()
        try:
            while self.worker.busy:
                self.worker.join(0.1)
        except KeyboardInterrupt:
            console.show_cursor(True)

    def run(self) -> None:
        first = True
        while True:
            try:
                client = self._linked_client()
                session = client.open_session(self.body())
                self.client, self.session = client, session
                self.sent = self.sent or not session.needs_approval
                self._upgrade(session)
                self._announce(session, first)
                first = False
                self._follow(client, session)
                return
            except NotSignedIn:
                store.delete_token(self.server)
            except SessionGone as error:
                _say(
                    str(error)
                    if isinstance(error, OutOfStep)
                    else "The server no longer holds this canvas, so it is sent again."
                )
                self.backoff.wait()
            except Disconnected as error:
                _say(str(error))
                self.backoff.wait()

    def _upgrade(self, session: Session) -> None:
        """Saves the canvas the server converted from the shape saved before Canvas tools."""
        if session.upgraded is None or self.canvas is None:
            return
        if self.canvas.canvas.get("schemaVersion") == session.upgraded.get("schemaVersion"):
            return
        try:
            self.canvas.upgrade(session.upgraded)
        except (Damaged, OSError) as error:
            raise ApiError(
                "This canvas was saved by an earlier crosswalk, and it could not be saved in "
                f"its new form, so it was not opened. It is kept as it was. {error}"
            ) from None
        _say(
            "This canvas was saved by an earlier crosswalk, so it was converted to the new form. "
            "The old file is kept beside it as canvas.v1.json until you save a change."
        )

    def _open(self, url: str) -> None:
        if self.browser:
            webbrowser.open(url)

    def _linked_client(self) -> Client:
        token = store.load_token(self.server)
        if token is None:
            token = self._link()
        return _client(self.server, token)

    def _link(self) -> str:
        """Link this computer through the browser, and return its token."""
        client = _client(self.server)
        code = client.request_device_code()
        _say("This computer is not linked to Crosswalk yet.")
        _say(
            "Confirm the code ",
            (_spaced(code.user_code), "bold"),
            f" in the browser to link it: {code.verification_uri_complete}",
        )
        self._open(code.verification_uri_complete)
        _say("Waiting for you to confirm it.")
        token = client.wait_for_token(code)
        store.save_token(self.server, token)
        account = _client(self.server, token).me()
        _say("Linked to ", (account["email"], "bold"), ".")
        return token

    def _announce(self, session: Session, first: bool) -> None:
        if not session.needs_approval:
            _say(f"The canvas is open in the browser: {session.url}")
        elif self.canvas is None:
            _say(f"Name the canvas and send the datasets in the browser: {session.url}")
        else:
            _say(f"Some files changed. Send them onto the canvas in the browser: {session.url}")
        # A tab is open already when the command opens its session again.
        if first:
            self._open(session.url)

    def _follow(self, client: Client, session: Session) -> None:
        """Hold the commands stream open, reconnecting when it drops, until told to stop."""
        connected_before = False
        while True:
            try:
                for event in client.commands(session.id):
                    if event.name == "ready":
                        self.backoff.reset()
                        _say(
                            "Connected again."
                            if connected_before
                            else "Connected. Keep this running, and press Ctrl+C to stop."
                        )
                        connected_before = True
                        # A run that finished while the server could not be told is told now.
                        self.worker.resend(self.report)
                    elif event.name == "command" and self._obey(client, session, event.data):
                        return
                raise Disconnected("The connection to Crosswalk ended.")
            except Disconnected as error:
                _say(str(error))
                self.backoff.wait()

    def _obey(self, client: Client, session: Session, data: str) -> bool:
        """Carry out one command. True when it says to stop."""
        try:
            command = parse_command(data)
        except ValueError:
            _say("Crosswalk sent a command this version cannot read. Update crosswalk.")
            return False
        kind = command["type"]
        if kind == "change":
            answer = self._save(command["change"])
            try:
                client.answer(session.id, command["changeId"], answer)
            except ApiError as error:
                if not answer["ok"]:
                    _say(f"Crosswalk could not be told the change was not saved: {error}")
                    return False
                # The server would hold the canvas as it was, so it is sent the canvas as saved.
                raise OutOfStep(
                    f"Crosswalk could not be told the change was saved, so the canvas is sent "
                    f"to it again as it is saved: {error}"
                ) from None
        elif kind == "measure":
            self.measures.submit(
                command,
                lambda body: client.answer_measure(session.id, command["measureId"], body),
            )
        elif kind in ("estimate", "run"):
            _say(f"The canvas asked for {'an estimate' if kind == 'estimate' else 'a run'}.")
            self.worker.submit(command, self.report)
        elif kind == "stop":
            if self.worker.busy:
                _say("Finishing the run that is going first.")
                self.worker.join()
            _say(f"Stopped. {command['reason']}")
            return True
        else:
            _say("Crosswalk asked for something this version does not know. Update crosswalk.")
        return False

    def _save(self, change: dict[str, Any]) -> dict[str, Any]:
        """Saves a change in canvas.json, and gives the answer for the server."""
        if change.get("kind") == "create":
            return self._create(change.get("canvas"))
        if self.canvas is None:
            return {"ok": False, "error": "This canvas has not been made yet.", "stale": False}
        answer = self.canvas.apply(change)
        if answer["ok"] and change.get("kind") == "datasets":
            self.sent = True
            _say("Saved the datasets on the canvas.")
        return answer

    def _create(self, canvas: object) -> dict[str, Any]:
        if self.canvas is not None:
            return {"ok": False, "error": "This canvas has been made already.", "stale": False}
        try:
            made = self.workspace.create(canvas if isinstance(canvas, dict) else {})
        except Damaged as damaged:
            return {"ok": False, "error": str(damaged), "stale": False}
        except OSError as error:
            return {
                "ok": False,
                "error": f"The canvas's folder could not be made ({error.strerror}).",
                "stale": False,
            }
        self.canvas = made
        self.sent = True
        _say(
            "Saved the canvas ",
            (str(made.canvas["name"]), "bold"),
            f" in {_shown_path(self.folder, made.path)}.",
        )
        return {
            "ok": True,
            "revision": made.canvas["revision"],
            "updatedAt": made.canvas["updatedAt"],
        }


class OutOfStep(SessionGone):
    """The server may hold the canvas as it was before a change this command saved."""


def _folder_name(folder: Path) -> str:
    return limits.shorten(folder.name or "Folder", MAX_FOLDER_NAME_LENGTH)


@dataclass(frozen=True)
class Scanned:
    """What the scan found and the person chose."""

    fitted: limits.Fitted
    # Every card that could be sent, ticked or not, which the canvas's datasets are compared with.
    sendable: list[dict[str, Any]]
    unticked: int


def _scan_folder(
    folder: Path,
    follow_links: bool,
    *,
    choose: bool,
    ask: bool = False,
    canvas: dict[str, Any] | None = None,
) -> Scanned:
    """Read the folder, let the person choose what to send when `choose`, and fit it to a request.

    A table whose first row may be data is asked about when `ask`, and held
    back otherwise. A card the server would refuse whatever else is sent
    cannot be chosen; it is listed as not read. Files the person unticks are
    left out entirely, and only their number is given back, beside what is
    sent. For a resumed `canvas`, the list marks the files that changed and
    lists those that are gone.
    """
    found = find_files(folder, follow_links=follow_links)
    cards: list[DatasetCard] = []
    not_read: list[NotRead] = list(found.not_read)
    unsure: list[Unsure] = []
    if found.files:
        progress = Progress(
            TextColumn("Reading"),
            BarColumn(),
            MofNCompleteColumn(),
            TextColumn("{task.description}", markup=False),
            console=errors,
            transient=True,
        )
        with progress:
            task = progress.add_task("", total=len(found.files))
            for file, outcome in scan(folder, found.files):
                progress.update(task, advance=1, description=file.name)
                for item in outcome:
                    if isinstance(item, NotRead):
                        not_read.append(item)
                    elif isinstance(item, Unsure):
                        unsure.append(item)
                    else:
                        cards.append(item)
    # Asked once the files are read, so the question is not drawn over the progress bar.
    for item in unsure:
        settled = item.settle(_ask_header(item) if ask else None)
        (not_read if isinstance(settled, NotRead) else cards).append(settled)
    sendable: list[DatasetCard] = []
    for card in cards:
        reason = limits.problem(card.to_json())
        if reason is None:
            sendable.append(card)
        else:
            not_read.append(NotRead(card.label, LIMITS, reason))
    sent = [card.to_json() for card in sendable]
    marks = compare(canvas, sent)
    chosen = sendable
    if choose and (sendable or marks.missing):
        # Closed after the choice, so the terminal is put back even when Ctrl+C stops it mid-draw.
        with closing(picker.terminal_keys()) as keys:
            chosen = picker.choose(
                picker.file_choices(
                    sendable,
                    not_read,
                    changed=marks.changed,
                    missing=_missing_labels(canvas, marks),
                ),
                keys,
                console,
            )
    return Scanned(limits.fit(chosen, not_read), sent, len(sendable) - len(chosen))


def _missing_labels(canvas: dict[str, Any] | None, marks: Marks) -> list[str]:
    """The canvas's datasets that are gone, named as the file list names files."""
    gone = set(marks.missing)
    datasets = [] if canvas is None else canvas["datasets"]
    return [
        dataset["path"] if dataset["sheet"] is None else f"{dataset['path']} / {dataset['sheet']}"
        for dataset in datasets
        if dataset["key"] in gone
    ]


def _ask_header(item: Unsure) -> bool:
    # Closed after the answer, so the terminal is put back before anything else is drawn.
    with closing(picker.terminal_keys()) as keys:
        return picker.ask_header(item.label, item.suspects, keys, console)


def _print_summary(fitted: limits.Fitted, unticked: int) -> None:
    if fitted.cards:
        table = Table(box=None, pad_edge=False, header_style="bold")
        table.add_column("Dataset", overflow="fold")
        table.add_column("Rows", justify="right")
        table.add_column("Columns", justify="right")
        for card in fitted.cards:
            table.add_row(Text(card.label), f"{card.row_count:,}", f"{len(card.columns):,}")
        console.print(table)
    elif unticked == 0:
        _say("No datasets were found in this folder.")
        _say("Crosswalk reads CSV, TSV, XLSX, XLS, Parquet, and Stata .dta files.")
    if unticked:
        _say(f"{_count(unticked, 'dataset')} left unticked, so not sent.")
    for item in fitted.not_read:
        note = item.detail if item.local is None else f"{item.detail} {item.local}"
        _say("Not read: ", (item.path, "bold"), f". {note}")
    if fitted.dropped:
        _say(f"{fitted.dropped:,} more not read, too many to list in the browser.")


def _count(number: int, noun: str) -> str:
    return f"{number} {noun}" if number == 1 else f"{number} {noun}s"


def _spaced(code: str) -> str:
    """ABCD1234 is easier to compare as ABCD-1234."""
    middle = len(code) // 2
    return f"{code[:middle]}-{code[middle:]}" if len(code) >= 6 and "-" not in code else code
