"""Sending large files through HTTP, and giving up what nobody goes on with."""

import errno
import hashlib
import os
import shutil
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from itertools import pairwise
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select, text, update
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from clcbook import uploads
from clcbook.app import create_app
from clcbook.auth.guard import public
from clcbook.config import Settings
from clcbook.errors import ApiError
from clcbook.exports import worker
from clcbook.models import AuditEntry, Role, Upload, User
from clcbook.uploads import Purpose, files, store
from tests.integration.conftest import wait_for_lock_waits
from tests.integration.test_outline import Writer
from tests.integration.test_restore_guards import wait_until
from tests.integration.test_worker import Worker

PARTIAL = "kept/.clcbook-partial"  # what backups leave out: ops/backup/common.sh
PNG = b"\x89PNG\r\n\x1a\n"
LARGEST = 10_000_000
PIECE = 4 * 1024 * 1024
KEY, OTHER_KEY = "a" * 12, "b" * 12


def scan_extension(first: bytes) -> str | None:
    return "png" if first.startswith(PNG) else None


@pytest.fixture(autouse=True)
def purposes(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(uploads, "purposes", {})
    uploads.register(Purpose("scan", LARGEST, scan_extension))
    uploads.register(Purpose("sound", 100, lambda _: "mp3"))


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
    """Someone signed in, who sends large files."""

    def call(self, method: str, path: str = "", status: int = 200, **more: Any) -> Any:
        answer = self.http.request(method, f"/api/uploads{path}", **more)
        assert answer.status_code == status, (answer.status_code, answer.text[:200])
        return answer.json() if answer.content else None

    def begin(self, size: int, key: str = KEY, status: int = 200, **more: Any) -> Any:
        body = {"purpose": "scan", "file_name": "made-up.png", "bytes": size, "key": key} | more
        return self.call("POST", "", status, json=body)

    def put(self, upload_id: int, at: int, chunk: bytes, status: int = 200) -> Any:
        return self.call("PUT", f"/{upload_id}/file?at={at}", status, content=chunk)

    def send(self, content: bytes, key: str = KEY, **more: Any) -> int:
        upload_id = int(self.begin(len(content), key, **more)["id"])
        assert self.put(upload_id, 0, content)["done"]
        return upload_id


@pytest.fixture
def admin(app: FastAPI, db: Session) -> Sender:
    return Sender(app, db, Role.ADMIN)


def stored(settings: Settings) -> set[str]:
    data = settings.data_dir
    return {str(path.relative_to(data)) for path in data.rglob("*") if path.is_file()}


def kept(content: bytes, extension: str = "png") -> str:
    return f"kept/{hashlib.sha256(content).hexdigest()}.{extension}"


def row(db: Session, upload_id: int) -> Upload:
    db.rollback()
    return db.get_one(Upload, upload_id, populate_existing=True)


def user(db: Session, sender: Sender) -> User:
    return db.get_one(User, sender.id)


def audit(db: Session) -> list[tuple[str, int | None, Any]]:
    db.rollback()
    entries = db.scalars(
        select(AuditEntry).where(AuditEntry.action.like("upload%")).order_by(AuditEntry.id)
    )
    return [(one.action, one.user_id, one.detail) for one in entries]


# --- sending


def test_a_file_in_pieces(admin: Sender, db: Session, settings: Settings) -> None:
    whole = PNG + os.urandom(2492)
    begun = admin.begin(2500)
    upload_id = begun["id"]
    assert begun == {"id": upload_id, "received": 0, "done": False}
    assert admin.begin(2500) == begun  # its answer was lost
    here = {"id": upload_id, "received": 1000, "done": False}
    assert admin.put(upload_id, 0, whole[:1000]) == here
    assert admin.put(upload_id, 0, whole[:1000]) == here
    gap = {"error": "wrong_place", "received": 1000}
    assert admin.put(upload_id, 1500, whole[1500:], 409) == gap
    assert admin.begin(2500) == admin.call("GET", f"/{upload_id}") == here
    assert stored(settings) == {f"{PARTIAL}/{upload_id}"}
    # The server starts again.
    other = create_app(settings)
    admin.http = TestClient(
        other, base_url=admin.http.base_url, headers=admin.http.headers, cookies=admin.http.cookies
    )
    done = {"id": upload_id, "received": 2500, "done": True}
    for _ in range(2):
        assert admin.put(upload_id, 1000, whole[1000:]) == done
        assert admin.begin(2500) == admin.call("GET", f"/{upload_id}") == done
    assert stored(settings) == {kept(whole)}
    assert (settings.data_dir / kept(whole)).read_bytes() == whole
    found = row(db, upload_id)
    assert (found.sha256, found.extension) == (hashlib.sha256(whole).digest(), "png")
    assert found.done_at is not None and found.taken_at is None
    # Nothing in it tells the name of the file.
    assert audit(db) == [("upload_done", admin.id, {"upload_id": str(upload_id)})]
    other.state.engine.dispose()


def test_an_equal_file_is_stored_once(admin: Sender, settings: Settings) -> None:
    first, second = admin.send(PNG), admin.send(PNG, OTHER_KEY)
    assert first != second
    assert stored(settings) == {kept(PNG)}


def test_two_requests_for_the_same_upload_at_once(
    admin: Sender, db: Session, engine: Engine, root_engine: Engine, settings: Settings
) -> None:
    upload_id = admin.begin(12)["id"]
    admin.put(upload_id, 0, PNG)
    with ThreadPoolExecutor(2) as pool:
        with engine.connect() as holder:
            holder.execute(text("SELECT id FROM uploads FOR UPDATE")).all()
            sent = [pool.submit(admin.put, upload_id, 8, b"abcd") for _ in range(2)]
            wait_for_lock_waits(root_engine, 2)
            holder.rollback()
        done = {"id": upload_id, "received": 12, "done": True}
        assert [each.result(30) for each in sent] == [done] * 2
    assert stored(settings) == {kept(PNG + b"abcd")}
    assert len(audit(db)) == 1


def test_the_same_key_twice_at_once(admin: Sender, db: Session) -> None:
    with ThreadPoolExecutor(4) as pool:
        begun = [pool.submit(admin.begin, 8) for _ in range(8)]
        assert len({each.result(30)["id"] for each in begun}) == 1
    db.rollback()
    assert db.scalar(select(func.count()).select_from(Upload)) == 1


def test_a_server_that_stops_at_the_very_end_loses_nothing(
    admin: Sender, settings: Settings
) -> None:
    upload_id = admin.begin(8)["id"]
    files.append(settings.data_dir, upload_id, 0, PNG)  # and no word of it in the database
    assert admin.begin(8) == {"id": upload_id, "received": 8, "done": False}
    assert admin.put(upload_id, 8, b"")["done"]
    assert stored(settings) == {kept(PNG)}


def test_a_database_that_fails_at_the_very_end_loses_nothing(
    admin: Sender, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    def gone(*_: Any) -> None:
        raise OperationalError("", {}, Exception(1053, "shutting down"))

    upload_id = admin.begin(8)["id"]
    with monkeypatch.context() as patch:
        patch.setattr(store, "record", gone)
        assert admin.put(upload_id, 0, PNG, 503) == {"error": "unavailable"}
    assert admin.begin(8) == {"id": upload_id, "received": 8, "done": False}
    assert admin.put(upload_id, 8, b"")["done"]
    assert stored(settings) == {kept(PNG)}


def test_what_is_refused(admin: Sender, db: Session, settings: Settings) -> None:
    assert admin.begin(LARGEST + 1, status=413) == {"error": "too_big"}
    assert admin.begin(101, purpose="sound", status=413) == {"error": "too_big"}
    assert admin.begin(0, status=422) == {"error": "empty_file"}
    invalid = {"error": "invalid_request"}
    for wrong in (
        {"purpose": "nothing"},
        {"purpose": 4},
        {"file_name": 4},
        {"file_name": "x" * 5000},
        {"bytes": -1},
        {"bytes": "4"},
        {"bytes": 2**63},
        {"key": "A" * 12},
        {"key": "a" * 11},
        {"key": "a" * 12 + "\n"},
        {"more": 1},
    ):
        assert admin.begin(**({"size": 4, "status": 422} | wrong)) == invalid, wrong
    assert db.scalar(select(func.count()).select_from(Upload)) == 0
    upload_id = admin.begin(LARGEST)["id"]
    first = PNG + bytes(PIECE - 8)
    assert admin.put(upload_id, 0, first + b"x", 413) == {"error": "too_large"}
    assert admin.put(upload_id, 0, first)["received"] == PIECE
    more = {"error": "wrong_place", "received": PIECE}
    assert admin.put(upload_id, LARGEST - 1, b"ab", 409) == more
    assert admin.put(upload_id, PIECE - 1, b"ab", 409) == {"error": "other_file"}
    for at in ("-1", "x", ""):
        answer = admin.call("PUT", f"/{upload_id}/file?at={at}", 422, content=b"a")
        assert answer == {"error": "invalid_request"}
    for method, path in (("GET", ""), ("DELETE", ""), ("PUT", "/file?at=0")):
        gone = admin.call(method, f"/{upload_id + 1}{path}", 404)
        assert gone == {"error": "not_found"}
    # The same key is for the same file.
    assert admin.begin(LARGEST - 1, status=409) == {"error": "other_file"}
    assert admin.begin(100, purpose="sound", status=409) == {"error": "other_file"}
    assert admin.call("GET", f"/{upload_id}")["received"] == PIECE


@pytest.mark.parametrize("pieces", [1, 3])
def test_what_is_of_another_kind_is_refused_and_goes(
    admin: Sender, db: Session, settings: Settings, pieces: int
) -> None:
    content = b"a text that calls itself a picture"
    upload_id = admin.begin(len(content))["id"]
    ends = [len(content) * n // pieces for n in range(pieces + 1)]
    for at, end in pairwise(ends[:-1]):
        admin.put(upload_id, at, content[at:end])
    assert admin.put(upload_id, ends[-2], content[ends[-2] :], 422) == {"error": "wrong_kind"}
    assert stored(settings) == set()
    admin.call("GET", f"/{upload_id}", 404)
    assert row(db, upload_id).given_up_at is not None


def test_another_kind_is_noticed_with_the_first_piece(admin: Sender) -> None:
    upload_id = admin.begin(LARGEST)["id"]
    assert admin.put(upload_id, 0, bytes(files.BEGINNING), 422) == {"error": "wrong_kind"}


def test_the_name_of_the_file_never_reaches_the_drive(
    admin: Sender, db: Session, settings: Settings
) -> None:
    names = (("../../a\n.png", "a.png"), ("x" * 300, "x" * 255), ("/", "File"))
    for n, (name, shown) in enumerate(names):
        upload_id = admin.begin(12, f"{n:012}", file_name=name)["id"]
        assert row(db, upload_id).file_name == shown
        admin.put(upload_id, 0, PNG)
        assert stored(settings) == {f"{PARTIAL}/{upload_id}"}
        admin.call("DELETE", f"/{upload_id}", 204)


@pytest.mark.parametrize("role", [Role.REVIEWER, None])
def test_who_may_not(app: FastAPI, db: Session, admin: Sender, role: Role | None) -> None:
    upload_id = admin.begin(8)["id"]
    person = Sender(app, db, role or Role.ADMIN)
    if role is None:
        person.http.cookies.clear()
    status, code = (403, "not_allowed") if role else (401, "not_signed_in")
    assert person.begin(8, status=status) == {"error": code}
    for method, path in (("GET", ""), ("DELETE", ""), ("PUT", "/file?at=0")):
        assert person.call(method, f"/{upload_id}{path}", status) == {"error": code}


def test_the_upload_of_another_is_not_there(app: FastAPI, db: Session, admin: Sender) -> None:
    upload_id = admin.begin(8)["id"]
    other = Sender(app, db, Role.CONTRIBUTOR)
    for method, path in (("GET", ""), ("DELETE", ""), ("PUT", "/file?at=0")):
        assert other.call(method, f"/{upload_id}{path}", 404) == {"error": "not_found"}
    assert other.begin(8)["id"] != upload_id  # with the same key
    assert admin.call("GET", f"/{upload_id}")["received"] == 0


def test_no_room(
    admin: Sender, db: Session, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    def full(*_: Any) -> None:
        raise OSError(errno.ENOSPC, "full")

    upload_id = admin.begin(12)["id"]
    admin.put(upload_id, 0, PNG)
    with monkeypatch.context() as patch:
        patch.setattr(os, "fsync", full)
        assert admin.put(upload_id, 8, b"abcd", 507) == {"error": "no_room"}
    assert stored(settings) == {f"{PARTIAL}/{upload_id}"}
    assert admin.begin(12)["received"] == 8
    # What cannot fit is not even begun, and some room is left for the database.
    with monkeypatch.context() as patch:
        free = SimpleNamespace(free=100_000_011)
        patch.setattr(shutil, "disk_usage", lambda _: free)
        assert admin.begin(12, OTHER_KEY, 507) == {"error": "no_room"}
        assert admin.begin(12)["received"] == 8
    assert db.scalar(select(func.count()).select_from(Upload)) == 1
    assert admin.put(upload_id, 8, b"abcd")["done"]


def test_the_drive_is_never_filled_to_its_end(
    admin: Sender, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The database may be on it. It can fill up while a file is being sent."""
    upload_id = admin.begin(12)["id"]
    admin.put(upload_id, 0, PNG)
    free = SimpleNamespace(free=100_000_003)
    monkeypatch.setattr(shutil, "disk_usage", lambda _: free)
    assert admin.put(upload_id, 8, b"abcd", 507) == {"error": "no_room"}
    assert admin.put(upload_id, 9, b"bcd", 409)["error"] == "wrong_place"
    assert admin.put(upload_id, 0, PNG)["received"] == 8  # what is there takes no room
    assert admin.put(upload_id, 8, b"abc")["received"] == 11
    free.free = 0
    files.append(settings.data_dir, upload_id, 11, b"d")
    assert admin.put(upload_id, 12, b"")["done"]


def test_what_is_left_under_a_number_that_comes_again_is_not_gone_on_with(
    admin: Sender, db: Session, settings: Settings
) -> None:
    """As after the table was made anew, or after the database alone was put back."""
    before, content = PNG + b"A" * 992, PNG + b"B" * 992
    first = admin.begin(1000)["id"]
    admin.put(first, 0, before[:900])
    db.execute(text("DELETE FROM uploads"))
    db.commit()
    db.execute(text(f"ALTER TABLE uploads AUTO_INCREMENT = {first}"))
    db.commit()
    assert admin.begin(1000, OTHER_KEY) == {"id": first, "received": 0, "done": False}
    assert stored(settings) == set()
    admin.put(first, 0, content[:900])
    assert admin.begin(1000, OTHER_KEY)["received"] == 900  # asked for again, nothing goes
    assert admin.put(first, 900, content[900:])["done"]
    assert stored(settings) == {kept(content)}
    assert row(db, first).sha256 == hashlib.sha256(content).digest()


# --- giving up, and taking


def test_giving_up(admin: Sender, db: Session, settings: Settings) -> None:
    upload_id = admin.begin(12)["id"]
    admin.put(upload_id, 0, PNG)
    for _ in range(2):
        admin.call("DELETE", f"/{upload_id}", 204)
    assert stored(settings) == set()
    admin.call("GET", f"/{upload_id}", 404)
    admin.put(upload_id, 0, PNG, 404)
    given_up = ("upload_given_up", admin.id, {"upload_id": str(upload_id)})
    assert audit(db) == [given_up]
    # Whoever still has the file can begin again, with the same key.
    assert admin.begin(12) == {"id": upload_id, "received": 0, "done": False}
    assert admin.put(upload_id, 0, PNG + b"abcd")["done"]
    # A kept file is never deleted. Another upload may have the same.
    admin.call("DELETE", f"/{upload_id}", 204)
    assert stored(settings) == {kept(PNG + b"abcd")}
    assert admin.begin(12) == {"id": upload_id, "received": 12, "done": True}


def refusal(take: Callable[[], object]) -> tuple[int, str]:
    with pytest.raises(ApiError) as caught:
        take()
    return caught.value.status, caught.value.code


def test_taking(app: FastAPI, admin: Sender, db: Session, settings: Settings) -> None:
    upload_id = admin.begin(12)["id"]
    person = user(db, admin)

    def take(purpose: str = "scan", who: User = person) -> store.Kept:
        return store.take(db, upload_id, who, purpose)

    assert refusal(take) == (409, "not_ready")
    db.rollback()
    admin.put(upload_id, 0, PNG + b"abcd")
    other = user(db, Sender(app, db, Role.ADMIN))
    assert refusal(lambda: take("sound")) == (404, "not_found")
    assert refusal(lambda: take(who=other)) == (404, "not_found")
    is_taken = store.Kept(hashlib.sha256(PNG + b"abcd").digest(), "png", 12, "made-up.png")
    assert take() == is_taken
    db.rollback()  # the caller's own row could not be stored
    assert row(db, upload_id).taken_at is None
    assert take() == is_taken
    db.commit()
    first = row(db, upload_id).taken_at
    assert take() == is_taken
    db.commit()
    assert row(db, upload_id).taken_at == first is not None
    assert admin.call("DELETE", f"/{upload_id}", 409) == {"error": "in_use"}
    assert admin.begin(12)["done"]
    assert files.path_of(settings.data_dir, is_taken.sha256, is_taken.extension).is_file()


def test_what_was_given_up_cannot_be_taken(admin: Sender, db: Session) -> None:
    upload_id = admin.send(PNG)
    admin.call("DELETE", f"/{upload_id}", 204)
    person = user(db, admin)
    assert refusal(lambda: store.take(db, upload_id, person, "scan")) == (404, "not_found")


def age(db: Session, settings: Settings, upload_id: int, days: float) -> None:
    """As if nobody had touched it for so long."""
    then = datetime.now(UTC) - timedelta(days=days)
    db.rollback()
    found = db.get_one(Upload, upload_id)
    found.created_at = then
    found.done_at = found.done_at and then
    db.commit()
    path = settings.data_dir / PARTIAL / str(upload_id)
    if path.exists():
        os.utime(path, (then.timestamp(), then.timestamp()))


def test_what_nobody_goes_on_with_is_given_up_after_a_week(
    admin: Sender, db: Session, settings: Settings
) -> None:
    def begun(n: int, days: float) -> int:
        upload_id = int(admin.begin(12, f"{n:012}")["id"])
        admin.put(upload_id, 0, PNG)
        age(db, settings, upload_id, days)
        return upload_id

    old, young = begun(1, 7.1), begun(2, 6.9)
    touched = begun(3, 7.1)
    admin.put(touched, 8, b"a")
    empty = admin.begin(12, OTHER_KEY)["id"]
    age(db, settings, empty, 7.1)
    unused, used = admin.send(PNG + b"1", "c" * 12), admin.send(PNG + b"2", "d" * 12)
    store.take(db, used, user(db, admin), "scan")
    db.commit()
    for upload_id in (unused, used):
        age(db, settings, upload_id, 7.1)
    # Of a book from before a restore.
    files.append(settings.data_dir, 99_999, 0, PNG)
    store.clear(db, settings.data_dir, datetime.now(UTC))
    given_up = {
        one for one in (old, young, touched, empty, unused, used) if row(db, one).given_up_at
    }
    assert given_up == {old, empty, unused}
    assert stored(settings) == {
        *(f"{PARTIAL}/{one}" for one in (young, touched)),
        *(kept(PNG + end) for end in (b"1", b"2")),
    }
    of_nobody = [entry for entry in audit(db) if entry[1] is None]
    assert [entry[2] for entry in of_nobody] == [
        {"upload_id": str(one)} for one in sorted(given_up)
    ]
    # Begun again, it is not given up at once.
    assert admin.begin(12, f"{1:012}")["id"] == old
    store.clear(db, settings.data_dir, datetime.now(UTC))
    assert row(db, old).given_up_at is None


def test_one_that_is_being_sent_is_not_waited_for(
    admin: Sender, db: Session, engine: Engine, settings: Settings
) -> None:
    upload_id = admin.begin(12)["id"]
    age(db, settings, upload_id, 8)
    with Session(engine) as sending:
        store.hold(sending, upload_id, user(sending, admin))
        store.clear(db, settings.data_dir, datetime.now(UTC))
        assert row(db, upload_id).given_up_at is None


def test_the_worker_clears_when_it_starts_and_from_time_to_time(
    admin: Sender,
    db: Session,
    settings: Settings,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(worker, "LOOK_SECONDS", 0.1)
    monkeypatch.setattr(worker, "CLEAR_UPLOADS_SECONDS", 0.5)
    upload_id = admin.begin(12)["id"]
    admin.put(upload_id, 0, PNG)
    age(db, settings, upload_id, 8)
    working = Worker(settings, {}, tmp_path / "alive")
    try:
        # The file goes first, and what is written of it a moment later.
        wait_until(lambda: row(db, upload_id).given_up_at is not None)
        assert stored(settings) == set()
        db.execute(update(Upload).values(given_up_at=None))
        db.commit()
        wait_until(lambda: row(db, upload_id).given_up_at is not None)
    finally:
        working.end()


# --- serving


def test_how_a_kept_file_is_served(app: FastAPI, admin: Sender, db: Session) -> None:
    """For the routes of photos, scans and recordings: a player asks for a part of a file. The
    type is from the extension that the server gave it, and the name goes through FileResponse,
    which writes it so that nothing in it can end the header."""
    name = 'a "name"; x=1 \u00e9 😀.png'
    content = PNG + bytes(range(200))
    upload_id = admin.send(content, file_name=name)
    taken = store.take(db, upload_id, user(db, admin), "scan")
    db.commit()

    @app.get("/test/kept", dependencies=[public()], response_class=FileResponse)
    def serve() -> FileResponse:
        path = files.path_of(app.state.settings.data_dir, taken.sha256, taken.extension)
        # nginx would otherwise keep a large file for a slow visitor in its /tmp, which is memory.
        slowly = {"X-Accel-Buffering": "no"}
        return FileResponse(path, headers=slowly, media_type="image/png", filename=taken.file_name)

    whole = admin.http.get("/test/kept")
    assert (whole.status_code, whole.content) == (200, content)
    assert whole.headers["accept-ranges"] == "bytes"
    assert whole.headers["content-type"] == "image/png"
    assert whole.headers["x-content-type-options"] == "nosniff"
    said = whole.headers["content-disposition"]
    assert said.startswith("attachment; filename*=utf-8''a%20%22name%22%3B%20x%3D1%20")
    part = admin.http.get("/test/kept", headers={"Range": "bytes=10-19"})
    assert (part.status_code, part.content) == (206, content[10:20])
    assert part.headers["content-range"] == f"bytes 10-19/{len(content)}"
    end = admin.http.get("/test/kept", headers={"Range": "bytes=200-"})
    assert (end.status_code, end.content) == (206, content[200:])
    beyond = admin.http.get("/test/kept", headers={"Range": "bytes=5000-"})
    assert beyond.status_code == 416
