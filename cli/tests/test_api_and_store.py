import json
from contextlib import contextmanager
from pathlib import Path

import httpx
import pytest

from crosswalk_cli import store
from crosswalk_cli.api import (
    ApiError,
    Client,
    DeviceCode,
    Disconnected,
    Event,
    NotSignedIn,
    Refused,
    SessionGone,
    parse_command,
    user_agent,
)

SERVER = "http://crosswalk.test"
CODE = DeviceCode(
    device_code="device-123",
    user_code="ABCD1234",
    verification_uri=f"{SERVER}/device",
    verification_uri_complete=f"{SERVER}/device?user_code=ABCD1234",
    expires_in=600,
    interval=2,
)


def client(handler, token: str | None = None) -> Client:
    return Client(SERVER, token, transport=httpx.MockTransport(handler))


class Clock:
    def __init__(self) -> None:
        self.now = 0.0
        self.sleeps: list[float] = []

    def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.now += seconds

    def time(self) -> float:
        return self.now


def pending(error: str) -> httpx.Response:
    return httpx.Response(400, json={"error": error, "error_description": error})


def test_user_agent_names_the_cli():
    assert user_agent().startswith("crosswalk-cli/")
    assert "(" in user_agent()


def test_requests_carry_the_token_and_the_user_agent():
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen.update(request.headers)
        return httpx.Response(200, json={"email": "ada@example.com"})

    assert client(handler, "secret-token").me() == {"email": "ada@example.com"}
    assert seen["authorization"] == "Bearer secret-token"
    assert seen["user-agent"].startswith("crosswalk-cli/")


def test_device_code_request():
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/auth/device/code"
        assert json.loads(request.content) == {"client_id": "crosswalk-cli"}
        return httpx.Response(200, json=CODE.__dict__)

    assert client(handler).request_device_code() == CODE


def test_waiting_for_the_token_keeps_asking_and_slows_down_when_told():
    answers = iter(
        [
            pending("authorization_pending"),
            pending("slow_down"),
            pending("authorization_pending"),
            httpx.Response(200, json={"access_token": "the-token"}),
        ]
    )
    clock = Clock()
    token = client(lambda _request: next(answers)).wait_for_token(CODE, clock.sleep, clock.time)
    assert token == "the-token"
    assert clock.sleeps == [2, 2, 4, 4]


def test_waiting_stops_when_the_user_refuses():
    clock = Clock()
    with pytest.raises(ApiError, match="refused"):
        client(lambda _request: pending("access_denied")).wait_for_token(
            CODE, clock.sleep, clock.time
        )


def test_waiting_stops_when_the_code_runs_out():
    clock = Clock()
    with pytest.raises(ApiError, match="ran out"):
        client(lambda _request: pending("authorization_pending")).wait_for_token(
            CODE, clock.sleep, clock.time
        )
    assert clock.now >= CODE.expires_in


def test_a_token_the_server_does_not_know_is_not_signed_in():
    with pytest.raises(NotSignedIn):
        client(lambda _request: httpx.Response(401, json={"error": "no"})).me()


def test_server_errors_are_shown_in_the_servers_words():
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(400, json={"error": "folderName: Too small"})

    with pytest.raises(ApiError, match="folderName: Too small") as raised:
        client(handler, "t").open_session({})
    assert type(raised.value) is ApiError


