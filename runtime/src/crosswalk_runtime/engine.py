"""Carry out a plan's cards, steps, and output files, as PLAN.md says.

Each card is worked out from its dataset, or from the cards it is derived
from, and then its steps in order. A card at a point of its steps is worked
out once, however many steps and files read it, and only what some output
file needs is worked out at all. Every step goes through `Work`, which tells
the progress and keeps the result in the cache.
"""

from __future__ import annotations

import time
from collections.abc import Callable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field, replace
from typing import Any

import polars as pl

from crosswalk_runtime.confidential import confidential_at
from crosswalk_runtime.errors import PlanError
from crosswalk_runtime.formula import canonical, column_key
from crosswalk_runtime.outbound import AiStep, CardRows, StepChoice, run_choices
from crosswalk_runtime.plan import (
    AI_ROW_TOOLS,
    SECOND_PAIR_KINDS,
    Card,
    Dataset,
    Plan,
    Raw,
    rule_problems,
    starts_of,
)
from crosswalk_runtime.table import RunLog, State, free_name, text_frame
from crosswalk_runtime.templates import reshape, rows
from crosswalk_runtime.templates.ai_match import (
    AiRun,
    MatchColumns,
    asking,
    counting,
    match_prompt,
    written_for,
)
from crosswalk_runtime.templates.ai_rows import RowColumns, add_columns, decide_rows, step_problems
from crosswalk_runtime.templates.bring import (
    bring,
    find_decisions,
    find_partners,
    keeps_decisions,
    report,
    reviewed_pairs,
)
from crosswalk_runtime.templates.clean import clean_cell, only_renames
from crosswalk_runtime.templates.match import (
    Decision,
    ai_of,
    by_source,
    decisions_frame,
    decisions_from_frame,
    fuzzy_of,
)
from crosswalk_runtime.templates.order import sort_rows
from crosswalk_runtime.values import date_reader
from crosswalk_runtime.work import Done, Result, Work

type Reader = Callable[[Dataset], pl.DataFrame]
type Node = tuple[str, int]

ROW_STEPS = ("keep", "dedupe", "sample")


@dataclass(frozen=True)
class Decided:
    """A name match's decisions for one Bring over, or a Classify or Extract step's answers."""

    step_id: str
    card_id: str
    frame: pl.DataFrame
    # decisionReportSchema in folder.ts for a name match, aiStepReportSchema for Classify or
    # Extract: counts only, so it may be reported.
    report: dict[str, object]
    # "match" for a name match's decisions, "row" for a Classify or Extract step's.
    kind: str = "match"


@dataclass(frozen=True)
class MatchInput:
    """What an AI name match reads, how the gate names it, and its choices, for its judge."""

    step: AiStep
    columns: MatchColumns
    choice: StepChoice | None
    note: str | None
    candidates: int


@dataclass(frozen=True)
class RowInput:
    """What a Classify or Extract step read and sent, and its card after it, for its judge."""

    step: AiStep
    raw: Raw
    read: RowColumns
    choice: StepChoice | None
    # The card just after the step, with its confidential columns, once it is worked out.
    after: CardRows | None = None


@dataclass
class Outcome:
    """What working out the plan gave: each output file's table, and the counts on the way."""

    files: list[tuple[Raw, pl.DataFrame]] = field(default_factory=list)
    bring_overs: list[dict[str, object]] = field(default_factory=list)
    decisions: list[Decided] = field(default_factory=list)
    # aiMatchReportSchema in folder.ts, one for each AI name match.
    ai_matches: list[dict[str, object]] = field(default_factory=list)
    # What each AI name match read and sent, by its Bring over, for the judge of its audit.
    matches: dict[str, MatchInput] = field(default_factory=dict)
    # aiStepReportSchema in folder.ts, one for each Classify or Extract step.
    ai_steps: list[dict[str, object]] = field(default_factory=list)
    # What each Classify or Extract step read and sent, by its id, for the judge of its audit.
    rows: dict[str, RowInput] = field(default_factory=dict)
    rows_after: list[dict[str, object]] = field(default_factory=list)
    timings: dict[str, float] = field(default_factory=dict)


@dataclass(frozen=True)
class Prepared:
    """A plan checked against its datasets before any file is read, with the work it needs.

    `nodes` are the cards at each point of their steps that the output files
    need, in an order where each comes after everything it reads.
    """

    plan: Plan
    datasets: dict[str, Dataset]
    nodes: list[Node]
    upstream: dict[Node, frozenset[str]]

    @property
    def needed(self) -> list[str]:
        """The datasets to read, in the order their cards are first needed."""
        found: list[str] = []
        for card_id, count in self.nodes:
            card = self.plan.cards[card_id]
            if count == 0 and card.kind == "dataset":
                found.append(str(card.origin["datasetId"]))
        return found


def _flip(rule: Raw) -> dict[str, Any]:
    """The same rule seen from its other side, as `flipRule` in plan.ts."""

    def turned(pair: Raw | None) -> dict[str, Any] | None:
        return None if pair is None else {"left": pair["right"], "right": pair["left"]}

    name_match = rule.get("nameMatch")
    window = rule.get("window")
    reviewed = None if name_match is None else name_match.get("reviewed")
    return {
        **rule,
        "confirmWith": turned(rule.get("confirmWith")),
        "nameMatch": None
        if name_match is None
        else {
            **name_match,
            "identifiers": [turned(pair) for pair in name_match["identifiers"]],
            **(
                {}
                if reviewed is None
                else {
                    "reviewed": {
                        **reviewed,
                        "nearColumn": reviewed["farColumn"],
                        "farColumn": reviewed["nearColumn"],
                    }
                }
            ),
        },
        "window": None
        if window is None
        else {
            **window,
            "leftDate": window["rightDate"],
            "rightDate": window["leftDate"],
            "daysBefore": window["daysAfter"],
            "daysAfter": window["daysBefore"],
        },
    }


