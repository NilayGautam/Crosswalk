"""The outbound gate: the one way a cell value may leave this machine for an AI provider.

An AI step asks the gate for the columns it reads, on the card as the engine
made it, for some of its rows, with the choices the person agreed to on the
estimate screen (`runChoices.aiSteps` in plan.ts). The gate gives back an
`Outbound`, which only it can make, holding exactly what was approved: each
column the person chose to send, as its values, or as tokens, a keyed hash
of each value, so equal values give equal tokens and the AI can still tell
whether two are the same. Anything else is refused.

- A confidential column, as confidential.py works it out, is never sent as
  values, whatever the choices say. It can be sent as tokens.
- A column the choices leave out is not sent, so a step that reads it
  cannot run.
- A step that reads the text of its columns, as Extract does, cannot take
  a column as tokens, which hide the text, and so cannot read a
  confidential column at all.
- A step with no choices, or no model chosen, cannot run.

Every refusal is a PlanError that names the step and the column, never a
value. The key for tokens is the data folder's `crosswalk/token-key`, which
the crosswalk command makes once and which never leaves the machine, so a
value gets the same token in every canvas of the folder and a different one
in another folder.
"""

from __future__ import annotations

import hashlib
import hmac
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, NoReturn

from crosswalk_runtime.errors import PlanError
from crosswalk_runtime.plan import Plan
from crosswalk_runtime.table import State

SEND_VALUE = "value"
SEND_TOKENS = "tokens"
SENDS = (SEND_VALUE, SEND_TOKENS)

# Where the data folder keeps its key for tokens, as the command's workspace.py writes it.
TOKEN_KEY = Path("crosswalk") / "token-key"
TOKEN_PREFIX = "tok_"
_TOKEN_HEX = 24


class Refused(PlanError):
    """The gate would not let a step send what it asked for. Its sentences never hold a value."""


@dataclass(frozen=True)
class StepChoice:
    """What the person chose for one AI step: provider, model, and how each column is sent."""

    provider: str | None
    model: str | None
    # How each column is sent, by its id; a column left out is not sent.
    columns: Mapping[str, str]


def run_choices(plan: Plan) -> dict[str, StepChoice]:
    """The AI steps' choices the plan was agreed to with, by step id; none for an old plan."""
    raw = plan.raw.get("runChoices") or {}
    try:
        return {
            str(step_id): StepChoice(
                provider=None if choice.get("provider") is None else str(choice["provider"]),
                model=None if choice.get("model") is None else str(choice["model"]),
                columns={str(item["columnId"]): str(item["send"]) for item in choice["columns"]},
            )
            for step_id, choice in (raw.get("aiSteps") or {}).items()
        }
    except (KeyError, TypeError, AttributeError):
        raise PlanError(
            "The plan's choices for its AI steps are not in the expected form."
        ) from None


class TokenKey:
    """The data folder's secret key for tokens. It is never shown, logged, or sent."""

    __slots__ = ("_key",)

    def __init__(self, key: bytes) -> None:
        if len(key) != 32:
            raise ValueError("A token key is 32 bytes.")
        self._key = key

    @classmethod
    def of_folder(cls, folder: Path) -> TokenKey:
        """The key the command keeps for the data folder, or PlanError when there is none."""
        try:
            key = bytes.fromhex((folder / TOKEN_KEY).read_text(encoding="ascii").strip())
            return cls(key)
        except (OSError, ValueError):
            raise PlanError(
                "The data folder's key for tokens is missing or damaged. Start crosswalk in the "
                "folder again, which makes it."
            ) from None

    def token(self, value: str) -> str:
        """The token of a value, trimmed first, so the same value always gives the same token."""
        digest = hmac.new(self._key, value.strip().encode("utf-8"), hashlib.sha256).hexdigest()
        return TOKEN_PREFIX + digest[:_TOKEN_HEX]

    def __repr__(self) -> str:
        return "TokenKey(hidden)"


@dataclass(frozen=True)
class AiStep:
    """An AI step as the gate names it: its id, and how a refusal names it."""

    step_id: str
    label: str
    # A step that compares names, as an AI matcher does.
    compares_names: bool = False
    # A step that reads the text of its columns, as Extract does, which a token would hide.
    reads_text: bool = False


