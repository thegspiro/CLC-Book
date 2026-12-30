"""Finding who and what the book names, and tagging it, through HTTP, against a real database."""

import copy
import random
import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi import FastAPI
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session

from clcbook.models import (
    MentionRefusal,
    OutlineStep,
    Piece,
    PieceKind,
    PieceVersion,
    Place,
    Role,
    Subject,
)
from clcbook.writing.document import Doc, check, count_words, tag_marks, tags
from clcbook.writing.mentions import without_tags
from clcbook.writing.view import MOST_FOUND
from tests.integration.conftest import NOW
from tests.integration.test_outline import (
    Json,
    Writer,
    admin,
    app,
    helper,
    live_steps,
    texts,
    timeless,
    written,
)
from tests.integration.test_sources import at_once
from tests.unit.test_document import A, B, doc, footnote, h, p, source, text

__all__ = ["admin", "app", "helper"]  # fixtures


def record(db: Session, name: str, *others: str, **more: Any) -> int:
    count = db.scalar(select(func.count()).select_from(Subject)) or 0
    given: Json = {"kind": "person", "thing": None, "note": "", "facts": {}, "revision": 1}
    made = Subject(
        made_key=f"{count:012d}",
        name=name,
        others=[{"name": other, "points": False} for other in others],
        created_at=NOW,
        updated_at=NOW,
        **(given | more),
    )
    db.add(made)
    db.commit()
    return made.id


def ask(who: Writer, path: str, body: Any, status: int = 200) -> Any:
    answer = who.http.post(f"/api/mentions/{path}", json=body)
    assert answer.status_code == status, answer.text
    return None if status == 204 else answer.json()


def find(who: Writer, subject_id: int | None = None, refused: bool = False) -> Json:
    found: Json = ask(who, "find", {"subject_id": subject_id, "refused": refused})
    return found


def said(found: Json) -> list[tuple[Any, ...]]:
    return [
        (piece["id"], one["words"], *one["subject_ids"])
        for piece in found["pieces"]
        for one in piece["mentions"]
    ]


def yes(found: Json, *only: int) -> Json:
    """To these places of all, or to every one, each for the first that it can be."""
    pieces, number = [], -1
    for piece in found["pieces"]:
        places = []
        for one in piece["mentions"]:
            number += 1
            if not only or number in only:
                place = {name: one[name] for name in ("line", "start", "end")}
                places.append(place | {"subject_id": one["subject_ids"][0]})
        if places:
            pieces.append({"piece_id": piece["id"], "state": piece["state"], "places": places})
    return {"pieces": pieces}


def no(found: Json, *only: int) -> Json:
    every = [one for piece in found["pieces"] for one in piece["mentions"]]
    picked = [every[number] for number in only] if only else every
    return {
        "places": [
            {"key": one["key"], "subject_id": each} for one in picked for each in one["subject_ids"]
        ]
    }


def tagged(db: Session, piece_id: int) -> list[tuple[int, str]]:
    return [(one.subject_id, one.excerpt) for one in tags(written(db, piece_id))]


def test_who_may_do_it(app: FastAPI, db: Session, admin: Writer) -> None:
    one = record(db, "Avery")
    admin.chapter("One", p("Avery"))
    found = find(admin)
    key = {"places": [{"key": "a" * 64, "subject_id": one}]}
    for role in Role:
        who = Writer(app, db, role)
        may = role in (Role.ADMIN, Role.CONTRIBUTOR)
        refused = {"error": "not_allowed"}
        assert (ask(who, "find", {}, 200 if may else 403) == refused) != may
        for path, body in (("refuse", key), ("unrefuse", key)):
            assert (ask(who, path, body, 204 if may else 403) == refused) != may
        if not may:
            assert ask(who, "tag", yes(found), 403) == refused
    signed_out = Writer(app, db, Role.ADMIN)
    signed_out.http.cookies.clear()
    for path in ("find", "tag", "refuse", "unrefuse"):
        ask(signed_out, path, {}, 401)