def test_a_session_the_server_dropped_is_gone_and_a_busy_server_is_worth_retrying():
    def gone(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(404, json={"error": "This canvas is not open."})

    with pytest.raises(SessionGone, match="not open"):
        client(gone, "t").report("s1", {})

    def busy(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(503, json={"error": "Restarting."})

    with pytest.raises(Disconnected, match="Restarting"):
        client(busy, "t").open_session({})


def test_opening_a_session():
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.method == "POST"
        assert request.url.path == "/api/sessions"
        assert json.loads(request.content) == {"folderName": "data"}
        return httpx.Response(201, json={"sessionId": "s1", "url": "u", "needsApproval": True})

    session = client(handler, "t").open_session({"folderName": "data"})
    assert (session.id, session.url, session.needs_approval) == ("s1", "u", True)
    assert session.upgraded is None


def test_opening_a_session_gives_the_canvas_the_server_converted():
    converted = {"schemaVersion": 2, "name": "Firm panel"}

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            201,
            json={"sessionId": "s1", "url": "u", "needsApproval": False, "upgraded": converted},
        )

    assert client(handler, "t").open_session({"folderName": "data"}).upgraded == converted


def test_a_measure_is_answered_by_its_id():
    seen: list[tuple[str, object]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((request.url.path, json.loads(request.content)))
        return httpx.Response(200, json={"ok": True})

    client(handler, "t").answer_measure("s1", "m1", {"ok": False, "error": "No."})
    assert seen == [("/api/sessions/s1/measures/m1", {"ok": False, "error": "No."})]


def test_examples_are_answered_by_their_id():
    seen: list[tuple[str, object]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((request.url.path, json.loads(request.content)))
        return httpx.Response(200, json={"ok": True})

    client(handler, "t").answer_examples("s1", "e1", {"ok": False, "error": "No."})
    assert seen == [("/api/sessions/s1/examples/e1", {"ok": False, "error": "No."})]


def test_a_change_is_answered_by_its_id():
    seen: list[tuple[str, object]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((request.url.path, json.loads(request.content)))
        return httpx.Response(200, json={"ok": True})

    client(handler, "t").answer("s1", "c1", {"ok": True, "revision": 2, "updatedAt": "x"})
    assert seen == [("/api/sessions/s1/changes/c1", {"ok": True, "revision": 2, "updatedAt": "x"})]


def test_an_answer_that_is_not_crosswalks_is_a_connection_problem_not_a_crash():
    # A proxy or captive portal can answer with a page of its own.
    def page(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text="<html>Sign in to the Wi-Fi</html>")

    with pytest.raises(Disconnected, match="not Crosswalk's"):
        client(page, "t").open_session({})

    def odd(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(201, json={"sessionId": "s1"})

    with pytest.raises(Disconnected, match="unexpected form"):
        client(odd, "t").open_session({})


def socket_of(*texts: str, then: Exception | None = None, seen: list | None = None):
    """A dial that gives these messages and then closes, or fails with `then`."""

    @contextmanager
    def dial(url: str, headers: dict[str, str]):
        if seen is not None:
            seen.append((url, headers))

        def messages():
            yield from texts
            if then is not None:
                raise then

        yield messages()

    return dial


def test_the_commands_socket_is_asked_for_as_this_computer_and_read_message_by_message():
    seen: list = []
    dial = socket_of(
        '{"event": "ready"}',
        '{"event": "ping"}',
        '{"event": "command", "data": {"type": "stop", "reason": "x"}}',
        "not Crosswalk's",
        '{"data": "no name"}',
        seen=seen,
    )
    events = list(Client("https://crosswalk.test", "t", dial=dial).commands("s1"))
    assert events == [
        Event("ready", ""),
        Event("ping", ""),
        Event("command", '{"type": "stop", "reason": "x"}'),
    ]
    assert parse_command(events[2].data) == {"type": "stop", "reason": "x"}
    [(url, headers)] = seen
    # https becomes wss, and the socket carries the same token and name as every request.
    assert url == "wss://crosswalk.test/api/sessions/s1/commands"
    assert headers["authorization"] == "Bearer t"
    assert headers["user-agent"] == user_agent()


def test_a_refused_or_broken_commands_socket_says_what_happened():
    def refusing(status: int, body: bytes):
        @contextmanager
        def dial(url: str, headers: dict[str, str]):
            raise Refused(status, body)
            yield

        return dial

    def commands(dial) -> list[Event]:
        return list(Client(SERVER, "t", dial=dial).commands("s1"))

    with pytest.raises(NotSignedIn):
        commands(refusing(401, b"{}"))
    with pytest.raises(SessionGone, match="not open"):
        commands(refusing(404, b'{"error": "This canvas is not open."}'))
    with pytest.raises(Disconnected, match="restarting"):
        commands(refusing(503, b'{"error": "Crosswalk is restarting."}'))
    # A server that has moved on tells an older command to update, in its own words.
    with pytest.raises(ApiError, match="too old") as refused:
        commands(refusing(426, b'{"error": "This version of crosswalk is too old."}'))
    assert not isinstance(refused.value, Disconnected | SessionGone)
    with pytest.raises(ApiError, match=r"an error \(400\)"):
        commands(refusing(400, b"<html>"))
    with pytest.raises(Disconnected, match="went quiet"):
        commands(socket_of('{"event": "ready"}', then=TimeoutError()))
    with pytest.raises(Disconnected, match="dropped"):
        commands(socket_of('{"event": "ready"}', then=ConnectionResetError()))


def test_a_command_must_have_a_type_and_the_fields_its_type_needs():
    assert parse_command('{"type": "stop", "reason": "x"}') == {"type": "stop", "reason": "x"}
    # A type this version does not know is given back, for the command to say so.
    assert parse_command('{"type": "later"}') == {"type": "later"}
    for data in (
        "[]",
        '{"reason": "x"}',
        "{",
        '{"type": "stop"}',
        '{"type": "change", "changeId": "c1"}',
        '{"type": "run", "runId": "r", "plan": {}, "datasets": []}',
        '{"type": "estimate", "runId": 4, "plan": {}, "datasets": []}',
        '{"type": "measure", "measureId": "m1", "plan": {}, "datasets": []}',
        '{"type": "examples", "examplesId": "e1", "runFolder": "r", "stepId": "b", "kind": "both"}',
    ):
        with pytest.raises(ValueError):
            parse_command(data)


def test_an_unreachable_server_is_explained():
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    with pytest.raises(Disconnected, match="Is the server running"):
        client(handler, "t").me()


def test_tokens_in_a_file_are_kept_per_server(tmp_path: Path, monkeypatch):
    path = tmp_path / "nested" / "tokens.json"
    monkeypatch.setenv("CROSSWALK_TOKEN_FILE", str(path))
    assert store.load_token(SERVER) is None
    store.save_token(SERVER, "one")
    store.save_token("http://other.test", "two")
    assert store.load_token(SERVER) == "one"
    assert path.stat().st_mode & 0o777 == 0o600
    store.delete_token(SERVER)
    assert store.load_token(SERVER) is None
    assert store.load_token("http://other.test") == "two"
    store.delete_token(SERVER)


def test_server_url_precedence(monkeypatch):
    monkeypatch.delenv("CROSSWALK_SERVER", raising=False)
    assert store.server_url() == "https://crosswalk.nilaygautam.com"
    monkeypatch.setenv("CROSSWALK_SERVER", "http://env.test/")
    assert store.server_url() == "http://env.test"
    assert store.server_url("http://flag.test/") == "http://flag.test"


def test_ai_keys_are_read_only_on_a_run_command():
    keys = {"openrouter": {"apiKey": "sk-or-v1-made-up-key-0000000000"}}
    estimate = {"type": "estimate", "runId": "r1", "plan": {}, "datasets": [], "aiKeys": keys}
    assert "aiKeys" not in parse_command(json.dumps(estimate))
    run = {**estimate, "type": "run", "resume": None}
    assert parse_command(json.dumps(run))["aiKeys"] == keys
