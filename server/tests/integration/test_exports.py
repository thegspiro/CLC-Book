"""PDFs of the book through HTTP, made by the worker's own loop, against a real database."""

import errno
import io
import os
import re
import struct
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import unquote
from zoneinfo import ZoneInfo

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pypdf import PdfReader
from sqlalchemy import Engine, select, text, update
from sqlalchemy.orm import Session

from clcbook.app import create_app
from clcbook.auth.guard import COOKIE
from clcbook.config import Settings
from clcbook.exports import files, pictures, typesetting, worker
from clcbook.exports.worker import HANDLERS
from clcbook.models import Export, Job, JobState, Piece, Role
from clcbook.writing.document import EMPTY, count_words
from tests.integration.conftest import wait_for_lock_waits
from tests.integration.test_outline import Json, Writer, everything, item
from tests.integration.test_restore_guards import wait_until
from tests.integration.test_worker import Worker
from tests.pdfs import fonts, page_texts, squash
from tests.unit.test_book import NEEDED, SOURCE
from tests.unit.test_document import A, doc, footnote, h, p, private, stop
from tests.unit.test_document import text as words_of

FAILS = [sys.executable, "-c", "raise SystemExit(1)"]
STATUS = {
    "not_found": 404,
    "file_gone": 404,
    "not_allowed": 403,
    "invalid_request": 422,
    "bad_title": 422,
    "busy": 503,
}


@pytest.fixture
def settings(settings: Settings, tmp_path: Path) -> Settings:
    data = tmp_path / "data"
    data.mkdir()
    return settings.model_copy(update={"data_dir": data})


@pytest.fixture
def app(db: Session, settings: Settings) -> Iterator[FastAPI]:
    app = create_app(settings)
    yield app
    app.state.engine.dispose()


class Maker(Writer):
    """Someone signed in, who makes PDFs."""

    def call(self, method: str, path: str = "", body: Any = None, status: int = 200) -> Any:
        answer = self.http.request(method, f"/api/exports{path}", json=body)
        assert answer.status_code == status, (answer.status_code, answer.text[:200])
        return answer.json() if answer.content else None

    def refuse(self, code: str, method: str, path: str = "", body: Any = None) -> None:
        assert self.call(method, path, body, STATUS.get(code, 409)) == {"error": code}

    def order(self, *piece_ids: int) -> int:
        """Asks for a PDF, of the whole book if no pieces are named."""
        body = {"layout": "draft", "piece_ids": list(piece_ids) or None}
        return int(self.call("POST", "", body, 201)["id"])

    def listed(self) -> dict[int, Json]:
        return {entry["id"]: entry for entry in self.call("GET")["exports"]}

    def pdf(self, export_id: int) -> PdfReader:
        answer = self.http.get(f"/api/exports/{export_id}/file")
        assert answer.status_code == 200, answer.text
        assert answer.headers["content-type"] == "application/pdf"
        return PdfReader(io.BytesIO(answer.content))

    def file_name(self, export_id: int) -> str:
        header = self.http.get(f"/api/exports/{export_id}/file").headers["content-disposition"]
        found = re.fullmatch(r"attachment; filename\*=utf-8''(\S+)", header)
        assert found, header
        return unquote(found.group(1))

    def look(self, **changes: str) -> Json:
        now = self.call("GET", "/layout")
        del now["looks"], now["page_sizes"]
        found: Json = self.call("PUT", "/layout", now | changes)
        return found

    def put_text(self, piece_id: int, text_: Json) -> None:
        """Without check(), which does not know the footnotes yet."""
        self.db.rollback()
        piece = self.db.get_one(Piece, piece_id)
        piece.text, piece.words = text_, count_words(text_)
        piece.revision += 1
        self.db.commit()


@pytest.fixture
def admin(app: FastAPI, db: Session) -> Maker:
    return Maker(app, db, Role.ADMIN)


@pytest.fixture
def helper(app: FastAPI, db: Session) -> Maker:
    return Maker(app, db, Role.CONTRIBUTOR)


Work = Callable[[], Worker]


