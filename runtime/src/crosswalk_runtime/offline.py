"""The offline lock: a plan that calls a model is refused before anything runs.

Offline mode makes no network connection, so a plan with an AI step cannot be
carried out in it. The page leaves those steps out; this is the second lock
behind it. It only reads the plan, so the script a plan compiles to is the
same text in both modes.

An audit judged by an AI is only ever run on an AI step, so it needs no
check of its own: a choice left behind for a step that is not one, or no
longer there, is never used, as `providers_needed` also reads it.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from crosswalk_runtime.ai.keys import ai_step_ids
from crosswalk_runtime.errors import PlanError

REFUSAL = (
    "This plan has AI steps (an AI name match, Classify or Extract), which need an AI and the "
    "internet. Offline mode makes no network connection. Remove them, or run crosswalk again and "
    "choose Online."
)


def offline_problems(plan: Mapping[str, Any]) -> list[str]:
    """Why the plan cannot run offline, in plain words, or [] when it can."""
    return [REFUSAL] if ai_step_ids(plan) else []


def refuse_offline(plan: Mapping[str, Any]) -> None:
    """Raises PlanError when the plan calls a model."""
    problems = offline_problems(plan)
    if problems:
        raise PlanError(*problems)
