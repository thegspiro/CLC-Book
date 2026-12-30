"""Finding and replacing in the whole book, through HTTP, against a real database."""

from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from clcbook.models import PieceVersion, VersionReason
from clcbook.writing.view import MOST_FOUND
from tests.integration.test_outline import (
    Json,
    Writer,
    admin,
    app,
    book_text,
    everything,
    helper,
    texts,
    timeless,
    written,
)
from tests.unit.test_document import A, M, T, doc, footnote, h, p, private, tag, text, words

__all__ = ["admin", "app", "helper"]  # fixtures


def look(writer: Writer, words: str, **more: Any) -> Json:
    return writer.ask("POST", "/find", {"words": words, **more})


def every(found: Json) -> list[Json]:
    return [
        {
            "piece_id": piece["id"],
            "state": piece["state"],
            "numbers": [match["number"] for match in piece["matches"]],
        }
        for piece in found["pieces"]
    ]


def body(words: str, new: str, pieces: list[Json], **more: Any) -> Json:
    return {"words": words, "new": new, "pieces": pieces, **more}


def test_it_finds_in_the_order_of_the_outline_and_not_in_the_trash(admin: Writer) -> None:
    gone = admin.chapter("Hall gone", p("hall"))
    admin.ask("POST", "/trash", {"item": {"piece_id": gone}})
    aside = admin.chapter("Aside", p("hall"), kind="page", place="aside")
    loose = admin.chapter("Loose", p("hall"), kind="page", place="loose")
    one = admin.chapter("One", p("x", footnote("the hall")), h(1, A, "Home"), p("A Hall here"))
    part = admin.add("Part of the hall", kind="part")
    two = admin.chapter("Two", p("no"), part_id=part)
    three = admin.chapter("Three", p("hall"), part_id=part)
    front = admin.chapter("Preface", p("hall"), kind="page", place="front")
    found = look(admin, "hall", new="room")
    assert [piece["id"] for piece in found["pieces"]] == [front, one, part, three, loose, aside]
    assert two not in [piece["id"] for piece in found["pieces"]]
    assert [piece["chapter"] for piece in found["pieces"]] == [None, 1, None, 3, None, None]
    assert (found["total"], found["shown"]) == (7, 7)
    note, words = found["pieces"][1]["matches"]
    assert (note["where"], note["note_id"], note["becomes"]) == ("footnote", "f" * 12, "room")
    assert words == {
        "number": 1,
        "where": "text",
        "heading_id": A,
        "heading": "Home",
        "note_id": None,
        "block": 2,
        "start": 2,
        "end": 6,
        "before": "A ",
        "words": "Hall",
        "after": " here",
        "becomes": "Room",
        "tags": [],
        "marks": [],
    }


def test_only_so_many_are_shown(admin: Writer) -> None:
    admin.chapter("One", p("x " * (MOST_FOUND + 5)))
    admin.chapter("Two", p("x"))
    found = look(admin, "x")
    assert (found["total"], found["shown"]) == (MOST_FOUND + 6, MOST_FOUND)
    assert [(piece["count"], len(piece["matches"])) for piece in found["pieces"]] == [
        (MOST_FOUND + 5, MOST_FOUND)
    ]


def test_replacing_is_one_step_that_can_be_undone(admin: Writer, db: Session) -> None:
    one = admin.chapter("The Hall", p("a hall"), h(1, A, "Hall"))
    two = admin.chapter("Two", p("hall hall"))
    other = admin.chapter("Other", *book_text())
    before, outline = texts(db), admin.outline()
    pieces = every(look(admin, "hall"))
    pieces[1]["numbers"] = [1]
    after = admin.ask("POST", "/replace", body("hall", "room", pieces))
    assert after["can_undo"]["code"] == "replace"
    assert [piece["title"] for piece in after["body"]] == ["The Room", "Two", "Other"]
    assert written(db, one) == doc(p("a room"), h(1, A, "Room"))
    assert written(db, two) == doc(p("hall room"))
    assert written(db, other) == before[other]
    kept = db.scalars(select(PieceVersion)).all()
    assert {(v.piece_id, v.reason) for v in kept} == {
        (one, VersionReason.OUTLINE),
        (two, VersionReason.OUTLINE),
    }
    assert timeless(admin.undo()) == timeless(outline | {"made": None})
    assert texts(db) == before


