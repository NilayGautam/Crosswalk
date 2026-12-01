"""Carries out a Crosswalk Plan with tested templates.

What a Plan means is defined in packages/contract/PLAN.md. The public API:

- `parse_formula`, `canonical`, and `check_formula` read formulas.
- `compile_plan` gives the thin script saved next to the output files.
- `synthetic_check` runs a plan on made-up tables shaped like the dataset
  cards, to catch a plan that would fail before real data is touched.
- `estimate` runs every step on the real files and writes nothing but the cache.
- `measure` counts how the rows of two cards pair under each pairing option,
  for the Bring over dialog and the name match settings, and sends counts only.
- `sample_pairs` draws a seeded number of the pairs a link or Bring over
  makes, before any run and by the rules alone, into a file in the canvas's
  folder for the person to read, and never changes the plan.
- `run` carries out the plan and writes a new output folder, or resumes the
  run that `incomplete_run` names.
- `Progress` watches an estimate or run step by step, and can stop it
  between two steps, which raises `Stopped`.
- `run_script` is what a compiled script calls.
- `draw_examples` draws a seeded number of a finished run's name match
  decisions into a file in the run's folder, for the person to read, and
  never changes an output.
- A run audits each name match as its plan chose (audit.py); `score_sheet`
  reads back a verdict sheet a by-hand audit wrote, once the person filled it
  in, and `waiting_sheets` finds the sheets still waiting.

Every problem with a plan or its data is a `PlanError`, whose message is
plain sentences that never contain a cell value.
"""

from crosswalk_runtime.api import (
    estimate,
    incomplete_run,
    measure,
    run,
    run_script,
    sample_pairs,
    synthetic_check,
)
from crosswalk_runtime.audit import Scored, accuracy_line, score_sheet, waiting_sheets
from crosswalk_runtime.compile import VERSION, compile_plan
from crosswalk_runtime.errors import PlanError, Stopped
from crosswalk_runtime.examples import Drawn, draw_examples
from crosswalk_runtime.formula import Formula, canonical, check_formula, parse_formula
from crosswalk_runtime.progress import Progress, Snapshot

__version__ = VERSION

__all__ = [
    "Drawn",
    "Formula",
    "PlanError",
    "Progress",
    "Scored",
    "Snapshot",
    "Stopped",
    "__version__",
    "accuracy_line",
    "canonical",
    "check_formula",
    "compile_plan",
    "draw_examples",
    "estimate",
    "incomplete_run",
    "measure",
    "parse_formula",
    "run",
    "run_script",
    "sample_pairs",
    "score_sheet",
    "synthetic_check",
    "waiting_sheets",
]
