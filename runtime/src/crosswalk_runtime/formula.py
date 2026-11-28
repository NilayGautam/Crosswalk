"""Formulas: parsed into a tree, written in canonical form, and checked.

The grammar is in packages/contract/PLAN.md. A formula is never run as code:
the tree is walked by `crosswalk_runtime.evaluate`.
"""

from __future__ import annotations

import json
import math
import re
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from crosswalk_runtime.errors import PlanError
from crosswalk_runtime.functions import FUNCTIONS, MOST_PADDED
from crosswalk_runtime.values import date_reader, number_text


@dataclass(frozen=True, slots=True)
class Num:
    value: float


@dataclass(frozen=True, slots=True)
class Str:
    value: str


@dataclass(frozen=True, slots=True)
class Bool:
    value: bool


@dataclass(frozen=True, slots=True)
class Blank:
    pass


@dataclass(frozen=True, slots=True)
class Col:
    """An output column that comes earlier in the list."""

    name: str


@dataclass(frozen=True, slots=True)
class Src:
    """A column of a dataset, named as the canvas shows the dataset."""

    dataset: str
    column: str


@dataclass(frozen=True, slots=True)
class Binary:
    op: str
    left: Formula
    right: Formula


@dataclass(frozen=True, slots=True)
class Neg:
    operand: Formula


@dataclass(frozen=True, slots=True)
class Not:
    operand: Formula


@dataclass(frozen=True, slots=True)
class Call:
    name: str
    args: tuple[Formula, ...]


type Formula = Num | Str | Bool | Blank | Col | Src | Binary | Neg | Not | Call

COMPARISONS = ("=", "<>", "<", "<=", ">", ">=")
_OPERATOR_WORDS = ("and", "or", "not")
_NUMBER = re.compile(r"[0-9]+(?:\.[0-9]+)?|\.[0-9]+")
_WORD = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
# The whitespace PLAN.md allows between tokens, the same in both parsers.
_WHITESPACE = frozenset(" \t\n\r")
_SYMBOLS = ("<>", "!=", "<=", ">=", "=", "<", ">", "&", "+", "-", "*", "/", "(", ")", ",", ".")
# How many levels deep a formula may nest, as PLAN.md sets it: a value or a
# column is one level, and each bracket, call, not, or - around it is one more.
# Operators do not nest, so a long chain such as [a] + [b] + [c] is one level.
MOST_NESTED = 50
_TOO_DEEP = (
    f"The formula nests too deeply. A formula can hold at most {MOST_NESTED} levels of "
    "brackets, functions, not, and minus signs inside one another."
)


@dataclass(frozen=True, slots=True)
class _Token:
    kind: str  # number, string, name, word, symbol, or end
    value: str
    at: int


def _where(at: int) -> str:
    return f"at character {at + 1}"


_BROKEN_CHARACTER = (
    "The formula holds a broken character {where}, half of a pair that makes one character. "
    "Type that part of the formula again."
)


def _tokens(text: str) -> list[_Token]:
    # A pair read from JSON is one character here, so any surrogate left is half of one.
    for at, character in enumerate(text):
        if 0xD800 <= ord(character) <= 0xDFFF:
            raise PlanError(_BROKEN_CHARACTER.format(where=_where(at)))
    tokens: list[_Token] = []
    at = 0
    while at < len(text):
        character = text[at]
        number = _NUMBER.match(text, at)
        word = _WORD.match(text, at)
        if character in _WHITESPACE:
            at += 1
        elif number is not None:
            tokens.append(_Token("number", number.group(), at))
            at = number.end()
        elif word is not None:
            tokens.append(_Token("word", word.group().lower(), at))
            at = word.end()
        elif character in '"[':
            close, what = ('"', "text in quotes") if character == '"' else ("]", "a column name")
            value, end = _quoted(text, at, close, what)
            tokens.append(_Token("string" if character == '"' else "name", value, at))
            at = end
        else:
            symbol = next((symbol for symbol in _SYMBOLS if text.startswith(symbol, at)), None)
            if symbol is None:
                raise PlanError(
                    f"The formula has a character it cannot read, {json.dumps(character)}, "
                    f"{_where(at)}."
                )
            tokens.append(_Token("symbol", "<>" if symbol == "!=" else symbol, at))
            at += len(symbol)
    tokens.append(_Token("end", "", len(text)))
    return tokens


