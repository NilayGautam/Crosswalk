"""Choosing the files to send, in the terminal, with the arrow keys, Space, and Enter."""

from __future__ import annotations

import io
import json
import re
from pathlib import Path

import pytest
from rich.cells import cell_len
from rich.console import Console
from typer.testing import CliRunner

from crosswalk_cli import app as cli
from crosswalk_cli import picker
from crosswalk_cli.datasets import DatasetCard, Header, NotRead, find_files
from crosswalk_cli.offline import PageServer
from crosswalk_cli.profile import ColumnProfile
from crosswalk_cli.workspace import Workspace, in_use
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
    # The header, keys, and column headings, a line for what is above, six rows, one for what is
    # below, and the count.
    assert lines[-1].plain == "200 of 200 ticked."
    assert lines[-2].plain.strip() == "194 more below"

    rows = chooser.view(12)
    for _ in range(150):
        chooser.press("down", rows)
    lines = chooser.lines(width=40, height=12)
    shown = [line.plain for line in lines]
    assert any(line.startswith("> [x] wave 150/") for line in shown)
    assert shown[3].strip() == "145 more above"
    chooser.press("page down", rows)
    chooser.press("space", rows)
    assert len(chooser.chosen()) == 199
    assert chooser.cursor == 156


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


ROWS = [
    (1, ["Made by hand, 2024", "2024-11-01"]),
    (2, ["firm_id", "filed"]),
    (3, ["001001", "2020-01-05"]),
]


def choosing(keys: list[str], console: Console | None = None, **options):
    """The header row the keys choose, with every row accepted unless `refuse` says otherwise."""
    options.setdefault("refuse", lambda header: None)
    return picker.choose_header(
        "report.csv", ROWS, ["2024-11-01"], iter(keys), console or screen(), **options
    ).header


def test_the_header_rows_are_chosen_with_the_arrows_and_enter():
    assert choosing(["down", "enter"]) == Header(2)
    # The cursor starts on row 1 when it may be names.
    assert choosing(["enter"]) == Header(1)
    assert choosing(["end", "up", "enter"]) == Header(None)
    # The last choice leaves the file out.
    assert choosing(["end", "enter"]) is None
    assert choosing(["up", "home", "enter"]) == Header(1)
    # Over a first row that looks like data, it starts on no column names.
    assert choosing(["enter"], first_may_be_names=False) == Header(None)
    assert choosing(["up", "up", "enter"], first_may_be_names=False) == Header(2)


def test_keys_that_end_before_a_row_is_chosen_choose_nothing():
    with pytest.raises(EOFError):
        choosing(["down", "space", "yes"])


def test_a_refused_row_says_why_and_the_list_stays_open():
    refused: list[Header] = []

    def refuse(header: Header) -> str | None:
        if header.row == 3:
            refused.append(header)
            return "Row 3 looks like data too: 001001."
        return None

    console = screen()
    assert choosing(["down", "down", "enter", "up", "enter"], console, refuse=refuse) == Header(2)
    assert refused == [Header(3)]
    assert "Row 3 looks like data too: 001001." in console.file.getvalue()


