"""Choosing the files to send, in the terminal, with the arrow keys, Space, and Enter."""

from __future__ import annotations

import io
import json
from pathlib import Path

import pytest
from rich.cells import cell_len
from rich.console import Console
from typer.testing import CliRunner

from crosswalk_cli import app as cli
from crosswalk_cli import picker
from crosswalk_cli.datasets import DatasetCard, NotRead, find_files
from crosswalk_cli.profile import ColumnProfile
from test_app import READY, STOP, Server, link, run, stream


def card(path: str, rows: int = 3) -> DatasetCard:
    column = ColumnProfile("id", "text", 0.0, 1, 1.0, "text, 2 characters")
    return DatasetCard(path, path, path, None, "csv", rows, rows, [column])


def screen(width: int = 80, height: int = 24) -> Console:
    return Console(file=io.StringIO(), width=width, height=height, force_terminal=True)


FOUND = (
    [card("b.csv"), card("a.csv", rows=1), card("sub/c.csv")],
    [
        NotRead(".DS_Store", "hidden", "Hidden files are never read."),
        NotRead("notes.txt", "format", "Crosswalk does not read .txt files."),
        NotRead("~$book.xlsx", "locked", "Excel keeps this lock file while a workbook is open."),
        NotRead(".archive", "folder", "Hidden folders and tool folders are never read."),
        NotRead("raw.csv", "header", "Its first row looks like data."),
    ],
)


def labels(choices: list[picker.Choice]) -> list[str]:
    return [choice.label for choice in choices]


def test_every_file_is_listed_in_path_order_with_hidden_ones_last():
    choices = picker.file_choices(*FOUND)
    assert labels(choices) == [
        "a.csv",
        "b.csv",
        "notes.txt",
        "raw.csv",
        "sub/c.csv",
        "~$book.xlsx",
        ".DS_Store",
        ".archive",
    ]
    notes = {choice.label: choice.note for choice in choices}
    assert notes["a.csv"] == "1 row, 1 column"
    assert notes["b.csv"] == "3 rows, 1 column"
    assert notes["~$book.xlsx"] == "Excel keeps this lock file while a workbook is open."


def test_readable_files_start_ticked_so_enter_sends_them_all():
    chosen = picker.choose(picker.file_choices(*FOUND), ["enter"], screen())
    assert [item.path for item in chosen] == ["a.csv", "b.csv", "sub/c.csv"]


def test_space_unticks_and_ticks_the_file_under_the_cursor():
    keys = ["down", "space", "down", "down", "down", "space", "space", "enter"]
    chosen = picker.choose(picker.file_choices(*FOUND), keys, screen())
    assert [item.path for item in chosen] == ["a.csv", "sub/c.csv"]


def test_a_file_that_cannot_be_sent_cannot_be_ticked():
    # notes.txt, raw.csv, the lock file, and the hidden ones: Space does nothing on any of them.
    keys = ["down", "down", "space", "down", "space", "down", "down", "space", "down", "space"]
    choices = picker.choose(picker.file_choices(*FOUND), [*keys, "end", "space", "enter"], screen())
    assert [item.path for item in choices] == ["a.csv", "b.csv", "sub/c.csv"]


def test_the_cursor_stops_at_either_end():
    keys = ["up", "space", "end", "down", "down", "home", "up", "down", "space", "enter"]
    chosen = picker.choose(picker.file_choices(*FOUND), keys, screen())
    # Up from the top stays on a.csv, and the last Space unticks b.csv.
    assert [item.path for item in chosen] == ["sub/c.csv"]


def test_keys_that_end_before_enter_send_nothing():
    with pytest.raises(EOFError):
        picker.choose(picker.file_choices(*FOUND), ["space"], screen())


def test_a_long_list_scrolls_and_no_line_is_wider_than_the_terminal():
    cards = [card(f"wave {number:03}/{'responses ' * 8}.csv") for number in range(200)]
    choices = picker.file_choices(cards, [])
    chooser = picker.Picker(choices)
    lines = chooser.lines(width=40, height=12)
    assert len(lines) == 12
    assert all(cell_len(line.plain) <= 40 for line in lines)
    # The header and keys, a line for what is above, seven rows, one for what is below, the count.
    assert lines[-1].plain == "200 of 200 ticked."
    assert lines[-2].plain.strip() == "193 more below"

    rows = chooser.view(12)
    for _ in range(150):
        chooser.press("down", rows)
    lines = chooser.lines(width=40, height=12)
    shown = [line.plain for line in lines]
    assert any(line.startswith("> [x] wave 150/") for line in shown)
    assert shown[2].strip() == "144 more above"
    chooser.press("page down", rows)
    chooser.press("space", rows)
    assert len(chooser.chosen()) == 199
    assert chooser.cursor == 157


