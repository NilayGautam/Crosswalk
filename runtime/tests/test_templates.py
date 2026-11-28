"""Templates one at a time, on small synthetic tables."""

from __future__ import annotations

import datetime as dt
import warnings
from pathlib import Path

import fastexcel
import polars as pl
import pyreadstat
import pytest

from conftest import frame
from crosswalk_runtime import PlanError
from crosswalk_runtime.formula import parse_formula
from crosswalk_runtime.plan import JoinStep, Match, Normalize, OutputColumn, Ref
from crosswalk_runtime.table import RunLog, Table
from crosswalk_runtime.templates.columns import make_columns
from crosswalk_runtime.templates.join import check, join
from crosswalk_runtime.templates.normalize import normalize
from crosswalk_runtime.templates.order import remove_duplicates, sort_rows
from crosswalk_runtime.templates.rows import keep_in_dataset, keep_where
from crosswalk_runtime.templates.write import stata_names, write_output

NOW = dt.datetime(2026, 11, 27, 14, 2, 5)


def cleaned(
    values: list[str | None],
    *,
    strip_punctuation: bool = True,
    case: str = "upper",
    pad_zeros_to: int | None = None,
) -> list[str | None]:
    settings = Normalize(True, strip_punctuation, case, pad_zeros_to)
    keys = pl.DataFrame({"k": pl.Series(values, dtype=pl.String)})
    return keys.select(normalize(pl.col("k"), settings)).to_series().to_list()


def test_normalize_runs_trim_strip_case_pad_in_order() -> None:
    assert cleaned([" ab-1 ", "Ünïcode 9", None, "--"], pad_zeros_to=6) == [
        "000AB1",
        "ÜNÏCODE9",
        None,
        None,
    ]


def test_normalize_pad_never_shortens() -> None:
    assert cleaned(["1234567", "12"], pad_zeros_to=4) == ["1234567", "0012"]


def test_normalize_keeps_what_is_not_asked_for() -> None:
    assert cleaned(["a.b", "Ab"], strip_punctuation=False, case="keep") == ["a.b", "Ab"]
    assert cleaned(["AB"], case="lower") == ["ab"]


def exact_step(*, multiple: str = "all", unmatched: str = "keep") -> JoinStep:
    match = Match(
        id="m1",
        number=1,
        left=Ref("a", "k"),
        right=Ref("b", "k"),
        kind="exact",
        normalize=None,
        confirm_with=None,
        unmatched=unmatched,
        multiple=multiple,
    )
    return JoinStep(match, Ref("a", "k"), Ref("b", "k"), None, None, check=False)


NAMES = {"a": "a.csv", "b": "b.csv"}


def test_join_brings_every_far_column_across() -> None:
    table = Table.start("a", frame(["k", "x"], [["1", "a1"], ["2", "a2"]]))
    far = frame(["k", "x"], [["2", "b2"], ["1", "b1"]])
    joined, report = join(table, exact_step(), far, RunLog(), NAMES)
    assert joined.frame.select(
        joined.column(Ref("a", "x")), joined.column(Ref("b", "x"))
    ).rows() == [("a1", "b1"), ("a2", "b2")]
    assert report["matchedRows"] == 2
    # Row numbers say where each row came from, in file order.
    assert joined.frame.get_column(joined.row_numbers["b"]).to_list() == [2, 1]


def test_join_refuse_logs_the_key_and_raises_without_it() -> None:
    table = Table.start("a", frame(["k"], [["only-once"], ["twice-key"]]))
    far = frame(["k"], [["twice-key"], ["twice-key"], ["only-once"]])
    log = RunLog()
    with pytest.raises(PlanError) as refused:
        join(table, exact_step(multiple="refuse"), far, log, NAMES)
    assert str(refused.value) == (
        "Match 1 found more than one partner in b.csv for row 2 of a.csv, and it is set to "
        "refuse that."
    )
    assert log.lines == [
        "Match 1 refused row 2 of a.csv: its key 'twice-key' has 2 partners in b.csv."
    ]


