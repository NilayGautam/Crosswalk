"""AI answers kept on this machine, so a run asked again, or resumed, never pays twice.

The cache lives in the canvas's folder, `crosswalk/<canvas>/ai-cache/`, one
file per provider and model. An answer is kept under the SHA-256 of the
provider, the model, the prompt's version, the template's version, and the
exact data the request sends, prompt text included, so a change to any of
them asks again.

The file is written every CHECKPOINT_EVERY new answers and when the work
stops, whole and then renamed into place, so an interrupted run finds every
answer up to its last checkpoint. A file of another CACHE_SCHEMA_VERSION, or
one that does not read, is treated as empty and written over.

Answers came from the AI about the user's own data, and nothing in the
cache is ever sent anywhere. It never holds a key.
"""

from __future__ import annotations

import hashlib
import json
import re
import threading
import uuid
from pathlib import Path
from typing import Any

from crosswalk_runtime.ai.base import Answer, Prompt, payload_text
from crosswalk_runtime.outbound import Outbound

# Bump to drop every answer kept in an older form.
CACHE_SCHEMA_VERSION = 1
CHECKPOINT_EVERY = 100
FOLDER = "ai-cache"
_UNSAFE = re.compile(r"[^A-Za-z0-9._-]")


def answer_key(provider: str, model: str, prompt: Prompt, payload: Outbound) -> str:
    parts = [provider, model, prompt.prompt_version, prompt.template_version]
    text = json.dumps(parts, separators=(",", ":")) + "\n" + payload_text(prompt, payload)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


class AnswerCache:
    """The answers of one provider's model for a canvas, read once and checkpointed."""

    def __init__(
        self,
        work: Path,
        provider: str,
        model: str,
        *,
        every: int = CHECKPOINT_EVERY,
    ) -> None:
        self.provider = provider
        self.model = model
        self.path = work / FOLDER / f"{_UNSAFE.sub('_', provider)}-{_UNSAFE.sub('_', model)}.json"
        self.every = max(1, every)
        self._lock = threading.Lock()
        self._unsaved = 0
        self._entries: dict[str, dict[str, Any]] = self._read()

    def _read(self) -> dict[str, dict[str, Any]]:
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        if (
            not isinstance(raw, dict)
            or raw.get("schemaVersion") != CACHE_SCHEMA_VERSION
            or raw.get("provider") != self.provider
            or raw.get("model") != self.model
            or not isinstance(raw.get("entries"), dict)
        ):
            return {}
        return {str(k): v for k, v in raw["entries"].items() if isinstance(v, dict)}

    def key(self, prompt: Prompt, payload: Outbound) -> str:
        return answer_key(self.provider, self.model, prompt, payload)

    def get(self, key: str) -> Answer | None:
        with self._lock:
            raw = self._entries.get(key)
        if raw is None:
            return None
        try:
            return Answer.from_json(raw)
        except (KeyError, TypeError, ValueError):
            return None

    def __len__(self) -> int:
        with self._lock:
            return len(self._entries)

    def put(self, key: str, answer: Answer) -> None:
        """Keeps an answer, and writes the file once enough new ones have come."""
        with self._lock:
            self._entries[key] = answer.to_json()
            self._unsaved += 1
            due = self._unsaved >= self.every
        if due:
            self.save()

    def save(self) -> None:
        """Writes every answer kept, whole, in place of the file there was."""
        with self._lock:
            if self._unsaved == 0:
                return
            body = {
                "schemaVersion": CACHE_SCHEMA_VERSION,
                "provider": self.provider,
                "model": self.model,
                "entries": dict(self._entries),
            }
            self._unsaved = 0
            self.path.parent.mkdir(parents=True, exist_ok=True)
            partial = self.path.with_name(f".{self.path.name}.{uuid.uuid4().hex}.partial")
            partial.write_text(json.dumps(body, ensure_ascii=False), encoding="utf-8")
            partial.replace(self.path)
