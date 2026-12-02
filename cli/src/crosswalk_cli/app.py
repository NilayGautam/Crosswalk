"""The `crosswalk` command.

It is the only thing a person types. At every start it first looks for a newer
release (update.py) and, when one is out, asks whether to update: Yes updates and
starts again, and No goes on to the question of whether to work Online or Offline,
where Online updates first. Offline serves the canvas from this computer with no account, no
network and no AI (offline.py). Online links the computer when it needs to,
lets the person choose a saved canvas or a new one, scans the folder, lets
them choose which files to send, opens the browser on the canvas, and then
waits for the server's commands until it is stopped.

The command is the source of truth: it saves the canvas in the data folder's
crosswalk/ folder, and the server only passes on what the browser asks for.
Answering the update question, choosing Online or Offline, choosing the canvas, choosing the files,
and saying which row of a table holds its column names when its first row may be data, are the only
things it asks in the terminal, and only when a person is there to press keys. The
row chosen is saved with the dataset, so a resumed canvas does not ask again.
"""

from __future__ import annotations

import json
import secrets
import threading
import time
import webbrowser
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Any

import typer
from crosswalk_runtime import (
    PlanError,
    accuracy_line,
    incomplete_run,
    score_sheet,
    waiting_sheets,
)
from crosswalk_runtime.audit import GROUP_LABELS
from rich.console import Console
from rich.progress import BarColumn, MofNCompleteColumn, Progress, TextColumn

