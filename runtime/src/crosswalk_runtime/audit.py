"""The auditor: a seeded, stratified sample of a name match's decisions, judged and scored.

After a run writes a name match's decisions, its audit (the plan's
`runChoices.audits[<Bring over id>]`, chosen on the estimate screen) draws
a sample of them and has it judged:

- The decisions fall into groups: matches the AI made (`ai`), matches the
  rules and the fuzzy step made (`rules`), and rows with no match that had
  close names to choose from (`unmatched`). Reviewed pairs are trusted, so
  they are never audited, and a row with no close name gave nothing to
  choose from; both are counted as not audited.
- Within each group the sample is drawn over distinct pairs of names, so a
  name that appears a thousand times is judged once, with `random.Random`
  and the choice's seed, which run.json records with the sampled rows: the
  same seed and decisions always give the same sample.
- `deep` samples 100 rows from the fewer groups where judgment was made,
  `wide` 40 from every group, and `custom` and `by_hand` the number the
  person set. A judged audit asks a second model, never the matcher, through
  the same outbound gate, so it sends exactly what the AI step was agreed
  to send. `by_hand` writes a verdict sheet for the person to fill in, which
  `score_sheet` reads back.
- Accuracy is correct over correct and wrong in each group, with its 95%
  Wilson interval, and over all groups weighted by their sizes. Unsure
  verdicts are left out and counted on their own.

A Classify or Extract step is audited the same way, over two groups: the
rows the AI answered (`ai`) and the rows it was asked about and left blank
(`unmatched`), sampled over distinct inputs. A row with nothing to read was
not asked, so it is not audited. Its judge sees the row's columns as the
step was agreed to send them, and the step's answer beside them.

The auditor never changes the output it audited. Its sample and verdicts
stay in the run's `audits/` folder; run.json and the run's result hold
counts, row numbers, and the seed, never a value.
"""

from __future__ import annotations

import math
import random
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import polars as pl

from crosswalk_runtime.ai.base import Prompt
from crosswalk_runtime.ai.cache import AnswerCache
from crosswalk_runtime.ai.decide import Counted, decide_all
from crosswalk_runtime.ai.registry import registry
from crosswalk_runtime.errors import PlanError
from crosswalk_runtime.examples import (
    VERDICT,
    VERDICT_REASON,
    bring_label,
    free_path,
    held_run,
    read_record,
    read_sheet,
    readable,
    write_record,
)
from crosswalk_runtime.outbound import AiStep, StepChoice, gate, gate_match
from crosswalk_runtime.plan import Plan
from crosswalk_runtime.table import RunLog
from crosswalk_runtime.templates.ai_rows import NOTE_INTRO as STEP_NOTE
from crosswalk_runtime.templates.ai_rows import choices_of, made_columns

# The audits (AUDIT_KINDS in plan.ts), and those an AI model judges.
KINDS = ("deep", "wide", "custom", "by_hand", "none")
JUDGED = ("deep", "wide", "custom")
# The groups a name match's decisions fall into (AUDIT_GROUPS in audit.ts).
AI = "ai"
RULES = "rules"
UNMATCHED = "unmatched"
GROUPS = (AI, RULES, UNMATCHED)
# Rows no audit judges.
REVIEWED = "reviewed"
NO_CLOSE_NAME = "no_close_name"
GROUP_LABELS = {
    AI: "Matches the AI made",
    RULES: "Rule and fuzzy matches",
    UNMATCHED: "Rows with no match",
}
# The rows each group gives a fixed audit, and a custom or by-hand one until the person says.
PER_GROUP = {"deep": 100, "wide": 40}
DEFAULT_PER_GROUP = {"custom": 30, "by_hand": 20}
MOST_PER_GROUP = 500
MOST_SEED = 2_147_483_647
# Inside a run's folder: each audit's sheet.
AUDITS = "audits"

# A judge's verdicts.
CORRECT = "correct"
WRONG = "wrong"
UNSURE = "unsure"
VERDICTS = (CORRECT, WRONG, UNSURE)
# What a person may write in a verdict sheet for each, read trimmed and ignoring case.
VERDICT_WORDS = {
    CORRECT: frozenset({"correct", "right", "yes", "y", "true", "1"}),
    WRONG: frozenset({"wrong", "incorrect", "no", "n", "false", "0"}),
    UNSURE: frozenset({"unsure", "uncertain", "not sure", "?", "maybe"}),
}
# The z of a two-sided 95% interval.
Z95 = 1.959963984540054

