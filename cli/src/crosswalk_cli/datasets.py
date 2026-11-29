"""Find the datasets in a folder and build a schema card for each one."""

from __future__ import annotations

import os
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import polars as pl

from crosswalk_cli.headers import HeaderLooksLikeData, HeaderMayBeData, check_header
from crosswalk_cli.profile import ColumnProfile, profile_frame
from crosswalk_cli.workspace import CROSSWALK, Workspace

# Profiles are computed from at most this many rows, so huge files stay fast.
# The row count is always the real one.
PROFILE_ROW_LIMIT = 100_000

FORMATS = {
    ".csv": "csv",
    ".tsv": "tsv",
    ".tab": "tsv",
    ".xlsx": "xlsx",
    ".xlsm": "xlsx",
    ".xls": "xls",
    ".parquet": "parquet",
    ".dta": "dta",
}

FORMAT_NAMES = {
    "csv": "CSV",
    "tsv": "TSV",
    "xlsx": "Excel",
    "xls": "Excel",
    "parquet": "Parquet",
    "dta": "Stata",
}

# Why something was not read, as packages/contract/src/folder.ts names it.
FORMAT = "format"
LINK = "link"
FOLDER = "folder"
UNREADABLE = "unreadable"
HEADER = "header"
LIMITS = "limits"
HIDDEN = "hidden"
LOCKED = "locked"

# The files Excel opens, whose lock files say a workbook is open in Excel.
WORKBOOK_SUFFIXES = {".xlsx", ".xlsm", ".xls", ".csv", ".tsv"}

# Tool folders, which never hold a researcher's datasets.
SKIPPED_FOLDERS = {
    "node_modules",
    "__pycache__",
    "site-packages",
}


@dataclass(frozen=True)
class DatasetCard:
    key: str
    name: str
    path: str
    sheet: str | None
    format: str
    row_count: int
    profiled_rows: int
    columns: list[ColumnProfile]

    @property
    def label(self) -> str:
        """The path, plus the sheet for a workbook."""
        return self.path if self.sheet is None else f"{self.path} / {self.sheet}"

    def to_json(self) -> dict[str, object]:
        return {
            "key": self.key,
            "name": self.name,
            "path": self.path,
            "sheet": self.sheet,
            "format": self.format,
            "rowCount": self.row_count,
            "profiledRows": self.profiled_rows,
            "columns": [column.to_json() for column in self.columns],
        }


@dataclass(frozen=True)
class NotRead:
    """Something in the folder that was not read, and why.

    `detail` is sent to the server and shown on the approval page, so it is
    written here and never quotes the file. `local` adds what only this
    machine may see, such as the error a reader raised.
    """

    path: str
    reason: str
    detail: str
    local: str | None = None

    def to_json(self) -> dict[str, object]:
        return {"path": self.path, "reason": self.reason, "detail": self.detail}


# Why a table the person was not asked about is held back. It is sent, so it never quotes the row.
UNASKED = (
    "Its first row may be data rather than column names, and column names are sent. "
    "Run crosswalk in a terminal, where it asks whether that row is column names, to include it."
)


@dataclass(frozen=True)
class Unsure:
    """A table whose first row may be data, read only once the person says it is column names.

    `label` names it as a held-back table is named, `card` is what is sent
    when they say yes, and `suspects`, the names that might be values, are
    shown on this machine only.
    """

    label: str
    card: DatasetCard
    suspects: list[str]

    def settle(self, header: bool | None) -> DatasetCard | NotRead:
        """The card when the first row is column names, else what is listed as not read.

        None means nobody could be asked, as when the terminal is not interactive.
        """
        if header:
            return self.card
        shown = _shown(self.suspects)
        if header is None:
            return NotRead(self.label, HEADER, UNASKED, f"These names may be values: {shown}.")
        return _held(self.label, HeaderLooksLikeData(self.suspects))


@dataclass(frozen=True)
class FoundFiles:
    files: list[Path]
    # Folders, links, and other files that were left out, in a stable order.
    not_read: list[NotRead]


