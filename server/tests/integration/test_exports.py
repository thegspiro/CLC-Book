"""PDFs of the book through HTTP, made by the worker's own loop, against a real database."""

import csv
import errno
import hashlib
import io
import json
import os
import re
import struct
import subprocess
import sys
import tempfile
import threading
import time
import zipfile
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
from PIL import Image
from pypdf import PdfReader
from sqlalchemy import Engine, select, text, update
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from clcbook.app import create_app
from clcbook.auth.guard import COOKIE
from clcbook.config import Settings
from clcbook.exports import draft, everything, files, leftovers, pictures, typesetting, worker
from clcbook.exports.worker import HANDLERS, Running
from clcbook.models import (
    NAMES_NOTE,
    Export,
    Import,
    Job,
    JobState,
    Layout,
    Photo,
    PhotoState,
    Piece,
    Role,
    User,
)
from clcbook.subjects import links
from clcbook.subjects import store as subjects
from clcbook.transfer import files as sent_files
from clcbook.transfer import saved
from clcbook.uploads import files as uploads
from clcbook.word.model import Book as WordBook
from clcbook.word.reader import read
from clcbook.writing.document import count_words, notes, plain_text, typed_in
from tests.integration.conftest import NOW, wait_for_lock_waits
from tests.integration.test_outline import Json, Writer, item
from tests.integration.test_outline import everything as all_pieces
from tests.integration.test_restore_guards import wait_until
from tests.integration.test_worker import Worker
from tests.pdfs import fonts, page_texts, squash
from tests.photo_files import CORNERS, ORIENTATION, drawn, exif, laid_down
from tests.photo_files import saved as photo_file
from tests.unit.test_book import NEEDED, in_text
from tests.unit.test_document import A, doc, footnote, h, p, private, source, stop, tag
from tests.unit.test_document import text as words_of
from tests.unit.test_facts import facts, row
from tests.unit.test_typesetting import is_running
from tests.unit.test_word_file import footnotes
from tests.word_files import par, picture, png, run, word_file

FAILS = [sys.executable, "-c", "raise SystemExit(1)"]
WORD_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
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

    def order(self, *piece_ids: int, layout: str = "draft") -> int:
        """Asks for a PDF, of the whole book if no pieces are named."""
        body = {"layout": layout, "piece_ids": list(piece_ids) or None}
        return int(self.call("POST", "", body, 201)["id"])

    def listed(self) -> dict[int, Json]:
        return {entry["id"]: entry for entry in self.call("GET")["exports"]}

    def pdf(self, export_id: int) -> PdfReader:
        answer = self.http.get(f"/api/exports/{export_id}/file")
        assert answer.status_code == 200, answer.text
        assert answer.headers["content-type"] == "application/pdf"
        return PdfReader(io.BytesIO(answer.content))

    def word(self, export_id: int) -> bytes:
        answer = self.http.get(f"/api/exports/{export_id}/file")
        assert answer.status_code == 200, answer.text
        assert answer.headers["content-type"] == WORD_TYPE
        found: bytes = answer.content
        return found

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


IN_THE_BOOK = ("front", "first", "second", "back")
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
        "only": None,
        "photo_list": False,
        "without_photos": False,
        "names": None,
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


def test_a_reading_copy(admin: Maker, pieces: dict[str, int], make_all: Make) -> None:
    admin.look(title="The Whole Book", author="A. Writer")
    whole, some = admin.order(layout="reading"), admin.order(pieces["second"], layout="reading")
    make_all()
    pdf = admin.pdf(whole)
    assert words_in(pdf, *ALL) == ["wordfront", "wordsecond", "wordfirst", "wordback"]
    texts = page_texts(pdf)
    assert "A. Writer" in texts[0] and "Contents" in texts[1]
    assert not any("Draft of" in each for each in texts)
    assert words_in(admin.pdf(some), *ALL) == ["wordsecond"]
    assert re.fullmatch(
        r"The Whole Book, reading copy, \d{4}-\d\d-\d\d\.pdf", admin.file_name(whole)
    )
    made = admin.listed()[whole]
    assert (made["layout"], made["pages"], made["photo_list"]) == ("reading", len(texts), False)


def test_what_a_list_of_photos_belongs_to(admin: Maker, pieces: dict[str, int]) -> None:
    whole = {"layout": "reading", "piece_ids": None}
    for wrong in (
        {**whole, "piece_ids": [pieces["first"]], "photo_list": True},
        {**whole, "piece_ids": [pieces["first"]], "only": "photos"},
        {**whole, "layout": "word", "only": "photos"},
        {**whole, "layout": "everything", "photo_list": True},
        {**whole, "photo_list": 1},
    ):
        admin.refuse("invalid_request", "POST", "", wrong)
    # There is none in the book. A list of none is left out, as an index of nothing is.
    admin.refuse("no_photos", "POST", "", {**whole, "only": "photos"})
    assert admin.call("POST", "", {**whole, "photo_list": True}, 201)["photo_list"] is True


def add_photo(who: Maker, content: bytes, caption: str = "", **more: Any) -> int:
    """Sends a file and describes it, as the page of the photos does."""

    def go(method: str, path: str, body: Json) -> Json:
        answer = who.http.request(method, path, json=body)
        assert answer.status_code == 200, answer.text
        found: Json = answer.json()
        return found

    sent = {"purpose": "photo", "file_name": "SECRETFILE.jpg", "bytes": len(content)}
    upload_id = go("POST", "/api/uploads", sent | {"key": next(KEYS)})["id"]
    assert who.http.put(f"/api/uploads/{upload_id}/file?at=0", content=content).status_code == 200
    photo = go("POST", "/api/photos", {"key": next(KEYS), "upload_id": upload_id})["photo"]
    names = ("credit", "taken", "place_id", "people", "permission", "note")
    said = {name: photo[name] for name in ("revision", *names)}
    said |= {"caption": [words_of(caption)] if caption else [], "note": "SECRETNOTE"} | more
    return int(go("PUT", f"/api/photos/{photo['id']}", said)["id"])


def pictures_in(pdf: PdfReader) -> list[tuple[int, Image.Image]]:
    """With the page that each is on."""
    return [
        (number, one.image.convert("RGB"))
        for number, page in enumerate(pdf.pages, start=1)
        for one in page.images
        if one.image is not None
    ]


@pytest.fixture
def photographed(admin: Maker, settings: Settings, make_all: Make) -> dict[str, int]:
    """A chapter with five photos: one that lies on its side, one for printers, one that is damaged,
    one whose file is gone and one that was removed."""
    ann = add_subject(admin, "Berg, Ann")
    side = photo_file(laid_down(drawn(600, 400), 6), exif=exif({ORIENTATION: 6}))
    cmyk = photo_file(drawn(500, 400).convert("CMYK"))
    gone, removed = photo_file(drawn(300, 200)), photo_file(drawn(320, 200))
    found = {
        "side": add_photo(admin, side, "The mill", credit="A. Lens", people=[ann]),
        "cmyk": add_photo(admin, cmyk, "The barn"),
        "damaged": add_photo(admin, side[:3000], "The well"),
        "gone": add_photo(admin, gone, "The yard"),
        "removed": add_photo(admin, removed, "The dog"),
    }
    make_all()  # the copies that are shown, so that the job of the photos is over
    answer = admin.http.post(f"/api/photos/{found['removed']}/remove")
    assert answer.status_code == 200, answer.text
    uploads.path_of(settings.data_dir, hashlib.sha256(gone).digest(), "jpg").unlink()
    blocks = [in_text(letter, photo) for letter, photo in zip("abcde", found.values(), strict=True)]
    admin.chapter("One", p("wordone"))
    admin.chapter("Two", p("wordtwo"), *blocks, p("wordlast"))
    return found


def test_the_photos_of_a_reading_copy(
    admin: Maker, photographed: dict[str, int], make_all: Make, settings: Settings
) -> None:
    before = stored(settings)
    body = {"layout": "reading", "piece_ids": None, "photo_list": True}
    whole = int(admin.call("POST", "", body, 201)["id"])
    alone = int(admin.call("POST", "", body | {"photo_list": False, "only": "photos"}, 201)["id"])
    edited = ask(admin, photo_list=True)
    make_all()
    made = admin.listed()[whole]
    assert made["state"] == "done" and made["photo_list"] is True
    # The damaged one and the one whose file is gone are said, and leave the book as it is.
    assert made["notices"] == ["photo_unread:2"]
    pdf = admin.pdf(whole)
    printed = [squash(each) for each in page_texts(pdf)]
    every = "".join(printed)
    assert "SECRET" not in every and "Thedog" not in every
    shown = pictures_in(pdf)
    assert [one.size for _, one in shown] == [(600, 400), (500, 400)]
    for _, one in shown:  # upright and in color
        width, height = one.size
        corners = ((9, 9), (width - 9, 9), (9, height - 9), (width - 9, height - 9))
        for at, color in zip(corners, CORNERS, strict=True):
            seen = one.getpixel(at)
            assert isinstance(seen, tuple)
            # Printers' colors are other ones than those of a screen.
            assert max(abs(a - b) for a, b in zip(seen, color, strict=True)) < 90, (at, seen)
    page = shown[0][0]
    assert "Themill" in printed[page - 1] and "A.Lens" in printed[page - 1]
    listing, _ = [each for each in printed if "Themill" in each]
    assert re.search(rf"Themill[ .]*{page}", listing)
    assert f"Berg,Ann,{page}" in printed[-1]
    assert [squash(each) for each in page_texts(admin.pdf(alone))] == [listing]
    draft_ = admin.pdf(edited)
    assert not pictures_in(draft_)
    assert "Thewell" in squash("".join(page_texts(draft_)))
    # Nothing but the three files is there now: the pictures were made on the drive and are gone.
    assert len(stored(settings)) == len(before) + 3


