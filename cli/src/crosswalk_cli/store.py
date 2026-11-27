"""Where the CLI keeps what it has to remember.

The access token goes in the operating system's keychain. A folder's own key
goes in a small file inside that folder, and the server remembers which
project the folder belongs to.
"""

from __future__ import annotations

import contextlib
import json
import os
import tempfile
import uuid
from collections.abc import Callable
from pathlib import Path

import keyring
import keyring.errors

from crosswalk_cli.api import ApiError

DEFAULT_SERVER = "http://localhost:8787"
KEYCHAIN_SERVICE = "crosswalk"
STATE_FOLDER = ".crosswalk"
FOLDER_FILE = "folder.json"


def server_url(explicit: str | None = None) -> str:
    return (explicit or os.environ.get("CROSSWALK_SERVER") or DEFAULT_SERVER).rstrip("/")


def _token_file() -> Path | None:
    """Set CROSSWALK_TOKEN_FILE to keep tokens in a file, for machines with no keychain."""
    path = os.environ.get("CROSSWALK_TOKEN_FILE")
    return Path(path) if path else None


def _read_token_file(path: Path) -> dict[str, str]:
    """The tokens kept in the file. A damaged file holds none, so the computer is linked again."""
    try:
        tokens = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    if not isinstance(tokens, dict):
        return {}
    return {str(server): token for server, token in tokens.items() if isinstance(token, str)}


def _write_token_file(path: Path, tokens: dict[str, str]) -> None:
    """Write the whole file beside it first, then put it in place, so it is never half written."""
    path.parent.mkdir(parents=True, exist_ok=True)
    handle, name = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.")
    temporary = Path(name)
    try:
        with os.fdopen(handle, "w", encoding="utf-8") as file:
            file.write(json.dumps(tokens))
        temporary.chmod(0o600)
        temporary.replace(path)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise


def _keychain[T](use: Callable[[], T]) -> T:
    try:
        return use()
    except keyring.errors.NoKeyringError:
        raise ApiError(
            "This computer has no keychain Crosswalk can use to keep its link. "
            "Set CROSSWALK_TOKEN_FILE to a file path, and the link is kept in that file instead."
        ) from None


def load_token(server: str) -> str | None:
    path = _token_file()
    if path is not None:
        return _read_token_file(path).get(server)
    return _keychain(lambda: keyring.get_password(KEYCHAIN_SERVICE, server))


def save_token(server: str, token: str) -> None:
    path = _token_file()
    if path is not None:
        tokens = _read_token_file(path)
        tokens[server] = token
        _write_token_file(path, tokens)
        return
    _keychain(lambda: keyring.set_password(KEYCHAIN_SERVICE, server, token))


def delete_token(server: str) -> None:
    path = _token_file()
    if path is not None:
        tokens = _read_token_file(path)
        if tokens.pop(server, None) is not None:
            _write_token_file(path, tokens)
        return
    with contextlib.suppress(keyring.errors.PasswordDeleteError):
        _keychain(lambda: keyring.delete_password(KEYCHAIN_SERVICE, server))


def folder_file(folder: Path) -> Path:
    return folder / STATE_FOLDER / FOLDER_FILE


def folder_key(folder: Path) -> str:
    """The folder's own random key, made the first time crosswalk runs in it.

    The server knows a folder by this key, so a folder that is renamed or
    moved keeps its project. A damaged file is replaced with a new key.
    """
    path = folder_file(folder)
    with contextlib.suppress(OSError, ValueError, TypeError, KeyError, AttributeError):
        key = json.loads(path.read_text(encoding="utf-8"))["folderKey"]
        return str(uuid.UUID(key))
    key = str(uuid.uuid4())
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"folderKey": key}, indent=2) + "\n", encoding="utf-8")
    return key
