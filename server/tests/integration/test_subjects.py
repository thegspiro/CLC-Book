"""The records of people, places, and things, through HTTP, against a real database."""

import json
from collections.abc import Callable, Iterator
from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi import FastAPI
from sqlalchemy import Engine, func, select, text
from sqlalchemy.orm import Session

from clcbook.app import create_app
from clcbook.auth.guard import COOKIE, USER_KEY
from clcbook.auth.sessions import add_session
from clcbook.config import Settings
from clcbook.models import AuditEntry, Role, Subject, SubjectVersion, User
from clcbook.subjects import store
from tests.integration.conftest import make_user
from tests.integration.test_sources import JSON, KEY, OTHER_KEY, at_once, client
from tests.unit.test_facts import ABOUT, facts, row

Json = dict[str, Any]
STATUS = {"not_signed_in": 401, "not_allowed": 403, "not_found": 404}
STATUS |= {"bad_subject": 422, "invalid_request": 422}
CONTENT = ("kind", "thing", "name", "others", "note", "facts", "published")


@pytest.fixture
def app(db: Session, settings: Settings) -> Iterator[FastAPI]:
    app = create_app(settings)
    yield app
    app.state.engine.dispose()


class Person:
    """Someone signed in, who works on the records."""

    def __init__(self, app: FastAPI, db: Session, role: Role) -> None:
        self.db = db
        self.http = client(app)
        user = make_user(role=role, display_name=f"Test {role}")
        db.add(user)
        db.flush()
        self.id = user.id
        self.http.cookies.set(COOKIE, add_session(db, user, "test", datetime.now(UTC)))
        db.commit()

    def answer(self, method: str, path: str = "", body: Any = None) -> tuple[int, Any]:
        # Not json=, which refuses to send half a character.
        sent = None if body is None else json.dumps(body)
        answer = self.http.request(
            method, f"/api/subjects{path}", content=sent, headers={"Content-Type": JSON}
        )
        return answer.status_code, answer.json()

    def ask(self, method: str, path: str = "", body: Any = None, status: int = 200) -> Any:
        found, answer = self.answer(method, path, body)
        assert found == status, answer
        return answer

    def refused(self, code: str, method: str, path: str = "", body: Any = None) -> None:
        assert self.ask(method, path, body, STATUS.get(code, 409)) == {"error": code}

    def add(self, key: str = KEY, **content: Any) -> Json:
        made: Json = self.ask("POST", "", thomas(**content) | {"key": key})
        return made

    def named(self, *names: str) -> list[Json]:
        """One record for each name, without any other names or a note."""
        return [self.add(f"{name.lower():0>12}", name=name, others=[], note="") for name in names]

    def save(self, subject: Json, **content: Any) -> Json:
        """Changes some of it, as the form does."""
        saved: Json = self.ask("PUT", f"/{subject['id']}", change(subject, **content))
        return saved

    def do(self, what: str, subject: Json) -> Json:
        done: Json = self.ask("POST", f"/{subject['id']}/{what}")
        return done

    def merge(self, subject: Json, into: Json) -> Json:
        merged: Json = self.ask("POST", f"/{subject['id']}/merge", {"into": into["id"]})
        return merged

    def not_merged(self, code: str, subject: Json, into: Json) -> None:
        self.refused(code, "POST", f"/{subject['id']}/merge", {"into": into["id"]})

    def subjects(self) -> list[Json]:
        found: list[Json] = self.ask("GET")["subjects"]
        return found

    def now(self, subject: Json) -> Json:
        return next(one for one in self.subjects() if one["id"] == subject["id"])

    def versions(self, subject: Json) -> list[Json]:
        found: list[Json] = self.ask("GET", f"/{subject['id']}/versions")
        return found


def other(name: str, points: bool = False) -> Json:
    return {"name": name, "points": points}


def stands_in(name: str, published: str, points: bool = False) -> Json:
    return other(name, points) | {"published": published}


def thomas(**content: Any) -> Json:
    """What is sent for a record, without its key or revision."""
    return {
        "kind": "person",
        "thing": None,
        "name": "Avery, Thomas",
        "others": [other("Tom", True)],
        "note": "in the blue box",
    } | content


def change(subject: Json, **content: Any) -> Json:
    return {name: subject[name] for name in ("revision", *CONTENT)} | content


