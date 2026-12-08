"""Each template family on small made-up tables, with its own tests."""

from __future__ import annotations

import warnings
from pathlib import Path

import fastexcel
import polars as pl
import pyreadstat
import pytest

from conftest import NO_OPS, frame, name_match, rule, window
from crosswalk_runtime import PlanError
from crosswalk_runtime.table import State
from crosswalk_runtime.templates import reshape, rows
from crosswalk_runtime.templates.bring import bring, find_partners
from crosswalk_runtime.templates.clean import clean_cell, only_renames
from crosswalk_runtime.templates.match import normalize_cell, partners
from crosswalk_runtime.templates.order import sort_rows
from crosswalk_runtime.templates.text import clean_name, strip_legal_suffixes
from crosswalk_runtime.templates.write import stata_names, write_output


def state(header: list[str], data: list[list[str | None]]) -> State:
    return State(frame(header, data), {name: name for name in header})


def ops(**changes: object) -> dict[str, object]:
    return {**NO_OPS, **changes}


# Clean


def test_clean_runs_its_operations_in_order() -> None:
    assert clean_cell("  ab-12 ", ops(trim=True, case="upper", padZerosTo=8)) == "000AB-12"
    assert clean_cell("  ab-12 ", ops(trim=True, padZerosTo=8, stripPunctuation=True)) == "000ab12"
    assert clean_cell("x", ops(padZerosTo=1)) == "x"
    assert clean_cell(None, ops(trim=True, case="lower")) is None
    assert clean_cell(" - ", ops(trim=True, stripPunctuation=True)) is None


def test_clean_strips_legal_suffixes_only_at_the_end_after_a_space_or_comma() -> None:
    assert strip_legal_suffixes("Acme, Inc.") == "Acme"
    assert strip_legal_suffixes("Acme Holdings Co. Ltd") == "Acme Holdings"
    assert strip_legal_suffixes("Taco") == "Taco"
    assert strip_legal_suffixes("Incline Corp, LLC") == "Incline"
    assert strip_legal_suffixes("Sears PLC.") == "Sears"


def test_clean_standardizes_names_as_the_name_match_does() -> None:
    assert clean_cell(" The  Acme-Widget Co., Inc. ", ops(standardizeNames=True)) == (
        "THE ACMEWIDGET"
    )
    assert clean_name("acme  corp", case=False, spaces=False, punctuation=False) == "acme"


def test_clean_parses_dates_with_a_pattern_and_takes_the_year() -> None:
    assert clean_cell("3/1/2019", ops(parseDate="MM/DD/YYYY")) == "2019-03-01"
    assert clean_cell("2019-02-30", ops(parseDate="YYYY-MM-DD")) is None
    assert clean_cell("3/1/2019", ops(parseDate="MM/DD/YYYY", takeYear=True)) == "2019"
    assert clean_cell("2019-03-01 10:00:00", ops(takeYear=True)) == "2019"
    assert clean_cell("2019", ops(takeYear=True)) is None


def test_a_clean_that_only_renames_is_told_apart() -> None:
    assert only_renames(ops(rename="x"))
    assert not only_renames(ops(rename="x", trim=True))
    assert not only_renames(ops())


# Match


def near_far(near: dict, far: dict):
    return (lambda column: near[column]), (lambda column: far[column])


def test_exact_compares_text_and_blank_never_agrees() -> None:
    near, far = near_far({"k": ["1", "01", None]}, {"k": ["01", "1", None, "1"]})
    assert partners(rule(), near, far, "k", "k", 3) == [[1, 3], [0], []]


def test_exact_with_a_second_pair_needs_both_to_agree_as_written() -> None:
    near, far = near_far(
        {"k": ["7", "7", "7", "8"], "y": ["2020", "2021", None, "2020 "]},
        {"k": ["7", "7", "8", "7"], "y": ["2021", "2020", "2020", None]},
    )
    found = partners(rule(confirm=("y", "y")), near, far, "k", "k", 4)
    assert found == [[1], [0], [], []]


def test_a_normalized_id_pads_both_sides_and_checks_the_confirming_columns() -> None:
    cleaning = {"trim": True, "stripPunctuation": True, "case": "upper", "padZerosTo": 6}
    near, far = near_far(
        {"k": ["10-04", "77", "-"], "s": ["ny", "CA", "x"]},
        {"k": ["001004", "000077", "001004"], "s": ["NY", "ny", None]},
    )
    found = partners(
        rule("normalized_id", normalize=cleaning, confirm=("s", "s")), near, far, "k", "k", 3
    )
    assert found == [[0], [], []]
    assert normalize_cell("-", cleaning) is None
    assert normalize_cell("1234567", cleaning) == "1234567"


