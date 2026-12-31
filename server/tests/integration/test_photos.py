"""The library of photos, through HTTP and the worker, with pictures that the tests draw."""

import asyncio
import hashlib
import io
import shutil
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from functools import partial
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from PIL import Image
from sqlalchemy import Engine, delete, func, select, text, update
from sqlalchemy.orm import Session

from clcbook.app import create_app
from clcbook.attached import READ_SCANS
from clcbook.config import Settings
from clcbook.exports import jobs, worker
from clcbook.exports.worker import HANDLERS, Running
from clcbook.models import (
    AuditEntry,
    Job,
    Photo,
    PhotoPerson,
    PhotoVersion,
    Role,
    Subject,
    User,
)
from clcbook.photos import PHOTO_LOOK, job, look, store
from clcbook.uploads.store import LEFT_FREE
from tests.integration.test_restore_guards import wait_until
from tests.integration.test_sources import Person, at_once
from tests.integration.test_worker import Worker
from tests.photo_files import DESCRIPTION, ORIENTATION, drawn, exif, laid_down, saved

Json = dict[str, Any]
STATUS = {"not_signed_in": 401, "not_allowed": 403, "not_found": 404, "file_gone": 404}
STATUS |= {"bad_photo": 422, "invalid_request": 422, "wrong_kind": 422, "not_ready": 202}
EMPTY: Json = {
    **{"caption": [], "credit": "", "taken": None, "place_id": None, "people": []},
    **{"permission": "", "note": ""},
}


def said(words: str, *marks: str) -> Json:
    node: Json = {"type": "text", "text": words}
    return node | ({"marks": [{"type": mark} for mark in marks]} if marks else {})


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


class Photographer(Person):
    """Someone signed in, who works on the photos."""

    def __init__(self, app: FastAPI, db: Session, role: Role) -> None:
        super().__init__(app, db, role)
        self._app = app
        self._keys = 0

    def ask(self, method: str, path: str = "", body: Any = None, status: int = 200) -> Any:
        return self.go(method, f"/api/photos{path}", body, status)

    def go(self, method: str, path: str, body: Any = None, status: int = 200) -> Any:
        answer = self.http.request(method, path, json=body)
        assert answer.status_code == status, answer.text[:300]
        return answer.json()

    def refused(self, code: str, method: str, path: str = "", body: Any = None) -> None:
        assert self.ask(method, path, body, STATUS.get(code, 409)) == {"error": code}

    def key(self) -> str:
        self._keys += 1
        return f"k{self.id % 1000:03}{self._keys:08}"

    def send(self, content: bytes, name: str = "made-up.jpg", status: int = 200) -> Any:
        begun = {"purpose": "photo", "file_name": name, "bytes": len(content), "key": self.key()}
        upload_id = self.go("POST", "/api/uploads", begun)["id"]
        answer = self.http.put(f"/api/uploads/{upload_id}/file?at=0", content=content)
        assert answer.status_code == status, answer.text
        return upload_id if status == 200 else answer.json()

    def add(  # type: ignore[override]
        self, content: bytes, name: str = "made-up.jpg", key: str | None = None
    ) -> Json:
        """The answer, with the photo and whether it was there."""
        made: Json = self.ask(
            "POST", "", {"key": key or self.key(), "upload_id": self.send(content, name)}
        )
        return made

    def read(self, photo_id: int) -> Json:
        found: Json = self.ask("GET", f"/{photo_id}")
        return found

    def write(self, photo: Json, **content: Any) -> Json:
        """Changes some of it, as the form does."""
        saved: Json = self.ask("PUT", f"/{photo['id']}", change(photo, **content))
        return saved

    def look(self, photo: Json, status: int = 200, **which: Any) -> Json:
        """What is said of a file before the photo gets it, once the worker has looked at it."""
        path = f"/{photo['id']}/files/look"
        found: Json = self.ask("POST", path, which, status)
        if found.get("state") == "waits":
            look.make(Here(self._app))  # type: ignore[arg-type]
            found = self.ask("POST", path, which)
        return found

    def give(self, photo: Json, status: int = 200, agreed: bool = False, **which: Any) -> Json:
        """Another file, as the page does it: first it is looked at."""
        seen = self.http.post(f"/api/photos/{photo['id']}/files/look", json=which)
        if seen.status_code == 200:
            self.look(photo, **which)
        found: Json = self.ask("POST", f"/{photo['id']}/files", {**which, "agreed": agreed}, status)
        return found

    def every(self) -> list[Json]:
        found: list[Json] = self.ask("GET")["photos"]
        return found

    def file(self, photo_id: int, size: str = "small", **headers: str) -> Any:
        return self.http.get(f"/api/photos/{photo_id}/file/{size}", headers=headers)


class Here:
    """Does a job of the worker at once, without one."""

    def __init__(self, app: FastAPI) -> None:
        self._engine = app.state.engine
        self.data_dir = app.state.settings.data_dir

    @contextmanager
    def reading(self) -> Iterator[Session]:
        with Session(self._engine) as db:
            yield db

    @contextmanager
    def writing(self) -> Iterator[Session]:
        with self.reading() as db:
            yield db
            db.commit()

    def wait(self, process: subprocess.Popen[bytes], seconds: float) -> int:
        return process.wait(seconds)

    def finish(self, store: Any) -> None:
        with self.writing() as db:
            db.execute(delete(Job).where(Job.kind == PHOTO_LOOK))
            store(db)


def change(photo: Json, **content: Any) -> Json:
    return {name: photo[name] for name in ("revision", *EMPTY)} | content


@pytest.fixture
def admin(app: FastAPI, db: Session) -> Photographer:
    return Photographer(app, db, Role.ADMIN)


@pytest.fixture
def helper(app: FastAPI, db: Session) -> Photographer:
    return Photographer(app, db, Role.CONTRIBUTOR)


@pytest.fixture
def begin(settings: Settings, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Any]:
    monkeypatch.setattr(worker, "LOOK_SECONDS", 0.1)
    monkeypatch.setattr(worker, "LOOK_FOR_PHOTOS_SECONDS", 0.2)
    begun: list[Worker] = []

    def begin(**handlers: Any) -> Worker:
        begun.append(Worker(settings, dict(HANDLERS) | handlers, tmp_path / "alive"))
        return begun[-1]

    yield begin
    for one in begun:
        one.end()


