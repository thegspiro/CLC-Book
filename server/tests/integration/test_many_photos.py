"""Writing the same about many photos at once, and taking it back."""

from typing import Any

import pytest
from fastapi import FastAPI
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session

from clcbook.models import Photo, PhotoState, PhotoVersion, Role, Subject
from tests.integration import test_photos
from tests.integration.test_photos import Json, Photographer, record, said
from tests.integration.test_sources import at_once

# The fixtures of the library.
app, settings = test_photos.app, test_photos.settings
admin, helper = test_photos.admin, test_photos.helper
JUNE = {"date-parts": [[1951, 6]]}


@pytest.fixture
def three(db: Session, admin: Photographer) -> list[Json]:
    return [admin.read(one) for one in laid(db, admin, 3)]


def laid(db: Session, by: Photographer, number: int) -> list[int]:
    """Photos without a file."""
    photos = [
        Photo(
            **{"made_key": f"m{n:011}", "sha256": n.to_bytes(32, "big"), "extension": "jpg"},
            **{"bytes": 9, "file_name": f"{n}.jpg", "state": PhotoState.READY, "revision": 1},
            **{"caption": [], "credit": "", "permission": "", "note": "", "width": 3, "height": 2},
            **{"created_by": by.id, "updated_by": by.id},
            **{"created_at": func.now(), "updated_at": func.now()},
        )
        for n in range(number)
    ]
    db.add_all(photos)
    db.commit()
    return [photo.id for photo in photos]


def those(photos: list[Json]) -> list[Json]:
    return [{"id": photo["id"], "revision": photo["revision"]} for photo in photos]


def fill(by: Photographer, photos: list[Json], status: int = 200, **more: Any) -> Any:
    body = {"key": by.key(), "photos": those(photos), "set": {}, **more}
    return by.ask("POST", "/change", body, status)


def undo(by: Photographer, changed: Any, status: int = 200) -> Any:
    return by.ask("POST", "/change/undo", {"photos": changed["photos"]}, status)


def test_only_what_is_given_is_changed_in_all_of_them(
    db: Session,
    admin: Photographer,
    three: list[Json],
) -> None:
    thomas, zoe, hill = record(db, "A"), record(db, "B"), record(db, "C", "place")
    three[0] = admin.write(three[0], caption=[said("Its own")], people=[zoe], note="Kept")
    changed = fill(
        admin, three, set={"credit": " An archive ", "place_id": hill}, add_people=[thomas]
    )
    assert changed == {
        "photos": [{"id": one["id"], "revision": one["revision"] + 1} for one in three]
    }
    now = [admin.read(one["id"]) for one in three]
    assert [one["credit"] for one in now] == ["An archive"] * 3
    assert [one["place_id"] for one in now] == [hill] * 3
    assert [one["people"] for one in now] == [[zoe, thomas], [thomas], [thomas]]
    assert (now[0]["caption"], now[0]["note"]) == ([said("Its own")], "Kept")
    # A version of each, as after any other change.
    assert admin.ask("GET", f"/{three[1]['id']}/versions")[0]["credit"] == ""

    # Taken out again, and one that has it all already is left as it is.
    again = fill(admin, now, set={"credit": "An archive"}, remove_people=[zoe])
    assert [one["id"] for one in again["photos"]] == [three[0]["id"]]
    assert admin.read(three[0]["id"])["people"] == [thomas]


def test_all_or_none_with_two_people_on_the_same_photo(
    admin: Photographer,
    helper: Photographer,
    three: list[Json],
) -> None:
    helper.write(three[1], note="Meanwhile")
    assert fill(admin, three, 409, set={"credit": "X"}) == {"error": "photo_changed"}
    assert [admin.read(one["id"])["credit"] for one in three] == [""] * 3
    three[1] = admin.read(three[1]["id"])
    admin.ask("POST", f"/{three[2]['id']}/remove")
    assert fill(admin, three, 409, set={"credit": "X"}) == {"error": "photo_removed"}
    assert [admin.read(one["id"])["credit"] for one in three] == [""] * 3


