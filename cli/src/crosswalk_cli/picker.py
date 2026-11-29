"""The choices made in the terminal: which saved canvas to open, which of the
files found are sent, and whether a table's first row is column names when
only the person can tell.

The saved canvases are listed by name, most recent first and chosen, with
"Start a new canvas" at the end, so Enter at once resumes the most recent.

Every file the scan found is listed. A file that can be sent starts ticked,
so Enter at once sends them all; one that cannot is listed with its reason
and cannot be ticked. Hidden files and folders come last. The arrow keys
move, Space ticks or unticks, and Enter sends the ticked files.

The list is drawn with Rich, one row per line, each cut to the width of the
terminal so a row never wraps, and it scrolls when there are more rows than
lines. The keys are read straight from the terminal with the standard
library; Ctrl+C is left to the terminal, so it stops the command as usual.
"""

from __future__ import annotations

import os
import select
import sys
import termios
import tty
from collections.abc import Generator, Iterable, Sequence
from dataclasses import dataclass

from rich.cells import cell_len
from rich.console import Console, Group
from rich.live import Live
from rich.text import Text

from crosswalk_cli.datasets import DatasetCard, NotRead
from crosswalk_cli.workspace import Saved

CANVAS_HEADER = "Choose a canvas."
CANVAS_KEYS = "Up and Down move, Enter opens the chosen one."
NEW_CANVAS = "Start a new canvas"
CHANGED = "Changed since the canvas was saved."
MISSING = "Missing since the canvas was saved."

HEADER = "Choose the files to send."
KEYS = "Up and Down move, Space ticks or unticks, Enter sends the ticked files."
# Lines that are not rows: the header, the keys, and the count of ticked files.
FRAME_LINES = 3
# How long to wait for the rest of a key that arrives in pieces, in seconds.
KEY_PIECE_SECONDS = 0.05

_SEQUENCES = {
    b"\x1b[A": "up",
    b"\x1bOA": "up",
    b"\x1b[B": "down",
    b"\x1bOB": "down",
    b"\x1b[5~": "page up",
    b"\x1b[6~": "page down",
    b"\x1b[H": "home",
    b"\x1bOH": "home",
    b"\x1b[1~": "home",
    b"\x1b[F": "end",
    b"\x1bOF": "end",
    b"\x1b[4~": "end",
}
_PLAIN = {
    b" ": "space",
    b"\r": "enter",
    b"\n": "enter",
    b"k": "up",
    b"j": "down",
    b"y": "yes",
    b"Y": "yes",
    b"n": "no",
    b"N": "no",
    # Used while connected: open the page again, or stop.
    b"o": "open",
    b"O": "open",
    b"q": "quit",
    b"Q": "quit",
}


@dataclass(frozen=True)
class Choice:
    """One row of the list: a dataset that can be sent, or something that cannot."""

    label: str
    note: str
    card: DatasetCard | None

    @property
    def can_tick(self) -> bool:
        return self.card is not None


def _hidden(path: str) -> bool:
    return any(part.startswith(".") for part in path.split("/"))


def _rows(count: int, noun: str) -> str:
    return f"{count:,} {noun}" if count == 1 else f"{count:,} {noun}s"


def file_choices(
    cards: Sequence[DatasetCard],
    not_read: Sequence[NotRead],
    *,
    changed: Iterable[str] = (),
    missing: Iterable[str] = (),
) -> list[Choice]:
    """Every row of the list, in path order, with hidden files and folders last.

    For a resumed canvas, the keys in `changed` are files that changed since it
    was saved, and the labels in `missing` its files that are gone; both are
    marked.
    """
    marked = set(changed)
    choices = [
        Choice(
            card.label,
            ("" if card.key not in marked else f"{CHANGED} ")
            + f"{_rows(card.row_count, 'row')}, {_rows(len(card.columns), 'column')}",
            card,
        )
        for card in cards
    ]
    choices += [Choice(item.path, item.detail, None) for item in not_read]
    choices += [Choice(label, MISSING, None) for label in missing]
    return sorted(choices, key=lambda choice: (_hidden(choice.label), choice.label))


