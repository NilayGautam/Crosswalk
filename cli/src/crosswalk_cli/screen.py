"""What the terminal shows while crosswalk is connected.

In a terminal that can redraw, the screen is cleared once, the way a new
terminal tab starts, and a welcome box with the folder and its datasets is
drawn at the top. What happens next is logged below it, one line each with a
small mark: a tick for something done, a dot for news, and ! for a problem.
Under the log, a status box stays in place and redraws itself: the
connection, the canvas, the estimate or run going on, and the keys. Enter or
O opens the page in the browser again, and Q stops the command just as
Ctrl+C does. Nothing uses the terminal's alternate screen, so everything
stays in its history after the command ends.

Anywhere else, as in a log, a pipe, or a terminal that cannot redraw, each
event is printed as a plain line, as it always was.

Colours follow the terminal's settings, and none are used when NO_COLOR is set.
"""

from __future__ import annotations

import os
import select
import signal
import sys
import threading
import time
from collections.abc import Callable, Generator, Iterator
from contextlib import closing, contextmanager
from dataclasses import dataclass, replace
from typing import Literal, Protocol

from crosswalk_runtime import Progress, Snapshot
from rich import box
from rich.console import Console, Group, RenderableType
from rich.live import Live
from rich.panel import Panel
from rich.progress_bar import ProgressBar
from rich.table import Table
from rich.text import Text

from crosswalk_cli import limits, picker
from crosswalk_cli.runs import PlainWatch, Watch

Kind = Literal["info", "done", "problem"]
State = Literal["starting", "linking", "connected", "reconnecting", "stopped", "offline"]
Part = str | tuple[str, str]

WELCOME = "Welcome! Your files are read on this computer."
# What leaves the computer, in two plain lines of the welcome box.
WELCOME_SHARING = "Only names, profiles, and counts go to Crosswalk's server."
WELCOME_AI = "A cell value goes to an AI provider only for an AI step you approve."
# What leaves the computer when the person chose Offline.
WELCOME_OFFLINE = "Offline: nothing leaves this computer, and no AI is used."
# The mark at the start of each line of the log, and its colour.
MARKS: dict[str, tuple[str, str]] = {
    "done": ("✓", "green"),
    "info": ("•", "dim"),
    "problem": ("!", "yellow"),
}
# The most datasets listed in the welcome box; the rest are counted.
MOST_LISTED = 8
# The widest the bar of steps done is drawn, in cells.
BAR_WIDTH = 20
# How long a second press of o waits before it opens the same page again.
OPEN_AGAIN_AFTER = 3.0
# How often the status box is redrawn, and how often the key reader checks it should stop.
REDRAWS_PER_SECOND = 4
KEY_POLL_SECONDS = 0.1
# How long closing waits for the key reader to put the terminal back.
KEY_READER_JOIN_SECONDS = 2.0


def count(number: int, noun: str) -> str:
    return f"{number} {noun}" if number == 1 else f"{number} {noun}s"


def clock(seconds: float) -> str:
    whole = round(seconds)
    hours, rest = divmod(whole, 3600)
    minutes, seconds_left = divmod(rest, 60)
    return f"{hours}:{minutes:02}:{seconds_left:02}" if hours else f"{minutes}:{seconds_left:02}"


def size(number: int) -> str:
    """A size on disk, counting 1,000 to a unit as the canvas does."""
    if number < 1000:
        return f"{number:,} bytes"
    value, unit = number / 1000, "KB"
    for larger in ("MB", "GB", "TB"):
        if value < 1000:
            break
        value, unit = value / 1000, larger
    return f"{value:.1f} {unit}"