@pytest.fixture
def admin(app: FastAPI, db: Session) -> Person:
    return Person(app, db, Role.ADMIN)


@pytest.fixture
def helper(app: FastAPI, db: Session) -> Person:
    return Person(app, db, Role.CONTRIBUTOR)


def log(db: Session) -> list[tuple[str, int | None, str | None, dict[str, str] | None]]:
    db.rollback()
    written = select(AuditEntry).where(AuditEntry.action.like("subject%")).order_by(AuditEntry.id)
    return [(e.action, e.user_id, e.ip, e.detail) for e in db.scalars(written)]


# --- who may do what

WRITERS, ADMINS = {"admin", "contributor"}, {"admin"}
ROUTES = [
    ("GET", "", None, WRITERS),
    ("POST", "", thomas(key="c" * 12), WRITERS),
    ("PUT", "/{id}", thomas(revision=1, note="new"), WRITERS),
    ("GET", "/{id}/versions", None, WRITERS),
    ("POST", "/{id}/remove", None, ADMINS),
    ("POST", "/{id}/put-back", None, ADMINS),
    ("POST", "/{id}/merge", {"into": "{into}"}, ADMINS),
    ("POST", "/{id}/unmerge", None, ADMINS),
]


@pytest.mark.parametrize(("method", "path", "body", "roles"), ROUTES)
def test_who_may(
    app: FastAPI,
    db: Session,
    admin: Person,
    method: str,
    path: str,
    body: Json | None,
    roles: set[str],
) -> None:
    path = path.format(id=admin.add()["id"])
    into = admin.add(OTHER_KEY, name="Avery, T.")["id"]
    if body is not None and "into" in body:
        body = {"into": into}
    before = admin.subjects()
    answer = client(app).request(method, f"/api/subjects{path}", json=body)
    assert (answer.status_code, answer.json()) == (401, {"error": "not_signed_in"})
    refused = [role for role in Role if role.value not in roles]
    assert Role.REVIEWER in refused
    for role in refused:
        Person(app, db, role).refused("not_allowed", method, path, body)
    assert admin.subjects() == before
    for role in Role:
        if role not in refused:
            Person(app, db, role).ask(method, path, body)


def test_a_page_that_shows_someone_else_changes_nothing(admin: Person) -> None:
    body = thomas(key=KEY)
    answer = admin.http.post("/api/subjects", json=body, headers={USER_KEY: "someone-else"})
    assert (answer.status_code, answer.json()) == (401, {"error": "other_person"})
    assert admin.subjects() == []


# --- adding


def test_adding_one(admin: Person, helper: Person) -> None:
    assert admin.ask("GET") == {"subjects": []}
    before = datetime.now(UTC)
    made = helper.add(name=" Avery, Thomas ", others=[other(" Tom", True), other("T. A.")])
    assert before <= datetime.fromisoformat(made.pop("updated_at")) <= datetime.now(UTC)
    subject_id = made.pop("id")
    assert made == {
        "kind": "person",
        "thing": None,
        "name": "Avery, Thomas",
        "others": [other("Tom", True), other("T. A.")],
        "published": "",
        "note": "in the blue box",
        "facts": {},
        "revision": 1,
        "removed": False,
        "merged_into": None,
    }
    second = admin.add(OTHER_KEY, kind="thing", thing="ministry", name="River Mission")
    assert (second["kind"], second["thing"]) == ("thing", "ministry")
    assert [subject["id"] for subject in admin.subjects()] == [subject_id, second["id"]]
    assert subject_id < second["id"]
    row = admin.db.get_one(Subject, subject_id)
    assert (row.updated_by, row.created_at, row.facts) == (helper.id, row.updated_at, {})


def test_the_same_key_again_answers_with_what_is_there(admin: Person, helper: Person) -> None:
    made = admin.add()
    assert admin.add() == made
    assert helper.add(note="typed since") == made
    changed = admin.save(made, note="changed")
    assert admin.add() == changed
    removed = admin.do("remove", made)
    assert admin.add() == removed
    assert admin.subjects() == [removed]
    assert len(admin.versions(made)) == 1


def test_the_same_key_twice_at_once(admin: Person, engine: Engine, root_engine: Engine) -> None:
    # Adding one looks at the row of who adds it.
    found = at_once(root_engine, engine, [admin.add, admin.add], hold="users")
    assert found[0] == found[1]
    assert admin.subjects() == [found[0]]


