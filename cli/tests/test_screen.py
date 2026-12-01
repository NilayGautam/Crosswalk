"""The terminal screen, driven through its own API with a recording console and made-up keys.

Nothing here comes from a real file: the datasets are synthetic cards.
"""

from __future__ import annotations

import io
import threading
from collections.abc import Generator, Iterable

import pytest
from crosswalk_runtime import Snapshot
from rich.console import Console

from crosswalk_cli import limits, screen
from crosswalk_cli.datasets import DatasetCard, NotRead
from crosswalk_cli.screen import LiveScreen, Screen, Welcome

CANVAS_URL = "http://crosswalk.test/canvas?session=s1"
CODE_URL = "http://crosswalk.test/device?code=ABCD1234"


def card(label: str, rows: int, columns: int) -> DatasetCard:
    return DatasetCard(
        key=label,
        name=label,
        path=label,
        sheet=None,
        format="csv",
        row_count=rows,
        profiled_rows=rows,
        columns=[object()] * columns,  # type: ignore[list-item]
    )


def welcome(*cards: DatasetCard, not_read: Iterable[NotRead] = (), unticked: int = 0) -> Welcome:
    return Welcome(
        folder="survey data",
        canvas=None,
        first=True,
        fitted=limits.Fitted(list(cards), list(not_read), 0),
        unticked=unticked,
        version="9.9.9",
    )


def recording(*, terminal: bool, width: int = 80) -> Console:
    return Console(
        file=io.StringIO(),
        force_terminal=terminal,
        width=width,
        height=24,
        color_system=None,
        highlight=False,
        markup=False,
        emoji=False,
    )


def printed(console: Console) -> str:
    output = console.file
    assert isinstance(output, io.StringIO)
    return output.getvalue()


class FakeKeys:
    """Gives these keys, then waits until the screen stops reading, as a quiet terminal would."""

    def __init__(self, keys: Iterable[str]) -> None:
        self.keys = list(keys)
        self.restored = 0
        self.closed = threading.Event()
        self.given = threading.Event()

    def read(self, stop: threading.Event) -> Generator[str]:
        try:
            yield from self.keys
            self.given.set()
            stop.wait(5)
        finally:
            self.closed.set()

    def restore(self) -> None:
        self.restored += 1


def live(keys: FakeKeys | None = None, **kwargs) -> tuple[LiveScreen, list[str], list[str]]:
    opened: list[str] = []
    stops: list[str] = []
    shown = LiveScreen(
        recording(terminal=True),
        opener=opened.append,
        keys=keys,
        interrupt=lambda: stops.append("stop"),
        **kwargs,
    )
    return shown, opened, stops


def test_a_pipe_or_log_gets_plain_lines_as_before():
    console = recording(terminal=False)
    plain = screen.make(console, opener=lambda url: None, keys=True)
    assert type(plain) is Screen
    with plain.shown(welcome(card("firms.csv", 3, 5))):
        plain.update(state="connected", url=CANVAS_URL)
        plain.say("Connected. Keep this running, and press Ctrl+C to stop.", kind="done")
        plain.press("quit")
    lines = [line.rstrip() for line in printed(console).splitlines()]
    assert lines == [
        "Starting the first canvas here.",
        "Dataset    Rows  Columns",
        "firms.csv     3        5",
        "Connected. Keep this running, and press Ctrl+C to stop.",
    ]


def test_a_terminal_that_can_redraw_gets_the_live_screen_and_a_dumb_one_does_not(monkeypatch):
    assert isinstance(screen.make(recording(terminal=True), opener=print, keys=False), LiveScreen)
    monkeypatch.setenv("TERM", "dumb")
    assert type(screen.make(recording(terminal=True), opener=print, keys=False)) is Screen