def progress_lines(heading: str, snapshot: Snapshot, width: int) -> list[Text | Table]:
    """The step, a bar of the steps done, and the figures, each cut to the width so none wraps."""
    done, total = snapshot.steps_done, snapshot.steps_total
    figures = [f"step {min(done + 1, total)} of {total}"] if total else []
    if snapshot.rows is not None:
        figures.append(f"{snapshot.rows:,} rows")
    figures.append(f"{clock(snapshot.seconds)} so far")
    if snapshot.seconds_left is not None:
        figures.append(f"about {clock(snapshot.seconds_left)} left")
    if snapshot.output_bytes is not None:
        figures.append(f"{size(snapshot.output_bytes)} written")
    if snapshot.cached_steps:
        figures.append(f"{count(snapshot.cached_steps, 'step')} from the cache")
    step = Text.assemble((f"{heading}: ", "bold"), snapshot.step or "starting", no_wrap=True)
    step.truncate(width, overflow="ellipsis")
    bar_width = min(BAR_WIDTH, max(width // 4, 1))
    numbers = Text(", ".join(figures), style="dim", no_wrap=True)
    numbers.truncate(max(width - bar_width - 2, 1), overflow="ellipsis")
    row = Table.grid(padding=(0, 2))
    row.add_row(ProgressBar(total=max(total, 1), completed=done, width=bar_width), numbers)
    return [step, row]


@dataclass(frozen=True)
class Welcome:
    """What the command starts with: the folder, the canvas, and what the scan found."""

    folder: str
    # The saved canvas being opened, or None for a new one.
    canvas: str | None
    # Whether the folder has no saved canvas yet.
    first: bool
    fitted: limits.Fitted
    unticked: int
    version: str
    # "online" or "offline", which says what leaves the computer.
    mode: str = "online"


@dataclass(frozen=True)
class Status:
    """What the status box shows."""

    state: State = "starting"
    canvas: str | None = None
    # The page o opens: the code's page while linking, then the canvas.
    url: str | None = None
    # The code to confirm in the browser, while linking.
    code: str | None = None


class Keys(Protocol):
    """Where the keys come from: `read` gives them until `stop` is set; `restore` puts it back."""

    def read(self, stop: threading.Event) -> Generator[str]: ...

    def restore(self) -> None: ...


class Screen:
    """Plain lines, one for each event, for a log, a pipe, or a terminal that cannot redraw."""

    def __init__(self, console: Console) -> None:
        self.console = console
        self._lock = threading.Lock()
        self._status = Status()

    @property
    def status(self) -> Status:
        with self._lock:
            return self._status

    def update(self, **changes: object) -> None:
        """Change what the status box shows, such as `state`, `canvas`, `url`, or `code`."""
        with self._lock:
            self._status = replace(self._status, **changes)  # type: ignore[arg-type]

    def say(self, *parts: Part, kind: Kind = "info") -> None:
        """Log one event. Lines are never broken, so an address stays whole and can be copied."""
        del kind
        self.console.print(Text.assemble(*parts), soft_wrap=True)

    def watch(self) -> Watch:
        """How an estimate or run is shown while it works."""
        return PlainWatch(self.say)

    def press(self, key: str) -> None:
        """Act on one key. Plain lines take no keys."""
        del key

    @contextmanager
    def shown(self, welcome: Welcome) -> Iterator[None]:
        """Show the welcome, then the events while the block runs."""
        if welcome.mode == "offline":
            self.say(WELCOME_OFFLINE)
        if welcome.canvas is not None:
            self.say("Opening the canvas ", (welcome.canvas, "bold"), ".")
        else:
            self.say(
                "Starting the first canvas here." if welcome.first else "Starting a new canvas."
            )
        fitted = welcome.fitted
        if fitted.cards:
            table = Table(box=None, pad_edge=False, header_style="bold")
            table.add_column("Dataset", overflow="fold")
            table.add_column("Rows", justify="right")
            table.add_column("Columns", justify="right")
            for card in fitted.cards:
                table.add_row(Text(card.label), f"{card.row_count:,}", f"{len(card.columns):,}")
            self.console.print(table)
        elif welcome.unticked == 0:
            self.say(NO_DATASETS)
            self.say(FORMATS)
        self._left_out(welcome)
        yield

    def _left_out(self, welcome: Welcome) -> None:
        if welcome.unticked:
            self.say(f"{count(welcome.unticked, 'dataset')} left unticked, so not sent.")
        for item in welcome.fitted.not_read:
            note = item.detail if item.local is None else f"{item.detail} {item.local}"
            self.say("Not read: ", (item.path, "bold"), f". {note}", kind="problem")
        if welcome.fitted.dropped:
            self.say(
                f"{welcome.fitted.dropped:,} more not read, too many to list in the browser.",
                kind="problem",
            )


NO_DATASETS = "No datasets were found in this folder."
FORMATS = "Crosswalk reads CSV, TSV, XLSX, XLS, Parquet, and Stata .dta files."


class LiveScreen(Screen):
    """The welcome box, the log under it, and a status box that stays below the log."""

    def __init__(
        self,
        console: Console,
        *,
        opener: Callable[[str], object],
        keys: Keys | None = None,
        interrupt: Callable[[], None] | None = None,
    ) -> None:
        super().__init__(console)
        self.opener = opener
        # The page last opened with o, and when, so a quick second press opens no second tab.
        self._last_opened: tuple[str | None, float | None] = (None, None)
        self.keys = keys
        self.interrupt = interrupt_main if interrupt is None else interrupt
        self._live: Live | None = None
        self._reader: threading.Thread | None = None
        self._stop = threading.Event()
        # Held while a key stops the command and while the screen closes, so no key stops it after.
        self._closing = threading.Lock()
        self._closed = False
        self._work: tuple[str, Progress] | None = None

    def say(self, *parts: Part, kind: Kind = "info") -> None:
        mark, style = MARKS[kind]
        self.console.print(Text.assemble((mark, style), " ", *parts), soft_wrap=True)

    def watch(self) -> Watch:
        return self

    # The Watch an estimate or run reports to: the status box shows it while it works.
    def begin(self, what: str, progress: Progress) -> None:
        self._work = ("Estimating" if what == "estimate" else "Running", progress)

    def step(self, snapshot: Snapshot) -> None:
        del snapshot

    def end(self) -> None:
        self._work = None

    def press(self, key: str) -> None:
        # Only o opens the page: Enter is pressed too often in a terminal, and each press was a tab.
        if key == "open":
            url = self.status.url
            if url is None or self._closed:
                return
            # A key held down, or pressed twice, still opens one tab for the same page.
            now = time.monotonic()
            last_url, last_time = self._last_opened
            if last_url == url and last_time is not None and now - last_time < OPEN_AGAIN_AFTER:
                return
            self._last_opened = (url, now)
            try:
                self.opener(url)
            except Exception as error:
                self.say(
                    f"The browser could not be opened: {error}. The page is {url}", kind="problem"
                )
            else:
                self.say("Opened the page in the browser.")
        elif key == "quit":
            with self._closing:
                if not self._closed:
                    self.interrupt()

    @contextmanager
    def shown(self, welcome: Welcome) -> Iterator[None]:
        self._clear()
        self.console.print(_welcome_box(welcome))
        self._left_out(welcome)
        self._live = Live(
            _Drawn(self),
            console=self.console,
            refresh_per_second=REDRAWS_PER_SECOND,
            transient=False,
        )
        self._live.start()
        try:
            if self.keys is not None:
                self._reader = threading.Thread(
                    target=self._read_keys, name="crosswalk-keys", daemon=True
                )
                self._reader.start()
            yield
        finally:
            self._close()

    def _clear(self) -> None:
        """Start on a blank screen, scrolling what was there into the terminal's history."""
        self.console.file.write("\n" * self.console.size.height + "\x1b[H\x1b[J")
        self.console.file.flush()

    def _read_keys(self) -> None:
        assert self.keys is not None
        # Closed however the loop ends, so the terminal is put back from this thread too.
        with closing(self.keys.read(self._stop)) as keys:
            for key in keys:
                self.press(key)

    def _close(self) -> None:
        try:
            with self._closing:
                self._closed = True
        finally:
            self._stop.set()
            try:
                if self._reader is not None:
                    self._reader.join(KEY_READER_JOIN_SECONDS)
            finally:
                if self.keys is not None:
                    self.keys.restore()
                self.update(state="stopped")
                if self._live is not None:
                    self._live.stop()
                    self._live = None

    def status_box(self, width: int) -> RenderableType:
        """The status box and the keys under it, at this width."""
        status = self.status
        inner = max(width - 4, 1)
        mark, words, style = _state(status)
        state = Text.assemble((mark, style), " ", (words, style), no_wrap=True)
        canvas = (
            Text("New canvas", style="dim", no_wrap=True)
            if status.canvas is None
            else Text.assemble(("Canvas ", "dim"), status.canvas, no_wrap=True)
        )
        canvas.truncate(max(inner // 2, 1), overflow="ellipsis")
        top = Table.grid(expand=True)
        top.add_column(ratio=1, no_wrap=True, overflow="ellipsis")
        top.add_column(justify="right", no_wrap=True)
        top.add_row(state, canvas)
        lines: list[RenderableType] = [top]
        work = self._work
        if work is not None:
            heading, progress = work
            lines.extend(progress_lines(heading, progress.snapshot(), inner))
        drawn: list[RenderableType] = [
            Panel(Group(*lines), box=box.ROUNDED, border_style="dim", padding=(0, 1))
        ]
        if self.keys is not None and not self._closed:
            hints = ["q stop"] if status.url is None else ["o open in browser", "q stop"]
            hint = Text("  " + "   ".join(hints), style="dim", no_wrap=True)
            hint.truncate(width, overflow="ellipsis")
            drawn.append(hint)
        return Group(*drawn)


class _Drawn:
    """Redrawn on every refresh, so the status box always shows the status as it is."""

    def __init__(self, screen: LiveScreen) -> None:
        self.screen = screen

    def __rich__(self) -> RenderableType:
        return self.screen.status_box(self.screen.console.size.width)


def _state(status: Status) -> tuple[str, str, str]:
    """The mark, the words, and the colour of the connection."""
    if status.state == "offline":
        return "●", f"Offline at {status.url}", "green"
    if status.state == "connected":
        return "●", "Connected", "green"
    if status.state == "linking":
        return "○", f"Waiting for you to confirm the code {status.code} in the browser", "yellow"
    if status.state == "reconnecting":
        return "○", "Reconnecting", "yellow"
    if status.state == "stopped":
        return "○", "Stopped", "dim"
    return "○", "Connecting to Crosswalk", "dim"


def opening(console: Console, folder: str, version: str) -> int:
    """Start a person's session on a clear screen with the welcome box, before anything is chosen.

    The canvas and file lists are then drawn under it, and once the files are
    sent the live screen takes over. Gives how many lines the box takes, so the
    lists below can fit what is left. Off a terminal it draws nothing.
    """
    if not console.is_terminal:
        return 0
    console.file.write("\n" * console.size.height + "\x1b[H\x1b[J")
    console.file.flush()
    facts = Table.grid(padding=(0, 2))
    facts.add_column(style="dim", no_wrap=True)
    facts.add_column(overflow="fold")
    facts.add_row("Folder", Text(folder))
    box_ = Panel(
        Group(Text(WELCOME), Text(""), facts),
        box=box.ROUNDED,
        title=Text("Crosswalk", style="bold"),
        title_align="left",
        subtitle=Text(f"crosswalk {version}", style="dim"),
        subtitle_align="right",
        border_style="dim",
        padding=(1, 2),
    )
    lines = console.render_lines(box_, console.options, pad=False)
    console.print(box_)
    return len(lines)


def _what_leaves(mode: str) -> list[Text]:
    """The welcome box's lines: files are read here, and what, if anything, goes elsewhere."""
    if mode == "offline":
        return [Text(WELCOME), Text(WELCOME_OFFLINE)]
    return [Text(WELCOME), Text(WELCOME_SHARING), Text(WELCOME_AI)]


def _welcome_box(welcome: Welcome) -> Panel:
    facts = Table.grid(padding=(0, 2))
    facts.add_column(style="dim", no_wrap=True)
    facts.add_column(overflow="fold")
    facts.add_row("Folder", Text(welcome.folder))
    facts.add_row(
        "Canvas",
        Text(welcome.canvas)
        if welcome.canvas is not None
        else Text("A new one, named in the browser"),
    )
    cards = welcome.fitted.cards
    if cards:
        listed = Table.grid(padding=(0, 2))
        listed.add_column(overflow="fold")
        listed.add_column(justify="right", style="dim", no_wrap=True)
        listed.add_column(justify="right", style="dim", no_wrap=True)
        for card in cards[:MOST_LISTED]:
            listed.add_row(
                Text(card.label),
                f"{card.row_count:,} {'row' if card.row_count == 1 else 'rows'}",
                count(len(card.columns), "column"),
            )
        if len(cards) > MOST_LISTED:
            listed.add_row(Text(f"and {count(len(cards) - MOST_LISTED, 'more dataset')}", "dim"))
        facts.add_row("Datasets", listed)
    elif welcome.unticked == 0:
        facts.add_row("Datasets", Text(f"{NO_DATASETS} {FORMATS}"))
    return Panel(
        Group(*_what_leaves(welcome.mode), Text(""), facts),
        box=box.ROUNDED,
        title=Text("Crosswalk", style="bold"),
        title_align="left",
        subtitle=Text(f"crosswalk {welcome.version}", style="dim"),
        subtitle_align="right",
        border_style="dim",
        padding=(1, 2),
    )


def interrupt_main() -> None:
    """Stop the command as Ctrl+C does, waking the main thread from a wait on the network."""
    main = threading.main_thread().ident
    assert main is not None
    signal.pthread_kill(main, signal.SIGINT)


class TerminalKeys:
    """The keys pressed in this terminal, read one at a time without echo.

    Ctrl+C is left to the terminal, so it stops the command as usual.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._saved: list | None = None

    def read(self, stop: threading.Event) -> Generator[str]:
        import termios
        import tty

        descriptor = sys.stdin.fileno()
        with self._lock:
            self._saved = termios.tcgetattr(descriptor)
            tty.setcbreak(descriptor)
            # Keys typed before the screen was up, such as an extra Enter, are not acted on.
            termios.tcflush(descriptor, termios.TCIFLUSH)
        try:
            while not stop.is_set():
                if not select.select([descriptor], [], [], KEY_POLL_SECONDS)[0]:
                    continue
                data = os.read(descriptor, 64)
                if not data:
                    return
                yield from picker.decode_keys(data)
        finally:
            self.restore()

    def restore(self) -> None:
        """Put the terminal back as it was. Safe to call more than once."""
        with self._lock:
            saved, self._saved = self._saved, None
        if saved is not None:
            import termios

            termios.tcsetattr(sys.stdin.fileno(), termios.TCSADRAIN, saved)


def make(console: Console, *, opener: Callable[[str], object], keys: bool) -> Screen:
    """The screen this console can show: live in a terminal that can redraw, plain lines otherwise.

    Keys are read only when `keys`, as when a person is at the terminal.
    """
    if console.is_terminal and not console.is_dumb_terminal:
        return LiveScreen(console, opener=opener, keys=TerminalKeys() if keys else None)
    return Screen(console)
