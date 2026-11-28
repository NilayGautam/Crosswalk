"""Carries out a Crosswalk Plan with tested templates.

What a Plan means is defined in packages/contract/PLAN.md. The public API:

- `parse_formula`, `canonical`, and `check_formula` read formulas.
- `compile_plan` gives the thin script saved next to an output.
- `synthetic_check` runs a plan on made-up tables shaped like the dataset
  cards, to catch a plan that would fail before real data is touched.
- `estimate` runs every step on the real files and writes nothing but the cache.
- `run` carries out the plan and writes a new output folder, or resumes the
  run that `incomplete_run` names.
- `Progress` watches an estimate or run step by step, and can stop it
  between two steps, which raises `Stopped`.
- `run_script` is what a compiled script calls.

Every problem with a plan or its data is a `PlanError`, whose message is
plain sentences that never contain a cell value.
"""

from crosswalk_runtime.api import estimate, incomplete_run, run, run_script, synthetic_check
from crosswalk_runtime.compile import VERSION, compile_plan
from crosswalk_runtime.errors import PlanError, Stopped
from crosswalk_runtime.formula import Formula, canonical, check_formula, parse_formula
from crosswalk_runtime.progress import Progress, Snapshot

__version__ = VERSION

__all__ = [
    "Formula",
    "PlanError",
    "Progress",
    "Snapshot",
    "Stopped",
    "__version__",
    "canonical",
    "check_formula",
    "compile_plan",
    "estimate",
    "incomplete_run",
    "parse_formula",
    "run",
    "run_script",
    "synthetic_check",
]