def test_the_terminal_keys_are_read_from_what_it_sends():
    assert picker.decode_keys(b"\x1b[A\x1b[B\x1bOA\x1bOB \r\n") == [
        "up",
        "down",
        "up",
        "down",
        "space",
        "enter",
        "enter",
    ]
    assert picker.decode_keys(b"\x1b[5~\x1b[6~\x1b[H\x1b[F\x1b[1~\x1b[4~") == [
        "page up",
        "page down",
        "home",
        "end",
        "home",
        "end",
    ]
    # Keys the list has no use for, such as Right or a letter, are passed over.
    assert picker.decode_keys(b"\x1b[Cxz\x1b[1;5Aj") == ["down"]
    # While connected, O opens the page again and Q stops; the lists pass them over.
    assert picker.decode_keys(b"oOqQ") == ["open", "open", "quit", "quit"]


def test_the_header_question_waits_for_yes_or_no(capsys):
    from rich.console import Console

    console = Console(width=200, highlight=False)
    keys = picker.decode_keys(b" \rxN")
    assert keys == ["space", "enter", "no"]
    assert picker.ask_header("book.xlsx / Codes", ["A1"], iter(keys), console) is False
    assert picker.ask_header("codes.csv", ["A1"], iter(picker.decode_keys(b"y")), console)
    printed = capsys.readouterr().out
    assert "Is the first row of book.xlsx / Codes column names?" in printed
    assert "These names in it may be values instead: A1." in printed
    import pytest

    with pytest.raises(EOFError):
        picker.ask_header("codes.csv", ["A1"], iter(["enter"]), console)


def test_the_scan_lists_hidden_and_lock_files_so_the_list_can_show_them(tmp_path: Path):
    (tmp_path / "firms.csv").write_text("a,b\n1,2\n", encoding="utf-8")
    (tmp_path / ".secret.csv").write_text("a,b\n1,2\n", encoding="utf-8")
    (tmp_path / "~$firms.xlsx").write_text("lock", encoding="utf-8")
    found = find_files(tmp_path)
    choices = picker.file_choices([card("firms.csv")], found.not_read)
    assert [(choice.label, choice.can_tick) for choice in choices] == [
        ("firms.csv", True),
        ("~$firms.xlsx", False),
        (".secret.csv", False),
    ]


@pytest.fixture
def folder(tmp_path: Path, monkeypatch) -> Path:
    here = tmp_path / "survey data"
    here.mkdir()
    monkeypatch.chdir(here)
    monkeypatch.setenv("COLUMNS", "200")
    monkeypatch.setenv("CROSSWALK_TOKEN_FILE", str(tmp_path / "tokens.json"))
    monkeypatch.setenv("CROSSWALK_SERVER", "http://crosswalk.test")
    for name in ("cases.csv", "firms.csv", "judges.csv"):
        (here / name).write_text("a,b\n1,2\n", encoding="utf-8")
    monkeypatch.setattr(cli.webbrowser, "open", lambda url: True)
    return here


def pressing(monkeypatch, keys: list[str]) -> list[str]:
    """Make the terminal interactive, with these keys pressed. Gives the keys not yet read."""
    left = list(keys)

    def terminal_keys():
        while left:
            yield left.pop(0)

    monkeypatch.setattr(picker, "interactive", lambda: True)
    monkeypatch.setattr(picker, "terminal_keys", terminal_keys)
    return left