def test_it_finds_in_the_order_of_the_outline_and_not_in_the_trash(
    admin: Writer, db: Session
) -> None:
    gone = admin.chapter("Gone", p("Avery"))
    admin.ask("POST", "/trash", {"item": {"piece_id": gone}})
    loose = admin.chapter("Loose", p("Avery"), kind="page", place="loose")
    part = admin.add("Part of Avery", kind="part")
    two = admin.chapter("Avery two", p("Avery"), part_id=part)
    one = admin.chapter(
        "One", p("x"), h(1, A, "Home"), p("\U0001f3b9 Then Ruth Avery came."), h(2, B, "Avery")
    )
    note = admin.chapter("Note", p("x", footnote("see Avery", source(prefix="Avery"))))
    front = admin.chapter("Preface", p("Avery"), kind="page", place="front")
    thomas = record(db, "Avery, Thomas", "Avery")
    ruth = record(db, "Avery, Ruth", "Avery")
    record(db, "Avery", merged_into=ruth)
    record(db, "Avery", removed_at=NOW)
    found = find(admin)
    both = (thomas, ruth)
    assert said(found) == [
        (front, "Avery", *both),
        (two, "Avery", *both),
        (one, "Ruth Avery", ruth),
        (one, "Avery", *both),
        (note, "Avery", *both),
        (loose, "Avery", *both),
    ]
    assert (found["total"], found["shown"]) == (6, 6)
    assert [piece["chapter"] for piece in found["pieces"]] == [None, 1, 2, 3, None]
    first, title = found["pieces"][2]["mentions"]
    assert len(first.pop("key")) == 64
    assert first == {
        "line": 3,
        "where": "text",
        "heading_id": A,
        "heading": "Home",
        "note_id": None,
        "block": 2,
        "start": 8,  # the first sign is two for the browser
        "end": 18,
        "before": "\U0001f3b9 Then ",
        "words": "Ruth Avery",
        "after": " came.",
        "subject_ids": [ruth],
    }
    assert (title["where"], title["heading_id"]) == ("title", B)
    assert found["pieces"][3]["mentions"][0]["note_id"] == "f" * 12
    # For one alone, the place that is Ruth's by a longer name is not his.
    assert said(find(admin, thomas)) == [row for row in said(found) if thomas in row]
    assert said(find(admin, 999)) == []


def test_only_so_many_are_shown(admin: Writer, db: Session) -> None:
    record(db, "Avery")
    admin.chapter("One", p("Avery " * (MOST_FOUND + 5)))
    admin.chapter("Two", p("Avery"))
    found = find(admin)
    assert (found["total"], found["shown"]) == (MOST_FOUND + 6, MOST_FOUND)
    assert [(one["count"], len(one["mentions"])) for one in found["pieces"]] == [
        (MOST_FOUND + 5, MOST_FOUND)
    ]


def test_a_yes_is_one_step_that_can_be_undone(admin: Writer, helper: Writer, db: Session) -> None:
    one = admin.chapter("One", p("\U0001f3b9 Tho", text("mas", {"type": "bold"}), " Avery\u2019s"))
    two = admin.chapter("Two", p("x"), p("Avery, and", footnote("Avery again")))
    three = admin.chapter("Three", p("Avery"))
    thomas = record(db, "Avery, Thomas", "Avery")
    before, outline = texts(db), helper.outline()
    after = ask(helper, "tag", yes(find(helper), 0, 1, 2))
    assert after["can_undo"]["code"] == "tag"
    assert tagged(db, one) == [(thomas, "Thomas Avery")]
    assert tagged(db, two) == [(thomas, "Avery"), (thomas, "Avery")]
    assert written(db, three) == before[three]
    assert said(find(helper)) == [(three, "Avery", thomas)]
    # No word has changed, so there is no earlier version to look at.
    assert db.scalar(select(func.count()).select_from(PieceVersion)) == 0
    assert timeless(helper.undo()) == timeless(outline | {"made": None})
    assert texts(db) == before
    assert len(said(find(helper))) == 4