def record(db: Session, name: str, kind: str = "person", **more: Any) -> int:
    count = db.scalar(select(func.count()).select_from(Subject))
    row = Subject(
        made_key=f"s{count:011}",
        **{"kind": kind, "name": name, "others": [], "note": "", "facts": {}, "revision": 1},
        **{"created_at": datetime.now(UTC), "updated_at": datetime.now(UTC)},
        **more,
    )
    db.add(row)
    db.commit()
    return row.id


def states(db: Session) -> list[str]:
    db.rollback()
    return [str(state) for state in db.scalars(select(Photo.state).order_by(Photo.id))]


def wait_for(db: Session, *wanted: str) -> None:
    wait_until(lambda: states(db) == list(wanted))


def jobs_of(db: Session) -> list[tuple[str, str]]:
    db.rollback()
    return [(row.kind, str(row.state)) for row in db.scalars(select(Job).order_by(Job.id))]


def is_due(db: Session) -> None:
    """As if the pause of those that are put off were over."""
    db.rollback()
    db.execute(update(Photo).where(Photo.try_at.is_not(None)).values(try_at=datetime.now(UTC)))
    db.commit()


def counting(monkeypatch: Any) -> list[str]:
    """The names of the originals for which a process is begun."""
    start, begun = job._start, []

    def counted(source: Path, *places: Path) -> subprocess.Popen[bytes]:
        begun.append(source.name)
        return start(source, *places)

    monkeypatch.setattr(job, "_start", counted)
    return begun


def made(settings: Settings) -> set[str]:
    folder = settings.data_dir / "made"
    return {str(path.relative_to(folder)) for path in folder.rglob("*") if path.is_file()}


def copies(*contents: bytes) -> set[str]:
    sums = [hashlib.sha256(content).hexdigest() for content in contents]
    return {f"photos/{one}-{size}.jpg" for one in sums for size in ("small", "large")}


# --- adding


def test_a_photo_from_its_file_to_the_wall(
    admin: Photographer, db: Session, settings: Settings, begin: Any
) -> None:
    content = saved(
        laid_down(drawn(3000, 2000), 6),
        exif=exif({ORIENTATION: 6, DESCRIPTION: "The boat"}, "1987:06:14 10:00:00"),
    )
    added = admin.add(content, "Boat 1.JPG")
    photo = added["photo"]
    assert added["was_there"] is False
    assert photo == EMPTY | {
        **{"id": photo["id"], "revision": 1, "file_name": "Boat 1.JPG", "state": "waits"},
        **{"width": None, "height": None, "removed": False, "problem": None},
        **{"updated_at": photo["updated_at"], "file": hashlib.sha256(content).hexdigest()[:12]},
    }
    assert admin.every()[0]["words"] == ""
    refused = admin.file(photo["id"])
    assert (refused.status_code, refused.json()) == (202, {"error": "not_ready"})
    assert refused.headers["cache-control"] == "no-store"
    begin()
    wait_for(db, "ready")
    now = admin.read(photo["id"])
    assert now == photo | {
        **{"state": "ready", "width": 3000, "height": 2000, "revision": 2},
        **{"caption": [said("The boat")], "taken": {"date-parts": [[1987, 6, 14]]}},
        "updated_at": now["updated_at"],
    }
    assert admin.every() == [
        {
            **{"id": photo["id"], "revision": 2, "words": "The boat", "credit": "", "year": 1987},
            **{"dated": True, "permitted": False},
            **{"place_id": None, "people": [], "state": "ready", "removed": False},
            **{"width": 3000, "height": 2000, "file_name": "Boat 1.JPG", "problem": None},
            "file": photo["file"],
        }
    ]
    for size, wide in (("small", (400, 267)), ("large", (1600, 1067))):
        size = f"{size}?file={photo['file']}"
        answer = admin.file(photo["id"], size)
        assert (answer.status_code, answer.headers["content-type"]) == (200, "image/jpeg")
        assert Image.open(io.BytesIO(answer.content)).size == wide
        assert answer.headers["cache-control"] == "private, max-age=31536000, immutable"
        tag = f'"{hashlib.sha256(content).hexdigest()}"'
        assert answer.headers["etag"] == tag
        assert answer.headers["x-content-type-options"] == "nosniff"
        again = admin.file(photo["id"], size, **{"If-None-Match": tag})
        assert (again.status_code, again.content) == (304, b"")
        assert again.headers["etag"] == tag and "immutable" in again.headers["cache-control"]
        assert admin.file(photo["id"], size, **{"If-None-Match": '"x"'}).status_code == 200
    original = admin.file(photo["id"], "original")
    assert original.content == content
    assert original.headers["content-disposition"] == "attachment; filename*=utf-8''Boat%201.JPG"
    assert original.headers["x-accel-buffering"] == "no"
    part = admin.file(photo["id"], "original", Range="bytes=2-5")
    assert (part.status_code, part.content) == (206, content[2:6])
    admin.ask("GET", f"/{photo['id']}/file/huge", status=422)
    assert made(settings) == copies(content)


def test_the_same_photo_twice_is_one_and_keeps_what_was_written(
    admin: Photographer, helper: Photographer, db: Session
) -> None:
    content = saved(drawn())
    photo = admin.add(content, "first.jpg")["photo"]
    written = admin.write(photo, credit="Ann Doe", caption=[said("Ours")])
    for who, name in ((admin, "again.jpg"), (helper, "other.jpg")):
        assert who.add(content, name) == {"photo": written, "was_there": True}
    assert db.scalar(select(func.count()).select_from(Photo)) == 1
    removed = admin.ask("POST", f"/{photo['id']}/remove")
    assert helper.add(content) == {"photo": removed, "was_there": True}


