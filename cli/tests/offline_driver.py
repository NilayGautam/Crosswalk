# ruff: noqa: E402
"""Played by test_offline_command.py in a fresh interpreter: the real command, offline, with
its outbound connections and AI imports watched from before anything is imported."""

import http.client
import json
import socket
import sys
import time
from pathlib import Path
from urllib.parse import urlsplit

reached, loaded = [], []
LOOPBACK = ("127.0.0.1", "localhost", "::1")

real_connect = socket.socket.connect


def connect(self, address):
    host = address[0] if isinstance(address, tuple) else str(address)
    if host not in LOOPBACK and not str(host).startswith("/"):
        reached.append(str(address))
        raise ConnectionRefusedError(str(address))
    return real_connect(self, address)


socket.socket.connect = connect
real_lookup = socket.getaddrinfo


def lookup(host, *args, **kwargs):
    if host not in LOOPBACK:
        reached.append(str(host))
        raise socket.gaierror(str(host))
    return real_lookup(host, *args, **kwargs)


socket.getaddrinfo = lookup


class Refuse:
    def find_spec(self, name, path=None, target=None):
        if name.split(".")[0] == "anthropic" or name in (
            "crosswalk_runtime.ai.claude",
            "crosswalk_runtime.ai.openrouter",
        ):
            loaded.append(name)
            raise ImportError(name)


sys.meta_path.insert(0, Refuse())

from typer.testing import CliRunner

from crosswalk_cli import app as cli
from crosswalk_cli.offline import PageServer

page = Path(sys.argv[1])
plan_text = sys.argv[2]
result = {}

cli.PAGE = page
cli.PageServer = lambda session: PageServer(session, page)


def tab(self):
    server = self.page
    parts = urlsplit(server.entry_url())
    host = parts.netloc
    conn = http.client.HTTPConnection(parts.hostname, parts.port, timeout=10)

    def call(method, path, body=None, cookie=None):
        headers = {"Host": host, "Origin": f"http://{host}"}
        if cookie:
            headers["Cookie"] = cookie
        if body is not None:
            headers["Content-Type"] = "application/json"
        conn.request(method, path, body=None if body is None else json.dumps(body), headers=headers)
        response = conn.getresponse()
        data = response.read()
        return response, (json.loads(data) if data and data[:1] in b"{[" else None)

    entered, _ = call("GET", f"/?{parts.query}")
    cookie = entered.getheader("Set-Cookie").split(";")[0]
    session = entered.getheader("Location").split("session=")[1]
    base = f"/api/sessions/{session}"
    assert (
        call("POST", f"{base}/approve", {"name": "people", "confidentialKeys": []}, cookie)[
            0
        ].status
        == 200
    )
    _, view = call("GET", base, None, cookie)
    dataset = view["canvas"]["datasets"][0]["id"]
    plan = json.loads(plan_text.replace("DATASET", dataset))
    saved, _ = call("PUT", f"{base}/plan", {"plan": plan, "revision": 0}, cookie)
    assert saved.status == 200, saved.status

    def go(kind):
        started, body = call("POST", f"{base}/runs", {"kind": kind, "plan": plan}, cookie)
        assert started.status == 201, (started.status, body)
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            _, latest = call("GET", f"{base}/runs/latest", None, cookie)
            if latest["run"]["state"] in ("estimated", "succeeded", "failed"):
                break
            time.sleep(0.1)
        return latest["run"]

    estimate = go("estimate")
    result["estimate"] = estimate["state"]
    result["estimate_error"] = estimate["error"]
    run = go("run")
    result["state"] = run["state"]
    result["error"] = run["error"]
    raise KeyboardInterrupt


cli.OfflineConnection.wait = tab
out = CliRunner().invoke(cli.app, ["--offline", "--all", "--no-browser"])
result["exit"] = out.exit_code
result["reached"] = reached
result["blocked"] = loaded
result["ai_modules"] = sorted(m for m in sys.modules if m.split(".")[0] == "anthropic")
print("RESULT", json.dumps(result))
