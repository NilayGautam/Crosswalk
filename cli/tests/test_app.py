"""The command as a person runs it: in a folder, against a server that stands in for Crosswalk."""

from __future__ import annotations

import json
import re
import uuid
import webbrowser
from collections.abc import Iterator
from pathlib import Path

import httpx
import pytest
from typer.testing import CliRunner

from crosswalk_cli import app as cli
from crosswalk_cli import store
from crosswalk_cli.api import Client

SERVER = "http://crosswalk.test"
DEVICE_URL = f"{SERVER}/device?user_code=ABCD1234"
CANVAS_URL = f"{SERVER}/project/?id=p1"

READY = ("ready", "")
STOP = ("command", json.dumps({"type": "stop", "reason": "Testing is over."}))
APPROVED = ("command", json.dumps({"type": "approved", "projectId": "p1", "url": CANVAS_URL}))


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


def report_problem(body: object) -> str | None:
    """What the server's reportBodySchema (packages/contract/src/folder.ts) refuses, or None."""
    if not isinstance(body, dict) or set(body) != {"runId", "state", "step", "result", "error"}:
        return "A report has the wrong fields."
    if not isinstance(body["runId"], str) or body["state"] not in RUN_STATES:
        return "A report names no run or an unknown state."
    if not isinstance(body["step"], str) or utf16(body["step"]) > 200:
        return "A report's step is over 200 characters."
    error = body["error"]
    if error is not None and (not isinstance(error, str) or utf16(error) > 2000):
        return "A report's error is over 2000 characters."
    if body["result"] is not None and not isinstance(body["result"], dict):
        return "A report's result is not an object."
    return None


