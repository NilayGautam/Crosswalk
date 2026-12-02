"""The offline page server: who it answers, what it serves, and how the canvas changes through it.

Only the person's own tab may reach the server.
"""

from __future__ import annotations

import http.client
import json
import threading
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

from crosswalk_cli.offline import (
    CARD_GAP,
    CARD_WIDTH,
    PageServer,
    Session,
    place_cards,
    send_scan,
)

NOW = "2026-11-28T10:00:00.000Z"
CARD = {
    "key": "people.csv",
    "name": "people.csv",
    "path": "people.csv",
    "sheet": None,
    "format": "csv",
    "columns": [{"name": "id"}, {"name": "firm"}, {"name": "state"}],
}


class FakeHost:
    """Saves into memory the way the command saves into canvas.json."""

    worker = measures = examples = pairs = None

    def __init__(self) -> None:
        self.saved: list[dict[str, Any]] = []
        self.revision = 0

    def save(self, change: dict[str, Any]) -> dict[str, Any]:
        self.saved.append(change)
        if change["kind"] == "plan":
            if change["revision"] != self.revision:
                return {"ok": False, "stale": True, "error": "stale"}
            self.revision += 1
        return {"ok": True, "updatedAt": NOW, "revision": self.revision}


def open_body() -> dict[str, Any]:
    return {
        "folderName": "sample",
        "takenNames": [],
        "canvas": None,
        "datasets": [CARD],
        "notRead": [],
        "changedKeys": [],
        "missingKeys": [],
        "incompleteRun": None,
    }


@pytest.fixture
def page(tmp_path: Path) -> Iterator[tuple[PageServer, FakeHost]]:
    (tmp_path / "canvas").mkdir()
    (tmp_path / "canvas" / "index.html").write_text("<h1>The canvas</h1>")
    (tmp_path / "404.html").write_text("<h1>Missing</h1>")
    (tmp_path.parent / "outside-secret.txt").write_text("secret")
    host = FakeHost()
    server = PageServer(Session("s1", open_body(), host), tmp_path)
    server.start()
    yield server, host
    server.stop()


def ask(
    server: PageServer,
    method: str,
    path: str,
    *,
    body: dict[str, Any] | None = None,
    cookie: str | None = None,
    host: str | None = None,
    origin: str | None = "own",
) -> tuple[int, dict[str, str], bytes]:
    connection = http.client.HTTPConnection("127.0.0.1", server.port, timeout=5)
    headers = {"Host": host or f"127.0.0.1:{server.port}"}
    if cookie:
        headers["Cookie"] = cookie
    if origin == "own":
        origin = f"http://127.0.0.1:{server.port}"
    if origin and method != "GET":
        headers["Origin"] = origin
    data = None if body is None else json.dumps(body)
    if data is not None:
        headers["Content-Type"] = "application/json"
    connection.request(method, path, body=data, headers=headers)
    response = connection.getresponse()
    content = response.read()
    result = (response.status, {k.lower(): v for k, v in response.getheaders()}, content)
    connection.close()
    return result


def enter(server: PageServer, session: str = "s1") -> str:
    """Opens the canvas address as a browser does and returns the cookie it was given."""
    key = server.entry_url().split("?key=")[1]
    status, headers, _ = ask(server, "GET", f"/?key={key}")
    assert status == 302
    assert headers["location"] == f"/canvas/?session={session}"
    return headers["set-cookie"].split(";")[0]


def test_the_entry_address_gives_one_cookie_and_works_once(page) -> None:
    server, _ = page
    url = server.entry_url()
    key = url.split("?key=")[1]
    status, headers, _ = ask(server, "GET", f"/?key={key}")
    assert status == 302
    assert "HttpOnly" in headers["set-cookie"]
    assert "SameSite=Strict" in headers["set-cookie"]
    assert ask(server, "GET", f"/?key={key}")[0] == 403


def test_no_cookie_a_wrong_key_or_a_wrong_host_gets_nothing(page) -> None:
    server, _ = page
    cookie = enter(server)
    assert ask(server, "GET", "/canvas/?session=s1")[0] == 403
    assert ask(server, "GET", "/?key=not-a-key")[0] == 403
    assert ask(server, "GET", "/api/sessions/s1", cookie=f"{server.cookie_name}=wrong")[0] == 403
    assert ask(server, "GET", "/api/sessions/s1", cookie=cookie, host="evil.example")[0] == 403
    assert ask(server, "GET", "/api/sessions/s1", cookie=cookie)[0] == 200


