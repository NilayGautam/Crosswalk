"""Compile a plan into the thin script saved next to its output."""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from typing import Any

from crosswalk_runtime.engine import Prepared, prepare
from crosswalk_runtime.errors import PlanError
from crosswalk_runtime.plan import load_datasets, load_plan
from crosswalk_runtime.version import VERSION

_INDENT = "    "


def check_plan(
    plan: Mapping[str, Any], datasets: Sequence[Mapping[str, Any]], *, proposed: bool = False
) -> Prepared:
    """The plan read and checked against its datasets, before any file is read.

    With `proposed`, as for measuring, proposed parts are read as if accepted.
    """
    loaded = load_datasets(datasets)
    return prepare(load_plan(plan, loaded, proposed=proposed), loaded)


def literal(value: object, depth: int = 0) -> str:
    """JSON data as a Python literal: keys sorted, one item per line, always the same text."""
    inner, outer = _INDENT * (depth + 1), _INDENT * depth
    if isinstance(value, Mapping):
        if not value:
            return "{}"
        items = [f"{inner}{key!r}: {literal(value[key], depth + 1)}," for key in sorted(value)]
        return "{\n" + "\n".join(items) + f"\n{outer}}}"
    if isinstance(value, list | tuple):
        if not value:
            return "[]"
        items = [f"{inner}{literal(item, depth + 1)}," for item in value]
        return "[\n" + "\n".join(items) + f"\n{outer}]"
    if value is None or isinstance(value, bool | int | str):
        return repr(value)
    if isinstance(value, float) and math.isfinite(value):
        return repr(value)
    raise PlanError("The plan holds a value that is not plain data.")


def compile_plan(plan: Mapping[str, Any], datasets: Sequence[Mapping[str, Any]]) -> str:
    """The script that carries out the plan with this runtime.

    The plan and its datasets are embedded as data. The same plan, datasets,
    and runtime version always give the same text, byte for byte. A plan with
    a proposed part, or any other problem found before reading files, raises
    PlanError.
    """
    check_plan(plan, datasets)
    return script_text(plan, datasets)


def script_text(plan: Mapping[str, Any], datasets: Sequence[Mapping[str, Any]]) -> str:
    """The script for a plan already checked."""
    return (
        f"# Crosswalk run script, compiled by crosswalk-runtime {VERSION}.\n"
        "#\n"
        "# It carries out the Plan below with the Crosswalk runtime's tested templates.\n"
        "# The same Plan and runtime version always compile to this same file.\n"
        f"# To run it again, install crosswalk-runtime {VERSION} and, from the data\n"
        "# folder, run: python <path to this file>\n"
        "# The output goes to a new folder beside this one, in its canvas's runs folder.\n"
        "\n"
        "from crosswalk_runtime import run_script\n"
        "\n"
        f"PLAN = {literal(plan)}\n"
        "\n"
        f"DATASETS = {literal(list(datasets))}\n"
        "\n"
        'if __name__ == "__main__":\n'
        f"    run_script(PLAN, DATASETS, made_with={VERSION!r}, script=__file__)\n"
    )