@pytest.mark.parametrize("key", ["", "a" * 11, "a" * 13, "A" * 12, "a" * 11 + "-", "a" * 12 + "\n"])
def test_a_key_that_is_none_is_refused(admin: Person, key: str) -> None:
    admin.refused("invalid_request", "POST", "", thomas(key=key))


@pytest.mark.parametrize(
    ("code", "content"),
    [
        # Every rule has a case in tests/unit/test_subjects.py.
        ("bad_subject", {"kind": "scroll"}),
        ("bad_subject", {"kind": "thing"}),
        ("bad_subject", {"thing": "event"}),
        ("bad_subject", {"name": " "}),
        ("bad_subject", {"name": "half \ud83d"}),
        ("bad_subject", {"others": [other("Tom"), other("tom")]}),
        ("bad_subject", {"note": "x" * 20_001}),
        ("bad_subject", {"facts": facts(row(kind="scroll"))}),
        ("bad_subject", {"published": "x" * 301}),
        ("bad_subject", {"published": "half \ud83d"}),
        ("bad_subject", {"kind": "place", "published": "Hill Hall"}),
        ("bad_subject", {"kind": "place", "others": [stands_in("Tom", "Bert")]}),
        # What no page sends.
        ("invalid_request", {"name": None}),
        ("invalid_request", {"note": None}),
        ("invalid_request", {"kind": 1}),
        ("invalid_request", {"others": None}),
        ("invalid_request", {"others": ["Tom"]}),
        ("invalid_request", {"others": [{"name": "Tom"}]}),
        ("invalid_request", {"others": [other("Tom") | {"points": 1}]}),
        ("invalid_request", {"others": [other("Tom") | {"more": 1}]}),
        ("invalid_request", {"story": ""}),
        ("invalid_request", {"published": 1}),
        ("invalid_request", {"others": [other("Tom") | {"published": None}]}),
    ],
)
def test_what_is_no_record_is_refused(admin: Person, code: str, content: Json) -> None:
    made = admin.add(OTHER_KEY)
    admin.refused(code, "POST", "", thomas(key=KEY, **content))
    admin.refused(code, "PUT", f"/{made['id']}", thomas(revision=1, **content))
    assert admin.subjects() == [made]


# --- changing


def test_what_was_typed_is_kept(admin: Person) -> None:
    typed: Json = {
        "name": "Ἀθηνᾶ, \U0001f600",
        "others": [other("בְּרֵאשִׁית"), other("Émile", True), other("a \\ \"b\" 'c'")],
        "note": " two\n\n\tlines: Ἐν ἀρχῇ 😀 \r\n",
    }
    made = admin.add(**typed)
    assert {name: made[name] for name in typed} == typed
    assert admin.subjects() == [made]


def test_three_changes_and_what_was_there_before_each(admin: Person, helper: Person) -> None:
    first = admin.add()
    second = helper.save(first, others=[])
    third = helper.save(second, kind="thing", thing="event", name="River Day", note="")
    fourth = admin.save(third, note="last")
    assert [s["revision"] for s in (first, second, third, fourth)] == [1, 2, 3, 4]
    assert admin.subjects() == [fourth]

    def earlier(subject: Json, by: str) -> Json:
        return {name: subject[name] for name in ("revision", *CONTENT)} | {
            "created_at": subject["updated_at"],
            "by": by,
        }

    kept = [
        earlier(third, "Test contributor"),
        earlier(second, "Test contributor"),
        earlier(first, "Test admin"),
    ]
    assert helper.versions(first) == kept
    # Putting one back is an ordinary save.
    fifth = admin.save(fourth, **{name: first[name] for name in CONTENT})
    assert fifth["others"] == first["others"]
    assert admin.versions(first) == [earlier(fourth, "Test admin"), *kept]


def test_the_same_again_changes_nothing(admin: Person, helper: Person) -> None:
    made = admin.add()
    assert helper.save(made) == made
    assert helper.save(made, name=f" {made['name']} ") == made
    assert admin.versions(made) == []
    # A save whose answer was lost is sent again, with the revision from before it.
    saved = admin.save(made, note="new")
    assert admin.save(made, note="new") == saved
    assert len(admin.versions(made)) == 1