def test_undo_puts_back_what_nobody_changed_since(
    db: Session,
    admin: Photographer,
    helper: Photographer,
    three: list[Json],
) -> None:
    ann = record(db, "A")
    three[0] = admin.write(three[0], credit="Before", taken=JUNE, permission="Asked")
    changed = fill(
        admin, three, set={"credit": "All", "taken": None, "permission": "No"}, add_people=[ann]
    )
    helper.write(admin.read(three[1]["id"]), note="Since")
    admin.ask("POST", f"/{three[2]['id']}/remove")
    assert undo(admin, changed) == {"photos": [{"id": three[0]["id"], "revision": 4}], "left": 2}
    first, second, third = (admin.read(one["id"]) for one in three)
    assert (first["credit"], first["taken"], first["permission"]) == ("Before", JUNE, "Asked")
    assert first["people"] == []
    assert (second["credit"], second["note"]) == ("All", "Since")
    assert third["credit"] == "All"
    # Pressed twice, it does nothing more.
    assert undo(admin, changed) == {"photos": [], "left": 3}


def test_one_that_nobody_ever_changed_has_nothing_to_undo(
    admin: Photographer,
    three: list[Json],
) -> None:
    assert undo(admin, {"photos": those(three)}) == {"photos": [], "left": 3}


def test_an_answer_that_was_lost(admin: Photographer, three: list[Json]) -> None:
    key = admin.key()
    first = fill(admin, three, key=key, set={"taken": JUNE})
    # The same again changes nothing, and can still be undone.
    assert fill(admin, three, key=key, set={"taken": JUNE}) == first
    # Also when the list was read again before.
    now = [admin.read(one["id"]) for one in three]
    assert fill(admin, now, key=key, set={"taken": JUNE}) == first
    assert undo(admin, first)["left"] == 0
    assert admin.read(three[0]["id"])["taken"] is None


def test_another_change_of_the_same_person_is_not_taken_for_a_lost_answer(
    admin: Photographer,
    three: list[Json],
) -> None:
    # In another window, with the same credit and a caption.
    admin.write(three[0], credit="X", caption=[said("Written elsewhere")])
    changed = fill(admin, three, set={"credit": "X"})
    assert [one["id"] for one in changed["photos"]] == [three[1]["id"], three[2]["id"]]
    undo(admin, changed)
    assert admin.read(three[0]["id"])["caption"] == [said("Written elsewhere")]


def test_what_was_changed_after_a_lost_answer_stays(
    admin: Photographer,
    helper: Photographer,
    three: list[Json],
) -> None:
    key = admin.key()
    first = fill(admin, three, key=key, set={"credit": "X"})
    helper.write(admin.read(three[0]["id"]), note="Since")
    assert fill(admin, three, key=key, set={"credit": "X"}) == first
    assert undo(admin, first)["left"] == 1
    assert admin.read(three[0]["id"])["note"] == "Since"


def test_who_was_merged_is_followed_and_can_be_taken_apart(
    db: Session,
    admin: Photographer,
    three: list[Json],
) -> None:
    zoe, doubled = record(db, "B"), record(db, "B.")
    three[0] = admin.write(three[0], people=[doubled])
    admin.go("POST", f"/api/subjects/{doubled}/merge", {"into": zoe})
    fill(admin, three, add_people=[doubled])
    assert [admin.read(one["id"])["people"] for one in three] == [[zoe]] * 3
    admin.go("POST", f"/api/subjects/{doubled}/unmerge")
    assert admin.read(three[0]["id"])["people"] == [doubled]