def test_an_answer_that_was_lost(admin: Photographer, helper: Photographer, db: Session) -> None:
    content = saved(drawn())
    body = {"key": "a" * 12, "upload_id": admin.send(content)}
    first = admin.ask("POST", "", body)
    assert first["was_there"] is False and admin.ask("POST", "", body) == first
    body = {"key": "b" * 12, "upload_id": helper.send(content)}
    second = helper.ask("POST", "", body)
    assert second["was_there"] is True and helper.ask("POST", "", body) == second
    db.rollback()
    assert db.scalar(select(func.count()).select_from(Photo)) == 1
    assert len(jobs_of(db)) == 1


def test_two_send_the_same_photo_at_once(
    admin: Photographer, helper: Photographer, root_engine: Engine, engine: Engine
) -> None:
    admin.add(saved(drawn(90)))  # or there is no row to hold
    content = saved(drawn())
    calls: list[Callable[[], Any]] = [
        partial(who.ask, "POST", "", {"key": who.key(), "upload_id": who.send(content)})
        for who in (admin, helper)
    ]
    answers = at_once(root_engine, engine, calls, hold="photos")
    assert sorted(answer["was_there"] for answer in answers) == [False, True]
    assert answers[0]["photo"] == answers[1]["photo"]


def test_what_cannot_be_added(admin: Photographer, helper: Photographer) -> None:
    assert admin.send(b"%PDF-1.7 and more", status=422) == {"error": "wrong_kind"}
    body = {"key": "a" * 12, "upload_id": helper.send(saved(drawn()))}
    admin.refused("not_found", "POST", "", body)  # another's
    begun = {"purpose": "photo", "file_name": "x", "bytes": 9, "key": "c" * 12}
    body["upload_id"] = admin.go("POST", "/api/uploads", begun)["id"]
    assert admin.ask("POST", "", body, 409) == {"error": "not_ready"}
    for wrong in ({"key": "A" * 12}, {"key": "a"}, {"upload_id": 0}, {"more": 1}):
        admin.refused("invalid_request", "POST", "", body | wrong)
    huge = begun | {"bytes": 500_000_001, "key": "d" * 12}
    assert admin.go("POST", "/api/uploads", huge, 413) == {"error": "too_big"}


# --- what is written about it


@pytest.fixture
def photo(admin: Photographer) -> Json:
    found: Json = admin.add(saved(drawn()))["photo"]
    return found


def test_a_version_for_each_change(
    admin: Photographer, helper: Photographer, photo: Json, db: Session
) -> None:
    ann, ben, pier = record(db, "Ann"), record(db, "Ben"), record(db, "The pier", "place")
    content: Json = {
        "caption": [said("At "), said("the pier", "italic"), said("!", "bold", "italic")],
        "credit": " Cleo Roe ",
        "taken": {"date-parts": [[1987, 6]], "circa": True},
        "place_id": pier,
        "people": [ben, ann],
        "permission": "Asked by letter.\nShe said yes.",
        "note": "in the blue box",
    }
    one = admin.write(photo, **content)
    assert one == photo | content | {
        **{"revision": 2, "credit": "Cleo Roe", "updated_at": one["updated_at"]}
    }
    assert admin.write(photo, **content) == one  # the answer was lost
    two = helper.write(one, people=[ann], note="")
    assert (two["revision"], two["people"], two["note"]) == (3, [ann], "")
    versions = admin.ask("GET", f"/{photo['id']}/versions")
    assert [version["revision"] for version in versions] == [2, 1]
    assert versions[0]["by"] == "Test admin"
    kept = {name: versions[0][name] for name in EMPTY}
    assert kept == content | {"credit": "Cleo Roe"}
    assert {name: versions[1][name] for name in EMPTY} == EMPTY
    assert admin.every()[0] == {
        **{"id": photo["id"], "revision": 3, "words": "At the pier!", "credit": "Cleo Roe"},
        **{"dated": True, "permitted": True},
        **{"year": 1987, "place_id": pier, "people": [ann], "state": "waits", "removed": False},
        **{"width": None, "height": None, "file_name": "made-up.jpg", "problem": None},
        "file": photo["file"],
    }
    assert admin.write(two, **EMPTY) | {"updated_at": ""} == photo | {
        "revision": 4,
        "updated_at": "",
    }


def test_a_change_from_an_older_page_is_refused(
    admin: Photographer, helper: Photographer, photo: Json
) -> None:
    now = helper.write(photo, note="newer")
    admin.refused("photo_changed", "PUT", f"/{photo['id']}", change(photo, note="older"))
    assert admin.read(photo["id"]) == now


def test_removing_it_and_putting_it_back(
    admin: Photographer, helper: Photographer, photo: Json, db: Session, settings: Settings
) -> None:
    path = f"/{photo['id']}"
    for who, action, is_removed in (
        *((helper, "remove", True), (admin, "remove", True)),
        *((helper, "put-back", False), (helper, "put-back", False)),
    ):
        assert who.ask("POST", f"{path}/{action}") == photo | {"removed": is_removed}
        assert admin.every()[0]["removed"] is is_removed
        if is_removed:
            admin.refused("photo_removed", "PUT", path, change(photo, note="x"))
            assert admin.file(photo["id"], "original").status_code == 200
    db.rollback()
    entries = db.scalars(select(AuditEntry).where(AuditEntry.action.like("photo%")))
    assert [(one.action, one.user_id, one.detail) for one in entries] == [
        ("photo_removed", helper.id, {"photo_id": str(photo["id"])}),
        ("photo_put_back", helper.id, {"photo_id": str(photo["id"])}),
    ]
    assert admin.write(photo, note="x")["revision"] == 2


@pytest.mark.parametrize(
    "wrong",
    [
        {"caption": None},
        {"caption": "words"},
        {"caption": [said("")]},
        {"caption": [said("a" * 1001), said("b" * 1000)]},
        {"caption": [said("x", "bold", "bold")]},
        {"caption": [said("x", "comeBack")]},
        {"caption": [{"type": "text", "text": "x", "marks": []}]},
        {"caption": [{"type": "text", "text": "x", "more": 1}]},
        {"caption": [{"type": "hardBreak"}]},
        {"caption": [said("a\0b")]},
        {"credit": "x" * 301},
        {"credit": "a\nb"},
        {"taken": {"date-parts": [[1987, 13]]}},
        {"taken": "1987"},
        {"permission": "x" * 1001},
        {"note": "x" * 20_001},
        {"people": [1] * 101},
        {"people": [999]},
        {"place_id": 999},
    ],
)
def test_what_is_no_description_of_a_photo(admin: Photographer, photo: Json, wrong: Json) -> None:
    admin.refused("bad_photo", "PUT", f"/{photo['id']}", change(photo, **wrong))
    assert admin.read(photo["id"]) == photo