def test_a_name_in_other_letters_is_a_change(admin: Person) -> None:
    made = admin.add()
    changed = admin.save(made, name="AVERY, Thomas", others=[other("TOM", True)])
    assert (changed["name"], changed["others"]) == ("AVERY, Thomas", [other("TOM", True)])
    assert changed["revision"] == 2


def test_another_revision_is_refused(admin: Person, helper: Person) -> None:
    made = admin.add()
    now = helper.save(made, note="theirs")
    for revision in (-1, 0, 1, 3, 2**70):
        body = change(made, note="mine", revision=revision)
        admin.refused("subject_changed", "PUT", f"/{made['id']}", body)
    assert admin.subjects() == [now]
    assert len(admin.versions(made)) == 1
    assert admin.save(now, note="mine")["revision"] == 3


@pytest.mark.parametrize("same", [False, True])
def test_two_saves_at_once(
    admin: Person, helper: Person, engine: Engine, root_engine: Engine, same: bool
) -> None:
    made = admin.add()
    notes = ["one", "one" if same else "two"]

    def saving(who: Person, note: str) -> Callable[[], Any]:
        return lambda: who.answer("PUT", f"/{made['id']}", change(made, note=note))

    calls = [saving(who, note) for who, note in zip((admin, helper), notes, strict=True)]
    found = sorted(at_once(root_engine, engine, calls, hold="subjects"), key=lambda one: one[0])
    (now,) = admin.subjects()
    assert now["revision"] == 2
    assert found == [(200, now), (200, now) if same else (409, {"error": "subject_changed"})]
    assert len(admin.versions(made)) == 1


def test_one_that_is_not_there(admin: Person) -> None:
    made = admin.add()
    gone = made["id"] + 1
    for method, path, body in [
        ("PUT", f"/{gone}", thomas(revision=1)),
        ("GET", f"/{gone}/versions", None),
        ("POST", f"/{gone}/remove", None),
        ("POST", f"/{gone}/put-back", None),
        ("POST", f"/{gone}/merge", {"into": made["id"]}),
        ("POST", f"/{made['id']}/merge", {"into": gone}),
        ("POST", f"/{gone}/unmerge", None),
    ]:
        admin.refused("not_found", method, path, body)
    for path in ("/0", "/x", f"/{2**63}"):
        admin.refused("invalid_request", "PUT", path, thomas(revision=1))
    for wrong in ({"into": 0}, {"into": 2**63}, {"into": "2"}, {}, {"into": 2, "more": 1}):
        admin.refused("invalid_request", "POST", f"/{made['id']}/merge", wrong)
    assert admin.subjects() == [made]


# --- what is known of it

KNOWN = facts(row(kind="born", words="", **{"from": ABOUT}), story="Born near the river.")


def test_facts_belong_to_it_as_its_name_does(admin: Person, helper: Person) -> None:
    made = helper.add(facts=KNOWN)
    assert made["facts"] == KNOWN and admin.subjects() == [made]
    more = facts(*KNOWN["rows"], row("b" * 12, source_id=99, pages="4"), story="Two\n\nlines.")
    saved = admin.save(made, facts=more)
    assert (saved["facts"], saved["revision"]) == (more, 2)
    assert admin.save(made, facts=more) == saved  # the answer to the first try was lost
    helper.refused("subject_changed", "PUT", f"/{made['id']}", change(made, facts={}))
    assert admin.versions(made)[0]["facts"] == KNOWN
    gone = admin.save(saved, facts=facts())
    assert gone["facts"] == {}


def test_a_page_from_before_the_facts_takes_none_away(admin: Person) -> None:
    """One that was open during the update sends the names and notes that it knows of."""
    made = admin.add(facts=KNOWN)
    old = {name: made[name] for name in ("revision", *CONTENT[:-2])}
    assert admin.ask("PUT", f"/{made['id']}", old) == made
    saved = admin.ask("PUT", f"/{made['id']}", old | {"note": "new"})
    assert (saved["note"], saved["facts"]) == ("new", KNOWN)
    assert admin.versions(made)[0]["facts"] == KNOWN


def test_a_merge_takes_the_facts_along(admin: Person) -> None:
    stays, goes = admin.named("Avery", "Tom")
    goes = admin.save(goes, facts=KNOWN)
    admin.merge(goes, stays)
    now = admin.now(stays)
    assert now["facts"] == KNOWN | {"story": "Tom\nBorn near the river."}
    assert admin.versions(stays)[0]["facts"] == {}
    assert admin.do("unmerge", goes) == goes
    admin.merge(goes, stays)
    assert admin.now(stays) == now


