"""The offline lock: a plan that calls a model is refused before anything runs.

Offline mode makes no network connection, so a plan with an AI step or an
audit judged by an AI cannot be carried out in it. The page leaves those
out; this is the second lock behind it. It only reads the plan, so the
script a plan compiles to is the same text in both modes.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from crosswalk_runtime.ai.keys import _JUDGED, ai_step_ids
from crosswalk_runtime.errors import PlanError

REFUSAL = (
    "This plan has {what}, which need an AI and the internet. Offline mode makes no network "
    "connection. Remove {them}, or run crosswalk again and choose Online."
)


def offline_problems(plan: Mapping[str, Any]) -> list[str]:
    """Why the plan cannot run offline, in plain words, or [] when it can."""
    steps = ai_step_ids(plan)
    audits = (plan.get("runChoices") or {}).get("audits") or {}
    judged = [
        step_id
        for step_id, audit in audits.items()
        if isinstance(audit, dict) and audit.get("kind") in _JUDGED
    ]
    problems = []
    if steps:
        problems.append(
            REFUSAL.format(what="AI steps (an AI name match, Classify or Extract)", them="them")
        )
    elif judged:
        problems.append(REFUSAL.format(what="an audit judged by an AI", them="it"))
    return problems


def refuse_offline(plan: Mapping[str, Any]) -> None:
    """Raises PlanError when the plan calls a model."""
    problems = offline_problems(plan)
    if problems:
        raise PlanError(*problems)
