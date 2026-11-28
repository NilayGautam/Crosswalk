"""Evaluate a parsed formula on rows.

The tree is turned into nested Python functions once, and those are called
for every row. Nothing is ever turned into source code and run.
"""

from __future__ import annotations

import datetime as dt
import operator
from collections.abc import Callable, Sequence

from crosswalk_runtime.formula import (
    Binary,
    Blank,
    Bool,
    Call,
    Col,
    Formula,
    Neg,
    Not,
    Num,
    Src,
    Str,
)
from crosswalk_runtime.functions import FUNCTIONS
from crosswalk_runtime.values import Value, finite, read_number, to_bool, to_text

type Row = Sequence[Value]
type Compiled = Callable[[Row], Value]
type Resolve = Callable[[Col | Src], int]

_ORDERS = {"<": operator.lt, "<=": operator.le, ">": operator.gt, ">=": operator.ge}


def _arithmetic(op: str, left: float, right: float) -> float | None:
    if op == "+":
        return finite(left + right)
    if op == "-":
        return finite(left - right)
    if op == "*":
        return finite(left * right)
    return None if right == 0 else finite(left / right)


def _equal(left: Value, right: Value) -> bool | None:
    if left is None or right is None:
        return None
    numbers = read_number(left), read_number(right)
    if numbers[0] is not None and numbers[1] is not None:
        return numbers[0] == numbers[1]
    return to_text(left) == to_text(right)


def _order(op: str, left: Value, right: Value) -> bool | None:
    test = _ORDERS[op]
    if isinstance(left, dt.date) and isinstance(right, dt.date):
        return test(left, right)
    a, b = read_number(left), read_number(right)
    return None if a is None or b is None else test(a, b)


def _binary(op: str, left: Value, right: Value) -> Value:
    if op == "and":
        a, b = to_bool(left), to_bool(right)
        if a is False or b is False:
            return False
        return True if a is True and b is True else None
    if op == "or":
        a, b = to_bool(left), to_bool(right)
        if a is True or b is True:
            return True
        return False if a is False and b is False else None
    if op == "&":
        return (to_text(left) or "") + (to_text(right) or "")
    if op == "=":
        return _equal(left, right)
    if op == "<>":
        same = _equal(left, right)
        return None if same is None else not same
    if op in _ORDERS:
        return _order(op, left, right)
    a, b = read_number(left), read_number(right)
    return None if a is None or b is None else _arithmetic(op, a, b)


def _negate(value: Value) -> Value:
    number = read_number(value)
    return None if number is None else -number


def _not(value: Value) -> Value:
    truth = to_bool(value)
    return None if truth is None else not truth


def compile_formula(formula: Formula, resolve: Resolve) -> Compiled:
    """The formula as a function of a row, where `resolve` gives each column's place in the row."""
    match formula:
        case Num(value):
            return lambda row: value
        case Str(value):
            return lambda row: value
        case Bool(value):
            return lambda row: value
        case Blank():
            return lambda row: None
        case Col() | Src():
            index = resolve(formula)
            return lambda row: row[index]
        case Binary():
            return _compile_chain(formula, resolve)
        case Neg(operand):
            inner = compile_formula(operand, resolve)
            return lambda row: _negate(inner(row))
        case Not(operand):
            inner = compile_formula(operand, resolve)
            return lambda row: _not(inner(row))
        case Call(name, args):
            apply = FUNCTIONS[name].apply
            parts = [compile_formula(arg, resolve) for arg in args]
            return lambda row: apply(*(part(row) for part in parts))


def _compile_chain(formula: Binary, resolve: Resolve) -> Compiled:
    """A chain of operators, worked out in a loop rather than a level deeper for each one."""
    chain: list[Binary] = []
    part: Formula = formula
    while isinstance(part, Binary):
        chain.append(part)
        part = part.left
    first = compile_formula(part, resolve)
    links = [(link.op, compile_formula(link.right, resolve)) for link in reversed(chain)]

    def apply(row: Row) -> Value:
        value = first(row)
        for op, right in links:
            value = _binary(op, value, right(row))
        return value

    return apply


def evaluate_rows(
    formula: Formula, column: Callable[[Col | Src], Sequence[Value]], height: int
) -> list[Value]:
    """The formula's value on each of `height` rows, where `column` gives a column's values."""
    columns: list[Sequence[Value]] = []

    def resolve(ref: Col | Src) -> int:
        columns.append(column(ref))
        return len(columns) - 1

    compiled = compile_formula(formula, resolve)
    if not columns:
        return [compiled(()) for _ in range(height)]
    return [compiled(row) for row in zip(*columns, strict=True)]