# --- published names


def test_a_published_name_belongs_to_it_as_its_name_does(admin: Person, helper: Person) -> None:
    names: Json = {"others": [stands_in("Tom", " Bert ", True), stands_in("T. A.", " ")]}
    made = helper.add(published=" Hale, Bertram ", **names)
    assert made["published"] == "Hale, Bertram"
    assert made["others"] == [stands_in("Tom", "Bert", True), other("T. A.")]
    assert admin.subjects() == [made]
    saved = admin.save(made, published="Hale, Albert")
    assert (saved["published"], saved["revision"]) == ("Hale, Albert", 2)
    assert admin.save(made, published="Hale, Albert") == saved  # the answer was lost
    helper.refused("subject_changed", "PUT", f"/{made['id']}", change(made, published=""))
    assert admin.versions(made)[0]["published"] == "Hale, Bertram"
    assert admin.save(saved, published="")["published"] == ""


def test_a_page_from_before_them_takes_none_away(admin: Person) -> None:
    made = admin.add(published="Hale, Bertram", others=[stands_in("Tom", "Bert"), other("T. A.")])
    old = {name: made[name] for name in ("revision", *CONTENT[:-1])}
    old["others"] = [other("tom", True), other("Tommy")]
    saved = admin.ask("PUT", f"/{made['id']}", old)
    assert saved["published"] == "Hale, Bertram"
    assert saved["others"] == [stands_in("tom", "Bert", True), other("Tommy")]
    # A place has none.
    place = admin.ask("PUT", f"/{made['id']}", old | {"kind": "place", "revision": 2})
    assert (place["published"], place["others"]) == ("", old["others"])


def test_a_merge_brings_no_real_name_back(admin: Person) -> None:
    stays, goes = admin.named("Avery", "Tom")
    goes = admin.save(goes, published="Bert", others=[stands_in("Tommy", "Bertie")])
    admin.merge(goes, stays)
    now = admin.now(stays)
    assert now["published"] == "Bert"
    assert now["others"] == [stands_in("Tom", "Bert"), stands_in("Tommy", "Bertie")]
    # One that has its own keeps it, and a place takes none.
    admin.do("unmerge", goes)
    for content, published in (({"published": "Al"}, "Al"), ({"kind": "place"}, "")):
        other_one = admin.add(f"{published:x>12}".lower(), name="Al V.", others=[], **content)
        admin.merge(goes, other_one)
        assert admin.now(other_one)["published"] == published
        assert ("published" in str(admin.now(other_one)["others"])) == bool(published)
        admin.do("unmerge", goes)


# --- removing


def test_removing_and_putting_back(admin: Person, helper: Person) -> None:
    made = helper.add()
    path = f"/{made['id']}"
    admin.http.headers["CF-Connecting-IP"] = "203.0.113.9"
    for _ in range(2):  # the second changes nothing
        assert admin.do("remove", made) == made | {"removed": True}
    assert admin.subjects() == [made | {"removed": True}]
    helper.refused("subject_removed", "PUT", path, change(made, note="new"))
    helper.refused("subject_removed", "PUT", path, change(made))
    assert helper.versions(made) == []
    for _ in range(2):
        assert admin.do("put-back", made) == made
    assert helper.save(made, note="new")["revision"] == 2
    about = {"subject_id": str(made["id"])}
    assert log(admin.db) == [
        ("subject_removed", admin.id, "203.0.113.9", about),
        ("subject_put_back", admin.id, "203.0.113.9", about),
    ]


# --- merging


