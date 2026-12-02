"""The choices made in the terminal: which saved canvas to open, which of the
files found are sent, and which row of a table holds its column names when
its first row may be data.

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
from collections.abc import Callable, Generator, Iterable, Sequence
from dataclasses import dataclass

from rich.cells import cell_len
from rich.console import Console, Group
from rich.live import Live
from rich.text import Text

from crosswalk_cli.datasets import DatasetCard, Header, NotRead, shown
from crosswalk_cli.workspace import Saved

CANVAS_HEADER = "Choose a canvas."
CANVAS_KEYS = "Up and Down move, Enter opens the chosen one."
NEW_CANVAS = "Start a new canvas"
CHANGED = "Changed since the canvas was saved."
MISSING = "Missing since the canvas was saved."

MODE_HEADER = "Choose how to work."
# Each mode and what it means for the person, in the words of the question.
MODE_CHOICES = (
    ("online", "Online", "On the Crosswalk website, signed in. Chat and AI steps use your keys."),
    ("offline", "Offline", "In a browser tab on this computer only. No AI, no sign-in."),
)

HEADER_KEYS = "Up and Down move, Enter chooses."
UPDATE_CHOICES = (
    ("update-online", "Update and work Online", "A few seconds, then crosswalk starts again here."),
    ("update-offline", "Update and work Offline", "The same, then Offline: no AI, no sign-in."),
    ("offline", "Work Offline on {current}", "No AI, no sign-in, nothing downloaded."),
)
# The widest a cell is shown when choosing a table's header row.
HEADER_CELL_WIDTH = 16

HEADER = "Choose the files and sheets to send."
KEYS = "Up and Down move, Space ticks or unticks, Enter sends the ticked ones."
# The headings over the list's columns. A workbook's name is written once, above its sheets.
FILE_HEADING = "File"
SHEET_HEADING = "Sheet"
SIZE_HEADING = "Size"
# Lines that are not rows: the header, the keys, and the count of ticked files.
FRAME_LINES = 4
# How long to wait for the rest of a key that arrives in pieces, in seconds.
KEY_PIECE_SECONDS = 0.05
KEY_WAIT_SECONDS = 0.2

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
    # The file's path in the folder, and the sheet for a workbook, shown in their own columns.
    file: str = ""
    sheet: str | None = None

    @property
    def can_tick(self) -> bool:
        return self.card is not None


def _hidden(path: str) -> bool:
    return any(part.startswith(".") for part in path.split("/"))


def _rows(count: int, noun: str) -> str:
    return f"{count:,} {noun}" if count == 1 else f"{count:,} {noun}s"


def _split(label: str) -> tuple[str, str | None]:
    """A label's file and sheet, as "path / sheet" names a sheet of a workbook."""
    file, separator, sheet = label.partition(" / ")
    return (file, sheet) if separator else (label, None)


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
            card.path,
            card.sheet,
        )
        for card in cards
    ]
    choices += [Choice(item.path, item.detail, None, *_split(item.path)) for item in not_read]
    choices += [Choice(label, MISSING, None, *_split(label)) for label in missing]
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
        widths = self._widths(width)
        lines = [Text(HEADER, style="bold"), Text(KEYS, style="dim"), self._headings(widths)]
        if scrolls:
            lines.append(Text(f"  {self.top:,} more above" if self.top else "", style="dim"))
        for index in range(self.top, min(self.top + rows, len(self.choices))):
            lines.append(self._line(index, widths))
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

    def _widths(self, width: int) -> tuple[int, int]:
        """How wide the File and Sheet columns are drawn, leaving room for the size."""
        files = max([cell_len(FILE_HEADING), *(cell_len(c.file) for c in self.choices)])
        sheets = max([0, *(cell_len(c.sheet or "") for c in self.choices)])
        sheet_width = min(max(sheets, cell_len(SHEET_HEADING)), max(width // 4, 8)) if sheets else 0
        file_width = min(files, max(width // 2 - sheet_width, 8))
        return file_width, sheet_width

    def _headings(self, widths: tuple[int, int]) -> Text:
        file_width, sheet_width = widths
        cells = [_cell_text(FILE_HEADING, file_width)]
        if sheet_width:
            cells += ["  ", _cell_text(SHEET_HEADING, sheet_width)]
        return Text.assemble(" " * (len(LEFT_MARGIN)), *cells, "  ", SIZE_HEADING, style="dim")

    def _line(self, index: int, widths: tuple[int, int]) -> Text:
        choice = self.choices[index]
        file_width, sheet_width = widths
        pointer = ">" if index == self.cursor else " "
        ticked = "[x]" if index in self.ticked else "[ ]"
        box = ticked if choice.can_tick else " - "
        # A workbook's name is written on its first sheet only, so its sheets read as one group.
        repeated = index > 0 and self.choices[index - 1].file == choice.file and choice.sheet
        file = _cell_text("" if repeated else choice.file, file_width)
        cells: list[Text | str] = [f"{pointer} {box} ", file]
        if sheet_width:
            cells += ["  ", _cell_text(choice.sheet or "", sheet_width)]
        line = Text.assemble(*cells, "  ", (choice.note, "dim"))
        if index == self.cursor:
            line.stylize("reverse")
        return line


LEFT_MARGIN = "> [x] "


def _cell_text(text: str, width: int) -> Text:
    cell = Text(text)
    cell.truncate(width, overflow="ellipsis", pad=True)
    return cell


def choose(
    choices: Sequence[Choice], keys: Iterable[str], console: Console, *, reserved: int = 0
) -> list[DatasetCard]:
    """Show the list on the console and follow the keys until Enter. Gives the ticked datasets.

    Raises EOFError when the keys end before Enter, as when the terminal closes.
    """
    picker = Picker(choices)

    def height() -> int:
        # The lines above the list, such as the welcome box, stay where they are.
        return max(console.size.height - reserved, FRAME_LINES + 1)

    def drawn() -> Group:
        return Group(*picker.lines(console.size.width, height()))

    with Live(drawn(), console=console, auto_refresh=False, transient=True) as live:
        for key in keys:
            if picker.press(key, picker.view(height())):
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


def _choose_one(
    header: str,
    choices: Sequence[tuple[str, str, str]],
    cursor: int,
    keys: Iterable[str],
    console: Console,
    ended: str,
) -> str:
    """Show the (value, label, note) choices under `header` and follow the keys until Enter.

    The cursor starts on row `cursor`. Gives the chosen value; raises EOFError(`ended`)
    when the keys end before Enter.
    """
    label_width = max(len(item[1]) for item in choices)

    def drawn() -> Group:
        width = console.size.width
        lines = [Text(header, style="bold"), Text(HEADER_KEYS, style="dim")]
        for index, (_, label, note) in enumerate(choices):
            line = Text.assemble(
                ">" if index == cursor else " ", " ", label.ljust(label_width), "  ", (note, "dim")
            )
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
                return choices[cursor][0]
            if key == "down":
                cursor = min(cursor + 1, len(choices) - 1)
            elif key == "up":
                cursor = max(cursor - 1, 0)
            elif key == "end":
                cursor = len(choices) - 1
            elif key == "home":
                cursor = 0
            else:
                continue
            live.update(drawn(), refresh=True)
    raise EOFError(ended)


def choose_mode(default: str, keys: Iterable[str], console: Console) -> str:
    """Show Online and Offline and follow the keys until Enter. Gives "online" or "offline".

    The cursor starts on `default`. Raises EOFError when the keys end before Enter.
    """
    cursor = next((index for index, item in enumerate(MODE_CHOICES) if item[0] == default), 0)
    return _choose_one(
        MODE_HEADER,
        MODE_CHOICES,
        cursor,
        keys,
        console,
        "The terminal closed before a mode was chosen.",
    )


def choose_update(
    current: str, newest: str, keys: Iterable[str], console: Console, *, busy: bool = False
) -> str:
    """Offer the newer release: "update-online" (chosen at first), "update-offline" or "offline".

    `busy` says another crosswalk is running on this computer, which an update has to wait
    for, so only working Offline on this version is offered. Raises EOFError when the keys
    end before Enter.
    """
    choices = [(key, label.format(current=current), note) for key, label, note in UPDATE_CHOICES]
    header = f"crosswalk {newest} is out, and Online needs it. You have {current}."
    if busy:
        choices = choices[-1:]
        header = (
            "Another crosswalk is running on this computer. "
            f"Stop it to update, or work Offline on {current}."
        )
    return _choose_one(
        header,
        choices,
        0,
        keys,
        console,
        "The terminal closed before the update question was answered.",
    )


@dataclass(frozen=True)
class HeaderChoice:
    """One row of the header question: a row that holds the column names, none, or leaving out.

    `header` is what choosing it gives: a Header for a row or for no column
    names, or None to leave the table out. `cells` are the row's cells, which
    are shown in this terminal only.
    """

    label: str
    cells: list[str]
    header: Header | None

    @property
    def is_row(self) -> bool:
        return self.header is not None and self.header.row is not None


def header_choices(rows: Sequence[tuple[int, Sequence[str]]], noun: str) -> list[HeaderChoice]:
    """A choice for each row shown, then no column names, then leaving the table out."""
    choices = [HeaderChoice(f"Row {number}", list(cells), Header(number)) for number, cells in rows]
    choices.append(HeaderChoice(f"This {noun} has no column names", [], Header(None)))
    choices.append(HeaderChoice(f"Leave this {noun} out", [], None))
    return choices


def _cell(text: str) -> str:
    """A cell on one line, with its line breaks and tabs as spaces."""
    return " ".join(text.split())


def _cells_line(cells: Sequence[str], widths: Sequence[int]) -> Text:
    line = Text()
    for index, cell in enumerate(cells):
        if index:
            line.append("  ")
        text = Text(_cell(cell))
        text.truncate(widths[index], overflow="ellipsis", pad=index < len(cells) - 1)
        line.append_text(text)
    return line


def _about(choice: HeaderChoice) -> str:
    """What the choice under the cursor means, said under the list."""
    if choice.header is None:
        return "It is not sent; the approval page lists it as not read."
    row = choice.header.row
    if row is None:
        return "Every row is data; columns are named column_1, column_2, ..."
    if row == 1:
        return "Row 1 holds the column names."
    above = {2: "row 1 is", 3: "rows 1 and 2 are"}.get(row, f"rows 1 to {row - 1} are")
    return f"Row {row} holds the column names; {above} left out."


def _chosen(label: str, choice: HeaderChoice) -> str:
    """What was chosen, said once the list is gone."""
    if choice.header is None:
        return f"{label} is left out."
    if choice.header.row is None:
        return f"{label} has no column names, so its columns are named by position."
    return f"Row {choice.header.row} of {label} holds the column names."


class HeaderPicker:
    """The header question's list: where the cursor is, and why the last choice was refused."""

    def __init__(
        self, rows: Sequence[tuple[int, Sequence[str]]], noun: str, first_may_be_names: bool
    ) -> None:
        self.choices = header_choices(rows, noun)
        shown_rows = [choice for choice in self.choices if choice.is_row]
        columns = max((len(choice.cells) for choice in shown_rows), default=0)
        self.widths = [
            min(
                max(
                    cell_len(_cell(row.cells[column]))
                    for row in shown_rows
                    if len(row.cells) > column
                ),
                HEADER_CELL_WIDTH,
            )
            for column in range(columns)
        ]
        self.label_width = max((cell_len(choice.label) for choice in shown_rows), default=0)
        # The first row when it may be names, and no column names when it looks like data.
        self.cursor = 0 if first_may_be_names and shown_rows else len(self.choices) - 2
        self.problem: str | None = None

    @property
    def chosen(self) -> HeaderChoice:
        return self.choices[self.cursor]

    def move(self, key: str) -> bool:
        """Move the cursor for one key. False for a key that does not move it."""
        last = len(self.choices) - 1
        moves = {"up": self.cursor - 1, "down": self.cursor + 1, "home": 0, "end": last}
        if key not in moves:
            return False
        self.cursor = min(max(moves[key], 0), last)
        self.problem = None
        return True

    def lines(self, width: int) -> list[Text]:
        """The list as it is drawn, each line at most `width` cells wide."""
        lines = [Text(HEADER_KEYS, style="dim")]
        for index, choice in enumerate(self.choices):
            pointer = ">" if index == self.cursor else " "
            if choice.is_row:
                name = Text(choice.label)
                name.truncate(self.label_width, pad=True)
                cells = _cells_line(choice.cells, self.widths)
                line = Text.assemble(f"{pointer} ", name, "  ", cells)
            else:
                line = Text.assemble(f"{pointer} ", choice.label)
            if index == self.cursor:
                line.stylize("reverse")
            lines.append(line)
        if self.problem:
            lines.append(Text(self.problem, style="bold"))
        else:
            lines.append(Text(_about(self.chosen), style="dim"))
        for line in lines:
            line.no_wrap = True
            line.truncate(width, overflow="ellipsis")
        return lines


@dataclass(frozen=True)
class HeaderAnswer:
    """The header row chosen, or None to leave the table out, and the lines the question left."""

    header: Header | None
    lines: int


def choose_header(
    label: str,
    rows: Sequence[tuple[int, Sequence[str]]],
    suspects: Sequence[str],
    keys: Iterable[str],
    console: Console,
    *,
    refuse: Callable[[Header], str | None],
    first_may_be_names: bool = True,
    noun: str = "file",
) -> HeaderAnswer:
    """Ask which row of a table holds its column names, and follow the keys until one is chosen.

    The table's first rows are shown, each cut to the width of the terminal,
    since this terminal is on the person's own machine. They choose a row,
    that the table has no column names, or to leave it out, which gives None.
    `refuse` says why a row cannot be used, as when its names look like
    values too; the list then stays open and says so. Gives the choice with the
    lines the question and answer leave on screen. Raises EOFError when the
    keys end before a choice.
    """
    chooser = HeaderPicker(rows, noun, first_may_be_names)
    state = "may be" if first_may_be_names else "looks like"
    names = f" These names in it may be values: {shown(list(suspects))}." if suspects else ""
    question = Text.assemble(
        ("Which row of ", "bold"),
        (label, "bold"),
        (" holds the column names?", "bold"),
        f" Its first row {state} data rather than column names.{names} Column names are "
        f"sent, so choose the row that holds them, or say the {noun} has none.",
    )
    lines = _lines(console, question)
    console.print(question, soft_wrap=True)

    def drawn() -> Group:
        return Group(*chooser.lines(console.size.width))

    with Live(drawn(), console=console, auto_refresh=False, transient=True) as live:
        for key in keys:
            if key == "enter":
                header = chooser.chosen.header
                chooser.problem = None if header is None else refuse(header)
                if chooser.problem is None:
                    break
            elif not chooser.move(key):
                continue
            live.update(drawn(), refresh=True)
        else:
            raise EOFError("The terminal closed before the header row was chosen.")
    answer = Text(_chosen(label, chooser.chosen))
    lines += _lines(console, answer)
    console.print(answer)
    return HeaderAnswer(chooser.chosen.header, lines)


def _lines(console: Console, text: Text) -> int:
    """How many lines the text takes at the terminal's width, wrapped at words, never fewer."""
    return len(console.render_lines(text, console.options, pad=False))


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
            # Never block in read: once polars is loaded a Ctrl+C arrives while the main
            # thread sleeps in read, which the kernel restarts, so the handler never runs.
            if not select.select([descriptor], [], [], KEY_WAIT_SECONDS)[0]:
                continue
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
