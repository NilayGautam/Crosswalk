"""Looking for a newer release, and installing it.

The look is at every start before Online or Offline is chosen; `--offline` and `--show`
never look. Installing runs the release's own installer, which brings its own Python and
replaces the command, so it waits for every other running crosswalk to stop (see `Running`).

The newest release number is read from where GitHub redirects the "latest
release" page, the same lookup the install line makes, so no API call and no
rate limit are involved. The request names this command's version and nothing
else: unlike the requests to the Crosswalk server, it never carries the
computer's name.
"""

from __future__ import annotations

import contextlib
import fcntl
import importlib
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
from collections.abc import Callable, Iterator
from importlib import metadata
from pathlib import Path

import httpx

from crosswalk_cli import __version__
from crosswalk_cli.store import DEFAULT_SERVER, settings_folder

RELEASES = "https://github.com/NilayGautam/Crosswalk/releases"
INSTALL_LINE = f"curl -LsSf {RELEASES}/latest/download/install.sh | sh"
# The most the check may hold up the start, in seconds, however the network behaves.
LIMIT_SECONDS = 2.0

_NUMBERS = re.compile(r"^\d+(\.\d+)*$")
_TAG = re.compile(r"/releases/tag/v(\d+(?:\.\d+)*)$")


def number(version: str) -> tuple[int, ...] | None:
    """A release number as integers to compare, or None for one that is not a release.

    The source tree says 0.0.0.dev0, which is not a release, so a command
    installed from a checkout has nothing to update.
    """
    if not _NUMBERS.match(version):
        return None
    return tuple(int(part) for part in version.split("."))


def applies(server: str, *, version: str = __version__) -> bool:
    """Whether a start looks for an update: a release, talking to the hosted server.

    A server someone runs themselves does not follow the releases.
    """
    return number(version) is not None and server == DEFAULT_SERVER


def release_answer(
    current: str = __version__, *, transport: httpx.BaseTransport | None = None
) -> tuple[bool, str | None]:
    """Whether GitHub answered in time, and the newest release's number when it was readable."""
    result: list[tuple[bool, str | None]] = []

    def ask() -> None:
        try:
            with httpx.Client(
                headers={"User-Agent": f"crosswalk-cli/{current}"},
                follow_redirects=False,
                transport=transport,
                timeout=LIMIT_SECONDS,
            ) as client:
                where = client.get(f"{RELEASES}/latest").headers.get("location", "")
        except Exception:
            # Whatever httpx raises for a proxy or certificate setting, a thread's traceback
            # must not reach the terminal: no answer means the start goes on.
            return
        tag = _TAG.search(where)
        # One complete result, so a reply landing at the deadline is read whole or not at all.
        result.append((True, tag.group(1) if tag else None))

    # A thread bounds the whole lookup, which the client's own timeouts only bound step by step.
    worker = threading.Thread(target=ask, daemon=True)
    worker.start()
    worker.join(LIMIT_SECONDS)
    return result[0] if result else (False, None)


def latest_release(
    current: str = __version__, *, transport: httpx.BaseTransport | None = None
) -> str | None:
    """The newest release's number, or None when there was no answer in time or a readable one."""
    return release_answer(current, transport=transport)[1]


def is_newer(latest: str, current: str = __version__) -> bool:
    newest, now = number(latest), number(current)
    return newest is not None and now is not None and newest > now


def newer_release(
    current: str = __version__, *, transport: httpx.BaseTransport | None = None
) -> str | None:
    """The newest release's number when it is higher than `current`, else None.

    No answer in time, or one that cannot be read, is None: the start goes on
    with the version installed, and says nothing.
    """
    latest = latest_release(current, transport=transport)
    return latest if latest is not None and is_newer(latest, current) else None


class UpdateFailed(Exception):
    """The update could not be installed. The message is a sentence for the person."""


class NotStarted(UpdateFailed):
    """The installer never ran, so the installed command is as it was."""


class Unfinished(UpdateFailed):
    """The installer ran and failed, timed out or was stopped, so the install may be half done."""


class Busy(UpdateFailed):
    """Another crosswalk is running, so nothing was touched and a hand install would hurt it."""


def _lock_path() -> Path:
    return settings_folder() / "running.lock"


# The shared lock this process holds while it runs, kept open for its whole life.
_running: list[int] = []