def test_merging_and_taking_apart(admin: Person, helper: Person) -> None:
    stays = helper.add()
    goes = helper.add(OTHER_KEY, name="T. Avery", others=[other("tom"), other("Tommy", True)])
    admin.http.headers["CF-Connecting-IP"] = "203.0.113.9"
    before = datetime.now(UTC)
    for _ in range(2):  # the second, as after a lost answer, changes nothing
        assert admin.merge(goes, stays) == goes | {"merged_into": stays["id"]}
    now = admin.now(stays)
    assert before <= datetime.fromisoformat(now["updated_at"]) <= datetime.now(UTC)
    assert now == stays | {
        "others": [other("Tom", True), other("T. Avery"), other("Tommy", True)],
        "note": "in the blue box\n\nT. Avery\nin the blue box",
        "revision": 2,
        "updated_at": now["updated_at"],
    }
    # What it was before is kept, with who wrote that.
    (earlier,) = admin.versions(stays)
    assert {name: earlier[name] for name in CONTENT} == {name: stays[name] for name in CONTENT}
    assert (earlier["revision"], earlier["by"]) == (1, "Test contributor")
    assert admin.db.get_one(Subject, stays["id"]).updated_by == admin.id
    assert admin.versions(goes) == []
    for _ in range(2):
        assert admin.do("unmerge", goes) == goes
    assert admin.now(stays) == now
    assert log(admin.db) == [
        (action, admin.id, "203.0.113.9", {"subject_id": str(goes["id"]), way: str(stays["id"])})
        for action, way in (("subject_merged", "into"), ("subject_unmerged", "from"))
    ]
    # Once more adds nothing that is there already.
    admin.merge(goes, stays)
    assert admin.now(stays) == now


def test_a_page_from_before_the_merge_writes_over_nothing(admin: Person, helper: Person) -> None:
    stays, goes = admin.named("Avery", "Tom")
    admin.merge(goes, stays)
    helper.refused("subject_changed", "PUT", f"/{stays['id']}", change(stays, note="new"))
    # The one that went is as it was until it is taken apart again.
    helper.refused("subject_removed", "PUT", f"/{goes['id']}", change(goes, note="new"))
    admin.refused("subject_removed", "POST", f"/{goes['id']}/remove")
    assert admin.do("put-back", goes) == goes | {"merged_into": stays["id"]}
    admin.do("unmerge", goes)
    assert helper.save(goes, note="new")["revision"] == 2


def test_a_merge_that_adds_nothing_makes_no_version(admin: Person) -> None:
    stays, goes = admin.named("Avery", "Tom")
    goes = admin.save(goes, name="AVERY")
    admin.merge(goes, stays)
    assert admin.now(stays) == stays


def test_what_cannot_be_merged(admin: Person) -> None:
    one, two, three, gone = admin.named("One", "Two", "Three", "Gone")
    admin.do("remove", gone)
    admin.not_merged("cannot_merge", one, one)
    admin.not_merged("cannot_merge", one, gone)
    admin.not_merged("subject_removed", gone, one)
    admin.merge(one, two)
    before = admin.subjects()
    admin.not_merged("cannot_merge", one, one)
    admin.not_merged("cannot_merge", one, three)  # it is merged into another
    admin.not_merged("cannot_merge", two, one)  # which would make a circle
    admin.do("remove", two)
    admin.not_merged("cannot_merge", three, one)  # at whose end is one that was removed
    admin.do("put-back", two)
    assert admin.subjects() == before


def test_a_note_without_room_stops_all_of_it(admin: Person) -> None:
    stays = admin.add(note="x" * 19_990)
    goes = admin.add(OTHER_KEY, name="T. Avery")
    admin.not_merged("note_too_long", goes, stays)
    assert admin.subjects() == [stays, goes]
    assert admin.versions(stays) == [] and log(admin.db) == []


def test_chains(admin: Person) -> None:
    one, two, three, four = admin.named("One", "Two", "Three", "Four")
    ids = [subject["id"] for subject in (one, two, three, four)]
    assert store.ends(admin.db) == {}
    admin.merge(one, two)
    admin.merge(two, three)  # one that another was merged into goes on
    assert [subject["merged_into"] for subject in admin.subjects()] == [ids[1], ids[2], None, None]
    # Into one that is merged itself: that goes to the end.
    assert admin.merge(four, one)["merged_into"] == ids[2]
    assert [name["name"] for name in admin.now(three)["others"]] == ["Two", "One", "Four"]
    admin.not_merged("cannot_merge", three, one)
    admin.db.rollback()
    assert store.ends(admin.db) == {ids[0]: ids[2], ids[1]: ids[2], ids[3]: ids[2]}
    # Taken apart in the middle, each goes on to the one that it was merged into.
    admin.do("unmerge", two)
    admin.db.rollback()
    assert store.ends(admin.db) == {ids[0]: ids[1], ids[3]: ids[2]}


def merging(who: Person, subject: Json, into: Json) -> Callable[[], Any]:
    return lambda: who.answer("POST", f"/{subject['id']}/merge", {"into": into["id"]})


