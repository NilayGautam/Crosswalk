"""Find the datasets in a folder and build a schema card for each one.

A CSV, TSV, or Excel table is read with its column names in its first row,
unless the person said which row holds them, or that it has none, as
`Header` records. The rows above the header row are not read, counted, or
sent, and a table with no column names has its columns named by position.
They are read as the runtime reads them for a run, with its own options.
"""

from __future__ import annotations

import csv
import os
from collections.abc import Callable, Iterator, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import polars as pl
from crosswalk_runtime.plan import header_row
from crosswalk_runtime.templates.read import delimited_options, named_by_position, sheet_options

from crosswalk_cli.headers import HeaderLooksLikeData, HeaderMayBeData, check_header
from crosswalk_cli.profile import ColumnProfile, profile_frame
from crosswalk_cli.workspace import CROSSWALK, Workspace

# Profiles are computed from at most this many rows, so huge files stay fast.
# The row count is always the real one.
PROFILE_ROW_LIMIT = 100_000
# How many of a table's first rows are shown when the person chooses its header row.
PREVIEW_ROWS = 8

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
class Header:
    """Which row of a table holds its column names, as the person chose it.

    `row` counts from 1, as the file numbers its rows: a workbook as the sheet
    does, and a CSV or TSV file by its rows, leaving out blank lines at the
    top. None means the table has no column names, so its columns are named
    by position. It is saved with the dataset as `header` in canvas.json.
    """

    row: int | None

    def to_json(self) -> dict[str, object]:
        return {"none": True} if self.row is None else {"row": self.row}

    @classmethod
    def from_json(cls, raw: object) -> Header:
        return cls(header_row(raw))


def _row(header: Header | None) -> int | None:
    """The row the column names are read from: the first, unless the person chose."""
    return 1 if header is None else header.row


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
    # The header row the person chose, or None when the first row was taken as it is.
    header: Header | None = None

    @property
    def label(self) -> str:
        """The path, plus the sheet for a workbook."""
        return self.path if self.sheet is None else f"{self.path} / {self.sheet}"

    def to_json(self) -> dict[str, object]:
        card: dict[str, object] = {
            "key": self.key,
            "name": self.name,
            "path": self.path,
            "sheet": self.sheet,
            "format": self.format,
            "rowCount": self.row_count,
            "profiledRows": self.profiled_rows,
            "columns": [column.to_json() for column in self.columns],
        }
        if self.header is not None:
            card["header"] = self.header.to_json()
        return card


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


# Why a table the person was not asked about is held back. They are sent, so they never quote a row.
UNASKED = (
    "Its first row may be data rather than column names, and column names are sent. "
    "Run crosswalk in a terminal to say which row holds them, or that the file has none."
)
LEFT_OUT = (
    "It was left out in the terminal, since its first row may be data rather than column "
    "names. Run crosswalk again to say which row holds them, or that the file has none."
)


def _chosen_looks(row: int) -> str:
    return (
        f"Row {row}, chosen to hold its column names, now looks like data. Column names are "
        "sent, so run crosswalk in a terminal to choose again."
    )


type Preview = list[tuple[int, list[str]]]


@dataclass(frozen=True)
class Unsure:
    """A table whose header row only the person can settle: read once they say which row it is.

    Its first row, or the row chosen before, looks like data or may be data.
    `label` names it as a held-back table is named, `held` is what is listed
    when nobody can be asked, and `suspects`, the names that might be
    values, are shown on this machine only. `first_may_be_names` tells a
    first row that may be names from one that looks like data, and `noun`
    says whether the table is a file or one sheet of a workbook.
    """

    label: str
    suspects: list[str]
    held: NotRead
    first_may_be_names: bool
    noun: str
    _preview: Callable[[], Preview]
    _take: Callable[[Header], DatasetCard]

    def preview(self) -> Preview:
        """The first rows, numbered as the file numbers them. They are shown here only."""
        return self._preview()

    def take(self, header: Header) -> DatasetCard:
        """The card read with that header row. Raises HeaderLooksLikeData if it looks like data."""
        return self._take(header)

    def left_out(self) -> NotRead:
        """What is listed when the person leaves the table out."""
        return NotRead(self.label, HEADER, LEFT_OUT, self.held.local)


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


def scan(
    root: Path, files: list[Path], headers: Mapping[str, Header] | None = None
) -> Iterator[tuple[Path, list[Outcome]]]:
    """Read each file in turn. A file that cannot be read is reported, not fatal.

    `headers` holds the header rows chosen before, by dataset key.
    """
    for file in files:
        relative = file.relative_to(root).as_posix()
        try:
            yield file, read_cards(file, relative, headers)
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