class Picker:
    """Where the cursor is and what is ticked, moved by one key at a time."""

    def __init__(self, choices: Sequence[Choice]) -> None:
        self.choices = list(choices)
        self.cursor = 0
        self.top = 0
        self.ticked = {index for index, choice in enumerate(self.choices) if choice.can_tick}

    def press(self, key: str, rows: int) -> bool:
        """Act on one key, with `rows` rows in view. True once Enter is pressed."""
        last = len(self.choices) - 1
        moves = {
            "up": self.cursor - 1,
            "down": self.cursor + 1,
            "page up": self.cursor - rows,
            "page down": self.cursor + rows,
            "home": 0,
            "end": last,
        }
        if key == "enter":
            return True
        if key == "space" and self.choices[self.cursor].can_tick:
            self.ticked ^= {self.cursor}
        elif key in moves:
            self.cursor = min(max(moves[key], 0), last)
        return False

    def chosen(self) -> list[DatasetCard]:
        """The ticked datasets, in the order of the list."""
        return [
            choice.card
            for index, choice in enumerate(self.choices)
            if index in self.ticked and choice.card is not None
        ]

    def view(self, height: int) -> int:
        """How many rows fit in `height` lines, scrolled so the cursor is among them."""
        rows = max(height - FRAME_LINES, 1)
        if len(self.choices) > rows:
            # One line above and one below say how many rows are out of view.
            rows = max(rows - 2, 1)
        self.top = min(max(self.top, self.cursor - rows + 1), self.cursor)
        self.top = min(self.top, max(len(self.choices) - rows, 0))
        return rows

    def lines(self, width: int, height: int) -> list[Text]:
        """The list as it is drawn, each line at most `width` cells wide."""
        rows = self.view(height)
        scrolls = len(self.choices) > rows
        label_width = min(
            max(cell_len(choice.label) for choice in self.choices), max(width // 2, 8)
        )
        lines = [Text(HEADER, style="bold"), Text(KEYS, style="dim")]
        if scrolls:
            lines.append(Text(f"  {self.top:,} more above" if self.top else "", style="dim"))
        for index in range(self.top, min(self.top + rows, len(self.choices))):
            lines.append(self._line(index, label_width))
        if scrolls:
            below = len(self.choices) - self.top - rows
            lines.append(Text(f"  {below:,} more below" if below else "", style="dim"))
        sendable = sum(choice.can_tick for choice in self.choices)
        lines.append(Text(f"{len(self.ticked):,} of {sendable:,} ticked.", style="dim"))
        for line in lines:
            line.no_wrap = True
            line.overflow = "ellipsis"
            line.truncate(width, overflow="ellipsis")
        return lines

    def _line(self, index: int, label_width: int) -> Text:
        choice = self.choices[index]
        pointer = ">" if index == self.cursor else " "
        ticked = "[x]" if index in self.ticked else "[ ]"
        box = ticked if choice.can_tick else " - "
        label = Text(choice.label)
        label.truncate(label_width, overflow="ellipsis", pad=True)
        line = Text.assemble(f"{pointer} {box} ", label, "  ", (choice.note, "dim"))
        if index == self.cursor:
            line.stylize("reverse")
        return line


def choose(choices: Sequence[Choice], keys: Iterable[str], console: Console) -> list[DatasetCard]:
    """Show the list on the console and follow the keys until Enter. Gives the ticked datasets.

    Raises EOFError when the keys end before Enter, as when the terminal closes.
    """
    picker = Picker(choices)

    def drawn() -> Group:
        return Group(*picker.lines(console.size.width, console.size.height))

    with Live(drawn(), console=console, auto_refresh=False, transient=True) as live:
        for key in keys:
            if picker.press(key, picker.view(console.size.height)):
                return picker.chosen()
            live.update(drawn(), refresh=True)
    raise EOFError("The terminal closed before the files were chosen.")


@dataclass(frozen=True)
class CanvasChoice:
    """One row of the list of canvases: a saved canvas, or a new one when `saved` is None."""

    label: str
    note: str
    saved: Saved | None
    can_choose: bool


def canvas_choices(
    saved: Sequence[Saved], open_elsewhere: Iterable[Saved] = ()
) -> list[CanvasChoice]:
    """The saved canvases in the order given, most recent first, then "Start a new canvas".

    A canvas another command has open, or one whose file cannot be opened, is
    listed with the reason and cannot be chosen.
    """
    busy = {item.path for item in open_elsewhere}
    rows: list[CanvasChoice] = []
    for item in saved:
        if item.canvas is None:
            rows.append(CanvasChoice(item.name, item.problem or "", item, False))
        elif item.path in busy:
            rows.append(CanvasChoice(item.name, "Open in another terminal.", item, False))
        else:
            count = len(item.canvas["datasets"])
            rows.append(CanvasChoice(item.name, _rows(count, "dataset"), item, True))
    rows.append(CanvasChoice(NEW_CANVAS, "", None, True))
    return rows


def choose_canvas(
    choices: Sequence[CanvasChoice], keys: Iterable[str], console: Console
) -> Saved | None:
    """Show the canvases and follow the keys until Enter. Gives the canvas, or None for a new one.

    The cursor starts on the first one that can be chosen. Raises EOFError
    when the keys end before Enter.
    """
    can = [index for index, choice in enumerate(choices) if choice.can_choose]
    cursor = can[0]

    def drawn() -> Group:
        width = console.size.width
        label_width = min(max(cell_len(choice.label) for choice in choices), max(width // 2, 8))
        lines = [Text(CANVAS_HEADER, style="bold"), Text(CANVAS_KEYS, style="dim")]
        for index, choice in enumerate(choices):
            pointer = ">" if index == cursor else " "
            label = Text(choice.label)
            label.truncate(label_width, overflow="ellipsis", pad=True)
            line = Text.assemble(f"{pointer} ", label, "  ", (choice.note, "dim"))
            if index == cursor:
                line.stylize("reverse")
            lines.append(line)
        for line in lines:
            line.no_wrap = True
            line.truncate(width, overflow="ellipsis")
        return Group(*lines)

    with Live(drawn(), console=console, auto_refresh=False, transient=True) as live:
        for key in keys:
            if key == "enter":
                return choices[cursor].saved
            if key == "home":
                cursor = can[0]
            elif key == "end":
                cursor = can[-1]
            elif key == "down":
                cursor = next((index for index in can if index > cursor), cursor)
            elif key == "up":
                cursor = next((index for index in reversed(can) if index < cursor), cursor)
            else:
                continue
            live.update(drawn(), refresh=True)
    raise EOFError("The terminal closed before a canvas was chosen.")


def ask_header(label: str, suspects: Sequence[str], keys: Iterable[str], console: Console) -> bool:
    """Ask whether a table's first row is column names, and follow the answer, Y or N.

    The names that may be values are shown, since this terminal is on the
    person's own machine. Raises EOFError when the keys end before an answer.
    """
    shown = ", ".join(suspects[:3]) + (", ..." if len(suspects) > 3 else "")
    question = Text.assemble(
        ("Is the first row of ", "bold"),
        (label, "bold"),
        (" column names?", "bold"),
        f" These names in it may be values instead: {shown}. Column names are sent, "
        "so press Y only if that row is names. Y for yes, N for no.",
    )
    console.print(question, soft_wrap=True)
    for key in keys:
        if key in ("yes", "no"):
            console.print("Yes, it is column names." if key == "yes" else "No, it is data.")
            return key == "yes"
    raise EOFError("The terminal closed before the question was answered.")


def decode_keys(data: bytes) -> list[str]:
    """The keys in what the terminal sent. Keys this list has no use for are left out."""
    keys: list[str] = []
    index = 0
    while index < len(data):
        if data[index : index + 1] != b"\x1b":
            key = _PLAIN.get(data[index : index + 1])
            if key is not None:
                keys.append(key)
            index += 1
            continue
        end = index + 1
        if data[end : end + 1] == b"O":
            end += 2
        elif data[end : end + 1] == b"[":
            end += 1
            # Parameters, then one final byte from @ to ~.
            while end < len(data) and not 0x40 <= data[end] <= 0x7E:
                end += 1
            end += 1
        key = _SEQUENCES.get(data[index:end])
        if key is not None:
            keys.append(key)
        index = end
    return keys


def _unfinished(data: bytes) -> bool:
    """Whether the data ends partway through an escape sequence."""
    start = data.rfind(b"\x1b")
    if start == -1:
        return False
    rest = data[start + 1 :]
    if rest in (b"", b"O", b"["):
        return True
    return rest.startswith(b"[") and not any(0x40 <= byte <= 0x7E for byte in rest[1:])


def terminal_keys() -> Generator[str]:
    """The keys pressed in this terminal, until it closes. The terminal is put back after."""
    descriptor = sys.stdin.fileno()
    saved = termios.tcgetattr(descriptor)
    try:
        # Keys arrive one at a time and are not echoed; Ctrl+C still stops the command.
        tty.setcbreak(descriptor)
        while True:
            data = os.read(descriptor, 64)
            if not data:
                return
            while _unfinished(data) and select.select([descriptor], [], [], KEY_PIECE_SECONDS)[0]:
                more = os.read(descriptor, 64)
                if not more:
                    break
                data += more
            yield from decode_keys(data)
    finally:
        termios.tcsetattr(descriptor, termios.TCSADRAIN, saved)


def interactive() -> bool:
    """Whether a person can press keys here: both input and output are a terminal."""
    return sys.stdin.isatty() and sys.stdout.isatty()
