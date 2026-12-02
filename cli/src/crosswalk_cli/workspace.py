"""Everything Crosswalk keeps in a data folder: its `crosswalk/` folder.

The data folder is the project. At its top sits a visible `crosswalk/`
folder, which the marker file inside it names as Crosswalk's, and which
holds:

- `crosswalk.json`, the marker.
- `token-key`, the key that turns values into tokens, the same for every
  canvas of the data folder, so a value gets the same token in each of them.
- one subfolder per canvas, named by a filesystem-safe form of the canvas's
  name, holding `canvas.json`, `canvas.lock` while a command has the canvas
  open, `runs/`, and `estimate-cache/`.

canvas.json is written whole to a temporary file and renamed into place, so
it is never half written, and it is checked against the contract's JSON
Schema every time it is read and before it is written. Deleting `crosswalk/`
forgets everything.

A canvas saved before Canvas tools, with schema version 1, is still read
and sent as it is. The server converts it once and answers with the
converted canvas, which is saved as canvas.json with the old file kept
beside it as canvas.v1.json, until the person saves a change.
"""

from __future__ import annotations

import contextlib
import fcntl
import json
import os
import secrets
import tempfile
import time
import unicodedata
from dataclasses import dataclass
from datetime import UTC, datetime
from functools import cache
from importlib.resources import files
from pathlib import Path
from typing import Any

from jsonschema import Draft202012Validator

from crosswalk_cli.api import ApiError

CROSSWALK = "crosswalk"
MARKER = "crosswalk.json"
TOKEN_KEY = "token-key"
LAST_MODE = "last-mode"
MODES = ("online", "offline")
CANVAS_FILE = "canvas.json"
LEGACY_FILE = "canvas.v1.json"
LOCK = "canvas.lock"
# How long opening a canvas waits for a command that only checks whether it is open.
LOCK_WAIT_SECONDS = 0.5
# The version of the marker file.
SCHEMA_VERSION = 1
# The version of canvas.json this command writes, and the one before it, which it reads.
CANVAS_VERSION = 2
CANVAS_SCHEMAS = {1: "canvas.v1.schema.json", 2: "canvas.schema.json"}
# The longest a canvas's folder name is, short of what any filesystem allows.
MOST_FOLDER_NAME = 60

ABOUT = (
    "This folder is kept by Crosswalk. It holds the canvases made in this data folder, "
    "their runs, and the key for tokens. Deleting it forgets every canvas."
)


class NotOurs(ApiError):
    """A top-level `crosswalk` is in the data folder, and Crosswalk did not make it."""


class CanvasInUse(ApiError):
    """Another command has the canvas open."""


class Damaged(ValueError):
    """A canvas.json that does not follow the contract."""


def now() -> str:
    """The time as the contract writes it: UTC, to the millisecond."""
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


@cache
def _validator(version: int) -> Draft202012Validator:
    name = CANVAS_SCHEMAS[version]
    schema = json.loads(files("crosswalk_cli").joinpath(name).read_text("utf-8"))
    return Draft202012Validator(schema)


@cache
def _plan_validator() -> Draft202012Validator:
    """The canvas schema's own description of its plan."""
    canvas = json.loads(files("crosswalk_cli").joinpath(CANVAS_SCHEMAS[2]).read_text("utf-8"))
    return Draft202012Validator(canvas["properties"]["plan"])


def plan_problem(plan: object) -> str | None:
    """Why `plan` is not a plan the canvas could hold, in a plain sentence, or None."""
    error = next(
        iter(sorted(_plan_validator().iter_errors(plan), key=lambda e: list(e.path))), None
    )
    if error is None:
        return None
    where = "/".join(str(part) for part in error.absolute_path) or "the top"
    return f"The plan does not have the expected form, at {where}."


def check_canvas(canvas: object, *, legacy: bool = False) -> dict[str, Any]:
    """The canvas when it follows the contract. Raises Damaged with a plain reason otherwise.

    With `legacy`, a canvas in the shape saved before Canvas tools is taken
    too, as it is read; only the shape saved now is ever written.
    """
    if not isinstance(canvas, dict):
        raise Damaged("It does not hold a canvas.")
    version = canvas.get("schemaVersion")
    if isinstance(version, int) and not isinstance(version, bool) and version > CANVAS_VERSION:
        raise Damaged("It was saved by a newer crosswalk. Update crosswalk to open it.")
    shape = version if legacy and version in CANVAS_SCHEMAS else CANVAS_VERSION
    validator = _validator(shape)
    error = next(iter(sorted(validator.iter_errors(canvas), key=lambda e: list(e.path))), None)
    if error is not None:
        where = "/".join(str(part) for part in error.absolute_path) or "the top"
        raise Damaged(f"Its contents do not have the expected form, at {where}.")
    return canvas