def _quoted(text: str, at: int, close: str, what: str) -> tuple[str, int]:
    """Read from the opening character to its close, where a doubled close stands for one."""
    parts: list[str] = []
    end = at + 1
    while True:
        found = text.find(close, end)
        if found == -1:
            raise PlanError(f"The formula starts {what} {_where(at)} but never closes it.")
        parts.append(text[end:found])
        if text.startswith(close * 2, found):
            parts.append(close)
            end = found + 2
        else:
            return "".join(parts), found + 1


class _Parser:
    """A recursive descent parser that keeps the formula within MOST_NESTED levels.

    `open` counts the brackets, calls, not, and - the parser is inside, so a
    formula that nests too deeply is refused before the parser itself goes
    too deep. Operator chains are parsed in a loop, so they never go deeper.
    """

    def __init__(self, text: str) -> None:
        self.tokens = _tokens(text)
        self.at = 0
        self.open = 0

    @property
    def token(self) -> _Token:
        return self.tokens[self.at]

    def take(self) -> _Token:
        token = self.tokens[self.at]
        self.at += 1
        return token

    def accept(self, kind: str, *values: str) -> _Token | None:
        token = self.token
        if token.kind == kind and (not values or token.value in values):
            self.at += 1
            return token
        return None

    def unexpected(self, expected: str) -> PlanError:
        token = self.token
        if token.kind == "end":
            return PlanError(f"The formula ends where {expected} was expected.")
        shown = self.shown(token)
        return PlanError(
            f"The formula has {shown} {_where(token.at)}, where {expected} was expected."
        )

    @staticmethod
    def shown(token: _Token) -> str:
        if token.kind == "string":
            return "text in quotes"
        if token.kind == "name":
            return "a column name"
        return json.dumps(token.value)

    def expect(self, value: str, expected: str) -> None:
        if self.accept("symbol", value) is None:
            raise self.unexpected(expected)

    def enter(self) -> None:
        """Go one level into a bracket, a call, not, or -. Whatever it holds is at least a level."""
        self.open += 1
        if self.open >= MOST_NESTED:
            raise PlanError(_TOO_DEEP)

    def leave(self) -> None:
        """Come back out of a level."""
        self.open -= 1

    def formula(self) -> Formula:
        if self.token.kind == "end":
            raise PlanError("The formula is empty.")
        tree = self.disjunction()
        if self.token.kind != "end":
            raise self.unexpected("an operator or the end of the formula")
        return tree

    def disjunction(self) -> Formula:
        tree = self.conjunction()
        while self.accept("word", "or"):
            tree = Binary("or", tree, self.conjunction())
        return tree

    def conjunction(self) -> Formula:
        tree = self.negation()
        while self.accept("word", "and"):
            tree = Binary("and", tree, self.negation())
        return tree

    def negation(self) -> Formula:
        if self.accept("word", "not"):
            self.enter()
            tree = Not(self.negation())
            self.leave()
            return tree
        return self.comparison()

    def comparison(self) -> Formula:
        tree = self.concatenation()
        operator = self.accept("symbol", *COMPARISONS)
        if operator is None:
            return tree
        tree = Binary(operator.value, tree, self.concatenation())
        if self.token.kind == "symbol" and self.token.value in COMPARISONS:
            raise PlanError(
                f"The formula chains comparisons {_where(self.token.at)}. "
                'Compare two things at a time and join them with "and".'
            )
        return tree

    def concatenation(self) -> Formula:
        tree = self.sum()
        while self.accept("symbol", "&"):
            tree = Binary("&", tree, self.sum())
        return tree

    def sum(self) -> Formula:
        tree = self.product()
        while operator := self.accept("symbol", "+", "-"):
            tree = Binary(operator.value, tree, self.product())
        return tree

    def product(self) -> Formula:
        tree = self.unary()
        while operator := self.accept("symbol", "*", "/"):
            tree = Binary(operator.value, tree, self.unary())
        return tree

    def unary(self) -> Formula:
        if self.accept("symbol", "-"):
            self.enter()
            tree = Neg(self.unary())
            self.leave()
            return tree
        return self.primary()

    def primary(self) -> Formula:
        token = self.token
        if token.kind == "number":
            self.take()
            value = float(token.value)
            if not math.isfinite(value):
                raise PlanError(
                    f"The number {_where(token.at)} is too large for a formula to work with."
                )
            return Num(value)
        if token.kind == "string":
            self.take()
            return Str(token.value)
        if token.kind == "name":
            self.take()
            if not self.accept("symbol", "."):
                return Col(token.value)
            column = self.accept("name")
            if column is None:
                raise self.unexpected('a column name in brackets after "."')
            return Src(token.value, column.value)
        if self.accept("symbol", "("):
            self.enter()
            tree = self.disjunction()
            self.expect(")", 'a closing ")"')
            self.leave()
            return tree
        if token.kind == "word" and token.value not in _OPERATOR_WORDS:
            self.take()
            if token.value in ("true", "false"):
                return Bool(token.value == "true")
            if token.value == "blank":
                return Blank()
            return self.call(token)
        raise self.unexpected("a value, a column, or a function")

    def call(self, name: _Token) -> Formula:
        if self.accept("symbol", "(") is None:
            raise PlanError(
                f"The formula has the word {json.dumps(name.value)} {_where(name.at)}. "
                f"Write a column in brackets, like [{name.value}], and text in quotes."
            )
        self.enter()
        args: list[Formula] = []
        if not self.accept("symbol", ")"):
            args.append(self.disjunction())
            while self.accept("symbol", ","):
                args.append(self.disjunction())
            self.expect(")", 'a "," or a closing ")"')
        self.leave()
        function = FUNCTIONS.get(name.value)
        if function is None:
            raise PlanError(f"There is no function called {name.value}.")
        if len(args) < function.least or (function.most is not None and len(args) > function.most):
            raise PlanError(
                f"The function {name.value} takes {_arguments(function.least, function.most)}, "
                f"but the formula gives it {len(args)}."
            )
        return Call(name.value, tuple(args))