from crosswalk_cli import __version__, limits, picker, store, update
from crosswalk_cli.api import (
    ApiError,
    Client,
    Disconnected,
    NotSignedIn,
    Session,
    SessionGone,
    parse_command,
)
from crosswalk_cli.datasets import (
    LIMITS,
    DatasetCard,
    Header,
    NotRead,
    Unsure,
    find_files,
    scan,
    shown,
)
from crosswalk_cli.headers import HeaderLooksLikeData
from crosswalk_cli.offline import PAGE, PageServer
from crosswalk_cli.offline import Session as OfflineSession
from crosswalk_cli.runs import (
    ExamplesWorker,
    MeasureWorker,
    PairsWorker,
    PlanWorker,
    open_as_text,
    open_file,
)
from crosswalk_cli.screen import Screen, Welcome, count, make, opening
from crosswalk_cli.workspace import (
    CANVAS_VERSION,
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
WAKE_SECONDS = 0.2
MAX_FOLDER_NAME_LENGTH = 255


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


@app.callback(invoke_without_command=True)
def crosswalk(
    context: typer.Context,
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
    offline: Annotated[
        bool,
        typer.Option(
            "--offline",
            help="Work offline: no AI, no sign-in, in a browser tab on this computer only.",
        ),
    ] = False,
    online: Annotated[
        bool,
        typer.Option(
            "--online",
            help=(
                "Work online, on the Crosswalk website, as the requested mode. "
                "A newer release may still ask first."
            ),
        ),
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
    if context.invoked_subcommand is not None:
        return
    if offline and online:
        errors.print("Choose one of --offline and --online, not both.")
        raise typer.Exit(2)
    if offline and server is not None:
        errors.print(
            "--offline uses no server, so it cannot be used with --server. "
            "Leave --server out, or choose Online."
        )
        raise typer.Exit(2)
    folder = Path.cwd()
    workspace = Workspace(folder)
    workspace.check()
    global _reserved
    if picker.interactive() and not show:
        # The whole session reads as one screen, from choosing the canvas to staying connected.
        _reserved = opening(console, _folder_name(folder), __version__)
    try:
        flagged = "offline" if offline else "online" if online else None
        if not show:
            # Before the look-up, so an update elsewhere waits for this crosswalk from its start.
            update.hold_running(say=lambda line: errors.print(line, soft_wrap=True))
        newest = None
        if not show and not offline and update.applies(store.server_url(server)):
            newest, flagged = _offer_update(flagged, ask=picker.interactive())
        mode = _choose_mode(workspace, flagged, ask=picker.interactive(), newest=newest)
        if newest is not None and mode == "online":
            # Online needs the newest release, so choosing it is choosing to update, which the
            # menu's Online row and the update question have already said.
            _install(newest)
            update.restart("--online")
        if show and mode == "offline":
            console.print(
                "Offline mode sends nothing anywhere, so there is nothing to show. "
                "Everything stays on this computer.",
                soft_wrap=True,
            )
            return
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
            mode=mode,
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
    mode: str = "online",
) -> None:
    canvas = None if opened is None else opened.canvas
    if mode == "offline" and canvas is not None and canvas.get("schemaVersion") != CANVAS_VERSION:
        raise ApiError(
            "This canvas was saved by an earlier crosswalk, before the toolbar. Run crosswalk "
            "and choose Online once to convert it, then it opens offline too."
        )
    try:
        scanned = _scan_folder(
            folder, follow_links, choose=choose, ask=picker.interactive(), canvas=canvas
        )
    except (KeyboardInterrupt, EOFError):
        errors.print("Stopped. Nothing was sent.")
        raise typer.Exit(130) from None
    # The keys are read only while a person is there to press them; o opens the page again.
    # Offline, o opens the page again with a new one-time key, which only the connection can make.
    holder: list[Connection] = []
    screen = make(
        console,
        opener=lambda url: holder[0].open_in_browser(url) if holder else webbrowser.open(url),
        keys=picker.interactive(),
    )
    connection: Connection
    if mode == "offline":
        connection = OfflineConnection(
            "", folder, workspace, opened, scanned, browser=browser, screen=screen
        )
    else:
        connection = Connection(
            store.server_url(server),
            folder,
            workspace,
            opened,
            scanned,
            browser=browser,
            screen=screen,
        )
    holder.append(connection)
    if show:
        # Printed plainly, so it can be piped to a file and read in full.
        print(json.dumps(connection.body(), indent=2, ensure_ascii=False))
        return
    name = None if opened is None else str(opened.canvas["name"])
    welcome = Welcome(
        folder=folder.name or str(folder),
        canvas=name,
        first=not workspace.names(),
        fitted=scanned.fitted,
        unticked=scanned.unticked,
        version=__version__,
        mode=mode,
    )
    screen.update(canvas=name)
    if opened is not None:
        # At once, so a terminal closed abruptly still leaves the mode last used here.
        workspace.remember_mode(mode)
    stopped = False
    try:
        # The screen is put back before anything below it is printed.
        with screen.shown(welcome):
            incomplete = None if opened is None else incomplete_run(opened.path)
            if opened is not None and incomplete is not None:
                screen.say(
                    f"The run in {_shown_path(folder, opened.path / 'runs' / incomplete)} "
                    "did not finish. The canvas offers to resume it."
                )
            try:
                connection.run()
            except KeyboardInterrupt:
                connection.interrupted()
                stopped = True
            except ApiError:
                connection.interrupted()
                raise
    except KeyboardInterrupt:
        stopped = True
    finally:
        connection.close()
        if connection.canvas is not None:
            if connection.settled():
                connection.canvas.release()
            else:
                # Released by the process ending, the one thing a writer cannot outlive.
                connection.canvas.keep_until_exit()
    if stopped:
        errors.print("Stopped. The canvas is no longer connected.")
        raise typer.Exit(130)


@app.command("audit")
def audit(
    sheet: Annotated[
        Path | None,
        typer.Argument(
            help="The verdict sheet to score. Without it, the one sheet still waiting is scored.",
        ),
    ] = None,
) -> None:
    """Score a verdict sheet you filled in by hand, and save the accuracy in its run's record."""
    folder = Path.cwd()
    if sheet is None:
        waiting = waiting_sheets(folder)
        if not waiting:
            errors.print(
                "No verdict sheet in this folder's canvases is waiting to be scored. Give the "
                "sheet's path, as in crosswalk audit crosswalk/<canvas>/runs/<run>/audits/<sheet>."
            )
            raise typer.Exit(1)
        if len(waiting) > 1:
            errors.print("Several verdict sheets are waiting to be scored. Give the one to score:")
            for found in waiting:
                errors.print(f"  {_shown_path(folder, found)}")
            raise typer.Exit(1)
        sheet = waiting[0]
    try:
        scored = score_sheet(sheet)
    except PlanError as error:
        errors.print(" ".join(error.problems) or str(error), soft_wrap=True)
        raise typer.Exit(1) from None
    console.print(f"{scored.label}: {accuracy_line(scored.entry)}", soft_wrap=True)
    for group in scored.entry["groups"]:
        console.print(f"  {_group_line(group)}", soft_wrap=True)
    console.print(f"Saved in {_shown_path(folder, scored.run_folder / 'run.json')}.")


def _group_line(group: dict[str, Any]) -> str:
    """One group of an audit in plain words: its verdicts and its accuracy."""
    name = GROUP_LABELS.get(str(group["group"]), str(group["group"]))
    verdicts = f"{group['correct']} correct, {group['wrong']} wrong, {group['unsure']} unsure"
    accuracy = group.get("accuracy")
    shown = "" if accuracy is None else f", accuracy {round(float(accuracy) * 100)}%"
    return f"{name}: {group['sampled']} of {group['size']} rows sampled, {verdicts}{shown}."


def _shown_path(folder: Path, path: Path) -> str:
    try:
        return path.resolve().relative_to(folder.resolve()).as_posix()
    except ValueError:
        return str(path)


# The lines the welcome box and header questions take at the top; the file list fits the rest.
_reserved = 0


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


def _offer_update(flagged: str | None, *, ask: bool) -> tuple[str | None, str | None]:
    """Look for a newer release before the Online or Offline question, and offer it if there is one.

    Gives the newer release's number, when choosing Online has to install it, and the mode
    flag to go on with: No to the update question drops `--online`, so the Online or Offline
    question is asked and Online there says it updates first. Online needs the newest
    release, so without a person to ask, a newer one stops the command before anything is
    sent. With no answer from GitHub in time the start goes on and says that Online needs a
    connection; an answer that cannot be read goes on silently. Answering Yes installs the
    release and starts the command again, so that path does not return.
    """
    answered, latest = update.release_answer()
    if not answered:
        if ask:
            console.print(
                "crosswalk could not check for updates. Online needs an internet connection.",
                soft_wrap=True,
            )
        return None, flagged
    if latest is None or not update.is_newer(latest, __version__):
        return None, flagged
    if not ask:
        errors.print(
            f"crosswalk {latest} is out, and Online needs it. "
            "Run crosswalk update, or crosswalk --offline.",
            soft_wrap=True,
        )
        raise typer.Exit(1)
    if update.running_elsewhere():
        console.print(
            "Another crosswalk is running on this computer. "
            f"Stop it to update to {latest}, or work Offline.",
            soft_wrap=True,
        )
        return latest, None
    with closing(picker.terminal_keys()) as keys:
        chosen = picker.choose_update(__version__, latest, keys, console)
    if chosen == "yes":
        _install(latest)
        update.restart(None)
    return latest, None


def _install(newest: str) -> None:
    """Install the release and say so, or say what stopped it, in words that fit its cause."""
    console.print(f"Updating crosswalk {__version__} to {newest}...", soft_wrap=True)
    line = update.INSTALL_LINE
    try:
        update.install(newest)
    except update.Busy as busy:
        errors.print(str(busy), soft_wrap=True)
        raise typer.Exit(1) from None
    except update.NotStarted as failed:
        errors.print(
            f"{failed} crosswalk {__version__} is still installed. To install by hand, run: {line}",
            soft_wrap=True,
        )
        raise typer.Exit(1) from None
    except update.Unfinished as failed:
        errors.print(
            f"{failed} The install may not have finished. To repair it, run: {line}",
            soft_wrap=True,
        )
        raise typer.Exit(1) from None
    except KeyboardInterrupt:
        errors.print(
            "The update was stopped, and the install may not have finished. "
            f"To repair it, run: {line}",
            soft_wrap=True,
        )
        raise typer.Exit(130) from None
    console.print(f"Updated crosswalk {__version__} to {newest}.", soft_wrap=True)


@app.command("update")
def update_command() -> None:
    """Install the newest release, now. It waits for no question and starts nothing."""
    if update.number(__version__) is None:
        errors.print(
            "This crosswalk was installed from a checkout, so it has no release to update to."
        )
        raise typer.Exit(1)
    latest = update.latest_release()
    if latest is None:
        errors.print(
            "crosswalk could not reach GitHub to find the newest release. Try again later.",
            soft_wrap=True,
        )
        raise typer.Exit(1)
    if not update.is_newer(latest, __version__):
        console.print(f"crosswalk {__version__} is the newest.")
        return
    _install(latest)


def _choose_mode(
    workspace: Workspace, flagged: str | None, *, ask: bool, newest: str | None = None
) -> str:
    """Online or Offline: the flag's, or the person's answer, or Online when nobody is there.

    The question starts on the mode this folder was last opened in, and on
    Online the first time, so Enter at once repeats it. With a newer release out, the Online
    row says that choosing it updates first.
    """
    if flagged is not None:
        return flagged
    if not ask:
        return "online"
    with closing(picker.terminal_keys()) as keys:
        return picker.choose_mode(workspace.last_mode() or "online", keys, console, newest)


def _client(server: str, token: str | None = None) -> Client:
    return Client(server, token)


class Backoff:
    """The wait before the next try, which grows until a try works."""

    def __init__(self, screen: Screen) -> None:
        self.screen = screen
        self._tries = 0

    def reset(self) -> None:
        self._tries = 0

    def wait(self) -> None:
        seconds = RETRY_SECONDS[min(self._tries, len(RETRY_SECONDS) - 1)]
        self._tries += 1
        self.screen.say(f"Trying again in {count(seconds, 'second')}.")
        time.sleep(seconds)


class Connection:
    """One canvas held open against the server until a stop or Ctrl+C."""

    mode = "online"

    def __init__(
        self,
        server: str,
        folder: Path,
        workspace: Workspace,
        canvas: CanvasFolder | None,
        scanned: Scanned,
        *,
        browser: bool,
        screen: Screen,
        offline: bool = False,
    ) -> None:
        self.server = server
        self.folder = folder
        self.workspace = workspace
        # The canvas this command holds open, once there is one.
        self.canvas = canvas
        self.scanned = scanned
        self.screen = screen
        say = screen.say
        self.worker = PlanWorker(
            folder,
            lambda: None if self.canvas is None else self.canvas.path,
            say=say,
            watch=screen.watch(),
            opener=open_file if browser else None,
            offline=offline,
        )
        self.measures = MeasureWorker(
            folder, lambda: None if self.canvas is None else self.canvas.path, say=say
        )
        self.browser = browser
        # Examples open with the computer's default app, unless nothing is to be opened.
        self.examples = ExamplesWorker(
            folder,
            lambda: None if self.canvas is None else self.canvas.path,
            say=say,
            opener=open_file if browser else None,
        )
        self.pairs = PairsWorker(
            folder,
            lambda: None if self.canvas is None else self.canvas.path,
            say=say,
            opener=open_file if browser else None,
            text_opener=open_as_text if browser else None,
        )
        self.backoff = Backoff(screen)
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

    def reopen_url(self, url: str) -> str:
        """The address the o key opens, given the one the status box shows."""
        return url

    def report(self, body: dict[str, Any]) -> None:
        if self.client is None or self.session is None:
            raise Disconnected("The command is not connected to Crosswalk.")
        self.client.report(self.session.id, body)

    def open_in_browser(self, url: str) -> object:
        return webbrowser.open(url)

    def close(self) -> None:
        """Whatever the connection still holds, let go once the command is ending."""

    def settled(self) -> bool:
        """Whether no work that writes files is still going, so the canvas may be let go."""
        return True

    def interrupted(self) -> bool:
        """After Ctrl+C: stop the work going on before its next step, and wait for that.

        The canvas is told at once. A second Ctrl+C ends the command without waiting, and
        gives True so that nothing else is waited for either.
        """
        doing = self.worker.doing
        if doing is None:
            return False
        self.screen.say(
            f"Stopping the {doing} before its next step. Press Ctrl+C again to stop at once.",
            kind="problem",
        )
        self.worker.stop()
        try:
            while self.worker.busy:
                self.worker.join(0.1)
        except KeyboardInterrupt:
            console.show_cursor(True)
            return True
        return False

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
                self.screen.update(state="reconnecting")
                self.screen.say(
                    str(error)
                    if isinstance(error, OutOfStep)
                    else "The server no longer holds this canvas, so it is sent again.",
                    kind="problem",
                )
                self.backoff.wait()
            except Disconnected as error:
                self.screen.update(state="reconnecting")
                self.screen.say(str(error), kind="problem")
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
        self.screen.say(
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
        spaced = _spaced(code.user_code)
        self.screen.update(state="linking", code=spaced, url=code.verification_uri_complete)
        self.screen.say("This computer is not linked to Crosswalk yet.")
        self.screen.say(
            "Confirm the code ",
            (spaced, "bold"),
            f" in the browser to link it: {code.verification_uri_complete}",
        )
        self._open(code.verification_uri_complete)
        self.screen.say("Waiting for you to confirm it.")
        token = client.wait_for_token(code)
        store.save_token(self.server, token)
        account = _client(self.server, token).me()
        self.screen.update(state="starting", code=None, url=None)
        self.screen.say("Linked to ", (account["email"], "bold"), ".", kind="done")
        return token

    def _announce(self, session: Session, first: bool) -> None:
        self.screen.update(url=session.url)
        if not session.needs_approval:
            self.screen.say(f"The canvas is open in the browser: {session.url}")
        elif self.canvas is None:
            self.screen.say(f"Name the canvas and send the datasets in the browser: {session.url}")
        else:
            self.screen.say(
                f"Some files changed. Send them onto the canvas in the browser: {session.url}"
            )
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
                        self.screen.update(state="connected")
                        self.screen.say(
                            "Connected again."
                            if connected_before
                            else "Connected. Keep this running, and press Ctrl+C to stop.",
                            kind="done",
                        )
                        connected_before = True
                        # A run that finished while the server could not be told is told now.
                        self.worker.resend(self.report)
                    elif event.name == "command" and self._obey(client, session, event.data):
                        return
                raise Disconnected("The connection to Crosswalk ended.")
            except Disconnected as error:
                self.screen.update(state="reconnecting")
                self.screen.say(str(error), kind="problem")
                self.backoff.wait()

    def _obey(self, client: Client, session: Session, data: str) -> bool:
        """Carry out one command. True when it says to stop."""
        try:
            command = parse_command(data)
        except ValueError:
            self.screen.say(
                "Crosswalk sent a command this version cannot read. Update crosswalk.",
                kind="problem",
            )
            return False
        kind = command["type"]
        if kind == "change":
            answer = self._save(command["change"])
            try:
                client.answer(session.id, command["changeId"], answer)
            except ApiError as error:
                if not answer["ok"]:
                    self.screen.say(
                        f"Crosswalk could not be told the change was not saved: {error}",
                        kind="problem",
                    )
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
        elif kind == "examples":
            self.examples.submit(
                command,
                lambda body: client.answer_examples(session.id, command["examplesId"], body),
            )
        elif kind == "pairs":
            self.pairs.submit(
                command,
                lambda body: client.answer_pairs(session.id, command["pairsId"], body),
            )
        elif kind in ("estimate", "run"):
            self.screen.say(
                f"The canvas asked for {'an estimate' if kind == 'estimate' else 'a run'}."
            )
            self.worker.submit(command, self.report)
        elif kind == "stop":
            if self.worker.busy:
                self.screen.say("Finishing the run that is going first.")
                self.worker.join()
            self.screen.update(state="stopped")
            self.screen.say(f"Stopped. {command['reason']}")
            return True
        else:
            self.screen.say(
                "Crosswalk asked for something this version does not know. Update crosswalk.",
                kind="problem",
            )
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
            self.screen.say("Saved the datasets on the canvas.", kind="done")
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
        self.workspace.remember_mode(self.mode)
        name = str(made.canvas["name"])
        self.screen.update(canvas=name)
        self.screen.say(
            "Saved the canvas ",
            (name, "bold"),
            f" in {_shown_path(self.folder, made.path)}.",
            kind="done",
        )
        return {
            "ok": True,
            "revision": made.canvas["revision"],
            "updatedAt": made.canvas["updatedAt"],
        }


class OutOfStep(SessionGone):
    """The server may hold the canvas as it was before a change this command saved."""


class OfflineConnection(Connection):
    """One canvas held open by a page server on this computer, until Ctrl+C.

    Nothing leaves the computer: no sign-in, no hosted server, no AI provider.
    The canvas is saved by the same code as online, so its file is the same.
    """

    mode = "offline"

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, offline=True, **kwargs)
        self.page: PageServer | None = None

    def save(self, change: dict[str, Any]) -> dict[str, Any]:
        """Saves a change the page asked for, as the hosted server would have asked the command."""
        return self._save(change)

    def open_in_browser(self, url: str) -> object:
        # A new one-time key each time, since the one in the first address was spent.
        entry = url if self.page is None else self.page.entry_url()
        if not webbrowser.open(entry):
            raise OSError(f"no browser was found. Open {entry} once, in a browser on this computer")
        return True

    def run(self) -> None:
        if not (PAGE / "canvas" / "index.html").is_file():
            raise ApiError(
                "This copy of crosswalk has no offline page, so Offline cannot open. "
                "Install crosswalk again, or build the page with pnpm install-cli."
            )
        session = OfflineSession(secrets.token_hex(16), self.body(), self)
        self.page = PageServer(session)
        self.page.start()
        self.screen.update(state="offline", url=self.page.address)
        entry = self.page.entry_url()
        if self.browser and webbrowser.open(entry):
            self.screen.say(
                f"Offline. The canvas is open in the browser at {self.page.address}. "
                "Keep this running, and press Ctrl+C to stop.",
                kind="done",
            )
        else:
            if self.browser:
                self.screen.say("The browser could not be opened.", kind="problem")
            self.screen.say(
                f"Offline. Open the canvas once, in a browser on this computer: {entry}",
                kind="done",
            )
            self.screen.say("Keep this running, and press Ctrl+C to stop.")
        self.wait()

    def wait(self) -> None:
        """Until Ctrl+C, which arrives here as KeyboardInterrupt."""
        # Wake often: with polars loaded a Ctrl+C is not seen by a main thread asleep in one
        # untimed wait, and the handler only runs when the main thread runs.
        never = threading.Event()
        while not never.wait(WAKE_SECONDS):
            pass

    def interrupted(self) -> bool:
        # No new work is taken from the page, then the work going on is stopped and reported
        # while the page still has its streams, and only then does the page go.
        if self.page is not None:
            self.page.session.refuse_new_work()
        if super().interrupted():
            return True
        # What the page asked for that writes files, such as examples, is finished before the
        # canvas is let go. A second Ctrl+C ends the wait, and then the canvas stays held until
        # the process ends, so nothing else opens it while a file is still being written.
        try:
            for worker in (self.measures, self.examples, self.pairs):
                while worker.busy:
                    worker.join(WAKE_SECONDS)
        except KeyboardInterrupt:
            console.show_cursor(True)
            return True
        return False

    def settled(self) -> bool:
        return not any(
            worker.busy for worker in (self.worker, self.measures, self.examples, self.pairs)
        )

    def close(self) -> None:
        if self.page is not None:
            self.page.stop()
            self.page = None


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

    A table whose header row may be data is asked about when `ask`, and held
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
            for file, outcome in scan(folder, found.files, _chosen_headers(canvas)):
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
        settled = _ask_header(item) if ask else item.held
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
                reserved=_reserved,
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


def _chosen_headers(canvas: dict[str, Any] | None) -> dict[str, Header]:
    """The header rows the person chose before, as the canvas saved them, by dataset key."""
    datasets = [] if canvas is None else canvas["datasets"]
    return {
        dataset["key"]: Header.from_json(dataset["header"])
        for dataset in datasets
        if dataset.get("header") is not None
    }


def _ask_header(item: Unsure) -> DatasetCard | NotRead:
    """Ask which row of the table holds its column names. Gives its card, or why it is left out.

    A row whose names look like values too is refused, and the person chooses again.
    """
    cards: dict[Header, DatasetCard] = {}

    def refuse(header: Header) -> str | None:
        try:
            cards[header] = item.take(header)
        except HeaderLooksLikeData as held:
            # Said in one line under the list, so the row's number comes first.
            if not held.suspects:
                return f"Row {header.row} has no rows beneath it. Choose another."
            return f"Row {header.row} looks like data too: {shown(held.suspects)}."
        return None

    global _reserved
    # Closed after the answer, so the terminal is put back before anything else is drawn.
    with closing(picker.terminal_keys()) as keys:
        answer = picker.choose_header(
            item.label,
            item.preview(),
            item.suspects,
            keys,
            console,
            refuse=refuse,
            first_may_be_names=item.first_may_be_names,
            noun=item.noun,
        )
    # The question and its answer stay above the file list, which fits beneath them.
    _reserved += answer.lines
    return item.left_out() if answer.header is None else cards[answer.header]


def _spaced(code: str) -> str:
    """ABCD1234 is easier to compare as ABCD-1234."""
    middle = len(code) // 2
    return f"{code[:middle]}-{code[middle:]}" if len(code) >= 6 and "-" not in code else code
