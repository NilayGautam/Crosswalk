"""Offline mode: the page the browser opens, served by this command alone.

The hosted server's job for one canvas, done in this process on 127.0.0.1:
the same twelve addresses the page calls (apps/web/src/lib/api.ts), answered
directly, with no sign-in, no hosted server and no AI provider. Nothing here
opens a connection of its own; the only listener is the page server's.

The session below is a port of the hosted one (apps/api/src/live.ts and
routes/sessions.ts, routes/runs.ts), kept the same on purpose: the canvas
the page edits is the canvas file in the data folder, saved by the same
`CanvasFolder.apply`, so a canvas made offline opens online and back. The
approval step's merge of the scan into the canvas (`send_scan`) is held to
the TypeScript one by packages/contract/fixtures/send-scan.json.

The page is protected three ways. Every request needs the cookie that a
one-time key in the first address turns into; every request needs this
server's own Host; and a change needs this server's own Origin, so a page
from another site cannot change a canvas.
"""

from __future__ import annotations

import contextlib
import hmac
import json
import mimetypes
import queue
import re
import secrets
import threading
import time
import uuid
from collections.abc import Callable, Mapping, Sequence
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Protocol
from urllib.parse import parse_qs, quote, unquote, urlsplit

from crosswalk_runtime.offline import offline_problems

from crosswalk_cli.workspace import card_of, plan_problem
from crosswalk_cli.workspace import now as stamp

HOST = "127.0.0.1"
PAGE = Path(__file__).with_name("page")
COOKIE = "crosswalk-offline"

NO_SESSION = (
    "This canvas is not open. Start crosswalk in its folder, in a terminal, to open it again."
)
NOT_SENT = "This canvas has not been named and sent yet."
STOPPING = (409, {"error": "crosswalk is stopping, so nothing more can be changed."})
ALREADY_SENT = "These datasets were already sent."
MEASURE_TIMED_OUT = (
    "The crosswalk command did not finish counting in time. Check its terminal, then try again."
)
EXAMPLES_TIMED_OUT = (
    "The crosswalk command did not finish drawing the examples in time. "
    "Check its terminal, then try again."
)
PAIRS_TIMED_OUT = (
    "The crosswalk command did not finish drawing the sample pairs in time. "
    "Check its terminal, then try again."
)
# How long a measure, examples or pairs may take, as the hosted server allows.
ASK_SECONDS = 120.0
# The most a request may carry, which a canvas's plan stays well under.
MOST_BODY = 20 * 1024 * 1024
HEARTBEAT_SECONDS = 20.0
CLOSE_GRACE_SECONDS = 1.0
CANVAS_NAME_MAX = 80
RUN_FOLDER = re.compile(r"^\d{4}-\d{2}-\d{2}-\d{6}(-\d+)?$")
EXAMPLE_KINDS = ("match", "no_match", "both", "audited")
EXAMPLES_MAX = 500
TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json",
    ".txt": "text/plain; charset=utf-8",
    ".svg": "image/svg+xml",
    ".woff2": "font/woff2",
}
FINISHED = frozenset({"estimated", "succeeded", "failed"})

type Reply = tuple[int, dict[str, Any]]


# The layout the contract gives cards (packages/contract/src/layout.ts).
CARD_WIDTH = 304
CARD_HEADER_HEIGHT = 68
CARD_ROW_HEIGHT = 30
CARD_FOOTER_HEIGHT = 10
CARD_MAX_VISIBLE_ROWS = 12
CARD_EMPTY_BODY_HEIGHT = 44
CARD_GAP = 48
GRID_COLUMNS = 4
SCAN_STEP = 24


def card_height(column_count: int) -> int:
    body = (
        CARD_EMPTY_BODY_HEIGHT
        if column_count == 0
        else min(column_count, CARD_MAX_VISIBLE_ROWS) * CARD_ROW_HEIGHT
    )
    return CARD_HEADER_HEIGHT + body + CARD_FOOTER_HEIGHT


def _overlaps(a: tuple[int, int, int, int], b: tuple[int, int, int, int]) -> bool:
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    return (
        ax < bx + bw + CARD_GAP
        and bx < ax + aw + CARD_GAP
        and ay < by + bh + CARD_GAP
        and by < ay + ah + CARD_GAP
    )