@pytest.mark.parametrize(
    "wrong",
    [
        {"set": {"credit": 5}},
        {"set": {"credit": "x" * 301}},
        {"set": {"caption": []}},
        {"set": {"taken": {"date-parts": "x"}}},
        {"set": {"place_id": 999_999}},
        {"add_people": [999_999]},
        {"key": "short"},
        {"photos": []},
        {"photos": [{"id": n, "revision": 1} for n in range(1, 502)]},
        {"photos": [{"id": 1, "revision": 1}] * 2},
    ],
)
def test_what_cannot_be_written(admin: Photographer, three: list[Json], wrong: Json) -> None:
    admin.ask(
        "POST", "/change", {"key": admin.key(), "photos": those(three), "set": {}, **wrong}, 422
    )
    assert admin.read(three[0]["id"])["revision"] == 1


def test_a_person_is_no_place(db: Session, admin: Photographer, three: list[Json]) -> None:
    person, place = record(db, "A"), record(db, "B", "place")
    fill(admin, three, 422, set={"place_id": person})
    fill(admin, three, 422, add_people=[place])
    three[0]["id"] = 999_999
    fill(admin, three, 404, set={"credit": "X"})


def test_two_at_once_do_not_wait_for_each_other_for_ever(
    db: Session,
    admin: Photographer,
    helper: Photographer,
    root_engine: Engine,
    engine: Engine,
) -> None:
    ids = laid(db, admin, 40)
    photos = [{"id": one, "revision": 1} for one in ids]

    def change(by: Photographer, order: list[Json], credit: str) -> int:
        body = {"key": by.key(), "photos": order, "set": {"credit": credit}}
        return int(by.http.post("/api/photos/change", json=body).status_code)

    calls = [lambda: change(admin, photos, "A"), lambda: change(helper, photos[::-1], "B")]
    answers = at_once(root_engine, engine, calls, hold="photos")
    assert sorted(answers) == [200, 409]
    assert len({one["credit"] for one in admin.every()}) == 1


def test_five_hundred_at_once(db: Session, admin: Photographer) -> None:
    ann = record(db, "A")
    ids = laid(db, admin, 500)
    changed = fill(
        admin, [{"id": one, "revision": 1} for one in ids], set={"credit": "X"}, add_people=[ann]
    )
    assert len(changed["photos"]) == 500
    assert undo(admin, changed)["left"] == 0
    db.rollback()  # to see what is there now
    assert db.scalar(select(func.count()).select_from(PhotoVersion)) == 1000


def test_only_who_writes(app: FastAPI, db: Session, three: list[Json]) -> None:
    reviewer = Photographer(app, db, Role.REVIEWER)
    fill(reviewer, three, 403, set={"credit": "X"})
    undo(reviewer, {"photos": those(three)}, 403)


def test_the_list_says_what_is_there_already(admin: Photographer, three: list[Json]) -> None:
    admin.write(three[0], taken={"literal": "long ago"}, permission="Asked")
    listed = {one["id"]: one for one in admin.every()}
    first, second = listed[three[0]["id"]], listed[three[1]["id"]]
    assert (first["year"], first["dated"], first["permitted"]) == (None, True, True)
    assert (second["dated"], second["permitted"]) == (False, False)


def test_a_thing_can_be_in_photos_and_brings_them_along_when_it_is_merged(
    db: Session, admin: Photographer, three: list[Json]
) -> None:
    hall, twice = record(db, "The Hall", "thing"), record(db, "A Hall", "thing")
    hill = record(db, "The Hill", "place")
    first, second, _ = three
    fill(admin, [first], add_people=[hall])
    fill(admin, [second], add_people=[twice])
    # A place is where a photo was taken, and nobody in it.
    first = admin.read(first["id"])
    assert fill(admin, [first], 422, add_people=[hill]) == {"error": "bad_photo"}
    db.get_one(Subject, twice).merged_into = hall
    db.commit()
    listed = {one["id"]: one["people"] for one in admin.ask("GET", "")["photos"]}
    assert (listed[first["id"]], listed[second["id"]]) == ([hall], [hall])