@pytest.fixture
def start_worker(
    settings: Settings, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Work]:
    monkeypatch.setattr(worker, "LOOK_SECONDS", 0.1)
    begun: list[Worker] = []

    def start() -> Worker:
        begun.append(Worker(settings, HANDLERS, tmp_path / "alive"))
        return begun[-1]

    yield start
    for one in begun:
        one.end()


Make = Callable[[], None]


@pytest.fixture
def make_all(db: Session, start_worker: Work) -> Make:
    """Runs the worker until nothing is left to do."""

    def unfinished() -> int:
        db.rollback()
        states = (JobState.WAITING, JobState.RUNNING)
        return len(db.scalars(select(Job.id).where(Job.state.in_(states))).all())

    def make() -> None:
        working = start_worker()
        wait_until(lambda: unfinished() == 0)
        working.end()

    return make


def stored(settings: Settings) -> list[str]:
    """Every file under DATA_DIR, but for the note that comes with the first PDF and stays."""
    data = settings.data_dir
    found = {str(path.relative_to(data)) for path in data.rglob("*") if path.is_file()}
    return sorted(found - {f"exports/{files.NOTE}"})


def words_in(pdf: PdfReader, *names: str) -> list[str]:
    """Those of these words that are printed, in the order in which they first are."""
    printed = squash("".join(page_texts(pdf)))
    return sorted((name for name in names if name in printed), key=printed.index)


# --- what is in a draft


@pytest.fixture
def pieces(admin: Maker) -> dict[str, int]:
    """One piece in each place there is. Each holds a word of its own."""
    part = admin.add("Partone", kind="part")
    found = {
        "back": admin.chapter("Backpage", p("wordback"), kind="page", place="back"),
        "first": admin.chapter("Firsttitle", p("wordfirst")),
        "second": admin.chapter("Secondtitle", p("wordsecond"), part_id=part),
        "loose": admin.chapter("Loosetitle", p("wordloose"), place="loose"),
        "aside": admin.chapter("Asidetitle", p("wordaside"), place="aside"),
        "trash": admin.chapter("Trashtitle", p("wordtrash")),
        "front": admin.chapter("Frontpage", p("wordfront"), kind="page", place="front"),
    }
    admin.ask("POST", "/trash", {"item": item(found["trash"])})
    return found | {"part": part}


ALL = [f"word{name}" for name in ("front", "first", "second", "back", "loose", "aside", "trash")]


def test_a_draft_of_the_whole_book(admin: Maker, pieces: dict[str, int], make_all: Make) -> None:
    admin.look(title="The Whole Book", author="A. Writer")
    export_id = admin.order()
    waiting = admin.listed()[export_id]
    assert (waiting["state"], waiting["pages"], waiting["bytes"]) == ("waiting", None, None)
    make_all()
    pdf = admin.pdf(export_id)
    # The part was made first, so its chapter is the first of the book.
    assert words_in(pdf, *ALL) == ["wordfront", "wordsecond", "wordfirst", "wordback"]
    pages = page_texts(pdf)
    assert "The Whole Book" in pages[0] and "A. Writer" in pages[0]
    assert "Contents" in pages[1] and "Secondtitle" in pages[1]
    assert words_in(pdf, "Partone", "Loosetitle", "Asidetitle", "Trashtitle") == ["Partone"]
    made = admin.listed()[export_id]
    size = len(admin.http.get(f"/api/exports/{export_id}/file").content)
    assert made == {
        "id": export_id,
        "layout": "draft",
        "state": "done",
        "error": None,
        "created_at": waiting["created_at"],
        "by": "Test admin",
        "title": "The Whole Book",
        "pieces": None,
        "pages": len(pdf.pages),
        "bytes": size,
        "notices": [],
        "may_delete": True,
    }