NAMES = {
    "name": ["Acme, Inc.", "Beta Corp", "Gamma"],
    "state": ["NY", "CA", None],
    "ticker": ["ACM", None, "GAM"],
}
FAR = {
    "name": ["ACME", "acme inc", "Beta", "Gamma LLC", "Delta"],
    "state": ["NY", "TX", "ca", "WA", "WA"],
    "ticker": ["ACM", None, "BET", "GAM", "GAM"],
}


def matched(mode: str, *, ids: bool = True, exact: bool = False) -> list[list[int]]:
    near, far = near_far(NAMES, FAR)
    settings = name_match(
        exact=exact,
        mode=mode,
        identifiers=[("state", "state"), ("ticker", "ticker")] if ids else [],
    )
    return partners(rule("name_match", names=settings), near, far, "name", "name", 3)


def test_a_name_match_cleans_names_and_compares_them() -> None:
    assert matched("name_no_conflict", ids=False) == [[0, 1], [2], [3]]
    assert matched("name_no_conflict", ids=False, exact=True) == [[], [], []]


def test_the_name_must_agree_and_no_identifier_disagree_most_agreeing_first() -> None:
    # Acme: row 0 agrees on state and ticker, row 1 disagrees on state, so only row 0.
    # Beta: its state agrees once cleaned. Gamma: a blank state never disagrees.
    assert matched("name_no_conflict") == [[0], [2], [3]]


def test_all_identifiers_must_agree_and_a_blank_never_agrees() -> None:
    assert matched("all_agree") == [[0], [], []]


def test_the_name_or_any_identifier_may_agree() -> None:
    assert matched("any_agrees") == [[0, 1], [2], [3, 4]]


def test_identifiers_alone_pair_rows_without_the_names() -> None:
    near, far = near_far(NAMES, FAR)
    settings = name_match(mode="identifiers_only", identifiers=[("ticker", "ticker")])
    found = partners(rule("name_match", names=settings), near, far, "name", "name", 3)
    assert found == [[0], [], [3, 4]]


def test_time_aware_keeps_partners_within_the_window_around_the_near_date() -> None:
    near, far = near_far(
        {"k": ["a", "a"], "d": ["2020-01-10", None]},
        {"k": ["a", "a", "a"], "d": ["2020-01-05", "2020-01-20 08:00:00", "2020-01-21"]},
    )
    inside = rule("time_aware", window=window("d", "d", before=5, after=10))
    assert partners(inside, near, far, "k", "k", 2) == [[0, 1], []]
    open_ends = rule("time_aware", window=window("d", "d", before=5, after=10, ends=False))
    assert partners(open_ends, near, far, "k", "k", 2) == [[], []]


# Bring over

NEAR = state(["id", "name"], [["1", "x"], ["2", "y"], ["3", "z"]])
FAR_CARD = state(["id", "name", "size"], [["1", "A", "10"], ["1", "B", None], ["3", "C", "30"]])


def brought(multiple: str, restored: tuple[str, ...] = ()) -> State:
    found = find_partners(NEAR, FAR_CARD, "id", "id", rule())
    return bring(NEAR, FAR_CARD, "far.csv", ["size", "name"], found, multiple, "b", restored)


def test_bring_over_first_brings_the_first_partner_and_blanks_for_none() -> None:
    made = brought("first")
    assert [made.names[column] for column in made.ids] == ["id", "name", "size"]
    assert made.frame.rows() == [("1", "A", "10"), ("2", None, None), ("3", "C", "30")]
    assert made.redirects == {"name": "b:1"}


def test_bring_over_restores_a_column_it_would_replace() -> None:
    made = brought("first", ("name",))
    assert made.live_names == ["id", "name", "size", "name (brought over)"]


def test_bring_over_lists_every_partner_in_one_cell() -> None:
    assert brought("list").frame.rows() == [
        ("1", "A\nB", "10\n"),
        ("2", None, None),
        ("3", "C", "30"),
    ]


def test_bring_over_counts_partners_and_leaves_a_row_with_none_blank() -> None:
    made = brought("count")
    assert made.live_names == ["id", "name", "partners in far.csv"]
    assert made.frame.get_column("b:count").to_list() == ["2", None, "1"]


def test_bring_over_all_keeps_a_row_per_pair_and_one_for_a_row_with_none() -> None:
    assert brought("all").frame.rows() == [
        ("1", "A", "10"),
        ("1", "B", None),
        ("2", None, None),
        ("3", "C", "30"),
    ]


