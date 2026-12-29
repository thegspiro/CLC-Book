"""Sending a Word file through HTTP, and reading it with the worker's own loop."""

import errno
import hashlib
import io
import os
import sys
import threading
import types
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select, text, update
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from clcbook import transfer
from clcbook.app import create_app
from clcbook.config import Settings
from clcbook.exports import jobs, worker
from clcbook.exports.worker import HANDLERS
from clcbook.models import Import, Job, JobState, Role, Source
from clcbook.transfer import files, reading_job, routes, saved
from clcbook.word import reader
from clcbook.word.model import Book, WordError
from tests.integration.conftest import NOW, wait_for_lock_waits
from tests.integration.test_outline import Json, Writer, everything
from tests.integration.test_restore_guards import wait_until
from tests.integration.test_worker import Worker
from tests.word_files import note_ref, par, picture, png, run, word_file

PARTIAL = ".clcbook-partial"  # what backups leave out: ops/backup/common.sh


@dataclass(frozen=True)
class Known:
    id: int
    kind: str
    fields: Json


@dataclass(frozen=True)
class Work:
    key: str
    fields: Json


@dataclass(frozen=True)
class Proposal:
    note: str
    work: str


class Matching:
    """In place of clcbook.transfer.matching, which has tests of its own."""

    def __init__(self) -> None:
        self.known: list[list[Known]] = []

    def match(self, book: Book, known: list[Known]) -> tuple[list[Work], list[Proposal]]:
        self.known.append(known)
        work = Work("a" * 12, {"title": "A Made-Up Title"})
        return [work], [Proposal("n" * 12, work.key)]


@pytest.fixture(autouse=True)
def matching(monkeypatch: pytest.MonkeyPatch) -> Matching:
    stand_in = Matching()
    module = types.SimpleNamespace(Known=Known, match=stand_in.match)
    monkeypatch.setitem(sys.modules, "clcbook.transfer.matching", module)
    monkeypatch.setattr(transfer, "matching", module, raising=False)
    return stand_in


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


class Sender(Writer):
    """Someone signed in, who sends Word files."""

    def call(self, method: str, path: str = "", status: int = 200, **more: Any) -> Any:
        answer = self.http.request(method, f"/api/imports{path}", **more)
        assert answer.status_code == status, (answer.status_code, answer.text[:200])
        return answer.json() if answer.content else None

    def begin(self, size: int, name: str = "made-up.docx") -> int:
        body = {"file_name": name, "bytes": size}
        return int(self.call("POST", "", 201, json=body)["id"])

    def put(self, import_id: int, at: int, chunk: bytes, status: int = 200) -> Any:
        return self.call("PUT", f"/{import_id}/file?at={at}", status, content=chunk)

    def send(self, content: bytes) -> int:
        import_id = self.begin(len(content))
        assert self.put(import_id, 0, content) == {"received": len(content)}
        return import_id

    def current(self) -> Json:
        found: Json = self.call("GET", "/current")["import"]
        return found


@pytest.fixture
def admin(app: FastAPI, db: Session) -> Sender:
    return Sender(app, db, Role.ADMIN)


Work_ = Callable[[], Worker]
Make = Callable[[], None]


@pytest.fixture
def start_worker(
    settings: Settings, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Work_]:
    monkeypatch.setattr(worker, "LOOK_SECONDS", 0.1)
    begun: list[Worker] = []

    def start() -> Worker:
        begun.append(Worker(settings, HANDLERS, tmp_path / "alive"))
        return begun[-1]

    yield start
    for one in begun:
        one.end()


@pytest.fixture
def read_all(engine: Engine, start_worker: Work_) -> Make:
    """Runs the worker until nothing is left to do."""

    def unfinished() -> int:
        with Session(engine) as db:
            states = (JobState.WAITING, JobState.RUNNING)
            return len(db.scalars(select(Job.id).where(Job.state.in_(states))).all())

    def read() -> None:
        working = start_worker()
        wait_until(lambda: unfinished() == 0)
        working.end()

    return read


def stored(settings: Settings) -> set[str]:
    data = settings.data_dir
    return {str(path.relative_to(data)) for path in data.rglob("*") if path.is_file()}


def job_count(db: Session) -> int:
    db.rollback()
    return len(db.scalars(select(Job.id)).all())