@dataclass(frozen=True)
class CardRows:
    """A card where an AI step reads it: its rows, and which of its columns are confidential."""

    state: State
    confidential: frozenset[str]


# Held only by this module, so only `gate` can make an Outbound.
_SEAL = object()


class Outbound:
    """What one AI step may send to its provider, exactly as the gate approved it.

    It can only be made by `gate`: made any other way, copied, or pickled, it
    refuses, and it cannot be changed once made. Its text shows counts, never
    a value, so it is safe in a log or an error.
    """

    __slots__ = ("columns", "model", "provider", "rows", "sent_as", "step_id")

    step_id: str
    provider: str
    model: str
    # The names of the columns sent, in the order asked for.
    columns: tuple[str, ...]
    # How each of those columns is sent: "value" or "tokens".
    sent_as: tuple[str, ...]
    # One tuple per row, with each column's value, its token, or None for a blank.
    rows: tuple[tuple[str | None, ...], ...]

    def __init__(self, seal: object, **fields: Any) -> None:
        if seal is not _SEAL:
            raise TypeError("Only the outbound gate makes what is sent to an AI provider.")
        for name in self.__slots__:
            object.__setattr__(self, name, fields[name])

    def __setattr__(self, name: str, value: object) -> NoReturn:
        raise TypeError("What the outbound gate approved cannot be changed.")

    def __delattr__(self, name: str) -> NoReturn:
        raise TypeError("What the outbound gate approved cannot be changed.")

    def __copy__(self) -> NoReturn:
        raise TypeError("What the outbound gate approved cannot be copied.")

    def __deepcopy__(self, memo: object) -> NoReturn:
        raise TypeError("What the outbound gate approved cannot be copied.")

    def __reduce__(self) -> NoReturn:
        raise TypeError("What the outbound gate approved cannot be copied.")

    def __repr__(self) -> str:
        return (
            f"Outbound(step={self.step_id!r}, columns={len(self.columns)}, rows={len(self.rows)})"
        )


def _choice_of(step: AiStep, choices: Mapping[str, StepChoice]) -> StepChoice:
    choice = choices.get(step.step_id)
    if choice is None:
        raise Refused(
            f"{step.label} has no choices of what it may send. Estimate the plan again and choose "
            "for each column it reads."
        )
    return choice


def _approved(
    step: AiStep,
    choice: StepChoice,
    card: CardRows,
    requested: Sequence[str],
    side: str,
    problems: list[str],
) -> list[tuple[str, str, str]]:
    """Each requested column the choices let the step send, as (id, name, how).

    The choices name a column by its id, after `side` for a step that reads
    two cards, as the AI matcher does. What may not be sent is added to
    `problems`, in sentences that name the step and the column.
    """
    label = step.label
    state = card.state
    found: list[tuple[str, str, str]] = []
    for column_id in requested:
        resolved = state.resolve(column_id)
        if resolved is None:
            problems.append(f"{label} reads a column that its card no longer has.")
            continue
        name = state.names[resolved]
        send = choice.columns.get(side + column_id, choice.columns.get(side + resolved))
        if send is None:
            problems.append(
                f"{label} needs {name}, which was chosen not to be sent, so it cannot run."
            )
        elif send not in SENDS:
            problems.append(f"{label} has a choice for {name} that is not one it knows.")
        elif step.reads_text and resolved in card.confidential:
            problems.append(
                f"{label} reads the text of {name}, which is confidential, so it cannot be sent, "
                f"and a token would hide the text it needs. Take {name} out of the step, or take "
                "its confidential mark off."
            )
        elif step.reads_text and send == SEND_TOKENS:
            problems.append(
                f"{label} reads the text of {name}, which a token would hide. Send its values, or "
                "do not send it."
            )
        elif send == SEND_VALUE and resolved in card.confidential:
            problems.append(
                f"{label} would send the values of {name}, which is confidential. Send it as "
                "tokens, or do not send it."
            )
        else:
            found.append((resolved, name, send))
    return found


def _cells(
    card: CardRows, found: Sequence[tuple[str, str, str]], rows: Sequence[int], key: TokenKey
) -> list[list[str | None]]:
    """Each approved column's cells for the rows: its values, or its tokens, a blank kept blank."""
    cells = []
    for resolved, _name, send in found:
        values = card.state.values(resolved)
        cells.append(
            [
                None
                if values[row] is None
                else key.token(values[row])
                if send == SEND_TOKENS
                else values[row]
                for row in rows
            ]
        )
    return cells


