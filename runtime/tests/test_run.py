"""Compiling, estimating, and running a plan on files in a folder, end to end."""

from __future__ import annotations

import ast
import datetime as dt
import hashlib
import json
import shutil
import subprocess
import sys
from pathlib import Path

import fastexcel
import pyreadstat
import pytest

from conftest import cleaning, column, dataset, formula, listed, match, plan, where, write_csv
from crosswalk_runtime import (
    PlanError,
    __version__,
    compile_plan,
    estimate,
    run,
    run_script,
    synthetic_check,
)

NOW = dt.datetime(2026, 11, 27, 14, 2, 5)


def make_folder(root: Path) -> Path:
    folder = root / "linked"
    (folder / "raw").mkdir(parents=True)
    write_csv(
        folder,
        "raw/cases.csv",
        ["case_id", "gvkey", "filed", "judge"],
        [
            ["C1", "1004", "2019-03-01", "J1"],
            ["C2", "1004", "2020-07-15", "J2"],
            ["C3", " ", "2021-01-02", "J1"],
            ["C4", "2000", "2018-05-05", "J3"],
            ["C5", "77", "2022-02-02", "J2"],
        ],
    )
    write_csv(
        folder,
        "firms.csv",
        ["gvkey", "name"],
        [["001004", "Acme"], ["002000", "Beta"], ["000077", "Gamma"]],
    )
    write_csv(folder, "excluded.csv", ["case_id"], [["C4"]])
    return folder


DATASETS = [
    dataset("cases", "raw/cases.csv"),
    dataset("firms", "firms.csv"),
    dataset("excluded", "excluded.csv"),
]


def full_plan(*, format: str = "csv", file_name: str = "output") -> dict:
    return plan(
        "cases",
        [
            column("case id", "cases", "case_id"),
            column("firm", "firms", "name"),
            formula("year", "year([cases.csv].[filed])"),
            formula("label", '[firm] & " " & text([year])'),
        ],
        matches=[
            match(
                1,
                ("cases", "gvkey"),
                ("firms", "gvkey"),
                kind="normalized_id",
                normalize=cleaning(pad=6),
            )
        ],
        rows=[
            listed(("cases", "case_id"), ("excluded", "case_id"), negate=True),
            where("not isblank([firms.csv].[name])"),
        ],
        order=[("year", "desc")],
        format=format,
        file_name=file_name,
    )


EXPECTED_CSV = (
    "case id,firm,year,label\n"
    "C5,Gamma,2022,Gamma 2022\n"
    "C2,Acme,2020,Acme 2020\n"
    "C1,Acme,2019,Acme 2019\n"
)
EXPECTED_RESULT = {
    "rows": 3,
    "columns": 4,
    "matches": [
        {"matchId": "m1", "nearRows": 5, "matchedRows": 4, "unmatchedRows": 1, "multipleRows": 0}
    ],
    "rowsAfterRules": [4, 3],
}


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def test_compile_is_byte_identical_and_embeds_the_plan_as_data() -> None:
    first = compile_plan(full_plan(), DATASETS)
    assert first == compile_plan(
        json.loads(json.dumps(full_plan())), json.loads(json.dumps(DATASETS))
    )
    assert first.startswith(f"# Crosswalk run script, compiled by crosswalk-runtime {__version__}.")
    tree = ast.parse(first)
    data = {
        node.targets[0].id: ast.literal_eval(node.value)
        for node in tree.body
        if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name)
    }
    assert data == {"PLAN": full_plan(), "DATASETS": DATASETS}
    imports = [node for node in tree.body if isinstance(node, ast.ImportFrom)]
    assert [(node.module, [alias.name for alias in node.names]) for node in imports] == [
        ("crosswalk_runtime", ["run_script"])
    ]
    assert f"run_script(PLAN, DATASETS, made_with={__version__!r}, script=__file__)" in first


def test_compile_sorts_keys_so_key_order_does_not_matter() -> None:
    raw = full_plan()
    shuffled = json.loads(json.dumps(raw, sort_keys=True))
    shuffled["output"] = dict(reversed(list(shuffled["output"].items())))
    assert compile_plan(shuffled, DATASETS) == compile_plan(raw, DATASETS)


def test_compile_refuses_a_proposed_part() -> None:
    raw = full_plan()
    raw["matches"][0]["status"] = "proposed"
    with pytest.raises(PlanError) as refused:
        compile_plan(raw, DATASETS)
    assert refused.value.problems == [
        "Match 1 is still proposed. Accept or reject it on the canvas before running."
    ]


