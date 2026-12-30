"""Who is related to whom, through HTTP, against a real database."""

from collections.abc import Callable
from typing import Any

import pytest
from fastapi import FastAPI
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session

from clcbook.models import Role, SubjectLink
from tests.integration.test_sources import at_once, client
from tests.integration.test_subjects import Json, Person, admin, app, helper

__all__ = ["admin", "app", "helper"]  # the fixtures

Said = tuple[int, int, str, str]


def body(from_: Json, to: Json, kind: str = "parent", words: str = "") -> Json:
    return {"from_id": from_["id"], "to_id": to["id"], "kind": kind, "words": words}


def said(links: list[Json]) -> list[Said]:
    return [(link["from_id"], link["to_id"], link["kind"], link["words"]) for link in links]


def links(who: Person) -> list[Json]:
    found: list[Json] = who.ask("GET", "/links")["links"]
    return found


def link(who: Person, *given: Any) -> list[Json]:
    found: list[Json] = who.ask("POST", "/links", body(*given))["links"]
    return found


def unlink(who: Person, link_id: int) -> list[Json]:
    found: list[Json] = who.ask("DELETE", f"/links/{link_id}")["links"]
    return found


def take_off(who: Person, link_id: int) -> Json:
    """Answers with what Undo sends: the rows as they were stored, and the newest that was there."""
    answer = who.ask("DELETE", f"/links/{link_id}")
    return {"links": answer["taken"], "newest": answer["newest"]}


def put_back(who: Person, taken: Json) -> list[Json]:
    found: list[Json] = who.ask("POST", "/links/put-back", taken)["links"]
    return found


def not_put_back(who: Person, code: str, taken: Json) -> None:
    before = links(who)
    who.refused(code, "POST", "/links/put-back", taken)
    assert links(who) == before


def rows(who: Person) -> int:
    who.db.rollback()
    return who.db.scalar(select(func.count()).select_from(SubjectLink)) or 0


def test_who_may(app: FastAPI, db: Session, admin: Person, helper: Person) -> None:
    one, two = admin.named("One", "Two")
    reviewer = Person(app, db, Role.REVIEWER)
    for method, path, sent in (
        ("GET", "/links", None),
        ("POST", "/links", body(one, two)),
        ("DELETE", "/links/1", None),
        ("POST", "/links/put-back", {"links": [], "newest": 0}),
    ):
        assert client(app).request(method, f"/api/subjects{path}", json=sent).status_code == 401
        reviewer.refused("not_allowed", method, path, sent)
    (made,) = link(helper, one, two)
    assert unlink(helper, made["id"]) == links(admin) == []


def test_a_link_is_stored_once(admin: Person) -> None:
    one, two = admin.named("One", "Two")
    first = link(admin, one, two)
    assert said(first) == [(one["id"], two["id"], "parent", "")]
    assert link(admin, one, two) == first  # as after a lost answer
    # Between these there is no first and second.
    for kind in ("spouse", "sibling"):
        assert link(admin, two, one, kind) == link(admin, one, two, kind)
    assert rows(admin) == 3
    link(admin, one, two, "other", " godmother of ")
    found = link(admin, two, one, "other", "teacher of")  # which is another thing to say
    assert said(found)[3:] == [
        (one["id"], two["id"], "other", "godmother of"),
        (two["id"], one["id"], "other", "teacher of"),
    ]
    admin.refused("link_exists", "POST", "/links", body(one, two, "other", "aunt of"))
    assert links(admin) == found
    for _ in range(2):
        assert unlink(admin, found[0]["id"]) == found[1:]


def test_what_is_no_link(admin: Person) -> None:
    one, two = admin.named("One", "Two")
    place = admin.add("p" * 12, kind="place", name="Hill Hall")
    for wrong in (
        body(one, two, "cousin"),
        body(one, two, "other"),
        body(one, two, "other", " "),
        body(one, two, "other", "x" * 201),
        body(one, two, "other", "a\nb"),
        body(one, two, "parent", "of"),
    ):
        admin.refused("bad_subject", "POST", "/links", wrong)
    for wrong in ({}, body(one, two) | {"to_id": "2"}, body(one, two) | {"more": 1}):
        admin.refused("invalid_request", "POST", "/links", wrong)
    admin.refused("not_found", "POST", "/links", body(one, two) | {"to_id": place["id"] + 1})
    for pair in ((one, one), (one, place), (place, one)):
        admin.refused("cannot_link", "POST", "/links", body(*pair))
    assert links(admin) == []