def found_in(db: Session, import_id: int) -> saved.Saved:
    db.rollback()
    blob = db.scalar(select(Import.found).where(Import.id == import_id))
    assert blob is not None
    return saved.load(blob)


def made_up(**more: Any) -> bytes:
    body = par("One", "Heading1") + par(run("Words") + note_ref(1)) + par(picture())
    return word_file(body, {1: par("Smith, 45.")}, **more).getvalue()


# --- sending


def test_a_file_in_pieces(admin: Sender, db: Session, settings: Settings) -> None:
    assert admin.call("GET", "/current") == {"import": None}
    whole = os.urandom(2500)
    import_id = admin.begin(len(whole))
    begun = admin.current()
    assert begun == {
        "id": import_id,
        "file_name": "made-up.docx",
        "bytes": 2500,
        "received": 0,
        "state": "sending",
        "error": None,
        "created_at": begun["created_at"],
        "brought_in_at": None,
        "stayed": [],
    }
    assert admin.put(import_id, 0, whole[:1000]) == {"received": 1000}
    assert admin.put(import_id, 0, whole[:1000]) == {"received": 1000}  # its answer was lost
    assert admin.put(import_id, 1500, whole[1500:], 409) == {"error": "wrong_place"}
    assert admin.current() == begun | {"received": 1000}
    # The server starts again.
    other = create_app(settings)
    admin.http = TestClient(
        other, base_url=admin.http.base_url, headers=admin.http.headers, cookies=admin.http.cookies
    )
    assert admin.put(import_id, 1000, whole[1000:2000]) == {"received": 2000}
    assert stored(settings) == {f"imports/{PARTIAL}/{import_id}.docx"}
    assert job_count(db) == 0
    for _ in range(2):
        assert admin.put(import_id, 2000, whole[2000:]) == {"received": 2500}
        assert admin.current() == begun | {"received": 2500, "state": "reading"}
        assert job_count(db) == 1
    sha256 = hashlib.sha256(whole)
    assert stored(settings) == {f"imports/{sha256.hexdigest()}.docx"}
    assert files.path_of(settings.data_dir, sha256.digest()).read_bytes() == whole
    other.state.engine.dispose()


def test_the_last_piece_sent_twice_at_once_makes_one_job(
    admin: Sender, db: Session, engine: Engine, root_engine: Engine, settings: Settings
) -> None:
    import_id = admin.begin(4)
    admin.put(import_id, 0, b"ab")
    with ThreadPoolExecutor(2) as pool:
        with engine.connect() as holder:
            holder.execute(text("SELECT id FROM imports FOR UPDATE")).all()
            sent = [pool.submit(admin.put, import_id, 2, b"cd") for _ in range(2)]
            wait_for_lock_waits(root_engine, 2)
            holder.rollback()
        assert [each.result(30) for each in sent] == [{"received": 4}] * 2
    assert job_count(db) == 1
    assert stored(settings) == {f"imports/{hashlib.sha256(b'abcd').hexdigest()}.docx"}


def test_a_server_that_stops_at_the_very_end_loses_nothing(
    admin: Sender, db: Session, settings: Settings
) -> None:
    import_id = admin.begin(4)
    files.append(settings.data_dir, import_id, 0, b"abcd")  # and no word of it in the database
    now = admin.current()
    assert (now["state"], now["received"]) == ("sending", 4)
    assert admin.put(import_id, 4, b"") == {"received": 4}
    assert (admin.current()["state"], job_count(db)) == ("reading", 1)


