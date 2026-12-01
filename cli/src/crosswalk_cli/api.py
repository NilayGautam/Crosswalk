"""Everything the CLI says to the Crosswalk server."""

from __future__ import annotations

import json
import platform
import re
import socket
import time
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass

import httpx

from crosswalk_cli import __version__

CLIENT_ID = "crosswalk-cli"
DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code"
TIMEOUT_SECONDS = 60.0
# The server sends a heartbeat every 20 seconds, so a stream that says nothing
# for this long has gone.
STREAM_SILENCE_SECONDS = 60.0


class ApiError(Exception):
    """Something the user can act on. The message is shown as it is."""


class NotSignedIn(ApiError):
    """The server does not know this computer's token, or there is none."""


class SessionGone(ApiError):
    """The server no longer holds this session."""


class Disconnected(ApiError):
    """The connection to the server failed or ended. Trying again may work."""


def user_agent() -> str:
    """Names this machine, so a linked device can be recognized in the web app."""
    host = socket.gethostname().removesuffix(".local")
    host = re.sub(r"[^\w .'-]", "", host).strip() or "This computer"
    system = {"Darwin": "macOS"}.get(platform.system(), platform.system() or "Unknown")
    return f"crosswalk-cli/{__version__} ({host}; {system})"


@dataclass(frozen=True)
class DeviceCode:
    device_code: str
    user_code: str
    verification_uri: str
    verification_uri_complete: str
    expires_in: int
    interval: int


@dataclass(frozen=True)
class Session:
    id: str
    url: str
    # True when the browser names the canvas or sends changed files before it opens.
    needs_approval: bool
    # The canvas the command sent, converted from the shape saved before Canvas tools,
    # for the command to save; None when nothing was converted.
    upgraded: dict | None = None


@dataclass(frozen=True)
class Event:
    """One server-sent event: its name and its data."""

    name: str
    data: str


