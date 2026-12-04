"""The check for a newer release at every start, and the question it raises (CROS-74, part 1)."""

from __future__ import annotations

import fcntl
import os
import threading
import time
from pathlib import Path

import httpx
import pytest
import typer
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


def test_an_answer_that_cannot_be_read_goes_on_without_a_message(monkeypatch):
    def broken(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("no route")

    thrown: list[object] = []
    monkeypatch.setattr(threading, "excepthook", thrown.append)
    assert update.newer_release("0.6.1", transport=httpx.MockTransport(broken)) is None
    assert thrown == []
    page = httpx.MockTransport(lambda request: httpx.Response(200, text="<html>"))
    assert update.newer_release("0.6.1", transport=page) is None
    odd = httpx.MockTransport(
        lambda request: httpx.Response(302, headers={"location": TAG.format("banana")})
    )
    assert update.newer_release("0.6.1", transport=odd) is None


def test_no_answer_and_an_unreadable_answer_are_told_apart(monkeypatch):
    def broken(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("no route")

    page = httpx.MockTransport(lambda request: httpx.Response(200, text="<html>"))
    assert update.release_answer("0.6.1", transport=httpx.MockTransport(broken)) == (False, None)
    assert update.release_answer("0.6.1", transport=page) == (True, None)
    assert update.release_answer("0.6.1", transport=redirect_to("0.7.0")) == (True, "0.7.0")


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


def newest(monkeypatch, version: str | None, *, answered: bool = True) -> list[int]:
    """GitHub's answer for a command that is version 0.6.1: whether it came, and its release."""
    asked: list[int] = []
    monkeypatch.setattr(cli, "__version__", "0.6.1")
    monkeypatch.setattr(update, "release_answer", lambda: asked.append(1) or (answered, version))
    return asked


def questions(monkeypatch) -> list[tuple[str, list[tuple[str, str, str]]]]:
    """The (heading, rows) of every question the terminal showed, answered as usual."""
    shown: list[tuple[str, list[tuple[str, str, str]]]] = []
    real = picker._choose_one

    def record(header, choices, *args):
        shown.append((header, [tuple(row) for row in choices]))
        return real(header, choices, *args)

    monkeypatch.setattr(picker, "_choose_one", record)
    return shown


def installing(monkeypatch, fail: Exception | None = None) -> list[str]:
    """Stand in for the installer and the restart. Gives the mode each restart asked for."""
    restarts: list[str] = []

    def install(version: str) -> None:
        if fail:
            raise fail

    monkeypatch.setattr(update, "install", install)

    def restart(mode: str) -> None:
        restarts.append(mode)
        # The real restart replaces the process, so nothing after it runs.
        raise typer.Exit(0)

    monkeypatch.setattr(update, "restart", restart)
    return restarts


def typing(monkeypatch, keys: list[str]) -> list[str]:
    left = list(keys)

    def terminal_keys():
        while left:
            yield left.pop(0)

    monkeypatch.setattr(picker, "interactive", lambda: True)
    monkeypatch.setattr(picker, "terminal_keys", terminal_keys)
    return left


def test_nothing_newer_goes_on_to_the_online_or_offline_question(started, monkeypatch):
    asked = newest(monkeypatch, "0.6.1")
    shown = questions(monkeypatch)
    typing(monkeypatch, ["down", "enter"])
    result = CliRunner().invoke(cli.app, [])
    assert result.exit_code == 0, result.output
    assert asked == [1]
    assert started == ["offline"]
    assert [header for header, _ in shown] == [picker.MODE_HEADER]
    assert "Updates to" not in str(shown)


def test_a_newer_release_is_asked_about_with_yes_or_no_before_the_online_or_offline_question(
    started, monkeypatch
):
    newest(monkeypatch, "9.9.9")
    restarts = installing(monkeypatch)
    shown = questions(monkeypatch)
    left = typing(monkeypatch, ["enter", "enter"])
    result = CliRunner().invoke(cli.app, [])
    assert result.exit_code == 0, result.output
    # The first Enter answered Yes, which starts the command again with its options as they
    # were, so the mode question is asked by the new version and not reached here.
    assert left == ["enter"]
    assert started == []
    assert restarts == [None]
    assert shown == [
        (
            "crosswalk 9.9.9 is out. You have 0.6.1. Would you like to update?",
            [
                ("yes", "Yes", "A few seconds, then crosswalk starts again here."),
                ("no", "No", "Online will update first. Offline works on 0.6.1."),
            ],
        )
    ]
    assert "Updated crosswalk 0.6.1 to 9.9.9." in result.output


def test_no_goes_to_the_online_or_offline_question_and_offline_installs_nothing(
    started, monkeypatch
):
    newest(monkeypatch, "9.9.9")
    restarts = installing(monkeypatch, fail=AssertionError("installed"))
    shown = questions(monkeypatch)
    left = typing(monkeypatch, ["down", "enter", "down", "enter"])
    result = CliRunner().invoke(cli.app, [])
    assert result.exit_code == 0, result.output
    assert [header for header, _ in shown] == [shown[0][0], picker.MODE_HEADER]
    assert left == []
    assert started == ["offline"]
    assert restarts == []
    assert "Updating" not in result.output


def test_after_no_the_online_row_says_it_updates_first_and_choosing_it_does(started, monkeypatch):
    newest(monkeypatch, "9.9.9")
    restarts = installing(monkeypatch)
    shown = questions(monkeypatch)
    typing(monkeypatch, ["down", "enter", "up", "enter"])
    result = CliRunner().invoke(cli.app, [])
    assert result.exit_code == 0, result.output
    mode_rows = {key: note for key, _, note in shown[1][1]}
    assert shown[1][0] == picker.MODE_HEADER
    assert mode_rows["online"].startswith("Updates to 9.9.9 first")
    assert not mode_rows["offline"].startswith("Updates")
    assert started == []
    assert restarts == ["--online"]
    assert "Updated crosswalk 0.6.1 to 9.9.9." in result.output


def test_with_no_answer_from_github_the_menu_says_online_needs_a_connection(started, monkeypatch):
    newest(monkeypatch, None, answered=False)
    restarts = installing(monkeypatch)
    typing(monkeypatch, ["enter"])
    result = CliRunner().invoke(cli.app, [])
    assert result.exit_code == 0, result.output
    text = " ".join(result.output.split())
    assert "could not check for updates. Online needs an internet connection." in text
    assert started == ["online"]
    assert restarts == []


def test_an_answer_that_cannot_be_read_goes_on_without_the_connection_note(started, monkeypatch):
    newest(monkeypatch, None, answered=True)
    shown = questions(monkeypatch)
    typing(monkeypatch, ["enter"])
    result = CliRunner().invoke(cli.app, [])
    assert result.exit_code == 0, result.output
    assert started == ["online"]
    assert "could not check" not in result.output
    assert "Updates to" not in str(shown)


def test_a_failed_install_says_so_and_gives_the_line_to_run_by_hand(started, monkeypatch):
    newest(monkeypatch, "9.9.9")
    restarts = installing(
        monkeypatch, fail=update.Unfinished("The installer failed. no space left")
    )
    typing(monkeypatch, ["enter"])
    result = CliRunner().invoke(cli.app, [])
    assert result.exit_code == 1
    assert restarts == []
    text = " ".join(result.output.split())
    assert "no space left" in text
    assert update.INSTALL_LINE in text
    assert "may not have finished" in text
    assert "is still installed" not in text


def test_an_installer_that_never_started_says_the_old_version_is_still_installed(
    started, monkeypatch
):
    installing(monkeypatch, fail=update.NotStarted("The installer could not be downloaded."))
    newest(monkeypatch, "9.9.9")
    typing(monkeypatch, ["enter"])
    result = CliRunner().invoke(cli.app, [])
    text = " ".join(result.output.split())
    assert result.exit_code == 1
    assert "is still installed" in text
    assert update.INSTALL_LINE in text


def test_stopping_the_install_with_ctrl_c_says_it_may_be_half_done_and_gives_the_line(
    started, monkeypatch
):
    newest(monkeypatch, "9.9.9")
    installing(monkeypatch, fail=KeyboardInterrupt())
    typing(monkeypatch, ["enter"])
    result = CliRunner().invoke(cli.app, [])
    text = " ".join(result.output.split())
    assert result.exit_code == 130
    assert "may not have finished" in text
    assert update.INSTALL_LINE in text
    assert "Stopped. Nothing was sent." not in text


def test_a_crosswalk_waiting_at_the_update_question_already_holds_the_lock(started, monkeypatch):
    held: list[bool] = []
    monkeypatch.setattr(cli, "__version__", "0.6.1")
    monkeypatch.setattr(
        update, "release_answer", lambda: held.append(bool(update._running)) or (True, "9.9.9")
    )
    installing(monkeypatch)
    typing(monkeypatch, ["down", "enter", "down", "enter"])
    CliRunner().invoke(cli.app, [])
    assert held == [True]


def test_online_asked_for_by_flag_meets_the_update_question_and_yes_updates(started, monkeypatch):
    newest(monkeypatch, "9.9.9")
    restarts = installing(monkeypatch)
    shown = questions(monkeypatch)
    typing(monkeypatch, ["enter"])
    result = CliRunner().invoke(cli.app, ["--online"])
    assert result.exit_code == 0, result.output
    assert shown[0][0].endswith("Would you like to update?")
    assert restarts == [None]


def test_no_to_the_question_under_online_flag_installs_nothing_and_asks_the_mode(
    started, monkeypatch
):
    newest(monkeypatch, "9.9.9")
    restarts = installing(monkeypatch, fail=AssertionError("installed"))
    shown = questions(monkeypatch)
    typing(monkeypatch, ["down", "enter", "down", "enter"])
    result = CliRunner().invoke(cli.app, ["--online"])
    assert result.exit_code == 0, result.output
    assert [header for header, _ in shown][1] == picker.MODE_HEADER
    assert started == ["offline"]
    assert restarts == []


def test_with_another_crosswalk_running_the_update_cannot_start_and_online_says_so(
    started, monkeypatch
):
    newest(monkeypatch, "9.9.9")
    refusal = "Another crosswalk is running on this computer. Stop it to update."
    installing(monkeypatch, fail=update.Busy(refusal))
    update._lock_path().parent.mkdir(parents=True, exist_ok=True)
    other = os.open(update._lock_path(), os.O_RDWR | os.O_CREAT)
    fcntl.flock(other, fcntl.LOCK_SH)
    try:
        typing(monkeypatch, ["down", "enter"])
        offline = CliRunner().invoke(cli.app, [])
        typing(monkeypatch, ["enter"])
        online = CliRunner().invoke(cli.app, [])
    finally:
        os.close(other)
    assert offline.exit_code == 0, offline.output
    assert started == ["offline"]
    assert "Stop it to update to 9.9.9, or work Offline." in " ".join(offline.output.split())
    assert online.exit_code == 1
    # The banner came first; the refusal is the last thing printed, after Online was chosen.
    lines = online.output.strip().splitlines()
    assert " ".join(lines[-1].split()) == refusal
    assert "Stop it to update to 9.9.9" in " ".join(online.output.split())
    assert update.INSTALL_LINE not in online.output


def test_with_another_crosswalk_running_online_by_flag_still_asks_the_mode_and_installs_nothing(
    started, monkeypatch
):
    newest(monkeypatch, "9.9.9")
    installing(monkeypatch, fail=AssertionError("installed"))
    shown = questions(monkeypatch)
    update._lock_path().parent.mkdir(parents=True, exist_ok=True)
    other = os.open(update._lock_path(), os.O_RDWR | os.O_CREAT)
    fcntl.flock(other, fcntl.LOCK_SH)
    try:
        typing(monkeypatch, ["down", "enter"])
        result = CliRunner().invoke(cli.app, ["--online"])
    finally:
        os.close(other)
    assert result.exit_code == 0, result.output
    assert [header for header, _ in shown] == [picker.MODE_HEADER]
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
    assert "Run crosswalk update, or crosswalk --offline." in text


def test_offline_by_flag_show_and_another_server_make_no_request(started, monkeypatch):
    asked = newest(monkeypatch, "9.9.9")
    assert CliRunner().invoke(cli.app, ["--offline"]).exit_code == 0
    assert CliRunner().invoke(cli.app, ["--show"]).exit_code == 0
    assert CliRunner().invoke(cli.app, ["--server", "http://localhost:3000"]).exit_code == 0
    assert asked == []
    assert started == ["offline", "online", "online"]


# Installing the release, the lock, the restart and `crosswalk update`.

INSTALLER_URL = "https://github.com/NilayGautam/Crosswalk/releases/download/v9.9.9/install.sh"


def serving(script: str, seen: list[httpx.Request] | None = None) -> httpx.MockTransport:
    def answer(request: httpx.Request) -> httpx.Response:
        if seen is not None:
            seen.append(request)
        if str(request.url) != INSTALLER_URL:
            return httpx.Response(404)
        return httpx.Response(200, text=script)

    return httpx.MockTransport(answer)


def test_the_release_s_own_installer_runs_with_its_version_and_quiet(tmp_path, monkeypatch):
    out = tmp_path / "out"
    monkeypatch.setenv("OUT", str(out))
    seen: list[httpx.Request] = []
    script = 'printf "%s %s" "$CROSSWALK_VERSION" "$CROSSWALK_QUIET" > "$OUT"\n'
    update.install("9.9.9", transport=serving(script, seen))
    assert out.read_text() == "9.9.9 1"
    assert [str(request.url) for request in seen] == [INSTALLER_URL]


def test_an_installer_that_fails_says_what_it_printed(tmp_path):
    with pytest.raises(update.Unfinished, match="no space left"):
        update.install("9.9.9", transport=serving("echo no space left >&2\nexit 3\n"))


def test_an_installer_that_cannot_be_downloaded_runs_nothing(tmp_path, monkeypatch):
    out = tmp_path / "out"
    monkeypatch.setenv("OUT", str(out))
    with pytest.raises(update.NotStarted, match="could not be downloaded"):
        update.install("9.9.8", transport=serving("touch $OUT\n"))
    assert not out.exists()


def test_an_update_waits_while_another_crosswalk_is_running(tmp_path, monkeypatch):
    out = tmp_path / "out"
    monkeypatch.setenv("OUT", str(out))
    assert not update.running_elsewhere()
    update._lock_path().parent.mkdir(parents=True, exist_ok=True)
    other = os.open(update._lock_path(), os.O_RDWR | os.O_CREAT)
    fcntl.flock(other, fcntl.LOCK_SH)
    try:
        assert update.running_elsewhere()
        with pytest.raises(update.Busy, match="Another crosswalk is running"):
            update.install("9.9.9", transport=serving("touch $OUT\n"))
    finally:
        os.close(other)
    assert not out.exists()


def test_a_crosswalk_s_own_lock_does_not_stop_its_own_update_and_comes_back(tmp_path, monkeypatch):
    out = tmp_path / "out"
    monkeypatch.setenv("OUT", str(out))
    update.hold_running()
    assert not update.running_elsewhere()
    assert update._running
    update.install("9.9.9", transport=serving("touch $OUT\n"))
    assert out.exists()
    assert update._running


def test_a_version_that_is_not_a_release_number_is_refused_before_anything_is_fetched():
    seen: list[httpx.Request] = []
    with pytest.raises(update.NotStarted):
        update.install("../../evil", transport=serving("exit 0\n", seen))
    assert seen == []


def test_a_settings_folder_that_cannot_be_written_stops_the_update_in_a_sentence(
    tmp_path, monkeypatch
):
    blocker = tmp_path / "file"
    blocker.write_text("not a folder")
    monkeypatch.setattr(update, "settings_folder", lambda: blocker / "crosswalk")
    seen: list[httpx.Request] = []
    with pytest.raises(update.NotStarted, match="settings folder"):
        update.install("9.9.9", transport=serving("exit 0\n", seen))
    assert seen == []


def test_a_temporary_folder_with_no_room_stops_the_update_in_a_sentence(monkeypatch):
    def full(*args, **kwargs):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(update.tempfile, "TemporaryDirectory", full)
    with pytest.raises(update.NotStarted, match="No space left"):
        update.install("9.9.9", transport=serving("exit 0\n"))


def test_an_installer_that_runs_past_its_time_may_have_half_installed(monkeypatch):
    def late(*args, **kwargs):
        raise update.subprocess.TimeoutExpired("sh", 600)

    monkeypatch.setattr(update.subprocess, "run", late)
    with pytest.raises(update.Unfinished, match="did not finish"):
        update.install("9.9.9", transport=serving("exit 0\n"))


def test_the_restart_keeps_the_options_and_replaces_the_mode(monkeypatch):
    started: list[list[str]] = []
    monkeypatch.setattr(os, "execv", lambda program, args: started.append(args))
    monkeypatch.setattr(update.sys, "argv", ["crosswalk"])
    update.restart("--offline", ["--all", "--server", "https://x.test", "--online", "--no-browser"])
    update.restart("--online", ["--all", "--server=https://x.test", "--offline"])
    assert [args[1:] for args in started] == [
        ["--all", "--no-browser", "--offline"],
        ["--all", "--server=https://x.test", "--online"],
    ]


def test_crosswalk_update_installs_the_newest_release_and_says_so(monkeypatch):
    monkeypatch.setattr(cli, "__version__", "0.6.1")
    monkeypatch.setattr(update, "latest_release", lambda: "0.7.0")
    installed: list[str] = []
    monkeypatch.setattr(update, "install", installed.append)
    result = CliRunner().invoke(cli.app, ["update"])
    assert result.exit_code == 0, result.output
    assert installed == ["0.7.0"]
    assert "Updated crosswalk 0.6.1 to 0.7.0." in result.output


def test_crosswalk_update_says_when_nothing_is_newer_or_nothing_answers(monkeypatch):
    monkeypatch.setattr(cli, "__version__", "0.6.1")
    monkeypatch.setattr(update, "install", lambda version: pytest.fail("installed"))
    monkeypatch.setattr(update, "latest_release", lambda: "0.6.1")
    same = CliRunner().invoke(cli.app, ["update"])
    assert same.exit_code == 0
    assert "crosswalk 0.6.1 is the newest." in same.output
    monkeypatch.setattr(update, "latest_release", lambda: None)
    silent = CliRunner().invoke(cli.app, ["update"])
    assert silent.exit_code == 1
    assert "could not reach GitHub" in " ".join(silent.output.split())


def test_crosswalk_update_refuses_a_checkout_install(monkeypatch):
    monkeypatch.setattr(update, "latest_release", lambda: pytest.fail("looked"))
    result = CliRunner().invoke(cli.app, ["update"])
    assert result.exit_code == 1
    assert "checkout" in result.output


def test_a_crosswalk_started_during_an_update_waits_for_it_then_starts_again(monkeypatch):
    update._lock_path().parent.mkdir(parents=True, exist_ok=True)
    updating = os.open(update._lock_path(), os.O_RDWR | os.O_CREAT)
    fcntl.flock(updating, fcntl.LOCK_EX)
    threading.Timer(0.3, os.close, [updating]).start()
    said: list[str] = []
    restarted: list[str | None] = []
    monkeypatch.setattr(update, "installed_version", lambda: "9.9.9")
    monkeypatch.setattr(update, "restart", restarted.append)
    started = time.monotonic()
    update.hold_running(say=said.append)
    assert time.monotonic() - started >= 0.25
    assert said == ["An update is finishing. Waiting for it, then crosswalk starts again."]
    assert restarted == [None]
    assert update._running


def test_a_start_that_waited_for_an_update_that_changed_nothing_goes_on(monkeypatch):
    update._lock_path().parent.mkdir(parents=True, exist_ok=True)
    updating = os.open(update._lock_path(), os.O_RDWR | os.O_CREAT)
    fcntl.flock(updating, fcntl.LOCK_EX)
    threading.Timer(0.2, os.close, [updating]).start()
    restarted: list[str | None] = []
    monkeypatch.setattr(update, "installed_version", lambda: update.__version__)
    monkeypatch.setattr(update, "restart", restarted.append)
    update.hold_running(say=lambda line: None)
    assert restarted == []
    assert update._running


def test_a_restart_without_a_mode_keeps_every_option(monkeypatch):
    started: list[list[str]] = []
    monkeypatch.setattr(os, "execv", lambda program, args: started.append(args))
    monkeypatch.setattr(update.sys, "argv", ["crosswalk"])
    update.restart(None, ["--offline", "--all"])
    assert [args[1:] for args in started] == [["--offline", "--all"]]


def test_crosswalk_update_while_another_crosswalk_runs_says_so_and_gives_no_install_line(
    monkeypatch,
):
    monkeypatch.setattr(cli, "__version__", "0.6.1")
    monkeypatch.setattr(update, "latest_release", lambda: "0.7.0")

    def busy(version: str) -> None:
        raise update.Busy("Another crosswalk is running on this computer. Stop it to update.")

    monkeypatch.setattr(update, "install", busy)
    result = CliRunner().invoke(cli.app, ["update"])
    text = " ".join(result.output.split())
    assert result.exit_code == 1
    assert "Another crosswalk is running on this computer. Stop it to update." in text
    assert update.INSTALL_LINE not in text
    assert "is still installed" not in text