def _arguments(least: int, most: int | None) -> str:
    plural = "argument" if least == 1 else "arguments"
    if most is None:
        return f"at least {least} {plural}"
    return f"{least} {plural}"


def parse_formula(text: str) -> Formula:
    """Parse a formula into its tree.

    Raises PlanError for anything that is not a formula, an unknown function,
    or the wrong number of arguments. Columns are checked by `check_formula`,
    which knows what columns there are.
    """
    return _Parser(text).formula()


def canonical(formula: Formula) -> str:
    """The canonical form both parsers write, defined in PLAN.md."""
    match formula:
        case Num(value):
            return f"(num {number_text(value)})"
        case Str(value):
            return f"(str {_json(value)})"
        case Bool(value):
            return f"(bool {'true' if value else 'false'})"
        case Blank():
            return "(blank)"
        case Col(name):
            return f"(col {_json(name)})"
        case Src(dataset, column):
            return f"(src {_json(dataset)} {_json(column)})"
        case Binary():
            return _canonical_chain(formula)
        case Neg(operand):
            return f"(neg {canonical(operand)})"
        case Not(operand):
            return f"(not {canonical(operand)})"
        case Call(name, args):
            return f"(call {' '.join([name, *map(canonical, args)])})"


def _canonical_chain(formula: Binary) -> str:
    """A chain of operators, written without going a level deeper for each one."""
    chain: list[Binary] = []
    part: Formula = formula
    while isinstance(part, Binary):
        chain.append(part)
        part = part.left
    text = canonical(part)
    for link in reversed(chain):
        text = f"({link.op} {text} {canonical(link.right)})"
    return text


def _json(text: str) -> str:
    return json.dumps(text, ensure_ascii=False)


