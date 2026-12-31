"""The photos that the texts show, over HTTP: who gets them, and where each stands."""

import io
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi import FastAPI
from PIL import Image
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from clcbook.models import Photo, Piece, Role
from tests.integration import test_photos
from tests.integration.test_photos import Json, Photographer, said, wait_for
from tests.integration.test_texts import Author
from tests.photo_files import drawn, saved
from tests.unit.test_document import A, B, h, p, photo

# The fixtures of the library.
app, begin, settings = test_photos.app, test_photos.begin, test_photos.settings
K, L, M = "k" * 12, "l" * 12, "m" * 12


@pytest.fixture
def admin(app: FastAPI, db: Session) -> Author:
    return Author(app, db, Role.ADMIN)


@pytest.fixture
def library(app: FastAPI, db: Session) -> Photographer:
    return Photographer(app, db, Role.CONTRIBUTOR)


def add(library: Photographer, width: int, **content: Any) -> int:
    """A photo with these words. Each has another width, or they would be the same one."""
    made = library.add(saved(drawn(width, 80)))["photo"]
    return int(library.write(made, **content)["id"] if content else made["id"])


def shown(author: Author, piece_id: int) -> list[Json]:
    found: list[Json] = author.call("GET", f"/pieces/{piece_id}/photos")
    return found


def test_the_photos_of_a_text_once_each_and_without_what_is_private(
    admin: Author, library: Photographer
) -> None:
    one = add(library, 120, caption=[said("The hall", "italic")], credit="Avery", note="secret")
    two = add(library, 130, permission="secret")
    unused = add(library, 140)
    piece = admin.chapter(
        "One", photo(two, K), p("x"), photo(one, L), photo(two, M), photo(unused + 9, "n" * 12)
    )
    empty = {"width": None, "height": None, "state": "waits", "removed": False, "file": ""}
    assert [len(entry.pop("file")) for entry in shown(admin, piece)] == [12, 12]
    assert [entry | {"file": ""} for entry in shown(admin, piece)] == [
        {"photo_id": two, "caption": [], "credit": "", **empty},
        {"photo_id": one, "caption": [said("The hall", "italic")], "credit": "Avery", **empty},
    ]
    assert shown(admin, admin.chapter("Two", p("x"))) == []
    # One that is removed is told of, and the text stays as it is and can be saved.
    library.ask("POST", f"/{one}/remove")
    assert [entry["removed"] for entry in shown(admin, piece)] == [False, True]
    blocks = admin.read(piece)["text"]["content"]
    admin.save(piece, admin.open(piece), 1, p("Before"), *blocks)


def test_the_outline_counts_the_photos_of_each_piece_and_section(admin: Author) -> None:
    text = [photo(1, K), h(1, A, "One"), photo(2, L), h(2, B, "Topic"), photo(2, M), p("x")]
    one = admin.chapter("One", *text)
    entry = admin.outline()["body"][0]
    (section,) = entry["sections"]
    assert (entry["photos"], section["photos"], section["topics"][0]["photos"]) == (3, 2, 1)
    admin.ask("POST", "/trash", {"item": {"piece_id": one}})
    assert admin.outline()["trash"][0]["photos"] == 3


