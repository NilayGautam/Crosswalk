"""The command as a person runs it: in a folder, against a server that stands in for Crosswalk."""

from __future__ import annotations

import functools
import json
import re
import threading
import webbrowser
from collections.abc import Callable, Iterator
from datetime import datetime
from pathlib import Path

import httpx
import pytest
from crosswalk_runtime.ai import Answer
from typer.testing import CliRunner

from crosswalk_cli import app as cli
from crosswalk_cli import runs, store
from crosswalk_cli.api import ApiError, Client
from crosswalk_cli.datasets import LEFT_OUT, Header, find_files, read_cards, scan
from crosswalk_cli.workspace import CanvasFolder, Workspace, in_use, read_canvas
from sockets import dial_through

SERVER = "http://crosswalk.test"
DEVICE_URL = f"{SERVER}/device?user_code=ABCD1234"


def canvas_url(session: str = "s1") -> str:
    return f"{SERVER}/canvas/?session={session}"


READY = ("ready", "")
STOP = ("command", json.dumps({"type": "stop", "reason": "Testing is over."}))
NOW = "2026-11-28T10:00:00.000Z"


def empty_plan() -> dict:
    return {"version": 2, "cards": [], "links": [], "outputs": [], "marks": []}


def cards_in(folder: Path) -> list[dict]:
    """The cards the command sends for the folder as it is now."""
    found = find_files(folder)
    return [item.to_json() for _file, outcome in scan(folder, found.files) for item in outcome]


def new_canvas(folder: Path, name: str = "Survey panel", cards: list[dict] | None = None) -> dict:
    """A canvas as the browser makes it from the folder's cards."""
    return {
        "schemaVersion": 2,
        "name": name,
        "createdAt": NOW,
        "updatedAt": NOW,
        "datasets": [
            {
                **card,
                "id": f"d{index}",
                "x": 0,
                "y": 360 * index,
                "confidential": False,
                "updatedAt": NOW,
            }
            for index, card in enumerate(cards_in(folder) if cards is None else cards, start=1)
        ],
        "plan": empty_plan(),
        "revision": 0,
        "chat": [],
        "templateRequests": [],
        "cardPositions": {},
    }


def saved_canvas(folder: Path, name: str = "Survey panel", cards: list[dict] | None = None) -> Path:
    """Saves a canvas in the folder as an earlier start of the command did, and gives its folder."""
    made = Workspace(folder).create(new_canvas(folder, name, cards))
    made.release()
    return made.path


def change(change_id: str, body: dict) -> tuple[str, str]:
    return ("command", json.dumps({"type": "change", "changeId": change_id, "change": body}))


def stream(*events: tuple[str, str], then: Exception | None = None) -> httpx.Response:
    """A commands stream that sends these events and ends, or fails with `then`."""

    def chunks() -> Iterator[bytes]:
        for name, data in events:
            yield f"event: {name}\ndata: {data}\n\n".encode()
        if then is not None:
            raise then

    return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=chunks())


RUN_STATES = {"estimating", "estimated", "running", "succeeded", "failed"}


def utf16(text: str) -> int:
    """How the server counts the length of text: in UTF-16 code units, as JavaScript does."""
    return len(text.encode("utf-16-le")) // 2


PROGRESS_COUNTS = {"stepsDone", "stepsTotal", "cachedSteps", "rows", "outputBytes"}
PROGRESS_TIMES = {"seconds", "secondsLeft"}


def progress_problem(progress: object) -> str | None:
    """What the server's runProgressSchema refuses: anything but counts and times."""
    if progress is None:
        return None
    if not isinstance(progress, dict) or set(progress) != PROGRESS_COUNTS | PROGRESS_TIMES:
        return "A report's progress has the wrong fields."
    for name, value in progress.items():
        if value is None and name in ("rows", "outputBytes", "secondsLeft"):
            continue
        whole = isinstance(value, int) and not isinstance(value, bool)
        number = whole or isinstance(value, float)
        if not (whole if name in PROGRESS_COUNTS else number) or value < 0:
            return f"A report's progress has {name} that is not a count or a time."
    return None


def report_problem(body: object) -> str | None:
    """What the server's reportBodySchema (packages/contract/src/folder.ts) refuses, or None."""
    fields = {"runId", "state", "step", "result", "error"}
    if not isinstance(body, dict) or set(body) - {"progress"} != fields:
        return "A report has the wrong fields."
    problem = progress_problem(body.get("progress"))
    if problem is not None:
        return problem
    if not isinstance(body["runId"], str) or body["state"] not in RUN_STATES:
        return "A report names no run or an unknown state."
    if not isinstance(body["step"], str) or utf16(body["step"]) > 200:
        return "A report's step is over 200 characters."
    error = body["error"]
    if error is not None and (not isinstance(error, str) or utf16(error) > 2000):
        return "A report's error is over 2000 characters."
    if body["result"] is not None and not isinstance(body["result"], dict):
        return "A report's result is not an object."
    if body["result"] is not None:
        return result_problem(body["result"])
    return None


def result_problem(result: dict) -> str | None:
    """What the server's runResultSchema (packages/contract/src/folder.ts) refuses, or None."""
    if len(result["files"]) > 100 or len(result["bringOvers"]) > 2000:
        return "A result has too many files or Bring overs."
    if len(result.get("decisions", [])) > 2000:
        return "A result has too many name match decisions."
    if len(result["rowsAfter"]) > 5000:
        return "A result has too many steps that remove rows."
    for item in result["files"]:
        if utf16(item["fileName"]) > 200 or utf16(item["format"]) > 10:
            return "A result's file name or format is too long."
        if item["path"] is not None and utf16(item["path"]) > 1000:
            return "A result's file path is too long."
    if result["folder"] is not None and utf16(result["folder"]) > 1000:
        return "A result's folder is too long."
    return None


class Server:
    """Stands in for the Crosswalk server and records what it was sent.

    `streams` is what each request for the commands stream gets, in turn: a
    response, an exception to raise, or nothing more once it runs out. A
    report the real server would refuse is answered 400, as it would be, and
    a report in one of `failing_states` is answered 503.

    A report of the step `hold_step` is held, which holds the run that sent
    it, until `release` is set or a report says a run failed; `held` is set
    as it is held. `hold_step` is a step's name, or a test of one.

    `upgrade` gives the canvas the server converted for a session opened
    with a canvas, as the real server does with one saved before Canvas
    tools. Each answer to a measure, to examples or to sample pairs is kept
    in `measured`. An answer to a change in `lose_answers` is lost on the
    way, answered 503.
    """

    def __init__(
        self,
        streams: list[httpx.Response | Exception],
        failing_states: frozenset[str] = frozenset(),
    ) -> None:
        self.streams = streams
        self.failing_states = failing_states
        # Fail a report in failing_states only the first time, as a server that restarted does.
        self.fail_once = False
        self.answers: list[tuple[str, str, dict]] = []
        self.refused: list[dict] = []
        self.valid_tokens = {"good-token"}
        self.issued = 0
        self.scans: list[dict] = []
        self.reports: list[tuple[str, dict]] = []
        self.commands_asked: list[str] = []
        self.gone: set[str] = set()
        self.hold_step: str | Callable[[str], bool] | None = None
        self.upgrade: Callable[[dict], dict | None] = lambda _canvas: None
        self.measured: list[tuple[str, str, dict]] = []
        self.lose_answers: set[str] = set()
        self.held = threading.Event()
        self.release = threading.Event()

    def __call__(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/api/auth/device/code":
            return httpx.Response(
                200,
                json={
                    "device_code": "device-1",
                    "user_code": "ABCD1234",
                    "verification_uri": f"{SERVER}/device",
                    "verification_uri_complete": DEVICE_URL,
                    "expires_in": 600,
                    "interval": 0,
                },
            )
        if path == "/api/auth/device/token":
            self.issued += 1
            token = f"linked-token-{self.issued}"
            self.valid_tokens.add(token)
            return httpx.Response(200, json={"access_token": token})
        token = request.headers.get("authorization", "").removeprefix("Bearer ")
        if token not in self.valid_tokens:
            return httpx.Response(401, json={"error": "You are not signed in."})
        if path == "/api/me":
            return httpx.Response(200, json={"email": "ada@example.com"})
        if path == "/api/sessions" and request.method == "POST":
            body = json.loads(request.content)
            self.scans.append(body)
            # A session opened again keeps its id, as the real server gives it back.
            session = body.get("sessionId") or f"s{len(self.scans)}"
            if body.get("sessionId"):
                self.gone.discard(session)
            canvas = body.get("canvas")
            known = {dataset["key"] for dataset in canvas["datasets"]} if canvas else set()
            needs = (
                canvas is None
                or bool(body.get("changedKeys") or body.get("missingKeys"))
                or any(card["key"] not in known for card in body.get("datasets", []))
            )
            return httpx.Response(
                201,
                json={
                    "sessionId": session,
                    "url": canvas_url(session),
                    "needsApproval": needs,
                    "upgraded": None if canvas is None else self.upgrade(canvas),
                },
            )
        measured = re.fullmatch(r"/api/sessions/(\w+)/(measures|examples|pairs)/([\w-]+)", path)
        if measured is not None:
            session, _kind, measure_id = measured.groups()
            self.measured.append((session, measure_id, json.loads(request.content)))
            return httpx.Response(200, json={"ok": True})
        match = re.fullmatch(r"/api/sessions/(\w+)/(commands|reports|changes/\w+)", path)
        if match is not None:
            session, kind = match.groups()
            if session in self.gone:
                return httpx.Response(404, json={"error": "This canvas is not open."})
            if kind.startswith("changes/"):
                if kind.removeprefix("changes/") in self.lose_answers:
                    return httpx.Response(503, json={"error": "Crosswalk is restarting."})
                self.answers.append(
                    (session, kind.removeprefix("changes/"), json.loads(request.content))
                )
                return httpx.Response(200, json={"ok": True})
            if kind == "reports":
                body = json.loads(request.content)
                problem = report_problem(body)
                if problem is not None:
                    self.refused.append(body)
                    return httpx.Response(400, json={"error": problem})
                if body["state"] in self.failing_states:
                    if self.fail_once:
                        self.failing_states = frozenset()
                    return httpx.Response(503, json={"error": "Crosswalk is restarting."})
                self.reports.append((session, body))
                if body["state"] == "failed":
                    self.release.set()
                if self.holds(body["step"]) and not self.held.is_set():
                    self.held.set()
                    assert self.release.wait(10), "The held run was never let go."
                return httpx.Response(200, json={"ok": True})
            self.commands_asked.append(session)
            if not self.streams:
                raise AssertionError("The command asked for more streams than the test gave.")
            answer = self.streams.pop(0)
            if isinstance(answer, Exception):
                raise answer
            return answer
        return httpx.Response(404, json={"error": "Not found."})

    def holds(self, step: str) -> bool:
        hold = self.hold_step
        return hold(step) if callable(hold) else step == hold


def working(step: str) -> bool:
    """A step of the plan's own work: not reading a file, writing one, or the made-up rows."""
    return step != "" and not step.startswith(("Reading ", "Writing ", "Checking "))


@pytest.fixture
def folder(tmp_path: Path, monkeypatch) -> Path:
    """A folder to run the command in, on a computer whose token is kept in a file."""
    here = tmp_path / "survey data"
    here.mkdir()
    monkeypatch.chdir(here)
    monkeypatch.setenv("COLUMNS", "200")
    monkeypatch.setenv("CROSSWALK_TOKEN_FILE", str(tmp_path / "tokens.json"))
    monkeypatch.setenv("CROSSWALK_SERVER", SERVER)
    return here


@pytest.fixture
def opened(monkeypatch) -> list[str]:
    """Every page the command opened in the browser."""
    pages: list[str] = []
    monkeypatch.setattr(webbrowser, "open", lambda url: pages.append(url) or True)
    return pages


@pytest.fixture
def sleeps(monkeypatch) -> list[float]:
    """Every wait the command made, without waiting."""
    waits: list[float] = []
    monkeypatch.setattr(cli.time, "sleep", waits.append)
    return waits


def link() -> None:
    store.save_token(SERVER, "good-token")


def run(monkeypatch, server: Server, arguments: list[str] | None = None):
    def client(address: str, token: str | None = None) -> Client:
        assert address == SERVER
        return Client(address, token, httpx.MockTransport(server), dial_through(server))

    monkeypatch.setattr(cli, "_client", client)
    # No input is given, so a question in the terminal would end the command with an error.
    return CliRunner().invoke(cli.app, arguments or [])


def write_csv(path: Path, header: str = "a,b") -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"{header}\n1,2\n", encoding="utf-8")