def test_check_drops_rows_whose_sides_disagree_or_are_blank() -> None:
    table = Table.start("a", frame(["k", "j"], [["1", "1"], ["2", "3"], [None, None]]))
    step = JoinStep(exact_step().match, Ref("a", "k"), Ref("a", "j"), None, None, check=True)
    checked, report = check(table, step)
    assert checked.frame.get_column(checked.column(Ref("a", "k"))).to_list() == ["1"]
    assert report == {
        "matchId": "m1",
        "nearRows": 3,
        "matchedRows": 1,
        "unmatchedRows": 2,
        "multipleRows": 0,
    }


def test_rows_where_and_in_dataset() -> None:
    table = Table.start("a", frame(["k"], [["1"], ["2"], [None]]))
    kept = keep_where(table, parse_formula("[a.csv].[k] <> 2"), {"a.csv": "a"})
    assert kept.frame.get_column(kept.column(Ref("a", "k"))).to_list() == ["1"]
    listed = pl.Series(["2", None])
    found = keep_in_dataset(table, Ref("a", "k"), listed, negate=False)
    assert found.frame.get_column(found.column(Ref("a", "k"))).to_list() == ["2"]
    others = keep_in_dataset(table, Ref("a", "k"), listed, negate=True)
    assert others.frame.get_column(others.column(Ref("a", "k"))).to_list() == ["1", None]


def test_make_columns_in_list_order() -> None:
    table = Table.start("a", frame(["k"], [["1"], [None]]))
    made = make_columns(
        table,
        [
            OutputColumn("Key", Ref("a", "k")),
            OutputColumn("double", parse_formula("[key] * 2")),
            OutputColumn("big", parse_formula("[double] > 1")),
        ],
        {"a.csv": "a"},
    )
    assert made.columns == ["Key", "double", "big"]
    assert made.rows() == [("1", "2", "true"), (None, None, None)]


def test_remove_duplicates_and_sort() -> None:
    rows = frame(["a", "b"], [["1", None], ["1", None], ["2", "x"], ["1", "y"]])
    assert remove_duplicates(rows).rows() == [("1", None), ("2", "x"), ("1", "y")]
    assert sort_rows(rows, [("b", True)]).rows() == [
        ("1", "y"),
        ("2", "x"),
        ("1", None),
        ("1", None),
    ]
    assert sort_rows(rows, []).rows() == rows.rows()


def test_whole_numbers_sort_exactly_at_any_length() -> None:
    def ids(values: list[str | None], descending: bool = False) -> list[str | None]:
        rows = frame(["id"], [[value] for value in values])
        return [row[0] for row in sort_rows(rows, [("id", descending)]).rows()]

    assert ids(["9007199254740993", "9007199254740992"]) == [
        "9007199254740992",
        "9007199254740993",
    ]
    assert ids(["12345678901234567891", "12345678901234567890", "-12345678901234567891"]) == [
        "-12345678901234567891",
        "12345678901234567890",
        "12345678901234567891",
    ]
    assert ids(["-5", "10", None, "-12", "0", "7", "-13", "100000000000000000001"]) == [
        "-13",
        "-12",
        "-5",
        "0",
        "7",
        "10",
        "100000000000000000001",
        None,
    ]
    assert ids(["9007199254740992", "-1", "9007199254740993", None], descending=True) == [
        "9007199254740993",
        "9007199254740992",
        "-1",
        None,
    ]
    assert ids(["007", "10", "7", "-0", "0"]) == ["-0", "0", "007", "7", "10"]
    assert ids(["2.5", "10", "-1"]) == ["-1", "2.5", "10"]


OUTPUT = frame(
    ["firm id", "1st", "if", "note"],
    [["007", "=1+1", "x", None], ["010", "http://example.com", "y", "a"]],
)