def test_the_photos_of_a_word_file(
    admin: Maker, photographed: dict[str, int], make_all: Make, settings: Settings
) -> None:
    [ann] = [one for one in subjects.every(admin.db) if one.name == "Berg, Ann"]
    publish(admin, ann.id, "Marsh, Ruth")
    body = {"layout": "word", "piece_ids": None, "photo_list": True}
    export_id = int(admin.call("POST", "", body, 201)["id"])
    make_all()
    made = admin.listed()[export_id]
    assert (made["state"], made["photo_list"]) == ("done", True)
    assert made["notices"] == ["photo_unread:2"]
    data = admin.word(export_id)
    back = read(io.BytesIO(data))
    mill, barn = [shown for piece in back.pieces for shown in piece.pictures]
    assert (mill.caption, mill.credit) == ([words_of("The mill")], "A. Lens")
    assert (mill.description, barn.description) == ("The mill", "The barn")
    for shown, size in ((mill, (600, 400)), (barn, (500, 400))):  # upright, and as they are
        with Image.open(io.BytesIO(shown.data)) as image:
            assert (image.format, image.size, image.mode) == ("JPEG", size, "RGB")
            assert not image.getexif()
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        inside = archive.read("word/document.xml").decode()
    assert "Photo list" in inside and "The well" in inside
    assert 'XE "Marsh, Ruth" \\i' in inside
    assert not re.search("SECRET|The dog|Berg", inside)
    assert unfinished(settings) == []


def test_what_is_checked_of_the_photos(admin: Maker, photographed: dict[str, int]) -> None:
    body = {"piece_ids": None}
    checks = {one["code"]: one for one in admin.call("POST", "/checks", body)["checks"]}
    assert {code: one["count"] for code, one in checks.items() if code.startswith("photo")} == {
        **{"photo_removed": 1, "photo_faulty": 2, "photo_small": 3}
    }
    [removed] = checks["photo_removed"]["places"]
    assert removed["excerpt"] == "The dog"


def test_who_is_in_a_photo_has_the_published_name(
    admin: Maker, photographed: dict[str, int], make_all: Make
) -> None:
    [ann] = [one for one in subjects.every(admin.db) if one.name == "Berg, Ann"]
    publish(admin, ann.id, "Marsh, Ruth")
    copy = ask(admin, layout="reading", names="published")
    word = ask(admin, layout="word", names="published")
    make_all()
    every = squash("".join(page_texts(admin.pdf(copy))))
    # With the page that tells of the changed names, though no text names anybody.
    assert "Marsh,Ruth,5" in every and "Berg" not in every
    assert squash(NAMES_NOTE) in every
    said = all_in(admin.word(word))
    assert "Marsh, Ruth" in said and NAMES_NOTE in said


def test_the_parts_alone_have_the_page_numbers_of_the_reading_copy(
    admin: Maker, make_all: Make, db: Session, settings: Settings
) -> None:
    """Also before the library knows the shape of a photo, or that it cannot be read."""
    ann = add_subject(admin, "Berg, Ann")
    source_id = add_source(admin, "The Mill Book", "Ames")
    ids = []
    for n in range(6):
        content = photo_file(drawn(900 + n, 300))
        content = content[:3000] if n == 2 else content
        ids.append(add_photo(admin, content, f"The photo {n}", people=[ann]))
    blocks = [in_text(letter, photo) for letter, photo in zip("abcdef", ids, strict=True)]
    piece_id = admin.add("One")
    admin.put_text(piece_id, doc(p("word", footnote(source(source_id))), *blocks))
    # As if nothing had been made of them.
    db.execute(update(Job).values(state=JobState.DONE))
    db.execute(update(Photo).values(width=None, height=None, state=PhotoState.WAITS))
    db.commit()
    body = {"layout": "reading", "piece_ids": None, "photo_list": True}
    whole = int(admin.call("POST", "", body, 201)["id"])
    alone = [ask(admin, **body | {"only": only}) for only in ("photos", "index", "bibliography")]
    make_all()
    printed = page_texts(admin.pdf(whole))
    assert [page_texts(admin.pdf(one)) for one in alone] == [
        [next(each for each in printed if "Photo list" in each and "Contents" not in each)],
        printed[-1:],
        printed[-2:-1],
    ]
    listed = admin.listed()
    assert listed[whole]["notices"] == ["photo_unread:1"]
    # What has no photos in it says nothing of a box in their place.
    assert [listed[one]["notices"] for one in alone] == [[], [], []]


def test_the_pictures_of_a_copy_that_was_cut_off_go(
    admin: Maker, start_worker: Work, settings: Settings
) -> None:
    folder = settings.data_dir / PARTIAL / f"{10**9}-left"
    (folder / "photos").mkdir(parents=True)
    (folder / "photos" / "1.pdf").write_bytes(b"x")
    start_worker()
    wait_until(lambda: not folder.exists())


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


def test_a_piece_that_is_gone_says_so(admin: Maker, make_all: Make) -> None:
    gone = admin.add("Gone")
    export_id = admin.order(gone)
    admin.ask("POST", "/trash", {"item": item(gone)})
    make_all()
    entry = admin.listed()[export_id]
    assert (entry["state"], entry["error"]) == ("failed", "pieces_gone")
    admin.refuse("not_found", "GET", f"/{export_id}/file")


# --- Word files


def all_in(data: bytes) -> str:
    """Everything in the file, the names of its parts included."""
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        parts = [
            archive.read(name).decode() for name in archive.namelist() if "/media/" not in name
        ]
        return "".join([*archive.namelist(), *parts])


def test_a_word_file_of_the_whole_book(
    admin: Maker, helper: Maker, pieces: dict[str, int], make_all: Make, settings: Settings
) -> None:
    admin.look(title="The Whole Book", author="A. Writer")
    export_id = admin.order(layout="word")
    assert admin.listed()[export_id]["layout"] == "word"
    make_all()
    data = admin.word(export_id)
    back = read(io.BytesIO(data))
    # The name of a part has a page of its own, and the title page has no heading.
    assert [(piece.title, piece.number) for piece in back.pieces][-5:] == [
        ("Frontpage", None),
        ("Part 1. Partone", None),
        ("Secondtitle", 1),
        ("Firsttitle", 2),
        ("Backpage", None),
    ]
    inside = all_in(data)
    assert "The Whole Book" in inside and "A. Writer" in inside
    assert [word for word in ALL if word in inside] == [f"word{n}" for n in IN_THE_BOOK]
    made = admin.listed()[export_id]
    assert (made["state"], made["pages"], made["bytes"]) == ("done", None, len(data))
    assert re.fullmatch(
        r"The Whole Book, Word file, \d{4}-\d\d-\d\d\.docx", admin.file_name(export_id)
    )
    assert helper.word(export_id) == data
    (path,) = stored(settings)
    assert re.fullmatch(r"exports/[0-9a-f]{64}\.docx", path)


def test_a_word_file_of_some_pieces(admin: Maker, pieces: dict[str, int], make_all: Make) -> None:
    export_id = admin.order(pieces["loose"], pieces["first"], layout="word")
    make_all()
    back = read(io.BytesIO(admin.word(export_id)))
    assert [(piece.title, piece.number) for piece in back.pieces] == [
        ("Firsttitle", 2),
        ("Loosetitle", None),
    ]
    assert back.left_out == [] or all(each.kind == "headers" for each in back.left_out)


def test_nothing_private_is_in_a_word_file(
    admin: Maker, make_all: Make, settings: Settings
) -> None:
    piece_id = admin.add("One")
    admin.ask("PATCH", "/items", {"item": item(piece_id), "note": "SECRETNOTE"})
    marked = words_of("marked", private("comeBack", note="SECRETMARK"))
    text_ = doc(
        h(1, A, "Section", note="SECRETPLAN"),
        p("before ", marked, stop("s" * 12, "SECRETSTOP"), footnote("notewords"), NEEDED),
    )
    admin.put_text(piece_id, text_)
    export_id = admin.order(layout="word")
    make_all()
    inside = all_in(admin.word(export_id))
    for words in ("before ", "marked", "notewords", "[source needed]"):
        assert words in inside
    assert not re.search("SECRET|newsletter|comeBack|clcbook|Test admin", inside)
    assert str(settings.data_dir) not in inside and A not in inside


# --- everything in one file


