"""Another file for a photo: a better scan takes the place of the first one everywhere at once."""

import hashlib
import io
import shutil
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from functools import partial
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from PIL import Image
from sqlalchemy import Engine, func, select, update
from sqlalchemy.orm import Session

from clcbook.config import Settings
from clcbook.models import AuditEntry, Photo, PhotoLook, Role
from clcbook.photos import PHOTO_LOOK, job, store
from clcbook.uploads.store import LEFT_FREE
from tests.integration import test_photos
from tests.integration.test_photos import (
    Json,
    Photographer,
    copies,
    jobs_of,
    made,
    record,
    said,
    wait_for,
)
from tests.integration.test_restore_guards import wait_until
from tests.integration.test_sources import at_once
from tests.integration.test_texts import Author
from tests.photo_files import DESCRIPTION, drawn, exif, png_with, saved
from tests.unit.test_document import p
from tests.unit.test_document import photo as block

app, begin, settings = test_photos.app, test_photos.begin, test_photos.settings
SMALL, SHARP, THIRD = (saved(drawn(width, 80)) for width in (120, 1700, 900))


@pytest.fixture
def library(app: FastAPI, db: Session) -> Photographer:
    return Photographer(app, db, Role.CONTRIBUTOR)


@pytest.fixture
def small(library: Photographer) -> Json:
    found: Json = library.add(SMALL, "small.jpg")["photo"]
    return found