# Rows


def test_keep_in_card_and_its_negation_never_find_a_blank() -> None:
    card = state(["k"], [["a"], [None], ["b"]])
    assert rows.keep_in_card(card, "k", ["a", None], negate=False).frame.rows() == [("a",)]
    assert rows.keep_in_card(card, "k", ["a", None], negate=True).frame.rows() == [(None,), ("b",)]


def test_dedupe_keeps_the_first_row_of_each_value_and_blanks_are_the_same() -> None:
    card = state(["k", "v"], [["a", "1"], [None, "2"], ["a", "3"], [None, "4"]])
    assert rows.dedupe(card, ["k"]).frame.rows() == [("a", "1"), (None, "2")]


def test_sample_is_seeded_kept_in_order_and_rounds_a_share_half_up() -> None:
    card = state(["k"], [[str(number)] for number in range(10)])
    first = rows.sample(card, {"kind": "rows", "rows": 4}, 7).frame.rows()
    assert first == rows.sample(card, {"kind": "rows", "rows": 4}, 7).frame.rows()
    assert len(first) == 4
    assert first == sorted(first, key=lambda row: int(row[0]))
    assert rows.sample_size({"kind": "share", "share": 0.25}, 10) == 3
    assert rows.sample_size({"kind": "share", "share": 0.24}, 10) == 2
    assert rows.sample_size({"kind": "rows", "rows": 99}, 10) == 10


@pytest.mark.parametrize(("share", "kept"), [(0.145, 15), (0.285, 29), (0.575, 58)])
def test_a_share_is_rounded_half_up_as_it_is_written(share: float, kept: int) -> None:
    # 0.145 of 100 rows is 14.5 rows, which rounds half up to 15, though 0.145 * 100
    # in binary floating point is just below 14.5.
    assert rows.sample_size({"kind": "share", "share": share}, 100) == kept


# Reshape


def test_split_keeps_the_per_value_columns_aligned() -> None:
    card = state(
        ["id", "firm", "role"], [["1", "A\n B", "x\ny"], ["2", None, None], ["3", "C", None]]
    )
    made = reshape.split(card, "firm", ["role"], "\n", "cases.csv", "jobs")
    assert made.frame.rows() == [
        ("1", "A", "x"),
        ("1", "B", "y"),
        ("2", None, None),
        ("3", "C", None),
    ]


def test_split_takes_the_number_of_rows_from_the_other_columns_when_its_cell_is_blank() -> None:
    card = state(["id", "tags", "weights"], [["1", None, "1\n2"], ["2", "a\nb", None]])
    made = reshape.split(card, "tags", ["weights"], "\n", "cases.csv", "tagged")
    assert made.frame.rows() == [
        ("1", None, "1"),
        ("1", None, "2"),
        ("2", "a", None),
        ("2", "b", None),
    ]


def test_split_stops_on_cells_it_cannot_align_naming_the_row() -> None:
    card = state(["firm", "role"], [["A", "x"], ["A;B", "x"]])
    with pytest.raises(PlanError) as refused:
        reshape.split(card, "firm", ["role"], ";", "cases.csv", "jobs")
    assert str(refused.value) == (
        "Row 2 of cases.csv has 2 values in firm but 1 in role, so the Split card jobs cannot "
        "keep them aligned."
    )


def test_count_groups_in_first_appearance_order_with_its_summaries() -> None:
    card = state(["g", "v"], [["b", "2"], ["a", "x"], ["b", "3.5"], [None, None], ["a", "x"]])
    summaries = [
        {"id": kind, "kind": kind, "column": None if kind == "rows" else "v", "name": kind}
        for kind in ("rows", "distinct", "sum", "mean", "min", "max")
    ]
    made = reshape.count(card, ["g"], summaries, [None, "v", "v", "v", "v", "v"])
    assert made.frame.rows() == [
        ("b", "2", "2", "5.5", "2.75", "2", "3.5"),
        ("a", "2", "1", None, None, None, None),
        (None, "1", "0", None, None, None, None),
    ]
    whole = reshape.count(card, [], summaries[:1], [None])
    assert whole.frame.rows() == [("5",)]


def test_count_sum_too_large_for_a_number_is_blank_and_its_mean_is_not_lost() -> None:
    # Two cells of 10 to the power 308 add up to more than a float holds; their mean does not.
    big = "1" + "0" * 308
    card = state(["v"], [[big], [big]])
    summaries = [
        {"id": kind, "kind": kind, "column": "v", "name": kind} for kind in ("sum", "mean")
    ]
    made = reshape.count(card, [], summaries, ["v", "v"])
    assert made.frame.rows() == [(None, "1e+308")]