def folder_name(name: str, taken: set[str]) -> str:
    """A filesystem-safe form of a canvas's name, with -2, -3, ... when one like it is taken.

    `taken` holds the folder names in use, compared without case, since
    many filesystems do not tell case apart.
    """
    plain = unicodedata.normalize("NFKC", name).lower()
    words = "".join(character if character.isalnum() else "-" for character in plain)
    base = "-".join(part for part in words.split("-") if part)[:MOST_FOLDER_NAME].strip("-")
    base = base or "canvas"
    lowered = {item.lower() for item in taken}
    candidate, number = base, 1
    while candidate.lower() in lowered:
        number += 1
        candidate = f"{base}-{number}"
    return candidate


def _write_atomically(path: Path, text: str, mode: int = 0o644) -> None:
    handle, name = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.")
    temporary = Path(name)
    try:
        with os.fdopen(handle, "w", encoding="utf-8") as file:
            file.write(text)
            file.flush()
            os.fsync(file.fileno())
        temporary.chmod(mode)
        temporary.replace(path)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise


@dataclass(frozen=True)
class Saved:
    """A canvas found in `crosswalk/`, as the terminal lists them."""

    path: Path
    canvas: dict[str, Any] | None
    # Why it cannot be opened, when it cannot.
    problem: str | None

    @property
    def name(self) -> str:
        return str(self.canvas["name"]) if self.canvas is not None else self.path.name


class CanvasFolder:
    """One canvas's folder, held open by this command until it is released."""

    def __init__(self, path: Path, canvas: dict[str, Any], lock: int) -> None:
        self.path = path
        self.canvas = canvas
        self._lock: int | None = lock
        self._kept = False

    @classmethod
    def open(cls, path: Path) -> CanvasFolder:
        """Takes the canvas's lock and reads it. Raises CanvasInUse or Damaged."""
        lock = _take_lock(path)
        try:
            canvas = read_canvas(path)
        except BaseException:
            os.close(lock)
            raise
        return cls(path, canvas, lock)

    def keep_until_exit(self) -> None:
        """Makes release() a no-op, so the lock lasts until the process ends."""
        self._kept = True

    def release(self, *, even_if_kept: bool = False) -> None:
        if self._kept and not even_if_kept:
            return
        if self._lock is not None:
            with contextlib.suppress(OSError):
                (self.path / LOCK).unlink()
            os.close(self._lock)
            self._lock = None

    def save(self, canvas: dict[str, Any]) -> None:
        """Writes canvas.json whole, once it follows the contract."""
        check_canvas(canvas)
        _write_atomically(
            self.path / CANVAS_FILE, json.dumps(canvas, indent=2, ensure_ascii=False) + "\n"
        )
        self.canvas = canvas

    def upgrade(self, canvas: dict[str, Any]) -> None:
        """Saves the canvas the server converted, keeping the old file beside it as canvas.v1.json.

        The old file is kept until the person saves a change. Raises Damaged
        when the converted canvas does not follow the contract, and OSError
        when it cannot be written; canvas.json is then left as it was.
        """
        check_canvas(canvas)
        old = (self.path / CANVAS_FILE).read_text(encoding="utf-8")
        _write_atomically(self.path / LEGACY_FILE, old)
        self.save(canvas)

    def apply(self, change: dict[str, Any]) -> dict[str, Any]:
        """Saves a change from the browser and gives the answer for the server.

        A Plan made on an older revision is refused as stale. A change that
        cannot be saved is refused in plain words, and canvas.json is left
        as it was.
        """
        canvas = dict(self.canvas)
        kind = change.get("kind")
        if kind == "plan":
            if change.get("revision") != canvas["revision"]:
                return {
                    "ok": False,
                    "error": "The plan was changed somewhere else first.",
                    "stale": True,
                }
            canvas["plan"] = change.get("plan")
            canvas["revision"] = int(canvas["revision"]) + 1
        elif kind == "datasets":
            canvas["datasets"] = change.get("datasets")
        elif kind == "move":
            # A dataset's card moves its dataset; a derived card has a position of its own.
            card_id = change.get("cardId")
            datasets = [dict(dataset) for dataset in canvas["datasets"]]
            moved = [dataset for dataset in datasets if dataset["id"] == card_id]
            if moved:
                moved[0]["x"], moved[0]["y"] = change.get("x"), change.get("y")
                canvas["datasets"] = datasets
            elif isinstance(card_id, str):
                positions = dict(canvas.get("cardPositions", {}))
                positions[card_id] = {"x": change.get("x"), "y": change.get("y")}
                canvas["cardPositions"] = positions
            else:
                return {"ok": False, "error": "That card is not on this canvas.", "stale": False}
        elif kind == "chat":
            entries = change.get("entries")
            if not isinstance(entries, list):
                return {"ok": False, "error": "The chat turn has no messages.", "stale": False}
            canvas["chat"] = [*canvas["chat"], *entries]
            # What the chat found no template for is kept with the canvas, never sent anywhere.
            requests = change.get("templateRequests")
            if isinstance(requests, list):
                canvas["templateRequests"] = [*canvas["templateRequests"], *requests]
        else:
            return {
                "ok": False,
                "error": "Crosswalk asked for a change this version does not know. "
                "Update crosswalk.",
                "stale": False,
            }
        canvas["updatedAt"] = now()
        return self._saved(canvas)

    def _saved(self, canvas: dict[str, Any]) -> dict[str, Any]:
        try:
            self.save(canvas)
            # A change the person saved on the converted canvas lets the old file go.
            (self.path / LEGACY_FILE).unlink(missing_ok=True)
        except Damaged as damaged:
            return {"ok": False, "error": f"The change was not saved. {damaged}", "stale": False}
        except OSError as error:
            return {
                "ok": False,
                "error": "The change could not be written in the canvas's folder "
                f"({error.strerror}).",
                "stale": False,
            }
        return {"ok": True, "revision": canvas["revision"], "updatedAt": canvas["updatedAt"]}