def test_a_first_start_links_the_computer_then_opens_the_approval_page(
    folder: Path, monkeypatch, opened: list[str], sleeps: list[float]
):
    write_csv(folder / "firms.csv")
    made = new_canvas(folder, "Survey panel")
    server = Server([stream(READY, change("c1", {"kind": "create", "canvas": made}), STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    assert opened == [DEVICE_URL, canvas_url()]
    assert store.load_token(SERVER) == "linked-token-1"
    lines = result.output.splitlines()
    assert "Starting the first canvas here." in lines
    assert f"Confirm the code ABCD-1234 in the browser to link it: {DEVICE_URL}" in lines
    assert "Linked to ada@example.com." in lines
    assert f"Name the canvas and send the datasets in the browser: {canvas_url()}" in lines
    assert "Connected. Keep this running, and press Ctrl+C to stop." in lines
    assert "Saved the canvas Survey panel in crosswalk/survey-panel." in lines
    assert lines[-1] == "Stopped. Testing is over."
    assert sleeps == []

    [sent] = server.scans
    assert sent["folderName"] == "survey data"
    assert sent["canvas"] is None
    assert sent["takenNames"] == []
    assert [card["key"] for card in sent["datasets"]] == ["firms.csv"]
    assert sent["notRead"] == []
    # The canvas is saved in the data folder, and only then is the change confirmed.
    [(session, change_id, answer)] = server.answers
    assert (session, change_id, answer) == (
        "s1",
        "c1",
        {"ok": True, "revision": 0, "updatedAt": NOW},
    )
    saved = read_canvas(folder / "crosswalk" / "survey-panel")
    assert saved == made
    # The command let go of the canvas it made once it stopped.
    assert not (folder / "crosswalk" / "survey-panel" / "canvas.lock").exists()
    assert Workspace(folder).is_ours()
    assert len(Workspace(folder).token_key()) == 32


def test_a_damaged_token_file_is_read_as_no_token_and_the_computer_links_again(
    folder: Path, monkeypatch, opened: list[str], tmp_path: Path
):
    tokens = tmp_path / "tokens.json"
    # As a crash or a full disk leaves it: cut off part way through.
    tokens.write_text('{"http://crosswalk.test": "good-to', encoding="utf-8")
    write_csv(folder / "firms.csv")
    result = run(monkeypatch, Server([stream(READY, STOP)]))
    assert result.exit_code == 0, result.output
    assert opened[0] == DEVICE_URL
    assert json.loads(tokens.read_text(encoding="utf-8")) == {SERVER: "linked-token-1"}
    assert [path.name for path in tmp_path.iterdir() if path.name.startswith("tokens")] == [
        "tokens.json"
    ]


def test_a_computer_with_no_keychain_is_told_what_to_do(
    folder: Path, monkeypatch, opened: list[str], capsys
):
    import keyring
    import keyring.errors

    def no_keychain(*_arguments: str) -> None:
        raise keyring.errors.NoKeyringError("No recommended backend was available.")

    monkeypatch.delenv("CROSSWALK_TOKEN_FILE")
    monkeypatch.setattr(keyring, "get_password", no_keychain)
    monkeypatch.setattr("sys.argv", ["crosswalk"])
    write_csv(folder / "firms.csv")
    with pytest.raises(SystemExit) as stopped:
        cli.main()
    assert stopped.value.code == 1
    said = capsys.readouterr().err
    assert "Traceback" not in said
    assert "no keychain" in said
    assert "CROSSWALK_TOKEN_FILE" in said


def test_no_browser_prints_the_pages_and_opens_none(folder: Path, monkeypatch, opened: list[str]):
    write_csv(folder / "firms.csv")
    result = run(monkeypatch, Server([stream(READY, STOP)]), ["--no-browser"])
    assert result.exit_code == 0, result.output
    assert opened == []
    assert DEVICE_URL in result.output
    assert canvas_url() in result.output


def test_an_address_is_never_broken_across_lines(folder: Path, monkeypatch, opened: list[str]):
    monkeypatch.setenv("COLUMNS", "30")
    result = run(monkeypatch, Server([stream(READY, STOP)]))
    assert result.exit_code == 0, result.output
    assert any(line.endswith(f": {DEVICE_URL}") for line in result.output.splitlines())


def test_a_resumed_canvas_whose_files_are_unchanged_opens_on_the_canvas(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    write_csv(folder / "firms.csv")
    saved_canvas(folder, "Survey panel")
    server = Server([stream(READY, STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    assert opened == [canvas_url()]
    assert "Opening the canvas Survey panel." in result.output
    assert f"The canvas is open in the browser: {canvas_url()}" in result.output
    [sent] = server.scans
    assert sent["canvas"]["name"] == "Survey panel"
    assert (sent["changedKeys"], sent["missingKeys"]) == ([], [])


def test_without_a_terminal_the_most_recent_canvas_is_resumed(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    write_csv(folder / "firms.csv")
    older = saved_canvas(folder, "Older")
    newer = saved_canvas(folder, "Newer")
    canvas = read_canvas(older)
    (older / "canvas.json").write_text(
        json.dumps({**canvas, "updatedAt": "2026-11-27T10:00:00.000Z"}), encoding="utf-8"
    )
    later = read_canvas(newer)
    (newer / "canvas.json").write_text(
        json.dumps({**later, "updatedAt": "2026-11-28T11:00:00.000Z"}), encoding="utf-8"
    )
    server = Server([stream(READY, STOP)])
    assert run(monkeypatch, server).exit_code == 0
    [sent] = server.scans
    assert sent["canvas"]["name"] == "Newer"
    assert sent["takenNames"] == ["Older"]


def test_new_starts_a_new_canvas_and_names_the_ones_taken(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    write_csv(folder / "firms.csv")
    saved_canvas(folder, "Survey panel")
    server = Server([stream(READY, STOP)])
    result = run(monkeypatch, server, ["--new"])
    assert result.exit_code == 0, result.output
    assert "Starting a new canvas." in result.output
    [sent] = server.scans
    assert sent["canvas"] is None
    assert sent["takenNames"] == ["Survey panel"]


def test_a_canvas_open_in_another_command_is_refused_in_plain_words(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    write_csv(folder / "firms.csv")
    path = saved_canvas(folder, "Survey panel")
    held = CanvasFolder.open(path)
    try:
        result = run(monkeypatch, Server([]))
    finally:
        held.release()
    # main() prints an ApiError's sentence alone, with no traceback.
    assert isinstance(result.exception, ApiError)
    assert "This canvas is open in another crosswalk command." in str(result.exception)
    assert not in_use(path)


def test_a_crosswalk_folder_that_is_not_crosswalks_stops_the_command(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    write_csv(folder / "crosswalk" / "mine.csv")
    result = run(monkeypatch, Server([]))
    assert isinstance(result.exception, ApiError)
    assert "rename yours, then run crosswalk again" in str(result.exception)
    assert sorted(path.name for path in (folder / "crosswalk").iterdir()) == ["mine.csv"]


def test_everything_left_out_is_listed_with_its_reason(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    outside = folder.parent / "outside"
    write_csv(outside / "far.csv")
    write_csv(folder / "firms.csv")
    (folder / "notes.txt").write_text("not a dataset", encoding="utf-8")
    (folder / "README").write_text("no extension", encoding="utf-8")
    (folder / ".DS_Store").write_text("hidden files are listed too", encoding="utf-8")
    (folder / "raw.csv").write_text(
        "001001,Northwind,2019\n001002,Contoso,2020\n", encoding="utf-8"
    )
    (folder / "broken.parquet").write_text("this is not parquet", encoding="utf-8")
    # The server takes column names of at most 500 characters.
    write_csv(folder / "prose.csv", header=f"{'x' * 501},b")
    (folder / "utf16.csv").write_bytes("a,b\n1,2\n".encode("utf-16-le"))
    write_csv(folder / "node_modules" / "inner.csv")
    write_csv(folder / ".cache" / "inner.csv")
    (folder / "linked.csv").symlink_to(outside / "far.csv")
    (folder / "linked").symlink_to(outside, target_is_directory=True)

    server = Server([stream(READY, STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    [scan] = server.scans
    assert [card["key"] for card in scan["datasets"]] == ["firms.csv"]
    assert [(item["path"], item["reason"]) for item in scan["notRead"]] == [
        (".DS_Store", "hidden"),
        (".cache", "folder"),
        ("README", "format"),
        ("linked", "link"),
        ("linked.csv", "link"),
        ("node_modules", "folder"),
        ("notes.txt", "format"),
        ("broken.parquet", "unreadable"),
        ("raw.csv", "header"),
        ("prose.csv", "limits"),
        ("utf16.csv", "limits"),
    ]
    details = {item["path"]: item["detail"] for item in scan["notRead"]}
    assert details["notes.txt"] == "Crosswalk does not read .txt files."
    assert details["broken.parquet"] == "It could not be opened as a Parquet file."
    assert "--follow-links" in details["linked"]
    assert "UTF-16" in details["utf16.csv"]

    # Nothing the server is told quotes a cell, but this machine may see the first row.
    sent = json.dumps(server.scans)
    assert "Northwind" not in sent
    assert "001001" not in sent
    assert "Not read: raw.csv. Its first row looks like data" in result.output
    assert "These names look like values: 001001, 2019." in result.output


def test_links_are_read_when_asked(folder: Path, monkeypatch, opened: list[str]):
    link()
    write_csv(folder / ".archive" / "old.csv")
    (folder / "archive").symlink_to(folder / ".archive", target_is_directory=True)
    outside = folder.parent / "outside"
    write_csv(outside / "far.csv")
    (folder / "linked").symlink_to(outside, target_is_directory=True)
    server = Server([stream(READY, STOP)])
    result = run(monkeypatch, server, ["--follow-links"])
    assert result.exit_code == 0, result.output
    assert [card["key"] for card in server.scans[0]["datasets"]] == ["archive/old.csv"]
    assert [(item["path"], item["reason"]) for item in server.scans[0]["notRead"]] == [
        (".archive", "folder"),
        ("linked", "link"),
    ]
    assert "Not read: linked. It is a link to a folder outside this folder" in result.output


def test_show_prints_what_would_be_sent_and_contacts_nobody(folder: Path, monkeypatch, capsys):
    write_csv(folder / "firms.csv", "firm_id,firm_name")
    (folder / "notes.txt").write_text("hello", encoding="utf-8")

    def refuse(_address: str, _token: str | None = None) -> Client:
        raise AssertionError("--show must not reach the server.")

    monkeypatch.setattr(cli, "_client", refuse)
    with pytest.raises(SystemExit) as stopped:
        monkeypatch.setattr("sys.argv", ["crosswalk", "--show"])
        cli.app()
    assert stopped.value.code == 0
    body = json.loads(capsys.readouterr().out)
    assert set(body) == {
        "sessionId",
        "folderName",
        "takenNames",
        "datasets",
        "notRead",
        "canvas",
        "changedKeys",
        "missingKeys",
        "incompleteRun",
        "run",
    }
    assert (body["sessionId"], body["canvas"], body["incompleteRun"], body["run"]) == (
        None,
        None,
        None,
        None,
    )
    # Nothing is written in the folder either.
    assert not (folder / "crosswalk").exists()
    assert [column["name"] for column in body["datasets"][0]["columns"]] == [
        "firm_id",
        "firm_name",
    ]
    assert body["notRead"] == [
        {"path": "notes.txt", "reason": "format", "detail": "Crosswalk does not read .txt files."}
    ]


def test_a_dropped_stream_is_reconnected_with_a_growing_wait(
    folder: Path, monkeypatch, opened: list[str], sleeps: list[float]
):
    link()
    server = Server(
        [
            stream(READY, then=httpx.ReadError("the network went away")),
            httpx.ConnectError("refused"),
            httpx.Response(503, json={"error": "The server is restarting."}),
            stream(READY, STOP),
        ]
    )
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    assert sleeps == [1, 2, 4]
    assert server.commands_asked == ["s1", "s1", "s1", "s1"]
    assert "The server is restarting." in result.output
    assert "Connected again." in result.output
    assert result.output.splitlines()[-1] == "Stopped. Testing is over."


def test_the_wait_starts_over_once_a_connection_works(
    folder: Path, monkeypatch, opened: list[str], sleeps: list[float]
):
    link()
    server = Server([stream(READY), stream(READY), stream(READY, STOP)])
    assert run(monkeypatch, server).exit_code == 0
    assert sleeps == [1, 1]


def test_an_unlinked_computer_is_linked_again_through_the_browser(
    folder: Path, monkeypatch, opened: list[str]
):
    store.save_token(SERVER, "revoked-token")
    server = Server([stream(READY, STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    assert opened[0] == DEVICE_URL
    assert store.load_token(SERVER) == "linked-token-1"
    assert len(server.scans) == 1


def test_a_token_revoked_while_running_links_again_and_sends_the_scan_again(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    server = Server(
        [httpx.Response(401, json={"error": "You are not signed in."}), stream(READY, STOP)]
    )
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    # The tab is open already, so the session opened again is not opened in another.
    assert opened == [canvas_url(), DEVICE_URL]
    assert server.commands_asked == ["s1", "s1"]
    assert server.scans[1]["sessionId"] == "s1"
    assert store.load_token(SERVER) == "linked-token-1"


def test_a_scan_the_server_dropped_is_sent_again(
    folder: Path, monkeypatch, opened: list[str], sleeps: list[float]
):
    link()
    server = Server([stream(READY, STOP)])
    server.gone.add("s1")
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    assert len(server.scans) == 2
    # It asks for its old session back, so an open tab finds the canvas again.
    assert server.scans[1]["sessionId"] == "s1"
    assert server.commands_asked == ["s1"]
    assert sleeps == [1]


CASES_CSV = "case_id,gvkey\nA-1,001004\nA-2,001004\nA-3,\n"
CASES = {
    "datasetId": "d1",
    "key": "cases.csv",
    "path": "cases.csv",
    "sheet": None,
    "format": "csv",
    "name": "cases.csv",
    "columns": [
        {
            "name": "case_id",
            "type": "text",
            "nullRate": 0,
            "distinctCount": 3,
            "uniqueRate": 1,
            "shape": "text, 3 characters, pattern A-9",
        },
        {
            "name": "gvkey",
            "type": "text",
            "nullRate": 0.33,
            "distinctCount": 1,
            "uniqueRate": 0.5,
            "shape": "6 digits, some with leading zeros",
        },
    ],
}


def plan_keeping(rule: str | None = None) -> dict:
    """A plan with one file of the cases' ids, keeping the rows where `rule` holds."""
    by = {"status": "confirmed", "createdBy": "user"}
    cards = (
        []
        if rule is None
        else [
            {
                **by,
                "id": "d1",
                "name": None,
                "origin": {"kind": "dataset", "datasetId": "d1"},
                "steps": [
                    {
                        **by,
                        "id": "k1",
                        "tool": "keep",
                        "rule": {"kind": "where", "expression": rule},
                    }
                ],
            }
        ]
    )
    return {
        "version": 2,
        "cards": cards,
        "links": [],
        "marks": [],
        "outputs": [
            {
                **by,
                "id": "f1",
                "fileName": "cases_out",
                "format": "csv",
                "cardId": "d1",
                "columns": [{**by, "id": "o1", "columnId": "case_id", "name": "case"}],
                "order": [],
            }
        ],
    }


def written(result: dict) -> Path:
    """The first file a run wrote, relative to the data folder."""
    return Path(result["files"][0]["path"])


def test_an_estimate_reads_the_files_and_reports_counts(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    (folder / "cases.csv").write_text(CASES_CSV, encoding="utf-8")
    saved_canvas(folder)
    command = {
        "type": "estimate",
        "runId": "run-7",
        "plan": plan_keeping("not isblank([gvkey])"),
        "datasets": [CASES],
    }
    server = Server([stream(READY, ("command", json.dumps(command)), STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    states = [body["state"] for _, body in server.reports]
    assert states[-1] == "estimated", server.reports
    final = server.reports[-1][1]
    assert [(item["rows"], item["path"]) for item in final["result"]["files"]] == [(2, None)]
    assert final["result"]["rowsAfter"] == [{"stepId": "k1", "cardId": "d1", "rows": 2}]
    assert final["result"]["folder"] is None
    # Nothing is written but the cache of its steps.
    canvas = folder / "crosswalk" / "survey-panel"
    # The lock is let go when the command stops.
    assert sorted(path.name for path in canvas.iterdir()) == ["canvas.json", "estimate-cache"]


def test_a_run_writes_the_output_folder(folder: Path, monkeypatch, opened: list[str]):
    link()
    (folder / "cases.csv").write_text(CASES_CSV, encoding="utf-8")
    saved_canvas(folder)
    command = {
        "type": "run",
        "resume": None,
        "runId": "run-8",
        "plan": plan_keeping(),
        "datasets": [CASES],
    }
    server = Server([stream(READY, ("command", json.dumps(command)), STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    final = server.reports[-1][1]
    assert final["state"] == "succeeded", server.reports
    output = folder / written(final["result"])
    assert output.read_text(encoding="utf-8").splitlines() == ["case", "A-1", "A-2", "A-3"]
    assert f"Wrote {written(final['result']).as_posix()}" in result.output
    assert {path.name for path in output.parent.iterdir()} == {
        "cases_out.csv",
        "script.py",
        "run.json",
        "log.txt",
    }
    assert (folder / "cases.csv").read_text(encoding="utf-8") == CASES_CSV


FIRMS_CSV = "gvkey,name\n001004,Northwind Traders\n001004,Northwind East\n"
FIRMS = {
    "datasetId": "d2",
    "key": "firms.csv",
    "path": "firms.csv",
    "sheet": None,
    "format": "csv",
    "name": "firms.csv",
    "columns": [
        {
            "name": "gvkey",
            "type": "text",
            "nullRate": 0,
            "distinctCount": 1,
            "uniqueRate": 0.5,
            "shape": "6 digits, some with leading zeros",
        },
        {
            "name": "name",
            "type": "text",
            "nullRate": 0,
            "distinctCount": 2,
            "uniqueRate": 1,
            "shape": "text, 14 to 17 characters",
        },
    ],
}


def test_a_failed_run_reports_plain_words_and_never_a_cell(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    # The first case holds two ids in one cell but only one key, so splitting them cannot align.
    (folder / "cases.csv").write_text('case_id,gvkey\n"A-1\nA-2",001004\nA-3,\n', encoding="utf-8")
    saved_canvas(folder)
    by = {"status": "confirmed", "createdBy": "user"}
    plan = plan_keeping()
    plan["cards"] = [
        {
            **by,
            "id": "split",
            "name": "one row per case",
            "origin": {
                "kind": "split",
                "from": {"cardId": "d1", "afterStep": None},
                "column": "case_id",
                "alongWith": ["gvkey"],
                "separator": "\n",
            },
            "steps": [],
        }
    ]
    plan["outputs"][0]["cardId"] = "split"
    command = {"type": "run", "resume": None, "runId": "run-9", "plan": plan, "datasets": [CASES]}
    server = Server([stream(READY, ("command", json.dumps(command)), STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    final = server.reports[-1][1]
    assert final["state"] == "failed"
    assert final["error"]
    sent = json.dumps([body for _, body in server.reports])
    for value in ("A-1", "A-2", "001004"):
        assert value not in sent


def fake_runtime(monkeypatch, problems: list[str]) -> None:
    """The runtime, stood in for: every plan has these problems on made-up rows."""
    monkeypatch.setattr(runs, "synthetic_check", lambda plan, cards: problems)


def test_a_plan_with_many_problems_is_reported_within_the_servers_limits(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    saved_canvas(folder)
    fake_runtime(
        monkeypatch,
        [
            f"The file a file whose column went away when the files changed {number} has a "
            "column that cases.csv no longer has."
            for number in range(30)
        ],
    )
    command = {
        "type": "run",
        "resume": None,
        "runId": "run-10",
        "plan": plan_keeping(),
        "datasets": [CASES],
    }
    server = Server([stream(READY, ("command", json.dumps(command)), STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    assert server.refused == []
    final = server.reports[-1][1]
    assert final["state"] == "failed"
    assert final["error"].startswith("The file a file whose column went away")
    assert len(final["error"]) <= 2000


def test_a_long_error_is_cut_by_how_the_server_counts_characters(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    saved_canvas(folder)
    # Each face takes two UTF-16 units, which is how the server counts a report's error.
    fake_runtime(
        monkeypatch, [f"The file {'\U0001f600' * 60}{number} is wrong." for number in range(30)]
    )
    command = {
        "type": "run",
        "resume": None,
        "runId": "run-12",
        "plan": plan_keeping(),
        "datasets": [CASES],
    }
    server = Server([stream(READY, ("command", json.dumps(command)), STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    assert server.refused == []
    final = server.reports[-1][1]
    assert final["state"] == "failed"
    assert final["error"].startswith("The file \U0001f600")
    assert final["error"].endswith("...")
    assert utf16(final["error"]) <= 2000


def test_a_long_folder_name_is_cut_by_how_the_server_counts_characters():
    name = cli._folder_name(Path("/data") / ("\U0001f600" * 200))
    assert utf16(name) <= 255
    assert name == "\U0001f600" * 126 + "..."


def test_a_report_that_fails_after_the_file_is_written_is_not_turned_into_a_failure(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    (folder / "cases.csv").write_text(CASES_CSV, encoding="utf-8")
    saved_canvas(folder)
    command = {
        "type": "run",
        "resume": None,
        "runId": "run-11",
        "plan": plan_keeping(),
        "datasets": [CASES],
    }
    server = Server(
        [stream(READY, ("command", json.dumps(command)), STOP)],
        failing_states=frozenset({"succeeded"}),
    )
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    states = [body["state"] for _, body in server.reports]
    assert states and set(states) == {"running"}
    assert "Crosswalk could not be told the run finished" in result.output
    assert "Wrote crosswalk/survey-panel/runs/" in result.output
    assert len(list((folder / "crosswalk" / "survey-panel").glob("runs/*/cases_out.csv"))) == 1


def test_a_last_report_that_could_not_be_sent_is_sent_again_once_connected_again(
    folder: Path, monkeypatch, opened: list[str], sleeps: list[float]
):
    link()
    (folder / "cases.csv").write_text(CASES_CSV, encoding="utf-8")
    saved_canvas(folder)
    server = Server([], failing_states=frozenset({"succeeded"}))
    server.fail_once = True

    def finished_then_dropped() -> Iterator[bytes]:
        command = run_command("run-13")[1]
        yield f"event: ready\ndata: \n\nevent: command\ndata: {command}\n\n".encode()
        pause = threading.Event()
        for _ in range(1000):
            if server.failing_states == frozenset():
                break
            pause.wait(0.01)
        raise httpx.ReadError("The connection dropped.")

    server.streams = [
        httpx.Response(
            200, headers={"content-type": "text/event-stream"}, content=finished_then_dropped()
        ),
        stream(READY, STOP),
    ]
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    final = server.reports[-1][1]
    assert (final["runId"], final["state"]) == ("run-13", "succeeded")
    assert written(final["result"]).as_posix().startswith("crosswalk/survey-panel/runs/")


def test_a_session_opened_again_carries_the_last_report_the_server_could_not_take(
    folder: Path, monkeypatch, opened: list[str], sleeps: list[float]
):
    link()
    (folder / "cases.csv").write_text(CASES_CSV, encoding="utf-8")
    saved_canvas(folder)
    server = Server([], failing_states=frozenset({"succeeded"}))
    server.fail_once = True

    def finished_then_forgotten() -> Iterator[bytes]:
        command = run_command("run-14")[1]
        yield f"event: ready\ndata: \n\nevent: command\ndata: {command}\n\n".encode()
        pause = threading.Event()
        for _ in range(1000):
            if server.failing_states == frozenset():
                break
            pause.wait(0.01)
        # The server restarted while it could not take the last report.
        server.gone.add("s1")
        raise httpx.ReadError("The connection dropped.")

    server.streams = [
        httpx.Response(
            200, headers={"content-type": "text/event-stream"}, content=finished_then_forgotten()
        ),
        stream(READY, STOP),
    ]
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    assert len(server.scans) == 2
    carried = server.scans[1]["run"]
    assert (carried["id"], carried["kind"], carried["state"]) == ("run-14", "run", "succeeded")
    assert written(carried["result"]).as_posix().startswith("crosswalk/survey-panel/runs/")


def test_a_command_it_does_not_know_is_named_and_passed_over(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    server = Server([stream(READY, ("command", '{"type": "dance"}'), ("command", "{"), STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    assert result.output.count("does not know") == 1
    assert result.output.count("cannot read") == 1


def test_names_with_brackets_and_colons_are_printed_as_they_are(
    folder: Path, monkeypatch, opened: list[str]
):
    # Square brackets are markup to the library that prints, and :name: is an emoji code.
    link()
    write_csv(folder / "survey[clean] :smile:.csv")
    result = run(monkeypatch, Server([stream(READY, STOP)]))
    assert result.exit_code == 0, result.output
    assert "survey[clean] :smile:.csv" in result.output


def test_a_server_error_with_brackets_is_printed_as_it_is(capsys, monkeypatch):
    def refuse() -> None:
        raise cli.ApiError("columns[/0].name: Too big")

    monkeypatch.setattr(cli, "app", refuse)
    with pytest.raises(SystemExit) as stopped:
        cli.main()
    assert stopped.value.code == 1
    assert "columns[/0].name: Too big" in capsys.readouterr().err


@pytest.mark.parametrize("arguments", [["login"], ["link"], ["status"], ["logout"], ["--yes"]])
def test_the_old_commands_are_gone(folder: Path, monkeypatch, arguments: list[str]):
    server = Server([])
    result = run(monkeypatch, server, arguments)
    assert result.exit_code == 2
    assert server.scans == []


def test_an_explicit_server_wins_over_the_environment(folder: Path, monkeypatch, opened):
    monkeypatch.setenv("CROSSWALK_SERVER", "http://env.test:8787")
    asked: list[str] = []
    server = Server([stream(READY, STOP)])

    def client(address: str, token: str | None = None) -> Client:
        asked.append(address)
        return Client(SERVER, token, httpx.MockTransport(server), dial_through(server))

    store.save_token("http://flag.test:9000", "good-token")
    monkeypatch.setattr(cli, "_client", client)
    assert CliRunner().invoke(cli.app, ["--server", "http://flag.test:9000"]).exit_code == 0
    assert set(asked) == {"http://flag.test:9000"}

    asked.clear()
    store.save_token("http://env.test:8787", "good-token")
    server.streams.append(stream(READY, STOP))
    assert CliRunner().invoke(cli.app, []).exit_code == 0
    assert set(asked) == {"http://env.test:8787"}


def test_ctrl_c_says_the_folder_is_no_longer_connected(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    result = run(monkeypatch, Server([stream(READY, then=KeyboardInterrupt())]))
    assert result.exit_code == 130
    assert "Stopped. The canvas is no longer connected." in result.output


def waiting_stream(
    *events: tuple[str, str], until: threading.Event, then: Exception
) -> httpx.Response:
    """A commands stream that sends these events, waits for `until`, and then fails with `then`."""

    def chunks() -> Iterator[bytes]:
        for name, data in events:
            yield f"event: {name}\ndata: {data}\n\n".encode()
        assert until.wait(10), "What the stream waited for never happened."
        raise then

    return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=chunks())


def run_command(
    run_id: str, plan: dict | None = None, resume: str | None = None
) -> tuple[str, str]:
    body = {
        "type": "run",
        "runId": run_id,
        "plan": plan or plan_keeping(),
        "datasets": [CASES],
        "resume": resume,
    }
    return ("command", json.dumps(body))


def test_a_run_reports_each_step_with_its_progress_in_counts_only(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    (folder / "cases.csv").write_text(CASES_CSV, encoding="utf-8")
    saved_canvas(folder)
    server = Server([stream(READY, run_command("run-20"), STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    assert server.refused == []
    going = [body for _, body in server.reports if body["progress"] is not None]
    steps = [body["step"] for body in going]
    # The file is read first and written last, with the plan's own work between.
    assert steps[0] == "Reading cases.csv"
    assert steps[-1] == "Writing cases_out.csv"
    assert any(working(step) for step in steps[1:-1])
    assert [body["progress"]["stepsDone"] for body in going] == list(range(len(going)))
    assert {body["progress"]["stepsTotal"] for body in going} == {len(going)}
    assert going[-1]["progress"]["rows"] == 3
    assert all(body["state"] == "running" for body in going)
    # Nothing in a report is a cell of the file.
    sent = json.dumps(server.reports)
    assert "A-1" not in sent
    assert "001004" not in sent
    # A terminal that cannot redraw gets a line for each step.
    assert f"Reading cases.csv (step 1 of {len(going)})." in result.output


def test_a_step_named_after_a_long_dataset_name_is_cut_to_the_servers_limit(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    (folder / "cases.csv").write_text(CASES_CSV, encoding="utf-8")
    saved_canvas(folder)
    dataset = {**CASES, "name": f"{'very long name ' * 20}.csv"}
    plan = plan_keeping()
    body = {"type": "estimate", "runId": "run-21", "plan": plan, "datasets": [dataset]}
    server = Server([stream(READY, ("command", json.dumps(body)), STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    assert server.refused == []
    assert server.reports[-1][1]["state"] == "estimated"
    assert any(utf16(body["step"]) == 200 for _, body in server.reports)


def test_ctrl_c_during_a_run_stops_it_tells_the_canvas_and_a_new_start_resumes(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    (folder / "cases.csv").write_text(CASES_CSV, encoding="utf-8")
    saved_canvas(folder)
    server = Server([])
    server.hold_step = working
    server.streams = [
        waiting_stream(READY, run_command("run-30"), until=server.held, then=KeyboardInterrupt())
    ]
    result = run(monkeypatch, server)
    assert result.exit_code == 130
    assert server.scans[0]["incompleteRun"] is None
    assert "Stopping the run before its next step. Press Ctrl+C again" in result.output
    assert "Stopped. The canvas is no longer connected." in result.output
    # The canvas is told the run failed, in these words, and nothing is reported after.
    last = server.reports[-1][1]
    assert (last["runId"], last["state"], last["error"]) == (
        "run-30",
        "failed",
        "Stopped in the terminal.",
    )
    # The run's folder keeps the cache of what it worked out, and says it stopped.
    [left] = (folder / "crosswalk" / "survey-panel" / "runs").glob("2*")
    assert sorted(path.name for path in left.iterdir()) == [
        "cache",
        "log.txt",
        "run.json",
        "script.py",
    ]
    record = json.loads((left / "run.json").read_text("utf-8"))
    assert (record["state"], record["error"]) == ("stopped", "Stopped in the terminal.")

    again = Server([stream(READY, run_command("run-31", resume=left.name), STOP)])
    result = run(monkeypatch, again)
    assert result.exit_code == 0, result.output
    # The new start says the run did not finish, and tells the canvas which run to offer.
    assert f"The run in crosswalk/survey-panel/runs/{left.name} did not finish." in result.output
    assert again.scans[0]["incompleteRun"] == left.name
    final = again.reports[-1][1]
    assert final["state"] == "succeeded"
    output = folder / written(final["result"])
    assert output.parent == left
    assert output.read_text("utf-8").splitlines() == ["case", "A-1", "A-2", "A-3"]
    steps = [body["progress"] for _, body in again.reports if body["progress"] is not None]
    # The step going on when Ctrl+C was pressed finished, so it and the read before it
    # are taken from the cache; only writing is done again.
    assert steps[-1]["cachedSteps"] == steps[-1]["stepsTotal"] - 1
    log = (output.parent / "log.txt").read_text("utf-8")
    assert "Reading cases.csv: reused from the cache." in log
    assert log.count("reused from the cache.") == steps[-1]["stepsTotal"] - 1
    assert not (left / "cache").exists()


def test_a_link_refused_while_running_stops_the_run_so_it_can_resume(
    folder: Path, monkeypatch, opened: list[str], sleeps: list[float]
):
    link()
    (folder / "cases.csv").write_text(CASES_CSV, encoding="utf-8")
    saved_canvas(folder)

    class Refusing(Server):
        def __call__(self, request: httpx.Request) -> httpx.Response:
            if request.url.path == "/api/auth/device/token":
                # The person refuses in the browser, and the held run may go on to its next step.
                self.release.set()
                return httpx.Response(400, json={"error": "access_denied"})
            return super().__call__(request)

    server = Refusing([])
    server.hold_step = working

    def revoked() -> Iterator[bytes]:
        command = run_command("run-34")[1]
        yield f"event: ready\ndata: \n\nevent: command\ndata: {command}\n\n".encode()
        assert server.held.wait(10)
        # The token is revoked while the run is going, so the command must link again.
        server.valid_tokens.clear()
        raise httpx.ReadError("The connection dropped.")

    server.streams = [
        httpx.Response(200, headers={"content-type": "text/event-stream"}, content=revoked())
    ]
    result = run(monkeypatch, server)
    assert result.exit_code == 1
    assert "refused in the browser" in str(result.exception)
    assert opened[-1] == DEVICE_URL
    assert "Stopping the run before its next step." in result.output
    assert "Wrote " not in result.output
    [left] = (folder / "crosswalk" / "survey-panel" / "runs").glob("2*")
    record = json.loads((left / "run.json").read_text("utf-8"))
    assert (record["state"], record["error"]) == ("stopped", "Stopped in the terminal.")
    assert (left / "cache").is_dir()


def test_ctrl_c_while_the_file_is_written_still_stops_the_run(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    (folder / "cases.csv").write_text(CASES_CSV, encoding="utf-8")
    saved_canvas(folder)
    server = Server([])
    server.hold_step = "Writing cases_out.csv"
    server.streams = [
        waiting_stream(READY, run_command("run-33"), until=server.held, then=KeyboardInterrupt())
    ]
    result = run(monkeypatch, server)
    assert result.exit_code == 130
    # The file may finish writing, but the run stays stopped: no success is said or sent.
    assert "Wrote " not in result.output
    assert [body["state"] for _, body in server.reports if body["runId"] == "run-33"][-1] == (
        "failed"
    )
    assert all(body["state"] != "succeeded" for _, body in server.reports)
    [left] = (folder / "crosswalk" / "survey-panel" / "runs").glob("2*")
    record = json.loads((left / "run.json").read_text("utf-8"))
    assert (record["state"], record["error"]) == ("stopped", "Stopped in the terminal.")
    assert "result" not in record
    assert (left / "cache").is_dir()


def test_a_second_ctrl_c_ends_the_command_at_once(folder: Path, monkeypatch, opened: list[str]):
    link()
    (folder / "cases.csv").write_text(CASES_CSV, encoding="utf-8")
    saved_canvas(folder)
    server = Server([])
    server.hold_step = "Reading cases.csv"
    server.streams = [
        waiting_stream(READY, run_command("run-32"), until=server.held, then=KeyboardInterrupt())
    ]
    # The run is held at its first step, so only a second Ctrl+C ends the wait for it.
    monkeypatch.setattr(server, "release", threading.Event())
    presses = iter([KeyboardInterrupt()])

    def join(self, timeout: float | None = None) -> None:
        raise next(presses)

    monkeypatch.setattr(cli.PlanWorker, "join", join)
    try:
        result = run(monkeypatch, server)
        assert result.exit_code == 130
        assert "Stopped. The canvas is no longer connected." in result.output
        assert server.reports[-1][1]["error"] == "Stopped in the terminal."
    finally:
        server.release.set()


def test_a_scan_sent_again_offers_only_a_run_that_can_still_be_resumed(
    folder: Path, monkeypatch, opened: list[str], sleeps: list[float]
):
    link()
    (folder / "cases.csv").write_text(CASES_CSV, encoding="utf-8")
    saved_canvas(folder)
    # A run ended at once: its folder holds its cache and no record of finishing.
    ended = folder / "crosswalk" / "survey-panel" / "runs" / "2026-11-27-140205"
    (ended / "cache").mkdir(parents=True)
    server = Server([])

    def resumed_then_dropped() -> Iterator[bytes]:
        command = run_command("run-41", resume=ended.name)[1]
        yield f"event: ready\ndata: \n\nevent: command\ndata: {command}\n\n".encode()
        pause = threading.Event()
        for _ in range(1000):
            if any(body["state"] == "succeeded" for _, body in server.reports):
                break
            pause.wait(0.01)
        # The server forgets the scan after the resumed run finished, so a new one is opened.
        server.gone.add("s1")
        raise httpx.ReadError("The connection dropped.")

    server.streams = [
        httpx.Response(
            200, headers={"content-type": "text/event-stream"}, content=resumed_then_dropped()
        ),
        stream(READY, STOP),
    ]
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    assert [scan["incompleteRun"] for scan in server.scans] == [ended.name, None]
    assert not (ended / "cache").exists()


def test_reports_follow_the_command_to_the_session_it_reconnects_with(
    folder: Path, monkeypatch, opened: list[str], sleeps: list[float]
):
    link()
    (folder / "cases.csv").write_text(CASES_CSV, encoding="utf-8")
    saved_canvas(folder)
    server = Server([])
    server.hold_step = working

    def dropped() -> Iterator[bytes]:
        command = run_command("run-40")[1]
        yield f"event: ready\ndata: \n\nevent: command\ndata: {command}\n\n".encode()
        assert server.held.wait(10)
        # The server forgets the scan while the run is going, so the command opens a new one.
        server.gone.add("s1")
        raise httpx.ReadError("The connection dropped.")

    def reconnected() -> Iterator[bytes]:
        yield b"event: ready\ndata: \n\n"
        server.release.set()
        yield f"event: command\ndata: {STOP[1]}\n\n".encode()

    server.streams = [
        httpx.Response(200, headers={"content-type": "text/event-stream"}, content=dropped()),
        httpx.Response(200, headers={"content-type": "text/event-stream"}, content=reconnected()),
    ]
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    assert len(server.scans) == 2
    # The run still going is not stopped, so the new scan offers nothing to resume.
    assert server.scans[1]["incompleteRun"] is None
    # The session opened again carries the run going, so a server that forgot it shows it.
    assert server.scans[0]["run"] is None
    carried = server.scans[1]["run"]
    assert (carried["id"], carried["kind"], carried["state"]) == ("run-40", "run", "running")
    assert working(carried["step"])
    assert carried["plan"] == plan_keeping()
    assert datetime.fromisoformat(carried["createdAt"]).tzinfo is not None
    assert "runId" not in carried
    session, final = server.reports[-1]
    # The session opened again keeps its id, so the canvas's tab sees the run finish.
    assert (session, final["runId"], final["state"]) == ("s1", "run-40", "succeeded")


def test_a_scan_sent_again_during_an_estimate_still_offers_the_stopped_run(
    folder: Path, monkeypatch, opened: list[str], sleeps: list[float]
):
    link()
    (folder / "cases.csv").write_text(CASES_CSV, encoding="utf-8")
    saved_canvas(folder)
    # A run stopped earlier: its folder holds its cache and no record of finishing.
    stopped = folder / "crosswalk" / "survey-panel" / "runs" / "2026-11-27-140205"
    (stopped / "cache").mkdir(parents=True)
    server = Server([])
    server.hold_step = working
    estimate = {"type": "estimate", "runId": "run-42", "plan": plan_keeping(), "datasets": [CASES]}

    def dropped() -> Iterator[bytes]:
        yield f"event: ready\ndata: \n\nevent: command\ndata: {json.dumps(estimate)}\n\n".encode()
        assert server.held.wait(10)
        # The server forgets the scan while the estimate is going, so a new one is opened.
        server.gone.add("s1")
        raise httpx.ReadError("The connection dropped.")

    def reconnected() -> Iterator[bytes]:
        yield b"event: ready\ndata: \n\n"
        server.release.set()
        yield f"event: command\ndata: {STOP[1]}\n\n".encode()

    server.streams = [
        httpx.Response(200, headers={"content-type": "text/event-stream"}, content=dropped()),
        httpx.Response(200, headers={"content-type": "text/event-stream"}, content=reconnected()),
    ]
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    # An estimate leaves the stopped run resumable, so both scans offer it.
    assert [scan["incompleteRun"] for scan in server.scans] == [stopped.name, stopped.name]
    assert server.reports[-1][1]["state"] == "estimated"
    assert (stopped / "cache").is_dir()


# A table whose names only have the outline of their values, with no plain name to settle it.
UNSURE_CODES = "E11,AB12\nJ4599,CD345\nK210,EF3\n"


def answering(monkeypatch, keys: list[str]) -> list[str]:
    """Make the terminal interactive, with these keys pressed. Gives the keys not yet read.

    Enter first answers the Online or Offline question, which is asked at every start.
    """
    from crosswalk_cli import picker

    left = ["enter", *keys]

    def terminal_keys():
        while left:
            yield left.pop(0)

    monkeypatch.setattr(picker, "interactive", lambda: True)
    monkeypatch.setattr(picker, "terminal_keys", terminal_keys)
    return left


def test_a_table_whose_first_row_may_be_data_is_sent_when_the_person_says_it_is_names(
    folder: Path, monkeypatch
):
    link()
    (folder / "codes.csv").write_text(UNSURE_CODES, encoding="utf-8")
    # Enter on row 1, where the cursor starts, then Enter on the file list.
    left = answering(monkeypatch, ["enter", "enter"])
    server = Server([stream(READY, STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    assert left == []
    assert "Which row of codes.csv holds the column names?" in result.output
    assert "Row 1 of codes.csv holds the column names." in result.output
    [scan] = server.scans
    [card] = scan["datasets"]
    assert card["key"] == "codes.csv"
    assert [column["name"] for column in card["columns"]] == ["E11", "AB12"]
    assert card["header"] == {"row": 1}


# An export stamped with the day it was made above its column names: its first row looks like data.
STAMPED = '"Made by hand, 2024",2024-11-01\nfirm_id,filed\n001001,2020-01-05\n001002,2021-03-01\n'


def test_the_person_chooses_the_row_that_holds_the_column_names(folder: Path, monkeypatch):
    link()
    (folder / "report.csv").write_text(STAMPED, encoding="utf-8")
    # The cursor starts on no column names; Home and Down reach row 2.
    answering(monkeypatch, ["home", "down", "enter", "enter"])
    server = Server([stream(READY, STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    assert "Row 2 of report.csv holds the column names." in result.output
    [scan] = server.scans
    [card] = scan["datasets"]
    assert [column["name"] for column in card["columns"]] == ["firm_id", "filed"]
    assert (card["rowCount"], card["header"]) == (2, {"row": 2})
    # The row above the names is neither counted nor sent.
    sent = json.dumps(scan)
    for value in ("Made by hand", "2024-11-01", "001001", "2020-01-05"):
        assert value not in sent


def test_a_row_whose_names_look_like_values_is_refused_and_chosen_again(folder: Path, monkeypatch):
    link()
    (folder / "report.csv").write_text(STAMPED, encoding="utf-8")
    answering(monkeypatch, ["home", "down", "down", "enter", "up", "enter", "enter"])
    server = Server([stream(READY, STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    [scan] = server.scans
    assert scan["datasets"][0]["header"] == {"row": 2}


def test_a_table_the_person_says_has_no_column_names_is_named_by_position(
    folder: Path, monkeypatch
):
    link()
    (folder / "firms.csv").write_text(
        "001001,Northwind Traders,2019\n001002,Contoso Ltd,2020\n", encoding="utf-8"
    )
    # Over a first row that looks like data, the cursor starts on no column names.
    answering(monkeypatch, ["enter", "enter"])
    server = Server([stream(READY, STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    assert "firms.csv has no column names, so its columns are named by position." in result.output
    [scan] = server.scans
    [card] = scan["datasets"]
    assert [column["name"] for column in card["columns"]] == ["column_1", "column_2", "column_3"]
    assert (card["rowCount"], card["header"]) == (2, {"none": True})
    for value in ("001001", "Northwind", "2019"):
        assert value not in json.dumps(scan)


def test_a_table_the_person_leaves_out_is_held_back(folder: Path, monkeypatch):
    link()
    (folder / "codes.csv").write_text(UNSURE_CODES, encoding="utf-8")
    (folder / "firms.csv").write_text("firm_id,firm_name\nA1,Northwind\n", encoding="utf-8")
    answering(monkeypatch, ["end", "enter", "enter"])
    server = Server([stream(READY, STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    [scan] = server.scans
    assert [item["key"] for item in scan["datasets"]] == ["firms.csv"]
    assert scan["notRead"] == [{"path": "codes.csv", "reason": "header", "detail": LEFT_OUT}]
    assert "E11" not in json.dumps(scan)


def test_a_header_row_saved_with_the_canvas_is_used_without_asking(folder: Path, monkeypatch):
    link()
    (folder / "report.csv").write_text(STAMPED, encoding="utf-8")
    [card] = read_cards(folder / "report.csv", "report.csv", {"report.csv": Header(2)})
    path = saved_canvas(folder, "Survey panel", [card.to_json()])
    assert read_canvas(path)["datasets"][0]["header"] == {"row": 2}
    # Nobody is at the terminal, and the saved choice is used.
    server = Server([stream(READY, STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    assert "Which row" not in result.output
    [sent] = server.scans
    assert [item["key"] for item in sent["datasets"]] == ["report.csv"]
    assert sent["datasets"][0]["header"] == {"row": 2}
    assert (sent["changedKeys"], sent["notRead"]) == ([], [])


def test_with_no_terminal_a_table_whose_first_row_may_be_data_is_held_back(
    folder: Path, monkeypatch
):
    link()
    (folder / "codes.csv").write_text(UNSURE_CODES, encoding="utf-8")
    server = Server([stream(READY, STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    [scan] = server.scans
    assert scan["datasets"] == []
    [held] = scan["notRead"]
    assert held["path"] == "codes.csv"
    assert held["reason"] == "header"
    assert "Run crosswalk in a terminal" in held["detail"]
    assert "E11" not in json.dumps(scan)
    # The names that might be values are shown on this machine only.
    assert "These names may be values: E11, AB12." in result.output


def test_every_change_from_the_browser_is_saved_then_answered(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    write_csv(folder / "firms.csv")
    path = saved_canvas(folder, "Survey panel")
    plan = plan_keeping()
    entries = [{"role": "user", "text": "one row per firm"}, {"role": "assistant", "text": "Done."}]
    server = Server(
        [
            stream(
                READY,
                change("c1", {"kind": "plan", "plan": plan, "revision": 0}),
                change("c2", {"kind": "plan", "plan": empty_plan(), "revision": 0}),
                change("c3", {"kind": "move", "cardId": "d1", "x": 640, "y": 80}),
                change("c4", {"kind": "chat", "entries": entries}),
                change("c5", {"kind": "create", "canvas": new_canvas(folder, "Another")}),
                ("command", json.dumps({"type": "change", "changeId": "c6"})),
                STOP,
            )
        ]
    )
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    answers = {change_id: answer for _session, change_id, answer in server.answers}
    assert answers["c1"]["ok"] is True
    assert answers["c1"]["revision"] == 1
    assert answers["c2"] == {
        "ok": False,
        "error": "The plan was changed somewhere else first.",
        "stale": True,
    }
    assert answers["c3"]["ok"] is True
    assert answers["c4"]["ok"] is True
    assert answers["c5"] == {
        "ok": False,
        "error": "This canvas has been made already.",
        "stale": False,
    }
    # A change it cannot read is passed over, and the command keeps going.
    assert "c6" not in answers
    assert "cannot read" in result.output
    canvas = read_canvas(path)
    assert (canvas["revision"], canvas["plan"]) == (1, plan)
    assert (canvas["datasets"][0]["x"], canvas["datasets"][0]["y"]) == (640, 80)
    assert canvas["chat"] == entries
    assert [item.name for item in Workspace(folder).saved()] == ["Survey panel"]


def old_canvas_of(path: Path) -> dict:
    """The canvas saved in `path`, written back in the shape saved before Canvas tools."""
    canvas = read_canvas(path)
    old = {key: value for key, value in canvas.items() if key != "cardPositions"}
    old["schemaVersion"] = 1
    old["plan"] = {
        "version": 1,
        "matches": [],
        "output": {
            "mainDatasetId": None,
            "rowUnit": "",
            "columns": [],
            "rows": [],
            "removeDuplicates": False,
            "order": [],
            "fileName": "output",
            "format": "csv",
        },
    }
    (path / "canvas.json").write_text(json.dumps(old), encoding="utf-8")
    return old


def test_a_canvas_saved_before_canvas_tools_is_sent_as_it_is_and_saved_as_converted(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    write_csv(folder / "firms.csv")
    path = saved_canvas(folder)
    old = old_canvas_of(path)
    converted = {**new_canvas(folder), "revision": 1}
    server = Server(
        [
            stream(
                READY,
                change("c1", {"kind": "move", "cardId": "d1", "x": 5, "y": 6}),
                STOP,
            )
        ]
    )
    server.upgrade = lambda canvas: converted if canvas["schemaVersion"] == 1 else None
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    # The old canvas went to the server as it was saved.
    assert server.scans[0]["canvas"] == old
    assert "converted to the new form" in result.output
    saved = read_canvas(path)
    assert (saved["schemaVersion"], saved["revision"]) == (2, 1)
    assert (saved["datasets"][0]["x"], saved["datasets"][0]["y"]) == (5, 6)
    # Saving the change let the old file go.
    assert not (path / "canvas.v1.json").exists()


def test_a_converted_canvas_keeps_the_old_file_until_a_change_is_saved(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    write_csv(folder / "firms.csv")
    path = saved_canvas(folder)
    old = old_canvas_of(path)
    server = Server([stream(READY, STOP)])
    server.upgrade = lambda canvas: {**new_canvas(folder), "revision": 1}
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    assert read_canvas(path)["schemaVersion"] == 2
    assert json.loads((path / "canvas.v1.json").read_text("utf-8")) == old


MEASURE_REQUEST = {
    "near": "d1",
    "far": "d2",
    "options": [
        {
            "kind": "columns",
            "left": "gvkey",
            "right": "gvkey",
            "rule": {
                "kind": "exact",
                "normalize": None,
                "confirmWith": None,
                "nameMatch": None,
                "window": None,
            },
        }
    ],
}
COUNTS = {
    "nearRows": 3,
    "farRows": 2,
    "pairs": 4,
    "matchedRows": 2,
    "multipleRows": 2,
    "unmatchedRows": 1,
    "rowsWithAll": 5,
    "error": None,
}


def measure_command(measure_id: str = "m1") -> tuple[str, str]:
    body = {
        "type": "measure",
        "measureId": measure_id,
        "plan": empty_plan(),
        "datasets": [CASES, FIRMS],
        "request": MEASURE_REQUEST,
    }
    return ("command", json.dumps(body))


def measured_once(server: Server) -> None:
    """Waits until the measure's answer is in, as the command answers it on a thread."""
    pause = threading.Event()
    for _ in range(500):
        if server.measured:
            return
        pause.wait(0.01)


def measuring_stream(server: Server, *events: tuple[str, str]) -> httpx.Response:
    def chunks() -> Iterator[bytes]:
        for name, data in events:
            yield f"event: {name}\ndata: {data}\n\n".encode()
        measured_once(server)
        yield f"event: command\ndata: {STOP[1]}\n\n".encode()

    return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=chunks())


def test_a_measure_is_answered_with_counts_only(folder: Path, monkeypatch, opened: list[str]):
    link()
    path = saved_canvas(folder)
    asked: list[tuple] = []

    def measure(plan, datasets, data_folder, work, request):
        asked.append((plan, datasets, data_folder, work, request))
        return {"counts": [COUNTS]}

    monkeypatch.setattr(runs, "measure", measure)
    server = Server([])
    server.streams = [measuring_stream(server, READY, measure_command())]
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    assert server.measured == [("s1", "m1", {"ok": True, "counts": [COUNTS]})]
    [(plan, datasets, data_folder, work, request)] = asked
    assert (plan, datasets, request) == (empty_plan(), [CASES, FIRMS], MEASURE_REQUEST)
    assert (data_folder.resolve(), work.resolve()) == (folder.resolve(), path.resolve())
    # A measure is not a run: nothing is reported, and nothing is written.
    assert server.reports == []
    assert not (path / "runs").exists()


def test_a_measure_that_cannot_be_counted_says_why_in_plain_words(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    saved_canvas(folder)

    def refuse(plan, datasets, data_folder, work, request):
        raise runs.PlanError("cases.csv has no column called gvkey.")

    monkeypatch.setattr(runs, "measure", refuse)
    server = Server([])
    server.streams = [measuring_stream(server, READY, measure_command())]
    assert run(monkeypatch, server).exit_code == 0
    assert server.measured == [
        ("s1", "m1", {"ok": False, "error": "cases.csv has no column called gvkey."})
    ]


def test_a_measure_that_breaks_keeps_its_details_in_the_terminal(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    saved_canvas(folder)

    def broken(plan, datasets, data_folder, work, request):
        raise ValueError("could not read the cell 'Northwind Traders'")

    monkeypatch.setattr(runs, "measure", broken)
    server = Server([])
    server.streams = [measuring_stream(server, READY, measure_command())]
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    [(_session, _id, answer)] = server.measured
    assert answer["ok"] is False
    assert "Northwind" not in answer["error"]
    assert "shows the details" in answer["error"]
    assert "Northwind Traders" in result.output


def test_a_measure_before_the_canvas_is_made_is_answered_plainly(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    server = Server([])
    server.streams = [measuring_stream(server, READY, measure_command())]
    assert run(monkeypatch, server).exit_code == 0
    assert server.measured == [
        ("s1", "m1", {"ok": False, "error": "Send the datasets onto the canvas first."})
    ]


def test_a_run_that_writes_several_files_says_each_one(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    saved_canvas(folder)
    paths = [
        "crosswalk/survey-panel/runs/2026-11-28-100000/panel.csv",
        "crosswalk/survey-panel/runs/2026-11-28-100000/by_firm.xlsx",
    ]
    result_of_run = {
        "files": [
            {
                "outputId": f"f{index}",
                "fileName": Path(path).stem,
                "format": Path(path).suffix[1:],
                "cardId": "d1",
                "rows": 3,
                "columns": 1,
                "path": path,
            }
            for index, path in enumerate(paths)
        ],
        "bringOvers": [],
        "rowsAfter": [],
        "seconds": 0.1,
        "folder": "crosswalk/survey-panel/runs/2026-11-28-100000",
    }
    monkeypatch.setattr(runs, "synthetic_check", lambda plan, cards: [])
    monkeypatch.setattr(runs, "run", lambda *args, **kwargs: result_of_run)
    server = Server([stream(READY, run_command("run-50"), STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    assert server.reports[-1][1]["result"] == result_of_run
    for path in paths:
        assert f"Wrote {path}" in result.output


def test_a_saved_change_whose_answer_was_lost_sends_the_canvas_again_as_it_is_saved(
    folder: Path, monkeypatch, opened: list[str], sleeps: list[float]
):
    link()
    write_csv(folder / "firms.csv")
    path = saved_canvas(folder)
    plan = plan_keeping()
    server = Server(
        [
            stream(READY, change("c1", {"kind": "plan", "plan": plan, "revision": 0}), STOP),
            stream(READY, STOP),
        ]
    )
    server.lose_answers.add("c1")
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    assert read_canvas(path)["revision"] == 1
    # The server never heard the change was saved, so it is given the canvas as it is now.
    assert len(server.scans) == 2
    assert server.scans[1]["sessionId"] == "s1"
    assert (server.scans[1]["canvas"]["revision"], server.scans[1]["canvas"]["plan"]) == (1, plan)
    assert "could not be told the change was saved" in result.output


def test_a_refusal_whose_answer_was_lost_changes_nothing_and_keeps_going(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    write_csv(folder / "firms.csv")
    saved_canvas(folder)
    server = Server(
        [stream(READY, change("c1", {"kind": "plan", "plan": empty_plan(), "revision": 7}), STOP)]
    )
    server.lose_answers.add("c1")
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    assert len(server.scans) == 1


def test_a_card_removed_from_the_canvas_stays_removed_when_the_canvas_is_sent_again(
    folder: Path, monkeypatch, opened: list[str], sleeps: list[float]
):
    link()
    write_csv(folder / "firms.csv")
    saved_canvas(folder)
    server = Server([])

    def removed_then_forgotten() -> Iterator[bytes]:
        removal = change("c1", {"kind": "datasets", "datasets": []})[1]
        yield f"event: ready\ndata: \n\nevent: command\ndata: {removal}\n\n".encode()
        # The server forgot the session after the removal was saved and answered.
        server.gone.add("s1")

    server.streams = [
        httpx.Response(
            200, headers={"content-type": "text/event-stream"}, content=removed_then_forgotten()
        ),
        stream(READY, STOP),
    ]
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    assert len(server.scans) == 2
    again = server.scans[1]
    assert again["canvas"]["datasets"] == []
    # firms.csv is still in the folder, but it is not offered for approval again.
    assert (again["datasets"], again["changedKeys"], again["missingKeys"]) == ([], [], [])
    assert "Send them onto the canvas" not in result.output


def test_a_converted_canvas_that_cannot_be_saved_is_not_opened(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    write_csv(folder / "firms.csv")
    path = saved_canvas(folder)
    old = old_canvas_of(path)
    server = Server([stream(READY, STOP)])
    # What the server converted does not follow the contract, so it cannot be saved.
    server.upgrade = lambda canvas: {**new_canvas(folder), "revision": -1}
    result = run(monkeypatch, server)
    assert isinstance(result.exception, ApiError)
    assert "could not be saved in its new form" in str(result.exception)
    assert json.loads((path / "canvas.json").read_text("utf-8")) == old
    # The canvas was never shown, so no change can be made on the converted form.
    assert server.commands_asked == []
    assert opened == []


def test_a_result_over_the_servers_limits_is_reported_cut_to_them(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    saved_canvas(folder)
    fake_runtime(monkeypatch, [])
    name = "f" * 300

    def huge_run(plan, datasets, data_folder, work, started, progress, resume, **_named):
        return {
            "files": [
                {
                    "outputId": "f1",
                    "fileName": name,
                    "format": "csv",
                    "cardId": "d1",
                    "rows": 1,
                    "columns": 1,
                    "path": f"crosswalk/survey-panel/runs/x/{name}.csv",
                }
            ],
            "bringOvers": [],
            "decisions": [
                {
                    "stepId": f"b{n}",
                    "cardId": "d1",
                    "bySource": {
                        "exact": 1,
                        "cleaned": 0,
                        "identifier": 0,
                        "reviewed": 0,
                        "none": 0,
                    },
                }
                for n in range(2500)
            ],
            "rowsAfter": [{"stepId": f"k{n}", "cardId": "d1", "rows": 1} for n in range(6000)],
            "seconds": 1.0,
            "folder": "crosswalk/survey-panel/runs/x",
        }

    monkeypatch.setattr(runs, "run", huge_run)
    server = Server([stream(READY, run_command("run-20"), STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    assert server.refused == []
    final = server.reports[-1][1]
    assert final["state"] == "succeeded"
    assert len(final["result"]["rowsAfter"]) == 5000
    assert len(final["result"]["decisions"]) == 2000
    assert final["result"]["files"][0]["fileName"].startswith("fff")
    assert utf16(final["result"]["files"][0]["fileName"]) <= 200


def test_a_measure_options_long_error_is_cut_to_the_servers_limit(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    saved_canvas(folder)
    long = {**COUNTS, "error": "The pairing cannot be counted. " * 100}
    monkeypatch.setattr(runs, "measure", lambda *args: {"counts": [long]})
    server = Server([])
    server.streams = [measuring_stream(server, READY, measure_command())]
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    [(_session, _measure, answer)] = server.measured
    # measureCountSchema in folder.ts takes an error of at most 1000 characters.
    error = answer["counts"][0]["error"]
    assert error.startswith("The pairing cannot be counted.")
    assert utf16(error) <= 1000


# Examples of a run's name match, drawn from the run the canvas made.

PEOPLE_CSV = 'id,firm\np1,"Acme, Inc."\np2,Beta\np3,Nobody\n'
COMPANIES_CSV = "name,code\nACME,F1\nBeta,F2\n"


def file_dataset(dataset_id: str, columns: list[str]) -> dict:
    return {
        "datasetId": dataset_id,
        "key": f"{dataset_id}.csv",
        "path": f"{dataset_id}.csv",
        "sheet": None,
        "format": "csv",
        "name": f"{dataset_id}.csv",
        "columns": [
            {
                "name": column,
                "type": "text",
                "nullRate": 0,
                "distinctCount": 3,
                "uniqueRate": 1,
                "shape": "text",
            }
            for column in columns
        ],
    }


def name_match_plan() -> dict:
    """A file of the people with the code of the company each one's firm names, by a name match."""
    by = {"status": "confirmed", "createdBy": "user"}
    names = {
        "expectExact": False,
        "clean": {"case": True, "punctuation": True, "legalSuffixes": True, "spaces": True},
        "identifiers": [],
        "identifierMode": "name_no_conflict",
    }
    bring = {
        **by,
        "id": "b1",
        "tool": "bring_over",
        "far": "companies",
        "columns": ["code"],
        "pairing": {
            "kind": "columns",
            "left": "firm",
            "right": "name",
            "rule": {
                "kind": "name_match",
                "normalize": None,
                "confirmWith": None,
                "nameMatch": names,
                "window": None,
            },
        },
        "multiple": "first",
        "restored": [],
        "number": 2,
        "color": 1,
    }
    return {
        "version": 2,
        "cards": [
            {
                **by,
                "id": "people",
                "name": None,
                "origin": {"kind": "dataset", "datasetId": "people"},
                "steps": [bring],
            }
        ],
        "links": [],
        "marks": [],
        "outputs": [
            {
                **by,
                "id": "f1",
                "fileName": "people_out",
                "format": "csv",
                "cardId": "people",
                "columns": [
                    {**by, "id": "o1", "columnId": "id", "name": None},
                    {**by, "id": "o2", "columnId": "b1:0", "name": None},
                ],
                "order": [],
            }
        ],
    }


def made_run(folder: Path, canvas: Path) -> str:
    """A run of the name match plan in the canvas's folder, as an earlier start made it."""
    (folder / "people.csv").write_text(PEOPLE_CSV, encoding="utf-8")
    (folder / "companies.csv").write_text(COMPANIES_CSV, encoding="utf-8")
    datasets = [file_dataset("people", ["id", "firm"]), file_dataset("companies", ["name", "code"])]
    done = runs.run(name_match_plan(), datasets, folder, canvas, datetime(2026, 11, 27, 14, 2, 5))
    return Path(done["folder"]).name


def examples_command(run_folder: str, kind: str = "both", count: int = 20) -> tuple[str, str]:
    body = {
        "type": "examples",
        "examplesId": "e1",
        "runFolder": run_folder,
        "stepId": "b1",
        "kind": kind,
        "count": count,
    }
    return ("command", json.dumps(body))


@pytest.fixture
def files_opened(monkeypatch) -> list[Path]:
    """Every file the command opened with the computer's default app."""
    paths: list[Path] = []
    monkeypatch.setattr(cli, "open_file", lambda path: paths.append(path) or True)
    return paths


def test_examples_are_drawn_opened_and_answered_without_a_value(
    folder: Path, monkeypatch, opened: list[str], files_opened: list[Path]
):
    link()
    canvas = saved_canvas(folder)
    name = made_run(folder, canvas)
    out = canvas / "runs" / name / "people_out.csv"
    before = out.read_bytes()
    monkeypatch.setattr(runs.secrets, "randbelow", lambda _most: 4242)
    server = Server([])
    server.streams = [measuring_stream(server, READY, examples_command(name))]
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    answer = {
        "ok": True,
        "fileName": "b1-both-4242.csv",
        "matches": 2,
        "noMatches": 1,
        "opened": True,
    }
    assert server.measured == [("s1", "e1", answer)]
    # Only the file's name and counts are sent: no name from the files.
    sent = json.dumps(server.measured)
    for value in ("Acme", "ACME", "Beta", "Nobody", "F1"):
        assert value not in sent
    drawn = canvas / "runs" / name / "examples" / "b1-both-4242.csv"
    assert files_opened == [drawn]
    assert "Acme, Inc." in drawn.read_text(encoding="utf-8-sig")
    assert out.read_bytes() == before
    record = json.loads((canvas / "runs" / name / "run.json").read_text(encoding="utf-8"))
    assert [(item["kind"], item["count"], item["seed"]) for item in record["examples"]] == [
        ("both", 3, 4242)
    ]
    shown = drawn.relative_to(folder).as_posix()
    assert f"Opened 3 examples of Bring over 2 in {shown}" in " ".join(result.output.split())


def test_examples_are_written_and_not_opened_with_no_browser(
    folder: Path, monkeypatch, opened: list[str], files_opened: list[Path]
):
    link()
    canvas = saved_canvas(folder)
    name = made_run(folder, canvas)
    server = Server([])
    server.streams = [measuring_stream(server, READY, examples_command(name, "match", 1))]
    result = run(monkeypatch, server, ["--no-browser"])
    assert result.exit_code == 0, result.output
    [(_session, _id, answer)] = server.measured
    assert (answer["matches"], answer["noMatches"], answer["opened"]) == (1, 0, False)
    assert files_opened == []
    assert "Wrote 1 example of Bring over 2 in" in " ".join(result.output.split())


def test_examples_of_a_run_whose_decisions_are_gone_say_so(
    folder: Path, monkeypatch, opened: list[str], files_opened: list[Path]
):
    link()
    canvas = saved_canvas(folder)
    name = made_run(folder, canvas)
    (canvas / "runs" / name / "decisions" / "b1.parquet").unlink()
    server = Server([])
    server.streams = [measuring_stream(server, READY, examples_command(name))]
    assert run(monkeypatch, server).exit_code == 0
    [(_session, _id, answer)] = server.measured
    assert answer["ok"] is False
    assert "no longer in its folder" in answer["error"]
    assert files_opened == []


def test_examples_before_the_canvas_is_made_are_answered_plainly(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    server = Server([])
    server.streams = [measuring_stream(server, READY, examples_command("2026-11-27-140205"))]
    assert run(monkeypatch, server).exit_code == 0
    assert server.measured == [
        ("s1", "e1", {"ok": False, "error": "Send the datasets onto the canvas first."})
    ]


# Sample pairs a pairing makes, drawn before any run.


def pairs_command(request: dict) -> tuple[str, str]:
    body = {
        "type": "pairs",
        "pairsId": "p1",
        "plan": name_match_plan(),
        "datasets": [
            file_dataset("people", ["id", "firm"]),
            file_dataset("companies", ["name", "code"]),
        ],
        "request": request,
    }
    return ("command", json.dumps(body))


def test_sample_pairs_are_drawn_opened_and_answered_without_a_value(
    folder: Path, monkeypatch, opened: list[str], files_opened: list[Path]
):
    # The approved plan's sample pairs: written and opened on this computer, only names sent.
    link()
    canvas = saved_canvas(folder)
    (folder / "people.csv").write_text(PEOPLE_CSV, encoding="utf-8")
    (folder / "companies.csv").write_text(COMPANIES_CSV, encoding="utf-8")
    plan = name_match_plan()
    saved = (canvas / "canvas.json").read_bytes()
    monkeypatch.setattr(runs.secrets, "randbelow", lambda _most: 4242)
    request = {
        "near": "people",
        "far": "companies",
        "pairing": plan["cards"][0]["steps"][0]["pairing"],
        "afterStep": None,
        "count": 20,
    }
    server = Server([])
    server.streams = [measuring_stream(server, READY, pairs_command(request))]
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    answer = {
        "ok": True,
        "fileName": "people-companies-4242.csv",
        "pairs": 2,
        "total": 2,
        "opened": True,
        "asText": False,
    }
    assert server.measured == [("s1", "p1", answer)]
    sent = json.dumps(server.measured)
    for value in ("Acme", "ACME", "Beta", "Nobody", "F1"):
        assert value not in sent
    drawn = canvas / "sample-pairs" / "people-companies-4242.csv"
    assert files_opened == [drawn]
    assert "Acme, Inc." in drawn.read_text(encoding="utf-8-sig")
    # Looking writes no run and changes no plan.
    assert not (canvas / "runs").exists()
    assert (canvas / "canvas.json").read_bytes() == saved
    shown = drawn.relative_to(folder).as_posix()
    assert f"Opened 2 sample pairs of people.csv and companies.csv in {shown}" in " ".join(
        result.output.split()
    )


@pytest.fixture
def texts_opened(monkeypatch) -> list[Path]:
    """Every file the command opened in a text editor."""
    paths: list[Path] = []
    monkeypatch.setattr(cli, "open_as_text", lambda path: paths.append(path) or True)
    return paths


@pytest.mark.parametrize("editor", [True, False])
def test_sample_pairs_whose_cells_begin_like_formulas_open_in_a_text_editor(
    folder: Path,
    monkeypatch,
    opened: list[str],
    files_opened: list[Path],
    texts_opened: list[Path],
    editor: bool,
):
    # The captain's choice: keep exact values and open such a sample as text, never in
    # the app its name is tied to, and leave it written when no text editor can open it.
    link()
    canvas = saved_canvas(folder)
    (folder / "people.csv").write_text(PEOPLE_CSV, encoding="utf-8")
    (folder / "companies.csv").write_text("name,code\nACME,=1+2\nBeta,F2\n", encoding="utf-8")
    if not editor:

        def no_editor(path: Path) -> bool:
            texts_opened.append(path)
            return False

        monkeypatch.setattr(cli, "open_as_text", no_editor)
    monkeypatch.setattr(runs.secrets, "randbelow", lambda _most: 4242)
    request = {
        "near": "people",
        "far": "companies",
        "pairing": name_match_plan()["cards"][0]["steps"][0]["pairing"],
        "afterStep": None,
        "count": 20,
    }
    server = Server([])
    server.streams = [measuring_stream(server, READY, pairs_command(request))]
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    answer = {
        "ok": True,
        "fileName": "people-companies-4242.txt",
        "pairs": 2,
        "total": 2,
        "opened": editor,
        "asText": True,
    }
    assert server.measured == [("s1", "p1", answer)]
    drawn = canvas / "sample-pairs" / "people-companies-4242.txt"
    assert texts_opened == [drawn]
    assert files_opened == []
    assert "=1+2" in drawn.read_text(encoding="utf-8-sig").splitlines()[1].split(",")
    said = " ".join(result.output.split())
    shown = drawn.relative_to(folder).as_posix()
    what = f"2 sample pairs of people.csv and companies.csv in {shown}, as text"
    if editor:
        assert f"Opened {what}" in said
    else:
        assert f"Wrote {what}" in said
        assert "no text editor on this computer could open it" in said


def test_sample_pairs_that_pair_nothing_are_answered_plainly(
    folder: Path, monkeypatch, opened: list[str], files_opened: list[Path]
):
    link()
    canvas = saved_canvas(folder)
    (folder / "people.csv").write_text(PEOPLE_CSV, encoding="utf-8")
    (folder / "companies.csv").write_text(COMPANIES_CSV, encoding="utf-8")
    pairing = {
        "kind": "columns",
        "left": "id",
        "right": "code",
        "rule": {
            "kind": "exact",
            "normalize": None,
            "confirmWith": None,
            "nameMatch": None,
            "window": None,
        },
    }
    request = {"near": "people", "far": "companies", "pairing": pairing, "count": 20}
    server = Server([])
    server.streams = [measuring_stream(server, READY, pairs_command(request))]
    assert run(monkeypatch, server).exit_code == 0
    assert server.measured == [
        (
            "s1",
            "p1",
            {
                "ok": False,
                "error": "No row of people.csv pairs with a row of companies.csv this way, "
                "so there are no pairs to see.",
            },
        )
    ]
    assert files_opened == []
    assert not (canvas / "sample-pairs").exists()


# The AI keys a run is handed. Every key here is made up.

ANTHROPIC_KEY = "sk-ant-made-up-cli-key-5c1e8a2f9d7b3e4a"
OPENROUTER_KEY = "sk-or-v1-made-up-cli-key-7a3d9e1c5b8f2a6d"
HANDED = {
    "anthropic": {"apiKey": ANTHROPIC_KEY, "workspaceId": None},
    "openrouter": {"apiKey": OPENROUTER_KEY},
}


def keyed_run(run_id: str, plan: dict | None = None, keys: dict | None = HANDED) -> dict:
    body = json.loads(run_command(run_id, plan)[1])
    return body if keys is None else {**body, "aiKeys": keys}


def no_key_in(text: str) -> bool:
    return ANTHROPIC_KEY not in text and OPENROUTER_KEY not in text


def files_under(root: Path) -> str:
    return "\n".join(
        path.read_bytes().decode("utf-8", errors="replace")
        for path in sorted(root.rglob("*"))
        if path.is_file()
    )


def plan_classifying(provider: str = "openrouter") -> dict:
    """A plan whose Classify step uses this provider, audited by hand."""
    by = {"status": "confirmed", "createdBy": "user"}
    plan = plan_keeping()
    plan["cards"] = [
        {
            **by,
            "id": "d1",
            "name": None,
            "origin": {"kind": "dataset", "datasetId": "d1"},
            "steps": [
                {
                    **by,
                    "id": "c1",
                    "tool": "classify",
                    "name": "kind",
                    "categories": ["bank", "other"],
                    "allowUnsure": False,
                    "allowOther": False,
                    "columns": ["case_id"],
                    "note": "",
                    "keepDecisions": "run_folder",
                    "promptVersion": "1",
                }
            ],
        }
    ]
    model = "perplexity/pplx-decider-v1.3:free" if provider == "openrouter" else "claude-haiku-5-5"
    plan["runChoices"] = {
        "aiSteps": {
            "c1": {
                "provider": provider,
                "model": model,
                "columns": [{"columnId": "case_id", "send": "value"}],
            }
        },
        "audits": {"c1": {"kind": "by_hand", "judge": None, "seed": 1}},
    }
    return plan


def test_a_run_handed_keys_never_writes_reports_or_prints_them(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    (folder / "cases.csv").write_text(CASES_CSV, encoding="utf-8")
    saved_canvas(folder)
    server = Server([stream(READY, ("command", json.dumps(keyed_run("run-k1"))), STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    final = server.reports[-1][1]
    assert final["state"] == "succeeded", server.reports
    assert no_key_in(json.dumps(server.reports))
    assert no_key_in(result.output)
    # run.json, log.txt, the script, the output, the cache, and canvas.json alike.
    written_files = files_under(folder / "crosswalk")
    assert "run.json" in {path.name for path in (folder / "crosswalk").rglob("*")}
    assert no_key_in(written_files)


def test_what_a_run_is_handed_reaches_the_runtime_with_its_keys_hidden(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    (folder / "cases.csv").write_text(CASES_CSV, encoding="utf-8")
    saved_canvas(folder)

    def failing(*arguments, **named):
        # Everything the runtime was given, in an error whose traceback the terminal prints.
        raise RuntimeError(f"failed with {arguments!r} {named!r}")

    monkeypatch.setattr(runs, "run", failing)
    server = Server([stream(READY, ("command", json.dumps(keyed_run("run-k2"))), STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    final = server.reports[-1][1]
    assert final["state"] == "failed"
    # The traceback was printed, and it holds no key, though the runtime was handed them.
    assert "RuntimeError: failed with" in result.output
    assert "ai_keys': AiKeys(anthropic, openrouter)" in result.output
    assert no_key_in(result.output)
    assert no_key_in(json.dumps(server.reports))


@pytest.mark.parametrize("handed", [None, {"anthropic": HANDED["anthropic"]}])
def test_a_run_whose_ai_steps_need_a_key_it_was_not_handed_asks_for_it_again(
    folder: Path, monkeypatch, opened: list[str], handed: dict | None
):
    link()
    (folder / "cases.csv").write_text(CASES_CSV, encoding="utf-8")
    saved_canvas(folder)
    command = keyed_run("run-k3", plan_classifying(), handed)
    server = Server([stream(READY, ("command", json.dumps(command)), STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    final = server.reports[-1][1]
    assert final["state"] == "failed"
    assert final["error"] == (
        "This run's AI steps use OpenRouter, and Crosswalk did not hand this computer the key. "
        "Check it on the AI keys page, then press Run again."
    )
    assert no_key_in(json.dumps(server.reports))


def test_damaged_keys_on_a_run_are_refused_without_quoting_them(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    (folder / "cases.csv").write_text(CASES_CSV, encoding="utf-8")
    saved_canvas(folder)
    damaged = {"openrouter": OPENROUTER_KEY}
    command = keyed_run("run-k5", plan_classifying(), damaged)
    server = Server([stream(READY, ("command", json.dumps(command)), STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    final = server.reports[-1][1]
    assert final["state"] == "failed"
    assert "not in the expected form" in final["error"]
    assert no_key_in(json.dumps(server.reports)) and no_key_in(result.output)


def test_a_job_keeps_its_command_without_keys_and_lets_them_go_when_it_ends(
    folder: Path, monkeypatch
):
    saved = saved_canvas(folder)
    monkeypatch.setattr(runs, "synthetic_check", lambda plan, cards: [])
    seen: list[runs.AiKeys] = []
    reports: list[dict] = []

    def fake_run(plan, datasets, data_folder, work, now, **named):
        # The runtime is handed the job's own keys, for this run only.
        assert named["ai_keys"] is job._keys
        seen.append(job._keys)
        assert job._keys.get("openrouter").reveal() == OPENROUTER_KEY
        return {"files": [], "bringOvers": [], "rowsAfter": [], "seconds": 0.0, "folder": None}

    monkeypatch.setattr(runs, "run", fake_run)
    command = keyed_run("run-k6")
    job = runs.Job(
        command, folder, saved, reports.append, lambda *_a, **_k: None, runs.PlainWatch(print)
    )
    # Taken off before anything keeps the command.
    assert "aiKeys" not in command and "aiKeys" not in job.command
    assert no_key_in(json.dumps(job.carried()))
    assert no_key_in(repr(job._keys))
    job.carry_out()
    assert reports[-1]["state"] == "succeeded", reports
    assert seen and not job._keys
    assert job._keys.get("openrouter") is None
    assert no_key_in(json.dumps(job.carried())) and no_key_in(json.dumps(reports))


@pytest.mark.parametrize("estimating", [False, True])
def test_ctrl_c_raised_inside_the_worker_reports_a_stop_not_a_traceback(
    folder: Path, monkeypatch, estimating: bool
):
    """Polars raises Ctrl+C in the thread that is collecting, which is the worker's."""
    saved = saved_canvas(folder)
    monkeypatch.setattr(runs, "synthetic_check", lambda plan, cards: [])

    def interrupted(*_a, **_k):
        raise KeyboardInterrupt

    monkeypatch.setattr(runs, "estimate" if estimating else "run", interrupted)
    reports: list[dict] = []
    said: list[str] = []
    escaped: list[object] = []
    monkeypatch.setattr(threading, "excepthook", escaped.append)
    command = keyed_run("run-ki", None, None)
    command["type"] = "estimate" if estimating else "run"
    worker = runs.PlanWorker(folder, lambda: saved, say=lambda text, **_k: said.append(text))
    assert worker.submit(command, reports.append)
    worker.join()
    assert (reports[-1]["state"], reports[-1]["error"]) == ("failed", runs.STOPPED), reports
    assert not any("Traceback" in text for text in said)
    assert escaped == []


def test_a_run_sent_again_without_keys_never_uses_the_keys_of_the_run_before(
    folder: Path, monkeypatch
):
    saved = saved_canvas(folder)
    monkeypatch.setattr(runs, "synthetic_check", lambda plan, cards: [])
    monkeypatch.setattr(
        runs,
        "run",
        lambda *a, **k: {
            "files": [],
            "bringOvers": [],
            "rowsAfter": [],
            "seconds": 0.0,
            "folder": None,
        },
    )
    reports: list[dict] = []
    worker = runs.PlanWorker(folder, lambda: saved, say=lambda *_a, **_k: None)
    assert worker.submit(keyed_run("run-k7", plan_classifying()), reports.append)
    worker.join()
    assert reports[-1]["state"] == "succeeded", reports
    # The same run, sent again as a resume would be, comes without keys, and asks for them.
    assert worker.submit(keyed_run("run-k8", plan_classifying(), None), reports.append)
    worker.join()
    assert reports[-1]["runId"] == "run-k8"
    assert reports[-1]["state"] == "failed"
    assert "did not hand this computer the key" in reports[-1]["error"]
    assert no_key_in(json.dumps(worker.carried()))


def test_a_run_refused_as_busy_lets_its_keys_go(folder: Path):
    command = keyed_run("run-k9")
    worker = runs.PlanWorker(folder, lambda: None, say=lambda *_a, **_k: None)
    reports: list[dict] = []
    assert not worker.submit(command, reports.append)
    assert "aiKeys" not in command
    assert no_key_in(json.dumps(reports))


MATCHED_PEOPLE_CSV = "id,firm\np1,Orbital Holdings\np2,Orbital Holdingss\np3,Nothing Alike\n"
MATCHED_FIRMS_CSV = "name,code\nORBITAL HOLDINGS,F1\nORBITAL HOLDING,F2\n"


def profiled_file(dataset_id: str, columns: list[str]) -> dict:
    return {
        "datasetId": dataset_id,
        "key": f"{dataset_id}.csv",
        "path": f"{dataset_id}.csv",
        "sheet": None,
        "format": "csv",
        "name": f"{dataset_id}.csv",
        "columns": [
            {
                "name": name,
                "type": "text",
                "nullRate": 0,
                "distinctCount": 3,
                "uniqueRate": 1,
                "shape": "text, 4 to 20 characters",
            }
            for name in columns
        ],
    }


def plan_matching_by_ai() -> dict:
    """People with each firm's code, paired by a name match whose AI step uses the Decider."""
    by = {"status": "confirmed", "createdBy": "user"}
    name_match = {
        "expectExact": False,
        "clean": {"case": True, "punctuation": True, "legalSuffixes": True, "spaces": True},
        "identifiers": [],
        "identifierMode": "name_no_conflict",
        "depth": {
            "fuzzy": {"on": "cleaned", "candidates": 3, "matchAt": None},
            "ai": {"promptVersion": "1"},
        },
    }
    rule = {
        "kind": "name_match",
        "normalize": None,
        "confirmWith": None,
        "nameMatch": name_match,
        "window": None,
    }
    bring = {
        **by,
        "id": "b1",
        "tool": "bring_over",
        "far": "firms",
        "columns": ["code"],
        "pairing": {"kind": "columns", "left": "firm", "right": "name", "rule": rule},
        "multiple": "first",
        "number": 1,
        "color": 0,
        "restored": [],
    }
    column = {**by, "id": "o1", "columnId": "b1:0", "name": None}
    return {
        "version": 2,
        "cards": [
            {
                **by,
                "id": "people",
                "name": None,
                "origin": {"kind": "dataset", "datasetId": "people"},
                "steps": [bring],
            },
        ],
        "links": [],
        "outputs": [
            {
                **by,
                "id": "f1",
                "fileName": "people_out",
                "format": "csv",
                "cardId": "people",
                "columns": [column],
                "order": [],
            }
        ],
        "marks": [],
        "runChoices": {
            "aiSteps": {
                "b1": {
                    "provider": "openrouter",
                    "model": "perplexity/pplx-decider-v1.3:free",
                    "columns": [
                        {"columnId": "near:firm", "send": "value"},
                        {"columnId": "far:name", "send": "value"},
                    ],
                }
            },
            "audits": {"b1": {"kind": "none", "judge": None, "seed": 1}},
        },
    }


def test_a_run_hands_its_keys_to_the_ai_matcher_and_nowhere_else(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    (folder / "people.csv").write_text(MATCHED_PEOPLE_CSV, encoding="utf-8")
    (folder / "firms.csv").write_text(MATCHED_FIRMS_CSV, encoding="utf-8")
    saved_canvas(folder)
    handed: list[str] = []

    class Matcher:
        provider = "openrouter"
        model = "perplexity/pplx-decider-v1.3:free"

        def decide(self, prompt, payload):
            return Answer(choice="1", confidence=0.9, reason=None, model=self.model)

    def clients(provider, model, keys):
        handed.append(keys.get(provider).reveal())
        return Matcher()

    monkeypatch.setattr(runs, "run", functools.partial(runs.run, ai_clients=clients))
    body = {
        "type": "run",
        "runId": "run-ai",
        "plan": plan_matching_by_ai(),
        "datasets": [
            profiled_file("people", ["id", "firm"]),
            profiled_file("firms", ["name", "code"]),
        ],
        "resume": None,
        "aiKeys": {"openrouter": HANDED["openrouter"]},
    }
    server = Server([stream(READY, ("command", json.dumps(body)), STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    final = server.reports[-1][1]
    assert final["state"] == "succeeded", server.reports
    assert handed == [OPENROUTER_KEY]
    assert final["result"]["decisions"][0]["bySource"]["ai"] == 1
    assert final["result"]["aiMatches"][0]["asked"] == 1
    written = (folder / final["result"]["files"][0]["path"]).read_text(encoding="utf-8")
    assert written.splitlines() == ["code", "F1", "F1", ""]
    assert no_key_in(json.dumps(server.reports)) and no_key_in(result.output)
    assert no_key_in(files_under(folder / "crosswalk"))