# The judge's fixed prompt. A new prompt is a new version, which is asked again.
JUDGE_PROMPT_VERSION = "1"
JUDGE_TEMPLATE_VERSION = "1"
JUDGE_QUESTION = "decision_right"
JUDGE_TASK = "Judge whether a name match decided this row rightly."
_EVIDENCE = (
    "Beside each name are its identifiers, such as a state, a ticker, or a CUSIP, as evidence: "
    "an identifier that agrees makes the two more likely the same entity, one that disagrees "
    "makes them less likely, and a blank one says nothing. Two names are the same entity only "
    "when both refer to the same organization or person, not to a related one such as a parent, "
    "a subsidiary, or another with a similar name. Answer unsure when the row does not show "
    "enough to tell, and give a one-line reason."
)
JUDGE_MATCH_INSTRUCTIONS = (
    'The row holds one name from the near file, in the columns whose names start with "near:", '
    'and the name the match paired it with, in the columns that start with "candidate 1:". Any '
    'further candidates, "candidate 2:" and on, are other close names the match could have '
    f"chosen. {_EVIDENCE}"
)
JUDGE_NO_MATCH_INSTRUCTIONS = (
    'The row holds one name from the near file, in the columns whose names start with "near:", '
    "and the close names found for it in the far file, in the columns that start with "
    '"candidate 1:", "candidate 2:", and so on, the closest first. The match decided that none '
    f"of them is the same entity as the near name. {_EVIDENCE}"
)
JUDGE_MATCH_CHOICES = {
    CORRECT: "Candidate 1, the name the match chose, is the same entity as the near name.",
    WRONG: "Candidate 1 is not the same entity as the near name.",
    UNSURE: "The row does not show enough to tell.",
}
JUDGE_NO_MATCH_CHOICES = {
    CORRECT: "No candidate is the same entity as the near name.",
    WRONG: "One of the candidates is the same entity as the near name.",
    UNSURE: "The row does not show enough to tell.",
}
NOTE_INTRO = "The person who set up this match noted:"


def judge_prompt(matched: bool, note: str | None = None) -> Prompt:
    """The judge's prompt for a row the match matched, or for one it left with no match."""
    instructions = JUDGE_MATCH_INSTRUCTIONS if matched else JUDGE_NO_MATCH_INSTRUCTIONS
    written = (note or "").strip()
    if written:
        instructions = f"{instructions}\n\n{NOTE_INTRO} {written}"
    return Prompt(
        question=JUDGE_QUESTION,
        task=JUDGE_TASK,
        instructions=instructions,
        choices=JUDGE_MATCH_CHOICES if matched else JUDGE_NO_MATCH_CHOICES,
        prompt_version=JUDGE_PROMPT_VERSION,
        template_version=JUDGE_TEMPLATE_VERSION,
        brief=True,
    )


# The judge's prompts for Classify and Extract. A new prompt is a new version, asked again.
ROW_JUDGE_PROMPT_VERSION = "1"
ROW_JUDGE_TEMPLATE_VERSION = "1"
_ROW_VERDICT = (
    "Answer unsure when the row does not show enough to tell, and give a one-line reason."
)
ROW_JUDGE_CHOICES = {
    CORRECT: "The step's answer is right for this row.",
    WRONG: "The step's answer is wrong for this row.",
    UNSURE: "The row does not show enough to tell.",
}


def row_judge_prompt(step: Mapping[str, Any], answered: bool) -> Prompt:
    """The judge's prompt for a row a Classify or Extract step answered, or left blank."""
    name = str(step["name"])
    reads = "The row holds the columns the step read, each under its name on the card"
    if step["tool"] == "classify":
        listed = ", ".join(f'"{category}"' for category in choices_of(step))
        task = "Judge whether a Classify step put this row in the right category."
        if answered:
            body = (
                f'{reads}, and the category the step put it in, in the column "{name}". The step '
                f"could choose among these categories: {listed}. Answer correct when that "
                "category fits the row best, and wrong when another fits it better."
            )
        else:
            body = (
                f'{reads}, and the column "{name}", which the step left blank because its answer '
                f"was not one of its categories: {listed}. Answer correct when none of them fits "
                "the row, and wrong when one does."
            )
    else:
        field = str(step["field"]).strip()
        task = "Judge whether an Extract step found the right value in this row."
        if answered:
            body = (
                f"{reads}, and the value the step found for this field, in the column "
                f'"{name}": {field}. Answer correct when the row gives that value for the field, '
                "and wrong when it gives another, or none."
            )
        else:
            body = (
                f'{reads}, and the column "{name}", which the step left blank: it found no value '
                f"in the row for this field: {field}. Answer correct when the row does not hold "
                "the field, and wrong when it does."
            )
    instructions = f"{body} {_ROW_VERDICT}"
    written = str(step.get("note") or "").strip()
    if written:
        instructions = f"{instructions}\n\n{STEP_NOTE} {written}"
    return Prompt(
        question=JUDGE_QUESTION,
        task=task,
        instructions=instructions,
        choices=ROW_JUDGE_CHOICES,
        prompt_version=ROW_JUDGE_PROMPT_VERSION,
        template_version=ROW_JUDGE_TEMPLATE_VERSION,
        brief=True,
    )


@dataclass(frozen=True)
class AuditChoice:
    """What the person chose to audit one name match with (auditChoiceSchema in plan.ts)."""

    kind: str
    judge_provider: str | None
    judge_model: str | None
    per_group: int | None
    seed: int

    @property
    def judged(self) -> bool:
        return self.kind in JUDGED

    def wanted(self) -> int:
        """The rows sampled from each group the audit samples."""
        if self.kind in PER_GROUP:
            return PER_GROUP[self.kind]
        if self.kind in DEFAULT_PER_GROUP:
            return self.per_group or DEFAULT_PER_GROUP[self.kind]
        return 0

    def judge(self) -> dict[str, str] | None:
        if self.judge_provider is None or self.judge_model is None:
            return None
        return {"provider": self.judge_provider, "model": self.judge_model}


