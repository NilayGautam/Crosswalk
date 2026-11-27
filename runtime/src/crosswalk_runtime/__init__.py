"""Carries out a Crosswalk Plan with tested templates.

What a Plan means is defined in packages/contract/PLAN.md. The public API:

- `parse_formula`, `canonical`, and `check_formula` read formulas.
- `compile_plan` gives the thin script saved next to an output.
- `synthetic_check` runs a plan on made-up tables shaped like the dataset
  cards, to catch a plan that would fail before real data is touched.
- `estimate` runs every step on the real files and writes nothing.
- `run` carries out the plan and writes a new output folder.
- `run_script` is what a compiled script calls.

Every problem with a plan or its data is a `PlanError`, whose message is
plain sentences that never contain a cell value.
"""

from crosswalk_runtime.api import estimate, run, run_script, synthetic_check
from crosswalk_runtime.compile import VERSION, compile_plan
from crosswalk_runtime.errors import PlanError
from crosswalk_runtime.formula import Formula, canonical, check_formula, parse_formula

__version__ = VERSION

__all__ = [
    "Formula",
    "PlanError",
    "__version__",
    "canonical",
    "check_formula",
    "compile_plan",
    "estimate",
    "parse_formula",
    "run",
    "run_script",
    "synthetic_check",
]
