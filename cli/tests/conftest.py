"""Synthetic datasets. Nothing here comes from a real file."""

import os
import subprocess
import webbrowser
from pathlib import Path

import polars as pl
import pytest
import xlwt


@pytest.fixture(autouse=True)
def isolate_desktop_launches(monkeypatch):
    monkeypatch.setattr(webbrowser, "open", lambda *args, **kwargs: True)
    run = subprocess.run

    def run_without_desktop(command, *args, **kwargs):
        if (
            isinstance(command, list)
            and command
            and command[0] in {"open", "xdg-open", "gio", "notepad.exe"}
        ):
            return subprocess.CompletedProcess(command, 0)
        return run(command, *args, **kwargs)

    monkeypatch.setattr(subprocess, "run", run_without_desktop)
    if hasattr(os, "startfile"):
        monkeypatch.setattr(os, "startfile", lambda *args, **kwargs: None)


@pytest.fixture(autouse=True)
def isolate_settings(tmp_path_factory, monkeypatch):
    """A settings folder of its own, and no lock held by the test process after each test."""
    from crosswalk_cli import update

    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path_factory.mktemp("settings")))
    yield
    while update._running:
        os.close(update._running.pop())


ROWS = [
    ("001001", "Northwind Traders", 2019, 12.5, "2019-03-01"),
    ("001002", "Contoso Ltd", 2020, 8.0, "2020-07-15"),
    ("020003", "Fabrikam Inc", 2021, None, "2021-11-30"),
]
HEADERS = ["firm_id", "firm_name", "year", "score", "filed_on"]


def sample_frame() -> pl.DataFrame:
    return pl.DataFrame(ROWS, schema=HEADERS, orient="row")


def write_xls(path: Path, sheets: dict[str, list[tuple]]) -> None:
    book = xlwt.Workbook()
    for name, rows in sheets.items():
        sheet = book.add_sheet(name)
        for column, header in enumerate(HEADERS):
            sheet.write(0, column, header)
        for row_number, row in enumerate(rows, start=1):
            for column, value in enumerate(row):
                if value is not None:
                    sheet.write(row_number, column, value)
    book.save(str(path))


@pytest.fixture
def data_folder(tmp_path: Path) -> Path:
    """A folder with one small dataset in every format Crosswalk reads."""
    frame = sample_frame()
    frame.write_csv(tmp_path / "firms.csv")
    frame.write_csv(tmp_path / "firms.tsv", separator="\t")
    frame.write_parquet(tmp_path / "firms.parquet")
    frame.write_excel(tmp_path / "firms.xlsx", worksheet="Firms")
    write_xls(tmp_path / "firms.xls", {"Firms": ROWS})
    frame.to_pandas().to_stata(tmp_path / "firms.dta", write_index=False)
    return tmp_path