@pytest.fixture
def memory(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Stands for /tmp, which is in memory in the containers."""
    folder = tmp_path / "memory"
    folder.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(folder))
    return folder


EVERYTHING = {"layout": "everything", "piece_ids": None}
PARTIAL = "exports/.clcbook-partial/"


def sent(
    who: Maker, settings: Settings, name: str, content: bytes, *images: bytes, **more: Any
) -> Import:
    """A Word file that was sent and read, with these pictures in it."""
    sha256 = hashlib.sha256(content).digest()
    path = sent_files.path_of(settings.data_dir, sha256)
    path.parent.mkdir(exist_ok=True)
    path.write_bytes(content)
    names = [sent_files.put_picture(settings.data_dir, image, "image/png") for image in images]
    found = saved.dump(WordBook([], [], [], []), [], [], names)
    values = {"sha256": sha256, "bytes": len(content), "found": found, "created_at": NOW}
    made = Import(file_name=name, **values | more)
    who.db.add(made)
    who.db.commit()
    return made


def opened(who: Maker, export_id: int) -> zipfile.ZipFile:
    answer = who.http.get(f"/api/exports/{export_id}/file")
    assert answer.status_code == 200, answer.text
    assert answer.headers["content-type"] == "application/zip"
    # Or nginx would keep up to a gigabyte of it in its /tmp, which is in memory.
    assert answer.headers["x-accel-buffering"] == "no"
    archive = zipfile.ZipFile(io.BytesIO(answer.content))
    assert archive.testzip() is None
    return archive


def test_everything_in_one_file(
    admin: Maker, pieces: dict[str, int], make_all: Make, settings: Settings
) -> None:
    admin.look(title="The Whole Book")
    rivers, barns = add_source(admin, "Willow Water", "Marsh"), add_source(admin, "Barns", "Alder")
    remove_source(admin, barns)
    for piece_id, words in ((pieces["first"], "wordfirst"), (pieces["aside"], "wordaside")):
        admin.put_text(piece_id, doc(p(words, footnote(source(rivers)))))
    content = word_file(par("One", "Heading1") + par(run("Words")) + par(picture())).getvalue()
    begun = admin.http.post(
        "/api/imports", json={"file_name": "Old chapters.docx", "bytes": len(content)}
    )
    path = f"/api/imports/{begun.json()['id']}"
    assert admin.http.put(f"{path}/file?at=0", content=content).status_code == 200
    make_all()
    assert admin.http.post(f"{path}/discard").status_code == 204  # and it is in it all the same
    export_id = int(admin.call("POST", "", EVERYTHING, 201)["id"])
    make_all()
    archive = opened(admin, export_id)
    assert archive.namelist() == [
        "The Whole Book.docx",
        "Loose and set aside.docx",
        "Sources for Zotero.json",
        "Brought in/Old chapters.docx",
        "Brought in/Old chapters, pictures/01.png",
        "Read me.txt",
    ]
    whole, others = archive.read("The Whole Book.docx"), archive.read("Loose and set aside.docx")
    assert [word for word in ALL if word in all_in(whole)] == [f"word{n}" for n in IN_THE_BOOK]
    assert [word for word in ALL if word in all_in(others)] == ["wordloose", "wordaside"]
    assert "Contents" in all_in(whole) and "Contents" not in all_in(others)
    assert "Willow Water" in all_in(others)
    (listed,) = json.loads(archive.read("Sources for Zotero.json"))
    assert (listed["id"], listed["title"], listed["note"]) == (
        str(rivers),
        "Willow Water",
        "SECRETNOTE",
    )
    assert archive.read("Brought in/Old chapters.docx") == content
    assert archive.read("Brought in/Old chapters, pictures/01.png") == png()
    size = len(admin.http.get(f"/api/exports/{export_id}/file").content)
    made = admin.listed()[export_id]
    assert (made["layout"], made["state"], made["title"]) == (
        "everything",
        "done",
        "The Whole Book",
    )
    assert (made["pieces"], made["only"], made["pages"]) == (None, None, None)
    assert (made["bytes"], made["notices"]) == (size, [])
    assert re.fullmatch(
        r"The Whole Book, everything, \d{4}-\d\d-\d\d\.zip", admin.file_name(export_id)
    )
    # A Word file that is asked for by itself says the same.
    alone = admin.order(layout="word")
    make_all()
    assert admin.word(alone) == whole


def test_everything_of_a_book_with_little_in_it(
    admin: Maker, make_all: Make, settings: Settings
) -> None:
    always = ["Book.docx", "Sources for Zotero.json", "Read me.txt"]
    empty = int(admin.call("POST", "", EVERYTHING, 201)["id"])
    make_all()
    archive = opened(admin, empty)
    assert archive.namelist() == always
    assert read(io.BytesIO(archive.read("Book.docx"))).bibliography == []
    assert json.loads(archive.read("Sources for Zotero.json")) == []
    # One that is still being sent has no file yet.
    admin.db.add(Import(file_name="half.docx", bytes=5, created_at=NOW))
    admin.db.commit()
    admin.chapter("One", p("words"))
    some = int(admin.call("POST", "", EVERYTHING, 201)["id"])
    make_all()
    assert opened(admin, some).namelist() == always


def test_the_records_are_in_the_file_of_everything(admin: Maker, make_all: Make) -> None:
    letter = add_source(admin, "Willow Water", "Marsh")
    known = facts(row(kind="born", words="Springfield", source_id=letter), story="Born here.")
    made = subjects.clean("person", None, "Avery, Thomas", [], "Ask Ruth.", known)
    user_id = admin.db.scalars(select(User.id)).one()
    thomas = subjects.add(admin.db, "a" * 12, made, user_id, NOW)
    lee = subjects.add(
        admin.db, "b" * 12, subjects.clean("person", None, "Lee, Ann", [], ""), user_id, NOW
    )
    links.add(admin.db, lee.id, thomas.id, "parent", "")
    admin.db.commit()
    export_id = int(admin.call("POST", "", EVERYTHING, 201)["id"])
    make_all()
    said = opened(admin, export_id).read("People and places.txt").decode()
    for words in (
        "Avery, Thomas",
        "Born: Springfield (Source: ",
        "Willow Water",
        "Ask Ruth.",
        "Child of Lee, Ann",
    ):
        assert words in said


def test_word_files_with_the_same_name_and_the_same_file(
    admin: Maker, make_all: Make, settings: Settings
) -> None:
    """One that was sent again is in it once, with the pictures that were found in it."""
    sent(admin, settings, "Draft.docx", b"PK one", png(1), discarded_at=NOW)
    sent(admin, settings, "Draft.docx", b"PK one", found=None)  # it could not be read this time
    sent(admin, settings, "Draft.docx", b"PK two", png(2), png(1), png(2))
    sent(admin, settings, "Other.docx", b"PK two", found=None)
    first, second = (int(admin.call("POST", "", EVERYTHING, 201)["id"]) for _ in range(2))
    make_all()
    archive = opened(admin, first)
    assert [name for name in archive.namelist() if "/" in name] == [
        "Brought in/Draft.docx",
        "Brought in/Draft, pictures/01.png",
        "Brought in/Draft (2).docx",
        "Brought in/Draft (2), pictures/01.png",
        "Brought in/Draft (2), pictures/02.png",
        "Brought in/Other.docx",
    ]
    assert archive.read("Brought in/Draft (2).docx") == b"PK two"
    # The same content is the same file, and the drive has it once.
    assert len(zips(settings)) == 1
    admin.call("DELETE", f"/{first}", status=204)
    opened(admin, second)
    admin.call("DELETE", f"/{second}", status=204)
    assert not [path for path in stored(settings) if path.startswith("exports/")]


def test_what_is_missing_from_the_drive_is_said(
    admin: Maker, make_all: Make, settings: Settings
) -> None:
    gone = sent(admin, settings, "Gone.docx", b"PK gone", png(1), png(2))
    assert gone.sha256 is not None
    sent_files.path_of(settings.data_dir, gone.sha256).unlink()
    next((settings.data_dir / "pictures").glob("*.png")).unlink()
    export_id = int(admin.call("POST", "", EVERYTHING, 201)["id"])
    make_all()
    made = admin.listed()[export_id]
    assert (made["state"], made["notices"]) == ("done", ["file_missing:2"])
    said = opened(admin, export_id).read("Read me.txt").decode()
    assert "2 files are missing" in said and "Brought in/Gone.docx" in said


def test_everything_is_for_admins_only(
    app: FastAPI, db: Session, admin: Maker, helper: Maker, make_all: Make
) -> None:
    helper.refuse("not_allowed", "POST", "", EVERYTHING)
    Maker(app, db, Role.REVIEWER).refuse("not_allowed", "POST", "", EVERYTHING)
    export_id = int(admin.call("POST", "", EVERYTHING, 201)["id"])
    plain = helper.order()

    def is_closed(who: Maker) -> None:
        assert list(who.listed()) == [plain]
        who.refuse("not_allowed", "GET", f"/{export_id}/file")
        who.refuse("not_allowed", "DELETE", f"/{export_id}")

    is_closed(helper)
    # It is said to be made, also to who does not see it, and so nobody hears that nothing goes on.
    long_ago = datetime.now(UTC) - timedelta(minutes=5)
    jobs_of = select(Export.job_id).where(Export.id == export_id).scalar_subquery()
    db.execute(update(Job).values(created_at=long_ago))
    db.execute(
        update(Job)
        .where(Job.id == jobs_of)
        .values(state=JobState.RUNNING, seen_at=datetime.now(UTC))
    )
    db.commit()
    assert helper.call("GET")["stalled"] is False
    db.execute(update(Job).values(state=JobState.WAITING, seen_at=None))
    db.commit()
    make_all()
    is_closed(helper)
    # Whoever asked for it is no longer an admin.
    other = Maker(app, db, Role.ADMIN)
    opened(other, export_id)
    db.execute(update(User).where(User.id == admin.id).values(role=Role.CONTRIBUTOR))
    db.commit()
    is_closed(admin)
    other.call("DELETE", f"/{export_id}", status=204)


def test_the_photos_in_the_file_of_everything(
    admin: Maker, photographed: dict[str, int], make_all: Make, settings: Settings, memory: Path
) -> None:
    [ann] = [one for one in subjects.every(admin.db) if one.name == "Berg, Ann"]
    unused = add_photo(
        admin,
        photo_file(drawn(90, 60)),
        "A bridge",
        credit="A. Lens",
        permission="Asked in May",
        note="Ask Ruth.",
        people=[ann.id],
        taken={"date-parts": [[1931, 5]]},
    )
    loose = admin.add("Beside", place="loose")
    admin.put_text(loose, doc(p("wordloose"), in_text("f", photographed["side"])))
    make_all()
    size = admin.call("GET", "/everything")
    assert size["photos"] == 5 and 0 < size["photo_bytes"] < size["bytes"]
    assert size["room"] > size["bytes"]
    whole, less = (
        int(admin.call("POST", "", EVERYTHING | choice, 201)["id"])
        for choice in ({}, {"without_photos": True})
    )
    make_all()
    made = admin.listed()
    assert [made[one]["without_photos"] for one in (whole, less)] == [False, True]
    # The damaged photo is there as it was sent. The other one is gone.
    assert made[whole]["notices"] == ["file_missing:1", "photo_unread:2"]
    assert made[less]["notices"] == ["photo_unread:2"]
    archive = opened(admin, whole)
    assert [name for name in archive.namelist() if name.startswith("Photo")] == [
        *("Photos/The mill.jpg", "Photos/The barn.jpg", "Photos/The well.jpg"),
        *("Photos/A bridge, 1931.jpg", "Photos.csv"),
    ]
    assert archive.read("Photos/A bridge, 1931.jpg") == photo_file(drawn(90, 60))
    rows = list(csv.DictReader(io.StringIO(archive.read("Photos.csv").decode("utf-8-sig"))))
    assert [row["Caption"] for row in rows] == [
        *("The mill", "The barn", "The well", "The yard", "A bridge")
    ]
    assert rows[0]["In the book"] == "Two; Beside" and rows[3]["File"] == ""
    assert rows[4] == {
        **{"Number": str(unused), "File": "Photos/A bridge, 1931.jpg", "Caption": "A bridge"},
        **{
            "Credit": "A. Lens",
            "Date": "May 1931",
            "Place": "",
            "People in this photo": "Berg, Ann",
        },
        **{"Permission": "Asked in May", "Notes to yourself": "Ask Ruth.", "In the book": ""},
        **{"Width": "90", "Height": "60", "Name of the file when it was sent": "SECRETFILE.jpg"},
    }
    for name in ("Book.docx", "Loose and set aside.docx"):
        assert "media/image1.jpeg" in " ".join(
            zipfile.ZipFile(io.BytesIO(archive.read(name))).namelist()
        )
    smaller = opened(admin, less)
    assert not [name for name in smaller.namelist() if name.startswith("Photos/")]
    assert "Photos.csv" in smaller.namelist()
    # Pictures were made on the drive, never in memory, and are gone.
    assert unfinished(settings) == [] and list(memory.iterdir()) == []


def test_how_large_everything_will_be_is_for_admins(admin: Maker, helper: Maker) -> None:
    assert admin.call("GET", "/everything")["photos"] == 0
    helper.refuse("not_allowed", "GET", "/everything")
    for layout in ("draft", "word"):
        wrong = {"layout": layout, "piece_ids": None, "without_photos": True}
        admin.refuse("invalid_request", "POST", "", wrong)


def test_everything_has_no_choices(admin: Maker) -> None:
    piece_id = admin.add("One")
    choices: list[Json] = [
        {"piece_ids": [piece_id]},
        {"only": "bibliography"},
        {"only": "index"},
        {"piece_ids": [piece_id], "only": "bibliography"},
        {"piece_ids": []},
    ]
    for wrong in choices:
        admin.refuse("invalid_request", "POST", "", EVERYTHING | wrong)
    admin.refuse("invalid_request", "POST", "", {"layout": "everything"})
    assert admin.listed() == {}


@pytest.fixture
def packs_slowly(
    settings: Settings,
    memory: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> Callable[[], None]:
    """Everything is asked for, and takes minutes to pack. Waits until that has begun."""
    monkeypatch.setattr(everything, "_CHUNK", 1)
    monkeypatch.setattr(worker, "KEEP_SECONDS", 0.3)
    go_on = Running.go_on

    def slowly(self: Running) -> None:
        time.sleep(0.05)
        go_on(self)

    monkeypatch.setattr(Running, "go_on", slowly)

    return lambda: wait_until(lambda: unfinished(settings) != [])


def unfinished(settings: Settings) -> list[Path]:
    return [settings.data_dir / path for path in stored(settings) if path.startswith(PARTIAL)]


def test_the_job_is_kept_while_it_is_packed(
    admin: Maker,
    db: Session,
    start_worker: Work,
    packs_slowly: Callable[[], None],
    settings: Settings,
    memory: Path,
) -> None:
    export_id = int(admin.call("POST", "", EVERYTHING, 201)["id"])
    working = start_worker()
    packs_slowly()
    # In the folder that backups leave out, and never in memory.
    (path,) = unfinished(settings)
    assert path.suffix == ".zip"
    assert not list(memory.rglob("*.zip"))
    long_ago = datetime.now(UTC) - timedelta(minutes=1)
    db.execute(update(Job).values(seen_at=long_ago))
    db.commit()
    os.utime(working.alive, (0, 0))

    def seen() -> bool:
        db.rollback()
        found = db.scalar(select(Job.seen_at))
        return found is not None and found > long_ago

    wait_until(seen)
    wait_until(lambda: time.time() - working.alive.stat().st_mtime < 5)
    assert path.exists()
    # Told to stop, it does so at once, and leaves the job to the next.
    working.end(seconds=5)
    assert admin.listed()[export_id]["state"] == "waiting"
    assert unfinished(settings) == [] and list(memory.iterdir()) == []


def test_everything_deleted_while_it_is_packed_leaves_nothing(
    admin: Maker,
    start_worker: Work,
    packs_slowly: Callable[[], None],
    settings: Settings,
    memory: Path,
) -> None:
    export_id = int(admin.call("POST", "", EVERYTHING, 201)["id"])
    start_worker()
    packs_slowly()
    admin.call("DELETE", f"/{export_id}", status=204)
    started = time.monotonic()
    wait_until(lambda: unfinished(settings) == [])
    assert time.monotonic() - started < 5
    assert admin.listed() == {}
    assert not [path for path in stored(settings) if path.startswith("exports/")]


@pytest.mark.parametrize("where", ["before", "packing", "naming"])
def test_no_room_for_everything(
    admin: Maker,
    make_all: Make,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
    memory: Path,
    where: str,
) -> None:
    sent(admin, settings, "a.docx", b"PK")
    export_id = int(admin.call("POST", "", EVERYTHING, 201)["id"])

    def full(*_: Any) -> None:
        raise OSError(errno.ENOSPC, "full")

    with monkeypatch.context() as patch:
        if where == "before":
            patch.setattr(everything, "_LEFT_FREE", 2**60)
        elif where == "packing":
            patch.setattr(os, "fsync", full)
        else:
            patch.setattr(files.Incoming, "put", full)
        make_all()
    made = admin.listed()[export_id]
    assert (made["state"], made["error"]) == ("failed", "no_room")
    assert not [path for path in stored(settings) if path.startswith("exports/")]
    assert list(memory.iterdir()) == []


def leave(settings: Settings, job_id: int) -> str:
    """What a worker that was killed was making for this job. Its path under DATA_DIR."""
    path = settings.data_dir / PARTIAL / f"{job_id}-left.zip"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"x")
    return str(path.relative_to(settings.data_dir))


def ordered(who: Maker, **values: Any) -> tuple[int, int]:
    """An export of everything and its job, which gets these values."""
    export_id = int(who.call("POST", "", EVERYTHING, 201)["id"])
    who.db.rollback()
    job_id = who.db.scalars(select(Export.job_id).where(Export.id == export_id)).one()
    if values:
        who.db.execute(update(Job).where(Job.id == job_id).values(**values))
        who.db.commit()
    return export_id, job_id


def running(**ago: float) -> Json:
    return {
        "state": JobState.RUNNING,
        "claim": os.urandom(16),
        "seen_at": datetime.now(UTC) - timedelta(**ago),
        "tries": 1,
    }


def test_what_a_killed_worker_left_goes_at_the_next_start(
    admin: Maker, start_worker: Work, settings: Settings
) -> None:
    """It can be as large as all the pictures. But another worker may be alive, and writing."""
    _, failed = ordered(admin, state=JobState.FAILED)
    _, alive = ordered(admin, **running(seconds=1))
    leave(settings, failed)
    leave(settings, 10**9)  # its export was deleted
    kept = leave(settings, alive)
    start_worker()
    wait_until(lambda: stored(settings) == [kept])
    # It goes as soon as that one is no longer at it, without a new start.
    admin.db.execute(update(Job).where(Job.id == alive).values(state=JobState.FAILED))
    admin.db.commit()
    wait_until(lambda: stored(settings) == [])


def test_what_is_left_of_a_job_that_is_given_up_goes(
    admin: Maker, start_worker: Work, settings: Settings
) -> None:
    export_id, job_id = ordered(admin, **running(minutes=3) | {"tries": 3})
    leave(settings, job_id)
    start_worker()
    wait_until(lambda: stored(settings) == [])
    assert admin.listed()[export_id]["error"] == "gave_up"


def test_what_is_left_goes_before_the_room_is_looked_at(
    admin: Maker, make_all: Make, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Also what was left since the worker started, and by an earlier try at the same job."""
    export_id, job_id = ordered(admin)
    there: list[list[Path]] = []
    look, typeset = everything.look_for_room, draft.typeset

    def leaves(*given: Any) -> Any:
        leave(settings, job_id)
        leave(settings, 10**9)
        return typeset(*given)

    def looks(*given: Any) -> None:
        there.append(unfinished(settings))
        look(*given)

    monkeypatch.setattr(everything, "typeset", leaves)
    monkeypatch.setattr(everything, "look_for_room", looks)
    make_all()
    ((path,),) = there  # its own, which is empty yet
    assert "left" not in path.name
    opened(admin, export_id)


@pytest.mark.parametrize(
    ("values", "goes"),
    [
        ({"state": JobState.FAILED}, True),
        ({}, True),
        (running(minutes=3), True),
        (running(seconds=5), False),  # its worker will notice, and removes it itself
    ],
)
def test_deleting_an_export_frees_what_its_job_left(
    admin: Maker, settings: Settings, values: Json, goes: bool
) -> None:
    if "seen_at" in values:  # the tests before this one took their time
        values = values | {"seen_at": datetime.now(UTC) - timedelta(seconds=180 if goes else 5)}
    export_id, job_id = ordered(admin, **values)
    left, other = leave(settings, job_id), leave(settings, job_id * 10 + 1)
    admin.call("DELETE", f"/{export_id}", status=204)
    assert stored(settings) == sorted([other] if goes else [left, other])


def zips(settings: Settings) -> list[str]:
    return [path for path in stored(settings) if path.endswith(".zip")]


@pytest.mark.parametrize("lost", [False, True])
def test_a_zip_that_no_export_got_goes_again(
    admin: Maker,
    start_worker: Work,
    make_all: Make,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
    lost: bool,
) -> None:
    """It has its name before the export has it. What comes between can fail."""
    export_id, _ = ordered(admin)
    put, was_there = files.Incoming.put, []

    def fails(self: files.Incoming) -> None:
        put(self)
        was_there.append(zips(settings))
        if lost:
            raise OperationalError("COMMIT", {}, Exception(2013), connection_invalidated=True)
        raise OSError(errno.ENOSPC, "full")

    with monkeypatch.context() as patch:
        patch.setattr(files.Incoming, "put", fails)
        working = start_worker()
        wait_until(lambda: was_there != [])
        assert len(was_there[0]) == 1
        wait_until(lambda: zips(settings) == [])
        working.end()
    assert admin.listed()[export_id]["state"] == ("running" if lost else "failed")
    # But one that another export has too stays.
    first, _ = ordered(admin)
    if lost:
        admin.db.execute(update(Job).values(state=JobState.FAILED).where(Job.state == "running"))
        admin.db.commit()
    make_all()
    kept = zips(settings)
    ordered(admin)
    with monkeypatch.context() as patch:
        patch.setattr(files.Incoming, "put", fails)
        working = start_worker()
        wait_until(lambda: len(was_there) == 2)
        ordered(admin)  # so that it has gone round once more
        wait_until(lambda: len(was_there) == 3)
        working.end()
    assert was_there[1] == zips(settings) == kept
    opened(admin, first)


def test_a_zip_that_is_just_being_stored_is_not_taken_for_a_left_one(
    admin: Maker, engine: Engine, root_engine: Engine, settings: Settings
) -> None:
    export_id, _ = ordered(admin)
    sha256 = hashlib.sha256(b"a zip").digest()
    path = files.path_of(settings.data_dir, sha256, ".zip")
    path.parent.mkdir(parents=True, exist_ok=True)

    def clear() -> bool:
        with Session(engine) as db:
            found = leftovers.clear(db, settings.data_dir)
            db.commit()
            return found

    with ThreadPoolExecutor(1) as pool, Session(engine) as storing:
        storing.execute(update(Export).where(Export.id == export_id).values(sha256=sha256))
        path.write_bytes(b"a zip")
        clearing = pool.submit(clear)
        wait_for_lock_waits(root_engine, 1)
        storing.commit()
        assert clearing.result(timeout=30) is False
    assert path.exists()


def test_what_is_damaged_is_said(admin: Maker, make_all: Make, settings: Settings) -> None:
    changed, gone = (sent(admin, settings, f"{n}.docx", n.encode()) for n in ("PK a", "PK b"))
    assert changed.sha256 is not None and gone.sha256 is not None
    sent_files.path_of(settings.data_dir, changed.sha256).write_bytes(b"PK ?")
    sent_files.path_of(settings.data_dir, gone.sha256).unlink()
    export_id, _ = ordered(admin)
    make_all()
    assert admin.listed()[export_id]["notices"] == ["file_missing:1", "file_damaged:1"]


def test_the_exports_before_it_stay_as_they_were(
    admin: Maker, pieces: dict[str, int], make_all: Make, settings: Settings
) -> None:
    orders = [admin.order(), admin.order(layout="word"), admin.order(pieces["loose"])]
    make_all()
    listed = admin.listed()
    contents = [admin.http.get(f"/api/exports/{key}/file").content for key in orders]
    admin.call("POST", "", EVERYTHING, 201)
    make_all()
    now = admin.listed()
    assert {key: now[key] for key in orders} == listed
    assert contents == [admin.http.get(f"/api/exports/{key}/file").content for key in orders]
    assert set(HANDLERS) >= {layout.value for layout in Layout}


# --- citations


KEYS = iter(f"{number:012}" for number in range(10**6))


def add_source(who: Maker, title: str, family: str, **more: Any) -> int:
    fields = {
        "title": title,
        "author": [{"given": "Ann", "family": family}],
        "issued": {"date-parts": [[1981]]},
    }
    body = {"kind": "book", "fields": fields, "note": "SECRETNOTE", "always_listed": False}
    answer = who.http.post("/api/sources", json=body | more | {"key": next(KEYS)})
    assert answer.status_code == 200, answer.text
    return int(answer.json()["id"])


def remove_source(who: Maker, source_id: int) -> None:
    assert who.http.post(f"/api/sources/{source_id}/remove").status_code == 200


ONLY = {"layout": "draft", "piece_ids": None, "only": "bibliography"}


def order_bibliography(who: Maker) -> int:
    return int(who.call("POST", "", ONLY, 201)["id"])


@pytest.fixture
def cited(admin: Maker) -> dict[str, int]:
    """Two chapters that cite, and four sources. One was removed, and one is not there."""
    rivers = add_source(admin, "Willow Water", "Marsh")
    barns = add_source(admin, "Old Barns", "Alder")
    add_source(admin, "Unread Letters", "Birch", always_listed=True)
    add_source(admin, "Nobody Cites This", "Crane")
    first, second = admin.add("One"), admin.add("Two")
    page_ = {"type": "page", "value": "45-47"}
    admin.put_text(
        first,
        doc(
            p("a", footnote("See ", source(rivers, locator=page_, prefix="esp. "), " for it.")),
            p("b", footnote(source(rivers))),
        ),
    )
    admin.put_text(
        second, doc(p("c", footnote(source(rivers), source(barns)), footnote(source(999))))
    )
    remove_source(admin, barns)
    return {"first": first, "second": second, "rivers": rivers, "barns": barns}


def test_a_draft_with_citations(admin: Maker, cited: dict[str, int], make_all: Make) -> None:
    whole, some = admin.order(), admin.order(cited["first"], cited["second"])
    make_all()
    pdf = admin.pdf(whole)
    printed = squash("".join(page_texts(pdf)))
    for words in (
        "1. See esp. Ann Marsh, Willow Water (1981), 45–47 for it.",  # noqa: RUF001
        "2. Marsh, Willow Water.",
        "1. Ann Marsh, Willow Water (1981); Ann Alder, Old Barns (1981).",
        "2. [source missing].",
    ):
        assert squash(words) in printed, words
    entries = "Alder, Ann. Old Barns. 1981. Birch, Ann."
    last = squash(page_texts(pdf)[-1])
    names = [last.index(squash(name)) for name in ("Alder", "Birch", "Marsh")]
    assert names == sorted(names) and squash(entries.split("Birch")[0]) in last
    assert "Nobody" not in printed and "SECRET" not in printed
    printed = squash("".join(page_texts(admin.pdf(some))))
    assert "1.SeeAnn" not in printed and "Birch" not in printed and "Bibliography" not in printed


def test_a_word_file_says_what_the_pdf_says(
    admin: Maker, cited: dict[str, int], make_all: Make
) -> None:
    """Also of a source that was removed, and of one that is not there."""
    orders = [admin.order(layout=layout) for layout in ("draft", "word", "word")]
    alone = int(admin.call("POST", "", ONLY | {"layout": "word"}, 201)["id"])
    make_all()
    printed = squash("".join(page_texts(admin.pdf(orders[0]))))
    data = admin.word(orders[1])
    assert admin.word(orders[2]) == data
    back = read(io.BytesIO(data))
    notes = ["".join(words for words, _ in runs) for runs in footnotes(data)]
    assert len(notes) == 4 and "[source missing]." in notes
    assert any("Old Barns" in words for words in notes)
    entries = [plain_text(entry.content, " ") for entry in back.bibliography]
    assert [words.split(",")[0] for words in entries] == ["Alder", "Birch", "Marsh"]
    for words in notes + entries:
        assert squash(words) in printed, words
    assert "Nobody" not in all_in(data) and "SECRET" not in all_in(data)
    only = read(io.BytesIO(admin.word(alone)))
    assert only.pieces == [] and only.bibliography == back.bibliography
    assert re.search(r", bibliography, \S+\.docx$", admin.file_name(alone))


def test_the_bibliography_alone(admin: Maker, cited: dict[str, int], make_all: Make) -> None:
    admin.look(title="The Whole Book")
    whole, alone = admin.order(), order_bibliography(admin)
    waiting = admin.listed()[alone]
    assert (waiting["only"], waiting["pieces"]) == ("bibliography", None)
    make_all()
    full, pdf = admin.pdf(whole), admin.pdf(alone)
    assert page_texts(pdf) == [page_texts(full)[-1]]
    assert page_texts(pdf)[0].split()[-1] != "1"
    assert admin.listed()[alone]["pages"] == 1
    assert re.fullmatch(
        r"The Whole Book, bibliography, \d{4}-\d\d-\d\d\.pdf", admin.file_name(alone)
    )
    assert "editing draft" in admin.file_name(whole)


def test_a_book_without_a_bibliography(admin: Maker, make_all: Make, db: Session) -> None:
    admin.refuse("no_bibliography", "POST", "", ONLY)
    piece_id = admin.add("One")
    source_id = add_source(admin, "Willow Water", "Marsh")
    admin.put_text(piece_id, doc(p("a", footnote(source(999)))))
    admin.refuse("no_bibliography", "POST", "", ONLY)
    assert admin.listed() == {}
    admin.put_text(piece_id, doc(p("a", footnote(source(source_id)))))
    gone = order_bibliography(admin)
    admin.put_text(piece_id, doc(p("a")))
    make_all()
    entry = admin.listed()[gone]
    assert (entry["state"], entry["error"]) == ("failed", "no_bibliography")
    # Chicago lists no letter that nobody could look up, which only the formatter knows.
    letter = add_source(admin, "", "Marsh", kind="letter")
    admin.put_text(piece_id, doc(p("a", footnote(source(letter)))))
    left_out, whole = order_bibliography(admin), admin.order()
    make_all()
    listed = admin.listed()
    assert listed[left_out]["error"] == "no_bibliography"
    assert "Bibliography" not in "".join(page_texts(admin.pdf(whole)))


def test_only_the_whole_book_has_a_bibliography(admin: Maker, cited: dict[str, int]) -> None:
    for wrong in (
        {"piece_ids": [cited["first"]], "only": "bibliography"},
        {"piece_ids": None, "only": "contents"},
        {"piece_ids": None, "only": True},
        {"only": "bibliography"},
    ):
        admin.refuse("invalid_request", "POST", "", {"layout": "draft"} | wrong)
        admin.refuse("invalid_request", "POST", "/checks", wrong)
    said = {"layout": "draft", "piece_ids": [cited["first"]], "only": None}
    assert admin.call("POST", "", said, 201)["only"] is None


def test_an_export_from_before_does_not_say_what_part_it_is(admin: Maker, db: Session) -> None:
    export_id = admin.order()
    db.execute(update(Export).values(scope={"pieces": None}))
    db.commit()
    assert admin.listed()[export_id]["only"] is None


def test_the_checks_of_citations(admin: Maker, cited: dict[str, int]) -> None:
    found = {
        check["code"]: check["places"]
        for check in admin.call("POST", "/checks", {"piece_ids": None})["checks"]
    }
    at = {
        "piece_id": cited["second"],
        "heading_id": None,
        "subject_id": None,
        "photo_id": None,
        "title": "Two",
    }
    assert found == {
        "source_removed": [at | {"source_id": cited["barns"], "excerpt": "Old Barns"}],
        "source_missing": [at | {"source_id": 999, "excerpt": "c"}],
        "no_title": [],
    }
    alone = admin.call("POST", "/checks", {"piece_ids": None, "only": "bibliography"})
    assert [check["code"] for check in alone["checks"]] == ["source_removed", "source_missing"]


# --- the index


def add_subject(who: Maker, name: str, *points: str) -> int:
    others = [{"name": other, "points": True} for other in points]
    body = {"kind": "person", "thing": None, "name": name, "others": others, "note": "SECRETNOTE"}
    answer = who.http.post("/api/subjects", json=body | {"key": next(KEYS)})
    assert answer.status_code == 200, answer.text
    return int(answer.json()["id"])


def change_subject(who: Maker, subject_id: int, how: str, body: Json | None = None) -> None:
    answer = who.http.post(f"/api/subjects/{subject_id}/{how}", json=body)
    assert answer.status_code == 200, answer.text


ONLY_INDEX = ONLY | {"only": "index"}


@pytest.fixture
def named(admin: Maker) -> dict[str, int]:
    """Two chapters that name three people. One of these is merged into another."""
    found = {
        "tom": add_subject(admin, "Avery, Thomas", "Tom"),
        "ann": add_subject(admin, "Berg, Ann"),
        "tommy": add_subject(admin, "Avery, Tommy"),
        "one": admin.add("One"),
        "two": admin.add("Two"),
    }
    said = {"type": "words", "content": [words_of("Ann", tag("c" * 12, found["ann"]))]}
    note = footnote(said)
    lone = stop("s" * 12, "SECRETSTOP") | {"marks": [tag("d" * 12, found["ann"], "at the mill")]}
    admin.put_text(
        found["one"],
        doc(p(words_of("Tom", tag("a" * 12, found["tom"])), " came.", note), p(lone, "x")),
    )
    admin.put_text(
        found["two"],
        doc(
            p(words_of("Tommy", tag("a" * 12, found["tommy"])), " left."),
            p(words_of("Ann", tag("b" * 12, found["ann"], listed=False)), " stayed."),
        ),
    )
    change_subject(admin, found["tommy"], "merge", {"into": found["tom"]})
    return found


def test_a_draft_with_an_index_and_the_index_alone(
    admin: Maker, named: dict[str, int], make_all: Make
) -> None:
    admin.look(title="The Whole Book")
    whole = admin.order()
    alone = int(admin.call("POST", "", ONLY_INDEX, 201)["id"])
    some = admin.order(named["one"], named["two"])
    waiting = admin.listed()[alone]
    assert (waiting["only"], waiting["pieces"]) == ("index", None)
    make_all()
    pdf = admin.pdf(whole)
    printed = page_texts(pdf)
    assert len(printed) == 5 and re.search(r"Index[ .]*5", printed[1])
    last = squash(printed[-1])
    assert "Avery,Thomas,3,4Berg,Ann,3n1atthemill,3Tom,seeAvery,Thomas" in last
    assert "Tommy" not in last and "SECRET" not in "".join(printed)
    assert page_texts(admin.pdf(alone)) == printed[-1:]
    assert re.fullmatch(r"The Whole Book, index, \d{4}-\d\d-\d\d\.pdf", admin.file_name(alone))
    # The chapters are the same without an index, but their pages are the first ones.
    assert [squash(page)[:-1] for page in page_texts(admin.pdf(some))] == [
        squash(page)[:-1] for page in printed[2:4]
    ]


def test_the_index_follows_what_becomes_of_a_record(
    admin: Maker, named: dict[str, int], make_all: Make
) -> None:
    change_subject(admin, named["tom"], "remove")
    whole = admin.order()
    make_all()
    last = squash(page_texts(admin.pdf(whole))[-1])
    assert "Avery" not in last and "Tom" not in last and "Berg,Ann" in last
    at = {"heading_id": None, "source_id": None, "photo_id": None, "subject_id": named["tom"]}
    name = {"excerpt": "Avery, Thomas"}
    for only in ({}, {"only": "index"}):
        found = admin.call("POST", "/checks", {"piece_ids": None} | only)
        assert found["has_index"] is True
        [removed] = [check for check in found["checks"] if check["code"] == "subject_removed"]
        assert removed["places"] == [
            {"piece_id": named["one"], "title": "One"} | at | name,
            {"piece_id": named["two"], "title": "Two"} | at | name,
        ]
    some = admin.call("POST", "/checks", {"piece_ids": [named["two"]]})
    assert some == {
        "checks": [],
        "has_index": True,
        "has_photos": False,
        "published": 0,
    }
    # Between asking for it and making it, the last one can go too.
    gone = int(admin.call("POST", "", ONLY_INDEX, 201)["id"])
    change_subject(admin, named["ann"], "remove")
    make_all()
    entry = admin.listed()[gone]
    assert (entry["state"], entry["error"]) == ("failed", "no_index")
    admin.refuse("no_index", "POST", "", ONLY_INDEX)
    assert admin.call("POST", "/checks", {"piece_ids": None})["has_index"] is False


def marks_and_words(data: bytes) -> tuple[list[tuple[str, str, str, str]], list[str]]:
    """The marks for the index with the words before each, and the words of every line and note."""
    marks, words = [], []
    for piece in read(io.BytesIO(data)).pieces:
        lines = [plain_text(line["content"], " ") for line in piece.text["content"]]
        said_in = {
            note["attrs"]["id"]: typed_in(note)
            for note in notes(piece.text["content"])
            if note["type"] == "footnote"
        }
        for mark in piece.index_marks:
            said = said_in[mark.at.note] if mark.at.note else lines[mark.at.block]
            marks.append((said[: mark.at.offset], mark.entry, mark.sub, mark.see))
        words += [piece.title, *lines, *said_in.values()]
    return marks, words


def test_the_word_file_has_marks_and_an_index_that_word_makes(
    admin: Maker, named: dict[str, int], make_all: Make
) -> None:
    admin.look(title="The Whole Book")
    whole, some = admin.order(layout="word"), admin.order(named["one"], layout="word")
    everything = int(admin.call("POST", "", EVERYTHING, 201)["id"])
    make_all()
    data = admin.word(whole)
    marks, words = marks_and_words(data)
    assert marks == [
        ("Tom", "Avery, Thomas", "", ""),
        ("Tom", "Tom", "", "Avery, Thomas"),
        ("Ann", "Berg, Ann", "", ""),  # in the note
        ("", "Berg, Ann", "at the mill", ""),
        ("Tommy", "Avery, Thomas", "", ""),
    ]
    [index] = [left for left in read(io.BytesIO(data)).left_out if left.kind == "index"]
    assert index.title == "Index"
    lines = ["Avery, Thomas", "Berg, Ann", "at the mill", "Tom, see Avery, Thomas"]
    assert index.words.split("\n") == lines
    assert "SECRET" not in all_in(data) and "Avery, Tommy" not in all_in(data)
    assert opened(admin, everything).read("The Whole Book.docx") == data
    # Only the whole book has one, and Word cannot make it without the book.
    assert marks_and_words(admin.word(some))[0] == []
    admin.refuse("invalid_request", "POST", "", ONLY_INDEX | {"layout": "word"})
    for name in ("tom", "ann"):
        change_subject(admin, named[name], "remove")
    without = admin.order(layout="word")
    make_all()
    assert marks_and_words(admin.word(without)) == ([], words)
    assert "INDEX" not in all_in(admin.word(without))


# --- published names

REAL = ("Avery", "Thomas", "Tom", "AVERY")


def publish(who: Maker, subject_id: int, published: str, **others: str) -> None:
    """Gives a person a published name, and the other names what stands in for them."""
    every = who.http.get("/api/subjects").json()["subjects"]
    [now] = [one for one in every if one["id"] == subject_id]
    body = {key: now[key] for key in ("kind", "thing", "name", "note")} | {
        "revision": now["revision"],
        "published": published,
        "others": [
            other | ({"published": others[other["name"]]} if other["name"] in others else {})
            for other in now["others"]
        ],
    }
    answer = who.http.put(f"/api/subjects/{subject_id}", json=body)
    assert answer.status_code == 200, answer.text


@pytest.fixture
def renamed(admin: Maker, named: dict[str, int]) -> dict[str, int]:
    """One of the people has a published name, and every place that names them is tagged. The
    record that was merged into theirs has "Tommy", which is one of their names now."""
    tom = named["tom"]
    quote = {
        "type": "blockquote",
        "content": [p("I told ", words_of("Thomas", tag("e" * 12, tom)), " to wait.")],
    }
    said = {"type": "words", "content": [words_of("Thomas Avery", tag("f" * 12, tom))]}
    admin.put_text(
        named["one"],
        doc(
            p(words_of("Tom", tag("a" * 12, tom)), " came, and ", footnote(said)),
            quote,
            p(words_of("Avery\u2019s", tag("g" * 12, tom, "at the mill")), " barn."),
        ),
    )
    publish(admin, tom, "Hale, Bertram", **{"Tom": "Bert", "Avery, Tommy": "Hale, Bertie"})
    return named


def ask(who: Maker, **more: Any) -> int:
    body = {"layout": "draft", "piece_ids": None} | more
    return int(who.call("POST", "", body, 201)["id"])


def test_a_draft_has_the_published_names(
    admin: Maker, renamed: dict[str, int], make_all: Make
) -> None:
    before = {key: (e.revision, e.text) for key, e in all_pieces(admin.db).items()}
    admin.look(title="The Whole Book", author="A. Writer")
    whole, silent = ask(admin, names="published"), ask(admin)
    alone, some = ask(admin, only="index"), ask(admin, piece_ids=[renamed["one"]])
    real = ask(admin, names="real")
    make_all()
    pdf = admin.pdf(whole)
    printed = page_texts(pdf)
    every = "".join(printed)
    assert not [name for name in REAL if name in every or name in str(pdf.metadata)]
    assert NAMES_NOTE in printed[1] and "Contents" in printed[2]
    for words in ("Bert came", "I told Bertram to wait.", "Bertram Hale", "Hale\u2019s barn"):
        assert squash(words) in squash(every), words
    last = squash(printed[-1])
    assert re.search(r"Index[ .]*6", printed[2])
    # In the order of the published names, and with nothing that points from a real one.
    assert "IndexBert,seeHale,BertramHale,Bertram,4,4n1,5atthemill,4" in last
    assert page_texts(admin.pdf(silent)) == printed
    assert page_texts(admin.pdf(alone)) == printed[-1:]
    assert NAMES_NOTE not in "".join(page_texts(admin.pdf(some)))
    assert "Bertcame" in squash("".join(page_texts(admin.pdf(some))))
    # With the real names, it is the book as it is written.
    every = "".join(page_texts(admin.pdf(real)))
    assert squash("Thomas Avery") in squash(every) and "Hale" not in every
    assert NAMES_NOTE not in every
    listed = admin.listed()
    assert [listed[one]["names"] for one in (whole, silent, alone, some, real)] == [
        *["published"] * 4,
        "real",
    ]
    assert re.fullmatch(
        r"The Whole Book, editing draft, real names, \d{4}-\d\d-\d\d\.pdf", admin.file_name(real)
    )
    assert "names" not in admin.file_name(whole)
    assert before == {key: (e.revision, e.text) for key, e in all_pieces(admin.db).items()}


def test_no_part_of_a_word_file_has_a_real_name(
    admin: Maker, renamed: dict[str, int], make_all: Make
) -> None:
    admin.look(title="The Whole Book")
    whole, real = ask(admin, layout="word"), ask(admin, layout="word", names="real")
    everything = int(admin.call("POST", "", EVERYTHING, 201)["id"])
    make_all()
    data = admin.word(whole)
    assert not [name for name in REAL if name in all_in(data)]
    marks, words = marks_and_words(data)
    assert ("Bert", "Hale, Bertram", "", "") in marks and "Bert came, and " in words
    assert ("Bert", "Bert", "", "Hale, Bertram") in marks
    assert NAMES_NOTE in all_in(data)
    # A copy of everything is what is written here.
    assert opened(admin, everything).read("The Whole Book.docx") == admin.word(real)
    assert "Avery, Thomas" in all_in(admin.word(real)) and "Hale" not in all_in(admin.word(real))
    assert admin.listed()[everything]["names"] is None
    admin.refuse("invalid_request", "POST", "", EVERYTHING | {"names": "real"})
    admin.refuse("invalid_request", "POST", "", ONLY_INDEX | {"names": "both"})


def test_the_note_about_changed_names(
    admin: Maker, renamed: dict[str, int], make_all: Make
) -> None:
    admin.look(names_note="Not every name is real.")
    own = ask(admin)
    make_all()
    admin.look(names_note="")
    none = ask(admin)
    make_all()
    assert "Not every name is real." in page_texts(admin.pdf(own))[1]
    assert len(admin.pdf(none).pages) == len(admin.pdf(own).pages) - 1
    # Nor when nobody in the book has another name.
    admin.look(names_note=NAMES_NOTE)
    admin.put_text(renamed["one"], doc(p("words")))
    admin.put_text(renamed["two"], doc(p("words")))
    unchanged = ask(admin)
    make_all()
    assert NAMES_NOTE not in "".join(page_texts(admin.pdf(unchanged)))


def test_the_checks_say_where_a_real_name_is_left(admin: Maker, renamed: dict[str, int]) -> None:
    def found(**more: Any) -> dict[str, list[Json]]:
        answer = admin.call("POST", "/checks", {"piece_ids": None} | more)
        assert answer["published"] == 1
        return {check["code"]: check["places"] for check in answer["checks"]}

    admin.look(title="The Whole Book")
    assert found() == {}
    tom = renamed["tom"]
    book = add_source(admin, "The Avery Barn", "Marsh", always_listed=True)
    three = admin.add("The Averys")
    admin.put_text(three, doc(h(1, A, "Before"), p("Then Thomas Avery left.")))
    admin.look(title="The Avery House")
    none = {
        "piece_id": None,
        "heading_id": None,
        "source_id": None,
        "subject_id": None,
        "photo_id": None,
    }
    now = found()
    assert now["name_untagged"] == [
        none
        | {
            "piece_id": three,
            "heading_id": A,
            "subject_id": tom,
            "title": "The Averys",
            "excerpt": "Then Thomas Avery left.",
        }
    ]
    assert now["name_out_of_reach"][-1] == none | {
        "title": "The Avery House",
        "excerpt": "The Avery House",
    }
    assert now["source_names_person"] == [
        none | {"source_id": book, "title": "The Avery Barn", "excerpt": "The Avery Barn"}
    ]
    assert found(names="real") == {}
    assert set(found(only="bibliography")) == {"source_names_person"}
    assert found(only="index") == {}
    assert set(found(piece_ids=[renamed["one"]])) == {"name_out_of_reach"}
    # Somebody else in the book is called that already.
    add_subject(admin, "Hale, Bertram")
    [taken] = found(only="index")["stand_in_taken"]
    assert taken == none | {
        "subject_id": tom,
        "title": "Avery, Thomas",
        "excerpt": "Hale, Bertram",
    }


@pytest.fixture
def fake_node(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    """Stands in for Node, says where it runs, and never ends."""
    folder, said = tmp_path / "bin", tmp_path / "node-pid"
    folder.mkdir()
    (folder / "node").write_text(
        f"#!/bin/sh\necho $$ >{said}.part\nmv {said}.part {said}\nexec sleep 100\n"
    )
    (folder / "node").chmod(0o755)
    with monkeypatch.context() as patch:
        patch.setenv("PATH", f"{folder}{os.pathsep}{os.environ['PATH']}")
        yield said


@pytest.mark.parametrize("layout", ["draft", "word"])
def test_a_worker_told_to_stop_leaves_no_formatter(
    admin: Maker, cited: dict[str, int], start_worker: Work, fake_node: Path, layout: str
) -> None:
    export_id = admin.order(layout=layout)
    working = start_worker()
    wait_until(fake_node.exists)
    pid = int(fake_node.read_text())
    assert is_running(pid)
    working.end()
    wait_until(lambda: not is_running(pid))
    assert admin.listed()[export_id]["state"] == "waiting"


def test_a_formatter_that_hangs_leaves_nothing_and_the_worker_goes_on(
    admin: Maker,
    cited: dict[str, int],
    make_all: Make,
    fake_node: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(draft, "MOST_SECONDS", 3.0)
    first = admin.order()
    make_all()
    pid = int(fake_node.read_text())
    wait_until(lambda: not is_running(pid))
    assert admin.listed()[first]["error"] == "took_too_long"
    # And one that fails, after which the same worker makes what cites nothing.
    node = fake_node.parent / "bin" / "node"
    node.write_text("#!/bin/sh\nexit 1\n")
    failed = admin.order()
    plain = admin.order(admin.chapter("Plain", p("words")))
    monkeypatch.setattr(draft, "MOST_SECONDS", 600.0)
    make_all()
    listed = admin.listed()
    assert (listed[failed]["state"], listed[failed]["error"]) == ("failed", "citations_failed")
    assert listed[plain]["state"] == "done"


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
    assert "joined" in (all_pieces(admin.db)[second].came_from or {})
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


def test_equal_word_files_share_one_too_and_a_pdf_stays(
    admin: Maker, make_all: Make, settings: Settings
) -> None:
    admin.chapter("One", p("same"))
    pdf, first, second = admin.order(), *(admin.order(layout="word") for _ in range(2))
    make_all()
    assert sorted(path.rpartition(".")[2] for path in stored(settings)) == ["docx", "pdf"]
    admin.call("DELETE", f"/{first}", status=204)
    admin.word(second)
    admin.call("DELETE", f"/{second}", status=204)
    assert [path.rpartition(".")[2] for path in stored(settings)] == ["pdf"]
    admin.pdf(pdf)


def test_a_word_file_deleted_while_the_formatter_runs_leaves_nothing(
    admin: Maker,
    cited: dict[str, int],
    start_worker: Work,
    settings: Settings,
    fake_node: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(worker, "KEEP_SECONDS", 0.5)
    export_id = admin.order(layout="word")
    start_worker()
    wait_until(fake_node.exists)
    pid = int(fake_node.read_text())
    admin.call("DELETE", f"/{export_id}", status=204)
    wait_until(lambda: not is_running(pid))
    assert admin.listed() == {} and stored(settings) == []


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
    before = {key: (e.revision, e.text) for key, e in all_pieces(admin.db).items()}
    assert admin.call("POST", "/checks", {"piece_ids": None}) == {
        "checks": [
            {
                "code": "come_back",
                "count": 1,
                "places": [
                    {
                        "piece_id": one,
                        "heading_id": A,
                        "source_id": None,
                        "subject_id": None,
                        "photo_id": None,
                        "title": "One",
                        "excerpt": "here",
                    },
                ],
            },
            {
                "code": "nothing_written",
                "count": 1,
                "places": [
                    {
                        "piece_id": two,
                        "heading_id": None,
                        "source_id": None,
                        "subject_id": None,
                        "photo_id": None,
                        "title": "Two",
                        "excerpt": "",
                    }
                ],
            },
            {"code": "no_title", "count": 1, "places": []},
        ],
        "has_index": False,
        "has_photos": False,
        "published": 0,
    }
    some = admin.call("POST", "/checks", {"piece_ids": [two]})
    assert [check["code"] for check in some["checks"]] == ["nothing_written"]
    assert before == {key: (e.revision, e.text) for key, e in all_pieces(admin.db).items()}
    assert admin.listed() == {}


# --- the look


def test_the_layout_and_its_defaults(admin: Maker, helper: Maker) -> None:
    default = {
        "look": "open",
        "page_size": "6x9",
        "title": "",
        "subtitle": "",
        "author": "",
        "names_note": NAMES_NOTE,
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
        for name in ("title", "subtitle", "author", "names_note"):
            admin.refuse("bad_title", "PUT", "/layout", changed | {name: title})
    assert helper.call("GET", "/layout") == now | {"title": ""}
    # A page from before there was a note says nothing of it, and does not change it.
    assert admin.look(names_note=" Not all names are real. ")["names_note"].startswith("Not all")
    assert admin.call("PUT", "/layout", changed)["names_note"] == "Not all names are real."
    assert admin.look(names_note=" ")["names_note"] == ""
    assert admin.call("PUT", "/layout", changed | {"names_note": None})["names_note"] == ""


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


def test_pages_with_citations_change_with_the_sources(admin: Maker, typeset: list[Any]) -> None:
    source_id = add_source(admin, "Willow Water", "Marsh")
    piece_id = admin.add("One")
    admin.put_text(piece_id, doc(p("word " * 60, footnote(source(source_id)))))
    seen = [page(admin)[1]]
    assert page(admin)[1] == seen[0] and len(typeset) == 1

    before = admin.http.get("/api/sources").json()["sources"][0]
    kept = ("revision", "kind", "note", "always_listed")
    body = {name: before[name] for name in kept} | {"fields": {"title": "Dry Land"}}
    assert admin.http.put(f"/api/sources/{source_id}", json=body).status_code == 200
    seen.append(page(admin)[1])
    # Another source, too: the first name of an author can depend on it.
    add_source(admin, "Old Barns", "Alder")
    seen.append(page(admin)[1])
    assert admin.http.put("/api/sources/edition", json={"edition": "17"}).status_code == 200
    seen.append(page(admin)[1])
    assert len(typeset) == 4
    assert seen[0] != seen[1] == seen[2]
    page(admin)
    assert len(typeset) == 4


def test_pages_whose_formatter_hangs_or_fails(
    admin: Maker, cited: dict[str, int], fake_node: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    admin.put_text(cited["first"], doc(p("word " * 60, footnote(source(cited["rivers"])))))
    monkeypatch.setattr(pictures, "MOST_SECONDS", 3.0)
    assert page(admin) == (503, b'{"error":"busy"}')
    pid = int(fake_node.read_text())
    wait_until(lambda: not is_running(pid))
    (fake_node.parent / "bin" / "node").write_text("#!/bin/sh\nexit 1\n")
    assert page(admin) == (500, b'{"error":"citations_failed"}')


def test_no_more_than_24_pictures_are_kept(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(pictures, "_typeset", lambda *_: [b"1", b"2"])
    kept = pictures.Pictures()
    shown = [pictures.Shown("open", "6x9", 1, n, 1, "", "", None) for n in range(13)]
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
    monkeypatch.setattr(
        typesetting,
        "start",
        lambda *_: subprocess.Popen(FAILS),
    )
    assert admin.call("GET", "/pages/open/6x9/1", status=500) == {"error": "typesetting_failed"}
