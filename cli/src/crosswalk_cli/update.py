"""Looking for a newer release, at every start before Online or Offline is chosen.

`--offline` and `--show` never look.

The newest release number is read from where GitHub redirects the "latest
release" page, the same lookup the install line makes, so no API call and no
rate limit are involved. The request names this command's version and nothing
else: unlike the requests to the Crosswalk server, it never carries the
computer's name.
"""

from __future__ import annotations

import re
import threading

import httpx

from crosswalk_cli import __version__
from crosswalk_cli.store import DEFAULT_SERVER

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


def newer_release(
    current: str = __version__,
    *,
    transport: httpx.BaseTransport | None = None,
) -> str | None:
    """The newest release's number when it is higher than `current`, else None.

    No answer in time, or one that cannot be read, is None: the start goes on
    with the version installed, and says nothing.
    """
    found: list[str] = []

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
        if tag:
            found.append(tag.group(1))

    # A thread bounds the whole lookup, which the client's own timeouts only bound step by step.
    worker = threading.Thread(target=ask, daemon=True)
    worker.start()
    worker.join(LIMIT_SECONDS)
    latest, now = (number(found[0]) if found else None), number(current)
    if latest is None or now is None or latest <= now:
        return None
    return found[0]