def test_count_gives_the_smallest_and_largest_cell_as_the_column_holds_it() -> None:
    # 2**53 + 1 and 2**53 + 2 are one float apart from 2**53, so a float would lose them.
    card = state(["v"], [["9007199254740995"], ["9007199254740993"], ["007"], ["9007199254740994"]])
    summaries = [{"id": kind, "kind": kind, "column": "v", "name": kind} for kind in ("min", "max")]
    made = reshape.count(card, [], summaries, ["v", "v"])
    assert made.frame.rows() == [("007", "9007199254740995")]
    big = state(["v"], [["9007199254740993"], ["9007199254740994"]])
    assert reshape.count(big, [], summaries, ["v", "v"]).frame.rows() == [
        ("9007199254740993", "9007199254740994")
    ]


def test_spread_gives_one_row_per_year_and_runs_open_rows_to_the_year_set() -> None:
    card = state(
        ["id", "start", "end"],
        [
            ["a", "2019-05-01", "2021-01-01"],
            ["b", "2024-02-02", None],
            ["c", None, "2020-01-01"],
            ["d", "2022-01-01", "2021-01-01"],
        ],
    )
    notes: list[str] = []
    made = reshape.spread(card, "start", "end", "YYYY-MM-DD", 2025, "years", notes)
    assert made.live_names == ["id", "start", "end", "year", "still open"]
    assert [(row[0], row[3], row[4]) for row in made.frame.rows()] == [
        ("a", "2019", "false"),
        ("a", "2020", "false"),
        ("a", "2021", "false"),
        ("b", "2024", "true"),
        ("b", "2025", "true"),
    ]
    assert "2 rows" in notes[0]


def test_stack_pairs_columns_by_name_and_names_the_source_card() -> None:
    one = state(["id", "x"], [["1", "a"]])
    two = state(["x", "y"], [["b", "c"]])
    made = reshape.stack([("one.csv", one), ("two.csv", two)], "s", [], "both")
    assert made.live_names == ["id", "x", "y", "source card"]
    assert made.frame.rows() == [("1", "a", None, "one.csv"), (None, "b", "c", "two.csv")]


# Sort and write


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
    write_output(OUTPUT, tmp_path / "out.csv", "csv")
    assert (tmp_path / "out.csv").read_bytes() == (
        b"firm id,1st,if,note\n007,=1+1,x,\n010,http://example.com,y,a\n"
    )


def test_write_never_replaces_a_file(tmp_path: Path) -> None:
    (tmp_path / "out.csv").write_text("keep", encoding="utf-8")
    with pytest.raises(FileExistsError):
        write_output(OUTPUT, tmp_path / "out.csv", "csv")
    assert (tmp_path / "out.csv").read_text(encoding="utf-8") == "keep"


def test_write_xlsx_keeps_every_cell_as_text(tmp_path: Path) -> None:
    write_output(OUTPUT, tmp_path / "out.xlsx", "xlsx")
    sheet = fastexcel.read_excel(tmp_path / "out.xlsx").load_sheet(0)
    back = sheet.to_polars()
    assert back.columns == OUTPUT.columns
    assert back.rows() == OUTPUT.rows()
    assert all(dtype == pl.String for dtype in back.dtypes)


def test_write_xlsx_refuses_a_cell_excel_cannot_hold(tmp_path: Path) -> None:
    long = frame(["a"], [["x" * 32_768]])
    with pytest.raises(PlanError) as refused:
        write_output(long, tmp_path / "out.xlsx", "xlsx")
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
    renamed = write_output(OUTPUT, tmp_path / "out.dta", "dta")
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
        renamed = write_output(frame(names, [[f"v{i}" for i in range(len(names))]]), out, "dta")
    back, meta = pyreadstat.read_dta(str(out))
    assert renamed == {word: f"{word}_" for word in PANDAS_RESERVED}
    assert list(back.columns) == [renamed.get(name, name) for name in names]
    assert back.values.tolist() == [[f"v{i}" for i in range(len(names))]]
    for word in PANDAS_RESERVED:
        assert meta.column_names_to_labels[f"{word}_"] == word


def test_write_dta_with_long_text_and_an_empty_column(tmp_path: Path) -> None:
    long = "x" * 3000
    write_output(frame(["empty", "text"], [[None, long], [None, "é"]]), tmp_path / "o.dta", "dta")
    back, _ = pyreadstat.read_dta(str(tmp_path / "o.dta"))
    assert back.values.tolist() == [["", long], ["", "é"]]