def test_a_photo_is_given_only_through_a_text_that_shows_it(
    admin: Author,
    library: Photographer,
    db: Session,
    begin: Any,
) -> None:
    one, two = add(library, 1700), add(library, 130)
    piece, other = admin.chapter("One", photo(one)), admin.chapter("Two", photo(two))
    path = f"/pieces/{piece}/photos/{one}"
    assert admin.call("GET", f"{path}/small", status=202) == {"error": "not_ready"}
    begin()
    wait_for(db, "ready", "ready")
    (entry,) = shown(admin, piece)
    assert (entry["state"], entry["width"], entry["height"]) == ("ready", 1700, 80)
    for size, wide in (("small", 400), ("large", 1600)):
        answer = admin.http.get(f"/api{path}/{size}")
        assert (answer.status_code, answer.headers["content-type"]) == (200, "image/jpeg")
        assert Image.open(io.BytesIO(answer.content)).width == wide
        assert answer.headers["cache-control"].startswith("private, ")
    # The original is for those who work on the library.
    admin.refuse("invalid_request", "GET", f"{path}/original")
    for where in (
        *(f"/pieces/{piece}/photos/{two}/small", f"/pieces/{other}/photos/{one}/small"),
        *(f"/pieces/{piece}/photos/{two + 9}/small", f"/pieces/{other + 9}/photos/{one}/small"),
        f"/pieces/{other + 9}/photos",
    ):
        admin.refuse("not_found", "GET", where)
    library.ask("POST", f"/{one}/remove")
    admin.refuse("not_found", "GET", f"{path}/small")
    library.ask("POST", f"/{one}/put-back")
    assert admin.http.get(f"/api{path}/small").status_code == 200


def test_a_photo_that_was_never_in_the_library_is_not_found(admin: Author) -> None:
    piece = admin.chapter("One", photo(99))
    assert shown(admin, piece) == []
    admin.refuse("not_found", "GET", f"/pieces/{piece}/photos/99/small")


def test_nothing_of_a_text_that_cannot_be_seen(
    admin: Author, library: Photographer, db: Session
) -> None:
    """One that went into another, and one whose time in the trash is over."""
    one = add(library, 120)
    first, second = admin.chapter("One", p("x")), admin.chapter("Two", photo(one))
    third = admin.chapter("Three", photo(one))
    admin.ask("POST", "/reshape", {"item": {"piece_id": second}, "combine_with_previous": True})
    admin.ask("POST", "/trash", {"item": {"piece_id": third}})
    long_ago = datetime.now(UTC) - timedelta(days=31)
    db.execute(update(Piece).where(Piece.id == third).values(trashed_at=long_ago))
    db.commit()
    assert [entry["photo_id"] for entry in shown(admin, first)] == [one]
    for hidden in (second, third):
        admin.refuse("not_found", "GET", f"/pieces/{hidden}/photos")
        admin.refuse("not_found", "GET", f"/pieces/{hidden}/photos/{one}/small")


def test_who_may_not_read_the_text_gets_no_photo_of_it(
    app: FastAPI,
    admin: Author,
    library: Photographer,
    db: Session,
) -> None:
    one = add(library, 120)
    piece = admin.chapter("One", photo(one))
    paths = [f"/pieces/{piece}/photos", f"/pieces/{piece}/photos/{one}/small", "/photos/used"]
    contributor, reviewer = Author(app, db, Role.CONTRIBUTOR), Author(app, db, Role.REVIEWER)
    assert len(shown(contributor, piece)) == 1
    reviewer.refuse("not_allowed", "GET", f"/pieces/{piece}")
    for path in paths:
        reviewer.refuse("not_allowed", "GET", path)
    reviewer.http.cookies.clear()
    for path in paths:
        assert reviewer.call("GET", path, status=401) == {"error": "not_signed_in"}


def test_where_each_photo_is_used(admin: Author, db: Session) -> None:
    """In the order of the book. What is in the trash is not in the book."""
    second = admin.chapter("Two", photo(7, K), h(1, B), photo(3, L))
    first = admin.chapter("One", h(1, A), photo(7, K), p("x"), photo(7, M))
    admin.move(first, place="body", before=second)
    gone = admin.chapter("Three", photo(5))
    admin.ask("POST", "/trash", {"item": {"piece_id": gone}})
    assert db.scalars(select(Photo)).all() == []  # which is not asked

    def at(piece_id: int, block_id: str, section_id: str | None) -> Json:
        return {"piece_id": piece_id, "block_id": block_id, "section_id": section_id}

    assert admin.call("GET", "/photos/used") == {
        "7": [at(first, K, A), at(first, M, A), at(second, K, None)],
        "3": [at(second, L, B)],
    }