def oriented(
    plan: Plan, pairing: Raw, near: str, far: str
) -> tuple[str, str, dict[str, Any], Raw | None] | None:
    """A pairing seen from its near card, as `orientedPairing` in plan.ts.

    Gives the near key, the far key, the rule with `left` meaning near, and the link.
    """
    if pairing["kind"] == "columns":
        return str(pairing["left"]), str(pairing["right"]), dict(pairing["rule"]), None
    link = plan.links.get(str(pairing["linkId"]))
    if link is None:
        return None
    left, right = link["left"], link["right"]
    if left["cardId"] == near and right["cardId"] == far:
        return str(left["columnId"]), str(right["columnId"]), dict(link["rule"]), link
    if right["cardId"] == near and left["cardId"] == far:
        return str(right["columnId"]), str(left["columnId"]), _flip(link["rule"]), link
    return None


def reviewed_card(plan: Plan, pairing: Raw) -> str | None:
    """The card a pairing's name match takes reviewed pairs from, or None.

    Which side a link is seen from swaps the pairs' columns, never their card.
    """
    if pairing["kind"] == "columns":
        rule = pairing["rule"]
    else:
        link = plan.links.get(str(pairing["linkId"]))
        if link is None:
            return None
        rule = link["rule"]
    reviewed = reviewed_of(rule)
    return None if reviewed is None else str(reviewed["cardId"])


def reviewed_of(rule: Raw) -> Raw | None:
    """A rule's reviewed pairs, for a name match that has them."""
    name_match = rule.get("nameMatch")
    if rule["kind"] != "name_match" or name_match is None:
        return None
    return name_match.get("reviewed")


def resolve_reviewed(
    plan: Plan, rule: Raw, state: State, label: str
) -> tuple[str, str, str | None] | None:
    """A rule's reviewed columns found on their card, or PlanError saying they are gone."""
    reviewed = reviewed_of(rule)
    if reviewed is None:
        return None
    columns = [reviewed["nearColumn"], reviewed["farColumn"], reviewed.get("verdictColumn")]
    found = [None if column is None else state.resolve(str(column)) for column in columns]
    if any(item is None for item, column in zip(found, columns, strict=True) if column is not None):
        raise PlanError(
            f"{label} takes reviewed pairs from a column that "
            f"{plan.name(str(reviewed['cardId']))} no longer has."
        )
    near, far, verdict = found
    assert near is not None and far is not None
    return near, far, verdict


def resolve_pairing(
    plan: Plan,
    pairing: Raw,
    near_id: str,
    far_id: str,
    near: State,
    far: State,
    label: str,
) -> tuple[str, str, dict[str, Any], Raw | None]:
    """The pairing with every column it names found on its card, or PlanError saying which not."""
    found = oriented(plan, pairing, near_id, far_id)
    if found is None:
        raise PlanError(
            f"{label} pairs rows through a link that no longer joins {plan.name(near_id)} "
            f"and {plan.name(far_id)}."
        )
    left, right, rule, link = found
    problems = rule_problems(rule, label)
    if problems:
        raise PlanError(*problems)

    def on(state: State, column: Any, what: str) -> str:
        resolved = state.resolve(str(column))
        if resolved is None:
            raise PlanError(f"{label} {what} that is no longer on its card.")
        return resolved

    key = "pairs rows by a key column"
    rule = dict(rule)
    confirm = rule.get("confirmWith")
    if confirm is not None and rule["kind"] in SECOND_PAIR_KINDS:
        rule["confirmWith"] = {
            "left": on(near, confirm["left"], "confirms with a column"),
            "right": on(far, confirm["right"], "confirms with a column"),
        }
    name_match = rule.get("nameMatch")
    if name_match is not None and rule["kind"] == "name_match":
        what = "confirms names with an identifier column"
        rule["nameMatch"] = {
            **name_match,
            "identifiers": [
                {"left": on(near, pair["left"], what), "right": on(far, pair["right"], what)}
                for pair in name_match["identifiers"]
            ],
        }
    window = rule.get("window")
    if window is not None and rule["kind"] == "time_aware":
        what = "compares dates in a column"
        rule["window"] = {
            **window,
            "leftDate": on(near, window["leftDate"], what),
            "rightDate": on(far, window["rightDate"], what),
        }
    return on(near, left, key), on(far, right, key), rule, link