def audit_choices(plan: Mapping[str, Any]) -> dict[str, AuditChoice]:
    """The audits the plan was agreed to with, by the name match's Bring over id."""
    raw = (plan.get("runChoices") or {}).get("audits") or {}
    found: dict[str, AuditChoice] = {}
    try:
        for step_id, choice in raw.items():
            judge = choice.get("judge")
            per_group = choice.get("perGroup")
            seed = choice["seed"]
            kind = str(choice["kind"])
            if (
                kind not in KINDS
                or not isinstance(seed, int)
                or not 0 <= seed <= MOST_SEED
                or (per_group is not None and not 1 <= int(per_group) <= MOST_PER_GROUP)
            ):
                raise ValueError
            found[str(step_id)] = AuditChoice(
                kind=kind,
                judge_provider=None if judge is None else str(judge["provider"]),
                judge_model=None if judge is None else str(judge["model"]),
                per_group=None if per_group is None else int(per_group),
                seed=seed,
            )
    except (KeyError, TypeError, ValueError, AttributeError):
        raise PlanError("The plan's choices for its audits are not in the expected form.") from None
    return found


def groups_for(kind: str, reach: str) -> tuple[str, ...]:
    """The groups an audit samples: deep the fewer where judgment was made, the others all."""
    if kind == "none":
        return ()
    decided = AI if reach == "ai" else RULES
    if kind == "deep":
        return (decided, UNMATCHED)
    return GROUPS if reach == "ai" else (RULES, UNMATCHED)


def _name_match(plan: Plan, settings: Mapping[str, Any]) -> Mapping[str, Any] | None:
    pairing = settings.get("pairing") or {}
    if pairing.get("kind") == "link":
        link = plan.links.get(str(pairing.get("linkId")))
        rule = {} if link is None else link.get("rule") or {}
    else:
        rule = pairing.get("rule") or {}
    return rule.get("nameMatch") if rule.get("kind") == "name_match" else None


def name_matches(plan: Plan) -> dict[str, str]:
    """Each Bring over that pairs by a name match, by its id, with how far it goes.

    "rules" for its rules only, "fuzzy" for a fuzzy step, and "ai" for an AI
    step after it, as `nameMatchesOf` in audit.ts gives them.
    """
    found: dict[str, str] = {}

    def add(step_id: str, settings: Mapping[str, Any]) -> None:
        name_match = _name_match(plan, settings)
        if name_match is None:
            return
        depth = name_match.get("depth") or {}
        found[step_id] = (
            "ai"
            if depth.get("ai") is not None
            else "fuzzy"
            if depth.get("fuzzy") is not None
            else "rules"
        )

    for card in plan.cards.values():
        if card.kind == "bring_over":
            add(card.id, card.origin)
        for step in card.steps:
            if step.get("tool") == "bring_over":
                add(str(step["id"]), step)
    return found


def row_steps(plan: Plan) -> dict[str, str]:
    """Each Classify and Extract step, by its id, with its tool."""
    return {
        str(step["id"]): str(step["tool"])
        for card in plan.cards.values()
        for step in card.steps
        if step.get("tool") in ("classify", "extract")
    }


def audit_problems(plan: Plan) -> list[str]:
    """What stops a run for its audits, in plain words, as `auditProblems` in audit.ts.

    A name match that made fuzzy or AI decisions must choose an audit; an AI
    judge is offered only for a match with an AI step, and is a model the
    registry offers that is not the matcher.
    """
    choices = audit_choices(plan.raw)
    matchers = (plan.raw.get("runChoices") or {}).get("aiSteps") or {}
    problems: list[str] = []
    reaches = {**name_matches(plan), **dict.fromkeys(row_steps(plan), "row")}
    for step_id, reach in reaches.items():
        label = bring_label(plan.raw, step_id)
        choice = choices.get(step_id)
        if choice is None:
            if reach != "rules":
                problems.append(
                    f"{label} has no audit chosen. Choose one on the estimate screen, or choose "
                    "no audit."
                )
            continue
        if choice.judged and reach not in ("ai", "row"):
            problems.append(
                f"{label} has no AI step, so no AI judge has columns it was agreed to send. "
                "Audit it by hand, or choose no audit."
            )
            continue
        if not choice.judged:
            continue
        if choice.judge_provider is None or choice.judge_model is None:
            problems.append(f"{label} has no judge chosen for its audit. Choose one.")
            continue
        model = registry().find(choice.judge_provider, choice.judge_model)
        if model is None:
            problems.append(
                f"{label} is audited by a model Crosswalk does not offer. Choose another judge."
            )
            continue
        matcher = matchers.get(step_id) or {}
        if (matcher.get("provider"), matcher.get("model")) == (
            choice.judge_provider,
            choice.judge_model,
        ):
            made = "gave its answers" if reach == "row" else "made its matches"
            problems.append(
                f"{label} would be judged by {model.name}, the model that {made}. "
                "A model cannot check its own answers, so choose a different judge."
            )
    return problems