def test_bodies_with_the_wrong_keys(admin: Photographer, photo: Json) -> None:
    path, body = f"/{photo['id']}", change(photo)
    for wrong in (body | {"more": 1}, body | {"people": ["1"]}, {"revision": 1}):
        admin.refused("invalid_request", "PUT", path, wrong)


def test_the_longest_there_can_be(admin: Photographer, photo: Json) -> None:
    content = {
        "caption": [said("\U0001f600" * 2000, "bold")],
        **{"credit": "\u05d0" * 300, "permission": "\u05d0" * 1000, "note": "\U0001f600" * 20_000},
    }
    one = admin.write(photo, **content)
    assert {name: one[name] for name in content} == content
    assert admin.write(one, note="")["note"] == ""
    assert len(admin.every()[0]["words"]) == 200


def test_people_are_people_and_a_place_is_a_place(
    admin: Photographer, photo: Json, db: Session
) -> None:
    ann, pier = record(db, "Ann"), record(db, "The pier", "place")
    path = f"/{photo['id']}"
    admin.refused("bad_photo", "PUT", path, change(photo, people=[pier]))
    admin.refused("bad_photo", "PUT", path, change(photo, place_id=ann))
    one = admin.write(photo, people=[ann, ann], place_id=pier)
    assert one["people"] == [ann]
    # Whoever says later that this is no person does not stand in the way of the next change.
    db.execute(update(Subject).values(kind="thing"))
    db.commit()
    assert admin.write(one, note="x")["people"] == [ann]


def test_merged_records_are_followed_and_can_be_taken_apart_again(
    admin: Photographer, photo: Json, db: Session
) -> None:
    ann, anna, ben = (record(db, name) for name in ("Ann", "Anna", "Ben"))
    pier, dock = (record(db, name, "place") for name in ("The pier", "The dock"))
    one = admin.write(photo, people=[anna, ben, ann], place_id=dock)
    for goes, stays in ((anna, ann), (dock, pier)):
        admin.go("POST", f"/api/subjects/{goes}/merge", {"into": stays})
    two = admin.read(photo["id"])
    assert (two["people"], two["place_id"], two["revision"]) == ([ann, ben], pier, 2)
    listed = admin.every()[0]
    assert (listed["people"], listed["place_id"]) == ([ann, ben], pier)
    assert admin.write(two) == two  # nothing was changed
    three = admin.write(two, note="x", people=[ben, ann])
    assert (three["people"], three["place_id"]) == ([ben, ann], pier)
    version = admin.ask("GET", f"/{photo['id']}/versions")[0]
    assert (version["people"], version["place_id"]) == ([ann, ben], pier)
    for goes in (anna, dock):
        admin.go("POST", f"/api/subjects/{goes}/unmerge")
    four = admin.read(photo["id"])
    assert (four["people"], four["place_id"]) == ([ben, anna, ann], dock)
    assert one["people"] == [anna, ben, ann]


# --- who may


def test_a_reviewer_and_a_stranger_get_nothing(app: FastAPI, db: Session, photo: Json) -> None:
    path = f"/{photo['id']}"
    asked: list[tuple[str, str, Any]] = [
        ("GET", "", None),
        ("POST", "", {"key": "a" * 12, "upload_id": 1}),
        ("GET", path, None),
        ("PUT", path, change(photo)),
        ("GET", f"{path}/versions", None),
        ("POST", f"{path}/remove", None),
        ("POST", f"{path}/put-back", None),
        (
            "POST",
            "/change",
            {"key": "a" * 12, "photos": [{"id": photo["id"], "revision": 1}], "set": {}},
        ),
        ("POST", "/change/undo", {"photos": [{"id": photo["id"], "revision": 1}]}),
        *(("GET", f"{path}/file/{size}", None) for size in ("small", "large", "original")),
    ]
    reviewer = Photographer(app, db, Role.REVIEWER)
    for method, where, body in asked:
        reviewer.refused("not_allowed", method, where, body)
    reviewer.http.cookies.clear()
    for method, where, body in asked:
        reviewer.refused("not_signed_in", method, where, body)


def test_a_wall_of_photos_leaves_room_for_a_save(
    app: FastAPI, admin: Photographer, photo: Json, begin: Any, db: Session
) -> None:
    """It is asked for last, and does not wait for all that came before it."""
    begin()
    wait_for(db, "ready")
    small = f"/api/photos/{photo['id']}/file/small"
    save = change(admin.read(photo["id"]), credit="Someone")

    done = []  # in the order of the answers

    async def ask() -> None:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app),
            base_url=str(admin.http.base_url),
            headers=admin.http.headers,
            cookies=admin.http.cookies,
        ) as visitor:
            wall = [visitor.get(small) for _ in range(120)]
            asked = [*wall, visitor.put(f"/api/photos/{photo['id']}", json=save)]
            for answer in asyncio.as_completed([asyncio.create_task(one) for one in asked]):
                done.append(await answer)

    asyncio.run(ask())
    assert [answer.status_code for answer in done] == [200] * 121
    assert [answer.request.method for answer in done].index("PUT") < 60


def test_a_photo_that_is_not_there(admin: Photographer, photo: Json) -> None:
    path = f"/{photo['id'] + 1}"
    for method, where in (
        *(("GET", path), ("GET", f"{path}/versions"), ("GET", f"{path}/file/small")),
        *(("POST", f"{path}/remove"), ("POST", f"{path}/put-back"), ("GET", "/words")),
    ):
        admin.refused("not_found", method, where)
    admin.refused("not_found", "PUT", path, change(photo))


# --- the worker