def test_a_draft_of_some_pieces(admin: Maker, pieces: dict[str, int], make_all: Make) -> None:
    admin.look(title="The Whole Book")
    some = [pieces[name] for name in ("aside", "loose", "first", "front")]
    export_id = admin.order(*some)
    alone = admin.order(pieces["loose"])
    # A new name for a piece does not change what the list says was asked for.
    admin.ask("PATCH", "/items", {"item": item(pieces["loose"]), "title": "Renamed"})
    make_all()
    pdf = admin.pdf(export_id)
    assert words_in(pdf, *ALL) == ["wordfront", "wordfirst", "wordloose", "wordaside"]
    pages = page_texts(pdf)
    assert len(pages) == 4  # no title page, no contents, no page of a part
    assert "CHAPTER2" in squash(pages[1])  # its number in the whole book
    assert admin.listed()[export_id]["pieces"] == [
        {"id": pieces["front"], "title": "Frontpage"},
        {"id": pieces["first"], "title": "Firsttitle"},
        {"id": pieces["loose"], "title": "Loosetitle"},
        {"id": pieces["aside"], "title": "Asidetitle"},
    ]
    assert words_in(admin.pdf(alone), *ALL) == ["wordloose"]


def test_nothing_private_is_printed(admin: Maker, make_all: Make) -> None:
    piece_id = admin.add("One")
    admin.ask("PATCH", "/items", {"item": item(piece_id), "note": "SECRETNOTE"})
    marked = words_of("marked", private("comeBack", note="SECRETMARK"))
    text_ = doc(
        h(1, A, "Section", note="SECRETPLAN"),
        p("before ", marked, stop("s" * 12, "SECRETSTOP"), footnote("notewords"), NEEDED),
    )
    admin.put_text(piece_id, text_)
    export_id = admin.order()
    make_all()
    printed = squash("".join(page_texts(admin.pdf(export_id))))
    assert "beforemarked" in printed and "notewords" in printed and "[sourceneeded]" in printed
    assert "SECRET" not in printed and "newsletter" not in printed


def test_a_book_with_nothing_in_it(admin: Maker, make_all: Make) -> None:
    empty = admin.order()
    make_all()
    admin.add("Emptypart", kind="part")
    admin.add("Onlyatitle")
    almost = admin.order()
    make_all()
    assert len(admin.pdf(empty).pages) == 2
    assert words_in(admin.pdf(almost), "Emptypart", "Onlyatitle") == ["Emptypart", "Onlyatitle"]


def test_a_source_and_a_piece_that_is_gone_say_so(admin: Maker, make_all: Make) -> None:
    cites, gone = admin.add("Cites"), admin.add("Gone")
    admin.put_text(cites, doc(p("a", footnote(SOURCE))))
    first, second = admin.order(cites), admin.order(gone)
    admin.ask("POST", "/trash", {"item": item(gone)})
    make_all()
    listed = admin.listed()
    assert (listed[first]["state"], listed[first]["error"]) == ("failed", "needs_sources")
    assert (listed[second]["state"], listed[second]["error"]) == ("failed", "pieces_gone")
    admin.refuse("not_found", "GET", f"/{first}/file")


@pytest.mark.parametrize("zone", ["Etc/GMT+12", "Pacific/Kiritimati"])
def test_the_date_is_the_day_where_the_owner_is(
    admin: Maker, make_all: Make, monkeypatch: pytest.MonkeyPatch, zone: str
) -> None:
    with monkeypatch.context() as patch:
        patch.setenv("TZ", zone)
        time.tzset()
        try:
            before = datetime.now(ZoneInfo(zone))
            export_id = admin.order()
            make_all()
            text_, name = page_texts(admin.pdf(export_id))[0], admin.file_name(export_id)
            after = datetime.now(ZoneInfo(zone))
        finally:
            patch.undo()
            time.tzset()
    days = [before, after]
    assert any(f"Draft of {day:%B} {day.day}, {day.year}" in text_ for day in days)
    assert name in [f"Book, editing draft, {day:%Y-%m-%d}.pdf" for day in days]


# --- who may, and what is accepted


