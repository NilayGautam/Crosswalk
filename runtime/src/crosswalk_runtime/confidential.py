"""Which columns of a card are confidential, at each point of its steps.

A column is confidential when its dataset was sent as confidential, when it
or its card carries a confidential mark, or when it was made from a
confidential column: by a Clean, a Formula, a Classify, or an Extract on the
same card, as a column a
Bring over brings from a confidential far column, or on a card derived from
one, where Split, Spread over years, and Stack carry it, and a Count summary
of it is confidential too. This is the rule `PlanReader` in cards.ts follows
on the Plan alone, and fixtures/confidential.json holds both to it.

It is worked out from the cards as the engine made them, never from the
cache, so a mark added since a step was cached still counts. A column made
in a way these rules do not know is confidential whenever anything its card
read was, so a new kind of step can only ever keep too much back.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping

from crosswalk_runtime.formula import Col, Src, find_column, walk
from crosswalk_runtime.plan import AI_ROW_TOOLS, Card, Dataset, Plan, Raw, starts_of
from crosswalk_runtime.table import State
from crosswalk_runtime.templates.ai_rows import made_columns

type Node = tuple[str, int]
type Lookup = Callable[[Node], tuple[State, frozenset[str]]]

# What a Bring over makes that holds no far value: a count of partners, and each row's decision.
_BRING_COUNTS = ("count", "match_source", "match_reason")


def _marks(plan: Plan, card_id: str) -> tuple[bool, frozenset[str]]:
    """Whether the card is marked whole, and the ids of its columns marked one by one."""
    marks = [mark for mark in plan.raw.get("marks", []) if str(mark["cardId"]) == card_id]
    whole = any(mark.get("columnId") is None for mark in marks)
    columns = frozenset(str(mark["columnId"]) for mark in marks if mark.get("columnId") is not None)
    return whole, columns


def _resolved(state: State, column: object) -> str | None:
    return None if column is None else state.resolve(str(column))


def _brought(plan: Plan, settings: Raw, made_by: str, lookup: Lookup) -> tuple[set[str], set[str]]:
    """The columns a Bring over makes that are confidential, and every column it may make."""
    made = {f"{made_by}:{suffix}" for suffix in _BRING_COUNTS}
    far_id = str(settings["far"])
    if far_id not in plan.cards:
        return set(), made
    far, far_secret = lookup((far_id, len(plan.cards[far_id].steps)))
    secret: set[str] = set()
    if settings["multiple"] != "count":
        for index, column in enumerate(settings["columns"]):
            made.add(f"{made_by}:{index}")
            if _resolved(far, column) in far_secret:
                secret.add(f"{made_by}:{index}")
    return secret, made


def confidential_at(
    plan: Plan,
    datasets: Mapping[str, Dataset],
    node: Node,
    state: State,
    lookup: Lookup,
) -> frozenset[str]:
    """The ids of the confidential columns of `state`, the card at `node`.

    `lookup` gives an earlier point's state and its confidential columns.
    """
    card_id, count = node
    card = plan.cards[card_id]
    secret: set[str] = set()
    # The columns this point may make, so any other new column is caught below.
    explained: set[str] = set()
    # Everything the point read, for a column made in a way not known here.
    read: list[frozenset[str]] = []
    inherited: set[str] = set()
    if count == 0:
        _start(plan, datasets, card, state, lookup, secret, explained, read, inherited)
    else:
        before, before_secret = lookup((card_id, count - 1))
        read.append(before_secret)
        inherited = set(before.ids)
        secret |= before_secret & set(state.ids)
        _step(plan, card, count, before, before_secret, lookup, secret, explained, read)
    anything_read = any(read)
    for column in state.ids:
        if column not in inherited and column not in explained and anything_read:
            secret.add(column)
    whole, marked = _marks(plan, card_id)
    if whole:
        secret |= set(state.ids)
    secret |= marked & set(state.ids)
    return frozenset(column for column in state.ids if column in secret)


def _start(
    plan: Plan,
    datasets: Mapping[str, Dataset],
    card: Card,
    state: State,
    lookup: Lookup,
    secret: set[str],
    explained: set[str],
    read: list[frozenset[str]],
    inherited: set[str],
) -> None:
    origin = card.origin
    kind = str(origin["kind"])
    if kind == "dataset":
        dataset = datasets.get(str(origin["datasetId"]))
        inherited |= set(state.ids)
        if dataset is not None and dataset.confidential:
            secret |= set(state.ids)
        return
    sources: list[tuple[State, frozenset[str]]] = []
    for start in starts_of(origin):
        source = plan.cards[str(start["cardId"])]
        sources.append(lookup((source.id, source.step_index(start["afterStep"]) or 0)))
    read.extend(found for _, found in sources)
    if kind == "stack":
        for source, found in sources:
            carried = source.carried()
            for column in carried.ids:
                pair = carried.pair(column)
                made = (
                    f"{card.id}:restored:{carried.names[column]}"
                    if pair is None
                    else f"{card.id}:name:{pair}"
                )
                if column in found:
                    secret.add(made)
        explained |= {column for column in state.ids if column.startswith(f"{card.id}:")}
        return
    source, found = sources[0]
    inherited |= set(source.ids)
    secret |= found & set(state.ids)
    if kind == "count":
        for summary in origin["summaries"]:
            explained.add(str(summary["id"]))
            if summary["kind"] != "rows" and _resolved(source, summary.get("column")) in found:
                secret.add(str(summary["id"]))
    elif kind == "spread":
        made = {f"{card.id}:year", f"{card.id}:open"}
        explained |= made
        if _resolved(source, origin["start"]) in found or _resolved(source, origin["end"]) in found:
            secret |= made
    elif kind == "bring_over":
        brought, made = _brought(plan, origin, card.id, lookup)
        secret |= brought
        explained |= made
        far = str(origin["far"])
        if far in plan.cards:
            read.append(lookup((far, len(plan.cards[far].steps)))[1])


def _step(
    plan: Plan,
    card: Card,
    count: int,
    before: State,
    before_secret: frozenset[str],
    lookup: Lookup,
    secret: set[str],
    explained: set[str],
    read: list[frozenset[str]],
) -> None:
    step = card.steps[count - 1]
    tool = str(step["tool"])
    made = str(step["id"])
    if tool == "clean":
        explained.add(made)
        if _resolved(before, step["column"]) in before_secret:
            secret.add(made)
    elif tool == "formula":
        explained.add(made)
        names = before.live_names
        for part in walk(plan.formula(str(step["expression"]))):
            if isinstance(part, Col | Src):
                found = find_column(part, card.name, names)
                # A reference the card does not have stops the step itself; here it keeps it back.
                if isinstance(found, str) or before.ids[found] in before_secret:
                    secret.add(made)
    elif tool in AI_ROW_TOOLS:
        columns = {f"{made}:{suffix}" for suffix, _name, _kind in made_columns(step)}
        explained |= columns
        if any(_resolved(before, column) in before_secret for column in step["columns"]):
            secret |= columns
    elif tool == "bring_over":
        brought, brought_columns = _brought(plan, step, made, lookup)
        secret |= brought
        explained |= brought_columns
        far = str(step["far"])
        if far in plan.cards:
            read.append(lookup((far, len(plan.cards[far].steps)))[1])