def shown(suspects: list[str]) -> str:
    """The first few names that gave a table away, to be shown on this machine only."""
    return ", ".join(suspects[:3]) + (", ..." if len(suspects) > 3 else "")


def _held(path: str, held: HeaderLooksLikeData, header: Header | None = None) -> NotRead:
    row = _row(header)
    detail = str(held) if row is None or row == 1 else _chosen_looks(row)
    if not held.suspects:
        return NotRead(path, HEADER, detail)
    return NotRead(path, HEADER, detail, f"These names look like values: {shown(held.suspects)}.")


@dataclass(frozen=True)
class _Loaded:
    """A table as read with one header row: its first rows, and how many rows it has."""

    frame: pl.DataFrame
    rows: int
    # Cells of a workbook's header row stored as a date, a time, or true or false.
    typed: list[str]


def _taken(
    load: Callable[[Header | None], _Loaded],
    card: Callable[[_Loaded, Header | None], DatasetCard],
    header: Header | None,
    loaded: _Loaded | None = None,
) -> DatasetCard:
    """The card read with that header row, once its names are checked.

    Raises HeaderLooksLikeData when the names look like values. When the
    first row is taken as it is, it raises HeaderMayBeData when they may be
    values; a row the person chose is their word that it holds names. Names
    given by position are never values, so they are not checked.
    """
    loaded = loaded if loaded is not None else load(header)
    if _row(header) is not None:
        if loaded.typed:
            # A name is never a date or true or false, so a row holding one is data.
            raise HeaderLooksLikeData(loaded.typed)
        try:
            check_header(loaded.frame)
        except HeaderMayBeData:
            if header is None:
                raise
    return card(loaded, header)


def _table(
    label: str,
    load: Callable[[Header | None], _Loaded],
    card: Callable[[_Loaded, Header | None], DatasetCard],
    preview: Callable[[], Preview],
    header: Header | None,
    loaded: _Loaded | None = None,
    noun: str = "file",
) -> Outcome:
    """The table's card, or the table left for the person when its header row looks like data.

    `header` is the row chosen before, or None to take the first row.
    """

    def take(chosen: Header) -> DatasetCard:
        return _taken(load, card, chosen)

    try:
        return _taken(load, card, header, loaded)
    except HeaderLooksLikeData as held:
        held_back = _held(label, held, header)
        return Unsure(label, held.suspects, held_back, False, noun, preview, take)
    except HeaderMayBeData as unsure:
        local = f"These names may be values: {shown(unsure.suspects)}."
        held_back = NotRead(label, HEADER, UNASKED, local)
        return Unsure(label, unsure.suspects, held_back, True, noun, preview, take)


def read_cards(
    file: Path, relative: str, headers: Mapping[str, Header] | None = None
) -> list[Outcome]:
    """One card per table: one for a flat file, one per sheet for a workbook.

    A table whose header row looks like data, or may be data, is left for the
    person to settle in its card's place. `headers` holds the header rows
    chosen before, by dataset key.
    """
    headers = headers or {}
    kind = FORMATS[file.suffix.lower()]
    name = Path(relative).name
    if kind in ("xlsx", "xls"):
        return _read_workbook(file, relative, kind, headers)
    if kind in ("csv", "tsv"):
        separator = "\t" if kind == "tsv" else ","

        def load(header: Header | None) -> _Loaded:
            frame, rows = _read_delimited(file, separator, _row(header))
            return _Loaded(frame, rows, [])

        def card(loaded: _Loaded, header: Header | None) -> DatasetCard:
            return _card(relative, relative, name, None, kind, loaded.frame, loaded.rows, header)

        def preview() -> Preview:
            return _delimited_preview(file, separator)

        return [_table(relative, load, card, preview, headers.get(relative))]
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
    header: Header | None = None,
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
        header=header,
    )


def _read_delimited(file: Path, separator: str, header: int | None = 1) -> tuple[pl.DataFrame, int]:
    # Every cell is read as text, so an identifier keeps its leading zeros and
    # the profile decides the type instead of the reader guessing it.
    options = {
        "separator": separator,
        "infer_schema": False,
        "encoding": "utf8-lossy",
        "truncate_ragged_lines": True,
        # A file name is a name, even with brackets or a star in it.
        "glob": False,
        **delimited_options(header),
    }
    frame = pl.read_csv(file, n_rows=PROFILE_ROW_LIMIT, **options)
    if header is None:
        frame = named_by_position(frame)
    if frame.height < PROFILE_ROW_LIMIT:
        return frame, frame.height
    rows = pl.scan_csv(file, **options).select(pl.len()).collect().item()
    return frame, int(rows)