def judge_providers(plan: Plan) -> frozenset[str]:
    """The providers the plan's judged audits use, for the keys a run is handed."""
    reaches = {**name_matches(plan), **dict.fromkeys(row_steps(plan), "row")}
    return frozenset(
        str(choice.judge_provider)
        for step_id, choice in audit_choices(plan.raw).items()
        if choice.judged
        and reaches.get(step_id) in ("ai", "row")
        and choice.judge_provider is not None
    )


def group_rows(frame: pl.DataFrame) -> dict[str, list[int]]:
    """The rows of the decisions in each group, and in each kind not audited, in near order."""
    found: dict[str, list[int]] = {name: [] for name in (*GROUPS, REVIEWED, NO_CLOSE_NAME)}
    decisions = frame.get_column("decision").to_list()
    sources = frame.get_column("source").to_list()
    candidates = (
        frame.get_column("candidates").to_list()
        if "candidates" in frame.columns
        else [None] * frame.height
    )
    for at, (decision, source, close) in enumerate(
        zip(decisions, sources, candidates, strict=True)
    ):
        if source == REVIEWED:
            found[REVIEWED].append(at)
        elif decision == "match":
            found[AI if source == "ai" else RULES].append(at)
        elif close:
            found[UNMATCHED].append(at)
        else:
            found[NO_CLOSE_NAME].append(at)
    return found


# Inside a Classify or Extract step's decisions: rows with nothing to read.
NOTHING = "nothing"


def row_groups(frame: pl.DataFrame) -> dict[str, list[int]]:
    """A Classify or Extract step's rows in each group, and those with nothing to read."""
    found: dict[str, list[int]] = {AI: [], UNMATCHED: [], NOTHING: []}
    for at, decision in enumerate(frame.get_column("decision").to_list()):
        found[
            AI if decision == "answered" else UNMATCHED if decision == "blank" else NOTHING
        ].append(at)
    return found


def draw_sample(
    frame: pl.DataFrame,
    groups: Mapping[str, Sequence[int]],
    wanted: Mapping[str, int],
    seed: int,
    keys: Sequence[str] = ("nearKey", "partnerKey"),
) -> dict[str, list[int]]:
    """A seeded sample of each group's rows, without replacement, over distinct keys.

    The first row of each distinct pair of near and partner keys stands for
    it, or of each distinct input for a Classify or Extract step, and the
    groups are drawn in GROUPS order from one `random.Random`, so the same
    seed and decisions always give the same rows.
    """
    columns = [frame.get_column(key).to_list() for key in keys]
    draw = random.Random(seed)
    sample: dict[str, list[int]] = {}
    for group in GROUPS:
        first: dict[tuple[str | None, ...], int] = {}
        for at in groups.get(group, ()):
            first.setdefault(tuple(column[at] for column in columns), at)
        pool = list(first.values())
        take = min(max(0, wanted.get(group, 0)), len(pool))
        sample[group] = sorted(draw.sample(pool, take))
    return sample


def wilson(correct: float, judged: float, z: float = Z95) -> tuple[float, float] | None:
    """The Wilson score interval of `correct` out of `judged`, or None when none was judged.

    `judged` may be an effective sample size, as the overall accuracy uses.
    """
    if judged <= 0:
        return None
    share = correct / judged
    spread = z * z / judged
    centre = (share + spread / 2) / (1 + spread)
    half = z * math.sqrt(share * (1 - share) / judged + spread / (4 * judged)) / (1 + spread)
    # All correct or all wrong reaches the end exactly, which rounding alone would miss.
    low = 0.0 if correct <= 0 else max(0.0, centre - half)
    high = 1.0 if correct >= judged else min(1.0, centre + half)
    return low, high


@dataclass(frozen=True)
class GroupScore:
    group: str
    size: int
    sampled: int
    correct: int
    wrong: int
    unsure: int

    @property
    def judged(self) -> int:
        return self.correct + self.wrong

    @property
    def accuracy(self) -> float | None:
        return None if self.judged == 0 else self.correct / self.judged

    def to_json(self) -> dict[str, Any]:
        interval = wilson(self.correct, self.judged)
        return {
            "group": self.group,
            "size": self.size,
            "sampled": self.sampled,
            "correct": self.correct,
            "wrong": self.wrong,
            "unsure": self.unsure,
            "accuracy": self.accuracy,
            "interval": None if interval is None else list(interval),
        }


def overall(scores: Sequence[GroupScore]) -> tuple[float | None, tuple[float, float] | None]:
    """The accuracy over every group judged, weighted by the groups' sizes, and its interval.

    Each group's accuracy counts by its share of the rows of the groups that
    have a verdict. The interval is Wilson's at the effective sample size of
    the weighted estimate, p(1 - p) / its variance, which for one group is
    exactly that group's interval; when every group is all correct or all
    wrong, the variance is 0 and the rows judged are the sample size.
    """
    judged = [score for score in scores if score.judged > 0]
    total = sum(score.size for score in judged)
    if not judged or total == 0:
        return None, None
    weights = [score.size / total for score in judged]
    accuracy = sum(
        weight * (score.accuracy or 0.0) for weight, score in zip(weights, judged, strict=True)
    )
    variance = sum(
        weight * weight * (score.accuracy or 0.0) * (1 - (score.accuracy or 0.0)) / score.judged
        for weight, score in zip(weights, judged, strict=True)
    )
    if variance > 0:
        effective = accuracy * (1 - accuracy) / variance
    else:
        effective = float(sum(score.judged for score in judged))
    return accuracy, wilson(accuracy * effective, effective)


