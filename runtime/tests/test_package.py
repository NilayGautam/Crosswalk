"""What the installed runtime says it needs, checked against what it uses."""

from __future__ import annotations

import re
from importlib.metadata import requires

# Polars 1.24.0 is the first release whose DataFrame.join takes nulls_equal,
# which the join template passes. Earlier releases refuse it with a TypeError.
FIRST_WITH_NULLS_EQUAL = (1, 24)


def test_the_least_polars_allowed_can_run_the_join() -> None:
    declared = [
        found
        for requirement in requires("crosswalk-runtime") or []
        if (found := re.fullmatch(r"polars>=(\d+)\.(\d+)", requirement.replace(" ", "")))
    ]
    assert len(declared) == 1
    least = (int(declared[0][1]), int(declared[0][2]))
    assert least >= FIRST_WITH_NULLS_EQUAL