class Server:
    """Stands in for the Crosswalk server and records what it was sent.

    `streams` is what each request for the commands stream gets, in turn: a
    response, an exception to raise, or nothing more once it runs out. A
    report the real server would refuse is answered 400, as it would be, and
    a report in one of `failing_states` is answered 503.
    """

    def __init__(
        self,
        streams: list[httpx.Response | Exception],
        up_to_date: bool = False,
        failing_states: frozenset[str] = frozenset(),
    ) -> None:
        self.streams = streams
        self.up_to_date = up_to_date
        self.failing_states = failing_states
        self.refused: list[dict] = []
        self.valid_tokens = {"good-token"}
        self.issued = 0
        self.scans: list[dict] = []
        self.reports: list[tuple[str, dict]] = []
        self.commands_asked: list[str] = []
        self.gone: set[str] = set()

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
        if path == "/api/folder-sessions" and request.method == "POST":
            self.scans.append(json.loads(request.content))
            session = f"s{len(self.scans)}"
            url = CANVAS_URL if self.up_to_date else f"{SERVER}/folder/?session={session}"
            return httpx.Response(
                201, json={"sessionId": session, "url": url, "upToDate": self.up_to_date}
            )
        match = re.fullmatch(r"/api/folder-sessions/(\w+)/(commands|reports)", path)
        if match is not None:
            session, kind = match.groups()
            if session in self.gone:
                return httpx.Response(404, json={"error": "This scan is not waiting."})
            if kind == "reports":
                body = json.loads(request.content)
                problem = report_problem(body)
                if problem is not None:
                    self.refused.append(body)
                    return httpx.Response(400, json={"error": problem})
                if body["state"] in self.failing_states:
                    return httpx.Response(503, json={"error": "Crosswalk is restarting."})
                self.reports.append((session, body))
                return httpx.Response(200, json={"ok": True})
            self.commands_asked.append(session)
            if not self.streams:
                raise AssertionError("The command asked for more streams than the test gave.")
            answer = self.streams.pop(0)
            if isinstance(answer, Exception):
                raise answer
            return answer
        return httpx.Response(404, json={"error": "Not found."})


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
        return Client(address, token, httpx.MockTransport(server))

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
    server = Server([stream(READY, APPROVED, STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    assert opened == [DEVICE_URL, f"{SERVER}/folder/?session=s1"]
    assert store.load_token(SERVER) == "linked-token-1"
    lines = result.output.splitlines()
    assert f"Confirm the code ABCD-1234 in the browser to link it: {DEVICE_URL}" in lines
    assert "Linked to ada@example.com." in lines
    assert (
        f"Choose a project and send the datasets in the browser: {SERVER}/folder/?session=s1"
        in lines
    )
    assert "Connected. Keep this running, and press Ctrl+C to stop." in lines
    assert f"Sent. The datasets are on the canvas: {CANVAS_URL}" in lines
    assert lines[-1] == "Stopped. Testing is over."
    assert sleeps == []

    [scan] = server.scans
    assert scan["folderName"] == "survey data"
    assert [card["key"] for card in scan["datasets"]] == ["firms.csv"]
    assert scan["notRead"] == []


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
    assert f"{SERVER}/folder/?session=s1" in result.output


def test_an_address_is_never_broken_across_lines(folder: Path, monkeypatch, opened: list[str]):
    monkeypatch.setenv("COLUMNS", "30")
    result = run(monkeypatch, Server([stream(READY, STOP)]))
    assert result.exit_code == 0, result.output
    assert any(line.endswith(f": {DEVICE_URL}") for line in result.output.splitlines())


def test_a_folder_already_on_its_canvas_opens_the_canvas(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    write_csv(folder / "firms.csv")
    result = run(monkeypatch, Server([stream(READY, STOP)], up_to_date=True))
    assert result.exit_code == 0, result.output
    assert opened == [CANVAS_URL]
    assert f"Every dataset is already on the canvas: {CANVAS_URL}" in result.output


def test_the_folder_keeps_its_key_between_starts(folder: Path, monkeypatch, opened: list[str]):
    link()
    server = Server([stream(READY, STOP), stream(READY, STOP)])
    assert run(monkeypatch, server).exit_code == 0
    assert run(monkeypatch, server).exit_code == 0
    saved = json.loads((folder / ".crosswalk" / "folder.json").read_text(encoding="utf-8"))
    assert str(uuid.UUID(saved["folderKey"])) == saved["folderKey"]
    assert [scan["folderKey"] for scan in server.scans] == [saved["folderKey"]] * 2


def test_a_damaged_folder_file_is_replaced_with_a_new_key(folder: Path):
    path = folder / ".crosswalk" / "folder.json"
    path.parent.mkdir()
    path.write_text("{not json", encoding="utf-8")
    key = store.folder_key(folder)
    assert str(uuid.UUID(key)) == key
    assert store.folder_key(folder) == key
    path.write_text(json.dumps({"folderKey": "not-a-uuid"}), encoding="utf-8")
    assert store.folder_key(folder) != key


def test_everything_left_out_is_listed_with_its_reason(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    outside = folder.parent / "outside"
    write_csv(outside / "far.csv")
    write_csv(folder / "firms.csv")
    (folder / "notes.txt").write_text("not a dataset", encoding="utf-8")
    (folder / "README").write_text("no extension", encoding="utf-8")
    (folder / ".DS_Store").write_text("hidden files are passed over", encoding="utf-8")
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
    assert set(body) == {"folderKey", "folderName", "datasets", "notRead"}
    assert body["folderKey"] == store.folder_key(folder)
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
    assert opened == [f"{SERVER}/folder/?session=s1", DEVICE_URL, f"{SERVER}/folder/?session=s2"]
    assert server.commands_asked == ["s1", "s2"]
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
    assert server.commands_asked == ["s2"]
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
    rows = (
        []
        if rule is None
        else [
            {
                "id": "r1",
                "status": "confirmed",
                "createdBy": "user",
                "kind": "where",
                "expression": rule,
            }
        ]
    )
    return {
        "version": 1,
        "matches": [],
        "output": {
            "mainDatasetId": "d1",
            "rowUnit": "one case",
            "columns": [
                {
                    "id": "c1",
                    "status": "confirmed",
                    "createdBy": "user",
                    "name": "case",
                    "source": {
                        "kind": "column",
                        "from": {"datasetId": "d1", "column": "case_id"},
                        "viaMatch": None,
                    },
                }
            ],
            "rows": rows,
            "removeDuplicates": False,
            "order": [],
            "fileName": "cases_out",
            "format": "csv",
        },
    }


def test_an_estimate_reads_the_files_and_reports_counts(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    (folder / "cases.csv").write_text(CASES_CSV, encoding="utf-8")
    command = {
        "type": "estimate",
        "runId": "run-7",
        "plan": plan_keeping("not isblank([cases.csv].[gvkey])"),
        "datasets": [CASES],
    }
    server = Server([stream(READY, ("command", json.dumps(command)), STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    states = [body["state"] for _, body in server.reports]
    assert states[-1] == "estimated", server.reports
    final = server.reports[-1][1]
    assert final["result"]["rows"] == 2
    assert final["result"]["rowsAfterRules"] == [2]
    assert final["result"]["outputPath"] is None
    assert not (folder / "crosswalk_out").exists()


def test_a_run_writes_the_output_folder(folder: Path, monkeypatch, opened: list[str]):
    link()
    (folder / "cases.csv").write_text(CASES_CSV, encoding="utf-8")
    command = {"type": "run", "runId": "run-8", "plan": plan_keeping(), "datasets": [CASES]}
    server = Server([stream(READY, ("command", json.dumps(command)), STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    final = server.reports[-1][1]
    assert final["state"] == "succeeded", server.reports
    output = folder / final["result"]["outputPath"]
    assert output.read_text(encoding="utf-8").splitlines() == ["case", "A-1", "A-2", "A-3"]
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
    (folder / "cases.csv").write_text(CASES_CSV, encoding="utf-8")
    # Two firms share the key 001004, and the match is set to refuse a row with two partners.
    (folder / "firms.csv").write_text(FIRMS_CSV, encoding="utf-8")
    plan = plan_keeping()
    plan["matches"] = [
        {
            "id": "m1",
            "status": "confirmed",
            "createdBy": "user",
            "number": 1,
            "color": 0,
            "left": {"datasetId": "d1", "column": "gvkey"},
            "right": {"datasetId": "d2", "column": "gvkey"},
            "kind": "exact",
            "normalize": None,
            "confirmWith": None,
            "note": "",
            "unmatched": "keep",
            "multiple": "refuse",
        }
    ]
    command = {"type": "run", "runId": "run-9", "plan": plan, "datasets": [CASES, FIRMS]}
    server = Server([stream(READY, ("command", json.dumps(command)), STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    final = server.reports[-1][1]
    assert final["state"] == "failed"
    assert final["error"] == (
        "Match 1 found more than one partner in firms.csv for row 1 of cases.csv, "
        "and it is set to refuse that."
    )
    sent = json.dumps([body for _, body in server.reports])
    for value in ("A-1", "001004", "Northwind"):
        assert value not in sent
    # The files were read: the key that stopped the run is in the run's own log, on this machine.
    [log] = (folder / "crosswalk_out").glob("*/log.txt")
    assert "'001004' has 2 partners in firms.csv" in log.read_text(encoding="utf-8")


def test_a_plan_with_many_problems_is_reported_within_the_servers_limits(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    (folder / "cases.csv").write_text(CASES_CSV, encoding="utf-8")
    plan = plan_keeping()
    template = plan["output"]["columns"][0]
    plan["output"]["columns"] = [
        {
            **template,
            "id": f"c{number}",
            "name": f"a column whose source went away when the files changed {number}",
            "source": {
                **template["source"],
                "from": {"datasetId": "d1", "column": f"gone{number}"},
            },
        }
        for number in range(30)
    ]
    command = {"type": "run", "runId": "run-10", "plan": plan, "datasets": [CASES]}
    server = Server([stream(READY, ("command", json.dumps(command)), STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    assert server.refused == []
    final = server.reports[-1][1]
    assert final["state"] == "failed"
    assert final["error"].startswith('Output column "a column whose source went away')
    assert len(final["error"]) <= 2000


def test_a_long_error_is_cut_by_how_the_server_counts_characters(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    (folder / "cases.csv").write_text(CASES_CSV, encoding="utf-8")
    plan = plan_keeping()
    template = plan["output"]["columns"][0]
    # Each face takes two UTF-16 units, which is how the server counts a report's error.
    plan["output"]["columns"] = [
        {
            **template,
            "id": f"c{number}",
            "name": "\U0001f600" * 60 + str(number),
            "source": {
                **template["source"],
                "from": {"datasetId": "d1", "column": f"gone{number}"},
            },
        }
        for number in range(30)
    ]
    command = {"type": "run", "runId": "run-12", "plan": plan, "datasets": [CASES]}
    server = Server([stream(READY, ("command", json.dumps(command)), STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    assert server.refused == []
    final = server.reports[-1][1]
    assert final["state"] == "failed"
    assert final["error"].startswith('Output column "\U0001f600')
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
    command = {"type": "run", "runId": "run-11", "plan": plan_keeping(), "datasets": [CASES]}
    server = Server(
        [stream(READY, ("command", json.dumps(command)), STOP)],
        failing_states=frozenset({"succeeded"}),
    )
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    assert [body["state"] for _, body in server.reports] == ["running", "running"]
    assert "Crosswalk could not be told the run finished" in result.output
    assert "Wrote crosswalk_out/" in result.output
    assert len(list((folder / "crosswalk_out").glob("*/cases_out.csv"))) == 1


def test_a_command_it_does_not_know_is_named_and_passed_over(
    folder: Path, monkeypatch, opened: list[str]
):
    link()
    server = Server([stream(READY, ("command", '{"type": "dance"}'), ("command", "{"), STOP)])
    result = run(monkeypatch, server)
    assert result.exit_code == 0, result.output
    assert result.output.count("does not know") == 2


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
        return Client(SERVER, token, httpx.MockTransport(server))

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
    assert "Stopped. The folder is no longer connected." in result.output