def test_who_may(app: FastAPI, db: Session, admin: Maker, helper: Maker, make_all: Make) -> None:
    reviewer = Maker(app, db, Role.REVIEWER)
    layout = {"look": "open", "page_size": "6x9", "title": "", "subtitle": "", "author": ""}
    order = {"layout": "draft", "piece_ids": None}
    export_id = admin.order()
    make_all()
    for method, path, body in (
        ("GET", "", None),
        ("POST", "", order),
        ("POST", "/checks", {"piece_ids": None}),
        ("GET", f"/{export_id}/file", None),
        ("DELETE", f"/{export_id}", None),
        ("GET", "/layout", None),
        ("PUT", "/layout", layout),
        ("GET", "/pages/open/6x9/1", None),
    ):
        reviewer.refuse("not_allowed", method, path, body)
        nobody = TestClient(app, base_url=admin.http.base_url, headers=admin.http.headers)
        assert nobody.cookies.get(COOKIE) is None
        assert nobody.request(method, f"/api/exports{path}", json=body).status_code == 401
    helper.refuse("not_allowed", "PUT", "/layout", layout)
    # A contributor sees everyone's, and deletes their own.
    own = helper.order()
    assert {key: entry["may_delete"] for key, entry in helper.listed().items()} == {
        own: True,
        export_id: False,
    }
    assert [entry["may_delete"] for entry in admin.listed().values()] == [True, True]
    helper.pdf(export_id)
    helper.refuse("not_allowed", "DELETE", f"/{export_id}")
    helper.call("DELETE", f"/{own}", status=204)
    assert list(admin.listed()) == [export_id]


def test_what_cannot_be_asked_for(admin: Maker, pieces: dict[str, int]) -> None:
    first, second = pieces["first"], pieces["second"]
    admin.move(second, piece_id=first)  # it is hidden now
    assert "joined" in (everything(admin.db)[second].came_from or {})
    for ids in ([pieces["trash"]], [second], [pieces["part"]], [first, first], [first, 10**9]):
        admin.refuse("not_found", "POST", "", {"layout": "draft", "piece_ids": ids})
        admin.refuse("not_found", "POST", "/checks", {"piece_ids": ids})
    wrong: list[Any] = [[], ["1"], [0], [1.0], [True], [2**63], 1, "all"]
    for bad in wrong:
        admin.refuse("invalid_request", "POST", "", {"layout": "draft", "piece_ids": bad})
        admin.refuse("invalid_request", "POST", "/checks", {"piece_ids": bad})
    for body in (
        {},
        {"layout": "draft"},
        {"piece_ids": None},
        {"layout": "print", "piece_ids": None},
        {"layout": "draft", "piece_ids": None, "more": 1},
    ):
        admin.refuse("invalid_request", "POST", "", body)
    assert admin.listed() == {}
    for path in ("/99/file", f"/{2**63 - 1}/file"):
        admin.refuse("not_found", "GET", path)
    admin.refuse("not_found", "DELETE", "/99")
    admin.refuse("invalid_request", "DELETE", "/0")


# --- how many, and whether anyone makes them


def test_ten_may_wait(admin: Maker, helper: Maker, db: Session) -> None:
    ids = [admin.order() for _ in range(10)]
    helper.refuse("too_many_exports", "POST", "", {"layout": "draft", "piece_ids": None})
    assert list(admin.listed()) == ids[::-1]  # the newest first
    db.execute(update(Job).where(Job.id == 1).values(state=JobState.FAILED))
    db.commit()
    helper.order()


def test_two_at_once_cannot_both_be_the_tenth(
    admin: Maker, helper: Maker, engine: Engine, root_engine: Engine
) -> None:
    for _ in range(9):
        admin.order()
    body = {"layout": "draft", "piece_ids": None}

    def ask(who: Maker) -> int:
        answer = who.http.post("/api/exports", json=body)
        return int(answer.status_code)

    with ThreadPoolExecutor(2) as pool:
        with engine.connect() as holder:
            holder.execute(text("SELECT version_num FROM alembic_version FOR UPDATE")).all()
            answers = [pool.submit(ask, who) for who in (admin, helper)]
            wait_for_lock_waits(root_engine, 2)
            holder.rollback()
        assert sorted(answer.result(timeout=30) for answer in answers) == [201, 409]
    assert len(admin.listed()) == 10