def mark(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()[:12]


def give(by: Photographer, photo: Json, status: int = 200, **body: Any) -> Json:
    return by.give(photo, status, **body)


def send(by: Photographer, photo: Json, content: bytes, name: str = "sharp.jpg") -> Json:
    return give(by, photo, upload_id=by.send(content, name))


def formers(by: Photographer, photo: Json) -> list[Json]:
    found: list[Json] = by.ask("GET", f"/{photo['id']}/files")
    return found


def stated(photo: Json) -> tuple[Any, ...]:
    return tuple(photo[name] for name in ("file", "file_name", "width", "state"))


def test_a_better_file_everywhere_and_back_again(
    library: Photographer, small: Json, db: Session, begin: Any, settings: Settings
) -> None:
    begin()
    wait_for(db, "ready")
    small = library.write(small, caption=[said("The boat")])
    assert stated(small) == (mark(SMALL), "small.jpg", 120, "ready")
    assert formers(library, small) == []
    given = send(library, small, SHARP)
    # What is written about it stays, also its number, so that nobody's form is out of date. And
    # its copies are there at once.
    assert given == small | {"file": mark(SHARP), "file_name": "sharp.jpg", "width": 1700}
    now = library.read(small["id"])
    assert stated(now) == (mark(SHARP), "sharp.jpg", 1700, "ready")
    assert library.every()[0]["file"] == mark(SHARP)
    assert library.file(small["id"], "original").content == SHARP
    (former,) = formers(library, small)
    assert former == {
        **{"id": former["id"], "file_name": "small.jpg", "width": 120, "height": 80},
        **{"bytes": len(SMALL), "replaced_at": former["replaced_at"], "by": "Test contributor"},
        "hidden_photo_id": None,
    }
    back = give(library, small, file_id=former["id"])
    assert back == small  # at once, as its copies are still there
    assert library.file(small["id"], "original").content == SMALL
    assert [one["file_name"] for one in formers(library, small)] == ["sharp.jpg"]
    kept = settings.data_dir / "kept"
    assert {path.read_bytes() for path in kept.glob("*.jpg")} == {SMALL, SHARP}
    db.rollback()
    actions = db.scalars(select(AuditEntry.action).where(AuditEntry.action.like("photo%")))
    assert list(actions) == ["photo_file_changed"] * 2


def test_the_address_of_a_picture_changes_with_its_file(
    app: FastAPI, library: Photographer, small: Json, db: Session, begin: Any
) -> None:
    author = Author(app, db, Role.ADMIN)
    piece = author.chapter("One", block(small["id"]))
    begin()
    wait_for(db, "ready")
    paths = (f"/api/photos/{small['id']}/file", f"/api/pieces/{piece}/photos/{small['id']}")

    def cached(path: str, file: str | None) -> bool:
        named = f"?file={file}" if file else ""
        answer = author.http.get(f"{path}/small{named}")
        assert answer.status_code == 200
        said = answer.headers["cache-control"]
        assert said in ("private, max-age=31536000, immutable", "private, no-cache")
        return "immutable" in said

    for path in paths:
        assert cached(path, mark(SMALL))
        # Nobody may keep the new picture under the address of the old one, nor the other way.
        assert not cached(path, None) and not cached(path, mark(SHARP))
    send(library, small, SHARP)
    wait_for(db, "ready")
    for path in paths:
        assert cached(path, mark(SHARP)) and not cached(path, mark(SMALL))
    assert author.call("GET", f"/pieces/{piece}/photos")[0]["file"] == mark(SHARP)


def test_the_same_file_and_a_second_try_change_nothing(library: Photographer, small: Json) -> None:
    assert send(library, small, SMALL) == small and formers(library, small) == []
    upload = library.send(SHARP)
    first = give(library, small, upload_id=upload)
    assert give(library, small, upload_id=upload) == first
    assert len(formers(library, small)) == 1


def test_the_small_file_sent_again_is_the_photo_that_had_it(
    library: Photographer, small: Json
) -> None:
    now = send(library, small, SHARP)
    assert library.add(SMALL) == {"photo": now, "was_there": True}
    assert len(library.every()) == 1


def test_what_the_better_file_says_of_itself_fills_what_is_empty(
    library: Photographer, small: Json, db: Session, begin: Any
) -> None:
    begin()
    wait_for(db, "ready")
    send(library, small, saved(drawn(900), exif=exif({DESCRIPTION: "The pier"})))
    assert library.read(small["id"])["caption"] == [said("The pier")]


def test_the_worker_was_at_the_former_file(
    library: Photographer, small: Json, db: Session, settings: Settings
) -> None:
    """What it says of that one is not true of the new one."""
    was = job._next(db, settings.data_dir)
    assert was is not None
    db.rollback()
    send(library, small, SHARP)
    now = datetime.now(UTC)
    nothing: Json = {"caption": [said("Wrong")], "credit": "", "taken": None}
    store.copies_made(db, was.id, was.sha256, 120, 80, nothing, now)
    store.cannot_be_shown(db, was.id, was.sha256, "photo_damaged")
    store.put_off(db, was.id, was.sha256, "photo_unreadable", now)
    db.commit()
    after = library.read(small["id"])
    assert (after["state"], after["width"], after["caption"]) == ("ready", 1700, [])


def test_another_file_begins_anew_and_so_does_try_again(
    library: Photographer, small: Json, db: Session
) -> None:
    """What was the matter with one file, and how often it was tried, is not true of another."""

    def tried(content: bytes) -> None:
        its, now = hashlib.sha256(content).digest(), datetime.now(UTC)
        for _ in range(store.MOST_TRIES):
            store.put_off(db, small["id"], its, "photo_too_large", now)
        db.commit()

    def how() -> tuple[Any, ...]:
        db.rollback()
        photo = store.find(db, small["id"])
        return photo.state, photo.problem, photo.tries, photo.try_at

    fresh, given_up = ("waits", None, 0, None), ("faulty", "photo_too_large", 4, None)
    ready = ("ready", None, 0, None)
    tried(SMALL)
    assert how() == given_up
    send(library, small, SHARP)
    assert how() == ready
    tried(SMALL)
    tried(SHARP)
    assert how() == ready
    db.execute(update(Photo).values(state="waits"))
    tried(SHARP)
    assert how() == given_up
    again = library.ask("POST", f"/{small['id']}/try-again")
    assert again["file"] == mark(SHARP) and how() == fresh
    tried(SHARP)
    (former,) = formers(library, small)
    give(library, small, file_id=former["id"])
    assert how() == ready


def test_the_answer_was_lost_and_it_has_another_file_since(
    library: Photographer, db: Session
) -> None:
    first = library.add(SMALL, key="thesamekey00")["photo"]
    now = send(library, first, SHARP)
    assert library.add(SMALL, key="thesamekey00") == {"photo": now, "was_there": False}
    body = {"key": "thesamekey00", "upload_id": library.send(THIRD)}
    assert library.ask("POST", "", body, 409) == {"error": "other_file"}
    assert len(library.every()) == 1


# --- a file that is a photo of its own


def test_a_file_that_is_a_photo_of_its_own(library: Photographer, small: Json, db: Session) -> None:
    ann, ben, pier = record(db, "Ann"), record(db, "Ben"), record(db, "The pier", "place")
    small = library.write(small, caption=[said("The boat")], people=[ann], note="mine")
    sharp = library.write(
        library.add(SHARP, "own.jpg")["photo"],
        **{"caption": [said("Another")], "credit": "Ann Doe", "people": [ben, ann]},
        **{"place_id": pier, "note": "its own"},
    )
    upload = library.send(SHARP, "again.jpg")
    # It is said first, and nothing is done.
    asked = give(library, small, 409, upload_id=upload)
    assert asked == {"error": "file_is_photo", "photo_id": sharp["id"]}
    assert give(library, small, 409, photo_id=sharp["id"]) == asked
    assert (library.read(small["id"]), library.read(sharp["id"])) == (small, sharp)
    now = give(library, small, upload_id=upload, agreed=True)
    assert stated(now)[:2] == (mark(SHARP), "own.jpg")
    assert now["revision"] == small["revision"] + 1
    assert (now["caption"], now["credit"]) == ([said("The boat")], "Ann Doe")
    assert (now["people"], now["place_id"], now["note"]) == ([ann, ben], pier, "mine")
    hidden = library.read(sharp["id"])
    assert hidden["removed"] and hidden["note"] == "its own"
    (former,) = formers(library, small)
    assert former["hidden_photo_id"] == sharp["id"]
    assert library.add(SMALL)["photo"]["id"] == small["id"]  # and not the one that is hidden
    # Back: both are as they were, but for what was filled in.
    back = give(library, small, file_id=former["id"])
    assert stated(back) == (*stated(small)[:2], 120, "ready")
    # It was read since.
    assert library.read(sharp["id"]) == sharp | {"state": "ready", "width": 1700, "height": 80}
    # And once more, which asks as the first time.
    (former,) = formers(library, small)
    assert give(library, small, 409, file_id=former["id"]) == asked
    assert give(library, small, file_id=former["id"], agreed=True)["file"] == mark(SHARP)
    assert library.read(sharp["id"])["removed"]


def test_back_when_there_was_a_third_file_since(library: Photographer, small: Json) -> None:
    sharp = library.add(SHARP, "own.jpg")["photo"]
    give(library, small, photo_id=sharp["id"], agreed=True)
    send(library, small, THIRD, "third.jpg")
    first = next(one for one in formers(library, small) if one["file_name"] == "small.jpg")
    assert stated(give(library, small, file_id=first["id"]))[:2] == stated(small)[:2]
    assert library.read(sharp["id"]) == sharp
    assert [one["file_name"] for one in formers(library, small)] == ["third.jpg", "own.jpg"]


def test_back_when_another_photo_has_the_file_by_now(library: Photographer, small: Json) -> None:
    sharp = library.add(SHARP, "own.jpg")["photo"]
    give(library, small, photo_id=sharp["id"], agreed=True)
    send(library, small, THIRD)
    other = library.add(saved(drawn(333)))["photo"]
    send(library, other, SHARP)
    first = next(one for one in formers(library, small) if one["file_name"] == "small.jpg")
    refused = give(library, small, 409, file_id=first["id"])
    assert refused == {"error": "file_elsewhere", "photo_id": other["id"]}
    assert library.read(small["id"])["file"] == mark(THIRD)


def test_one_that_was_removed_gives_its_file_without_a_question(
    library: Photographer, small: Json
) -> None:
    sharp = library.write(library.add(SHARP)["photo"], credit="Not this")
    library.ask("POST", f"/{sharp['id']}/remove")
    now = send(library, small, SHARP)
    assert (now["file"], now["credit"]) == (mark(SHARP), "")
    (former,) = formers(library, small)
    give(library, small, file_id=former["id"])
    again = library.read(sharp["id"])
    assert again["removed"]  # as somebody wanted it


def test_one_that_stands_in_the_book_keeps_its_file(
    app: FastAPI, library: Photographer, small: Json, db: Session
) -> None:
    author = Author(app, db, Role.ADMIN)
    sharp = library.add(SHARP)["photo"]
    author.chapter("One", p("x"), block(sharp["id"]))
    for body in ({"photo_id": sharp["id"]}, {"upload_id": library.send(SHARP)}):
        for agreed in (False, True):
            refused = give(library, small, 409, **body, agreed=agreed)
            assert refused == {"error": "file_in_book", "photo_id": sharp["id"]}
    assert (library.read(small["id"]), library.read(sharp["id"])) == (small, sharp)


def test_one_that_stands_in_a_chapter_in_the_trash_keeps_its_file_too(
    app: FastAPI, library: Photographer, small: Json, db: Session
) -> None:
    author = Author(app, db, Role.ADMIN)
    sharp = library.add(SHARP)["photo"]
    piece = author.chapter("One", p("x"), block(sharp["id"]))
    author.call("POST", "/outline/trash", {"item": {"piece_id": piece}})
    for body in ({"photo_id": sharp["id"]}, {"upload_id": library.send(SHARP)}):
        for agreed in (False, True):
            refused = give(library, small, 409, **body, agreed=agreed)
            assert refused == {"error": "file_in_trash", "photo_id": sharp["id"]}
    assert (library.read(small["id"]), library.read(sharp["id"])) == (small, sharp)
    author.call("POST", "/outline/put-back", {"item": {"piece_id": piece}})
    (stands,) = author.call("GET", f"/pieces/{piece}/photos")
    assert (stands["file"], stands["removed"]) == (mark(SHARP), False)


def test_a_file_that_it_had_by_way_of_a_trade(library: Photographer) -> None:
    contents = {name: saved(drawn(300 + n)) for n, name in enumerate("ABCD")}
    one = library.add(contents["A"], "A.jpg")["photo"]
    send(library, one, contents["B"], "B.jpg")
    two = library.add(contents["C"], "C.jpg")["photo"]
    send(library, two, contents["A"], "A.jpg")
    give(library, two, upload_id=library.send(contents["B"], "B.jpg"), agreed=True)
    library.ask("POST", f"/{one['id']}/put-back")
    given = send(library, one, contents["D"], "D.jpg")
    assert given["file"] == mark(contents["D"])
    assert [former["file_name"] for former in formers(library, one)] == ["A.jpg", "B.jpg"]
    assert library.read(two["id"])["file"] == mark(contents["B"])


def test_two_at_once(
    library: Photographer, small: Json, root_engine: Engine, engine: Engine
) -> None:
    uploads = [library.send(content) for content in (SHARP, THIRD)]
    for one in uploads:
        library.look(small, upload_id=one)
    path = f"/{small['id']}/files"
    calls: list[Callable[[], Json]] = [
        partial(library.ask, "POST", path, {"upload_id": one}) for one in uploads
    ]
    at_once(root_engine, engine, calls, hold="photos")
    now = library.read(small["id"])
    assert len(formers(library, small)) == 2 and now["file"] in (mark(SHARP), mark(THIRD))


# --- what is refused


def test_what_is_refused(app: FastAPI, library: Photographer, small: Json, db: Session) -> None:
    path = f"/{small['id']}/files"
    other = library.add(THIRD)["photo"]
    send(library, other, SHARP)
    (its,) = formers(library, other)
    for wrong in (
        *({}, {"upload_id": 1, "photo_id": 1}, {"upload_id": 0}, {"photo_id": 1, "more": 1}),
        *({"agreed": True}, {"file_id": "1"}),
    ):
        library.refused("invalid_request", "POST", path, wrong)
    for unknown in ({"upload_id": 9999}, {"photo_id": 9999}, {"file_id": its["id"]}):
        library.refused("not_found", "POST", path, unknown)
    library.refused("not_found", "GET", "/9999/files")
    assert send(library, small, SMALL) == small
    assert give(library, small, photo_id=small["id"]) == small
    reviewer = Photographer(app, db, Role.REVIEWER)
    reviewer.refused("not_allowed", "GET", path)
    reviewer.refused("not_allowed", "POST", path, {"photo_id": other["id"]})
    library.ask("POST", f"/{small['id']}/remove")
    library.refused("photo_removed", "POST", path, {"photo_id": other["id"]})


def test_both_have_a_file_of_their_own_at_every_moment(
    library: Photographer, small: Json, db: Session, settings: Settings
) -> None:
    sharp = library.add(SHARP)["photo"]
    give(library, small, photo_id=sharp["id"], agreed=True)
    rows = db.scalars(select(Photo)).all()
    paths = [Path(settings.data_dir, "kept", f"{one.sha256.hex()}.jpg") for one in rows]
    assert {path.read_bytes() for path in paths} == {SMALL, SHARP}


# --- looking at it first


def test_a_file_is_looked_at_before_anything_changes(
    library: Photographer, small: Json, db: Session, begin: Any
) -> None:
    begin()
    wait_for(db, "ready")
    small = library.read(small["id"])
    upload = library.send(SHARP, "sharp.jpg")
    path = f"/{small['id']}/files"
    assert library.ask("POST", path, {"upload_id": upload}, 409) == {"error": "file_not_seen"}
    first = library.ask("POST", f"{path}/look", {"upload_id": upload})
    assert (first["state"], first["width"], first["hides"]) == ("waits", None, None)

    def now() -> Json:
        found: Json = library.ask("POST", f"{path}/look", {"upload_id": upload})
        return found

    wait_until(lambda: now()["state"] == "ready")
    seen = now()
    assert seen == first | {"state": "ready", "width": 1700, "height": 80}
    assert (seen["file"], seen["file_name"]) == (mark(SHARP), "sharp.jpg")
    picture = f"/api/photos/looks/{seen['id']}/large"
    with Image.open(io.BytesIO(library.http.get(f"{picture}?file={seen['file']}").content)) as its:
        assert its.size == (1600, 75)
    assert library.http.get(f"{picture}?file={mark(SMALL)}").status_code == 404
    assert library.read(small["id"]) == small and formers(library, small) == []
    assert library.ask("POST", path, {"upload_id": upload})["file"] == mark(SHARP)
    # The one that it had is looked at too. Nothing has to be made for that.
    (former,) = formers(library, small)
    again = library.look(small, file_id=former["id"])
    assert (again["width"], again["file_name"], again["hides"]) == (120, "small.jpg", None)


@pytest.mark.parametrize(
    ("content", "problem"),
    [
        (b"\xff\xd8\xff" + b"nothing of a picture " * 50, "photo_damaged"),
        (saved(drawn(900), "PNG")[:300], "photo_damaged"),
        (png_with(20), "photo_damaged"),
    ],
)
def test_one_that_cannot_be_shown_takes_no_photos_place(
    library: Photographer, small: Json, content: bytes, problem: str
) -> None:
    upload = library.send(content, "torn")
    seen = library.look(small, upload_id=upload)
    assert (seen["state"], seen["problem"], seen["width"]) == ("faulty", problem, None)
    assert give(library, small, 409, upload_id=upload) == {"error": problem}
    assert library.read(small["id"]) == small and formers(library, small) == []


def test_what_is_said_of_a_file_before(library: Photographer, small: Json, db: Session) -> None:
    sharp = library.add(SHARP, "own.jpg")["photo"]
    seen = library.look(small, photo_id=sharp["id"])
    assert (seen["hides"], seen["file_name"], seen["width"]) == (sharp["id"], "own.jpg", 1700)
    assert library.look(small, upload_id=library.send(SHARP))["hides"] == sharp["id"]
    give(library, small, photo_id=sharp["id"], agreed=True)
    (former,) = formers(library, small)
    assert library.look(small, file_id=former["id"])["hides"] is None  # it is put back instead
    assert library.look(small, 409, photo_id=small["id"]) == {"error": "file_there"}
    path = f"/{small['id']}/files/look"
    library.refused("not_found", "POST", path, {"file_id": 9999})
    library.refused("invalid_request", "POST", path, {"upload_id": 1, "agreed": True})
    library.ask("POST", f"/{small['id']}/remove")
    library.refused("photo_removed", "POST", path, {"photo_id": sharp["id"]})


def test_what_nobody_used_goes_after_a_day(
    app: FastAPI, library: Photographer, small: Json, db: Session, settings: Settings
) -> None:
    send(library, small, SHARP)
    library.look(small, upload_id=library.send(THIRD))
    assert copies(SHARP, THIRD) <= made(settings)
    db.execute(update(PhotoLook).values(asked_at=datetime.now(UTC) - timedelta(days=2)))
    db.commit()
    library.look(small, upload_id=library.send(saved(drawn(333))))
    assert copies(SHARP) <= made(settings) and not copies(THIRD) & made(settings)
    db.rollback()
    assert db.scalar(select(func.count()).select_from(PhotoLook)) == 1


def test_it_is_tried_again_and_two_ask_for_it_once(
    library: Photographer, small: Json, db: Session, settings: Settings
) -> None:
    upload = library.send(SHARP)
    path = Path(settings.data_dir, "kept", f"{hashlib.sha256(SHARP).hexdigest()}.jpg")
    path.rename(path.with_suffix(".away"))
    assert library.look(small, upload_id=upload)["problem"] == "photo_unreadable"
    path.with_suffix(".away").rename(path)
    assert library.look(small, upload_id=upload)["state"] == "faulty"  # it was only just tried
    db.execute(update(PhotoLook).values(asked_at=datetime.now(UTC) - timedelta(minutes=1)))
    db.commit()
    for _ in range(3):
        look = f"/{small['id']}/files/look"
        assert library.ask("POST", look, {"upload_id": upload})["state"] == "waits"
    assert [kind for kind, _ in jobs_of(db) if kind == PHOTO_LOOK] == [PHOTO_LOOK]
    assert library.look(small, upload_id=upload)["state"] == "ready"


def test_a_look_needs_room_as_the_copies_of_a_photo_do(
    library: Photographer, small: Json, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    upload = library.send(SHARP)
    usage = shutil.disk_usage
    with monkeypatch.context() as patch:
        full = LEFT_FREE + 1000
        patch.setattr(shutil, "disk_usage", lambda path: usage(path)._replace(free=full))
        seen = library.look(small, upload_id=upload)
    assert (seen["state"], seen["problem"]) == ("faulty", "no_room")
    assert library.read(small["id"])["file"] == mark(SMALL)


def test_one_that_the_drive_has_changed_is_not_called_damaged(
    library: Photographer, small: Json, settings: Settings
) -> None:
    upload = library.send(SHARP)
    kept = Path(settings.data_dir, "kept", f"{hashlib.sha256(SHARP).hexdigest()}.jpg")
    kept.write_bytes(bytes(len(SHARP)))
    assert library.look(small, upload_id=upload)["problem"] == "photo_unreadable"