def test_a_change_from_another_origin_is_refused_and_changes_nothing(page) -> None:
    server, host = page
    cookie = enter(server)
    for origin in ("http://evil.example", None):
        status, _, _ = ask(
            server,
            "POST",
            "/api/sessions/s1/approve",
            body={"name": "sample", "confidentialKeys": []},
            cookie=cookie,
            origin=origin,
        )
        assert status == 403
    assert host.saved == []


def test_the_page_is_served_and_nothing_outside_its_folder(page) -> None:
    server, _ = page
    cookie = enter(server)
    status, headers, body = ask(server, "GET", "/canvas/", cookie=cookie)
    assert (status, body) == (200, b"<h1>The canvas</h1>")
    assert headers["x-frame-options"] == "DENY"
    status, _, body = ask(server, "GET", "/nothing/here", cookie=cookie)
    assert (status, body) == (404, b"<h1>Missing</h1>")
    for sneaky in ("/../outside-secret.txt", "/%2e%2e/outside-secret.txt"):
        status, _, body = ask(server, "GET", sneaky, cookie=cookie)
        assert b"secret" not in body


def test_addresses_that_only_the_hosted_server_has_are_not_found(page) -> None:
    server, _ = page
    cookie = enter(server)
    for path in ("/api/sessions/s1/commands", "/api/sessions/s1/chat", "/api/sessions/s1/keys"):
        assert ask(server, "GET", path, cookie=cookie)[0] == 404
    assert ask(server, "POST", "/api/sessions/s1/chat", body={}, cookie=cookie)[0] == 404
    assert ask(server, "GET", "/api/sessions/other", cookie=cookie)[0] == 404


def test_approving_puts_the_datasets_on_a_canvas_once_and_saves_a_plan(page) -> None:
    server, host = page
    cookie = enter(server)
    view = json.loads(ask(server, "GET", "/api/sessions/s1", cookie=cookie)[2])
    assert view["stage"] == "approve"
    approve = {"name": "sample", "confidentialKeys": ["people.csv"]}
    status, _, _ = ask(server, "POST", "/api/sessions/s1/approve", body=approve, cookie=cookie)
    assert status == 200
    created = host.saved[0]["canvas"]
    assert created["datasets"][0]["confidential"] is True
    assert (created["datasets"][0]["x"], created["datasets"][0]["y"]) == (0, 0)
    again = ask(server, "POST", "/api/sessions/s1/approve", body=approve, cookie=cookie)
    assert again[0] == 409
    plan = {"version": 2, "cards": [], "links": [], "outputs": [], "marks": []}
    put = {"plan": plan, "revision": 0}
    status, _, body = ask(server, "PUT", "/api/sessions/s1/plan", body=put, cookie=cookie)
    assert status == 200
    assert json.loads(body)["revision"] == 1
    stale = ask(server, "PUT", "/api/sessions/s1/plan", body=put, cookie=cookie)
    assert stale[0] == 409
    assert "changed somewhere else" in json.loads(stale[2])["error"]


def test_a_request_that_is_not_a_json_object_is_refused_and_saves_nothing(page) -> None:
    server, host = page
    cookie = enter(server)
    connection = http.client.HTTPConnection("127.0.0.1", server.port, timeout=5)
    headers = {
        "Host": f"127.0.0.1:{server.port}",
        "Origin": f"http://127.0.0.1:{server.port}",
        "Cookie": cookie,
    }
    for body in ("abc", "[1]"):
        connection.request("POST", "/api/sessions/s1/approve", body=body, headers=headers)
        response = connection.getresponse()
        response.read()
        assert response.status == 400
    connection.close()
    assert host.saved == []


def test_a_new_card_takes_the_first_free_spot_and_an_old_one_keeps_its_place() -> None:
    old = {**CARD, "id": "a", "x": 0, "y": 0, "confidential": False, "updatedAt": NOW}
    other = {**CARD, "key": "firms.csv", "name": "firms.csv"}
    sent = send_scan([old], [CARD, other], set(), NOW, new_id=lambda: "b")
    assert [(d["id"], d["x"], d["y"]) for d in sent] == [
        ("a", 0, 0),
        ("b", CARD_WIDTH + CARD_GAP, 0),
    ]
    assert place_cards([], [100]) == [(0, 0)]