def _walk(
    plan: Plan, points: Sequence[Node] | None = None
) -> tuple[list[Node], dict[Node, frozenset[str]]]:
    """Every card point the output files need, each after what it reads, and its datasets.

    With `points`, it is those card points that are needed instead, so a
    card's steps after a point are neither checked nor worked out.

    A card that would depend on itself, or a card or step a part names that
    is gone, is refused here, before any file is read. The walk keeps its own
    stack, so a card with any number of steps, or a long chain of cards, is
    walked without running out of room.
    """
    order: list[Node] = []
    upstream: dict[Node, frozenset[str]] = {}
    found: dict[Node, set[str]] = {}
    problems: list[str] = []

    def say(problem: str) -> None:
        if problem not in problems:
            problems.append(problem)

    def final(card_id: str) -> Node:
        return (card_id, len(plan.cards[card_id].steps))

    def far(settings: Raw, label: str, card_id: str) -> Iterator[Node]:
        far_id = str(settings["far"])
        if far_id not in plan.cards:
            say(f"{label} brings columns from a card that is no longer on the canvas.")
        elif far_id == card_id:
            say(f"{label} brings columns from its own card.")
        else:
            yield final(far_id)
        reviewed = reviewed_card(plan, settings["pairing"])
        if reviewed is None:
            return
        if reviewed not in plan.cards:
            say(f"{label} takes reviewed pairs from a card that is no longer on the canvas.")
        else:
            yield final(reviewed)

    def reads(node: Node) -> Iterator[Node]:
        """The points a card point reads, in the order they are worked out."""
        card_id, count = node
        card = plan.cards[card_id]
        if count == 0:
            if card.kind == "dataset":
                found[node].add(str(card.origin["datasetId"]))
            for start in starts_of(card.origin):
                source = plan.cards.get(str(start["cardId"]))
                if source is None:
                    say(f"{card.origin_label} is made from a card that is no longer on the canvas.")
                    continue
                position = source.step_index(start["afterStep"])
                if position is None:
                    say(
                        f"{card.origin_label} starts after a step that {source.name} no longer has."
                    )
                    continue
                yield (source.id, position)
            if card.kind == "bring_over":
                yield from far(card.origin, card.origin_label, card_id)
            return
        yield (card_id, count - 1)
        step = card.steps[count - 1]
        label = card.label(count)
        if step["tool"] == "bring_over":
            yield from far(step, label, card_id)
        elif step["tool"] == "keep" and step["rule"]["kind"] == "in_card":
            other = str(step["rule"]["other"]["cardId"])
            if other not in plan.cards:
                say(f"{label} keeps rows found in a card that is no longer on the canvas.")
            else:
                yield final(other)

    def visit(root: Node) -> None:
        if root in upstream:
            return
        found[root] = set()
        stack: list[tuple[Node, Iterator[Node]]] = [(root, reads(root))]
        visiting = {root}
        while stack:
            node, pending = stack[-1]
            following = next(pending, None)
            if following is None:
                stack.pop()
                visiting.discard(node)
                upstream[node] = frozenset(found.pop(node))
                order.append(node)
                if stack:
                    found[stack[-1][0]] |= upstream[node]
            elif following in upstream:
                found[node] |= upstream[following]
            elif following in visiting:
                name = plan.cards[following[0]].name
                say(f"{name} would depend on itself, so it cannot be worked out.")
            else:
                found[following] = set()
                visiting.add(following)
                stack.append((following, reads(following)))

    if points is None:
        points = [
            final(str(file["cardId"])) for file in plan.outputs if file["cardId"] in plan.cards
        ]
    for point in points:
        visit(point)
    if problems:
        raise PlanError(*problems)
    return order, upstream


def prepare(
    plan: Plan, datasets: dict[str, Dataset], points: Sequence[Node] | None = None
) -> Prepared:
    """Raise PlanError for everything that is wrong before any file is read.

    `points`, when given, are the only card points to work out, as `_walk` takes them.
    """
    nodes, upstream = _walk(plan, points)
    return Prepared(plan, datasets, nodes, upstream)


class _Clock:
    def __init__(self, timings: dict[str, float]) -> None:
        self.timings = timings
        self.started = time.perf_counter()

    def lap(self, step: str) -> float:
        now = time.perf_counter()
        seconds = now - self.started
        self.timings[step] = round(self.timings.get(step, 0.0) + seconds, 6)
        self.started = now
        return seconds


@dataclass
class _Point:
    state: State
    key: str | None