def place_cards(
    existing: Sequence[tuple[float, float, float, float]], heights: Sequence[int]
) -> list[tuple[int, int]]:
    """A spot for each new card that overlaps no card there is and no other new one."""
    taken = list(existing)
    spots: list[tuple[int, int]] = []
    for height in heights:
        y = 0
        while True:
            found = None
            for column in range(GRID_COLUMNS):
                x = column * (CARD_WIDTH + CARD_GAP)
                candidate = (x, y, CARD_WIDTH, height)
                if not any(_overlaps(candidate, rect) for rect in taken):  # type: ignore[arg-type]
                    found = candidate
                    break
            if found is not None:
                break
            y += SCAN_STEP
        taken.append(found)
        spots.append((found[0], found[1]))
    return spots


def send_scan(
    existing: Sequence[Mapping[str, Any]],
    cards: Sequence[Mapping[str, Any]],
    confidential_keys: set[str],
    now: str,
    new_id: Callable[[], str] = lambda: str(uuid.uuid4()),
) -> list[dict[str, Any]]:
    """A scan sent onto a canvas, as `sendScan` in apps/api/src/live.ts does it.

    A dataset the canvas has keeps its place and is brought up to date, a new
    one gets a free spot, and one the scan does not have stays as it is. Each
    card of the scan is confidential exactly when its key is in
    `confidential_keys`. A card whose content changed, or a new one, is
    stamped `now`, so an estimate made before it is out of date.
    """
    by_key = {card["key"]: card for card in cards}
    kept: list[dict[str, Any]] = []
    for dataset in existing:
        card = by_key.get(dataset["key"])
        if card is None:
            kept.append(dict(dataset))
            continue
        before = card_of(dataset)
        kept.append(
            {
                **card,
                "id": dataset["id"],
                "x": dataset["x"],
                "y": dataset["y"],
                "confidential": card["key"] in confidential_keys,
                "updatedAt": now if before != dict(card) else dataset["updatedAt"],
            }
        )
    known = {dataset["key"] for dataset in existing}
    fresh = [card for card in cards if card["key"] not in known]
    spots = place_cards(
        [
            (dataset["x"], dataset["y"], CARD_WIDTH, card_height(len(dataset["columns"])))
            for dataset in existing
        ],
        [card_height(len(card["columns"])) for card in fresh],
    )
    return [
        *kept,
        *(
            {
                **card,
                "id": new_id(),
                "x": spot[0],
                "y": spot[1],
                "confidential": card["key"] in confidential_keys,
                "updatedAt": now,
            }
            for card, spot in zip(fresh, spots, strict=True)
        ),
    ]


def same_canvas_name(a: str, b: str) -> bool:
    return a.strip().lower() == b.strip().lower()


def suggest_canvas_name(folder_name: str, taken: Sequence[str]) -> str:
    """The folder's own name, or that name with a number after it, whichever no canvas has."""
    base = folder_name.strip()[: CANVAS_NAME_MAX - 4].strip() or "Canvas"

    def free(name: str) -> bool:
        return not any(same_canvas_name(other, name) for other in taken)

    if free(base):
        return base
    number = 2
    while not free(f"{base} {number}"):
        number += 1
    return f"{base} {number}"


def canvas_name_problem(raw: object) -> tuple[str | None, str | None]:
    """The trimmed name and None, or None and the sentence that says what is wrong with it."""
    name = (raw if isinstance(raw, str) else "").strip()
    if not name:
        return None, "Give the canvas a name."
    if len(name) > CANVAS_NAME_MAX:
        return None, f"Keep the name under {CANVAS_NAME_MAX} characters."
    if any(ord(char) < 0x20 or ord(char) == 0x7F for char in name):
        return None, "The name holds a character that cannot be stored."
    return name, None


def proposed_count(plan: Mapping[str, Any]) -> int:
    """How many parts of the plan wait to be accepted or rejected; a plan with any cannot run."""
    cards = plan.get("cards") or []
    outputs = plan.get("outputs") or []
    parts: list[Any] = [
        *(card for card in cards if (card.get("origin") or {}).get("kind") != "dataset"),
        *(step for card in cards for step in card.get("steps") or []),
        *(plan.get("links") or []),
        *outputs,
        *(column for file in outputs for column in file.get("columns") or []),
        *(plan.get("marks") or []),
    ]
    return sum(1 for part in parts if part.get("status") == "proposed") + sum(
        1 for file in outputs if file.get("proposedFile") is not None
    )