def test_nobody_is_their_own_parent(admin: Person) -> None:
    one, two, three = admin.named("One", "Two", "Three")
    link(admin, one, two)
    link(admin, two, three)
    before = links(admin)
    for pair in ((two, one), (three, one)):
        admin.refused("parent_circle", "POST", "/links", body(*pair))
    assert links(admin) == before
    link(admin, one, three)  # nothing is concluded from it


def test_links_follow_a_merge(admin: Person) -> None:
    avery, tom, child = admin.named("Avery", "Tom", "Child")
    link(admin, tom, child)
    link(admin, avery, child)
    link(admin, avery, tom, "sibling")
    admin.merge(tom, avery)
    # The two that say the same are one, and nobody is their own brother.
    assert said(links(admin)) == [(avery["id"], child["id"], "parent", "")]
    assert rows(admin) == 3
    admin.do("unmerge", tom)
    assert len(links(admin)) == 3
    admin.merge(tom, avery)
    # Taken off, it does not come up again out of the other.
    assert unlink(admin, links(admin)[0]["id"]) == []
    # What is linked to one that is merged is linked to the one at the end.
    assert said(link(admin, child, tom, "spouse")) == [(avery["id"], child["id"], "spouse", "")]
    admin.do("remove", child)
    assert len(links(admin)) == 1


def test_no_merge_makes_someone_their_own_grandparent(admin: Person) -> None:
    one, two, three, other = admin.named("One", "Two", "Three", "Other")
    link(admin, one, two)
    link(admin, two, three)
    before = admin.subjects()
    admin.not_merged("parent_circle", three, one)
    admin.db.rollback()
    assert admin.subjects() == before
    admin.merge(two, one)  # a link to themselves is only not shown
    assert said(links(admin)) == [(one["id"], three["id"], "parent", "")]
    admin.merge(other, one)


def test_undo_puts_back_what_was_stored(admin: Person) -> None:
    avery, tom, child = admin.named("Avery", "Tom", "Child")
    link(admin, tom, child)
    link(admin, avery, child)
    admin.merge(tom, avery)
    taken = take_off(admin, links(admin)[0]["id"])
    assert said(taken["links"]) == [(one["id"], child["id"], "parent", "") for one in (tom, avery)]
    assert take_off(admin, 1)["links"] == []  # it is gone already
    for _ in range(2):  # as after a lost answer
        assert said(put_back(admin, taken)) == [(avery["id"], child["id"], "parent", "")]
        assert rows(admin) == 2
    # Taken apart, each has their own again, also if it was put back only then.
    taken = take_off(admin, links(admin)[0]["id"])
    admin.do("unmerge", tom)
    assert sorted(said(put_back(admin, taken))) == [
        (one["id"], child["id"], "parent", "") for one in (avery, tom)
    ]


def test_undo_asks_for_no_people_but_makes_no_circle(admin: Person) -> None:
    one, two, three = admin.named("One", "Two", "Three")
    (made,) = link(admin, one, two)
    taken = take_off(admin, made["id"])
    two = admin.save(two, kind="place")
    assert said(put_back(admin, taken)) == [(one["id"], two["id"], "parent", "")]
    taken = take_off(admin, links(admin)[0]["id"])
    two = admin.save(two, kind="person")
    link(admin, two, three)
    link(admin, three, one)
    before = links(admin)
    admin.refused("parent_circle", "POST", "/links/put-back", taken)
    # Nor do those that are put back together, and then none is.
    four, five = admin.named("Four", "Five")
    circle = [body(four, five), body(five, four)]
    admin.refused("parent_circle", "POST", "/links/put-back", {"links": circle, "newest": 0})
    assert links(admin) == before