SEND_SCAN = Path(__file__).parents[2] / "packages" / "contract" / "fixtures" / "send-scan.json"


@pytest.mark.parametrize(
    "case", json.loads(SEND_SCAN.read_text())["cases"], ids=lambda c: c["name"]
)
def test_a_scan_lands_where_the_hosted_server_puts_it(case) -> None:
    """The same cases apps/api/test/send-scan.test.ts runs against sendScan in TypeScript."""
    sent = send_scan(
        case["existing"], case["cards"], set(case["confidential"]), case["now"], lambda: "<new>"
    )
    assert sent == case["expected"]


def test_two_canvases_open_in_one_browser_keep_their_own_cookies(tmp_path: Path) -> None:
    """Cookies are shared by every port of 127.0.0.1, so the second must not replace the first."""
    (tmp_path / "canvas").mkdir()
    (tmp_path / "canvas" / "index.html").write_text("page")
    first = PageServer(Session("one", open_body(), FakeHost()), tmp_path)
    second = PageServer(Session("two", open_body(), FakeHost()), tmp_path)
    first.start()
    second.start()
    try:
        # A browser keeps one cookie per name, whatever the port, so the later one replaces.
        jar = dict(cookie.split("=", 1) for cookie in (enter(first, "one"), enter(second, "two")))
        both = "; ".join(f"{name}={value}" for name, value in jar.items())
        assert ask(first, "GET", "/api/sessions/one", cookie=both)[0] == 200
        assert ask(second, "GET", "/api/sessions/two", cookie=both)[0] == 200
        # One canvas's cookie does not open the other.
        assert ask(second, "GET", "/api/sessions/two", cookie=enter(first, "one"))[0] == 403
        assert len(jar) == 2
    finally:
        first.stop()
        second.stop()


def test_a_plan_that_does_not_follow_the_contract_is_refused_before_any_work(page) -> None:
    server, host = page
    cookie = enter(server)
    ask(
        server,
        "POST",
        "/api/sessions/s1/approve",
        body={"name": "sample", "confidentialKeys": []},
        cookie=cookie,
    )
    saved = len(host.saved)
    broken = {"version": 2, "cards": "none"}
    for method, path, body in (
        ("PUT", "/plan", {"plan": broken, "revision": 0}),
        ("POST", "/runs", {"kind": "run", "plan": broken}),
        ("POST", "/measure", {"plan": broken, "what": "rows"}),
        ("POST", "/pairs", {"plan": broken, "what": "pairs"}),
    ):
        status, _, answer = ask(server, method, f"/api/sessions/s1{path}", body=body, cookie=cookie)
        assert status == 400, path
        assert "expected form" in json.loads(answer)["error"]
    assert len(host.saved) == saved


def test_once_stopping_begins_no_change_is_taken_and_a_saved_one_stays(page) -> None:
    server, host = page
    cookie = enter(server)
    approve = {"name": "sample", "confidentialKeys": []}
    assert ask(server, "POST", "/api/sessions/s1/approve", body=approve, cookie=cookie)[0] == 200
    server.session.refuse_new_work()
    plan = {"version": 2, "cards": [], "links": [], "outputs": [], "marks": []}
    status, _, body = ask(
        server, "PUT", "/api/sessions/s1/plan", body={"plan": plan, "revision": 0}, cookie=cookie
    )
    assert status == 409
    assert "stopping" in json.loads(body)["error"]
    assert [change["kind"] for change in host.saved] == ["create"]
    assert ask(server, "GET", "/api/sessions/s1", cookie=cookie)[0] == 200


class SlowWorker:
    """A worker whose hand-over is held open, to see what shutdown does meanwhile."""

    def __init__(self) -> None:
        self.stopping_began_during_handover: bool | None = None
        self.began: threading.Thread | None = None
        self.session: Session | None = None

    def submit(self, command: dict[str, Any], report) -> None:
        assert self.session is not None
        began = threading.Thread(target=self.session.refuse_new_work)
        began.start()
        began.join(0.3)
        # Shutdown has to wait for a job being handed over, or it would miss it.
        self.stopping_began_during_handover = not began.is_alive()
        self.began = began