def test_each_into_the_other_at_once(admin: Person, engine: Engine, root_engine: Engine) -> None:
    one, two = admin.named("One", "Two")
    calls = [merging(admin, one, two), merging(admin, two, one)]
    found = sorted(at_once(root_engine, engine, calls, hold="subjects"), key=lambda one: one[0])
    assert [status for status, _ in found] == [200, 409]
    assert found[1][1] == {"error": "cannot_merge"}
    assert len(store.ends(admin.db)) == 1


def test_a_circle_of_three_at_once(admin: Person, engine: Engine, root_engine: Engine) -> None:
    one, two, three = admin.named("One", "Two", "Three")
    calls = [merging(admin, *pair) for pair in ((one, two), (two, three), (three, one))]
    found = at_once(root_engine, engine, calls, hold="subjects")
    assert sorted(status for status, _ in found) == [200, 200, 409]
    assert len(store.ends(admin.db)) == 2


def test_two_into_the_same_at_once(admin: Person, engine: Engine, root_engine: Engine) -> None:
    stays, one, two = admin.named("Avery", "One", "Two")
    calls = [merging(admin, one, stays), merging(admin, two, stays)]
    assert [status for status, _ in at_once(root_engine, engine, calls, hold="subjects")] == [
        200,
        200,
    ]
    assert {name["name"] for name in admin.now(stays)["others"]} == {"One", "Two"}
    assert len(admin.versions(stays)) == 2


def test_a_save_and_a_merge_at_once(
    admin: Person, helper: Person, engine: Engine, root_engine: Engine
) -> None:
    """Whichever comes first, nothing of either is lost unseen."""
    stays, goes = admin.named("Avery", "Tom")

    def saving() -> Any:
        return helper.answer("PUT", f"/{stays['id']}", change(stays, note="typed"))

    calls = [saving, merging(admin, goes, stays)]
    saved, merged = at_once(root_engine, engine, calls, hold="subjects")
    assert merged[0] == 200
    now = admin.now(stays)
    assert now["others"] == [other("Tom")]
    if saved[0] == 200:
        assert (now["note"], now["revision"]) == ("typed", 3)
    else:
        assert saved == (409, {"error": "subject_changed"})
        assert (now["note"], now["revision"]) == ("", 2)


# --- sizes, and people who go


def test_the_largest_record_is_stored_and_replaced(admin: Person, db: Session) -> None:
    """All that one may hold, in characters that take the most room."""
    others = [other(f"{number:02}" + "\U0001f600" * 298) for number in range(50)]
    date = {"literal": "\U0001f600" * 2000}
    rows = [
        row(f"{number:012}", words="\U0001f600" * 500, to=date, **{"from": date})
        for number in range(200)
    ]
    whole: Json = thomas(
        name="\U0001f600" * 300,
        others=others,
        note="\U0001f600" * 20_000,
        facts=facts(*rows, story="\U0001f600" * 100_000),
    )
    now = datetime.now(UTC)
    subject_id = store.add(db, KEY, store.clean(**whole), admin.id, now).id
    db.commit()
    whole["kind"] = "place"
    changed = store.clean(**whole)
    store.save(db, subject_id, 1, changed, admin.id, now)
    db.commit()
    db.expunge_all()
    for kept in (db.get_one(Subject, subject_id), db.scalars(select(SubjectVersion)).one()):
        assert (kept.name, kept.others, kept.note) == (whole["name"], others, whole["note"])
        assert kept.facts == whole["facts"]
    # The memory in which MySQL sorts is smaller than two of these.
    whole["note"] = ""
    store.save(db, subject_id, 2, store.clean(**whole), admin.id, now)
    db.commit()
    assert len(admin.versions({"id": subject_id})) == 2


def test_deleting_a_person_keeps_their_records(admin: Person, helper: Person) -> None:
    made = helper.add()
    helper.save(made, note="new")
    admin.db.delete(admin.db.get_one(User, helper.id))
    admin.db.commit()
    assert admin.subjects()[0]["note"] == "new"
    assert [version["by"] for version in admin.versions(made)] == [None]
    assert admin.db.scalar(select(func.count()).select_from(SubjectVersion)) == 1
    assert admin.db.scalar(text("SELECT updated_by FROM subjects")) is None