class Engine:
    """Works out cards and files for one estimate, run, or measure."""

    def __init__(
        self,
        prepared: Prepared,
        read: Reader,
        log: RunLog,
        work: Work,
        *,
        made_up: bool = False,
        ai: AiRun | None = None,
    ) -> None:
        self.prepared = prepared
        # Made-up cells are no one's answers, so a reviewed verdict among them is never refused.
        self.made_up = made_up
        # What a run needs to ask an AI; None for an estimate, which only counts what it would ask.
        self.ai = None if made_up else ai
        self.plan = prepared.plan
        self.read_file = read
        self.log = log
        self.work = work
        self.points: dict[Node, _Point] = {}
        # The ids of each point's confidential columns, worked out beside it and never cached.
        self.secret: dict[Node, frozenset[str]] = {}
        self.outcome = Outcome()
        # Each name match's decisions' step key, by the Bring over that made them.
        self.decision_keys: dict[str, str | None] = {}
        # The card point just after each Classify or Extract step, by the step's id.
        self.row_points: dict[Node, str] = {}
        self.sizes = {
            dataset_id: max(work.size(prepared.datasets[dataset_id]), 1)
            for dataset_id in prepared.needed
            if dataset_id in prepared.datasets
        }

    def weight(self, node: Node) -> int:
        return sum(
            self.sizes.get(dataset_id, 1) for dataset_id in self.prepared.upstream.get(node, ())
        )

    def expect(self) -> None:
        self.work.expect(
            [self.weight(node) for node in self.prepared.nodes]
            + [
                self.weight((str(file["cardId"]), len(self.plan.cards[str(file["cardId"])].steps)))
                for file in self.plan.outputs
            ]
        )

    def final(self, card_id: str) -> _Point:
        card = self.plan.cards[card_id]
        return self.at(card_id, len(card.steps))

    def at(self, card_id: str, count: int) -> _Point:
        """A card at a point of its steps.

        The points are worked out in the prepared order, where each comes
        after what it reads, up to this one, so working one out only ever
        looks up points already worked out, however long the chain.
        """
        node = (card_id, count)
        if node not in self.points:
            for each in self.prepared.nodes:
                if each not in self.points:
                    self.points[each] = self._make(each)
                    self.secret[each] = confidential_at(
                        self.plan,
                        self.prepared.datasets,
                        each,
                        self.points[each].state,
                        self._known,
                    )
                    step_id = self.row_points.get(each)
                    if step_id is not None and step_id in self.outcome.rows:
                        self.outcome.rows[step_id] = replace(
                            self.outcome.rows[step_id],
                            after=CardRows(self.points[each].state, self.secret[each]),
                        )
                if each == node:
                    break
        return self.points[node]

    def _known(self, node: Node) -> tuple[State, frozenset[str]]:
        return self.points[node].state, self.secret[node]

    def confidential(self, card_id: str, count: int | None = None) -> frozenset[str]:
        """The ids of a card's confidential columns, after `count` steps or after all of them."""
        card = self.plan.cards[card_id]
        node = (card_id, len(card.steps) if count is None else count)
        self.at(*node)
        return self.secret[node]

    def card_rows(self, card_id: str, count: int) -> CardRows:
        """A card after `count` steps, as an AI step there reads it, for the outbound gate."""
        point = self.at(card_id, count)
        return CardRows(point.state, self.secret[(card_id, count)])

    def _make(self, node: Node) -> _Point:
        card = self.plan.cards[node[0]]
        return self._start(card) if node[1] == 0 else self._step(card, node[1])

    def _done(self, done: Done) -> _Point:
        return _Point(State.from_details(done.frame, done.details), done.key)

    def _start(self, card: Card) -> _Point:
        origin = card.origin
        node = (card.id, 0)
        if origin["kind"] == "dataset":
            dataset = self.prepared.datasets.get(str(origin["datasetId"]))
            if dataset is None:
                raise PlanError(
                    f"The card {card.name} is made from a dataset that is no longer on the canvas."
                )
            done = self.work.read(
                self.log,
                dataset,
                f"Reading {dataset.name}",
                self.sizes.get(dataset.id, 1),
                lambda: self.read_file(dataset),
            )
            frame = done.frame
            self.log.write(f"Read {dataset.name}: {frame.height} rows, {frame.width} columns.")
            names = {column: column for column in frame.columns}
            return _Point(State(frame, names, {}), done.key)

        sources: list[tuple[Card, _Point]] = []
        for start in starts_of(origin):
            source = self.plan.cards[str(start["cardId"])]
            position = source.step_index(start["afterStep"])
            sources.append((source, self.at(source.id, position or 0)))
        inputs: list[str | None] = [point.key for _, point in sources]
        label = card.origin_label
        kind = str(origin["kind"])
        part: dict[str, Any] = {"cardId": card.id, "origin": origin}
        far_point: _Point | None = None
        decided: list[Decision] | None = None
        if kind == "bring_over":
            far_point = self.final(str(origin["far"]))
            inputs.append(far_point.key)
            reviewed_point = self._reviewed_point(origin)
            if reviewed_point is not None:
                inputs.append(reviewed_point.key)
            part["link"] = self._link_part(origin)
            part["farName"] = self.plan.name(str(origin["far"]))
            from_card = self.plan.cards[str(origin["from"]["cardId"])]
            decided = self._decide(
                card.id,
                sources[0][1].state.carried(),
                sources[0][1].key,
                far_point,
                reviewed_point,
                origin,
                card.id,
                str(origin["from"]["cardId"]),
                label,
                (from_card.id, from_card.step_index(origin["from"]["afterStep"]) or 0),
            )
            if decided is not None:
                # The partners are the decisions', which an AI step may have made.
                inputs.append(self.decision_keys[card.id])
        if kind == "stack":
            part["sources"] = [source.name for source, _ in sources]

        def compute() -> Result:
            details: dict[str, Any] = {}
            notes: list[str] = []
            source = sources[0][1].state if sources else None
            first = source.carried() if source is not None else None

            def need(column: Any, problem: str) -> str:
                assert source is not None and first is not None
                found = source.resolve(str(column))
                if found is None or found not in first.names:
                    raise PlanError(problem)
                return found

            if kind == "split":
                assert first is not None
                column = need(
                    origin["column"],
                    f"{label} uses a column that its source card no longer has.",
                )
                along = [
                    need(item, f"{label} uses a column that its source card no longer has.")
                    for item in origin["alongWith"]
                ]
                made = reshape.split(
                    first, column, along, str(origin["separator"]), sources[0][0].name, card.name
                )
            elif kind == "count":
                assert first is not None
                groups = [
                    need(item, f"{label} uses a column that its source card no longer has.")
                    for item in origin["groupBy"]
                ]
                if len(set(groups)) < len(groups):
                    raise PlanError(f"{label} groups by the same column twice.")
                taken = {first.names[item].strip().lower() for item in groups}
                for summary in origin["summaries"]:
                    name = str(summary["name"])
                    if name.strip().lower() in taken:
                        raise PlanError(
                            f'{label} makes a column called "{name}", which the card already has.'
                        )
                    taken.add(name.strip().lower())
                columns: list[str | None] = []
                for summary in origin["summaries"]:
                    if summary["kind"] == "rows":
                        columns.append(None)
                    elif summary["column"] is None:
                        raise PlanError(f"{label} has a summary that needs a column.")
                    else:
                        columns.append(
                            need(
                                summary["column"],
                                f"{label} uses a column that its source card no longer has.",
                            )
                        )
                made = reshape.count(first, groups, origin["summaries"], columns)
            elif kind == "spread":
                assert first is not None
                start = need(
                    origin["start"],
                    f"{label} uses a start date that its source card no longer has.",
                )
                end = need(
                    origin["end"],
                    f"{label} uses an end date that its source card no longer has.",
                )
                if date_reader(str(origin["pattern"])) is None:
                    raise PlanError(
                        f"{label} reads dates with a pattern that must use YYYY, MM, and DD "
                        "once each."
                    )
                made = reshape.spread(
                    first,
                    start,
                    end,
                    str(origin["pattern"]),
                    int(origin["openEndYear"]),
                    card.id,
                    notes,
                )
            elif kind == "stack":
                made = reshape.stack(
                    [(source.name, point.state.carried()) for source, point in sources],
                    card.id,
                    notes,
                    card.name,
                )
            else:
                assert first is not None and far_point is not None
                made, details["report"] = self._bring(
                    card.id,
                    first,
                    far_point.state,
                    origin,
                    card.id,
                    origin.get("restored", []),
                    str(origin["from"]["cardId"]),
                    label,
                    decided,
                )
            if notes:
                details["notes"] = notes
            return made.frame, {**made.details(), **details}

        done = self.work.step(
            self.log, f"Making {card.name}", self.weight(node), kind, part, inputs, compute
        )
        point = self._done(done)
        # What the step left out is in its details, so a step reused from the cache reports it too.
        for note in done.details.get("notes", []):
            self.log.write(f"{card.name}: {note}")
        if "report" in done.details:
            self.outcome.bring_overs.append(done.details["report"])
        self.log.write(f"Made {card.name}: {point.state.height} rows.")
        return point

    def _need(self, state: State, column: Any, problem: str) -> str:
        found = state.resolve(str(column))
        if found is None:
            raise PlanError(problem)
        return found

    def _link_part(self, settings: Raw) -> Raw | None:
        pairing = settings["pairing"]
        if pairing["kind"] != "link":
            return None
        link = self.plan.links.get(str(pairing["linkId"]))
        return None if link is None else {key: link[key] for key in ("left", "right", "rule")}

    def _bring(
        self,
        card_id: str,
        near: State,
        far: State,
        settings: Raw,
        made_by: str,
        restored: list[str],
        near_id: str,
        label: str,
        decided: list[Decision] | None,
    ) -> tuple[State, dict[str, object]]:
        far_id = str(settings["far"])
        far_name = self.plan.name(far_id)
        left, right, rule, link = resolve_pairing(
            self.plan, settings["pairing"], near_id, far_id, near, far, label
        )
        multiple = str(settings["multiple"])
        columns: list[str] = []
        if multiple != "count":
            for column in settings["columns"]:
                found = far.resolve(str(column))
                if found is None:
                    raise PlanError(f"{label} brings a column that {far_name} no longer has.")
                columns.append(found)
        if decided is None:
            found_partners = find_partners(near, far, left, right, rule)
        else:
            found_partners = [list(decision.partnerRows) for decision in decided]
        number = int((settings if link is None else link)["number"])
        made = bring(
            near,
            far,
            far_name,
            columns,
            found_partners,
            multiple,
            made_by,
            restored,
            (decided, number) if decided is not None and keeps_decisions(rule) else None,
        )
        counted = report(made_by, card_id, found_partners)
        self.log.write(
            f"{label} brought {len(columns)} columns from {far_name}: {counted['matchedRows']} of "
            f"{counted['nearRows']} rows found a partner, {counted['multipleRows']} found more "
            f"than one; {made.height} rows now."
        )
        return made, counted

    def _reviewed_point(self, settings: Raw) -> _Point | None:
        """The reviewed card of a Bring over's name match, as it stands after all its steps."""
        card_id = reviewed_card(self.plan, settings["pairing"])
        return None if card_id is None else self.final(card_id)

    def _decide(
        self,
        card_id: str,
        near: State,
        near_key: str | None,
        far: _Point,
        reviewed: _Point | None,
        settings: Raw,
        made_by: str,
        near_id: str,
        label: str,
        near_node: Node,
    ) -> list[Decision] | None:
        """A name match's decisions for a Bring over, cached under a key of their own.

        None for a Bring over that does not pair by a name match. The
        decisions are worked out before the Bring over, so a Bring over
        reused from the cache still has them for the run's folder.
        """
        far_id = str(settings["far"])
        found = oriented(self.plan, settings["pairing"], near_id, far_id)
        if found is None or found[2]["kind"] != "name_match":
            return None
        left, right, rule, _link = resolve_pairing(
            self.plan, settings["pairing"], near_id, far_id, near, far.state, label
        )
        reviewed_columns = (
            None if reviewed is None else resolve_reviewed(self.plan, rule, reviewed.state, label)
        )
        # Where the decisions are kept changes nothing in them, so it is not in their key, and
        # a depth of rules only is what a plan saved before depths means, so neither is it.
        rules_only = fuzzy_of(rule["nameMatch"]) is None
        name_match = {
            key: value
            for key, value in rule["nameMatch"].items()
            if key != "keepDecisions" and not (key == "depth" and rules_only)
        }
        part: dict[str, Any] = {
            "cardId": card_id,
            "stepId": made_by,
            "left": left,
            "right": right,
            "nameMatch": name_match,
            "names": [near.names[str(pair["left"])] for pair in name_match["identifiers"]],
        }
        ai = ai_of(rule["nameMatch"])
        step = AiStep(made_by, f"{label} (AI match)", compares_names=True)
        choices = run_choices(self.plan) if ai is not None else {}
        choice = choices.get(made_by)
        note = None
        written = None
        if ai is not None:
            note = None if _link is None else _link.get("note") or None
            written = None if choice is None else written_for(ai, choice)
            # The answers depend on the model, what is sent, and the note, and an
            # estimate asks nothing, so neither shares its decisions with the other.
            part["ai"] = {
                "provider": None if choice is None else choice.provider,
                "model": None if choice is None else choice.model,
                "columns": None if choice is None else sorted(choice.columns.items()),
                "note": note,
                "asked": self.ai is not None,
            }
            # Only when there are instructions, so a decision made without them keeps its key.
            if written is not None:
                part["ai"]["written"] = written

        def read_columns() -> MatchColumns:
            near_ids = list(
                dict.fromkeys(
                    near.resolve(str(column)) or str(column)
                    for column in [
                        left,
                        *(pair["left"] for pair in rule["nameMatch"]["identifiers"]),
                    ]
                )
            )
            far_ids = list(
                dict.fromkeys(
                    far.state.resolve(str(column)) or str(column)
                    for column in [
                        right,
                        *(pair["right"] for pair in rule["nameMatch"]["identifiers"]),
                    ]
                )
            )
            far_node = (far_id, len(self.plan.cards[far_id].steps))
            return MatchColumns(
                near=CardRows(near, self.confidential(*near_node)),
                near_columns=tuple(near_ids),
                far=CardRows(far.state, self.confidential(*far_node)),
                far_columns=tuple(far_ids),
                identifiers=len(rule["nameMatch"]["identifiers"]),
            )

        columns = None if ai is None or self.made_up else read_columns()
        candidates = 0 if ai is None else int(rule["nameMatch"]["depth"]["fuzzy"]["candidates"])

        def ask_for(report: dict[str, Any]):
            if columns is None:
                return None
            if self.ai is None:
                return counting(step, card_id, columns, choice, candidates, report, written)
            prompt = match_prompt(candidates, note, written)
            return asking(step, card_id, columns, choices, prompt, self.ai, report, written)

        def compute() -> Result:
            pairs = (
                []
                if reviewed is None or reviewed_columns is None
                else reviewed_pairs(
                    reviewed.state,
                    *reviewed_columns,
                    label,
                    self.plan.name(str(rule["nameMatch"]["reviewed"]["cardId"])),
                    made_up=self.made_up,
                )
            )
            report: dict[str, Any] = {}
            found = find_decisions(near, far.state, left, right, rule, pairs, ask=ask_for(report))
            return decisions_frame(found), ({"ai": report} if report else {})

        # The reviewed card is an input, so a change to its pairs is worked out again.
        after = [near_key, far.key] + ([] if reviewed is None else [reviewed.key])
        done = self.work.step(
            self.log,
            f"{label}, its match decisions",
            1,
            "decisions",
            part,
            after,
            compute,
            watched=False,
        )
        decided = decisions_from_frame(done.frame)
        self.decision_keys[made_by] = done.key
        if columns is not None:
            self.outcome.matches[made_by] = MatchInput(step, columns, choice, note, candidates)
        if "ai" in done.details:
            asked = done.details["ai"]
            self.outcome.ai_matches.append(asked)
            model = asked["model"] or "no model chosen yet"
            self.log.write(
                f"{label}: the AI step would ask {model} about {asked['questions']} names."
                if asked["estimated"]
                else f"{label}: asked {model} about {asked['questions']} names, "
                f"{asked['cached']} answered from the AI cache."
            )
        self.outcome.decisions.append(
            Decided(
                made_by,
                card_id,
                done.frame,
                {"stepId": made_by, "cardId": card_id, "bySource": by_source(decided)},
            )
        )
        return decided

    def _step(self, card: Card, count: int) -> _Point:
        before = self.at(card.id, count - 1)
        step = card.steps[count - 1]
        label = card.label(count)
        tool = str(step["tool"])
        inputs: list[str | None] = [before.key]
        part: dict[str, Any] = {"cardId": card.id, "cardName": card.name, "step": dict(step)}
        far_point: _Point | None = None
        other_point: _Point | None = None
        if tool in AI_ROW_TOOLS:
            return self._row_step(card, count, before, step, label)
        decided: list[Decision] | None = None
        if tool == "bring_over":
            far_point = self.final(str(step["far"]))
            inputs.append(far_point.key)
            reviewed_point = self._reviewed_point(step)
            if reviewed_point is not None:
                inputs.append(reviewed_point.key)
            part["link"] = self._link_part(step)
            part["farName"] = self.plan.name(str(step["far"]))
            decided = self._decide(
                card.id,
                before.state,
                before.key,
                far_point,
                reviewed_point,
                step,
                str(step["id"]),
                card.id,
                label,
                (card.id, count - 1),
            )
            if decided is not None:
                # The partners are the decisions', which an AI step may have made.
                inputs.append(self.decision_keys[str(step["id"])])
        if tool == "formula":
            part["step"]["expression"] = canonical(
                self.plan.formula(str(step["expression"]), label)
            )
        if tool == "keep":
            rule = step["rule"]
            if rule["kind"] == "where":
                part["step"]["rule"] = {
                    "kind": "where",
                    "expression": canonical(self.plan.formula(str(rule["expression"]), label)),
                }
            else:
                other_point = self.final(str(rule["other"]["cardId"]))
                inputs.append(other_point.key)
        state = before.state
        missing = (
            f"{label} uses a column that an earlier step removed, or that the card no longer has."
        )

        def compute() -> Result:
            details: dict[str, Any] = {}
            if tool == "clean":
                made = self._clean(state, step, label, missing)
            elif tool == "formula":
                name = str(step["name"])
                if any(column_key(item) == column_key(name) for item in state.live_names):
                    raise PlanError(
                        f'{label} makes a column called "{name}", which the card already has.'
                    )
                made = rows.add_formula(
                    state,
                    self.plan.formula(str(step["expression"])),
                    card.name,
                    str(step["id"]),
                    name,
                    label,
                )
            elif tool == "bring_over":
                assert far_point is not None
                made, details["report"] = self._bring(
                    card.id,
                    state,
                    far_point.state,
                    step,
                    str(step["id"]),
                    list(step["restored"]),
                    card.id,
                    label,
                    decided,
                )
            elif tool == "keep":
                rule = step["rule"]
                if rule["kind"] == "where":
                    made = rows.keep_where(
                        state, self.plan.formula(str(rule["expression"])), card.name, label
                    )
                else:
                    assert other_point is not None
                    column = self._need(state, rule["column"], missing)
                    other_name = self.plan.name(str(rule["other"]["cardId"]))
                    listed = self._need(
                        other_point.state,
                        rule["other"]["columnId"],
                        f"{label} keeps rows found in a column {other_name} no longer has.",
                    )
                    made = rows.keep_in_card(
                        state, column, other_point.state.values(listed), negate=bool(rule["negate"])
                    )
            elif tool == "dedupe":
                columns = list(
                    dict.fromkeys(self._need(state, item, missing) for item in step["columns"])
                )
                made = rows.dedupe(state, columns)
            else:
                made = rows.sample(state, step["size"], int(step["seed"]))
            if tool in ROW_STEPS:
                details["rowsAfter"] = {
                    "stepId": step["id"],
                    "cardId": card.id,
                    "rows": made.height,
                }
            return made.frame, {**made.details(), **details}

        done = self.work.step(
            self.log, label, self.weight((card.id, count)), tool, part, inputs, compute
        )
        point = self._done(done)
        if "report" in done.details:
            self.outcome.bring_overs.append(done.details["report"])
        if "rowsAfter" in done.details:
            self.outcome.rows_after.append(done.details["rowsAfter"])
            self.log.write(f"{label} kept {point.state.height} rows.")
        return point

    def _row_step(self, card: Card, count: int, before: _Point, step: Raw, label: str) -> _Point:
        """A Classify or Extract step: each row's answer, cached as its decisions, then the column.

        The answers are worked out first, under a key of their own, so a step
        reused from the cache still has them for the run's folder and its audit.
        """
        state = before.state
        missing = (
            f"{label} uses a column that an earlier step removed, or that the card no longer has."
        )
        found = [self._need(state, item, missing) for item in step["columns"]]
        columns = tuple(dict.fromkeys(found))
        problems = step_problems(step, label, state.live_names)
        if len(columns) < len(found):
            problems.insert(0, f"{label} reads the same column twice.")
        if problems:
            raise PlanError(*problems)
        step_id = str(step["id"])
        tool = str(step["tool"])
        ai_step = AiStep(step_id, label, reads_text=tool == "extract")
        choices = run_choices(self.plan)
        choice = choices.get(step_id)
        read = RowColumns(self.card_rows(card.id, count - 1), columns)
        # The answers depend on the model, on what is sent and how, and on whether they were asked
        # at all; the column's name and where the decisions are kept change none of them.
        part: dict[str, Any] = {
            "cardId": card.id,
            "stepId": step_id,
            "step": {
                key: value
                for key, value in step.items()
                if key not in ("status", "createdBy", "name", "keepDecisions")
            },
            "columns": list(columns),
            "names": [state.names[column] for column in columns],
            "ai": {
                "provider": None if choice is None else choice.provider,
                "model": None if choice is None else choice.model,
                "columns": None if choice is None else sorted(choice.columns.items()),
                "asked": self.ai is not None,
            },
        }

        def ask() -> Result:
            frame, report = decide_rows(step, ai_step, card.id, read, choices, self.ai)
            return frame, {"ai": report}

        asked = self.work.step(
            self.log,
            f"{label}, its answers",
            1,
            "row_decisions",
            part,
            [before.key],
            ask,
            watched=False,
        )
        decisions = asked.frame
        report = asked.details["ai"]

        def compute() -> Result:
            made = add_columns(state, step, decisions)
            return made.frame, made.details()

        done = self.work.step(
            self.log,
            label,
            self.weight((card.id, count)),
            tool,
            {"cardId": card.id, "cardName": card.name, "step": dict(step)},
            [before.key, asked.key],
            compute,
        )
        self.outcome.ai_steps.append(report)
        self.outcome.decisions.append(Decided(step_id, card.id, decisions, report, kind="row"))
        self.outcome.rows[step_id] = RowInput(ai_step, step, read, choice)
        self.row_points[(card.id, count)] = step_id
        model = report["model"] or "no model chosen yet"
        self.log.write(
            f"{label}: the AI step would ask {model} about {report['questions']} rows."
            if report["estimated"]
            else f"{label}: asked {model} about {report['questions']} rows, "
            f"{report['cached']} answered from the AI cache; {report['answered']} answered, "
            f"{report['blank'] + report['nothing']} left blank."
        )
        return self._done(done)

    def _clean(self, state: State, step: Raw, label: str, missing: str) -> State:
        target = self._need(state, step["column"], missing)
        ops = step["ops"]
        if only_renames(ops):
            pairs = {key: value for key, value in state.pairs.items() if key != target}
            if target in state.pairs and state.pairs[target] is None:
                pairs[target] = None
            return State(
                state.frame, {**state.names, target: str(ops["rename"])}, state.redirects, pairs
            )
        if ops["parseDate"] is not None and date_reader(str(ops["parseDate"])) is None:
            raise PlanError(
                f"{label} reads dates with a pattern that must use YYYY, MM, and DD once each."
            )
        made = str(step["id"])
        keep_old = target in step["restored"]
        old_name = state.names[target]
        if ops["rename"] is not None:
            name = str(ops["rename"])
        elif keep_old:
            name = free_name(state.live_names, f"{old_name} (cleaned)")
        else:
            name = old_name
        cleaned = [clean_cell(cell, ops) for cell in state.values(target)]
        order: list[str] = []
        for column in state.ids:
            if column != target or keep_old:
                order.append(column)
            if column == target:
                order.append(made)
        values = {column: state.values(column) for column in state.ids}
        values[made] = cleaned
        names = {column: state.names[column] for column in order if column != made}
        names[made] = name
        redirects = dict(state.redirects)
        pairs = dict(state.pairs)
        pairs.pop(made, None)
        if not keep_old:
            redirects[target] = made
            if target in state.pairs:
                pairs[made] = state.pairs[target]
        if keep_old:
            if ops["rename"] is None:
                pairs[made] = state.pair(target)
            pairs[target] = None
        if ops["rename"] is not None:
            pairs.pop(made, None)
        frame = text_frame({column: values[column] for column in order}, state.height)
        return State(
            frame,
            {column: names[column] for column in order},
            redirects,
            {column: pairs[column] for column in order if column in pairs},
        )

    def file(self, file: Raw) -> pl.DataFrame:
        """An output file's table: its card's rows, its columns in order, sorted."""
        card_id = str(file["cardId"])
        point = self.final(card_id)
        state = point.state
        label = f"The file {file['fileName']}"
        card_name = self.plan.name(card_id)
        chosen: list[tuple[str, str]] = []
        seen: set[str] = set()
        for column in file["columns"]:
            found = state.resolve(str(column["columnId"]))
            if found is None:
                raise PlanError(f"{label} has a column that {card_name} no longer has.")
            name = str(column["name"]) if column.get("name") is not None else state.names[found]
            if column_key(name) in seen:
                raise PlanError(f'Two columns of {file["fileName"]} are called "{name}".')
            seen.add(column_key(name))
            chosen.append((found, name))
        by_id = dict(chosen)
        order: list[tuple[str, bool]] = []
        for sort in file["order"]:
            found = state.resolve(str(sort["columnId"]))
            if found is None or found not in by_id:
                raise PlanError(f"{label} is sorted by a column it does not have.")
            order.append((by_id[found], sort["direction"] == "desc"))
        part = {
            "columns": [[found, name] for found, name in chosen],
            "order": [[name, descending] for name, descending in order],
        }

        def compute() -> Result:
            frame = state.frame.select([pl.col(found).alias(name) for found, name in chosen])
            return sort_rows(frame, order), {}

        node = (card_id, len(self.plan.cards[card_id].steps))
        done = self.work.step(
            self.log,
            f"Making {file['fileName']}",
            self.weight(node),
            "file",
            part,
            [point.key],
            compute,
        )
        self.log.write(
            f"Made {file['fileName']}: {done.frame.height} rows, {done.frame.width} columns."
        )
        return done.frame