def read_verdict(text: str) -> str | None:
    """A verdict as a person or a judge wrote it: correct, wrong, unsure, or None for neither."""
    word = " ".join(text.strip().lower().split())
    for verdict, words in VERDICT_WORDS.items():
        if word in words:
            return verdict
    return None


def _scores(
    groups: Mapping[str, Sequence[int]],
    sample: Mapping[str, Sequence[int]],
    verdicts: Mapping[int, str],
    audited: Sequence[str],
) -> list[GroupScore]:
    return [
        GroupScore(
            group=group,
            size=len(groups.get(group, ())),
            sampled=len(sample.get(group, ())),
            correct=sum(1 for row in sample.get(group, ()) if verdicts.get(row) == CORRECT),
            wrong=sum(1 for row in sample.get(group, ()) if verdicts.get(row) == WRONG),
            unsure=sum(1 for row in sample.get(group, ()) if verdicts.get(row) == UNSURE),
        )
        for group in audited
    ]


def scored(entry: dict[str, Any], scores: Sequence[GroupScore]) -> dict[str, Any]:
    """The audit's entry with its groups' verdicts and its accuracy over all of them."""
    accuracy, interval = overall(scores)
    return {
        **entry,
        "groups": [score.to_json() for score in scores],
        "correct": sum(score.correct for score in scores),
        "wrong": sum(score.wrong for score in scores),
        "unsure": sum(score.unsure for score in scores),
        "accuracy": accuracy,
        "interval": None if interval is None else list(interval),
    }


# What a sheet holds beyond the decisions' own columns.
AUDIT_ROW = "Audit row"
GROUP = "Group"
ROW_ON_CARD = "Row on the card"


# A Classify or Extract step's decisions as the person reads them in a sheet.
ROW_COLUMNS: tuple[tuple[str, str], ...] = (
    ("Answer", "value"),
    ("Read", "inputs"),
    ("Reason", "reason"),
    ("AI answer", "answer"),
    ("Confidence", "confidence"),
    ("Model", "model"),
    (ROW_ON_CARD, "row"),
)
ROW_GROUP_LABELS = {
    "classify": {AI: "Rows the AI put in a category", UNMATCHED: "Rows left blank"},
    "extract": {AI: "Rows the AI found a value for", UNMATCHED: "Rows left blank"},
}


def readable_rows(frame: pl.DataFrame) -> pl.DataFrame:
    """A Classify or Extract step's decisions under the headers of ROW_COLUMNS."""
    table = frame.with_columns(pl.col("row") + 1)
    return table.select([pl.col(field).alias(header) for header, field in ROW_COLUMNS])


def _sheet(
    frame: pl.DataFrame,
    sample: Mapping[str, Sequence[int]],
    verdicts: Mapping[int, tuple[str, str]],
    tool: str = "name_match",
) -> pl.DataFrame:
    """The sample as a sheet: one row each, by group, with its verdict and why, or blank."""
    rows = [(group, row) for group in GROUPS for row in sample.get(group, ())]
    shown = readable if tool == "name_match" else readable_rows
    labels = ROW_GROUP_LABELS.get(tool, GROUP_LABELS)
    table = shown(frame[[row for _, row in rows]]) if rows else shown(frame.head(0))
    return table.with_columns(
        pl.Series(AUDIT_ROW, list(range(1, len(rows) + 1)), dtype=pl.Int64),
        pl.Series(GROUP, [labels[group] for group, _ in rows], dtype=pl.String),
        pl.Series(VERDICT, [verdicts.get(row, ("", ""))[0] for _, row in rows], dtype=pl.String),
        pl.Series(
            VERDICT_REASON, [verdicts.get(row, ("", ""))[1] for _, row in rows], dtype=pl.String
        ),
    ).select(AUDIT_ROW, GROUP, *table.columns, VERDICT, VERDICT_REASON)


def _write_sheet(path: Path, table: pl.DataFrame) -> None:
    path.parent.mkdir(exist_ok=True)
    # With a byte order mark, a spreadsheet opened by double-clicking reads accents as written.
    table.write_csv(path, include_bom=True)