def test_write_csv(tmp_path: Path) -> None:
    write_output(OUTPUT, tmp_path / "out.csv", "csv", NOW)
    assert (tmp_path / "out.csv").read_bytes() == (
        b"firm id,1st,if,note\n007,=1+1,x,\n010,http://example.com,y,a\n"
    )


def test_write_never_replaces_a_file(tmp_path: Path) -> None:
    (tmp_path / "out.csv").write_text("keep", encoding="utf-8")
    with pytest.raises(FileExistsError):
        write_output(OUTPUT, tmp_path / "out.csv", "csv", NOW)
    assert (tmp_path / "out.csv").read_text(encoding="utf-8") == "keep"


def test_write_xlsx_keeps_every_cell_as_text(tmp_path: Path) -> None:
    write_output(OUTPUT, tmp_path / "out.xlsx", "xlsx", NOW)
    sheet = fastexcel.read_excel(tmp_path / "out.xlsx").load_sheet(0)
    back = sheet.to_polars()
    assert back.columns == OUTPUT.columns
    assert back.rows() == OUTPUT.rows()
    assert all(dtype == pl.String for dtype in back.dtypes)


def test_write_xlsx_refuses_a_cell_excel_cannot_hold(tmp_path: Path) -> None:
    long = frame(["a"], [["x" * 32_768]])
    with pytest.raises(PlanError) as refused:
        write_output(long, tmp_path / "out.xlsx", "xlsx", NOW)
    assert "Choose csv or dta" in str(refused.value)


def test_stata_names_are_safe_and_unique() -> None:
    assert stata_names(["firm id", "1st", "if", "a" * 40, "a" * 40, "str12", "ok", "firm_id"]) == [
        "firm_id",
        "v1st",
        "if_",
        "a" * 32,
        "a" * 30 + "_2",
        "str12_",
        "ok",
        "firm_id_2",
    ]


def test_write_dta_records_the_new_names(tmp_path: Path) -> None:
    renamed = write_output(OUTPUT, tmp_path / "out.dta", "dta", NOW)
    assert renamed == {"firm id": "firm_id", "1st": "v1st", "if": "if_"}
    back, meta = pyreadstat.read_dta(str(tmp_path / "out.dta"))
    assert list(back.columns) == ["firm_id", "v1st", "if_", "note"]
    assert back.values.tolist() == [
        ["007", "=1+1", "x", ""],
        ["010", "http://example.com", "y", "a"],
    ]
    assert meta.column_names_to_labels["firm_id"] == "firm id"


# The words pandas 3 refuses as Stata variable names (pandas.io.stata.StataWriter), and the
# name it writes instead when we do not rename them first.
PANDAS_RESERVED = ["case", "class", "do", "end", "for", "function", "global", "local", "short"]
PANDAS_RESERVED += ["array", "default", "delete", "_se", "NULL", "aggregate", "virtual"]


def test_write_dta_records_every_rename_of_a_reserved_word(tmp_path: Path) -> None:
    names = [*PANDAS_RESERVED, "_case"]
    out = tmp_path / "out.dta"
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        renamed = write_output(
            frame(names, [[f"v{i}" for i in range(len(names))]]), out, "dta", NOW
        )
    back, meta = pyreadstat.read_dta(str(out))
    assert renamed == {word: f"{word}_" for word in PANDAS_RESERVED}
    assert list(back.columns) == [renamed.get(name, name) for name in names]
    assert back.values.tolist() == [[f"v{i}" for i in range(len(names))]]
    for word in PANDAS_RESERVED:
        assert meta.column_names_to_labels[f"{word}_"] == word


def test_write_dta_with_long_text_and_an_empty_column(tmp_path: Path) -> None:
    long = "x" * 3000
    write_output(
        frame(["empty", "text"], [[None, long], [None, "é"]]), tmp_path / "o.dta", "dta", NOW
    )
    back, _ = pyreadstat.read_dta(str(tmp_path / "o.dta"))
    assert back.values.tolist() == [["", long], ["", "é"]]