def test_a_tag_for_a_removed_record_hides_nothing_and_makes_way(admin: Writer, db: Session) -> None:
    gone, other = record(db, "Avery", merged_into=None), record(db, "Avery Hall")
    one = admin.chapter("One", p("At ", text("Avery", {"type": "bold"}), " Hall we sang."))
    ask(admin, "tag", yes(find(admin)))
    two = admin.chapter("Two", p("Then Avery came."))
    ask(admin, "tag", yes(find(admin)))
    assert tagged(db, two) == [(gone, "Avery")]
    before = texts(db)
    db.get_one(Subject, gone).removed_at = NOW
    db.get_one(Subject, other).removed_at = NOW
    db.commit()
    thomas = record(db, "Avery, Thomas", "Avery")
    # Also the one inside the longer name of a removed one.
    assert said(find(admin)) == [(one, "Avery", thomas), (two, "Avery", thomas)]
    ask(admin, "tag", yes(find(admin)))
    # On just the same words the old one goes. On more of them it stays.
    assert tagged(db, two) == [(thomas, "Avery")]
    assert sorted(tagged(db, one)) == [(other, "Avery Hall"), (thomas, "Avery")]
    assert find(admin)["total"] == 0
    admin.undo()
    assert texts(db) == before
    # Who comes back has the tag as before.
    db.get_one(Subject, gone).removed_at = None
    db.commit()
    assert (two, "Avery", gone) not in said(find(admin))


def test_a_yes_for_two_gives_back_the_old_tag_once(admin: Writer, db: Session) -> None:
    gone = record(db, "Avery")
    one = admin.chapter("One", p("Then Avery came."))
    ask(admin, "tag", yes(find(admin)))
    before = texts(db)
    db.get_one(Subject, gone).removed_at = NOW
    db.commit()
    both = record(db, "Avery, Thomas", "Avery"), record(db, "Avery, Ruth", "Avery")
    chosen = yes(find(admin))
    [place] = chosen["pieces"][0]["places"]
    chosen["pieces"][0]["places"] = [place | {"subject_id": each} for each in both]
    ask(admin, "tag", chosen)
    assert sorted(tagged(db, one)) == [(each, "Avery") for each in both]
    now = written(db, one)
    # The first of the two is taken off by hand.
    first = tags(now)[0].id
    admin.write(one, *without_tags(now, {first})["content"])
    admin.undo()
    assert texts(db) == before


def test_undoing_takes_only_the_tags_and_only_as_they_were(admin: Writer, db: Session) -> None:
    one = admin.chapter("One", p("Avery came."))
    record(db, "Avery")
    ask(admin, "tag", yes(find(admin)))
    now = written(db, one)
    # Written in since: the new words stay.
    admin.write(one, *now["content"], p("More."))
    admin.undo()
    assert written(db, one) == doc(p("Avery came."), p("More."))
    # Taken off by hand since: nothing is left to do.
    ask(admin, "tag", yes(find(admin)))
    admin.write(one, p("Other words"))
    admin.undo()
    assert written(db, one) == doc(p("Other words"))


def refined(text_: Doc, **more: Any) -> Doc:
    """With this in its first tag, as the dialog of a tag changes it."""
    made = copy.deepcopy(text_)
    _, attrs = next(iter(tag_marks(made["content"])))
    attrs |= more
    return made


@pytest.mark.parametrize("more", [{"sub": "early years"}, {"listed": False}, {"subject_id": 99}])
def test_a_tag_that_somebody_changed_stays_and_the_others_go(
    admin: Writer, db: Session, more: Json
) -> None:
    one = admin.chapter("One", p("Avery came."), p("Then Avery left."))
    two = admin.chapter("Two", p("Avery"))
    record(db, "Avery")
    ask(admin, "tag", yes(find(admin)))
    changed = refined(written(db, one), **more)
    admin.write(one, *changed["content"])
    after = admin.undo()
    assert after["tags_left"] == 1
    assert written(db, one) == doc(changed["content"][0], p("Then Avery left."))
    assert written(db, two) == doc(p("Avery"))
    # And what was done before it can be undone.
    assert after["can_undo"]["code"] == "add"
    assert admin.undo()["tags_left"] is None