def _judge(
    match: Any,
    choice: AuditChoice,
    frame: pl.DataFrame,
    sample: Mapping[str, Sequence[int]],
    ai: Any,
) -> tuple[dict[int, tuple[str, str]], dict[str, Any]]:
    """Each sampled row's verdict and reason from the judge, and what asking it cost.

    The judge sees what the AI step was agreed to send, through the same
    gate, for the judge's own provider and model: the near row, and the far
    rows of its partner first and then its other close names, or of its
    close names for a row with no match. Every row is gated before anything
    is sent.
    """
    assert choice.judge_provider is not None and choice.judge_model is not None
    if match.choice is None:
        raise PlanError(f"{match.step.label} has no choices of what it may send.")
    if (match.choice.provider, match.choice.model) == (choice.judge_provider, choice.judge_model):
        raise PlanError(
            f"{match.step.label} would be judged by the model that made its matches. Choose a "
            "different judge."
        )
    step = AiStep(match.step.step_id, f"{match.step.label} (audit)", compares_names=True)
    choices = {
        step.step_id: StepChoice(choice.judge_provider, choice.judge_model, match.choice.columns)
    }
    token_key = ai.token_key()
    first_rows = frame.get_column("firstPartnerRow").to_list()
    candidates = frame.get_column("candidates").to_list()
    columns = match.columns
    asked: dict[bool, list[tuple[int, Any]]] = {True: [], False: []}
    for group in GROUPS:
        matched = group != UNMATCHED
        for row in sample.get(group, ()):
            close = [int(item["farRow"]) for item in candidates[row] or ()]
            if matched:
                first = int(first_rows[row])
                far_rows = [first, *(other for other in close if other != first)]
            else:
                far_rows = close
            payload = gate_match(
                step,
                columns.near,
                columns.near_columns,
                row,
                columns.far,
                columns.far_columns,
                far_rows,
                choices,
                token_key,
            )
            asked[matched].append((row, payload))
    # An answer that does not read is taken as unsure, never as a verdict.
    counted = Counted(ai.clients(choice.judge_provider, choice.judge_model, ai.keys), UNSURE)
    cache = AnswerCache(ai.work, choice.judge_provider, choice.judge_model)
    verdicts: dict[int, tuple[str, str]] = {}
    total = 0
    try:
        for matched, items in asked.items():
            if not items:
                continue
            prompt = judge_prompt(matched, match.note)
            answers = decide_all(counted, prompt, [payload for _, payload in items], cache)
            for (row, _), answer in zip(items, answers, strict=True):
                total += 1
                verdict = answer.choice if answer.choice in VERDICTS else UNSURE
                reason = " ".join((answer.reason or "").split())
                verdicts[row] = (verdict, reason)
    finally:
        counted.close()
    found = registry().find(choice.judge_provider, choice.judge_model)
    cost = (
        None
        if found is None
        else found.cost(counted.input_tokens, counted.output_tokens, counted.asked)
    )
    return verdicts, {"asked": counted.asked, "cached": total - counted.asked, "cost": cost}


def _judge_rows(
    found: Any,
    choice: AuditChoice,
    sample: Mapping[str, Sequence[int]],
    ai: Any,
) -> tuple[dict[int, tuple[str, str]], dict[str, Any]]:
    """Each sampled row's verdict and reason from the judge, for a Classify or Extract step.

    The judge sees the row's columns as the step was agreed to send them,
    through the same gate for the judge's own provider and model, and the
    step's answer beside them, read from the card just after the step. An
    answer made from a confidential column is confidential, so the gate
    refuses to send it and the audit stops with its plain sentence.
    """
    assert choice.judge_provider is not None and choice.judge_model is not None
    label = found.step.label
    if found.choice is None or found.after is None:
        raise PlanError(f"{label} has no choices of what it may send.")
    if (found.choice.provider, found.choice.model) == (choice.judge_provider, choice.judge_model):
        raise PlanError(
            f"{label} would be judged by the model that gave its answers. Choose a different judge."
        )
    answer = f"{found.raw['id']}:{made_columns(found.raw)[0][0]}"
    step = AiStep(found.step.step_id, f"{label} (audit)")
    columns = {**found.choice.columns, answer: "value"}
    choices = {step.step_id: StepChoice(choice.judge_provider, choice.judge_model, columns)}
    requested = [*found.read.columns, answer]
    token_key = ai.token_key()
    asked: dict[bool, list[tuple[int, Any]]] = {True: [], False: []}
    for group in GROUPS:
        for row in sample.get(group, ()):
            payload = gate(step, requested, found.after, [row], choices, token_key)
            asked[group == AI].append((row, payload))
    counted = Counted(ai.clients(choice.judge_provider, choice.judge_model, ai.keys), UNSURE)
    cache = AnswerCache(ai.work, choice.judge_provider, choice.judge_model)
    verdicts: dict[int, tuple[str, str]] = {}
    total = 0
    try:
        for answered, items in asked.items():
            if not items:
                continue
            prompt = row_judge_prompt(found.raw, answered)
            answers = decide_all(counted, prompt, [payload for _, payload in items], cache)
            for (row, _), given in zip(items, answers, strict=True):
                total += 1
                verdict = given.choice if given.choice in VERDICTS else UNSURE
                verdicts[row] = (verdict, " ".join((given.reason or "").split()))
    finally:
        counted.close()
    model = registry().find(choice.judge_provider, choice.judge_model)
    cost = (
        None
        if model is None
        else model.cost(counted.input_tokens, counted.output_tokens, counted.asked)
    )
    return verdicts, {"asked": counted.asked, "cached": total - counted.asked, "cost": cost}


