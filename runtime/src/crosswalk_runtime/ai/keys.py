"""The AI keys a run is handed, held in memory for that run only.

The server unseals a user's keys for exactly the providers a run's AI steps
use and puts them on the run command as `aiKeys` (runKeysSchema in
folder.ts). The command takes them off the command before it keeps it, so
the command it reports and resends never holds them, and gives them to the
run as `AiKeys`, which never shows a key: not in its text, not when copied
or pickled, so a key cannot reach run.json, log.txt, the cache, or an error.
`forget` lets them go when the run ends.
"""

from __future__ import annotations

import threading
from collections.abc import Iterator, Mapping, MutableMapping
from typing import Any, NoReturn

# The providers the server hands keys for, as runKeysSchema names them.
KEY_PROVIDERS = ("anthropic", "openrouter")
# The field of the run command that carries them.
FIELD = "aiKeys"
_MOST = 500


class ProviderKey:
    """One provider's key, and for Anthropic the workspace it is used in. Never shown."""

    __slots__ = ("_secret", "spent", "workspace_id")

    _secret: str
    workspace_id: str | None
    # Set when the provider says the key's allowance is used up. A run is handed its keys
    # afresh, so this holds for the rest of one run, across every step that uses the key.
    spent: threading.Event

    def __init__(self, secret: str, workspace_id: str | None = None) -> None:
        if not isinstance(secret, str) or not 0 < len(secret) <= _MOST:
            raise ValueError("An AI key handed to the run is not in the expected form.")
        object.__setattr__(self, "_secret", secret)
        object.__setattr__(self, "workspace_id", workspace_id)
        object.__setattr__(self, "spent", threading.Event())

    def reveal(self) -> str:
        """The key itself, for the one client that sends it to its provider."""
        return self._secret

    def __setattr__(self, name: str, value: object) -> NoReturn:
        raise TypeError("An AI key cannot be changed.")

    def __repr__(self) -> str:
        return "ProviderKey(hidden)"

    __str__ = __repr__

    def __reduce__(self) -> NoReturn:
        raise TypeError("An AI key is never copied or saved.")

    def __copy__(self) -> NoReturn:
        raise TypeError("An AI key is never copied or saved.")

    def __deepcopy__(self, memo: object) -> NoReturn:
        raise TypeError("An AI key is never copied or saved.")


class AiKeys:
    """The keys of one run, by provider. Its text names the providers, never a key."""

    __slots__ = ("_keys",)

    def __init__(self, keys: Mapping[str, ProviderKey] | None = None) -> None:
        self._keys: dict[str, ProviderKey] = dict(keys or {})

    @classmethod
    def take(cls, command: MutableMapping[str, Any]) -> AiKeys:
        """Takes the keys off a run command, so the command can be kept without them.

        Raises ValueError, which never quotes a key, when they are not in the
        form the server sends; the command has lost them even then.
        """
        raw = command.pop(FIELD, None)
        if raw is None:
            return cls()
        if not isinstance(raw, dict) or not set(raw) <= set(KEY_PROVIDERS):
            raise ValueError("The AI keys handed to the run are not in the expected form.")
        keys: dict[str, ProviderKey] = {}
        for provider, entry in raw.items():
            if not isinstance(entry, dict):
                raise ValueError("The AI keys handed to the run are not in the expected form.")
            workspace = entry.get("workspaceId")
            if workspace is not None and not isinstance(workspace, str):
                raise ValueError("The AI keys handed to the run are not in the expected form.")
            keys[provider] = ProviderKey(entry.get("apiKey"), workspace)
        return cls(keys)

    def get(self, provider: str) -> ProviderKey | None:
        return self._keys.get(provider)

    @property
    def providers(self) -> frozenset[str]:
        return frozenset(self._keys)

    def __contains__(self, provider: object) -> bool:
        return provider in self._keys

    def __iter__(self) -> Iterator[str]:
        return iter(sorted(self._keys))

    def __bool__(self) -> bool:
        return bool(self._keys)

    def forget(self) -> None:
        """Lets every key go, as a run that ended does."""
        self._keys.clear()

    def __repr__(self) -> str:
        return f"AiKeys({', '.join(sorted(self._keys)) or 'none'})"

    __str__ = __repr__

    def __reduce__(self) -> NoReturn:
        raise TypeError("AI keys are never copied or saved.")

    def __copy__(self) -> NoReturn:
        raise TypeError("AI keys are never copied or saved.")

    def __deepcopy__(self, memo: object) -> NoReturn:
        raise TypeError("AI keys are never copied or saved.")


def _matches_by_ai(plan: Mapping[str, Any], settings: Mapping[str, Any]) -> bool:
    """Whether a Bring over pairs by a name match that ends with an AI step."""
    pairing = settings.get("pairing") or {}
    if pairing.get("kind") == "link":
        rule = next(
            (
                link.get("rule") or {}
                for link in plan.get("links") or []
                if link.get("id") == pairing.get("linkId")
            ),
            {},
        )
    else:
        rule = pairing.get("rule") or {}
    name_match = rule.get("nameMatch") if rule.get("kind") == "name_match" else None
    depth = (name_match or {}).get("depth") or {}
    return depth.get("ai") is not None


def ai_step_ids(plan: Mapping[str, Any]) -> frozenset[str]:
    """The ids of the plan's AI steps: Classify, Extract, and Bring overs whose match ends with AI.

    A Bring over made as a derived card is named by the card's id, as its
    run choices are.
    """
    found: set[str] = set()
    for card in plan.get("cards") or []:
        origin = card.get("origin") or {}
        if origin.get("kind") == "bring_over" and _matches_by_ai(plan, origin):
            found.add(str(card.get("id")))
        for step in card.get("steps") or []:
            tool = step.get("tool")
            if tool in ("classify", "extract") or (
                tool == "bring_over" and _matches_by_ai(plan, step)
            ):
                found.add(str(step.get("id")))
    return frozenset(found)


# The audits an AI model judges (JUDGED_AUDITS in plan.ts).
_JUDGED = frozenset({"deep", "wide", "custom"})


def providers_needed(plan: Mapping[str, Any]) -> frozenset[str]:
    """The providers the plan's AI steps and the judges of their audits use, as the server does.

    A choice for a step the plan no longer has is left out, and so is a
    judge of a name match with no AI step, which cannot run.
    """
    steps = ai_step_ids(plan)
    run_choices = plan.get("runChoices") or {}
    choices = run_choices.get("aiSteps") or {}
    audits = run_choices.get("audits") or {}
    return frozenset(
        str(choice["provider"])
        for step_id, choice in choices.items()
        if step_id in steps and isinstance(choice, dict) and choice.get("provider") is not None
    ) | frozenset(
        str(audit["judge"]["provider"])
        for step_id, audit in audits.items()
        if step_id in steps
        and isinstance(audit, dict)
        and audit.get("kind") in _JUDGED
        and isinstance(audit.get("judge"), dict)
        and audit["judge"].get("provider") is not None
    )