def test_a_tag_goes_wherever_it_was_put_since(admin: Writer, db: Session) -> None:
    one, two, gone = (admin.chapter(title, p("x")) for title in ("One", "Two", "Gone"))
    admin.write(one, p("Avery came."), p("Avery left."), p("Avery."), p("Avery!"))
    record(db, "Avery")
    before = admin.newest_step()
    ask(admin, "tag", yes(find(admin)))
    first, second, third, last = written(db, one)["content"]
    # Cut and pasted, by saves of the editor.
    admin.write(one, last)
    admin.write(two, p("x"), first, second)
    admin.write(gone, third)
    # Putting it there is a step too, and older ones than that are undone after it. So this is
    # done by hand.
    piece = db.get_one(Piece, gone)
    piece.place, piece.trashed_at = Place.TRASH, datetime.now(UTC)
    db.commit()
    assert admin.undo()["tags_left"] == 0
    assert written(db, one) == doc(p("Avery!"))
    assert written(db, two) == doc(p("x"), p("Avery came."), p("Avery left."))
    assert written(db, gone) == doc(p("Avery."))
    assert admin.newest_step() == before


def test_a_chapter_that_is_deleted_for_good_does_not_take_the_step_with_it(
    admin: Writer, db: Session
) -> None:
    one, two = admin.chapter("One", p("Avery")), admin.chapter("Two", p("Avery"))
    record(db, "Avery")
    ask(admin, "tag", yes(find(admin)))
    admin.ask("POST", "/trash", {"item": {"piece_id": one}})
    admin.ask("DELETE", f"/trash/{one}")
    assert admin.outline()["can_undo"]["code"] == "tag"
    assert admin.undo()["tags_left"] == 0
    assert written(db, two) == doc(p("Avery"))