def hold_running(say: Callable[[str], None] | None = None) -> None:
    """Hold a shared lock on the settings folder's lock file until this process ends.

    Any number of crosswalks hold it together; an update needs it to itself. Without
    a lock a replaced command could load a mix of old and new files while it runs. A
    folder that cannot be written leaves the command unlocked, which only skips the wait.

    With `say`, this is a start: an update that is installing holds the lock, so `say`
    tells the person and the start waits for it, and then starts again when the installed
    version changed meanwhile, since this process loaded the old files.
    """
    if _running:
        return
    with contextlib.suppress(OSError):
        _lock_path().parent.mkdir(parents=True, exist_ok=True)
        descriptor = os.open(_lock_path(), os.O_RDWR | os.O_CREAT, 0o600)
        try:
            fcntl.flock(descriptor, fcntl.LOCK_SH | fcntl.LOCK_NB)
        except OSError:
            if say is None:
                os.close(descriptor)
                return
            say("An update is finishing. Waiting for it, then crosswalk starts again.")
            fcntl.flock(descriptor, fcntl.LOCK_SH)
        _running.append(descriptor)
    if say is not None and _running and installed_version() != __version__:
        restart(None)


def installed_version() -> str:
    """The version installed on disk now, which differs from `__version__` after an update."""
    importlib.invalidate_caches()
    return metadata.version("crosswalk-cli")


@contextlib.contextmanager
def _without_own_lock() -> Iterator[None]:
    """Let go of this process's own shared lock, which would block its own exclusive one."""
    held = bool(_running)
    while _running:
        os.close(_running.pop())
    try:
        yield
    finally:
        if held:
            hold_running()


def running_elsewhere() -> bool:
    """Whether another crosswalk on this computer holds the lock, which an update must wait for."""
    with _without_own_lock():
        try:
            descriptor = os.open(_lock_path(), os.O_RDWR)
        except OSError:
            return False
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            return True
        finally:
            os.close(descriptor)
        return False


def install(version: str, *, transport: httpx.BaseTransport | None = None) -> None:
    """Install that exact release by its own installer, with nothing for the person to run.

    The installer is the one attached to release `version`, never "latest", so the version
    cannot move in between, and a future release that installs differently still installs
    right from an older command. Raises NotStarted, Unfinished or Busy.
    """
    if number(version) is None:
        raise NotStarted(f"{version} is not a release number.")
    with _without_own_lock():
        try:
            _lock_path().parent.mkdir(parents=True, exist_ok=True)
            descriptor = os.open(_lock_path(), os.O_RDWR | os.O_CREAT, 0o600)
        except OSError as error:
            raise NotStarted(f"crosswalk cannot use its settings folder: {error}.") from None
        try:
            try:
                fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                raise Busy(
                    "Another crosswalk is running on this computer. Stop it to update."
                ) from None
            _run_installer(version, transport)
        finally:
            os.close(descriptor)


def _run_installer(version: str, transport: httpx.BaseTransport | None) -> None:
    try:
        with httpx.Client(
            headers={"User-Agent": f"crosswalk-cli/{__version__}"},
            follow_redirects=True,
            transport=transport,
            timeout=30.0,
        ) as client:
            reply = client.get(f"{RELEASES}/download/v{version}/install.sh")
            reply.raise_for_status()
    except httpx.HTTPError as error:
        raise NotStarted(
            f"crosswalk {version}'s installer could not be downloaded: {error}."
        ) from None
    try:
        folder = tempfile.TemporaryDirectory(prefix="crosswalk-update-")
    except OSError as error:
        raise NotStarted(f"crosswalk cannot write its installer anywhere: {error}.") from None
    with folder:
        script = Path(folder.name) / "install.sh"
        try:
            script.write_bytes(reply.content)
            done = subprocess.run(
                ["/bin/sh", str(script)],
                env={**os.environ, "CROSSWALK_VERSION": version, "CROSSWALK_QUIET": "1"},
                capture_output=True,
                text=True,
                timeout=600,
                check=False,
            )
        except subprocess.TimeoutExpired:
            raise Unfinished("The installer did not finish in time.") from None
        except OSError as error:
            raise NotStarted(f"The installer could not be started: {error}.") from None
    if done.returncode != 0:
        lines = (done.stderr or done.stdout).strip().splitlines()[-3:]
        raise Unfinished("The installer failed. " + " ".join(lines))


def restart(extra: str | None, argv: list[str] | None = None) -> None:
    """Start the command again, now the new version, with the same options and `extra` as the mode.

    Replaces this process, so the terminal, folder and options carry over. Any --online or
    --offline already given is replaced, and --server is dropped for Offline, which cannot use
    one. Without `extra` the options are kept exactly.
    """
    given = list(sys.argv[1:] if argv is None else argv)
    kept: list[str] = []
    skip = False
    for item in given:
        if extra is None:
            kept.append(item)
        elif skip:
            skip = False
        elif item in ("--online", "--offline"):
            continue
        elif extra == "--offline" and item == "--server":
            skip = True
        elif extra == "--offline" and item.startswith("--server="):
            continue
        else:
            kept.append(item)
    program = shutil.which(sys.argv[0]) or sys.argv[0]
    os.execv(program, [program, *kept, *([] if extra is None else [extra])])