def test_the_header_question_counts_the_lines_it_leaves_above_the_file_list():
    console = Console(file=io.StringIO(), width=40, height=24, force_terminal=True)
    answer = picker.choose_header(
        "report.csv", ROWS, ["2024-11-01"], iter(["enter"]), console, refuse=lambda header: None
    )
    printed = console.file.getvalue()
    # The question is printed before the live list hides the cursor; the answer after it is erased.
    question = re.sub(r"\x1b\[[0-9;?]*[A-Za-z]", "", printed.split("\x1b[?25l", 1)[0])
    kept = printed.rsplit("\x1b[2K", 1)[-1]
    # The terminal wraps the soft-wrapped question at its width, a 40-column row at a time.
    rows = -(-len(question.rstrip("\n")) // 40) + kept.count("\n")
    assert rows > 2
    assert answer.lines >= rows
    assert answer.lines <= rows + 1


def test_the_question_names_a_sheet_as_a_sheet_and_says_what_was_chosen():
    rows = [(number, [f"cell {number}-{column} " * 4 for column in range(30)]) for number in (1, 2)]
    choices = picker.header_choices(rows, "sheet")
    assert [choice.label for choice in choices] == [
        "Row 1",
        "Row 2",
        "This sheet has no column names",
        "Leave this sheet out",
    ]
    console = Console(file=io.StringIO(), width=200, highlight=False)
    picker.choose_header(
        "book.xlsx / Report",
        rows,
        [],
        iter(["enter"]),
        console,
        refuse=lambda header: None,
        noun="sheet",
    )
    printed = console.file.getvalue()
    assert "Which row of book.xlsx / Report holds the column names?" in printed
    assert "Row 1 of book.xlsx / Report holds the column names." in printed


def test_the_header_list_lines_up_the_cells_and_says_what_the_choice_means():
    chooser = picker.HeaderPicker(ROWS, "file", first_may_be_names=True)
    chooser.move("down")
    lines = [line.plain for line in chooser.lines(width=200)]
    assert lines == [
        "Up and Down move, Enter chooses.",
        "  Row 1  Made by hand, 2…  2024-11-01",
        "> Row 2  firm_id           filed",
        "  Row 3  001001            2020-01-05",
        "  This file has no column names",
        "  Leave this file out",
        "Row 2 holds the column names; row 1 is left out.",
    ]
    narrow = chooser.lines(width=30)
    assert all(cell_len(line.plain) <= 30 for line in narrow)
    chooser.move("down")
    assert chooser.lines(width=200)[-1].plain == (
        "Row 3 holds the column names; rows 1 and 2 are left out."
    )
    chooser.move("down")
    assert chooser.lines(width=200)[-1].plain == (
        "Every row is data; columns are named column_1, column_2, ..."
    )
    chooser.move("end")
    assert chooser.lines(width=200)[-1].plain == (
        "It is not sent; the approval page lists it as not read."
    )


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


def pressing(monkeypatch, keys: list[str], *, asked: bool = True) -> list[str]:
    """Make the terminal interactive, with these keys pressed. Gives the keys not yet read.

    Enter first answers the Online or Offline question, which every start asks, --show
    included; pass asked=False when a test supplies that answer itself.
    """
    left = ["enter", *keys] if asked else list(keys)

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
                yield from ["enter", "down", "space", "enter", "never read"]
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


@pytest.mark.parametrize("answered", [[], ["enter"]], ids=["mode question", "file list"])
def test_ctrl_c_while_choosing_sends_nothing(folder: Path, monkeypatch, answered: list[str]):
    opened = []

    def interrupted():
        # The first prompt gets the answers, and the next is the one that is interrupted.
        if not opened and answered:
            opened.append(True)
            yield from answered
            return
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

    def watched(choices, keys, console, **options):
        seen.append(list(choices))
        return choose(choices, keys, console, **options)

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


def sheet(path: str, name: str, rows: int = 3) -> DatasetCard:
    column = ColumnProfile("id", "text", 0.0, 1, 1.0, "text, 2 characters")
    return DatasetCard(f"{path}#{name}", name, path, name, "xlsx", rows, rows, [column])


def test_the_list_names_its_file_and_sheet_columns_and_writes_a_workbook_once():
    cards = [
        sheet("firms.xlsx", "Firms"),
        sheet("firms.xlsx", "Notes", rows=9),
        card("cases.csv", rows=100),
    ]
    lines = [line.plain for line in picker.Picker(picker.file_choices(cards, [])).lines(80, 24)]
    headings, rows = lines[2], lines[3:6]
    assert headings.split() == ["File", "Sheet", "Size"]
    # Sorted by file: the csv first, then the workbook's name once, above both of its sheets.
    assert rows[0].split()[2:4] == ["cases.csv", "100"]
    assert rows[1].split()[1:3] == ["firms.xlsx", "Firms"]
    assert rows[2].split()[1:3] == ["Notes", "9"]


def test_the_opening_screen_is_drawn_only_on_a_terminal():
    from crosswalk_cli.screen import opening

    plain = Console(file=io.StringIO(), width=80, height=24)
    assert opening(plain, "data", "0.2.0") == 0
    assert plain.file.getvalue() == ""
    terminal = screen()
    used = opening(terminal, "data", "0.2.0")
    shown = terminal.file.getvalue()
    assert used > 0
    assert "Welcome!" in shown and "data" in shown


# Online or Offline, asked at every start.


def choose(keys: list[str], default: str = "online") -> str:
    return picker.choose_mode(default, iter(keys), screen())


def test_the_mode_question_starts_on_the_default_and_enter_keeps_it():
    assert choose(["enter"]) == "online"
    assert choose(["enter"], "offline") == "offline"
    assert choose(["down", "enter"]) == "offline"
    assert choose(["down", "up", "enter"]) == "online"


def test_the_mode_question_ends_when_the_keys_do_without_an_answer():
    with pytest.raises(EOFError):
        choose(["down"])


@pytest.fixture
def offline_page(tmp_path: Path, monkeypatch) -> Path:
    """A stand-in page folder, so these tests need no built page."""
    page = tmp_path / "page"
    (page / "canvas").mkdir(parents=True)
    (page / "canvas" / "index.html").write_text("<h1>Offline canvas</h1>")
    monkeypatch.setattr(cli, "PAGE", page)
    monkeypatch.setattr(cli, "PageServer", lambda session: PageServer(session, page))
    return page


def open_then_stop(monkeypatch, seen: list[dict]) -> None:
    """The browser stand-in: opens the canvas as a tab would, approves it, then ends the command."""

    def browser(url: str) -> bool:
        import http.client
        from urllib.parse import urlsplit

        parts = urlsplit(url)
        own = {"Host": parts.netloc}
        connection = http.client.HTTPConnection(parts.hostname, parts.port, timeout=5)
        connection.request("GET", f"/?{parts.query}", headers=own)
        entered = connection.getresponse()
        entered.read()
        cookie = entered.getheader("Set-Cookie", "").split(";")[0]
        session = entered.getheader("Location", "").split("session=")[1]
        headers = {**own, "Cookie": cookie, "Origin": f"http://{parts.netloc}"}
        connection.request(
            "POST",
            f"/api/sessions/{session}/approve",
            body=json.dumps({"name": "survey", "confidentialKeys": []}),
            headers=headers,
        )
        approved = connection.getresponse()
        seen.append({"approve": approved.status, "reply": json.loads(approved.read())})
        connection.close()
        raise KeyboardInterrupt

    monkeypatch.setattr(cli.webbrowser, "open", browser)


def test_choosing_offline_opens_the_canvas_here_and_sends_nothing(
    folder: Path, monkeypatch, offline_page: Path
):
    server = Server([])
    pressing(monkeypatch, ["down", "enter"], asked=False)
    seen: list[dict] = []
    open_then_stop(monkeypatch, seen)
    result = run(monkeypatch, server, ["--all"])
    assert result.exit_code == 130, result.output
    assert seen == [{"approve": 200, "reply": {"ok": True}}]
    assert server.scans == []
    canvas = json.loads(next(folder.glob("crosswalk/*/canvas.json")).read_text())
    assert [d["key"] for d in canvas["datasets"]] == ["cases.csv", "firms.csv", "judges.csv"]
    assert (folder / "crosswalk" / "last-mode").read_text().strip() == "offline"


def test_the_question_starts_on_the_mode_last_used_in_this_folder(
    folder: Path, monkeypatch, offline_page: Path
):
    workspace = Workspace(folder)
    workspace.ensure()
    workspace.remember_mode("offline")
    asked: list[str] = []
    real = picker.choose_mode
    monkeypatch.setattr(
        picker,
        "choose_mode",
        lambda default, keys, console, newest=None: (
            asked.append(default) or real(default, keys, console, newest)
        ),
    )
    pressing(monkeypatch, ["enter"], asked=False)
    open_then_stop(monkeypatch, [])
    result = run(monkeypatch, Server([]), ["--all"])
    assert asked == ["offline"], result.output


def test_the_mode_flags_decide_without_asking_and_never_together(folder: Path, monkeypatch):
    def dispatched(*args, **kwargs):
        raise AssertionError("the command went on past a refused flag")

    monkeypatch.setattr(cli, "_crosswalk", dispatched)
    left = pressing(monkeypatch, ["enter"], asked=False)
    both = CliRunner().invoke(cli.app, ["--offline", "--online"])
    assert both.exit_code == 2
    with_server = CliRunner().invoke(cli.app, ["--offline", "--server", "http://x.test"])
    assert with_server.exit_code == 2
    assert "--offline uses no server" in with_server.output
    assert left == ["enter"]


def test_show_offline_says_nothing_is_sent_and_reads_no_files(folder: Path, monkeypatch):
    result = CliRunner().invoke(cli.app, ["--offline", "--show"])
    assert result.exit_code == 0
    assert "nothing to show" in " ".join(result.output.split())
    assert "{" not in result.output


def test_a_terminal_nobody_types_in_starts_online(folder: Path, monkeypatch):
    # Not interactive, as in CI or piped: no question, and the server is used as before.
    link()
    server = Server([stream(READY, STOP)])
    result = run(monkeypatch, server, ["--all"])
    assert result.exit_code == 0, result.output
    assert len(server.scans) == 1


def test_a_new_canvas_records_the_mode_when_it_is_made_not_when_the_command_ends(
    folder: Path, monkeypatch, offline_page: Path
):
    """A terminal closed abruptly ends the command with no chance to write anything."""
    seen: list[dict] = []
    open_then_stop(monkeypatch, seen)
    approving = cli.webbrowser.open
    modes: list[str | None] = []

    def watched(url: str) -> bool:
        # The canvas is made while the page is open, so the file is read before the command ends.
        try:
            return approving(url)
        finally:
            modes.append(Workspace(folder).last_mode())

    monkeypatch.setattr(cli.webbrowser, "open", watched)
    pressing(monkeypatch, ["down", "enter"], asked=False)
    run(monkeypatch, Server([]), ["--all"])
    assert modes[0] == "offline"


def test_an_existing_canvas_records_the_mode_when_it_opens(
    folder: Path, monkeypatch, offline_page: Path
):
    first = []
    open_then_stop(monkeypatch, first)
    pressing(monkeypatch, ["down", "enter"], asked=False)
    run(monkeypatch, Server([]), ["--all"])
    workspace = Workspace(folder)
    workspace.remember_mode("online")
    modes: list[str | None] = []

    def browser(url: str) -> bool:
        modes.append(workspace.last_mode())
        raise KeyboardInterrupt

    monkeypatch.setattr(cli.webbrowser, "open", browser)
    # Offline, then Enter on the canvas list to resume the one just made.
    pressing(monkeypatch, ["down", "enter", "enter"], asked=False)
    run(monkeypatch, Server([]), ["--all"])
    assert modes == ["offline"]


def test_when_the_browser_cannot_open_the_address_with_its_key_is_printed(
    folder: Path, monkeypatch, offline_page: Path
):
    asked: list[str] = []

    def refused(url: str) -> bool:
        asked.append(url)
        return False

    def ctrl_c(self) -> None:
        raise KeyboardInterrupt

    monkeypatch.setattr(cli.webbrowser, "open", refused)
    monkeypatch.setattr(cli.OfflineConnection, "wait", ctrl_c)
    pressing(monkeypatch, ["down", "enter"], asked=False)
    result = run(monkeypatch, Server([]), ["--all"])
    assert result.exit_code == 130, result.output
    printed = re.sub(r"\s+", "", result.output)
    assert "browsercouldnotbeopened" in printed
    assert asked[0].split("?key=")[1] in printed


def test_ctrl_c_refuses_new_work_before_the_streams_close(
    folder: Path, monkeypatch, offline_page: Path
):
    import http.client

    seen: dict = {}
    open_then_stop(monkeypatch, [])

    def interrupted(self) -> None:
        # Where the work going on is stopped and reported: the page is still there to be told.
        connection = http.client.HTTPConnection("127.0.0.1", self.page.port, timeout=5)
        connection.request("GET", "/", headers={"Host": f"127.0.0.1:{self.page.port}"})
        seen["refusing"] = self.page.session._stopping
        seen["served"] = connection.getresponse().status

    monkeypatch.setattr(cli.Connection, "interrupted", interrupted)
    pressing(monkeypatch, ["down", "enter"], asked=False)
    result = run(monkeypatch, Server([]), ["--all"])
    assert result.exit_code == 130
    # Refusing starts in OfflineConnection.interrupted, before the base class's stopping.
    assert seen == {"refusing": True, "served": 403}


@pytest.mark.parametrize("saved", [False, True])
@pytest.mark.parametrize("writing", [True, False])
def test_the_canvas_stays_held_while_a_writer_is_still_going(
    folder: Path, monkeypatch, offline_page: Path, writing: bool, saved: bool
):
    """Examples, measures and pairs write files; letting the canvas go under them would let a
    second crosswalk open it mid-write. A canvas opened from the list is held like a new one."""
    if saved:
        open_then_stop(monkeypatch, [])
        pressing(monkeypatch, ["down", "enter"], asked=False)
        run(monkeypatch, Server([]), ["--all"])

        def browser(url: str) -> bool:
            raise KeyboardInterrupt

        monkeypatch.setattr(cli.webbrowser, "open", browser)
    else:
        open_then_stop(monkeypatch, [])
    monkeypatch.setattr(cli.ExamplesWorker, "busy", property(lambda self: writing))

    def second_ctrl_c(self, timeout=None) -> None:
        # A writer that is going keeps the wait going until the second Ctrl+C ends it.
        if writing:
            raise KeyboardInterrupt

    monkeypatch.setattr(cli.ExamplesWorker, "join", second_ctrl_c)
    held: list = []
    real_settled = cli.OfflineConnection.settled

    def settled(self) -> bool:
        held.append(self.canvas)
        return real_settled(self)

    monkeypatch.setattr(cli.OfflineConnection, "settled", settled)
    # Offline, then Enter on the canvas list to open the saved one.
    pressing(monkeypatch, ["down", "enter", *(["enter"] if saved else [])], asked=False)
    result = run(monkeypatch, Server([]), ["--all"])
    assert result.exit_code == 130, result.output
    [canvas] = held
    try:
        assert in_use(canvas.path) is writing
    finally:
        canvas.release(even_if_kept=True)


def test_a_second_ctrl_c_skips_every_remaining_writer_wait(
    folder: Path, monkeypatch, offline_page: Path
):
    open_then_stop(monkeypatch, [])
    monkeypatch.setattr(cli.Connection, "interrupted", lambda self: True)

    def refuse_to_wait(self, timeout=None) -> None:
        raise AssertionError("A writer was waited for after the second Ctrl+C.")

    # Every writer is going, so only the early return keeps the wait from starting.
    for name in ("MeasureWorker", "ExamplesWorker", "PairsWorker"):
        monkeypatch.setattr(getattr(cli, name), "busy", property(lambda self: True))
        monkeypatch.setattr(getattr(cli, name), "join", refuse_to_wait)
    held: list = []
    real_settled = cli.OfflineConnection.settled

    def settled(self) -> bool:
        held.append(self.canvas)
        return real_settled(self)

    monkeypatch.setattr(cli.OfflineConnection, "settled", settled)
    pressing(monkeypatch, ["down", "enter"], asked=False)
    try:
        result = run(monkeypatch, Server([]), ["--all"])
        assert result.exit_code == 130, result.output
        # Held writers keep the canvas locked until the process ends, as in the real command.
        [canvas] = held
        assert in_use(canvas.path) is True
    finally:
        for canvas in held:
            canvas.release(even_if_kept=True)


def test_an_interactive_show_asks_for_the_mode_and_offline_prints_no_scan(
    folder: Path, monkeypatch
):
    pressing(monkeypatch, ["down", "enter"], asked=False)

    def scanned(*args, **kwargs):
        raise AssertionError("the folder was scanned")

    monkeypatch.setattr(cli, "_scan_folder", scanned)
    result = CliRunner().invoke(cli.app, ["--show"])
    assert result.exit_code == 0, result.output
    assert "nothing to show" in " ".join(result.output.split())
    assert "{" not in result.output


def test_a_piped_show_still_prints_the_scan_without_asking(folder: Path, monkeypatch):
    result = CliRunner().invoke(cli.app, ["--show"])
    assert result.exit_code == 0, result.output
    body = json.loads(result.output[result.output.index("{") :])
    assert len(body["datasets"]) == 3


def _ctrl_c_is_seen_by(code: str) -> bool:
    """Run `code` in a terminal, press Ctrl+C once it prints ready, and say whether it stopped."""
    import contextlib
    import os
    import pty
    import select
    import sys
    import time

    pid, descriptor = pty.fork()
    if pid == 0:
        os.execv(sys.executable, [sys.executable, "-c", code])
    seen = b""

    def read_until(word: bytes, seconds: float) -> None:
        nonlocal seen
        end = time.monotonic() + seconds
        while word not in seen and time.monotonic() < end:
            if select.select([descriptor], [], [], 0.1)[0]:
                try:
                    seen += os.read(descriptor, 4096)
                except OSError:
                    return

    try:
        read_until(b"ready", 30)
        time.sleep(0.5)
        os.write(descriptor, b"\x03")
        read_until(b"stopped", 5)
    finally:
        with contextlib.suppress(ProcessLookupError):
            os.kill(pid, 9)
        os.waitpid(pid, 0)
    return b"stopped" in seen


def test_ctrl_c_stops_a_question_waiting_for_a_key_even_with_polars_loaded():
    """Ctrl+C at the Online or Offline question must stop the command at once.

    Once polars is imported, a Ctrl+C sent while the main thread waits in read is not
    seen until another key arrives; the command loads polars before it asks.
    """
    assert _ctrl_c_is_seen_by(
        "import polars\n"
        "from crosswalk_cli import picker\n"
        "print('ready', flush=True)\n"
        "try:\n"
        "    for key in picker.terminal_keys():\n"
        "        pass\n"
        "except KeyboardInterrupt:\n"
        "    print('stopped', flush=True)\n"
    )


def test_ctrl_c_stops_the_offline_wait_even_with_polars_loaded():
    """Ctrl+C must end Offline mode's wait; the command loads polars before it serves."""
    assert _ctrl_c_is_seen_by(
        "import polars\n"
        "from crosswalk_cli.app import OfflineConnection\n"
        "print('ready', flush=True)\n"
        "try:\n"
        "    OfflineConnection.wait(None)\n"
        "except KeyboardInterrupt:\n"
        "    print('stopped', flush=True)\n"
    )