def test_no_number_of_tags_pushes_out_an_older_step(
    admin: Writer, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("clcbook.writing.outline.KEEP_STEPS", 3)
    one = admin.chapter("One", p("Avery " * 6))
    record(db, "Avery")

    def rename(titles: str) -> list[str]:
        for title in titles:
            admin.ask("PATCH", "/items", {"item": {"piece_id": one}, "title": title})
        return [step.label for step in live_steps(db)]

    rename("ab")
    for _ in range(5):
        ask(admin, "tag", yes(find(admin), 0))
    assert rename("") == ["add", "rename", "rename", *["tag"] * 5]
    # Of the others three are kept, with the tags that came after the oldest of them.
    assert rename("cd") == ["rename", *["tag"] * 5, "rename", "rename"]
    assert rename("e") == ["rename"] * 3


def opened(who: Writer, piece_id: int) -> Json:
    path = f"/api/pieces/{piece_id}/editing"
    answer: Json = who.http.post(path, json={"device": "test", "take": False}).json()
    return answer


def saves(who: Writer, piece_id: int, open_: Json, text_: Doc) -> int:
    body = {"token": open_["token"], "revision": open_["piece"]["revision"], "text": text_}
    answer = who.http.put(f"/api/pieces/{piece_id}/text", json=body)
    return int(answer.status_code)


@pytest.mark.parametrize("is_admin", [True, False])
def test_what_somebody_else_is_writing_in_is_left_alone(
    admin: Writer, helper: Writer, db: Session, is_admin: bool
) -> None:
    who, other = (admin, helper) if is_admin else (helper, admin)
    record(db, "Avery")
    one, two = admin.chapter("One", p("Avery")), admin.chapter("Two", p("Avery"))
    ask(who, "tag", yes(find(who), 1))
    tagged_two = written(db, two)
    open_one, open_two = opened(other, one), opened(other, two)
    found = find(who)
    place = {"id": one, "title": "One", "chapter": 1}
    assert found["open"] == [place | {"mine": False}]
    assert find(other)["open"] == [place | {"mine": True}]
    assert ask(who, "tag", yes(found), 409) == {"error": "still_writing", "piece_id": one}
    # Nor is it stopped to take a tag off again.
    undoing = who.http.post("/api/outline/undo", json={"step_id": who.newest_step()})
    assert (undoing.status_code, undoing.json()) == (
        409,
        {"error": "still_writing", "piece_id": two},
    )
    assert saves(other, one, open_one, doc(p("Avery"))) == 200
    assert saves(other, two, open_two, tagged_two) == 200


def test_one_that_paused_long_enough_is_no_longer_writing(
    app: FastAPI, admin: Writer, helper: Writer, db: Session
) -> None:
    """By the rule for opening a piece: two minutes for an admin, fifteen for a contributor."""
    record(db, "Avery")
    one = admin.chapter("One", p("Avery"))
    other = Writer(app, db, Role.CONTRIBUTOR)

    def paused(minutes: int) -> None:
        opened(other, one)
        db.rollback()
        db.get_one(Piece, one).editor_seen_at = datetime.now(UTC) - timedelta(minutes=minutes)
        db.commit()

    paused(3)
    assert find(admin)["open"] == []
    assert len(find(helper)["open"]) == 1
    ask(helper, "tag", yes(find(helper)), 409)
    ask(admin, "tag", yes(find(admin)))
    admin.undo()
    paused(16)
    ask(helper, "tag", yes(find(helper)))


def test_how_many_wait_for_a_longer_name(admin: Writer, db: Session) -> None:
    thomas, ruth = record(db, "Avery, Thomas", "Avery"), record(db, "Avery, Ruth")
    admin.chapter("One", p("Ruth Avery came. Ruth Avery left."))
    found = find(admin, thomas)
    assert (found["total"], found["waiting"]) == (0, 2)
    assert (find(admin, ruth)["waiting"], find(admin)["waiting"]) == (0, 0)
    ask(admin, "refuse", no(find(admin, ruth), 0), 204)
    found = find(admin, thomas)
    assert (found["total"], found["waiting"]) == (1, 1)
    assert find(admin, thomas, refused=True)["waiting"] == 0


def test_it_is_refused_whole_if_one_chapter_was_written_in(admin: Writer, db: Session) -> None:
    record(db, "Avery")
    one, two = admin.chapter("One", p("Avery")), admin.chapter("Two", p("Avery"))
    before = yes(find(admin))
    admin.write(two, p("An Avery"))
    assert ask(admin, "tag", before, 409) == {"error": "changed_since"}
    assert tagged(db, one) == [] and written(db, one) == doc(p("Avery"))
    # Nor does the same yes put on a second tag.
    before = yes(find(admin))
    ask(admin, "tag", before)
    assert ask(admin, "tag", before, 409) == {"error": "changed_since"}
    assert len(tagged(db, one)) == 1


def test_what_cannot_be_tagged_is_refused_whole(admin: Writer, db: Session) -> None:
    thomas = record(db, "Avery")
    one = admin.chapter("Avery", p("Avery"), p("\U0001f3b9"))
    two = admin.chapter("Two", p("Avery"))
    good = yes(find(admin))
    wrong: Json
    for wrong in (
        {"line": 0},
        {"line": 7},
        {"start": 5},
        {"end": 6},
        {"line": 2, "end": 1},  # half a character
    ):
        body = yes(find(admin))
        body["pieces"][1]["places"] = [good["pieces"][0]["places"][0]]
        body["pieces"][0]["places"] = [good["pieces"][0]["places"][0] | wrong]
        assert ask(admin, "tag", body, 409) == {"error": "not_possible"}
    for wrong in ({"line": -1}, {"start": -1}, {"end": "5"}, {"subject_id": 0}, {"more": 1}):
        body = yes(find(admin))
        body["pieces"][0]["places"][0] |= wrong
        assert ask(admin, "tag", body, 422) == {"error": "invalid_request"}
    twice = {"pieces": [good["pieces"][0]] * 2}
    assert ask(admin, "tag", twice, 422) == {"error": "invalid_request"}
    for subject_id in (999, record(db, "Gone", removed_at=NOW)):
        body = yes(find(admin))
        body["pieces"][1]["places"][0]["subject_id"] = subject_id
        assert ask(admin, "tag", body, 409) == {"error": "subject_removed"}
    assert tagged(db, one) == tagged(db, two) == []
    assert db.scalars(select(OutlineStep.label).order_by(OutlineStep.id.desc())).first() == "add"
    # One that was merged in the meantime is the other.
    merged = record(db, "Gone", merged_into=thomas)
    good["pieces"][0]["places"][0]["subject_id"] = merged
    ask(admin, "tag", good)
    assert tagged(db, one) == [(thomas, "Avery")]


def test_a_no_stays_when_the_text_is_moved_and_not_when_it_is_changed(
    admin: Writer, helper: Writer, db: Session
) -> None:
    thomas, ruth = record(db, "Avery"), record(db, "Avery, Ruth", "Avery")
    line = "Then Avery came."
    one = admin.chapter("One", p("x"), h(1, A, "Home"), p(line), p("Avery left."))
    two = admin.chapter("Two", p("y"))
    found = find(admin)
    answer = no(found, 0)
    ask(admin, "refuse", answer, 204)
    ask(helper, "refuse", answer, 204)  # a second one is the same
    assert said(find(admin)) == [(one, "Avery", thomas, ruth)]
    assert said(find(admin, refused=True)) == [(one, "Avery", thomas, ruth)]
    admin.move(one, A, piece_id=two)
    assert said(find(admin, refused=True)) == [(two, "Avery", thomas, ruth)]
    assert len(said(find(admin))) == 1
    # For one of the two only.
    ask(admin, "unrefuse", {"places": answer["places"][:1]}, 204)
    assert said(find(admin))[0] == (two, "Avery", thomas)
    assert said(find(admin, refused=True)) == [(two, "Avery", ruth)]
    assert said(find(admin, thomas, refused=True)) == []
    admin.write(two, p("Later Avery came."))
    assert said(find(admin)) == [(two, "Avery", thomas, ruth)]


def test_a_no_follows_a_merge_and_the_way_back(admin: Writer, db: Session) -> None:
    thomas = record(db, "Avery, Thomas", "Avery")
    tom = record(db, "Tom", "Avery")
    one = admin.chapter("One", p("Avery came."))
    ask(admin, "refuse", no(find(admin, tom)), 204)
    ask(admin, "unrefuse", {"places": [no(find(admin, refused=True))["places"][0]]}, 204)
    assert said(find(admin)) == [(one, "Avery", thomas)]  # there is a no for Tom only
    merge = f"/api/subjects/{tom}/merge"
    assert admin.http.post(merge, json={"into": thomas}).status_code == 200
    assert said(find(admin)) == []
    assert said(find(admin, tom, refused=True)) == [(one, "Avery", thomas)]
    assert admin.http.post(f"/api/subjects/{tom}/unmerge").status_code == 200
    assert said(find(admin)) == [(one, "Avery", thomas)]
    assert admin.http.post(merge, json={"into": thomas}).status_code == 200
    ask(admin, "unrefuse", no(find(admin, refused=True)), 204)
    assert said(find(admin)) == [(one, "Avery", thomas)]
    assert db.scalar(select(func.count()).select_from(MentionRefusal)) == 0


def test_a_no_that_is_none_is_refused(admin: Writer, db: Session) -> None:
    thomas = record(db, "Avery")
    good = {"key": "a" * 64, "subject_id": thomas}
    both = {"places": [good, {"key": "a" * 64, "subject_id": 999}]}
    assert ask(admin, "refuse", both, 404) == {"error": "not_found"}
    assert db.scalar(select(func.count()).select_from(MentionRefusal)) == 0
    for wrong in ({"key": "A" * 64}, {"key": "a" * 63}, {"subject_id": 0}, {"more": 1}):
        for path in ("refuse", "unrefuse"):
            assert ask(admin, path, {"places": [good | wrong]}, 422) == {"error": "invalid_request"}
    ask(admin, "unrefuse", {"places": [good]}, 204)


def test_two_people_at_once(
    admin: Writer, helper: Writer, db: Session, engine: Engine, root_engine: Engine
) -> None:
    """Of two who say yes to the same place, one is told to look again. Two who say no agree."""
    thomas = record(db, "Avery")
    one = admin.chapter("One", p("Avery"), p("Then Avery"))
    found = find(admin)

    def tagging(who: Writer) -> Callable[[], int]:
        return lambda: who.http.post("/api/mentions/tag", json=yes(found, 0)).status_code

    calls = [tagging(who) for who in (admin, helper)]
    assert sorted(at_once(root_engine, engine, calls, hold="pieces")) == [200, 409]
    assert tagged(db, one) == [(thomas, "Avery")]

    def refusing(who: Writer) -> Callable[[], int]:
        return lambda: who.http.post("/api/mentions/refuse", json=no(found, 1)).status_code

    assert at_once(root_engine, engine, [refusing(admin), refusing(helper)], hold="subjects") == [
        204,
        204,
    ]
    assert said(find(admin)) == []


def test_an_open_editor_cannot_save_over_it(admin: Writer, db: Session) -> None:
    record(db, "Avery")
    one = admin.chapter("One", p("Avery"))
    opened = admin.http.post(
        f"/api/pieces/{one}/editing", json={"device": "test", "take": False}
    ).json()
    ask(admin, "tag", yes(find(admin)))
    save = {
        "token": opened["token"],
        "revision": opened["piece"]["revision"],
        "text": doc(p("Avery and more")),
    }
    assert admin.http.put(f"/api/pieces/{one}/text", json=save).status_code == 409
    assert len(tagged(db, one)) == 1


@pytest.mark.parametrize("subject", [False, True])
def test_a_long_book_with_many_records_is_quick(admin: Writer, db: Session, subject: bool) -> None:
    rng = random.Random(7)
    syllables = ["ba", "do", "ker", "lin", "mar", "ney", "ro", "sel", "ton", "vi"]

    def name(length: int) -> str:
        return "".join(rng.choices(syllables, k=length)).title()

    lasts = []
    for n in range(500):
        first, last = name(2), name(3)
        lasts.append(last)
        db.add(
            Subject(
                **{"made_key": f"{n:012d}", "kind": "person", "note": "", "facts": {}},
                **{"revision": 1, "created_at": NOW, "updated_at": NOW},
                name=f"{last}, {first}",
                others=[{"name": f"{one} {last}", "points": False} for one in ("Brother", "The")],
            )
        )
        lasts.append(f"{first} {last}")
    filler = [
        "it",
        "was",
        "said",
        "that",
        "the",
        "mill",
        "burned",
        "in",
        "a",
        "year",
        "of",
        "flood",
    ]
    words = 0
    for n in range(30):
        blocks = []
        for _ in range(100):
            line = [*rng.choices(filler, k=48), rng.choice(lasts)]
            blocks.append(p(" ".join(line), text(" Zoë.", {"type": "bold"})))
        made = check(doc(*blocks))
        words += count_words(made)
        db.add(
            Piece(
                **{"kind": PieceKind.CHAPTER, "place": Place.BODY, "position": n},
                **{"title": f"Chapter {n}", "note": "", "text": made, "updated_at": NOW},
            )
        )
    db.commit()
    assert words > 150_000
    ask(admin, "refuse", {"places": [{"key": "a" * 64, "subject_id": 1}]}, 204)
    taken = []
    for _ in range(3):
        start = time.perf_counter()
        found = find(admin, 1 if subject else None)
        taken.append(time.perf_counter() - start)
    assert found["shown"] == min(found["total"], MOST_FOUND)
    assert subject or found["total"] > MOST_FOUND
    assert min(taken) < 2
