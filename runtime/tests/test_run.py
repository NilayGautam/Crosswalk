"""Compiling, estimating, and running a plan on files in a folder, end to end."""

from __future__ import annotations

import ast
import datetime as dt
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import fastexcel
import pyreadstat
import pytest

from conftest import (
    bring,
    card,
    cleaning,
    dataset,
    formula,
    keep_in,
    link,
    output,
    plan,
    rule,
    through,
    where,
    write_csv,
)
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
EXAMPLES = Path(__file__).resolve().parents[2] / "packages" / "contract" / "examples"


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
    """Cases with their firm's name, and a second file of the firms, from one canvas."""
    return plan(
        output(
            "cases-file",
            "cases",
            [("case_id", "case id"), ("b1:0", "firm"), "f1", "f2"],
            file_name=file_name,
            format=format,
            order=[("f1", "desc")],
        ),
        output("firms-file", "firms", ["name", "gvkey"], file_name="firms"),
        cards=[
            card(
                "cases",
                bring("b1", "firms", ["name"], through("l1")),
                keep_in("k1", "case_id", ("excluded", "case_id"), negate=True),
                where("k2", "not isblank([name])"),
                formula("f1", "year", "year([filed])"),
                formula("f2", "label", '[name] & " " & text([year])'),
            )
        ],
        links=[
            link(
                1,
                ("cases", "gvkey"),
                ("firms", "gvkey"),
                rule("normalized_id", normalize=cleaning(pad=6)),
            )
        ],
    )


EXPECTED_CSV = (
    "case id,firm,year,label\n"
    "C5,Gamma,2022,Gamma 2022\n"
    "C2,Acme,2020,Acme 2020\n"
    "C1,Acme,2019,Acme 2019\n"
)
FIRMS_CSV = "name,gvkey\nAcme,001004\nBeta,002000\nGamma,000077\n"
EXPECTED_RESULT = {
    "files": [
        {
            "outputId": "cases-file",
            "fileName": "output",
            "format": "csv",
            "cardId": "cases",
            "rows": 3,
            "columns": 4,
            "path": None,
        },
        {
            "outputId": "firms-file",
            "fileName": "firms",
            "format": "csv",
            "cardId": "firms",
            "rows": 3,
            "columns": 2,
            "path": None,
        },
    ],
    "bringOvers": [
        {
            "stepId": "b1",
            "cardId": "cases",
            "nearRows": 5,
            "matchedRows": 4,
            "unmatchedRows": 1,
            "multipleRows": 0,
        }
    ],
    "decisions": [],
    "aiMatches": [],
    "aiSteps": [],
    "audits": [],
    "rowsAfter": [
        {"stepId": "k1", "cardId": "cases", "rows": 4},
        {"stepId": "k2", "cardId": "cases", "rows": 3},
    ],
    "folder": None,
}
RUN = "crosswalk/panel/runs/2026-11-27-140205"


def with_paths(result: dict, folder: str | None, *paths: str) -> dict:
    files = [{**file, "path": path} for file, path in zip(result["files"], paths, strict=True)]
    return {**result, "files": files, "folder": folder}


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
    shuffled["cards"][0] = dict(reversed(list(shuffled["cards"][0].items())))
    assert compile_plan(shuffled, DATASETS) == compile_plan(raw, DATASETS)


def test_a_plan_using_every_tool_compiles_to_the_same_script_twice_and_runs() -> None:
    example = json.loads((EXAMPLES / "every-tool.json").read_text(encoding="utf-8"))
    datasets = [
        {**dataset(card_["id"], card_["path"]), "name": card_["name"], "format": card_["format"]}
        for card_ in example["datasets"]
    ]
    first = compile_plan(example["plan"], datasets)
    assert first == compile_plan(json.loads(json.dumps(example["plan"])), datasets)
    assert synthetic_check(example["plan"], example["datasets"]) == []


def test_compile_refuses_a_proposed_part() -> None:
    raw = full_plan()
    raw["links"][0]["status"] = "proposed"
    raw["cards"][0]["steps"][2]["status"] = "proposed"
    with pytest.raises(PlanError) as refused:
        compile_plan(raw, DATASETS)
    assert refused.value.problems == [
        "A Keep step is still proposed. Accept or reject it on the canvas before running.",
        "Link 1 is still proposed. Accept or reject it on the canvas before running.",
    ]


def test_compile_refuses_a_formula_that_does_not_parse() -> None:
    raw = full_plan()
    raw["cards"][0]["steps"][3]["expression"] = "year(["
    with pytest.raises(PlanError) as refused:
        compile_plan(raw, DATASETS)
    assert str(refused.value) == (
        "Step 4 on cases.csv (Formula): The formula starts a column name at character 6 but "
        "never closes it."
    )