def _rows_on(label: str, card: CardRows, rows: Sequence[int]) -> None:
    for row in rows:
        if not 0 <= row < card.state.height:
            raise Refused(f"{label} asked for a row its card does not have.")


def gate(
    step: AiStep,
    requested: Sequence[str],
    card: CardRows,
    rows: Sequence[int] | None,
    choices: Mapping[str, StepChoice],
    key: TokenKey,
) -> Outbound:
    """What `step` may send of the `requested` columns, for `rows` (all of them for None).

    `requested` are column ids on the card as the step reads it, followed as
    a step's columns are when one went away. Raises Refused, naming the step
    and each column it could not send, unless every one is approved.
    """
    label = step.label
    choice = _choice_of(step, choices)
    problems: list[str] = []
    if choice.provider is None or choice.model is None:
        problems.append(f"{label} has no model chosen. Choose one on the estimate screen.")
    found = _approved(step, choice, card, requested, "", problems)
    if problems:
        raise Refused(*dict.fromkeys(problems))
    picked = range(card.state.height) if rows is None else rows
    _rows_on(label, card, picked)
    cells = _cells(card, found, picked, key)
    assert choice.provider is not None and choice.model is not None
    return Outbound(
        _SEAL,
        step_id=step.step_id,
        provider=choice.provider,
        model=choice.model,
        columns=tuple(name for _, name, _ in found),
        sent_as=tuple(send for _, _, send in found),
        rows=tuple(zip(*cells, strict=True)) if cells else tuple(() for _ in picked),
    )


# How the AI matcher's choices name a column of its near card and of its far
# card (NEAR_SIDE and FAR_SIDE in cards.ts).
NEAR_SIDE = "near:"
FAR_SIDE = "far:"


def match_columns(
    near_names: Sequence[str], far_names: Sequence[str], candidates: int
) -> list[str]:
    """The columns of one AI match question, as `gate_match` names them."""
    return [f"near: {name}" for name in near_names] + [
        f"candidate {number}: {name}" for number in range(1, candidates + 1) for name in far_names
    ]


def gate_match(
    step: AiStep,
    near: CardRows,
    near_columns: Sequence[str],
    near_row: int,
    far: CardRows,
    far_columns: Sequence[str],
    far_rows: Sequence[int],
    choices: Mapping[str, StepChoice],
    key: TokenKey,
) -> Outbound:
    """What the AI matcher `step` may send about one near row and its candidate far rows.

    It reads two cards, so the choices name each column after `near:` or
    `far:`. The approved columns go as one row: the near row's, named
    "near: <column>", then each candidate's, named "candidate <n>: <column>",
    in the order of `far_rows`. The rules are the gate's: nothing is sent
    unless every column asked for may be, and a confidential column goes
    only as tokens.
    """
    label = step.label
    choice = _choice_of(step, choices)
    problems: list[str] = []
    if choice.provider is None or choice.model is None:
        problems.append(f"{label} has no model chosen. Choose one on the estimate screen.")
    near_found = _approved(step, choice, near, near_columns, NEAR_SIDE, problems)
    far_found = _approved(step, choice, far, far_columns, FAR_SIDE, problems)
    if problems:
        raise Refused(*dict.fromkeys(problems))
    _rows_on(label, near, [near_row])
    _rows_on(label, far, far_rows)
    near_cells = _cells(near, near_found, [near_row], key)
    far_cells = _cells(far, far_found, far_rows, key)
    row: list[str | None] = [cells[0] for cells in near_cells]
    sent_as = [send for _, _, send in near_found]
    for at in range(len(far_rows)):
        row.extend(cells[at] for cells in far_cells)
        sent_as.extend(send for _, _, send in far_found)
    assert choice.provider is not None and choice.model is not None
    return Outbound(
        _SEAL,
        step_id=step.step_id,
        provider=choice.provider,
        model=choice.model,
        columns=tuple(
            match_columns(
                [name for _, name, _ in near_found],
                [name for _, name, _ in far_found],
                len(far_rows),
            )
        ),
        sent_as=tuple(sent_as),
        rows=(tuple(row),),
    )