def run_audits(
    plan: Plan,
    outcome: Any,
    listed: Sequence[Mapping[str, Any]],
    run_folder: Path,
    ai: Any,
    log: RunLog,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Every name match's and AI row step's audit, once the run has written their decisions.

    Gives what run.json keeps of each, with the sampled rows and the sheet,
    and what the run's result shows, counts only. A judge that fails, or a
    gate that refuses, fails that audit with its plain sentence and leaves
    the run's files as they are.
    """
    choices = audit_choices(plan.raw)
    reaches = name_matches(plan)
    files = {str(item["stepId"]): str(item["file"]) for item in listed}
    kept: list[dict[str, Any]] = []
    shown: list[dict[str, Any]] = []
    for decided in outcome.decisions:
        choice = choices.get(decided.step_id)
        if choice is None:
            continue
        rows = decided.kind == "row"
        tool = str(decided.report.get("tool")) if rows else "name_match"
        frame = decided.frame
        if rows:
            groups = row_groups(frame)
            audited = () if choice.kind == "none" else (AI, UNMATCHED)
            keys: tuple[str, ...] = ("inputKey",)
            not_audited = {"reviewed": 0, "noCloseName": 0, "nothingToRead": len(groups[NOTHING])}
        else:
            groups = group_rows(frame)
            audited = groups_for(choice.kind, reaches.get(decided.step_id, "rules"))
            keys = ("nearKey", "partnerKey")
            not_audited = {
                "reviewed": len(groups[REVIEWED]),
                "noCloseName": len(groups[NO_CLOSE_NAME]),
            }
        wanted = {group: choice.wanted() for group in audited}
        sample = draw_sample(frame, groups, wanted, choice.seed, keys)
        label = bring_label(plan.raw, decided.step_id)
        entry: dict[str, Any] = {
            "stepId": decided.step_id,
            "cardId": decided.card_id,
            "step": tool,
            "kind": choice.kind,
            "seed": choice.seed,
            "judge": choice.judge() if choice.judged else None,
            "state": "none" if choice.kind == "none" else "waiting",
            "notAudited": not_audited,
            "asked": 0,
            "cached": 0,
            "cost": 0.0 if choice.judged else None,
            "sheet": None,
            "error": None,
        }
        entry = scored(entry, _scores(groups, sample, {}, audited))
        stem = Path(files.get(decided.step_id, f"{decided.step_id}.parquet")).stem
        path = run_folder / AUDITS / f"{stem}-{choice.kind}-{choice.seed}.csv"
        if choice.kind == "by_hand":
            path = free_path(path)
            _write_sheet(path, _sheet(frame, sample, {}, tool))
            entry["sheet"] = path.name
            log.write(
                f"{label}: wrote a verdict sheet of {sum(len(rows) for rows in sample.values())} "
                f"sampled rows, {AUDITS}/{path.name}, to fill in by hand."
            )
        elif choice.judged:
            match = (outcome.rows if rows else outcome.matches).get(decided.step_id)
            try:
                if match is None:
                    raise PlanError(f"{label} has no AI step whose columns its judge may send.")
                verdicts, spent = (
                    _judge_rows(match, choice, sample, ai)
                    if rows
                    else _judge(match, choice, frame, sample, ai)
                )
            except PlanError as error:
                entry = {
                    **entry,
                    "state": "failed",
                    "error": " ".join(error.problems) or str(error),
                }
                log.write(f"{label}: the audit stopped: {entry['error']}")
            else:
                path = free_path(path)
                _write_sheet(path, _sheet(frame, sample, verdicts, tool))
                plain = {row: verdict for row, (verdict, _) in verdicts.items()}
                entry = scored(
                    {**entry, **spent, "state": "judged", "sheet": path.name},
                    _scores(groups, sample, plain, audited),
                )
                log.write(f"{label}: {accuracy_line(entry)}")
        public = {**entry}
        shown.append(public)
        kept.append(
            {
                **entry,
                "rows": {group: list(sample.get(group, ())) for group in audited},
                "file": None if entry["sheet"] is None else f"{AUDITS}/{entry['sheet']}",
            }
        )
    return kept, shown


def _share(value: float) -> str:
    return f"{round(value * 100)}%"


def accuracy_line(entry: Mapping[str, Any]) -> str:
    """The audit's accuracy in one plain line, with its interval, its sample, and its judge."""
    sampled = sum(int(group["sampled"]) for group in entry.get("groups") or [])
    judge = entry.get("judge")
    by = (
        "by hand"
        if judge is None
        else f"by {_model_name(str(judge['provider']), str(judge['model']))}"
    )
    unsure = int(entry.get("unsure") or 0)
    left = f", {unsure} unsure left out" if unsure else ""
    accuracy = entry.get("accuracy")
    interval = entry.get("interval")
    if accuracy is None or interval is None:
        return f"no verdict to score among {sampled} sampled rows, judged {by}{left}."
    return (
        f"accuracy {_share(accuracy)} ({_share(interval[0])} to {_share(interval[1])}), "
        f"judged {by} on {sampled} sampled rows{left}."
    )


def _model_name(provider: str, model: str) -> str:
    found = registry().find(provider, model)
    return model if found is None else found.name


@dataclass(frozen=True)
class Scored:
    """What reading a filled verdict sheet gave: the run, the step's name, and its audit."""

    run_folder: Path
    label: str
    entry: dict[str, Any]


def _rows_of_sheet(numbers: Sequence[int], one: str, many: str) -> str:
    """Rows of a sheet named by their numbers, up to ten, with what is wrong with them."""
    shown = [str(number) for number in numbers[:10]]
    more = len(numbers) - len(shown)
    if more:
        words = f"{', '.join(shown)}, and {more} more"
    elif len(shown) <= 2:
        words = " and ".join(shown)
    else:
        words = f"{', '.join(shown[:-1])}, and {shown[-1]}"
    if len(numbers) == 1:
        return f"Row {words} of the sheet {one}"
    return f"Rows {words} of the sheet {many}"


def score_sheet(sheet: Path) -> Scored:
    """Reads a verdict sheet filled in by hand, scores it, and records the score in run.json.

    The sheet is one a by-hand audit wrote in a run's audits/ folder. Every
    sampled row needs a verdict: correct, wrong, or unsure (or right, yes,
    no, uncertain, and so on), read ignoring case. A sheet that is not done
    yet, or holds a verdict that does not read, raises PlanError naming the
    sheet's rows, never what was written in them. Scoring a sheet again
    replaces the score before.
    """
    path = sheet.resolve()
    run_folder = path.parent.parent
    if path.parent.name != AUDITS or not (run_folder / "run.json").is_file():
        raise PlanError(
            "That is not a verdict sheet in a run's audits folder. Give the sheet the run wrote, "
            "in crosswalk/<canvas>/runs/<run>/audits/."
        )
    with held_run(run_folder):
        record = read_record(run_folder)
        audits = record.get("audits")
        entries = audits if isinstance(audits, list) else []
        at, entry = next(
            (
                (index, item)
                for index, item in enumerate(entries)
                if isinstance(item, dict)
                and item.get("kind") == "by_hand"
                and item.get("file") == f"{AUDITS}/{path.name}"
            ),
            (None, None),
        )
        if entry is None or at is None:
            raise PlanError(
                "This run's record lists no audit by hand with that sheet, so it cannot be scored."
            )
        step_id = str(entry["stepId"])
        label = bring_label(record.get("plan"), step_id)
        try:
            rows = read_sheet(path)
        except (OSError, UnicodeDecodeError) as error:
            raise PlanError(
                "The verdict sheet could not be read. Save it as CSV, UTF-8, then try again."
            ) from error
        if rows and (ROW_ON_CARD not in rows[0] or VERDICT not in rows[0]):
            raise PlanError(
                f"The verdict sheet has lost its {ROW_ON_CARD} or {VERDICT} column. Put it back, "
                "then try again."
            )
        sample = {str(group): list(items) for group, items in (entry.get("rows") or {}).items()}
        wanted = {row: group for group, items in sample.items() for row in items}
        verdicts: dict[int, str] = {}
        blank: list[int] = []
        unread: list[int] = []
        strange: list[int] = []
        for number, item in enumerate(rows, start=2):
            text = item.get(ROW_ON_CARD, "").strip()
            row = int(text) - 1 if text.isdigit() else None
            if row is None or row not in wanted:
                strange.append(number)
                continue
            written = item.get(VERDICT, "")
            verdict = read_verdict(written)
            if written.strip() == "":
                blank.append(number)
            elif verdict is None:
                unread.append(number)
            else:
                verdicts[row] = verdict
        problems: list[str] = []
        if strange:
            problems.append(
                _rows_of_sheet(strange, "is not a row", "are not rows")
                + f" the audit sampled. Keep each row's {ROW_ON_CARD} as the run wrote it."
            )
        if unread:
            problems.append(
                _rows_of_sheet(unread, "has a verdict", "have a verdict")
                + " Crosswalk cannot read. Write correct, wrong, or unsure."
            )
        if blank:
            problems.append(
                _rows_of_sheet(blank, "has", "have")
                + " no verdict yet. Write correct, wrong, or unsure in each."
            )
        missing = len(wanted) - len(verdicts) - len(blank) - len(unread)
        if not problems and missing > 0:
            problems.append(
                f"{missing} sampled {'row is' if missing == 1 else 'rows are'} no longer in the "
                "sheet. Put them back, then try again."
            )
        if problems:
            raise PlanError(*problems)
        sizes = {str(group["group"]): int(group["size"]) for group in entry.get("groups") or []}
        audited = [group for group in GROUPS if group in sample]
        scores = [
            GroupScore(
                group=group,
                size=sizes.get(group, 0),
                sampled=len(sample[group]),
                correct=sum(1 for row in sample[group] if verdicts.get(row) == CORRECT),
                wrong=sum(1 for row in sample[group] if verdicts.get(row) == WRONG),
                unsure=sum(1 for row in sample[group] if verdicts.get(row) == UNSURE),
            )
            for group in audited
        ]
        updated = scored({**entry, "state": "judged", "error": None}, scores)
        entries[at] = updated
        record["audits"] = entries
        write_record(run_folder, record)
    return Scored(run_folder, label, updated)


def waiting_sheets(folder: Path) -> list[Path]:
    """The by-hand verdict sheets under the data folder's canvases still waiting for a score."""
    found: list[Path] = []
    for record_path in sorted((folder / "crosswalk").glob("*/runs/*/run.json")):
        try:
            record = read_record(record_path.parent)
        except PlanError:
            continue
        for entry in record.get("audits") or []:
            if (
                isinstance(entry, dict)
                and entry.get("kind") == "by_hand"
                and entry.get("state") == "waiting"
                and isinstance(entry.get("file"), str)
            ):
                sheet = record_path.parent / str(entry["file"])
                if sheet.is_file():
                    found.append(sheet)
    return found