def read_canvas(path: Path) -> dict[str, Any]:
    """A canvas's canvas.json, checked. Raises Damaged when it cannot be used."""
    try:
        raw = json.loads((path / CANVAS_FILE).read_text(encoding="utf-8"))
    except OSError as error:
        raise Damaged(f"It could not be read ({error.strerror}).") from None
    except ValueError:
        raise Damaged("It is not readable JSON.") from None
    return check_canvas(raw, legacy=True)


def _take_lock(path: Path) -> int:
    lock = path / LOCK
    while True:
        handle = os.open(lock, os.O_RDWR | os.O_CREAT, 0o644)
        try:
            _lock_soon(handle)
        except BlockingIOError:
            os.close(handle)
            raise CanvasInUse(
                "This canvas is open in another crosswalk command. Stop that one first, "
                "or choose another canvas."
            ) from None
        except BaseException:
            os.close(handle)
            raise
        # A command that let go of the canvas deleted the file this one opened, so the lock
        # held now may be on a file no one else will find: take it again on the file there is.
        try:
            current = lock.stat().st_ino
        except FileNotFoundError:
            current = None
        if current == os.fstat(handle).st_ino:
            break
        os.close(handle)
    os.ftruncate(handle, 0)
    os.write(handle, f"{os.getpid()}\n".encode())
    return handle


def _lock_soon(handle: int) -> None:
    """Locks the file, waiting a moment for another command that is only looking at the lock."""
    deadline = time.monotonic() + LOCK_WAIT_SECONDS
    while True:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return
        except BlockingIOError:
            if time.monotonic() >= deadline:
                raise
            time.sleep(0.02)


def in_use(path: Path) -> bool:
    """Whether another command holds the canvas open now."""
    try:
        handle = os.open(path / LOCK, os.O_RDONLY)
    except OSError:
        return False
    try:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return True
    finally:
        os.close(handle)
    return False