def run_datasets(canvas: Mapping[str, Any]) -> list[dict[str, Any]]:
    """Where each of a canvas's datasets is, as the command reads them for a run or a measure."""
    return [
        {
            "datasetId": dataset["id"],
            "key": dataset["key"],
            "path": dataset["path"],
            "sheet": dataset["sheet"],
            "format": dataset["format"],
            "name": dataset["name"],
            "columns": dataset["columns"],
            **({"header": dataset["header"]} if "header" in dataset else {}),
            "confidential": dataset["confidential"],
        }
        for dataset in canvas["datasets"]
    ]


def stored_plan(canvas: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "plan": canvas["plan"],
        "revision": canvas["revision"],
        "updatedAt": canvas["updatedAt"],
    }


class Host(Protocol):
    """What the session needs from the command: saving, and the workers that read the files."""

    worker: Any
    measures: Any
    examples: Any
    pairs: Any

    def save(self, change: dict[str, Any]) -> dict[str, Any]: ...


class Session:
    """The canvas the page edits, held while the command runs.

    Every change goes to `host.save`, which writes canvas.json, and is taken
    here only once that has saved it. One lock keeps changes in the order they
    arrive, as the hosted server's queue does.
    """

    def __init__(self, session_id: str, body: Mapping[str, Any], host: Host) -> None:
        self.id = session_id
        self.host = host
        self.folder_name = str(body["folderName"])
        self.taken_names = list(body["takenNames"])
        canvas = body["canvas"]
        known = {dataset["key"] for dataset in canvas["datasets"]} if canvas else set()
        self.scan = {
            "datasets": list(body["datasets"]),
            "notRead": list(body["notRead"]),
            "changedKeys": [key for key in body["changedKeys"] if key in known],
            "missingKeys": [key for key in body["missingKeys"] if key in known],
        }
        self.canvas: dict[str, Any] | None = canvas
        self.incomplete_run: str | None = body["incompleteRun"]
        self.run: dict[str, Any] | None = None
        self.stage = "approve" if canvas is None or self._has_marks() else "canvas"
        self._lock = threading.RLock()
        self._stopping = False
        self._interrupted: str | None = None
        self._listeners: list[queue.Queue[str | None]] = []

    # What the page reads

    def new_keys(self) -> list[str]:
        known = {dataset["key"] for dataset in self.canvas["datasets"]} if self.canvas else set()
        return [card["key"] for card in self.scan["datasets"] if card["key"] not in known]

    def _has_marks(self) -> bool:
        return bool(self.new_keys() or self.scan["changedKeys"] or self.scan["missingKeys"])

    def view(self) -> dict[str, Any]:
        canvas = self.canvas
        return {
            "id": self.id,
            "folderName": self.folder_name,
            "connected": True,
            "stage": self.stage,
            "canvas": None
            if canvas is None
            else {
                "name": canvas["name"],
                "createdAt": canvas["createdAt"],
                "updatedAt": canvas["updatedAt"],
                "datasets": canvas["datasets"],
                "cardPositions": canvas["cardPositions"],
            },
            "scan": {**self.scan, "newKeys": self.new_keys()},
            "suggestedName": suggest_canvas_name(self.folder_name, self.taken_names),
            "takenNames": self.taken_names,
            "incompleteRun": self.incomplete_run,
        }

    # What tells the page that something changed

    def subscribe(self) -> queue.Queue[str | None]:
        events: queue.Queue[str | None] = queue.Queue()
        with self._lock:
            self._listeners.append(events)
        return events

    def unsubscribe(self, events: queue.Queue[str | None]) -> None:
        with self._lock, contextlib.suppress(ValueError):
            self._listeners.remove(events)

    def publish(self, event: str) -> None:
        for events in list(self._listeners):
            events.put(event)

    def refuse_new_work(self) -> None:
        """From now on every change is refused. One being saved finishes first, under the lock."""
        with self._lock:
            self._stopping = True
            run = self.run
            if self._interrupted is None and run is not None and run["state"] not in FINISHED:
                self._interrupted = run["id"]

    def interrupted_run(self) -> Reply:
        """The final record of the run active when new work was refused, or none.

        The worker may finish that run normally before the stop reaches it, so the record is
        its final state, not always an interruption.
        """
        with self._lock:
            run = self.run
            return 200, {"run": run if run is not None and run["id"] == self._interrupted else None}

    def has_listeners(self) -> bool:
        with self._lock:
            return bool(self._listeners)

    def close(self) -> None:
        """Sends every open tab the final run, then ends its stream.

        A change being saved finishes first.

        The record rides the stream itself: the page may be gone before a tab could ask for it.
        """
        self.refuse_new_work()
        with self._lock:
            for events in list(self._listeners):
                events.put("ended")
                events.put(None)

    # Changes

    def approve(self, body: Mapping[str, Any]) -> Reply:
        confidential = body.get("confidentialKeys")
        if not isinstance(confidential, list) or not all(isinstance(k, str) for k in confidential):
            return 400, {"error": "confidentialKeys: expected a list of keys."}
        with self._lock:
            if self._stopping:
                return STOPPING
            keys = {card["key"] for card in self.scan["datasets"]}
            marked = set(confidential)
            if marked - keys:
                return 400, {"error": "A dataset marked confidential is not in this scan."}
            name: str | None = None
            if self.canvas is None:
                name, problem = canvas_name_problem(body.get("name"))
                if problem is not None:
                    return 400, {"error": problem}
                if any(same_canvas_name(taken, name or "") for taken in self.taken_names):
                    return 409, {
                        "error": "Another canvas in this folder has that name. Choose another one."
                    }
            if self.stage != "approve":
                return 409, {"error": ALREADY_SENT}
            now = stamp()
            before = self.canvas
            if before is None:
                canvas = {
                    "schemaVersion": 2,
                    "name": name or self.folder_name,
                    "createdAt": now,
                    "updatedAt": now,
                    "datasets": send_scan([], self.scan["datasets"], marked, now),
                    "plan": {"version": 2, "cards": [], "links": [], "outputs": [], "marks": []},
                    "revision": 0,
                    "chat": [],
                    "templateRequests": [],
                    "cardPositions": {},
                }
                answer = self.host.save({"kind": "create", "canvas": canvas})
                if not answer["ok"]:
                    return _not_saved(answer, ALREADY_SENT)
                self.canvas = {**canvas, "updatedAt": answer["updatedAt"]}
            else:
                datasets = send_scan(before["datasets"], self.scan["datasets"], marked, now)
                answer = self.host.save({"kind": "datasets", "datasets": datasets})
                if not answer["ok"]:
                    return _not_saved(answer, ALREADY_SENT)
                self.canvas = {**before, "datasets": datasets, "updatedAt": answer["updatedAt"]}
            self.stage = "canvas"
        self.publish("session")
        return 200, {"ok": True}

    def plan(self) -> Reply:
        with self._lock:
            return (
                (409, {"error": NOT_SENT})
                if self.canvas is None
                else (
                    200,
                    stored_plan(self.canvas),
                )
            )

    def put_plan(self, body: Mapping[str, Any]) -> Reply:
        plan, revision = body.get("plan"), body.get("revision")
        if not isinstance(revision, int) or isinstance(revision, bool) or revision < 0:
            return 400, {"error": "plan: expected a plan and the revision it was made on."}
        if (problem := plan_problem(plan)) is not None:
            return 400, {"error": problem}
        with self._lock:
            if self._stopping:
                return STOPPING
            canvas = self.canvas
            if canvas is None:
                return 409, {"error": NOT_SENT}
            if canvas["revision"] != revision:
                return 409, {
                    "error": "The plan was changed somewhere else first.",
                    "current": stored_plan(canvas),
                }
            answer = self.host.save({"kind": "plan", "plan": plan, "revision": revision})
            if not answer["ok"]:
                if answer.get("stale"):
                    return 409, {
                        "error": "The plan was changed somewhere else first.",
                        "current": stored_plan(canvas),
                    }
                return 409, {"error": answer["error"]}
            self.canvas = {
                **canvas,
                "plan": plan,
                "revision": answer["revision"],
                "updatedAt": answer["updatedAt"],
            }
            stored = stored_plan(self.canvas)
        self.publish("plan")
        return 200, stored

    def move_card(self, card_id: str, body: Mapping[str, Any]) -> Reply:
        x, y = body.get("x"), body.get("y")
        if not all(
            isinstance(value, int | float)
            and not isinstance(value, bool)
            and -1_000_000 <= value <= 1_000_000
            for value in (x, y)
        ):
            return 400, {"error": "x: expected a position."}
        position = {"x": x, "y": y}
        with self._lock:
            if self._stopping:
                return STOPPING
            canvas = self.canvas
            is_dataset = canvas is not None and any(d["id"] == card_id for d in canvas["datasets"])
            is_derived = canvas is not None and any(
                card["id"] == card_id and card["origin"]["kind"] != "dataset"
                for card in canvas["plan"]["cards"]
            )
            if canvas is None or not (is_dataset or is_derived):
                return 404, {"error": "That card is not on this canvas."}
            answer = self.host.save({"kind": "move", "cardId": card_id, **position})
            if not answer["ok"]:
                return _not_saved(answer, "The canvas changed somewhere else first.")
            if is_dataset:
                self.canvas = {
                    **canvas,
                    "datasets": [
                        {**d, **position} if d["id"] == card_id else d for d in canvas["datasets"]
                    ],
                    "updatedAt": answer["updatedAt"],
                }
            else:
                self.canvas = {
                    **canvas,
                    "cardPositions": {**canvas["cardPositions"], card_id: position},
                    "updatedAt": answer["updatedAt"],
                }
        return 200, {"card": {"cardId": card_id, **position}}

    def remove_dataset(self, dataset_id: str) -> Reply:
        with self._lock:
            if self._stopping:
                return STOPPING
            canvas = self.canvas
            if canvas is None or not any(d["id"] == dataset_id for d in canvas["datasets"]):
                return 404, {"error": "That dataset is not on this canvas."}
            datasets = [d for d in canvas["datasets"] if d["id"] != dataset_id]
            answer = self.host.save({"kind": "datasets", "datasets": datasets})
            if not answer["ok"]:
                return _not_saved(answer, "The canvas changed somewhere else first.")
            self.canvas = {**canvas, "datasets": datasets, "updatedAt": answer["updatedAt"]}
        self.publish("session")
        return 200, {"ok": True}

    # Questions the command answers from the files

    def _ask(self, worker: Any, command: dict[str, Any], timed_out: str) -> Reply:
        answered = threading.Event()
        answers: list[dict[str, Any]] = []

        def answer(body: dict[str, Any]) -> None:
            answers.append(body)
            answered.set()

        # Admitting and handing over are one step under the lock, so stopping cannot fall between.
        with self._lock:
            if self._stopping:
                return STOPPING
            worker.submit(command, answer)
        if not answered.wait(ASK_SECONDS):
            return 504, {"error": timed_out}
        return 200, {"answer": answers[0]}

    def measure(self, body: Mapping[str, Any]) -> Reply:
        plan, request = body.get("plan"), {k: v for k, v in body.items() if k != "plan"}
        if not request:
            return 400, {"error": "plan: expected a plan and what to measure."}
        if (problem := plan_problem(plan)) is not None:
            return 400, {"error": problem}
        canvas = self.canvas
        if canvas is None or self.stage != "canvas":
            return 409, {"error": NOT_SENT}
        return self._ask(
            self.host.measures,
            {
                "type": "measure",
                "measureId": str(uuid.uuid4()),
                "plan": plan,
                "datasets": run_datasets(canvas),
                "request": request,
            },
            MEASURE_TIMED_OUT,
        )

    def examples(self, body: Mapping[str, Any]) -> Reply:
        run_folder, step_id = body.get("runFolder"), body.get("stepId")
        kind, number = body.get("kind"), body.get("count")
        if not (
            isinstance(run_folder, str)
            and RUN_FOLDER.fullmatch(run_folder)
            and isinstance(step_id, str)
            and 0 < len(step_id) <= 200
            and kind in EXAMPLE_KINDS
            and isinstance(number, int)
            and not isinstance(number, bool)
            and 1 <= number <= EXAMPLES_MAX
        ):
            return 400, {"error": "runFolder: expected a run, a step, a kind and a count."}
        if self.canvas is None or self.stage != "canvas":
            return 409, {"error": NOT_SENT}
        return self._ask(
            self.host.examples,
            {
                "type": "examples",
                "examplesId": str(uuid.uuid4()),
                "runFolder": run_folder,
                "stepId": step_id,
                "kind": kind,
                "count": number,
            },
            EXAMPLES_TIMED_OUT,
        )

    def pairs(self, body: Mapping[str, Any]) -> Reply:
        plan, request = body.get("plan"), {k: v for k, v in body.items() if k != "plan"}
        if not request:
            return 400, {"error": "plan: expected a plan and the pairing to draw."}
        if (problem := plan_problem(plan)) is not None:
            return 400, {"error": problem}
        canvas = self.canvas
        if canvas is None or self.stage != "canvas":
            return 409, {"error": NOT_SENT}
        return self._ask(
            self.host.pairs,
            {
                "type": "pairs",
                "pairsId": str(uuid.uuid4()),
                "plan": plan,
                "datasets": run_datasets(canvas),
                "request": request,
            },
            PAIRS_TIMED_OUT,
        )

    # Estimates and runs

    def start_run(self, body: Mapping[str, Any]) -> Reply:
        kind, plan, resume = body.get("kind"), body.get("plan"), body.get("resume")
        if kind not in ("estimate", "run"):
            return 400, {"error": "kind: expected an estimate or a run, and a plan."}
        if (problem := plan_problem(plan)) is not None:
            return 400, {"error": problem}
        if resume is not None and not (isinstance(resume, str) and RUN_FOLDER.fullmatch(resume)):
            return 400, {"error": "resume: expected a run's folder."}
        if kind != "run" and resume is not None:
            return 400, {"error": "Only a run can be resumed, not an estimate."}
        with self._lock:
            if self._stopping:
                return STOPPING
            canvas = self.canvas
            if canvas is None or self.stage != "canvas":
                return 409, {"error": "Send the datasets onto the canvas first."}
            if proposed_count(plan) > 0:
                return 409, {"error": "Accept or reject the dashed suggestions before running."}
            # The second lock behind the page, which never offers an AI step.
            problems = offline_problems(plan)
            if problems:
                return 409, {"error": " ".join(problems)}
            going = self.run
            if going is not None and going["state"] not in FINISHED:
                return 409, {
                    "error": "An estimate is still going. Wait for it to finish, then try again."
                    if going["kind"] == "estimate"
                    else "A run is still going. Wait for it to finish, then try again."
                }
            if resume is not None and self.incomplete_run != resume:
                return 409, {
                    "error": "That run can no longer be resumed. Press Run to carry out the plan "
                    "again."
                }
            now = stamp()
            run = {
                "id": str(uuid.uuid4()),
                "kind": kind,
                "state": "estimating" if kind == "estimate" else "running",
                "step": "Waiting for the folder",
                "progress": None,
                "result": None,
                "error": None,
                "plan": plan,
                "createdAt": now,
                "updatedAt": now,
            }
            self.run = run
            if kind == "run":
                self.incomplete_run = None
                self.publish("folder")
            command = {
                "type": kind,
                "runId": run["id"],
                "plan": plan,
                "datasets": run_datasets(canvas),
                **({"resume": resume} if kind == "run" else {}),
            }
            self.publish("runs")
            record = dict(run)
            self.host.worker.submit(command, self.report)
        return 201, {"run": record}

    def latest_run(self) -> Reply:
        with self._lock:
            return 200, {"run": self.run}

    def report(self, body: dict[str, Any]) -> None:
        """Takes what the worker says of a run, unless of another run or after the run's end."""
        with self._lock:
            run = self.run
            if run is None or run["id"] != body["runId"] or run["state"] in FINISHED:
                return
            self.run = {
                **run,
                "state": body["state"],
                "step": body["step"],
                "progress": body.get("progress"),
                "result": body["result"],
                "error": body["error"],
                "updatedAt": stamp(),
            }
        self.publish("runs")