def test_what_is_found_never_writes_over_words(
    admin: Photographer, db: Session, begin: Any
) -> None:
    told = exif({DESCRIPTION: "From the file"}, "1987:06:14 10:00:00")
    touched = admin.add(saved(drawn(), exif=told))["photo"]
    touched = admin.write(touched, credit="Ann Doe")
    emptied = admin.add(saved(drawn(90), exif=told))["photo"]
    emptied = admin.write(admin.write(emptied, note="x"), note="")
    begin()
    wait_for(db, "ready", "ready")
    for photo in (touched, emptied):
        sized = {"state": "ready", "width": photo["width"], "height": 80}
        now = admin.read(photo["id"])
        assert now == photo | sized | {"width": now["width"]}
        assert now["caption"] == []


def test_words_that_were_found_are_an_own_version(
    admin: Photographer, db: Session, begin: Any
) -> None:
    photo = admin.add(saved(drawn(), exif=exif({DESCRIPTION: "From the file"})))["photo"]
    begin()
    wait_for(db, "ready")
    # A form that was opened before that would write over them.
    admin.refused("photo_changed", "PUT", f"/{photo['id']}", change(photo, credit="Ann"))
    versions = admin.ask("GET", f"/{photo['id']}/versions")
    assert [(one["revision"], one["caption"]) for one in versions] == [(1, [])]
    # The copies can be made again without anything being found again.
    admin.write(admin.read(photo["id"]), caption=[])
    db.execute(update(Photo).values(state="waits"))
    store.ask_for_copies(db, None, datetime.now(UTC))
    db.commit()
    wait_for(db, "ready")
    assert admin.read(photo["id"])["caption"] == []


def test_each_that_cannot_be_shown_says_why_and_the_others_are_made(
    admin: Photographer, db: Session, begin: Any, settings: Settings
) -> None:
    good = saved(drawn())
    contents = {
        "photo_damaged": saved(Image.effect_noise((300, 300), 50))[:3000],
        "photo_too_large": saved(Image.new("1", (100_001, 2_000)), "PNG"),
        "photo_raw": saved(drawn(), "TIFF", tiffinfo={254: 1}),
        None: good,
    }
    ids = [admin.add(content)["photo"]["id"] for content in contents.values()]
    begin()
    wait_for(db, "faulty", "faulty", "faulty", "ready")
    for photo_id, (problem, content) in zip(ids, contents.items(), strict=True):
        photo = admin.read(photo_id)
        assert photo["problem"] == problem
        assert [one["problem"] for one in admin.every() if one["id"] == photo_id] == [problem]
        if problem is not None:
            admin.refused(problem, "GET", f"/{photo_id}/file/small")
        assert admin.file(photo_id, "original").content == content
    assert made(settings) == copies(good)
    wait_until(lambda: jobs_of(db) == [])  # those that are over do not pile up


def test_one_whose_original_cannot_be_read_waits_until_it_can(
    admin: Photographer, db: Session, begin: Any, settings: Settings, monkeypatch: Any
) -> None:
    """As during a restore, which may bring the files after the database."""
    begun = counting(monkeypatch)
    content = saved(drawn())
    photo_id = admin.add(content)["photo"]["id"]
    kept = next((settings.data_dir / "kept").glob("*.jpg"))
    away = kept.rename(settings.data_dir / "away")
    begin()
    wait_until(lambda: admin.read(photo_id)["problem"] == "photo_unreadable")
    assert states(db) == ["waits"]
    assert admin.file(photo_id, "original").json() == {"error": "file_gone"}
    wait_until(lambda: jobs_of(db) == [])
    # Looking at it does not set the worker to work each time.
    assert admin.file(photo_id).status_code == 202 and jobs_of(db) == [] and len(begun) == 1
    away.rename(kept)
    is_due(db)
    wait_for(db, "ready")  # by itself
    photo = admin.read(photo_id)
    assert photo["problem"] is None and admin.file(photo_id).status_code == 200


