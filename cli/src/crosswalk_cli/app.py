"""The `crosswalk` command.

It is the only thing a person types. It links the computer when it needs to,
scans the folder, opens the browser where the person approves what is sent,
and then waits for the server's commands until it is stopped. It never asks a
question in the terminal.
"""

from __future__ import annotations

import json
import time
import webbrowser
from pathlib import Path
from typing import Annotated, Any

import typer
from rich.console import Console
from rich.progress import BarColumn, MofNCompleteColumn, Progress, TextColumn
from rich.table import Table
from rich.text import Text

from crosswalk_cli import __version__, limits, store
from crosswalk_cli.api import (
    ApiError,
    Client,
    Disconnected,
    NotSignedIn,
    Session,
    SessionGone,
    parse_command,
)
from crosswalk_cli.datasets import DatasetCard, NotRead, find_files, scan
from crosswalk_cli.runs import PlanWorker

app = typer.Typer(
    help="Put the datasets in this folder on a Crosswalk canvas, and keep the folder connected.",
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
    no_browser: Annotated[
        bool,
        typer.Option("--no-browser", help="Print the pages to open instead of opening them."),
    ] = False,
    version: Annotated[
        bool,
        typer.Option("--version", callback=_version, is_eager=True, help="Print the version."),
    ] = False,
) -> None:
    """Scan this folder, approve what is sent in the browser, and stay connected."""
    folder = Path.cwd()
    fitted = _scan_folder(folder, follow_links)
    body = {
        "folderKey": store.folder_key(folder),
        "folderName": _folder_name(folder),
        "datasets": [card.to_json() for card in fitted.cards],
        "notRead": [item.to_json() for item in fitted.not_read],
    }
    if show:
        # Printed plainly, so it can be piped to a file and read in full.
        print(json.dumps(body, indent=2, ensure_ascii=False))
        return
    _print_summary(fitted)
    try:
        Connection(store.server_url(server), folder, body, browser=not no_browser).run()
    except KeyboardInterrupt:
        errors.print("Stopped. The folder is no longer connected.")
        raise typer.Exit(130) from None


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


class Connection:
    """One folder held open against the server until a stop or Ctrl+C."""

    def __init__(self, server: str, folder: Path, body: dict[str, Any], *, browser: bool) -> None:
        self.server = server
        self.folder = folder
        self.worker = PlanWorker(folder, say=_say)
        self.body = body
        self.browser = browser
        self.backoff = Backoff()

    def run(self) -> None:
        first = True
        while True:
            try:
                client = self._linked_client()
                session = client.open_session(self.body)
                self._announce(session, first)
                first = False
                self._follow(client, session)
                return
            except NotSignedIn:
                store.delete_token(self.server)
            except SessionGone:
                _say("The server no longer holds this scan, so it is sent again.")
                self.backoff.wait()
            except Disconnected as error:
                _say(str(error))
                self.backoff.wait()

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
        if session.up_to_date:
            _say(f"Every dataset is already on the canvas: {session.url}")
            if first:
                self._open(session.url)
            return
        _say(f"Choose a project and send the datasets in the browser: {session.url}")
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
            command = {"type": "unknown"}
        kind = command["type"]
        if kind == "approved":
            _say(f"Sent. The datasets are on the canvas: {command['url']}")
        elif kind in ("estimate", "run"):
            _say(f"The canvas asked for {'an estimate' if kind == 'estimate' else 'a run'}.")
            self.worker.submit(command, lambda report: client.report(session.id, report))
        elif kind == "stop":
            if self.worker.busy:
                _say("Finishing the run that is going first.")
                self.worker.join()
            _say(f"Stopped. {command['reason']}")
            return True
        else:
            _say("Crosswalk asked for something this version does not know. Update crosswalk.")
        return False


def _folder_name(folder: Path) -> str:
    name = folder.name or "Folder"
    return name[:MAX_FOLDER_NAME_LENGTH]


def _scan_folder(folder: Path, follow_links: bool) -> limits.Fitted:
    found = find_files(folder, follow_links=follow_links)
    cards: list[DatasetCard] = []
    not_read: list[NotRead] = list(found.not_read)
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
                    else:
                        cards.append(item)
    return limits.fit(cards, not_read)


def _print_summary(fitted: limits.Fitted) -> None:
    if fitted.cards:
        table = Table(box=None, pad_edge=False, header_style="bold")
        table.add_column("Dataset", overflow="fold")
        table.add_column("Rows", justify="right")
        table.add_column("Columns", justify="right")
        for card in fitted.cards:
            table.add_row(Text(card.label), f"{card.row_count:,}", f"{len(card.columns):,}")
        console.print(table)
    else:
        _say("No datasets were found in this folder.")
        _say("Crosswalk reads CSV, TSV, XLSX, XLS, Parquet, and Stata .dta files.")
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