def test_what_cannot_be_put_back(admin: Person) -> None:
    one, two = admin.named("One", "Two")
    (made,) = link(admin, one, two, "other", "aunt of")
    taken = take_off(admin, made["id"])
    before = link(admin, one, two, "other", "godmother of")
    for code, wrong in (
        ("link_exists", taken["links"][0]),
        ("cannot_link", body(one, one)),
        ("not_found", body(one, two) | {"to_id": two["id"] + 1}),
        ("bad_subject", body(one, two, "cousin")),
        ("invalid_request", {"id": 1}),
    ):
        admin.refused(code, "POST", "/links/put-back", {"links": [wrong], "newest": 0})
    many = [body(one, two)] * 1001
    admin.refused("invalid_request", "POST", "/links/put-back", {"links": many, "newest": 0})
    assert links(admin) == before


def test_undo_makes_no_circle_that_a_merge_hides(admin: Person) -> None:
    avery, tom, joan, child = admin.named("Avery", "Tom", "Joan", "Child")
    (made,) = link(admin, avery, tom)
    taken = take_off(admin, made["id"])
    link(admin, tom, avery)
    admin.merge(tom, avery)
    # Taken apart, each would be the other's parent.
    not_put_back(admin, "parent_circle", taken)
    admin.do("unmerge", tom)
    assert said(links(admin)) == [(tom["id"], avery["id"], "parent", "")]

    # The same over a chain, in which no two of the stored rows name the same two.
    unlink(admin, links(admin)[0]["id"])
    (made,) = link(admin, avery, tom)
    taken = take_off(admin, made["id"])
    link(admin, tom, joan)
    admin.merge(joan, avery)
    admin.merge(tom, avery)
    not_put_back(admin, "parent_circle", taken)

    # Without another one in there it is only not shown.
    admin.do("unmerge", joan)
    unlink(admin, links(admin)[0]["id"])
    assert put_back(admin, taken) == []
    admin.do("unmerge", tom)
    assert said(links(admin)) == [(avery["id"], tom["id"], "parent", "")]

    # Those that are put back together were one link, and do not stand in each other's way.
    for one in (tom, joan):
        link(admin, child, one)
    admin.merge(joan, tom)
    (made,) = [one for one in links(admin) if one["from_id"] == child["id"]]
    taken = take_off(admin, made["id"])
    assert len(taken["links"]) == 2
    admin.merge(tom, child)
    put_back(admin, taken)


def test_undo_beside_other_words(admin: Person) -> None:
    avery, tom, child = admin.named("Avery", "Tom", "Child")
    link(admin, tom, child, "other", "aunt of")
    link(admin, avery, child, "other", "godmother of")
    admin.merge(tom, avery)
    both = links(admin)
    assert len(both) == 2
    # They stood beside each other before, so they may again.
    taken = take_off(admin, both[0]["id"])
    assert len(put_back(admin, taken)) == 2
    # But not beside words that were added since, although these are stored for another record.
    for one in links(admin):
        taken = take_off(admin, one["id"])
    taken["links"] = [body(tom, child, "other", "aunt of")]
    link(admin, avery, child, "other", "teacher of")
    not_put_back(admin, "link_exists", taken)


@pytest.mark.parametrize("kind", ["spouse", "sibling"])
def test_undo_knows_a_link_without_a_direction_either_way(admin: Person, kind: str) -> None:
    one, two = admin.named("One", "Two")
    there = link(admin, one, two, kind)
    assert put_back(admin, {"links": [body(two, one, kind)], "newest": 0}) == there
    assert rows(admin) == 1


def linking(who: Person, *given: Any) -> Callable[[], Any]:
    return lambda: who.answer("POST", "/links", body(*given))


def test_at_once(admin: Person, engine: Engine, root_engine: Engine) -> None:
    one, two, three = admin.named("One", "Two", "Three")
    calls = [linking(admin, one, two), linking(admin, one, two)]
    assert [status for status, _ in at_once(root_engine, engine, calls, hold="subjects")] == [
        *(200, 200)
    ]
    assert rows(admin) == 1
    calls = [linking(admin, two, three), linking(admin, three, one)]
    found = at_once(root_engine, engine, calls, hold="subjects")
    assert sorted(status for status, _ in found) == [200, 409]
    # Nor does a merge at the same moment close the circle.
    for each in links(admin):
        unlink(admin, each["id"])
    link(admin, one, two)
    calls = [
        linking(admin, two, three),
        lambda: admin.answer("POST", f"/{three['id']}/merge", {"into": one["id"]}),
    ]
    found = at_once(root_engine, engine, calls, hold="subjects")
    assert sorted(status for status, _ in found) == [200, 409]