def _delimited_preview(file: Path, separator: str) -> Preview:
    """The first rows, numbered as a header row is counted, leaving out blank lines at the top."""
    rows: Preview = []
    with file.open(encoding="utf-8-sig", errors="replace", newline="") as handle:
        try:
            for cells in csv.reader(handle, delimiter=separator):
                if not rows and not cells:
                    continue
                rows.append((len(rows) + 1, cells))
                if len(rows) == PREVIEW_ROWS:
                    break
        except csv.Error:
            # A row the reader cannot take, such as one huge cell, ends what is shown.
            pass
    return rows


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


def _typed_header(reader: Any, sheet_name: str, header: int) -> list[str]:
    """The cells of a sheet's header row the workbook stores as a date, a time, or true or false.

    The reader would name such a column __UNNAMED__ and hide the cell, so the
    row is read again as it is, with no header. A number keeps its digits as
    the column's name, which the header check weighs as it does a CSV's.
    """
    # Past the first row, the row is counted as the sheet numbers it, from 0.
    where = {"skip_rows": header - 1} if header > 1 else {}
    row = reader.load_sheet(sheet_name, header_row=None, n_rows=1, **where).to_polars()
    if row.height == 0:
        return []
    return [
        str(row.get_column(name)[0])
        for name in row.columns
        if (row.get_column(name).dtype.is_temporal() or row.get_column(name).dtype == pl.Boolean)
        and row.get_column(name)[0] is not None
    ]


def _load_sheet(reader: Any, sheet_name: str, header: Header | None) -> _Loaded:
    row = _row(header)
    sheet = reader.load_sheet(sheet_name, n_rows=PROFILE_ROW_LIMIT, **sheet_options(row))
    frame = sheet.to_polars()
    if row is None:
        return _Loaded(named_by_position(frame), int(sheet.total_height), [])
    return _Loaded(frame, int(sheet.total_height), _typed_header(reader, sheet_name, row))


def _sheet_preview(reader: Any, sheet_name: str) -> Preview:
    """The sheet's first rows from its first used row, numbered as the sheet numbers them."""
    every = reader.load_sheet(sheet_name, header_row=None, skip_rows=0, n_rows=1)
    used = reader.load_sheet(sheet_name, header_row=None, n_rows=PREVIEW_ROWS, dtypes="string")
    above = int(every.total_height) - int(used.total_height)
    return [
        (above + index + 1, ["" if cell is None else str(cell) for cell in cells])
        for index, cells in enumerate(used.to_polars().rows())
    ]


def _read_workbook(
    file: Path, relative: str, kind: str, headers: Mapping[str, Header]
) -> list[Outcome]:
    import fastexcel

    reader = fastexcel.read_excel(file)
    tables: list[tuple[str, Header | None, _Loaded]] = []
    for sheet_name in reader.sheet_names:
        header = headers.get(f"{relative}#{sheet_name}")
        loaded = _load_sheet(reader, sheet_name, header)
        if loaded.frame.width == 0:
            continue
        tables.append((sheet_name, header, loaded))
    if not tables:
        return [NotRead(relative, UNREADABLE, "Every sheet in it is empty.")]
    file_name = Path(relative).name
    # A workbook with one table is known by its file name alone.
    single = len(tables) == 1
    outcomes: list[Outcome] = []
    for sheet_name, header, loaded in tables:

        def load(chosen: Header | None, sheet_name: str = sheet_name) -> _Loaded:
            return _load_sheet(reader, sheet_name, chosen)

        def card(found: _Loaded, chosen: Header | None, sheet_name: str = sheet_name):
            return _card(
                key=f"{relative}#{sheet_name}",
                path=relative,
                name=file_name if single else f"{file_name} / {sheet_name}",
                sheet=sheet_name,
                kind=kind,
                frame=found.frame,
                rows=found.rows,
                header=chosen,
            )

        def preview(sheet_name: str = sheet_name) -> Preview:
            return _sheet_preview(reader, sheet_name)

        path = relative if single else f"{relative} / {sheet_name}"
        noun = "file" if single else "sheet"
        outcomes.append(_table(path, load, card, preview, header, loaded, noun))
    return outcomes