def carry_out(
    prepared: Prepared,
    read: Reader,
    log: RunLog,
    work: Work | None = None,
    *,
    made_up: bool = False,
    ai: AiRun | None = None,
) -> Outcome:
    """Every card the output files need, and each file's table. Nothing is written but the cache.

    `made_up` says the files are made-up tables, not the person's own.
    """
    work = Work() if work is None else work
    engine = Engine(prepared, read, log, work, made_up=made_up, ai=ai)
    clock = _Clock(engine.outcome.timings)
    engine.expect()
    for file in prepared.plan.outputs:
        engine.outcome.files.append((file, engine.file(file)))
    clock.lap("cards")
    return engine.outcome


def result(
    outcome: Outcome, seconds: float, folder: str | None, paths: Mapping[str, str] | None = None
) -> dict[str, object]:
    """The RunResult the canvas shows (runResultSchema in folder.ts)."""
    return {
        "files": [
            {
                "outputId": str(file["id"]),
                "fileName": str(file["fileName"]),
                "format": str(file["format"]),
                "cardId": str(file["cardId"]),
                "rows": frame.height,
                "columns": frame.width,
                "path": None if paths is None else paths.get(str(file["id"])),
            }
            for file, frame in outcome.files
        ],
        "bringOvers": outcome.bring_overs,
        "decisions": [decided.report for decided in outcome.decisions if decided.kind == "match"],
        "aiMatches": outcome.ai_matches,
        "aiSteps": outcome.ai_steps,
        # A run audits its name matches once it has written their decisions; an estimate has none.
        "audits": [],
        "rowsAfter": outcome.rows_after,
        "seconds": round(seconds, 3),
        "folder": folder,
    }