def test_one_that_the_drive_has_changed_is_not_called_damaged(
    admin: Photographer, db: Session, begin: Any, settings: Settings
) -> None:
    """Or one of which a restore has brought only half so far. When it is sent again it is good."""
    content = saved(drawn())
    photo_id = admin.add(content)["photo"]["id"]
    kept = next((settings.data_dir / "kept").glob("*.jpg"))
    kept.write_bytes(content[: len(content) // 2])
    begin()
    wait_until(lambda: admin.read(photo_id)["problem"] == "photo_unreadable")
    assert states(db) == ["waits"]
    again = admin.add(content)
    assert (again["was_there"], again["photo"]["problem"]) == (True, None)
    wait_for(db, "ready")


def test_the_pauses_grow_and_the_drive_is_never_given_up(db: Session, admin: Photographer) -> None:
    content = saved(drawn())
    photo_id = admin.add(content)["photo"]["id"]
    now, pauses = datetime(2026, 1, 1, tzinfo=UTC), []
    for _ in range(9):
        store.put_off(db, photo_id, hashlib.sha256(content).digest(), "photo_unreadable", now)
        photo = store.find(db, photo_id)
        assert photo.state == "waits" and photo.try_at is not None
        assert store.next_waiting(db, photo.try_at - timedelta(seconds=1)) is None
        assert store.next_waiting(db, photo.try_at) is photo
        pauses.append(photo.try_at - now)
    assert pauses[0] <= timedelta(minutes=2) and pauses == sorted(pauses)
    assert timedelta(hours=1) <= pauses[-1] <= timedelta(days=1)


def test_each_kind_of_trouble_has_its_own_tries(db: Session, admin: Photographer) -> None:
    """Or one that waited long for the drive would be given up the first time it takes too long."""
    content = saved(drawn())
    photo_id, its = admin.add(content)["photo"]["id"], hashlib.sha256(content).digest()
    now = datetime(2026, 1, 1, tzinfo=UTC)
    for _ in range(store.MOST_TRIES + 1):
        store.put_off(db, photo_id, its, "photo_unreadable", now)
    for tries in range(1, store.MOST_TRIES + 1):
        store.put_off(db, photo_id, its, "photo_too_large", now)
        photo = store.find(db, photo_id)
        assert (photo.tries, photo.state) == (
            tries,
            "waits" if tries < store.MOST_TRIES else "faulty",
        )


def test_one_that_waits_for_the_drive_is_behind_those_that_are_new(
    db: Session, admin: Photographer
) -> None:
    first, second = (admin.add(saved(drawn(n)))["photo"]["id"] for n in (100, 101))
    now = datetime(2026, 1, 1, tzinfo=UTC)
    its = hashlib.sha256(saved(drawn(100))).digest()
    store.put_off(db, first, its, "photo_unreadable", now)
    found = store.next_waiting(db, now + timedelta(days=9))
    assert found is not None and found.id == second


def test_copies_that_were_lost_are_made_again(
    admin: Photographer, db: Session, begin: Any, settings: Settings
) -> None:
    contents = [saved(drawn()), saved(drawn(90))]
    first, second = (admin.add(content)["photo"]["id"] for content in contents)
    begin()
    wait_for(db, "ready", "ready")
    revision = admin.read(first)["revision"]
    shutil.rmtree(settings.data_dir / "made")
    assert admin.file(first).status_code == admin.file(first).status_code == 202
    wait_for(db, "ready", "ready")
    assert made(settings) == copies(contents[0])  # only what is asked for
    assert admin.file(first).status_code == 200
    assert admin.read(first)["revision"] == revision
    # One of the two is enough to be asked for the other.
    next((settings.data_dir / "made").rglob("*-large.jpg")).unlink()
    assert admin.file(first).status_code == 200
    assert admin.file(first, "large").status_code == 202
    wait_until(lambda: admin.file(first, "large").status_code == 200)
    assert admin.file(second, "large").status_code == 202


def test_the_folder_goes_while_a_copy_is_made(
    admin: Photographer, db: Session, begin: Any, settings: Settings, monkeypatch: Any
) -> None:
    content = saved(drawn())
    photo_id = admin.add(content)["photo"]["id"]
    start, begun = job._start, []

    def emptied(*places: Path) -> subprocess.Popen[bytes]:
        begun.append(places)
        if len(begun) == 1:  # as when it fails in the middle of that
            return subprocess.Popen([sys.executable, "-c", "pass"], start_new_session=True)
        return start(*places)

    monkeypatch.setattr(job, "_start", emptied)
    begin()
    wait_for(db, "ready")
    assert len(begun) == 2 and admin.file(photo_id).status_code == 200


def ending(monkeypatch: Any, bad: bytes, code: str) -> list[str]:
    """The process of this photo does that instead. The names of all that were begun."""
    start, begun = job._start, []

    def fails(source: Path, *places: Path) -> subprocess.Popen[bytes]:
        begun.append(source.name)
        if hashlib.sha256(bad).hexdigest() not in source.name:
            return start(source, *places)
        return subprocess.Popen([sys.executable, "-c", code], start_new_session=True)

    monkeypatch.setattr(job, "_start", fails)
    return begun


def test_a_photo_that_crashes_is_given_up_and_the_worker_goes_on(
    admin: Photographer, db: Session, begin: Any, monkeypatch: Any
) -> None:
    bad, good = saved(drawn()), saved(drawn(90))
    for content in (bad, good):
        admin.add(content)
    ending(monkeypatch, bad, "import os; os.abort()")
    begin()
    wait_for(db, "faulty", "ready")
    assert [one["problem"] for one in admin.every()] == [None, "photo_damaged"]


def test_one_that_the_drive_has_changed_and_that_crashes_waits_for_a_good_file(
    admin: Photographer, db: Session, begin: Any, settings: Settings, monkeypatch: Any
) -> None:
    content = saved(drawn())
    admin.add(content)
    kept = next((settings.data_dir / "kept").glob("*.jpg"))
    kept.write_bytes(bytes(len(content)))
    ending(monkeypatch, content, "import os; os.abort()")
    begin()
    wait_until(lambda: [one["problem"] for one in admin.every()] == ["photo_unreadable"])
    assert states(db) == ["waits"]


@pytest.mark.parametrize("ends", ["it is killed", "it takes too long"])
def test_one_that_the_machine_ended_is_tried_again_later_and_then_when_told_to(
    admin: Photographer, db: Session, begin: Any, monkeypatch: Any, ends: str
) -> None:
    bad, good = saved(drawn()), saved(drawn(90))
    photo_id = admin.add(bad)["photo"]["id"]
    admin.add(good)

    def at_rest(begun: list[str], count: int) -> bool:
        return len(begun) == count and jobs_of(db) == []

    code = "import os, time; " + ("time.sleep(60)" if "long" in ends else "os.kill(os.getpid(), 9)")
    with monkeypatch.context() as patch:
        begun = ending(patch, bad, code)
        patch.setattr(job, "MOST_SECONDS", 2 if "long" in ends else 60)
        begin()
        for tries in range(1, store.MOST_TRIES + 1):
            wait_until(partial(at_rest, begun, tries + 1))
            assert states(db) == ["waits" if tries < store.MOST_TRIES else "faulty", "ready"]
            assert admin.read(photo_id)["problem"] == "photo_too_large"
            is_due(db)
        admin.refused("photo_too_large", "GET", f"/{photo_id}/file/small")
    asked = admin.ask("POST", f"/{photo_id}/try-again")
    assert (asked["state"], asked["problem"], asked["revision"]) == ("waits", None, 1)
    wait_for(db, "ready", "ready")
    # Pressed twice, or on a page that was open for long.
    assert admin.ask("POST", f"/{photo_id}/try-again")["state"] == "ready"


def test_a_job_that_is_cut_off_goes_on_where_it_was(
    admin: Photographer, db: Session, begin: Any, monkeypatch: Any
) -> None:
    for width in range(100, 104):
        admin.add(saved(drawn(width)))
    start, begun, may_go_on = job._start, [], threading.Event()

    def slow(*places: Path) -> subprocess.Popen[bytes]:
        begun.append(places[0].name)
        if len(begun) == 3 and not may_go_on.is_set():
            code = "import time; time.sleep(60)"
            return subprocess.Popen([sys.executable, "-c", code], start_new_session=True)
        return start(*places)

    monkeypatch.setattr(job, "_start", slow)
    first = begin()
    wait_until(lambda: len(begun) == 3)
    first.end()
    assert states(db) == ["ready", "ready", "waits", "waits"]
    assert jobs_of(db) == [("photos", "waiting")]
    may_go_on.set()
    begin()
    wait_for(db, *["ready"] * 4)
    assert len(begun) == 5 and begun[2] == begun[3]


def test_many_are_made_in_batches_and_an_export_goes_first(
    admin: Photographer, db: Session, engine: Engine, begin: Any, monkeypatch: Any
) -> None:
    monkeypatch.setattr(job, "MOST_AT_ONCE", 2)
    for width in range(100, 105):
        admin.add(saved(drawn(width)))
    assert jobs_of(db) == [("photos", "waiting")]  # one for all of them
    start, begun, at_the_export = job._start, [], []

    def counted(*places: Path) -> subprocess.Popen[bytes]:
        begun.append(places)
        if len(begun) == 1:  # someone asks for a PDF meanwhile
            with Session(engine) as asking:  # this is in the worker's thread
                jobs.add(asking, "draft", admin.id, datetime.now(UTC))
                asking.commit()
        return start(*places)

    def draft(running: Running) -> None:
        at_the_export.append(len(begun))

    monkeypatch.setattr(job, "_start", counted)
    begin(draft=draft)
    wait_for(db, *["ready"] * 5)
    assert at_the_export == [1] and len(begun) == 5
    wait_until(lambda: jobs_of(db) == [("draft", "done")])


def test_photos_and_other_work_that_never_ends_take_turns(
    admin: Photographer, db: Session, engine: Engine, begin: Any, monkeypatch: Any
) -> None:
    """The scans of a long text are read by one job after another, each adding the next."""
    monkeypatch.setattr(job, "MOST_AT_ONCE", 2)
    for width in range(100, 105):
        admin.add(saved(drawn(width)))
    with Session(engine) as asking:
        jobs.add(asking, READ_SCANS, admin.id, datetime.now(UTC))
        asking.commit()
    begun, at_the_scans = counting(monkeypatch), []

    def scans(running: Running) -> None:
        at_the_scans.append(len(begun))

        def go_on(db: Session) -> None:
            if len(at_the_scans) < 30:
                jobs.add(db, READ_SCANS, None, datetime.now(UTC))

        running.finish(go_on)

    begin(**{READ_SCANS: scans})
    wait_for(db, *["ready"] * 5)
    assert at_the_scans[:2] == [2, 4]


def test_exports_that_follow_each_other_leave_one_photo_a_turn(
    admin: Photographer, db: Session, engine: Engine, begin: Any, monkeypatch: Any
) -> None:
    for width in range(100, 103):
        admin.add(saved(drawn(width)))
    with Session(engine) as asking:
        for _ in range(5):
            jobs.add(asking, "draft", admin.id, datetime.now(UTC))
        asking.commit()
    begun, at_the_export = counting(monkeypatch), []

    def draft(running: Running) -> None:
        at_the_export.append(len(begun))

        def go_on(db: Session) -> None:
            if len(at_the_export) < 30:
                jobs.add(db, "draft", None, datetime.now(UTC))

        running.finish(go_on)

    begin(draft=draft)
    wait_for(db, *["ready"] * 3)
    assert at_the_export[0] == 1 and set(at_the_export) >= {1, 2}


def test_no_room_on_the_drive_is_not_the_photos_fault(
    admin: Photographer, db: Session, begin: Any, monkeypatch: Any
) -> None:
    """The job ends before the drive is full, as the database may be on it. Once there is room it
    goes on, and nobody has to ask."""
    ids = [admin.add(saved(drawn(width)))["photo"]["id"] for width in (120, 90)]
    begun = counting(monkeypatch)
    usage, free = shutil.disk_usage, [LEFT_FREE + 1000]
    monkeypatch.setattr(shutil, "disk_usage", lambda path: usage(path)._replace(free=free[0]))
    begin()
    wait_until(lambda: jobs_of(db) == [("photos", "failed")])
    assert (states(db), begun) == (["waits"] * 2, [])
    assert [admin.read(one)["problem"] for one in ids] == ["no_room", None]
    is_due(db)
    time.sleep(1)  # several looks
    assert jobs_of(db) == [("photos", "failed")]  # and so it was not tried over and over
    free[0] = 10**12
    monkeypatch.setattr(store, "AFTER_FAILED", timedelta(0))
    wait_for(db, "ready", "ready")
    assert [admin.read(one)["problem"] for one in ids] == [None, None]


def test_a_drive_that_is_full_all_the_same(
    admin: Photographer, db: Session, begin: Any, monkeypatch: Any
) -> None:
    admin.add(saved(drawn()))
    monkeypatch.setattr(job, "_try", lambda *_: {"problem": "no_room", "why": "OSError"})
    begin()
    wait_until(lambda: jobs_of(db) == [("photos", "failed")])
    assert [one["problem"] for one in admin.every()] == ["no_room"]


@pytest.mark.parametrize("code", ["gave_up", "server_error"])
def test_photos_whose_job_failed_are_asked_for_again_after_a_pause(
    admin: Photographer, db: Session, code: str
) -> None:
    admin.add(saved(drawn()))
    now = datetime.now(UTC)

    def looks(at: datetime) -> list[tuple[str, str]]:
        store.ask_for_those_put_off(db, at)
        db.commit()
        return jobs_of(db)

    for state in ("waiting", "running"):
        db.execute(update(Job).values(state=state))
        assert looks(now + timedelta(days=1)) == [("photos", state)]
    db.execute(update(Job).values(state="failed", error=code, finished_at=now))
    assert looks(now + timedelta(seconds=20)) == [("photos", "failed")]
    assert looks(now + store.AFTER_FAILED) == [("photos", "failed"), ("photos", "waiting")]
    assert len(looks(now + timedelta(days=1))) == 2
    assert timedelta(minutes=1) <= store.AFTER_FAILED <= timedelta(minutes=15)


def test_one_that_is_added_while_the_last_one_is_made_is_not_forgotten(
    admin: Photographer, db: Session, begin: Any, monkeypatch: Any
) -> None:
    admin.add(saved(drawn()))
    finish = Running.finish
    added: list[Json] = []

    def late(running: Running, write: Any) -> None:
        if not added:
            added.append(admin.add(saved(drawn(90))))
        finish(running, write)

    monkeypatch.setattr(Running, "finish", late)
    begin()
    wait_for(db, "ready", "ready")


def test_a_job_that_is_waiting_is_not_begun_before_the_photo_is_there(
    admin: Photographer, db: Session, engine: Engine
) -> None:
    """Or it would look for the photo, find none, and nobody would ask for it again."""
    admin.add(saved(drawn()))
    now = datetime.now(UTC)
    with Session(engine) as adding, Session(engine) as taking:
        store.ask_for_copies(adding, None, now)
        assert jobs.take(taking, now) is None
        taking.rollback()
        adding.commit()
        assert jobs.take(taking, now) is not None
    assert len(jobs_of(db)) == 1


# --- one key, and words that were not read yet


def test_one_key_with_two_files_is_refused(
    admin: Photographer, db: Session, engine: Engine, root_engine: Engine
) -> None:
    first, second = saved(drawn()), saved(drawn(90))
    body = {"key": "samekey00000", "upload_id": admin.send(first)}
    made = admin.ask("POST", "", body)
    assert admin.ask("POST", "", body) == made
    other = body | {"upload_id": admin.send(second)}
    admin.refused("other_file", "POST", "", other)
    # Also if the other file is in the library.
    admin.add(second)
    admin.refused("other_file", "POST", "", other)
    assert len(states(db)) == 2


def test_one_key_with_two_files_at_once_is_refused(
    admin: Photographer, db: Session, engine: Engine, root_engine: Engine
) -> None:
    admin.add(saved(drawn(90)))  # to be held, so that both begin before either ends
    uploads = [admin.send(saved(drawn(width))) for width in (100, 101)]

    def add(upload_id: int) -> int:
        body = {"key": "samekey00000", "upload_id": upload_id}
        return int(admin.http.post("/api/photos", json=body).status_code)

    calls: list[Callable[[], int]] = [partial(add, upload_id) for upload_id in uploads]
    assert sorted(at_once(root_engine, engine, calls, hold="photos")) == [200, 409]
    assert len(states(db)) == 2


def test_what_the_file_says_is_also_read_after_a_restore(
    admin: Photographer, db: Session, begin: Any
) -> None:
    """Which gives every photo a new revision: see ops/backup/restore.sh."""
    told = exif({DESCRIPTION: "The boat"})
    first = admin.add(saved(drawn(), exif=told))["photo"]
    second = admin.add(saved(drawn(90), exif=told))["photo"]
    admin.write(admin.write(second, caption=[said("Mine")]), caption=[])
    db.rollback()
    db.execute(update(Photo).values(revision=5_000_000))
    db.commit()
    begin()
    wait_for(db, "ready", "ready")
    assert admin.read(first["id"])["caption"] == [said("The boat")]
    assert admin.read(second["id"])["caption"] == []


def test_a_late_verdict_changes_nothing(admin: Photographer, db: Session, begin: Any) -> None:
    """Another worker, which was away for long, may have made its copies meanwhile."""
    content = saved(drawn())
    photo_id, its = admin.add(content)["photo"]["id"], hashlib.sha256(content).digest()
    begin()
    wait_for(db, "ready")
    now = datetime.now(UTC)
    store.cannot_be_shown(db, photo_id, its, "photo_damaged")
    store.put_off(db, photo_id, its, "photo_too_large", now)
    db.commit()
    photo = admin.read(photo_id)
    assert (photo["state"], photo["problem"]) == ("ready", None)


# --- many of them


def test_two_thousand_photos_are_listed_soon_and_in_little(
    admin: Photographer, db: Session
) -> None:
    now = datetime.now(UTC)
    people = [record(db, f"Person {n}") for n in range(20)]
    photos = [
        Photo(
            made_key=f"p{n:011}",
            sha256=n.to_bytes(32, "big"),
            **{"extension": "jpg", "bytes": 1, "file_name": f"IMG_{n}.jpg", "state": "ready"},
            **{"width": 4000, "height": 3000, "caption": [said("Someone at the pier " * 3)]},
            **{"credit": "Ann Doe", "taken": {"literal": "summer of 1987"}, "note": "n" * 5000},
            **{"permission": "", "revision": 1, "created_at": now, "updated_at": now},
        )
        for n in range(2000)
    ]
    db.add_all(photos)
    db.flush()
    db.add_all(
        PhotoPerson(photo_id=photo.id, subject_id=person, position=n)
        for photo in photos
        for n, person in enumerate(people[:3])
    )
    db.commit()
    began = datetime.now(UTC)
    answer = admin.http.get("/api/photos")
    assert (datetime.now(UTC) - began).total_seconds() < 1.5
    assert len(answer.content) < 800_000
    listed = answer.json()["photos"]
    assert [one["id"] for one in listed] == sorted((one["id"] for one in listed), reverse=True)
    assert listed[0]["year"] == 1987 and listed[0]["people"] == people[:3]


def test_nothing_that_is_logged_names_the_photo(
    admin: Photographer, db: Session, begin: Any, caplog: pytest.LogCaptureFixture
) -> None:
    told = exif({DESCRIPTION: "Secret words"})
    admin.add(saved(Image.effect_noise((300, 300), 50), exif=told)[:3000], "Secret name.jpg")
    begin()
    wait_for(db, "faulty")
    assert "photo_damaged" in caplog.text and "ecret" not in caplog.text


def test_versions_and_people_go_with_nobody(db: Session, admin: Photographer, photo: Json) -> None:
    """The rows stay when who wrote them goes."""
    admin.write(photo, note="x")
    db.rollback()
    db.execute(text("DELETE FROM login_sessions"))
    db.delete(db.get_one(User, admin.id))
    db.commit()
    assert db.scalars(select(Photo.updated_by)).one() is None
    assert db.scalars(select(PhotoVersion.created_by)).one() is None