def started_session() -> tuple[Session, SlowWorker]:
    host = FakeHost()
    worker = SlowWorker()
    host.worker = host.measures = worker
    session = Session("s1", open_body(), host)
    worker.session = session
    session.approve({"name": "sample", "confidentialKeys": []})
    return session, worker


def test_stopping_waits_for_a_run_being_handed_to_the_worker() -> None:
    session, worker = started_session()
    plan = {"version": 2, "cards": [], "links": [], "outputs": [], "marks": []}
    assert session.start_run({"kind": "run", "plan": plan})[0] == 201
    assert worker.stopping_began_during_handover is False
    worker.began.join(2)
    assert session.start_run({"kind": "run", "plan": plan}) == (
        409,
        {"error": "crosswalk is stopping, so nothing more can be changed."},
    )


def test_stopping_waits_for_a_measure_being_handed_to_the_worker() -> None:
    session, worker = started_session()
    plan = {"version": 2, "cards": [], "links": [], "outputs": [], "marks": []}
    threading.Thread(
        target=lambda: session.measure({"plan": plan, "what": "rows"}), daemon=True
    ).start()
    deadline = time.monotonic() + 3
    while worker.stopping_began_during_handover is None and time.monotonic() < deadline:
        time.sleep(0.01)
    assert worker.stopping_began_during_handover is False


def test_both_tabs_get_the_stop_report_on_their_own_stream_even_when_one_is_slow(page) -> None:
    server, _ = page
    cookie = enter(server)
    session = server.session
    session.run = {"id": "r1", "state": "running", "kind": "run", "error": None}
    seen: dict[int, Any] = {}
    connected = threading.Barrier(3)

    def tab(number: int, delay: float) -> None:
        stream = http.client.HTTPConnection("127.0.0.1", server.port, timeout=10)
        headers = {"Host": f"127.0.0.1:{server.port}", "Cookie": cookie}
        stream.request("GET", "/api/sessions/s1/events", headers=headers)
        events = stream.getresponse()
        connected.wait(5)
        name = ""
        while True:
            line = events.readline()
            if not line:
                return
            line = line.decode().strip()
            if line.startswith("event: "):
                name = line[len("event: ") :]
            elif line.startswith("data: ") and name == "ended":
                time.sleep(delay)
                seen[number] = json.loads(line[len("data: ") :])["run"]

    tabs = [
        threading.Thread(target=tab, args=(1, 0), daemon=True),
        threading.Thread(target=tab, args=(2, 0.5), daemon=True),
    ]
    for thread in tabs:
        thread.start()
    connected.wait(5)
    deadline = time.monotonic() + 3
    while not session.has_listeners() and time.monotonic() < deadline:
        time.sleep(0.01)
    session.refuse_new_work()
    session.report(
        {"runId": "r1", "state": "failed", "step": "", "result": None, "error": "Stopped."}
    )
    server.stop()
    for thread in tabs:
        thread.join(3)
    assert {n: (run["state"], run["error"]) for n, run in seen.items()} == {
        1: ("failed", "Stopped."),
        2: ("failed", "Stopped."),
    }


def test_stopping_a_page_whose_listener_never_started_returns() -> None:
    server = PageServer(Session("s1", open_body(), FakeHost()), Path())
    stopped = threading.Event()

    def stop() -> None:
        server.stop()
        stopped.set()

    threading.Thread(target=stop, daemon=True).start()
    assert stopped.wait(3)


def test_stopping_after_the_serving_thread_failed_to_start_returns() -> None:
    server = PageServer(Session("s1", open_body(), FakeHost()), Path())
    real_start = threading.Thread.start

    def interrupted(self) -> None:
        raise KeyboardInterrupt

    threading.Thread.start = interrupted  # type: ignore[method-assign]
    try:
        with pytest.raises(KeyboardInterrupt):
            server.start()
    finally:
        threading.Thread.start = real_start  # type: ignore[method-assign]
    stopped = threading.Event()

    def stop() -> None:
        server.stop()
        stopped.set()

    threading.Thread(target=stop, daemon=True).start()
    assert stopped.wait(3)


def test_an_idle_stop_sends_no_run_so_tabs_keep_what_they_show(page) -> None:
    server, _ = page
    session = server.session
    session.run = {"id": "r0", "state": "estimated", "kind": "estimate", "error": None}
    session.refuse_new_work()
    session.close()
    assert session.interrupted_run() == (200, {"run": None})