def test_a_database_that_fails_at_the_very_end_loses_nothing(
    admin: Sender, db: Session, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    def gone(*_: Any) -> None:
        raise OperationalError("", {}, Exception(1053, "shutting down"))

    import_id = admin.begin(4)
    admin.put(import_id, 0, b"ab")
    with monkeypatch.context() as patch:
        patch.setattr(jobs, "add", gone)
        assert admin.put(import_id, 2, b"cd", 503) == {"error": "unavailable"}
    now = admin.current()
    assert (now["state"], now["received"]) == ("sending", 4)
    assert admin.put(import_id, 4, b"") == {"received": 4}
    assert (admin.current()["state"], job_count(db)) == ("reading", 1)
    kept = settings.data_dir / "imports" / f"{hashlib.sha256(b'abcd').hexdigest()}.docx"
    assert stored(settings) == {str(kept.relative_to(settings.data_dir))}
    assert kept.read_bytes() == b"abcd"


def test_what_is_refused(admin: Sender, db: Session, settings: Settings) -> None:
    def ask(body: Any, status: int) -> Any:
        return admin.call("POST", "", status, json=body)

    assert ask({"file_name": "a", "bytes": 100_000_001}, 413) == {"error": "too_big"}
    assert ask({"file_name": "a", "bytes": 0}, 422) == {"error": "not_word"}
    for body in (
        {"file_name": "a"},
        {"file_name": "a", "bytes": -1},
        {"file_name": "a", "bytes": "4"},
        {"file_name": 4, "bytes": 4},
        {"file_name": "a", "bytes": 4, "more": 1},
    ):
        assert ask(body, 422) == {"error": "invalid_request"}
    assert admin.call("GET", "/current") == {"import": None}
    import_id = admin.begin(100_000_000)
    assert admin.put(import_id, 0, bytes(1_000_001), 413) == {"error": "too_large"}
    assert admin.put(import_id, 99_999_999, b"ab", 409) == {"error": "wrong_place"}
    assert admin.put(import_id, 0, bytes(1_000_000)) == {"received": 1_000_000}
    assert admin.put(import_id, 999_999, b"ab", 409) == {"error": "other_file"}
    for at in ("-1", "x", ""):
        answer = admin.call("PUT", f"/{import_id}/file?at={at}", 422, content=b"a")
        assert answer == {"error": "invalid_request"}
    assert admin.put(import_id + 1, 0, b"a", 404) == {"error": "not_found"}
    admin.call("POST", f"/{import_id + 1}/discard", 404)
    admin.call("GET", f"/{import_id}/pictures/0", 404)
    assert admin.current()["received"] == 1_000_000
    assert job_count(db) == 0


def test_going_on_with_a_file_that_differs_earlier_is_refused(admin: Sender) -> None:
    whole = bytes(range(200))
    import_id = admin.begin(len(whole))
    admin.put(import_id, 0, whole[:150])

    def go_on(before: str, status: int = 200) -> Any:
        path = f"/{import_id}/file?at=100&before={before}"
        return admin.call("PUT", path, status, content=whole[100:])

    # Another state of the same file: only what is not sent again is different.
    changed = b"x" + whole[1:100]
    assert go_on(hashlib.sha256(changed).hexdigest(), 409) == {"error": "other_file"}
    for wrong in ("", "abc", "G" * 64):
        assert go_on(wrong, 422) == {"error": "invalid_request"}
    assert admin.current()["received"] == 150
    assert go_on(hashlib.sha256(whole[:100]).hexdigest()) == {"received": 200}


def test_a_piece_that_says_it_is_json_is_taken_as_it_is(admin: Sender) -> None:
    import_id = admin.begin(3)
    json = {"Content-Type": "application/json"}
    assert admin.call("PUT", f"/{import_id}/file?at=0", content=b"{]", headers=json) == {
        "received": 2
    }


def test_the_name_of_the_file_never_reaches_the_drive(admin: Sender, settings: Settings) -> None:
    for name, shown in (("../../a\n.docx", "a.docx"), ("x" * 300, "x" * 255), ("/", "Word file")):
        import_id = admin.begin(4, name)
        assert admin.current()["file_name"] == shown
        admin.put(import_id, 0, b"ab")
        assert stored(settings) == {f"imports/{PARTIAL}/{import_id}.docx"}
        admin.call("POST", f"/{import_id}/discard", 204)


def test_one_import_at_a_time(admin: Sender, db: Session, settings: Settings) -> None:
    body = {"file_name": "two.docx", "bytes": 4}
    first = admin.begin(4)
    admin.put(first, 0, b"ab")
    assert admin.call("POST", "", 409, json=body) == {"error": "import_exists"}
    for _ in range(2):
        admin.call("POST", f"/{first}/discard", 204)
    assert stored(settings) == set()
    assert admin.call("GET", "/current") == {"import": None}
    assert admin.put(first, 2, b"cd", 404) == {"error": "not_found"}
    second = admin.send(b"abcd")
    assert admin.call("POST", "", 409, json=body) == {"error": "import_exists"}
    db.execute(update(Import).where(Import.id == second).values(brought_in_at=NOW))
    db.commit()
    assert admin.current()["state"] == "brought_in"
    assert admin.call("POST", f"/{second}/discard", 409) == {"error": "brought_in"}
    third = admin.begin(4)
    assert admin.current()["id"] == third
    # What is discarded was only on its way, so the one that is in the book is there again.
    admin.call("POST", f"/{third}/discard", 204)
    assert admin.current()["id"] == second


def test_two_who_begin_at_once(
    admin: Sender, app: FastAPI, db: Session, engine: Engine, root_engine: Engine
) -> None:
    others = [admin, Sender(app, db, Role.ADMIN)]
    body = {"file_name": "a", "bytes": 4}
    with ThreadPoolExecutor(2) as pool:
        with engine.connect() as holder:
            holder.execute(text("SELECT version_num FROM alembic_version FOR UPDATE")).all()
            sent = [pool.submit(each.http.post, "/api/imports", json=body) for each in others]
            wait_for_lock_waits(root_engine, 2)
            holder.rollback()
        assert sorted(each.result(30).status_code for each in sent) == [201, 409]


def test_a_file_from_before_a_restore_is_not_gone_on_with(
    admin: Sender, settings: Settings
) -> None:
    first = admin.begin(4)
    admin.call("POST", f"/{first}/discard", 204)
    # A restore gives higher numbers from then on, so the second would never be asked for again.
    for number in (first + 1, first + 1000):
        files.append(settings.data_dir, number, 0, b"XX")
    assert admin.begin(4) == first + 1
    assert admin.current()["received"] == 0
    assert stored(settings) == set()


@pytest.mark.parametrize("role", [Role.CONTRIBUTOR, Role.REVIEWER, None])
def test_only_an_admin_may(app: FastAPI, db: Session, admin: Sender, role: Role | None) -> None:
    import_id = admin.begin(4)
    person = Sender(app, db, role or Role.ADMIN)
    if role is None:
        person.http.cookies.clear()
    status, code = (403, "not_allowed") if role else (401, "not_signed_in")
    for method, path, more in (
        ("POST", "", {"json": {"file_name": "a", "bytes": 4}}),
        ("GET", "/current", {}),
        ("PUT", f"/{import_id}/file?at=0", {"content": b"ab"}),
        ("POST", f"/{import_id}/discard", {}),
        ("GET", f"/{import_id}/pictures/0", {}),
    ):
        assert person.call(method, path, status, **more) == {"error": code}
    assert admin.current()["received"] == 0


def test_no_room_while_sending(admin: Sender, monkeypatch: pytest.MonkeyPatch) -> None:
    def full(*_: Any) -> None:
        raise OSError(errno.ENOSPC, "full")

    import_id = admin.begin(4)
    admin.put(import_id, 0, b"ab")
    with monkeypatch.context() as patch:
        patch.setattr(os, "fsync", full)
        assert admin.put(import_id, 2, b"cd", 507) == {"error": "no_room"}
    assert admin.current()["received"] == 2
    assert admin.put(import_id, 2, b"cd") == {"received": 4}


# --- reading


def test_a_file_is_read(
    admin: Sender, db: Session, read_all: Make, settings: Settings, matching: Matching
) -> None:
    for removed_at in (None, NOW):
        db.add(
            Source(
                made_key="k" * 11 + ("1" if removed_at else "2"),
                kind="book",
                fields={"title": "Kept"},
                note="",
                always_listed=False,
                revision=0,
                created_at=NOW,
                updated_at=NOW,
                removed_at=removed_at,
            )
        )
    db.commit()
    before = everything(db)
    content = made_up()  # once, as the time is in it
    import_id = admin.send(content)
    read_all()
    assert (admin.current()["state"], admin.current()["error"]) == ("ready", None)
    found = found_in(db, import_id)
    assert [piece.title for piece in found.book.pieces] == ["One"]
    assert found.works == [{"key": "a" * 12, "fields": {"title": "A Made-Up Title"}}]
    assert found.proposals == [{"note": "n" * 12, "work": "a" * 12}]
    assert [[(each.kind, each.fields) for each in known] for known in matching.known] == [
        [("book", {"title": "Kept"})]
    ]
    assert found.pictures == [f"{hashlib.sha256(png()).hexdigest()}.png"]
    kept = hashlib.sha256(content).hexdigest()
    assert stored(settings) == {f"imports/{kept}.docx", f"pictures/{found.pictures[0]}"}
    assert everything(db) == before == {}


def test_pictures(admin: Sender, read_all: Make, settings: Settings) -> None:
    kinds: dict[str, bytes] = {
        "one.png": png(),
        "two.jpg": b"\xff\xd8\xff\xe0 made up",
        "three.gif": b"GIF89a made up",
        "four.svg": b"<svg onload='alert(1)'/>",
        "five.png": b"<script>alert(1)</script>",
    }
    links = {f"r{n}": ("image", f"media/{name}") for n, name in enumerate(kinds)}
    pictures = [par(picture(key)) for key in links]
    body = par("One", "Heading1") + "".join(pictures[:2]) + par("Two", "Heading1")
    parts: dict[str, str | bytes] = {f"word/media/{name}": data for name, data in kinds.items()}
    content = word_file(body + "".join(pictures[2:]), None, parts, links).getvalue()
    import_id = admin.send(content)
    read_all()
    given = list(kinds.values())
    for n, content_type in enumerate(("image/png", "image/jpeg", "image/gif")):
        answer = admin.http.get(f"/api/imports/{import_id}/pictures/{n}")
        assert (answer.status_code, answer.content) == (200, given[n])
        assert answer.headers["content-type"] == content_type
        assert answer.headers["x-content-type-options"] == "nosniff"
    for n in (3, 4):
        answer = admin.call("GET", f"/{import_id}/pictures/{n}", 404)
        assert answer == {"error": "cannot_be_shown"}
    assert admin.call("GET", f"/{import_id}/pictures/5", 404) == {"error": "not_found"}
    admin.call("GET", f"/{import_id}/pictures/-1", 422)
    (settings.data_dir / "pictures" / f"{hashlib.sha256(png()).hexdigest()}.png").unlink()
    assert admin.call("GET", f"/{import_id}/pictures/0", 404) == {"error": "file_gone"}
    admin.call("POST", f"/{import_id}/discard", 204)
    assert admin.call("GET", f"/{import_id}/pictures/1", 404) == {"error": "not_found"}


@pytest.mark.parametrize(
    ("content", "code"),
    [
        (b"only words", "not_word"),
        (bytes.fromhex("d0cf11e0a1b11ae1") + bytes(600), "old_or_locked"),
        (made_up(parts={"word/document.xml": "<cut"}), "damaged"),
    ],
)
def test_a_file_that_cannot_be_read(
    admin: Sender, read_all: Make, content: bytes, code: str
) -> None:
    import_id = admin.send(content)
    read_all()
    assert (admin.current()["state"], admin.current()["error"]) == ("failed", code)
    admin.call("POST", f"/{import_id}/discard", 204)
    admin.send(made_up())
    read_all()
    assert admin.current()["state"] == "ready"


def test_too_much(admin: Sender, read_all: Make, monkeypatch: pytest.MonkeyPatch) -> None:
    def refuse(_: Any) -> Book:
        raise WordError("too_big")

    import_id = admin.send(made_up())
    with monkeypatch.context() as patch:
        patch.setattr(reader, "read", refuse)
        read_all()
    assert (admin.current()["state"], admin.current()["error"]) == ("failed", "too_big")
    admin.call("POST", f"/{import_id}/discard", 204)
    admin.send(made_up())
    monkeypatch.setattr(reading_job, "MOST_FOUND", 100)
    read_all()
    assert (admin.current()["state"], admin.current()["error"]) == ("failed", "too_big")


def test_the_most_that_may_be_found_can_be_stored(
    admin: Sender, db: Session, read_all: Make, monkeypatch: pytest.MonkeyPatch
) -> None:
    blob = os.urandom(reading_job.MOST_FOUND)
    import_id = admin.send(made_up())
    monkeypatch.setattr(saved, "dump", lambda *_: blob)
    read_all()
    assert admin.current()["state"] == "ready"
    assert db.scalar(select(Import.found).where(Import.id == import_id)) == blob


@pytest.mark.parametrize("number", [errno.ENOSPC, errno.EDQUOT])
def test_no_room_for_the_pictures(
    admin: Sender,
    read_all: Make,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
    number: int,
) -> None:
    def full(*_: Any) -> None:
        raise OSError(number, "full")

    admin.send(made_up())
    kept = stored(settings)
    monkeypatch.setattr(os, "fsync", full)
    read_all()
    assert (admin.current()["state"], admin.current()["error"]) == ("failed", "no_room")
    assert stored(settings) == kept


def test_a_worker_that_is_gone_and_the_next_keep_one_result(
    admin: Sender, db: Session, engine: Engine, read_all: Make, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The first is away for so long that a second does the job, and then comes back."""
    import_id = admin.send(made_up())
    read = reader.read
    seen: list[str] = []

    def slow(file: Any) -> Book:
        book = read(file)
        seen.append("begun")
        if len(seen) == 1:
            with Session(engine) as other:
                other.execute(update(Job).values(seen_at=NOW))
                other.commit()
            read_all()
            book.pieces[0].title = "Too late"
        return book

    monkeypatch.setattr(reader, "read", slow)
    read_all()
    assert len(seen) == 2
    assert found_in(db, import_id).book.pieces[0].title == "One"
    assert (admin.current()["state"], job_count(db)) == ("ready", 1)


def test_a_worker_told_to_stop_gives_the_file_to_the_next(
    admin: Sender,
    db: Session,
    read_all: Make,
    start_worker: Work_,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import_id = admin.send(made_up())
    begun = threading.Event()

    def stopped(_: Any) -> Book:
        begun.set()
        raise worker.Stopped

    with monkeypatch.context() as patch:
        patch.setattr(reader, "read", stopped)
        working = start_worker()
        assert begun.wait(20)
        working.end()
    assert admin.current()["state"] == "reading"
    read_all()
    assert admin.current()["state"] == "ready"
    assert len(found_in(db, import_id).pictures) == 1


def test_one_that_was_tried_too_often_has_failed(
    admin: Sender, db: Session, read_all: Make
) -> None:
    admin.send(made_up())
    db.execute(update(Job).values(tries=jobs.MAX_TRIES))
    db.commit()
    read_all()
    assert (admin.current()["state"], admin.current()["error"]) == ("failed", "gave_up")


def test_discarding_while_it_waits_and_while_it_is_read(
    admin: Sender, db: Session, read_all: Make, monkeypatch: pytest.MonkeyPatch
) -> None:
    waiting = admin.send(made_up())
    admin.call("POST", f"/{waiting}/discard", 204)
    being_read = admin.send(made_up())
    read = reader.read
    times: list[int] = []

    def discarded_meanwhile(file: Any) -> Book:
        times.append(1)
        admin.call("POST", f"/{being_read}/discard", 204)
        return read(file)

    with monkeypatch.context() as patch:
        patch.setattr(reader, "read", discarded_meanwhile)
        read_all()
    assert times == [1]  # the one that waited was not read at all
    assert db.scalars(select(Import.found)).all() == [None, None]
    assert admin.call("GET", "/current") == {"import": None}
    assert db.scalars(select(Job.state)).all() == [JobState.DONE, JobState.DONE]
    admin.send(made_up())
    read_all()
    assert admin.current()["state"] == "ready"


def test_the_log_has_nothing_of_the_book(
    admin: Sender,
    read_all: Make,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    def broken(_: io.BytesIO) -> Book:
        raise ValueError("words of the book")

    monkeypatch.setattr(reader, "read", broken)
    admin.send(made_up())
    read_all()
    assert (admin.current()["state"], admin.current()["error"]) == ("failed", "server_error")
    assert "ValueError" in caplog.text
    assert "words of the book" not in caplog.text and "made-up.docx" not in caplog.text


def test_the_next_file_is_read_with_the_answers_of_the_last(
    admin: Sender, read_all: Make, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The one test here with the real matching. More of this is in test_bring_in.py."""
    monkeypatch.delitem(sys.modules, "clcbook.transfer.matching")
    monkeypatch.delattr(transfer, "matching")
    first = admin.send(made_up())
    read_all()
    [note] = admin.call("GET", f"/{first}/found")["notes"]
    answer = {"kind": "note", "value": {"as": "words"}}
    body = {"answers": [answer | {"item": note["id"]}]}
    assert admin.call("PUT", f"/{first}/answers", json=body) == body
    admin.call("POST", f"/{first}/discard", 204)
    second = admin.send(made_up())
    read_all()
    found = admin.call("GET", f"/{second}/found")
    assert found["answers"] == [answer | {"item": found["notes"][0]["id"]}]
    assert len(admin.call("POST", f"/{second}/bring-in")["pieces"]) == 1


def test_the_limits_agree() -> None:
    from clcbook.app import MAX_BODY_BYTES

    assert routes.MOST_AT_ONCE < MAX_BODY_BYTES