def test_the_welcome_box_names_the_folder_its_datasets_and_the_version():
    shown, _opened, _stops = live()
    left_out = NotRead("notes.txt", "format", "Crosswalk does not read .txt files.")
    with shown.shown(welcome(card("firms.csv", 1, 2), not_read=[left_out], unticked=1)):
        pass
    text = printed(shown.console)
    assert "─ Crosswalk ─" in text
    assert screen.WELCOME in text
    assert screen.WELCOME_SHARING in text
    assert screen.WELCOME_AI in text
    assert "survey data" in text
    assert "firms.csv" in text and "1 row" in text and "2 columns" in text
    assert "crosswalk 9.9.9" in text
    assert "• 1 dataset left unticked, so not sent." in text
    assert "! Not read: notes.txt. Crosswalk does not read .txt files." in text


def test_many_datasets_are_counted_after_the_first_few():
    shown, _opened, _stops = live()
    cards = [card(f"part{number}.csv", 10, 3) for number in range(screen.MOST_LISTED + 3)]
    with shown.shown(welcome(*cards)):
        pass
    text = printed(shown.console)
    assert f"part{screen.MOST_LISTED - 1}.csv" in text
    assert f"part{screen.MOST_LISTED}.csv" not in text
    assert "and 3 more datasets" in text


def test_each_event_in_the_log_has_its_mark():
    shown, _opened, _stops = live()
    with shown.shown(welcome()):
        shown.say("Saved the canvas ", ("Panel", "bold"), ".", kind="done")
        shown.say("The canvas asked for a run.")
        shown.say("The connection to Crosswalk dropped.", kind="problem")
    text = printed(shown.console)
    assert "✓ Saved the canvas Panel." in text
    assert "• The canvas asked for a run." in text
    assert "! The connection to Crosswalk dropped." in text


def status_text(shown: LiveScreen, width: int = 80) -> str:
    console = recording(terminal=True, width=width)
    console.print(shown.status_box(width))
    return printed(console)


def test_the_status_box_follows_the_connection_and_the_canvas():
    shown, _opened, _stops = live(FakeKeys([]))
    assert "○ Connecting to Crosswalk" in status_text(shown)
    assert "New canvas" in status_text(shown)
    # Before there is a page to open, only the key that stops is offered.
    assert "q stop" in status_text(shown) and "open in browser" not in status_text(shown)

    shown.update(state="linking", code="ABCD-1234", url=CODE_URL)
    assert "○ Waiting for you to confirm the code ABCD-1234 in the browser" in status_text(
        shown, 120
    )
    assert "o open in browser   q stop" in status_text(shown)

    shown.update(state="connected", canvas="Survey panel", url=CANVAS_URL)
    text = status_text(shown)
    assert "● Connected" in text and "Canvas Survey panel" in text

    shown.update(state="reconnecting")
    assert "○ Reconnecting" in status_text(shown)


def test_without_keys_no_keys_are_offered():
    shown, _opened, _stops = live(None)
    shown.update(url=CANVAS_URL)
    assert "q stop" not in status_text(shown)


class FakeProgress:
    def __init__(self, snapshot: Snapshot) -> None:
        self._snapshot = snapshot

    def snapshot(self) -> Snapshot:
        return self._snapshot


def test_a_run_shows_its_step_and_figures_in_the_status_box_until_it_ends():
    shown, _opened, _stops = live()
    watch = shown.watch()
    snapshot = Snapshot("Joining firms", 1, 4, 0, 1200, 3.0, 9.0, 2500)
    watch.begin("run", FakeProgress(snapshot))  # type: ignore[arg-type]
    text = status_text(shown, 120)
    assert "Running: Joining firms" in text
    assert "step 2 of 4, 1,200 rows, 0:03 so far, about 0:09 left, 2.5 KB written" in text
    watch.end()
    assert "Joining firms" not in status_text(shown)
    watch.begin("estimate", FakeProgress(snapshot))  # type: ignore[arg-type]
    assert "Estimating: Joining firms" in status_text(shown)