def _not_saved(answer: Mapping[str, Any], stale: str) -> Reply:
    """The reply for a change the canvas file refused: `stale` if made on an older version."""
    return 409, {"error": stale if answer.get("stale") else answer["error"]}


def _json(body: Mapping[str, Any]) -> bytes:
    return json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


_API = re.compile(r"^/api/sessions/([^/]+)(/.*)?$")


class PageServer:
    """Serves the offline page and answers its addresses on 127.0.0.1, on a free port."""

    def __init__(self, session: Session, page: Path = PAGE) -> None:
        self.session = session
        self.page = page
        self._token = secrets.token_urlsafe(32)
        self._keys: set[str] = set()
        self._keys_lock = threading.Lock()
        server = self

        class Handler(_Handler):
            owner = server

        self._http = ThreadingHTTPServer((HOST, 0), Handler)
        self._http.daemon_threads = True
        self.port = int(self._http.server_address[1])
        self._thread: threading.Thread | None = None

    @property
    def cookie_name(self) -> str:
        # Cookies are shared by every port of 127.0.0.1, so each page server keeps its own name,
        # and a second canvas opened in the same browser does not replace the first one's.
        return f"{COOKIE}-{self.port}"

    @property
    def address(self) -> str:
        return f"http://{HOST}:{self.port}/"

    def entry_url(self) -> str:
        """An address that opens the canvas once: its key becomes the tab's cookie and is spent."""
        key = secrets.token_urlsafe(24)
        with self._keys_lock:
            self._keys.add(key)
        return f"{self.address}?key={quote(key)}"

    def spend(self, key: str) -> bool:
        """Whether `key` is one this server gave out and had not spent. It cannot be spent twice."""
        with self._keys_lock:
            for known in self._keys:
                if hmac.compare_digest(known, key):
                    self._keys.discard(known)
                    return True
        return False

    def has_cookie(self, header: str | None) -> bool:
        for part in (header or "").split(";"):
            name, _, value = part.strip().partition("=")
            if name == self.cookie_name and hmac.compare_digest(value, self._token):
                return True
        return False

    def start(self) -> None:
        self._thread = threading.Thread(
            target=self._http.serve_forever, name="crosswalk-page", daemon=True
        )
        self._thread.start()

    def stop(self) -> None:
        self.session.close()
        # Each stream writes the final run and ends; a tab that has not taken it in the window goes.
        deadline = time.monotonic() + CLOSE_GRACE_SECONDS
        while self.session.has_listeners() and time.monotonic() < deadline:
            time.sleep(0.02)
        if self._thread is not None and self._thread.ident is not None:
            # shutdown() waits for a serving loop, which a thread never started never ran.
            self._http.shutdown()
            self._thread.join(2.0)
        self._http.server_close()

    def set_cookie(self) -> str:
        return f"{self.cookie_name}={self._token}; Path=/; HttpOnly; SameSite=Strict"