class Workspace:
    """The data folder's `crosswalk/` folder, made the first time a canvas is saved."""

    def __init__(self, folder: Path) -> None:
        self.folder = folder
        self.root = folder / CROSSWALK

    def check(self) -> None:
        """Stops when a top-level `crosswalk` is there that Crosswalk did not make."""
        if not self.root.exists() and not self.root.is_symlink():
            return
        if not self.is_ours():
            raise NotOurs(
                "This folder already holds something named crosswalk that Crosswalk did not "
                "make. Crosswalk keeps its canvases in a folder of that name, so rename yours, "
                "then run crosswalk again."
            )

    def is_ours(self) -> bool:
        """Whether the top-level `crosswalk` is Crosswalk's own folder, named so by its marker."""
        return self.root.is_dir() and not self.root.is_symlink() and self._marked()

    def _marked(self) -> bool:
        try:
            marker = json.loads((self.root / MARKER).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return False
        return isinstance(marker, dict) and marker.get("crosswalk") == SCHEMA_VERSION

    def ensure(self) -> None:
        """Makes the folder with its marker and token key, when it is not there yet."""
        self.check()
        self.root.mkdir(exist_ok=True)
        if not self._marked():
            _write_atomically(
                self.root / MARKER, json.dumps({"crosswalk": SCHEMA_VERSION, "about": ABOUT}) + "\n"
            )
        self.token_key()

    def token_key(self) -> bytes:
        """The data folder's key for tokens, made once. It never leaves this machine."""
        path = self.root / TOKEN_KEY
        with contextlib.suppress(OSError, ValueError):
            key = bytes.fromhex(path.read_text(encoding="ascii").strip())
            if len(key) == 32:
                return key
        key = secrets.token_bytes(32)
        _write_atomically(path, key.hex() + "\n", mode=0o600)
        return key

    def last_mode(self) -> str | None:
        """The mode this folder was last opened in, "online" or "offline", or None before any."""
        try:
            mode = (self.root / LAST_MODE).read_text(encoding="ascii").strip()
        except (OSError, ValueError):
            return None
        return mode if mode in MODES else None

    def remember_mode(self, mode: str) -> None:
        """Keeps the mode for the next start, once the folder holds Crosswalk's own folder."""
        if mode in MODES and self.is_ours():
            with contextlib.suppress(OSError):
                _write_atomically(self.root / LAST_MODE, mode + "\n")

    def saved(self) -> list[Saved]:
        """The saved canvases, most recently updated first, and those that cannot be opened last."""
        if not self.root.is_dir():
            return []
        found: list[Saved] = []
        for path in sorted(self.root.iterdir()):
            if not path.is_dir() or path.is_symlink() or not (path / CANVAS_FILE).exists():
                continue
            try:
                found.append(Saved(path, read_canvas(path), None))
            except Damaged as damaged:
                found.append(Saved(path, None, f"Its canvas.json cannot be opened. {damaged}"))
        readable = sorted(
            (item for item in found if item.canvas is not None),
            key=lambda item: str(item.canvas["updatedAt"] if item.canvas else ""),
            reverse=True,
        )
        return readable + [item for item in found if item.canvas is None]

    def names(self) -> list[str]:
        return [item.name for item in self.saved() if item.canvas is not None]

    def create(self, canvas: dict[str, Any]) -> CanvasFolder:
        """Saves a new canvas in a folder of its own, and holds it open.

        Raises Damaged when the canvas does not follow the contract or its
        name is taken, which can happen when another command made a canvas
        of that name meanwhile.
        """
        check_canvas(canvas)
        name = str(canvas["name"]).strip().lower()
        if any(taken.strip().lower() == name for taken in self.names()):
            raise Damaged(
                f"A canvas named {canvas['name']} was just made in this folder. "
                "Choose another name."
            )
        self.ensure()
        taken = {path.name for path in self.root.iterdir()}
        while True:
            path = self.root / folder_name(str(canvas["name"]), taken)
            try:
                path.mkdir()
            except FileExistsError:
                taken.add(path.name)
                continue
            break
        folder = CanvasFolder(path, canvas, _take_lock(path))
        try:
            folder.save(canvas)
        except BaseException:
            folder.release()
            with contextlib.suppress(OSError):
                path.rmdir()
            raise
        return folder


def card_of(dataset: dict[str, Any]) -> dict[str, Any]:
    """The card a canvas's dataset was sent as: without its id, place, mark, and time."""
    return {
        key: value
        for key, value in dataset.items()
        if key not in ("id", "x", "y", "confidential", "updatedAt")
    }


@dataclass(frozen=True)
class Marks:
    """How a resumed canvas's files compare with the canvas as it was saved."""

    changed: list[str]
    missing: list[str]


def compare(canvas: dict[str, Any] | None, cards: list[dict[str, Any]]) -> Marks:
    """Which of the canvas's datasets changed since it was saved, and which are gone.

    `cards` are every card that could be sent this time, ticked or not, so a
    file the person unticks is neither changed nor missing.
    """
    if canvas is None:
        return Marks([], [])
    by_key = {card["key"]: card for card in cards}
    changed: list[str] = []
    missing: list[str] = []
    for dataset in canvas["datasets"]:
        card = by_key.get(dataset["key"])
        if card is None:
            missing.append(dataset["key"])
        elif card_of(dataset) != card:
            changed.append(dataset["key"])
    return Marks(changed, missing)