def test_a_long_step_is_cut_to_the_box_so_it_never_wraps():
    shown, _opened, _stops = live()
    snapshot = Snapshot("Reading " + "x" * 200, 0, 2, 0, None, 1.0, None, None)
    shown.watch().begin("run", FakeProgress(snapshot))  # type: ignore[arg-type]
    lines = status_text(shown, 60).splitlines()
    assert all(len(line) <= 60 for line in lines)
    assert any("…" in line for line in lines)


def test_o_opens_the_current_page_once_and_enter_opens_nothing():
    shown, opened, stops = live()
    shown.press("open")
    assert opened == []
    shown.update(state="linking", url=CODE_URL)
    shown.press("open")
    shown.update(state="connected", url=CANVAS_URL)
    shown.press("enter")
    shown.press("open")
    # A quick second press of o opens no second tab of the same page.
    shown.press("open")
    assert opened == [CODE_URL, CANVAS_URL]
    assert stops == []
    assert printed(shown.console).count("• Opened the page in the browser.") == 2


def test_a_browser_that_cannot_be_opened_is_said_with_the_page():
    def broken(url: str) -> None:
        raise OSError("no browser")

    shown = LiveScreen(recording(terminal=True), opener=broken, interrupt=lambda: None)
    shown.update(url=CANVAS_URL)
    shown.press("open")
    assert f"! The browser could not be opened: no browser. The page is {CANVAS_URL}" in printed(
        shown.console
    )


def test_keys_read_in_the_background_open_the_page_and_stop_the_command():
    keys = FakeKeys(["open", "quit"])
    shown, opened, stops = live(keys)
    shown.update(url=CANVAS_URL)
    with shown.shown(welcome()):
        assert keys.given.wait(5)
    assert opened == [CANVAS_URL]
    assert stops == ["stop"]
    # The reader was closed and the terminal put back.
    assert keys.closed.is_set()
    assert keys.restored >= 1


def test_the_terminal_is_put_back_when_the_command_fails():
    keys = FakeKeys([])
    shown, _opened, _stops = live(keys)
    with pytest.raises(RuntimeError), shown.shown(welcome()):
        assert keys.given.wait(5)
        raise RuntimeError("broken")
    assert keys.closed.is_set()
    assert keys.restored >= 1


def test_the_last_status_stays_on_screen_without_the_keys():
    shown, _opened, _stops = live(FakeKeys([]))
    shown.update(state="connected", canvas="Survey panel", url=CANVAS_URL)
    with shown.shown(welcome()):
        pass
    text = printed(shown.console)
    last = text[text.rindex("╭") :]
    assert "○ Stopped" in last and "Canvas Survey panel" in last
    assert "q stop" not in last


def test_no_key_stops_the_command_once_the_screen_is_closed():
    shown, _opened, stops = live(FakeKeys([]))
    with shown.shown(welcome()):
        pass
    shown.press("quit")
    assert stops == []


def test_q_stops_the_command_as_ctrl_c_does():
    shown = LiveScreen(recording(terminal=True), opener=print)
    shown.update(url=CANVAS_URL)
    with pytest.raises(KeyboardInterrupt):
        shown.press("quit")
        # The signal is handled at the next instruction; this only waits for it.
        threading.Event().wait(1)


def test_q_pressed_while_the_screen_closes_still_puts_the_terminal_back():
    keys = FakeKeys(["quit"])
    pressing = threading.Event()

    def interrupt_while_closing() -> None:
        pressing.set()
        # The main thread is now waiting to close the screen when the signal lands.
        threading.Event().wait(0.3)
        screen.interrupt_main()

    shown = LiveScreen(
        recording(terminal=True), opener=print, keys=keys, interrupt=interrupt_while_closing
    )
    shown.update(url=CANVAS_URL)
    with pytest.raises(KeyboardInterrupt), shown.shown(welcome()):
        assert pressing.wait(5)
    assert keys.closed.wait(5)
    assert keys.restored >= 1
    last = printed(shown.console)
    assert "○ Stopped" in last[last.rindex("╭") :]