# The characters JavaScript's trim() removes, so a name is trimmed here exactly as the
# canvas trims it. Python's own strip() also removes U+001C to U+001F and U+0085,
# and keeps U+FEFF.
_TRIMMED = (
    "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007"
    "\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
)


def column_key(name: str) -> str:
    """How an output column is found by name: trimmed and ignoring case, as names are unique so."""
    return name.strip(_TRIMMED).lower()


def walk(formula: Formula) -> Iterator[Formula]:
    """Every part of the formula, the formula first."""
    waiting: list[Formula] = [formula]
    while waiting:
        part = waiting.pop()
        yield part
        match part:
            case Binary(_, left, right):
                waiting.extend((right, left))
            case Neg(operand) | Not(operand):
                waiting.append(operand)
            case Call(_, args):
                waiting.extend(reversed(args))
            case _:
                pass


def show(ref: Col | Src) -> str:
    """A column reference written the way a formula writes it."""
    if isinstance(ref, Col):
        return _bracket(ref.name)
    return f"{_bracket(ref.dataset)}.{_bracket(ref.column)}"


def _bracket(name: str) -> str:
    return "[" + name.replace("]", "]]") + "]"


def reference_problems(
    formula: Formula,
    output_columns: Sequence[str],
    datasets: Mapping[str, Sequence[str] | None],
) -> list[str]:
    """Columns the formula uses that are not there, and date patterns and widths that cannot work.

    `datasets` maps each dataset name to its columns, or to None when two
    datasets share that name.
    """
    outputs = {column_key(name) for name in output_columns}
    problems: list[str] = []
    for part in walk(formula):
        problem = None
        if isinstance(part, Col) and column_key(part.name) not in outputs:
            problem = (
                f"The formula uses {show(part)}, which is not an output column before this one."
            )
        elif isinstance(part, Src):
            problem = _source_problem(part, datasets)
        elif (
            isinstance(part, Call)
            and part.name == "date"
            and isinstance(part.args[1], Str)
            and date_reader(part.args[1].value) is None
        ):
            problem = (
                f"The date pattern {_json(part.args[1].value)} must use YYYY, MM, and DD "
                "once each, with only separators between them."
            )
        elif (
            isinstance(part, Call)
            and part.name == "padleft"
            and isinstance(part.args[1], Num)
            and math.trunc(part.args[1].value) > MOST_PADDED
        ):
            problem = f"padleft pads to at most {MOST_PADDED} characters."
        if problem is not None and problem not in problems:
            problems.append(problem)
    return problems


def _source_problem(ref: Src, datasets: Mapping[str, Sequence[str] | None]) -> str | None:
    if ref.dataset not in datasets:
        return f"The formula uses {show(ref)}, but no dataset is called {_json(ref.dataset)}."
    columns = datasets[ref.dataset]
    if columns is None:
        return (
            f"The formula uses {show(ref)}, but more than one dataset is called "
            f"{_json(ref.dataset)}, so it could mean either."
        )
    if ref.column not in columns:
        return f"The formula uses {show(ref)}, but that dataset has no such column."
    return None


def dataset_columns(datasets: Sequence[Mapping[str, Any]]) -> dict[str, list[str] | None]:
    """Each dataset name with its column names, or None for a name two datasets share."""
    found: dict[str, list[str] | None] = {}
    for dataset in datasets:
        name = str(dataset["name"])
        names = [
            str(column["name"]) if isinstance(column, Mapping) else str(column)
            for column in dataset.get("columns", [])
        ]
        found[name] = None if name in found else names
    return found


def check_formula(
    text: str,
    output_columns_so_far: Sequence[str],
    datasets: Sequence[Mapping[str, Any]],
) -> list[str]:
    """Everything wrong with a formula, in plain words. An empty list means it is fine.

    `output_columns_so_far` are the names of the output columns before the
    formula's own, which it may use as [name]. `datasets` are dicts with a
    "name", as the canvas shows it, and "columns", given either as names or
    as column profiles with a "name".
    """
    try:
        formula = parse_formula(text)
    except PlanError as error:
        return error.problems
    return reference_problems(formula, output_columns_so_far, dataset_columns(datasets))