def find_files(root: Path, *, follow_links: bool = False) -> FoundFiles:
    """Every dataset file under the folder, in a stable order.

    Hidden files, Office lock files, hidden folders, tool folders, files of
    other types, and, unless asked, folders and files that are links are left
    out and reported, except Crosswalk's own `crosswalk/` folder at the top,
    so nothing is passed over without the user seeing it. A folder named
    crosswalk deeper down, or one at the top that is not Crosswalk's, is read
    like any other. A followed link is
    read only when it leads somewhere inside the folder, because a run reads
    only files inside it. A link to a folder the walk reads anyway, or has
    entered already, is left out, so nothing is read twice and a link back up
    the folder cannot loop. A folder that cannot be listed is reported.
    """
    files: list[Path] = []
    not_read: list[NotRead] = []
    inside = root.resolve()
    entered = {inside}
    ours = Workspace(root).is_ours()

    def unlistable(error: OSError) -> None:
        relative = Path(error.filename).relative_to(root).as_posix()
        detail = "This folder could not be opened, so nothing in it was read."
        not_read.append(NotRead(relative, UNREADABLE, detail, error.strerror))

    def link_problem(path: Path, kind: str) -> str | None:
        """Why a link is not read, or None when it is."""
        if not follow_links:
            return _link_detail(kind)
        target = path.resolve()
        if not target.is_relative_to(inside):
            return (
                f"It is a link to a {kind} outside this folder, and Crosswalk reads only inside it."
            )
        if kind == "folder" and (target in entered or _walked(target.relative_to(inside))):
            return "It is a link to a folder that is read already, so it is not read again."
        return None

    for current, folders, names in os.walk(root, onerror=unlistable, followlinks=follow_links):
        here = Path(current)
        kept = []
        for folder in sorted(folders):
            if here == root and folder == CROSSWALK and ours:
                continue
            path = here / folder
            relative = path.relative_to(root).as_posix()
            if folder.startswith(".") or folder in SKIPPED_FOLDERS:
                detail = "Hidden folders and tool folders are never read."
                not_read.append(NotRead(relative, FOLDER, detail))
                continue
            problem = link_problem(path, "folder") if path.is_symlink() else None
            if problem is not None:
                not_read.append(NotRead(relative, LINK, problem))
                continue
            entered.add(path.resolve())
            kept.append(folder)
        folders[:] = kept
        for name in sorted(names):
            path = here / name
            relative = path.relative_to(root).as_posix()
            if name.startswith("."):
                not_read.append(NotRead(relative, HIDDEN, "Hidden files are never read."))
                continue
            if name.startswith("~$"):
                not_read.append(NotRead(relative, LOCKED, _lock_detail(name)))
                continue
            suffix = Path(name).suffix.lower()
            if suffix not in FORMATS:
                not_read.append(NotRead(relative, FORMAT, _format_detail(suffix)))
                continue
            problem = link_problem(path, "file") if path.is_symlink() else None
            if problem is not None:
                not_read.append(NotRead(relative, LINK, problem))
                continue
            files.append(path)
    return FoundFiles(sorted(files), sorted(not_read, key=lambda item: item.path))


def _walked(relative: Path) -> bool:
    """Whether the walk reaches this folder by its own path, without following a link."""
    return not any(part.startswith(".") or part in SKIPPED_FOLDERS for part in relative.parts)


def _link_detail(kind: str) -> str:
    return (
        f"It is a link to a {kind}, and links are read only when crosswalk "
        "is started with --follow-links."
    )


def _lock_detail(name: str) -> str:
    if Path(name).suffix.lower() in WORKBOOK_SUFFIXES:
        return (
            "Excel keeps this lock file while a workbook is open, so the workbook is open in "
            "Excel and changes not yet saved are not read. Close it in Excel, then start "
            "crosswalk again."
        )
    return (
        "Office keeps this lock file while a document is open. Close the document, then "
        "start crosswalk again."
    )


def _format_detail(suffix: str) -> str:
    if not suffix:
        return "Crosswalk does not read files without an extension."
    return f"Crosswalk does not read {suffix} files."


type Outcome = DatasetCard | NotRead | Unsure


def scan(root: Path, files: list[Path]) -> Iterator[tuple[Path, list[Outcome]]]:
    """Read each file in turn. A file that cannot be read is reported, not fatal."""
    for file in files:
        relative = file.relative_to(root).as_posix()
        try:
            yield file, read_cards(file, relative)
        except Exception as error:
            kind = FORMAT_NAMES[FORMATS[file.suffix.lower()]]
            detail = f"It could not be opened as a {kind} file."
            yield file, [NotRead(relative, UNREADABLE, detail, _reason(error))]


def _reason(error: Exception) -> str:
    text = " ".join(str(error).split())
    name = type(error).__name__
    if not text:
        return name
    return text if len(text) <= 160 else f"{text[:157]}..."


def _shown(suspects: list[str]) -> str:
    return ", ".join(suspects[:3]) + (", ..." if len(suspects) > 3 else "")


def _held(path: str, held: HeaderLooksLikeData) -> NotRead:
    if not held.suspects:
        return NotRead(path, HEADER, str(held))
    return NotRead(
        path, HEADER, str(held), f"These names look like values: {_shown(held.suspects)}."
    )


def _checked(path: str, frame: pl.DataFrame, card: Callable[[], DatasetCard]) -> Outcome:
    """The table's card, held back when its first row looks like data, or unsure when it may be."""
    try:
        check_header(frame)
    except HeaderLooksLikeData as held:
        return _held(path, held)
    except HeaderMayBeData as unsure:
        return Unsure(path, card(), unsure.suspects)
    return card()