def test_stalled(admin: Maker, db: Session) -> None:
    def stalled(**values: Any) -> bool:
        if values:
            db.execute(update(Job).where(Job.id == first).values(**values))
            db.commit()
        found: bool = admin.call("GET")["stalled"]
        return found

    now = datetime.now(UTC)
    assert not admin.call("GET")["stalled"]
    first = admin.order()
    assert not stalled()
    assert not stalled(created_at=now - timedelta(seconds=50))
    assert stalled(created_at=now - timedelta(seconds=61))
    assert not stalled(state=JobState.RUNNING, seen_at=now - timedelta(seconds=100))
    assert stalled(seen_at=now - timedelta(seconds=121))
    assert not stalled(state=JobState.DONE)
    assert not stalled(state=JobState.FAILED)


# --- the files


def test_equal_pdfs_share_a_file(admin: Maker, make_all: Make, settings: Settings) -> None:
    admin.chapter("One", p("same"))
    first, second = admin.order(), admin.order()
    make_all()
    (path,) = stored(settings)
    assert re.fullmatch(r"exports/[0-9a-f]{64}\.pdf", path)
    admin.call("DELETE", f"/{first}", status=204)
    assert stored(settings) == [path]
    admin.pdf(second)
    admin.call("DELETE", f"/{second}", status=204)
    assert stored(settings) == [] and admin.listed() == {}
    # So that the folder is not taken for a drive that is not mounted.
    assert (settings.data_dir / "exports" / files.NOTE).is_file()
    admin.db.rollback()
    assert admin.db.scalars(select(Job.id)).all() == []


def test_a_file_that_is_gone(admin: Maker, make_all: Make, settings: Settings) -> None:
    export_id = admin.order()
    make_all()
    (settings.data_dir / stored(settings)[0]).unlink()
    admin.refuse("file_gone", "GET", f"/{export_id}/file")
    admin.call("DELETE", f"/{export_id}", status=204)


