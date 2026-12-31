"""Another file for a photo: a better scan takes the place of the first one everywhere at once."""

import hashlib
from collections.abc import Callable
from datetime import UTC, datetime
from functools import partial
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from clcbook.config import Settings
from clcbook.models import AuditEntry, Photo, Role
from clcbook.photos import job, store
from tests.integration import test_photos
from tests.integration.test_photos import Json, Photographer, record, said, wait_for
from tests.integration.test_sources import at_once
from tests.integration.test_texts import Author
from tests.photo_files import DESCRIPTION, drawn, exif, saved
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
    found: Json = by.ask("POST", f"/{photo['id']}/files", body, status)
    return found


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
    # What is written about it stays, also its number, so that nobody's form is out of date.
    assert given | {"state": "", "width": 0, "height": 0} == small | {
        **{"file": mark(SHARP), "file_name": "sharp.jpg"},
        **{"state": "", "width": 0, "height": 0},
    }
    wait_for(db, "ready")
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
    wait_for(db, "ready")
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
    assert store.next_waiting(db, now) is not None  # at once, and not after a pause
    after = library.read(small["id"])
    assert (after["state"], after["width"], after["caption"]) == ("waits", None, [])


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
    tried(SMALL)
    assert how() == given_up
    send(library, small, SHARP)
    assert how() == fresh
    tried(SMALL)
    assert how() == fresh
    tried(SHARP)
    assert how() == given_up
    again = library.ask("POST", f"/{small['id']}/try-again")
    assert again["file"] == mark(SHARP) and how() == fresh
    tried(SHARP)
    (former,) = formers(library, small)
    give(library, small, file_id=former["id"])
    assert how() == fresh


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
    assert stated(back) == stated(small)
    assert library.read(sharp["id"]) == sharp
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
    assert stated(give(library, small, file_id=first["id"])) == stated(small)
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
    calls: list[Callable[[], Json]] = [
        partial(give, library, small, upload_id=one) for one in uploads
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