def test_compile_refuses_a_formula_that_does_not_parse() -> None:
    raw = full_plan()
    raw["output"]["columns"][2]["source"]["expression"] = "year(["
    with pytest.raises(PlanError) as refused:
        compile_plan(raw, DATASETS)
    assert str(refused.value) == (
        'Output column "year": The formula starts a column name at character 6 but never closes it.'
    )


def test_compile_refuses_a_formula_nested_too_deeply_in_plain_words() -> None:
    raw = full_plan()
    raw["output"]["columns"][2]["source"]["expression"] = "(" * 1000 + "1" + ")" * 1000
    with pytest.raises(PlanError) as refused:
        compile_plan(raw, DATASETS)
    assert str(refused.value) == (
        'Output column "year": The formula nests too deeply. A formula can hold at most 50 '
        "levels of brackets, functions, not, and minus signs inside one another."
    )


def test_synthetic_check_reports_a_formula_nested_too_deeply() -> None:
    raw = full_plan()
    raw["output"]["rows"][1]["expression"] = "not " * 300 + "true"
    assert synthetic_check(raw, CARDS) == [
        "Row rule 2: The formula nests too deeply. A formula can hold at most 50 levels of "
        "brackets, functions, not, and minus signs inside one another."
    ]


def test_estimate_counts_everything_and_writes_nothing_but_the_cache(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    before = sorted(path.relative_to(folder) for path in folder.rglob("*"))
    result = estimate(full_plan(), DATASETS, folder, folder / "crosswalk" / "panel")
    assert [path.name for path in (folder / "crosswalk" / "panel").iterdir()] == ["estimate-cache"]
    shutil.rmtree(folder / "crosswalk")
    assert {key: value for key, value in result.items() if key != "seconds"} == {
        **EXPECTED_RESULT,
        "outputPath": None,
    }
    assert result["seconds"] >= 0
    assert sorted(path.relative_to(folder) for path in folder.rglob("*")) == before


def test_run_writes_a_new_folder_with_every_file(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    inputs = {path: (digest(path), path.stat().st_mtime_ns) for path in folder.rglob("*.csv")}
    result = run(full_plan(), DATASETS, folder, folder / "crosswalk" / "panel", NOW)

    assert result["outputPath"] == "crosswalk/panel/runs/2026-11-27-140205/output.csv"
    assert {
        key: value for key, value in result.items() if key not in ("seconds", "outputPath")
    } == (EXPECTED_RESULT)
    out = folder / "crosswalk" / "panel" / "runs" / "2026-11-27-140205"
    assert sorted(path.name for path in out.iterdir()) == [
        "log.txt",
        "output.csv",
        "run.json",
        "script.py",
    ]
    assert (out / "output.csv").read_text(encoding="utf-8") == EXPECTED_CSV
    # The saved script, run on its own from the folder as its header says, writes the same file.
    again = subprocess.run(
        [sys.executable, str(out / "script.py")],
        cwd=folder,
        capture_output=True,
        text=True,
        check=True,
    )
    rerun = folder / again.stdout.strip()
    assert rerun.parent != out
    assert rerun.read_text(encoding="utf-8") == EXPECTED_CSV

    record = json.loads((out / "run.json").read_text(encoding="utf-8"))
    assert record["runtimeVersion"] == __version__
    assert record["plan"] == full_plan()
    assert record["datasets"] == DATASETS
    assert record["startedAt"] == "2026-11-27T14:02:05"
    assert record["result"] == result
    assert record["inputs"] == [
        {"path": "excluded.csv", "sha256": digest(folder / "excluded.csv")},
        {"path": "firms.csv", "sha256": digest(folder / "firms.csv")},
        {"path": "raw/cases.csv", "sha256": digest(folder / "raw/cases.csv")},
    ]
    assert set(record["timings"]) == {"read", "join", "rows", "columns", "total"}
    assert "error" not in record

    log = (out / "log.txt").read_text(encoding="utf-8")
    assert "Read cases.csv: 5 rows, 4 columns" in log
    assert "Match 1 joined firms.csv to cases.csv: 4 of 5 rows found a partner" in log
    assert "Row rule 1 kept 4 rows." in log
    assert "Row rule 2 kept 3 rows." in log
    assert "Wrote output.csv: 3 rows." in log

    # The inputs are exactly as they were.
    assert {path: (digest(path), path.stat().st_mtime_ns) for path in inputs} == inputs


def test_run_twice_gives_identical_script_and_output(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    first = run(full_plan(), DATASETS, folder, folder / "crosswalk" / "panel", NOW)
    second = run(full_plan(), DATASETS, folder, folder / "crosswalk" / "panel", NOW)
    assert first["outputPath"] == "crosswalk/panel/runs/2026-11-27-140205/output.csv"
    assert second["outputPath"] == "crosswalk/panel/runs/2026-11-27-140205-2/output.csv"
    one, two = (
        folder / "crosswalk" / "panel" / "runs" / name
        for name in ("2026-11-27-140205", "2026-11-27-140205-2")
    )
    assert (one / "output.csv").read_bytes() == (two / "output.csv").read_bytes()
    assert (one / "script.py").read_bytes() == (two / "script.py").read_bytes()


def test_run_refusing_several_partners_keeps_the_key_in_the_log_only(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    write_csv(
        folder,
        "firms.csv",
        ["gvkey", "name"],
        [["001004", "Acme"], ["1004", "Acme again"]],
    )
    raw = full_plan()
    raw["matches"][0]["multiple"] = "refuse"
    with pytest.raises(PlanError) as refused:
        run(raw, DATASETS, folder, folder / "crosswalk" / "panel", NOW)
    message = str(refused.value)
    assert message == (
        "Match 1 found more than one partner in firms.csv for row 1 of cases.csv, and it is set "
        "to refuse that."
    )
    assert "1004" not in message
    out = folder / "crosswalk" / "panel" / "runs" / "2026-11-27-140205"
    # A run that failed keeps the cache of what it worked out, so it can be resumed.
    assert sorted(path.name for path in out.iterdir()) == [
        "cache",
        "log.txt",
        "run.json",
        "script.py",
    ]
    log = (out / "log.txt").read_text(encoding="utf-8")
    assert "its key '1004' has 2 partners in firms.csv" in log
    record = json.loads((out / "run.json").read_text(encoding="utf-8"))
    assert record["error"] == message
    assert "1004" not in json.dumps(record["error"])
    assert "result" not in record


def test_an_internal_error_is_logged_but_not_recorded_with_its_message(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    folder = make_folder(tmp_path)

    def broken(*_: object) -> dict[str, str]:
        raise RuntimeError("a message quoting cell-value-xyz")

    monkeypatch.setattr("crosswalk_runtime.api.write_output", broken)
    with pytest.raises(RuntimeError):
        run(full_plan(), DATASETS, folder, folder / "crosswalk" / "panel", NOW)
    out = folder / "crosswalk" / "panel" / "runs" / "2026-11-27-140205"
    record = json.loads((out / "run.json").read_text(encoding="utf-8"))
    assert record["error"] == "The run stopped with an internal error (RuntimeError)."
    assert "cell-value-xyz" in (out / "log.txt").read_text(encoding="utf-8")


def test_run_writes_xlsx(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    result = run(
        full_plan(format="xlsx", file_name="firms by case"),
        DATASETS,
        folder,
        folder / "crosswalk" / "panel",
        NOW,
    )
    assert result["outputPath"] == "crosswalk/panel/runs/2026-11-27-140205/firms by case.xlsx"
    sheet = fastexcel.read_excel(folder / result["outputPath"]).load_sheet(0)
    assert sheet.to_polars().rows() == [
        ("C5", "Gamma", "2022", "Gamma 2022"),
        ("C2", "Acme", "2020", "Acme 2020"),
        ("C1", "Acme", "2019", "Acme 2019"),
    ]


def test_run_writes_dta_with_stata_names_recorded(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    result = run(full_plan(format="dta"), DATASETS, folder, folder / "crosswalk" / "panel", NOW)
    output = folder / str(result["outputPath"])
    back, meta = pyreadstat.read_dta(str(output))
    assert list(back.columns) == ["case_id", "firm", "year", "label"]
    assert back["case_id"].tolist() == ["C5", "C2", "C1"]
    assert meta.column_names_to_labels["case_id"] == "case id"
    record = json.loads((output.parent / "run.json").read_text(encoding="utf-8"))
    assert record["stataNames"] == {"case id": "case_id"}


def test_run_refuses_an_output_folder_outside_the_linked_folder(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    with pytest.raises(PlanError):
        run(full_plan(), DATASETS, folder, tmp_path / "elsewhere", NOW)
    assert not (tmp_path / "elsewhere").exists()


def test_run_script_refuses_another_runtime_version() -> None:
    with pytest.raises(PlanError) as refused:
        run_script(full_plan(), DATASETS, made_with="0.0.1")
    assert "compiled by crosswalk-runtime 0.0.1" in str(refused.value)


def test_run_script_runs_from_the_current_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    folder = make_folder(tmp_path)
    monkeypatch.chdir(folder)
    script = folder / "crosswalk" / "panel" / "runs" / "2026-11-27-140205" / "script.py"
    script.parent.mkdir(parents=True)
    result = run_script(full_plan(), DATASETS, made_with=__version__, script=str(script))
    # The new run goes beside the one that saved the script, in the same canvas.
    assert str(result["outputPath"]).startswith("crosswalk/panel/runs/")
    output = folder / str(result["outputPath"])
    assert output.read_text(encoding="utf-8") == EXPECTED_CSV
    assert capsys.readouterr().out == f"{result['outputPath']}\n"


def test_run_script_refuses_a_script_moved_out_of_its_canvas(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    folder = make_folder(tmp_path)
    monkeypatch.chdir(folder)
    with pytest.raises(PlanError, match="where Crosswalk saved it"):
        run_script(full_plan(), DATASETS, made_with=__version__, script=str(folder / "script.py"))


CARDS = [
    {
        "id": "cases",
        "name": "cases.csv",
        "path": "raw/cases.csv",
        "sheet": None,
        "format": "csv",
        "columns": [
            {
                "name": "case_id",
                "type": "text",
                "nullRate": 0,
                "shape": "text, 2 characters, pattern A9",
            },
            {
                "name": "gvkey",
                "type": "integer",
                "nullRate": 0.2,
                "shape": "whole numbers, 2 to 4 digits",
            },
            {"name": "filed", "type": "date", "nullRate": 0, "shape": "dates like YYYY-MM-DD"},
            {
                "name": "judge",
                "type": "text",
                "nullRate": 0,
                "shape": "text, 2 characters, pattern A9",
            },
        ],
    },
    {
        "id": "firms",
        "name": "firms.csv",
        "path": "firms.csv",
        "sheet": None,
        "format": "csv",
        "columns": [
            {
                "name": "gvkey",
                "type": "text",
                "nullRate": 0,
                "shape": "6 digits, some with leading zeros",
            },
            {"name": "name", "type": "text", "nullRate": 0, "shape": "text, 4 to 5 characters"},
        ],
    },
    {
        "id": "excluded",
        "name": "excluded.csv",
        "path": "excluded.csv",
        "sheet": None,
        "format": "csv",
        "columns": [
            {
                "name": "case_id",
                "type": "text",
                "nullRate": 0,
                "shape": "text, 2 characters, pattern A9",
            }
        ],
    },
]


def test_synthetic_check_passes_a_plan_that_runs() -> None:
    assert synthetic_check(full_plan(), CARDS) == []


def test_synthetic_check_catches_what_would_fail_on_real_data() -> None:
    raw = full_plan()
    raw["output"]["columns"].append(column("ghost", "firms", "ticker"))
    raw["output"]["columns"].append(formula("next", "[year] + [later]"))
    assert synthetic_check(raw, CARDS) == [
        'Output column "ghost" uses the column "ticker", which firms.csv does not have.',
        'Output column "next": The formula uses [later], which is not an output column before '
        "this one.",
    ]


def test_synthetic_check_reports_a_refused_duplicate_without_a_value() -> None:
    cards = json.loads(json.dumps(CARDS))
    # Every firm has the same made-up key shape as a boolean column: only two values.
    cards[1]["columns"][0] = {
        "name": "gvkey",
        "type": "boolean",
        "nullRate": 0,
        "shape": "true or false",
    }
    cards[0]["columns"][1] = {
        "name": "gvkey",
        "type": "boolean",
        "nullRate": 0,
        "shape": "true or false",
    }
    raw = full_plan()
    raw["matches"][0]["multiple"] = "refuse"
    problems = synthetic_check(raw, cards)
    assert problems == [
        "Match 1 found more than one partner in firms.csv for row 1 of cases.csv, and it is set "
        "to refuse that."
    ]


def test_synthetic_check_reports_a_card_of_the_wrong_shape() -> None:
    assert synthetic_check(full_plan(), [{"id": "cases"}]) == [
        "A dataset card is not in the expected form ('name')."
    ]
