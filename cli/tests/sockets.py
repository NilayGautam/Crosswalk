"""The commands socket, for tests: a stand-in server's stream of events, given as a socket's."""

from __future__ import annotations

import json
from collections.abc import Callable, Iterable, Iterator
from contextlib import contextmanager

import httpx

from crosswalk_cli.api import Dial, Refused


def read_events(lines: Iterable[str]) -> Iterator[tuple[str, str]]:
    """The events a stand-in's stream holds, as (name, data), from its lines."""
    name = "message"
    data: list[str] = []
    for line in lines:
        if line == "":
            if data or name != "message":
                yield name, "\n".join(data)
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


def dial_through(server: Callable[[httpx.Request], httpx.Response]) -> Dial:
    """Opens the commands socket on a stand-in server.

    The stand-in answers the socket's request as it answers any other, with
    the events to send as a stream. Each event goes to the command as the
    real server's socket sends it: JSON text with the event's name and data.
    An error the stand-in raises is the connection failing.
    """

    @contextmanager
    def dial(url: str, headers: dict[str, str]) -> Iterator[Iterator[str]]:
        request = httpx.Request("GET", f"http{url.removeprefix('ws')}", headers=headers)
        try:
            response = server(request)
        except httpx.TransportError as error:
            raise ConnectionError(str(error)) from error
        if response.is_error:
            response.read()
            raise Refused(response.status_code, response.content)

        def messages() -> Iterator[str]:
            try:
                for name, data in read_events(response.iter_lines()):
                    try:
                        yield json.dumps({"event": name, "data": json.loads(data)})
                    except ValueError:
                        # Not JSON: sent as it is, for the command to refuse.
                        yield json.dumps({"event": name, "data": data} if data else {"event": name})
            except httpx.ReadTimeout as error:
                raise TimeoutError(str(error)) from error
            except httpx.TransportError as error:
                raise ConnectionError(str(error)) from error

        yield messages()

    return dial