def test_unticked_files_are_not_sent_and_not_listed_as_not_read(folder: Path, monkeypatch):
    link()
    pressing(monkeypatch, ["down", "space", "enter"])
    server = Server([stream(READY, STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    [scan] = server.scans
    assert [item["key"] for item in scan["datasets"]] == ["cases.csv", "judges.csv"]
    assert scan["notRead"] == []
    assert "1 dataset left unticked, so not sent." in result.output


def test_all_sends_every_readable_file_without_asking(folder: Path, monkeypatch):
    link()
    left = pressing(monkeypatch, ["down", "space", "enter"])
    server = Server([stream(READY, STOP)])
    result = run(monkeypatch, server, ["--all"])
    assert result.exit_code == 0, result.output
    assert [item["key"] for item in server.scans[0]["datasets"]] == [
        "cases.csv",
        "firms.csv",
        "judges.csv",
    ]
    assert left == ["down", "space", "enter"]


def test_a_terminal_nobody_types_in_sends_every_readable_file(folder: Path, monkeypatch):
    # The test runner's input is not a terminal, as in CI or when piped.
    link()
    server = Server([stream(READY, STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    assert len(server.scans[0]["datasets"]) == 3


def test_show_prints_only_the_chosen_files(folder: Path, monkeypatch):
    pressing(monkeypatch, ["space", "enter"])
    result = CliRunner().invoke(cli.app, ["--show"])
    assert result.exit_code == 0, result.output
    body = json.loads(result.output[result.output.index("{") :])
    assert [item["key"] for item in body["datasets"]] == ["firms.csv", "judges.csv"]


def test_the_keys_are_closed_as_soon_as_the_files_are_chosen(folder: Path, monkeypatch):
    link()
    opened = []

    def terminal_keys():
        def keys():
            try:
                yield from ["down", "space", "enter", "never read"]
            finally:
                # Where the terminal is put back.
                restored.append(True)

        restored: list[bool] = []
        generator = keys()
        opened.append((generator, restored))
        return generator

    monkeypatch.setattr(picker, "interactive", lambda: True)
    monkeypatch.setattr(picker, "terminal_keys", terminal_keys)
    result = run(monkeypatch, Server([stream(READY, STOP)]))
    assert result.exit_code == 0, result.output
    # The test holds the generators, so only closing them puts the terminal back.
    assert opened
    assert all(restored == [True] for _, restored in opened)


def test_ctrl_c_while_choosing_sends_nothing(folder: Path, monkeypatch):
    def interrupted():
        raise KeyboardInterrupt
        yield

    monkeypatch.setattr(picker, "interactive", lambda: True)
    monkeypatch.setattr(picker, "terminal_keys", interrupted)
    server = Server([])
    result = run(monkeypatch, server)
    assert result.exit_code == 130
    assert "Stopped. Nothing was sent." in result.output
    assert server.scans == []


def saved(name: str, datasets: int = 1, updated: str = "2026-11-28T10:00:00.000Z"):
    from crosswalk_cli.workspace import Saved

    canvas = {"name": name, "updatedAt": updated, "datasets": [{}] * datasets}
    return Saved(Path("/data/crosswalk") / name.lower(), canvas, None)


def test_saved_canvases_are_listed_with_a_new_one_last_and_enter_opens_the_first():
    from crosswalk_cli.workspace import Saved

    newest, older = saved("Firm panel", 2), saved("Pilot")
    broken = Saved(Path("/data/crosswalk/broken"), None, "Its canvas.json cannot be opened.")
    choices = picker.canvas_choices([newest, older, broken], open_elsewhere=[older])
    assert [(choice.label, choice.note, choice.can_choose) for choice in choices] == [
        ("Firm panel", "2 datasets", True),
        ("Pilot", "Open in another terminal.", False),
        ("broken", "Its canvas.json cannot be opened.", False),
        ("Start a new canvas", "", True),
    ]
    assert picker.choose_canvas(choices, iter(["enter"]), screen()) == newest
    # The arrows pass over what cannot be opened.
    assert picker.choose_canvas(choices, iter(["down", "enter"]), screen()) is None
    assert picker.choose_canvas(choices, iter(["down", "down", "up", "enter"]), screen()) == newest
    assert picker.choose_canvas(choices, iter(["end", "home", "enter"]), screen()) == newest


def test_choosing_a_canvas_with_keys_that_end_before_enter_opens_nothing():
    with pytest.raises(EOFError):
        picker.choose_canvas(picker.canvas_choices([saved("Pilot")]), iter(["down"]), screen())


def test_a_resumed_canvas_marks_changed_files_and_lists_missing_ones():
    choices = picker.file_choices(
        [card("a.csv"), card("b.csv")], [], changed=["b.csv"], missing=["gone.csv / Sheet1"]
    )
    notes = {choice.label: (choice.note, choice.can_tick) for choice in choices}
    assert notes["a.csv"] == ("3 rows, 1 column", True)
    assert notes["b.csv"] == ("Changed since the canvas was saved. 3 rows, 1 column", True)
    assert notes["gone.csv / Sheet1"] == ("Missing since the canvas was saved.", False)


def test_the_canvas_is_chosen_in_the_terminal_and_its_changed_files_are_marked(
    folder: Path, monkeypatch
):
    from test_app import saved_canvas

    link()
    saved_canvas(folder, "Older")
    (folder / "firms.csv").write_text("firm_id,firm_name,sector\nF1,Acme,x\n", encoding="utf-8")
    (folder / "judges.csv").unlink()
    seen: list[list[picker.Choice]] = []
    choose = picker.choose

    def watched(choices, keys, console):
        seen.append(list(choices))
        return choose(choices, keys, console)

    monkeypatch.setattr(picker, "choose", watched)
    # Enter on the canvas list resumes the most recent; Enter on the file list sends them all.
    pressing(monkeypatch, ["enter", "enter"])
    server = Server([stream(READY, STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    notes = {choice.label: choice.note for choice in seen[0]}
    assert notes["firms.csv"].startswith("Changed since the canvas was saved.")
    assert notes["judges.csv"] == "Missing since the canvas was saved."
    [sent] = server.scans
    assert sent["canvas"]["name"] == "Older"
    assert (sent["changedKeys"], sent["missingKeys"]) == (["firms.csv"], ["judges.csv"])