class _Handler(BaseHTTPRequestHandler):
    owner: PageServer
    server_version = "crosswalk"
    sys_version = ""

    def log_message(self, format: str, *args: object) -> None:
        # Nothing is logged: an address may carry a one-time key, and the terminal is the person's.
        return

    # The three checks every request passes

    def _own_hosts(self) -> set[str]:
        return {f"{HOST}:{self.owner.port}", f"localhost:{self.owner.port}"}

    def _own_origins(self) -> set[str]:
        return {f"http://{host}" for host in self._own_hosts()}

    def _refuse(self, sentence: str = "This page is not open to you.") -> None:
        self._send(403, _json({"error": sentence}), "application/json")

    def _allowed(self, *, change: bool) -> bool:
        if self.headers.get("Host") not in self._own_hosts():
            self._refuse("This is not this page's own address.")
            return False
        if change and self.headers.get("Origin") not in self._own_origins():
            self._refuse("A change has to be made from the canvas's own page.")
            return False
        if not self.owner.has_cookie(self.headers.get("Cookie")):
            self._refuse("Open the canvas from the terminal, with its address or by pressing o.")
            return False
        return True

    # Answers

    def _send(
        self,
        status: int,
        body: bytes,
        content_type: str,
        extra: Mapping[str, str] | None = None,
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options", "DENY")
        for name, value in (extra or {}).items():
            self.send_header(name, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _reply(self, reply: Reply) -> None:
        self._send(reply[0], _json(reply[1]), "application/json")

    def _body(self) -> dict[str, Any] | None:
        """The JSON object the request carries, or None after answering that it is not one."""
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = -1
        if not 0 <= length <= MOST_BODY:
            self._reply((400, {"error": "The request is too large or has no size."}))
            return None
        try:
            body = json.loads(self.rfile.read(length) or b"{}")
        except ValueError:
            body = None
        if not isinstance(body, dict):
            self._reply((400, {"error": "The request is not a JSON object."}))
            return None
        return body

    def do_GET(self) -> None:
        self._handle("GET")

    def do_HEAD(self) -> None:
        self._handle("HEAD")

    def do_POST(self) -> None:
        self._handle("POST")

    def do_PUT(self) -> None:
        self._handle("PUT")

    def do_PATCH(self) -> None:
        self._handle("PATCH")

    def do_DELETE(self) -> None:
        self._handle("DELETE")

    def _handle(self, method: str) -> None:
        parts = urlsplit(self.path)
        change = method not in ("GET", "HEAD")
        if (
            method == "GET"
            and parts.path == "/"
            and "key" in parse_qs(parts.query)
            and self.headers.get("Host") in self._own_hosts()
        ):
            self._enter(parse_qs(parts.query)["key"][0])
            return
        if not self._allowed(change=change):
            return
        api = _API.match(parts.path)
        if api is not None:
            self._api(method, unquote(api.group(1)), api.group(2) or "")
        elif parts.path.startswith("/api/") or change:
            self._reply((404, {"error": "Not found."}))
        else:
            self._page(parts.path)

    def _enter(self, key: str) -> None:
        """Turns a one-time key into the tab's cookie and sends the tab to the canvas."""
        if not self.owner.spend(key):
            self._refuse("That address was used already. Press o in the terminal for a new one.")
            return
        where = f"/canvas/?session={quote(self.owner.session.id)}"
        self.send_response(HTTPStatus.FOUND)
        self.send_header("Location", where)
        self.send_header("Set-Cookie", self.owner.set_cookie())
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _page(self, path: str) -> None:
        root = self.owner.page.resolve()
        wanted = (root / unquote(path).lstrip("/")).resolve()
        try:
            wanted.relative_to(root)
            if wanted.is_dir():
                wanted = wanted / "index.html"
            body = wanted.read_bytes()
        except (ValueError, OSError):
            missing = root / "404.html"
            self._send(
                404,
                missing.read_bytes() if missing.is_file() else b"Not found.",
                "text/html; charset=utf-8",
            )
            return
        kind = TYPES.get(wanted.suffix) or mimetypes.guess_type(wanted.name)[0]
        self._send(200, body, kind or "application/octet-stream")

    def _api(self, method: str, session_id: str, rest: str) -> None:
        session = self.owner.session
        if session_id != session.id:
            self._reply((404, {"error": NO_SESSION}))
            return
        if rest == "/events" and method == "GET":
            self._events()
            return
        reply = self._route(session, method, rest)
        if reply is not None:
            self._reply(reply)

    def _route(self, session: Session, method: str, rest: str) -> Reply | None:
        if method == "GET":
            if rest == "":
                return 200, session.view()
            if rest == "/plan":
                return session.plan()
            if rest == "/runs/latest":
                return session.latest_run()
            return 404, {"error": "Not found."}
        card = re.fullmatch(r"/cards/([^/]+)", rest)
        dataset = re.fullmatch(r"/datasets/([^/]+)", rest)
        if method == "DELETE":
            return (
                session.remove_dataset(unquote(dataset.group(1)))
                if dataset
                else (404, {"error": "Not found."})
            )
        routes: dict[tuple[str, str], Callable[[dict[str, Any]], Reply]] = {
            ("POST", "/approve"): session.approve,
            ("PUT", "/plan"): session.put_plan,
            ("POST", "/measure"): session.measure,
            ("POST", "/examples"): session.examples,
            ("POST", "/pairs"): session.pairs,
            ("POST", "/runs"): session.start_run,
        }
        handler = routes.get((method, rest))
        if handler is None and not (method == "PATCH" and card):
            return 404, {"error": "Not found."}
        body = self._body()
        if body is None:
            return None
        if handler is not None:
            return handler(body)
        assert card is not None
        return session.move_card(unquote(card.group(1)), body)

    def _events(self) -> None:
        """One long-lived response per open tab.

        Events carry no data, only what to read again, except `ended`: the final record of
        the run that was active when stopping began, or none, sent because nothing will be left
        to read it from.
        """
        session = self.owner.session
        events = session.subscribe()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache, no-transform")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        try:
            self.wfile.write(b"event: ready\ndata: \n\n")
            self.wfile.flush()
            while True:
                try:
                    event = events.get(timeout=HEARTBEAT_SECONDS)
                except queue.Empty:
                    event = "ping"
                if event is None:
                    return
                data = json.dumps(session.interrupted_run()[1]) if event == "ended" else ""
                self.wfile.write(f"event: {event}\ndata: {data}\n\n".encode())
                self.wfile.flush()
        except OSError:
            return
        finally:
            session.unsubscribe(events)
            self.close_connection = True