def test_compile_refuses_a_formula_nested_too_deeply_in_plain_words() -> None:
    raw = full_plan()
    raw["cards"][0]["steps"][3]["expression"] = "(" * 1000 + "1" + ")" * 1000
    with pytest.raises(PlanError) as refused:
        compile_plan(raw, DATASETS)
    assert str(refused.value) == (
        "Step 4 on cases.csv (Formula): The formula nests too deeply. A formula can hold at "
        "most 50 levels of brackets, functions, not, and minus signs inside one another."
    )


def test_synthetic_check_reports_a_formula_nested_too_deeply() -> None:
    raw = full_plan()
    raw["cards"][0]["steps"][2]["rule"]["expression"] = "not " * 300 + "true"
    assert synthetic_check(raw, CARDS) == [
        "Step 3 on cases.csv (Keep): The formula nests too deeply. A formula can hold at most 50 "
        "levels of brackets, functions, not, and minus signs inside one another."
    ]


def test_estimate_counts_everything_and_writes_nothing_but_the_cache(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    before = sorted(path.relative_to(folder) for path in folder.rglob("*"))
    result = estimate(full_plan(), DATASETS, folder, folder / "crosswalk" / "panel")
    assert [path.name for path in (folder / "crosswalk" / "panel").iterdir()] == ["estimate-cache"]
    shutil.rmtree(folder / "crosswalk")
    assert {key: value for key, value in result.items() if key != "seconds"} == EXPECTED_RESULT
    assert result["seconds"] >= 0
    assert sorted(path.relative_to(folder) for path in folder.rglob("*")) == before


def test_run_writes_every_file_into_one_new_folder(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    inputs = {path: (digest(path), path.stat().st_mtime_ns) for path in folder.rglob("*.csv")}
    result = run(full_plan(), DATASETS, folder, folder / "crosswalk" / "panel", NOW)

    assert {key: value for key, value in result.items() if key != "seconds"} == with_paths(
        EXPECTED_RESULT, RUN, f"{RUN}/output.csv", f"{RUN}/firms.csv"
    )
    out = folder / RUN
    assert sorted(path.name for path in out.iterdir()) == [
        "firms.csv",
        "log.txt",
        "output.csv",
        "run.json",
        "script.py",
    ]
    assert (out / "output.csv").read_text(encoding="utf-8") == EXPECTED_CSV
    assert (out / "firms.csv").read_text(encoding="utf-8") == FIRMS_CSV
    # The saved script, run on its own from the folder as its header says, writes the same files.
    # It looks for the runtime where this process found it, since Python skips an editable
    # install's .pth file when macOS has marked it hidden.
    again = subprocess.run(
        [sys.executable, str(out / "script.py")],
        cwd=folder,
        capture_output=True,
        text=True,
        check=True,
        env={**os.environ, "PYTHONPATH": os.pathsep.join(sys.path)},
    )
    written = [folder / line for line in again.stdout.split()]
    assert [path.name for path in written] == ["output.csv", "firms.csv"]
    assert written[0].parent != out
    assert written[0].read_text(encoding="utf-8") == EXPECTED_CSV

    record = json.loads((out / "run.json").read_text(encoding="utf-8"))
    assert record["runtimeVersion"] == __version__
    assert record["plan"] == full_plan()
    assert record["datasets"] == DATASETS
    assert record["startedAt"] == "2026-11-27T14:02:05"
    assert record["result"] == result
    assert record["files"] == [
        {
            "fileName": "output",
            "format": "csv",
            "cardId": "cases",
            "rows": 3,
            "columns": 4,
            "path": f"{RUN}/output.csv",
        },
        {
            "fileName": "firms",
            "format": "csv",
            "cardId": "firms",
            "rows": 3,
            "columns": 2,
            "path": f"{RUN}/firms.csv",
        },
    ]
    assert record["inputs"] == [
        {"path": "excluded.csv", "sha256": digest(folder / "excluded.csv")},
        {"path": "firms.csv", "sha256": digest(folder / "firms.csv")},
        {"path": "raw/cases.csv", "sha256": digest(folder / "raw/cases.csv")},
    ]
    assert set(record["timings"]) == {"cards", "total"}
    assert "error" not in record

    log = (out / "log.txt").read_text(encoding="utf-8")
    assert "Read cases.csv: 5 rows, 4 columns." in log
    assert (
        "Step 1 on cases.csv (Bring over) brought 1 columns from firms.csv: 4 of 5 rows found a "
        "partner, 0 found more than one; 5 rows now." in log
    )
    assert "Step 2 on cases.csv (Keep) kept 4 rows." in log
    assert "Step 3 on cases.csv (Keep) kept 3 rows." in log
    assert "Wrote output.csv: 3 rows." in log
    assert "Wrote firms.csv: 3 rows." in log

    # The inputs are exactly as they were.
    assert {path: (digest(path), path.stat().st_mtime_ns) for path in inputs} == inputs


def test_run_twice_gives_identical_script_and_files(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    first = run(full_plan(), DATASETS, folder, folder / "crosswalk" / "panel", NOW)
    second = run(full_plan(), DATASETS, folder, folder / "crosswalk" / "panel", NOW)
    assert first["folder"] == RUN
    assert second["folder"] == f"{RUN}-2"
    one, two = folder / RUN, folder / f"{RUN}-2"
    for name in ("output.csv", "firms.csv", "script.py"):
        assert (one / name).read_bytes() == (two / name).read_bytes()


def test_a_run_that_stops_on_the_data_keeps_its_cache_and_names_no_value(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    raw = full_plan()
    raw["cards"][0]["steps"].append(
        {
            "id": "s9",
            "status": "confirmed",
            "createdBy": "user",
            "tool": "dedupe",
            "columns": ["ghost"],
        }
    )
    with pytest.raises(PlanError) as refused:
        run(raw, DATASETS, folder, folder / "crosswalk" / "panel", NOW)
    message = str(refused.value)
    assert message == (
        "Step 6 on cases.csv (Dedupe) uses a column that an earlier step removed, or that the "
        "card no longer has."
    )
    out = folder / RUN
    # A run that failed keeps the cache of what it worked out, so it can be resumed.
    assert sorted(path.name for path in out.iterdir()) == [
        "cache",
        "log.txt",
        "run.json",
        "script.py",
    ]
    record = json.loads((out / "run.json").read_text(encoding="utf-8"))
    assert record["error"] == message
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
    out = folder / RUN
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
    path = result["files"][0]["path"]
    assert path == f"{RUN}/firms by case.xlsx"
    sheet = fastexcel.read_excel(folder / path).load_sheet(0)
    assert sheet.to_polars().rows() == [
        ("C5", "Gamma", "2022", "Gamma 2022"),
        ("C2", "Acme", "2020", "Acme 2020"),
        ("C1", "Acme", "2019", "Acme 2019"),
    ]


def test_run_writes_dta_with_stata_names_recorded_per_file(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    result = run(full_plan(format="dta"), DATASETS, folder, folder / "crosswalk" / "panel", NOW)
    output_file = folder / str(result["files"][0]["path"])
    back, meta = pyreadstat.read_dta(str(output_file))
    assert list(back.columns) == ["case_id", "firm", "year", "label"]
    assert back["case_id"].tolist() == ["C5", "C2", "C1"]
    assert meta.column_names_to_labels["case_id"] == "case id"
    record = json.loads((output_file.parent / "run.json").read_text(encoding="utf-8"))
    assert record["stataNames"] == {"output": {"case id": "case_id"}}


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
    script = folder / RUN / "script.py"
    script.parent.mkdir(parents=True)
    result = run_script(full_plan(), DATASETS, made_with=__version__, script=str(script))
    # The new run goes beside the one that saved the script, in the same canvas.
    paths = [str(file["path"]) for file in result["files"]]
    assert all(path.startswith("crosswalk/panel/runs/") for path in paths)
    assert (folder / paths[0]).read_text(encoding="utf-8") == EXPECTED_CSV
    assert capsys.readouterr().out == "".join(f"{path}\n" for path in paths)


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
    raw["outputs"][1]["columns"].append(
        {"id": "x", "status": "confirmed", "createdBy": "user", "columnId": "ticker", "name": None}
    )
    assert synthetic_check(raw, CARDS) == [
        "The file firms has a column that firms.csv no longer has."
    ]
    raw = full_plan()
    raw["cards"][0]["steps"].append(formula("f3", "next", "[year] + [later]"))
    assert synthetic_check(raw, CARDS) == [
        "Step 6 on cases.csv (Formula): There is no column called [later] on this card."
    ]


def test_synthetic_check_reports_a_split_it_cannot_align_without_a_value() -> None:
    cards = json.loads(json.dumps(CARDS))
    cards[0]["columns"][3]["shape"] = "several lines per cell"
    raw = full_plan()
    raw["cards"].append(
        {
            "id": "split",
            "status": "confirmed",
            "createdBy": "user",
            "name": "judges",
            "origin": {
                "kind": "split",
                "from": {"cardId": "cases", "afterStep": None},
                "column": "judge",
                "alongWith": ["case_id"],
                "separator": "J",
            },
            "steps": [],
        }
    )
    raw["outputs"].append(output("judges", "split", ["judge"]))
    problems = synthetic_check(raw, cards)
    assert len(problems) == 1
    assert re.fullmatch(
        r"Row \d+ of cases\.csv has \d+ values in judge but \d+ in case_id, so the Split card "
        r"judges cannot keep them aligned\.",
        problems[0],
    )


def test_synthetic_check_reports_a_card_of_the_wrong_shape() -> None:
    assert synthetic_check(full_plan(), [{"id": "cases"}]) == [
        "A dataset card is not in the expected form ('name')."
    ]