def read_cards(file: Path, relative: str) -> list[Outcome]:
    """One card per table: one for a flat file, one per sheet for a workbook.

    A table whose first row looks like data is held back in its card's place,
    and one whose first row may be data is left for the person to settle.
    """
    kind = FORMATS[file.suffix.lower()]
    name = Path(relative).name
    if kind in ("xlsx", "xls"):
        return _read_workbook(file, relative, kind)
    if kind in ("csv", "tsv"):
        frame, rows = _read_delimited(file, "\t" if kind == "tsv" else ",")
        return [
            _checked(
                relative, frame, lambda: _card(relative, relative, name, None, kind, frame, rows)
            )
        ]
    if kind == "parquet":
        frame, rows = _read_parquet(file)
    else:
        frame, rows = _read_stata(file)
    return [_card(relative, relative, name, None, kind, frame, rows)]


def _card(
    key: str,
    path: str,
    name: str,
    sheet: str | None,
    kind: str,
    frame: pl.DataFrame,
    rows: int,
) -> DatasetCard:
    return DatasetCard(
        key=key,
        name=name,
        path=path,
        sheet=sheet,
        format=kind,
        row_count=rows,
        profiled_rows=frame.height,
        columns=profile_frame(frame),
    )


def _read_delimited(file: Path, separator: str) -> tuple[pl.DataFrame, int]:
    # Every cell is read as text, so an identifier keeps its leading zeros and
    # the profile decides the type instead of the reader guessing it.
    options = {
        "separator": separator,
        "infer_schema": False,
        "encoding": "utf8-lossy",
        "truncate_ragged_lines": True,
        # A file name is a name, even with brackets or a star in it.
        "glob": False,
    }
    frame = pl.read_csv(file, n_rows=PROFILE_ROW_LIMIT, **options)
    if frame.height < PROFILE_ROW_LIMIT:
        return frame, frame.height
    rows = pl.scan_csv(file, **options).select(pl.len()).collect().item()
    return frame, int(rows)


def _read_parquet(file: Path) -> tuple[pl.DataFrame, int]:
    lazy = pl.scan_parquet(file, glob=False)
    rows = lazy.select(pl.len()).collect().item()
    return lazy.head(PROFILE_ROW_LIMIT).collect(), int(rows)


def _read_stata(file: Path) -> tuple[pl.DataFrame, int]:
    import pyreadstat

    frame, _ = pyreadstat.read_dta(str(file), row_limit=PROFILE_ROW_LIMIT)
    if len(frame) < PROFILE_ROW_LIMIT:
        return pl.from_pandas(frame), len(frame)
    # The file's header holds the real row count, so the rows are not read again.
    _, meta = pyreadstat.read_dta(str(file), metadataonly=True)
    rows = meta.number_rows if meta.number_rows is not None else len(frame)
    return pl.from_pandas(frame), int(rows)


def _typed_first_row(reader: Any, sheet_name: str) -> list[str]:
    """The cells of a sheet's first row the workbook stores as a date, a time, or true or false.

    The reader would name such a column __UNNAMED__ and hide the cell, so the
    row is read again as it is, with no header. A number keeps its digits as
    the column's name, which the header check weighs as it does a CSV's.
    """
    row = reader.load_sheet(sheet_name, header_row=None, n_rows=1).to_polars()
    if row.height == 0:
        return []
    return [
        str(row.get_column(name)[0])
        for name in row.columns
        if (row.get_column(name).dtype.is_temporal() or row.get_column(name).dtype == pl.Boolean)
        and row.get_column(name)[0] is not None
    ]


def _read_workbook(file: Path, relative: str, kind: str) -> list[Outcome]:
    import fastexcel

    reader = fastexcel.read_excel(file)
    tables: list[tuple[str, pl.DataFrame, int]] = []
    typed_names: dict[str, list[str]] = {}
    for sheet_name in reader.sheet_names:
        sheet = reader.load_sheet(sheet_name, n_rows=PROFILE_ROW_LIMIT)
        if sheet.width == 0:
            continue
        tables.append((sheet_name, sheet.to_polars(), int(sheet.total_height)))
        typed_names[sheet_name] = _typed_first_row(reader, sheet_name)
    if not tables:
        return [NotRead(relative, UNREADABLE, "Every sheet in it is empty.")]
    file_name = Path(relative).name
    # A workbook with one table is known by its file name alone.
    single = len(tables) == 1
    outcomes: list[Outcome] = []
    for sheet_name, frame, rows in tables:

        def card(sheet_name: str = sheet_name, frame: pl.DataFrame = frame, rows: int = rows):
            return _card(
                key=f"{relative}#{sheet_name}",
                path=relative,
                name=file_name if single else f"{file_name} / {sheet_name}",
                sheet=sheet_name,
                kind=kind,
                frame=frame,
                rows=rows,
            )

        path = relative if single else f"{relative} / {sheet_name}"
        typed = typed_names.get(sheet_name, [])
        if typed:
            # A name is never a date or true or false, so a first row holding one is data.
            outcomes.append(_held(path, HeaderLooksLikeData(typed)))
        else:
            outcomes.append(_checked(path, frame, card))
    return outcomes