def test_tags_come_off_the_words_that_go_and_undo_brings_them_back(
    admin: Writer, db: Session
) -> None:
    one = admin.chapter(
        "One",
        p("Then ", text("Avery", tag()), " came"),
        p(text("Thomas Avery", tag("u" * 12)), " and ", text("Mr.", private("like")), " Avery"),
        p("x", footnote(words("So ", text("Avery", tag("v" * 12))))),
    )
    before = texts(db)
    found = look(admin, "Avery", new="Baker")
    said = [(match["tags"], match["marks"]) for match in found["pieces"][0]["matches"]]
    assert said == [([T], []), ([], []), ([], []), (["v" * 12], [])]
    admin.ask("POST", "/replace", body("Avery", "Baker", every(found)))
    assert written(db, one) == doc(
        p("Then Baker came"),
        p(text("Thomas Baker", tag("u" * 12)), " and ", text("Mr.", private("like")), " Baker"),
        p("x", footnote("So Baker")),
    )
    admin.undo()
    assert texts(db) == before
    crossing = look(admin, "Mr. Avery", new="Dr. Baker")["pieces"][0]["matches"][0]
    assert (crossing["tags"], crossing["marks"]) == ([], [M])


def test_it_is_refused_whole_if_one_chapter_was_written_in(admin: Writer, db: Session) -> None:
    one, two = admin.chapter("One", p("hall")), admin.chapter("Two", p("hall"))
    pieces = every(look(admin, "hall"))
    admin.write(two, p("a hall"))
    admin.refused("changed_since", "POST", "/replace", body("hall", "room", pieces))
    assert written(db, one) == doc(p("hall"))
    pieces = every(look(admin, "hall"))
    admin.ask("PATCH", "/items", {"item": {"piece_id": one}, "title": "A hall"})
    admin.refused("changed_since", "POST", "/replace", body("hall", "room", pieces))


def test_what_would_leave_nothing_or_is_not_there_is_refused(admin: Writer, db: Session) -> None:
    one, two = admin.chapter("One", p("hall")), admin.chapter("Hall", p("x"))
    pieces = every(look(admin, "hall"))
    admin.refused("nothing_left", "POST", "/replace", body("hall", "", pieces))
    assert written(db, one) == doc(p("hall"))
    admin.refused("not_possible", "POST", "/replace", body("hall", "y" * 301, pieces))
    assert everything(db)[two].title == "Hall"
    pieces[0]["numbers"] = [7]
    admin.refused("not_possible", "POST", "/replace", body("hall", "room", pieces))


def test_an_open_editor_cannot_save_over_it(admin: Writer, db: Session) -> None:
    one = admin.chapter("One", p("hall"))
    opened = admin.http.post(
        f"/api/pieces/{one}/editing", json={"device": "test", "take": False}
    ).json()
    admin.ask("POST", "/replace", body("hall", "room", every(look(admin, "hall"))))
    save = {
        "token": opened["token"],
        "revision": opened["piece"]["revision"],
        "text": doc(p("hall and more")),
    }
    assert admin.http.put(f"/api/pieces/{one}/text", json=save).status_code == 409
    assert written(db, one) == doc(p("room"))


def test_a_contributor_can_find_but_not_replace(admin: Writer, helper: Writer) -> None:
    admin.chapter("One", p("hall"))
    found = look(helper, "hall")
    assert found["total"] == 1
    helper.refused("not_allowed", "POST", "/replace", body("hall", "room", every(found)))


@pytest.mark.parametrize("words", ["", "x" * 201, "a\nb", "a\0", "a\u2028b"])
def test_words_that_no_line_can_have_are_refused(admin: Writer, words: str) -> None:
    admin.refused("invalid_request", "POST", "/find", {"words": words})
    admin.refused("invalid_request", "POST", "/find", {"words": "x", "new": f"{words}\n"})