class Client:
    def __init__(
        self,
        server: str,
        token: str | None = None,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        self.server = server
        headers = {"user-agent": user_agent()}
        if token:
            headers["authorization"] = f"Bearer {token}"
        self._http = httpx.Client(
            base_url=server, headers=headers, timeout=TIMEOUT_SECONDS, transport=transport
        )

    def close(self) -> None:
        self._http.close()

    def _send(self, method: str, path: str, body: object | None = None) -> httpx.Response:
        try:
            return self._http.request(method, path, json=body)
        except httpx.ConnectError as error:
            raise Disconnected(
                f"Could not reach Crosswalk at {self.server}. Is the server running?"
            ) from error
        except httpx.TimeoutException as error:
            raise Disconnected(f"Crosswalk at {self.server} took too long to answer.") from error
        except httpx.TransportError as error:
            raise Disconnected(f"The connection to Crosswalk at {self.server} failed.") from error

    def _json(self, method: str, path: str, body: object | None = None) -> dict:
        response = self._send(method, path, body)
        _raise_for(response)
        try:
            answer = response.json()
        except ValueError:
            raise Disconnected(
                f"Crosswalk at {self.server} answered with something that is not Crosswalk's."
            ) from None
        if not isinstance(answer, dict):
            raise Disconnected(f"Crosswalk at {self.server} answered in an unexpected form.")
        return answer

    # Linking

    def request_device_code(self) -> DeviceCode:
        response = self._send("POST", "/api/auth/device/code", {"client_id": CLIENT_ID})
        if response.is_error:
            raise ApiError(_message(response))
        return DeviceCode(**response.json())

    def wait_for_token(
        self,
        code: DeviceCode,
        sleep: Callable[[float], None] = time.sleep,
        clock: Callable[[], float] = time.monotonic,
    ) -> str:
        """Ask for the token until the user approves, refuses, or the code runs out."""
        interval = float(code.interval)
        deadline = clock() + code.expires_in
        while clock() < deadline:
            sleep(interval)
            response = self._send(
                "POST",
                "/api/auth/device/token",
                {
                    "grant_type": DEVICE_GRANT,
                    "device_code": code.device_code,
                    "client_id": CLIENT_ID,
                },
            )
            if response.is_success:
                return response.json()["access_token"]
            error = _error_code(response)
            if error == "authorization_pending":
                continue
            if error == "slow_down":
                interval += 2
                continue
            if error == "access_denied":
                raise ApiError("The request was refused in the browser. Nothing was linked.")
            if error == "expired_token":
                break
            raise ApiError(_message(response))
        raise ApiError("The code ran out before it was confirmed. Run crosswalk again.")

    def me(self) -> dict:
        return self._json("GET", "/api/me")

    # The live session, as packages/contract/src/folder.ts describes it

    def open_session(self, body: dict) -> Session:
        answer = self._json("POST", "/api/sessions", body)
        try:
            upgraded = answer.get("upgraded")
            return Session(
                str(answer["sessionId"]),
                str(answer["url"]),
                bool(answer["needsApproval"]),
                upgraded if isinstance(upgraded, dict) else None,
            )
        except KeyError:
            raise Disconnected("Crosswalk answered in an unexpected form.") from None

    def commands(self, session_id: str) -> Iterator[Event]:
        """The session's events, as they arrive, until the stream ends.

        Raises Disconnected when the connection fails or goes quiet, and
        NotSignedIn or SessionGone when the server refuses it.
        """
        timeout = httpx.Timeout(TIMEOUT_SECONDS, read=STREAM_SILENCE_SECONDS)
        path = f"/api/sessions/{session_id}/commands"
        try:
            with self._http.stream("GET", path, timeout=timeout) as response:
                if response.is_error:
                    response.read()
                    _raise_for(response)
                yield from read_events(response.iter_lines())
        except httpx.TransportError as error:
            raise Disconnected(f"The connection to Crosswalk at {self.server} dropped.") from error

    def report(self, session_id: str, body: dict) -> None:
        self._json("POST", f"/api/sessions/{session_id}/reports", body)

    def answer(self, session_id: str, change_id: str, body: dict) -> None:
        """Tells the server a change was saved, or why it was not."""
        self._json("POST", f"/api/sessions/{session_id}/changes/{change_id}", body)

    def answer_measure(self, session_id: str, measure_id: str, body: dict) -> None:
        """Gives the server a measure's counts, or why there are none. Never a key or a cell."""
        self._json("POST", f"/api/sessions/{session_id}/measures/{measure_id}", body)

    def answer_examples(self, session_id: str, examples_id: str, body: dict) -> None:
        """Gives the server the examples' file name and counts, or why there are none.

        Never a value.
        """
        self._json("POST", f"/api/sessions/{session_id}/examples/{examples_id}", body)

    def answer_pairs(self, session_id: str, pairs_id: str, body: dict) -> None:
        """Gives the server the sample pairs' file name and counts, or why there are none.

        Never a value.
        """
        self._json("POST", f"/api/sessions/{session_id}/pairs/{pairs_id}", body)


def read_events(lines: Iterable[str]) -> Iterator[Event]:
    """Server-sent events from the lines of a stream."""
    name = "message"
    data: list[str] = []
    for line in lines:
        if line == "":
            if data or name != "message":
                yield Event(name, "\n".join(data))
            name, data = "message", []
        elif line.startswith(":"):
            continue
        else:
            field, _, value = line.partition(":")
            value = value.removeprefix(" ")
            if field == "event":
                name = value
            elif field == "data":
                data.append(value)


# The fields each command must carry, as commandSchema in folder.ts gives them.
_COMMAND_FIELDS: dict[str, dict[str, type | tuple[type, ...]]] = {
    "change": {"changeId": str, "change": dict},
    "estimate": {"runId": str, "plan": dict, "datasets": list},
    "run": {"runId": str, "plan": dict, "datasets": list, "resume": (str, type(None))},
    "measure": {"measureId": str, "plan": dict, "datasets": list, "request": dict},
    "examples": {"examplesId": str, "runFolder": str, "stepId": str, "kind": str, "count": int},
    "pairs": {"pairsId": str, "plan": dict, "datasets": list, "request": dict},
    "stop": {"reason": str},
}


def parse_command(data: str) -> dict:
    """The command a `command` event carries, with the fields its type needs.

    Raises ValueError when it is not one, or when a field is missing or of the
    wrong kind. A type this version does not know is given back as it is.
    """
    command = json.loads(data)
    if not isinstance(command, dict) or not isinstance(command.get("type"), str):
        raise ValueError("A command has no type.")
    for field, kind in _COMMAND_FIELDS.get(command["type"], {}).items():
        if field not in command or not isinstance(command[field], kind):
            raise ValueError(f"A {command['type']} command has no {field}.")
    # The AI keys a run is handed ride on the run command alone, and are taken
    # off it before it is kept (runs.Job). Any other command loses them here.
    if command["type"] != "run":
        command.pop("aiKeys", None)
    return command


def _raise_for(response: httpx.Response) -> None:
    if response.status_code == 401:
        raise NotSignedIn("This computer is not linked to Crosswalk.")
    if response.status_code == 404 and "/api/sessions/" in response.request.url.path:
        raise SessionGone(_message(response))
    if response.status_code >= 500 or response.status_code in (408, 429):
        raise Disconnected(_message(response))
    if response.is_error:
        raise ApiError(_message(response))


def _error_code(response: httpx.Response) -> str | None:
    try:
        return response.json().get("error")
    except ValueError:
        return None


def _message(response: httpx.Response) -> str:
    try:
        body = response.json()
    except ValueError:
        body = {}
    detail = body.get("error_description") or body.get("message") or body.get("error")
    if isinstance(detail, str) and detail:
        return detail
    return f"Crosswalk answered with an error ({response.status_code})."