def test_one_deleted_while_it_is_made_leaves_nothing(
    admin: Maker, make_all: Make, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    export_id = admin.order()
    after: list[Any] = []

    def result(*given: Any) -> typesetting.Typeset:
        made = typesetting_result(*given)
        admin.call("DELETE", f"/{export_id}", status=204)
        after.append(made)
        return made

    typesetting_result = typesetting.result
    monkeypatch.setattr(typesetting, "result", result)
    make_all()
    assert len(after) == 1
    assert admin.listed() == {} and stored(settings) == []


def test_an_equal_file_is_not_deleted_while_another_export_takes_it(
    admin: Maker,
    make_all: Make,
    settings: Settings,
    root_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    first = admin.order()
    make_all()
    second = admin.order()
    put = files.Incoming.put
    with ThreadPoolExecutor(1) as pool:

        def put_while_deleting(self: files.Incoming) -> None:
            pool.submit(admin.http.delete, f"/api/exports/{first}")
            wait_for_lock_waits(root_engine, 1)
            put(self)

        monkeypatch.setattr(files.Incoming, "put", put_while_deleting)
        make_all()
    assert list(admin.listed()) == [second]
    assert len(stored(settings)) == 1
    admin.pdf(second)


@pytest.mark.parametrize("where", ["copying", "naming"])
@pytest.mark.parametrize("number", [errno.ENOSPC, errno.EDQUOT])
def test_no_room(
    admin: Maker,
    make_all: Make,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
    where: str,
    number: int,
) -> None:
    export_id = admin.order()

    def full(*_: Any) -> None:
        raise OSError(number, "full")

    with monkeypatch.context() as patch:
        if where == "copying":
            patch.setattr(os, "fsync", full)
        else:
            patch.setattr(files.Incoming, "put", full)
        make_all()
    entry = admin.listed()[export_id]
    assert (entry["state"], entry["error"], entry["pages"]) == ("failed", "no_room", None)
    assert stored(settings) == []
    admin.order()
    make_all()
    assert len(stored(settings)) == 1


def test_what_a_worker_left_behind_is_cleared(
    admin: Maker, make_all: Make, settings: Settings
) -> None:
    partial = settings.data_dir / "exports" / ".clcbook-partial"
    partial.mkdir(parents=True)
    for name, age in (("old.pdf", 3600), ("new.pdf", 0)):
        (partial / name).write_bytes(b"x")
        os.utime(partial / name, (time.time() - age,) * 2)
    admin.order()
    make_all()
    left = [path.name for path in partial.iterdir()]
    assert left == ["new.pdf"]  # another worker may be writing it


def test_a_worker_that_stops_in_the_middle_leaves_it_to_the_next(
    admin: Maker,
    db: Session,
    start_worker: Work,
    make_all: Make,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    export_id = admin.order()
    begun = threading.Event()
    with monkeypatch.context() as patch:

        def slow(*_: Any) -> Any:
            begun.set()
            return subprocess.Popen(["sleep", "60"])

        patch.setattr(typesetting, "start", slow)
        working = start_worker()
        assert begun.wait(20)
        working.end()
    assert admin.listed()[export_id]["state"] == "waiting"
    make_all()
    admin.pdf(export_id)


@pytest.mark.parametrize(
    ("title", "name"),
    [
        ("", "Book"),
        ("???", "Book"),
        ("A Plain Title", "A Plain Title"),
        ('Faith/Works: "Why?"', "Faith Works Why"),
        ("back\\slash <a> | b*", "back slash a b"),
        ("ספר הנהר", "ספר הנהר"),
        ("One\r\nSet-Cookie: x=1", "One Set-Cookie x=1"),
        ("evil\u202efdp", "evilfdp"),
        ("...hidden", "hidden"),
        ("50% café's, 1st; ed.", "50% café's, 1st; ed."),
        ("漢" * 300, "漢" * 74),
    ],
)
def test_the_name_of_the_download(
    admin: Maker, make_all: Make, db: Session, title: str, name: str
) -> None:
    export_id = admin.order()
    make_all()
    db.execute(update(Export).values(title=title))
    db.commit()
    end = re.fullmatch(r"(.*)(, editing draft, \d{4}-\d\d-\d\d\.pdf)", admin.file_name(export_id))
    assert end is not None and end.group(1) == name
    assert len(admin.file_name(export_id).encode()) <= 255


def test_the_log_has_nothing_of_the_book(
    admin: Maker, make_all: Make, caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    caplog.set_level(0)
    admin.look(title="SECRETTITLE")
    admin.chapter("SECRETNAME", p("SECRETWORDS"))
    done = admin.order()
    make_all()
    admin.file_name(done)

    def broken(*_: Any) -> None:
        raise ValueError("SECRETWORDS")

    monkeypatch.setattr(files, "incoming", broken)
    failed = admin.order()
    make_all()
    assert admin.listed()[failed]["error"] == "server_error"
    assert "ValueError" in caplog.text and "SECRET" not in caplog.text
    assert not re.search(r"[0-9a-f]{64}", caplog.text)


# --- the checks


def test_the_checks_answer_and_change_nothing(admin: Maker) -> None:
    one = admin.chapter(
        "One", h(1, A, "Section"), p("back ", words_of("here", private("comeBack")))
    )
    two = admin.add("Two")
    before = {key: (e.revision, e.text) for key, e in everything(admin.db).items()}
    assert admin.call("POST", "/checks", {"piece_ids": None}) == {
        "checks": [
            {
                "code": "come_back",
                "count": 1,
                "places": [
                    {"piece_id": one, "heading_id": A, "title": "One", "excerpt": "here"},
                ],
            },
            {
                "code": "nothing_written",
                "count": 1,
                "places": [{"piece_id": two, "heading_id": None, "title": "Two", "excerpt": ""}],
            },
            {"code": "no_title", "count": 1, "places": []},
        ]
    }
    some = admin.call("POST", "/checks", {"piece_ids": [two]})
    assert [check["code"] for check in some["checks"]] == ["nothing_written"]
    assert before == {key: (e.revision, e.text) for key, e in everything(admin.db).items()}
    assert admin.listed() == {}


# --- the look


def test_the_layout_and_its_defaults(admin: Maker, helper: Maker) -> None:
    default = {
        "look": "open",
        "page_size": "6x9",
        "title": "",
        "subtitle": "",
        "author": "",
        "looks": ["open", "old_style", "modern"],
        "page_sizes": ["6x9", "5.5x8.5", "7x10"],
    }
    assert helper.call("GET", "/layout") == default
    changed = {
        "look": "modern",
        "page_size": "7x10",
        "title": "  The Book ",
        "subtitle": " ",
        "author": "A. Writer",
    }
    now = default | changed | {"title": "The Book", "subtitle": ""}
    assert admin.call("PUT", "/layout", changed) == now
    assert helper.call("GET", "/layout") == now
    assert admin.look(title="") == now | {"title": ""}
    for wrong in ({"look": "ugly"}, {"page_size": "a4"}, {"look": None}, {"more": "x"}):
        admin.refuse("invalid_request", "PUT", "/layout", changed | wrong)
    for title in ("a\nb", "a" * 301, "a\0"):
        for name in ("title", "subtitle", "author"):
            admin.refuse("bad_title", "PUT", "/layout", changed | {name: title})
    assert helper.call("GET", "/layout") == now | {"title": ""}


def test_two_can_save_the_first_layout_at_once(admin: Maker, app: FastAPI, db: Session) -> None:
    other = Maker(app, db, Role.ADMIN)
    with ThreadPoolExecutor(2) as pool:
        saved = pool.map(lambda who: who.look(title="x"), (admin, other))
        assert [layout["title"] for layout in saved] == ["x", "x"]


def test_a_new_look_is_in_the_next_pdf(admin: Maker, make_all: Make) -> None:
    admin.chapter("One", p("words"))
    admin.look(look="old_style")
    export_id = admin.order()
    make_all()
    assert all("EBGaramond" in font for font in fonts(admin.pdf(export_id)))


# --- the pictures of pages


def page(who: Maker, look: str = "open", size: str = "6x9", n: int = 1) -> tuple[int, bytes]:
    answer = who.http.get(f"/api/exports/pages/{look}/{size}/{n}")
    if answer.status_code == 200:
        assert answer.headers["content-type"] == "image/png"
        assert answer.headers["cache-control"] == "no-store"
    return answer.status_code, answer.content


def pixels(png: bytes) -> tuple[int, int]:
    assert png[:8] == b"\x89PNG\r\n\x1a\n"
    width, height = struct.unpack(">II", png[16:24])
    return width, height


@pytest.fixture
def typeset(monkeypatch: pytest.MonkeyPatch) -> list[Any]:
    """The books that were typeset for pictures."""
    books: list[Any] = []
    start = typesetting.start

    def counted(folder: Path, book: Any, kind: Any) -> Any:
        books.append(book)
        return start(folder, book, kind)

    monkeypatch.setattr(typesetting, "start", counted)
    return books


def test_pages_of_the_sample_and_of_the_book(admin: Maker, typeset: list[Any]) -> None:
    admin.chapter("Short", p("word " * 49))
    status, sample = page(admin)
    assert status == 200 and pixels(sample) == (660, 990)
    assert typeset[-1]["pieces"][0]["title"] == "The Road by the River"
    assert page(admin, n=2)[0] == 200
    own = admin.chapter("Own", p("word " * 60))
    status, first = page(admin, "modern", "7x10")
    assert status == 200 and pixels(first) == (770, 1100)
    shown = typeset[-1]
    assert [(e["title"], e["number"]) for e in shown["pieces"]] == [("Own", 2)]
    assert (shown["look"], shown["page_size"]) == ("modern", "7x10")
    status, body = page(admin, "modern", "7x10", 2)  # 60 words fill no second page
    assert (status, body) == (404, b'{"error":"not_found"}')
    # Looking changes nothing that is stored.
    assert admin.call("GET", "/layout")["look"] == "open"
    admin.write(own, p("long " * 5000))
    assert page(admin, n=2)[0] == 200
    (block,) = typeset[-1]["pieces"][0]["blocks"]
    assert len(block["runs"][0]["s"].split()) == 1500


def test_pages_are_kept_until_something_in_them_changes(admin: Maker, typeset: list[Any]) -> None:
    piece_id = admin.chapter("One", p("word " * 60))
    with ThreadPoolExecutor(4) as pool:
        found = list(pool.map(lambda _: page(admin), range(4)))
    assert len(set(found)) == 1 and len(typeset) == 1
    admin.write(piece_id, p("other " * 60))
    page(admin)
    assert len(typeset) == 2
    admin.ask("PATCH", "/items", {"item": item(piece_id), "title": "New"})
    page(admin)
    admin.look(title="New")
    page(admin)
    assert len(typeset) == 4
    page(admin)
    assert len(typeset) == 4


def test_no_more_than_24_pictures_are_kept(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(pictures, "_typeset", lambda *_: [b"1", b"2"])
    kept = pictures.Pictures()
    shown = [pictures.Shown("open", "6x9", 1, n, 1, "", "") for n in range(13)]
    book: Any = None
    for one in shown[:12]:
        kept.make(one, book)
    assert kept.find(shown[0]) is not None  # which makes it the last to go
    kept.make(shown[12], book)
    assert [n for n, one in enumerate(shown) if kept.find(one) is None] == [1]


def test_pages_that_take_too_long(
    admin: Maker, monkeypatch: pytest.MonkeyPatch, root_engine: Engine, app: FastAPI
) -> None:
    processes: list[Any] = []
    monkeypatch.setattr(pictures, "MOST_SECONDS", 1.0)

    def slow(folder: Path, *_: Any) -> Any:
        # Nobody else has to wait for a connection meanwhile. The other request of the two may
        # still be reading.
        wait_until(lambda: app.state.engine.pool.checkedout() == 0)
        processes.append((subprocess.Popen(["sleep", "60"]), folder))
        return processes[-1][0]

    with monkeypatch.context() as patch:
        patch.setattr(typesetting, "start", slow)
        with ThreadPoolExecutor(2) as pool:
            began = time.monotonic()
            answers = list(pool.map(lambda n: page(admin, n=n), (1, 2)))
            assert time.monotonic() - began < 5
    assert answers == [(503, b'{"error":"busy"}')] * 2
    for process, folder in processes:
        assert process.returncode == -9 and not folder.exists()
    monkeypatch.setattr(pictures, "MOST_SECONDS", 20.0)
    assert page(admin)[0] == 200


def test_two_people_see_every_page_at_once_and_one_more_is_refused(
    admin: Maker, app: FastAPI, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Each asks for two pages in three looks, and nothing is kept yet."""
    other = Maker(app, db, Role.ADMIN)
    admin.chapter("One", p("word " * 1000))
    everyone_is_there = threading.Event()
    start, kinds = typesetting.start, []

    def held(folder: Path, book: Any, kind: Any) -> Any:
        assert everyone_is_there.wait(15)
        kinds.append((book["look"], book["page_size"]))
        return start(folder, book, kind)

    monkeypatch.setattr(typesetting, "start", held)
    asked = [
        (who, look, size, n)
        for who, size in ((admin, "6x9"), (other, "7x10"))
        for look in ("open", "old_style", "modern")
        for n in (1, 2)
    ]
    with ThreadPoolExecutor(len(asked)) as pool:
        answers = [pool.submit(page, *one) for one in asked]
        try:
            wait_until(lambda: app.state.pictures._asking == len(asked))
            began = time.monotonic()
            assert page(admin, size="5.5x8.5") == (503, b'{"error":"busy"}')
            assert time.monotonic() - began < 2
        finally:
            everyone_is_there.set()
        assert [answer.result(timeout=40)[0] for answer in answers] == [200] * len(asked)
    assert len(kinds) == len(set(kinds)) == 6  # one run for the two pages of a look
    assert page(admin, size="5.5x8.5")[0] == 200


def test_pages_that_cannot_be_asked_for_or_made(
    admin: Maker, monkeypatch: pytest.MonkeyPatch
) -> None:
    for path in ("ugly/6x9/1", "open/a4/1"):
        admin.refuse("not_found", "GET", f"/pages/{path}")
    for n in ("0", "3", "x"):
        admin.refuse("invalid_request", "GET", f"/pages/open/6x9/{n}")
    piece_id = admin.add("One")
    admin.put_text(piece_id, doc(p("word " * 60, footnote(SOURCE))))
    admin.refuse("needs_sources", "GET", "/pages/open/6x9/1")
    admin.put_text(piece_id, EMPTY)
    monkeypatch.setattr(
        typesetting,
        "start",
        lambda *_: subprocess.Popen(FAILS),
    )
    assert admin.call("GET", "/pages/open/6x9/1", status=500) == {"error": "typesetting_failed"}
