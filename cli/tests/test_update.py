"""The check for a newer release at every start, and the question it raises (CROS-74, part 1)."""

from __future__ import annotations

import threading
import time
from pathlib import Path

import httpx
import pytest
from typer.testing import CliRunner

from crosswalk_cli import app as cli
from crosswalk_cli import picker, store, update

TAG = "https://github.com/NilayGautam/Crosswalk/releases/tag/v{}"


def redirect_to(version: str, seen: list[httpx.Request] | None = None) -> httpx.MockTransport:
    def answer(request: httpx.Request) -> httpx.Response:
        if seen is not None:
            seen.append(request)
        return httpx.Response(302, headers={"location": TAG.format(version)})

    return httpx.MockTransport(answer)


def test_a_higher_release_is_found_and_an_equal_or_lower_one_is_not():
    assert update.newer_release("0.6.1", transport=redirect_to("0.7.0")) == "0.7.0"
    assert update.newer_release("0.6.1", transport=redirect_to("0.6.1")) is None
    assert update.newer_release("0.6.1", transport=redirect_to("0.6.0")) is None
    # Numbers, not text: 0.10.0 is newer than 0.9.1.
    assert update.newer_release("0.9.1", transport=redirect_to("0.10.0")) == "0.10.0"


def test_an_answer_that_cannot_be_read_goes_on_without_a_message():
    def broken(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("no route")

    assert update.newer_release("0.6.1", transport=httpx.MockTransport(broken)) is None
    page = httpx.MockTransport(lambda request: httpx.Response(200, text="<html>"))
    assert update.newer_release("0.6.1", transport=page) is None
    odd = httpx.MockTransport(
        lambda request: httpx.Response(302, headers={"location": TAG.format("banana")})
    )
    assert update.newer_release("0.6.1", transport=odd) is None


def test_a_setting_httpx_cannot_use_prints_no_thread_traceback(monkeypatch):
    # A SOCKS proxy without its library or an unreadable certificate file raise ImportError or
    # OSError, not an httpx error.
    thrown: list[object] = []
    monkeypatch.setattr(threading, "excepthook", thrown.append)

    def refuses(request: httpx.Request) -> httpx.Response:
        raise ImportError("socksio is not installed")

    assert update.newer_release("0.6.1", transport=httpx.MockTransport(refuses)) is None
    assert thrown == []


def test_the_request_names_only_the_command_and_its_version():
    seen: list[httpx.Request] = []
    update.newer_release("0.6.1", transport=redirect_to("0.7.0", seen))
    [request] = seen
    assert str(request.url) == "https://github.com/NilayGautam/Crosswalk/releases/latest"
    assert request.headers["user-agent"] == "crosswalk-cli/0.6.1"
    assert set(request.headers) <= {"host", "accept", "accept-encoding", "connection", "user-agent"}


def test_a_lookup_that_hangs_holds_the_start_up_only_for_the_limit(monkeypatch):
    monkeypatch.setattr(update, "LIMIT_SECONDS", 0.2)

    def hang(request: httpx.Request) -> httpx.Response:
        time.sleep(2)
        return httpx.Response(302, headers={"location": TAG.format("9.0.0")})

    started = time.monotonic()
    assert update.newer_release("0.6.1", transport=httpx.MockTransport(hang)) is None
    assert time.monotonic() - started < 1.0


def test_only_a_release_on_the_hosted_server_looks_for_an_update():
    assert update.applies(store.DEFAULT_SERVER, version="0.6.1")
    assert not update.applies(store.DEFAULT_SERVER, version="0.0.0.dev0")
    assert not update.applies("http://localhost:3000", version="0.6.1")


# The command at the terminal.


@pytest.fixture
def started(tmp_path: Path, monkeypatch) -> list[str]:
    """A folder where a release is running on the hosted server; the modes the command reached."""
    here = tmp_path / "data"
    here.mkdir()
    monkeypatch.chdir(here)
    monkeypatch.setenv("COLUMNS", "200")
    monkeypatch.setattr(update, "applies", lambda server: server == store.DEFAULT_SERVER)
    monkeypatch.delenv("CROSSWALK_SERVER", raising=False)
    modes: list[str] = []
    monkeypatch.setattr(cli, "_crosswalk", lambda *args, mode, **kwargs: modes.append(mode))
    return modes


def newest(monkeypatch, version: str | None) -> list[int]:
    asked: list[int] = []
    monkeypatch.setattr(update, "newer_release", lambda: asked.append(1) or version)
    return asked


def typing(monkeypatch, keys: list[str]) -> list[str]:
    left = list(keys)

    def terminal_keys():
        while left:
            yield left.pop(0)

    monkeypatch.setattr(picker, "interactive", lambda: True)
    monkeypatch.setattr(picker, "terminal_keys", terminal_keys)
    return left


def test_nothing_newer_goes_on_to_the_online_or_offline_question(started, monkeypatch):
    asked = newest(monkeypatch, None)
    typing(monkeypatch, ["down", "enter"])
    result = CliRunner().invoke(cli.app, [])
    assert result.exit_code == 0, result.output
    assert asked == [1]
    assert started == ["offline"]
    assert "is out" not in result.output


def test_a_newer_release_is_offered_before_the_online_or_offline_question(started, monkeypatch):
    newest(monkeypatch, "9.9.9")
    left = typing(monkeypatch, ["enter"])
    result = CliRunner().invoke(cli.app, [])
    assert result.exit_code == 1, result.output
    # The first Enter answered the update question, which is chosen at first, so the
    # mode question was never reached and nothing started.
    assert left == []
    assert started == []
    assert update.INSTALL_LINE in " ".join(result.output.split())


def test_working_offline_on_this_version_starts_offline_without_the_mode_question(
    started, monkeypatch
):
    newest(monkeypatch, "9.9.9")
    left = typing(monkeypatch, ["down", "enter", "enter"])
    result = CliRunner().invoke(cli.app, [])
    assert result.exit_code == 0, result.output
    assert started == ["offline"]
    assert left == ["enter"], "the Online or Offline question was asked too"


def test_online_asked_for_by_flag_also_meets_the_update_question(started, monkeypatch):
    newest(monkeypatch, "9.9.9")
    typing(monkeypatch, ["down", "enter"])
    result = CliRunner().invoke(cli.app, ["--online"])
    assert result.exit_code == 0, result.output
    assert started == ["offline"]


def test_with_nobody_at_the_terminal_a_newer_release_stops_online_before_anything_is_sent(
    started, monkeypatch
):
    newest(monkeypatch, "9.9.9")
    result = CliRunner().invoke(cli.app, [])
    assert result.exit_code == 1
    assert started == []
    text = " ".join(result.output.split())
    assert "crosswalk 9.9.9 is out, and Online needs it." in text
    assert "crosswalk --offline" in text


def test_offline_by_flag_show_and_another_server_make_no_request(started, monkeypatch):
    asked = newest(monkeypatch, "9.9.9")
    assert CliRunner().invoke(cli.app, ["--offline"]).exit_code == 0
    assert CliRunner().invoke(cli.app, ["--show"]).exit_code == 0
    assert CliRunner().invoke(cli.app, ["--server", "http://localhost:3000"]).exit_code == 0
    assert asked == []
    assert started == ["offline", "online", "online"]
