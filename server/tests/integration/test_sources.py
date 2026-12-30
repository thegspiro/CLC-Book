"""The sources, through HTTP, against a real database."""

import json
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select, text
from sqlalchemy.orm import Session

from clcbook.app import create_app
from clcbook.auth.guard import COOKIE, USER_KEY
from clcbook.auth.sessions import add_session
from clcbook.config import Settings
from clcbook.models import AuditEntry, CitationSettings, Role, Source, SourceVersion, User
from clcbook.sources import store
from clcbook.sources.fields import NAME_PARTS, NAMES, TEXTS
from tests.factories import ORIGIN
from tests.integration.conftest import make_user, wait_for_lock_waits

Json = dict[str, Any]
JSON = "application/json"
KEY, OTHER_KEY = "a" * 12, "b2" * 6
STATUS = {"not_signed_in": 401, "not_allowed": 403, "not_found": 404}
STATUS |= {"bad_source": 422, "invalid_request": 422, "too_large": 413}


@pytest.fixture
def app(db: Session, settings: Settings) -> Iterator[FastAPI]:
    app = create_app(settings)
    yield app
    app.state.engine.dispose()


def client(app: FastAPI) -> TestClient:
    return TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN})


class Person:
    """Someone signed in, who works on the sources."""

    def __init__(self, app: FastAPI, db: Session, role: Role) -> None:
        self.db = db
        self.http = client(app)
        user = make_user(role=role, display_name=f"Test {role}")
        db.add(user)
        db.flush()
        self.id = user.id
        self.http.cookies.set(COOKIE, add_session(db, user, "test", datetime.now(UTC)))
        db.commit()

    def ask(self, method: str, path: str = "", body: Any = None, status: int = 200) -> Any:
        # Not json=, which refuses to send half a character.
        sent = None if body is None else json.dumps(body)
        answer = self.http.request(
            method, f"/api/sources{path}", content=sent, headers={"Content-Type": JSON}
        )
        assert answer.status_code == status, answer.text
        return answer.json()

    def refused(self, code: str, method: str, path: str = "", body: Any = None) -> None:
        assert self.ask(method, path, body, STATUS.get(code, 409)) == {"error": code}

    def add(self, key: str = KEY, **content: Any) -> Json:
        made: Json = self.ask("POST", "", book(**content) | {"key": key})
        return made

    def save(self, source: Json, **content: Any) -> Json:
        """Changes some of it, as the form does."""
        saved: Json = self.ask("PUT", f"/{source['id']}", change(source, **content))
        return saved

    def sources(self) -> list[Json]:
        found: list[Json] = self.ask("GET")["sources"]
        return found

    def versions(self, source: Json) -> list[Json]:
        found: list[Json] = self.ask("GET", f"/{source['id']}/versions")
        return found


def book(**content: Any) -> Json:
    """What is sent for a source, without its key or revision."""
    return {
        "kind": "book",
        "fields": {"title": "A History of Rivers", "author": [{"family": "Doe", "given": "Ann"}]},
        "note": "in the blue box",
        "always_listed": False,
    } | content


def change(source: Json, **content: Any) -> Json:
    kept = ("revision", "kind", "fields", "note", "always_listed")
    return {name: source[name] for name in kept} | content


@pytest.fixture
def admin(app: FastAPI, db: Session) -> Person:
    return Person(app, db, Role.ADMIN)


@pytest.fixture
def helper(app: FastAPI, db: Session) -> Person:
    return Person(app, db, Role.CONTRIBUTOR)


@pytest.fixture
def reviewer(app: FastAPI, db: Session) -> Person:
    return Person(app, db, Role.REVIEWER)


def at_once(
    root_engine: Engine, engine: Engine, calls: list[Callable[[], Json]], *, hold: str
) -> list[Json]:
    """Runs them together: each has started, and waits for this table, before any goes on."""
    with ThreadPoolExecutor(len(calls)) as pool:
        with engine.connect() as holder:
            assert holder.execute(text(f"SELECT id FROM {hold} FOR UPDATE")).all()
            futures = [pool.submit(call) for call in calls]
            wait_for_lock_waits(root_engine, len(calls))
            holder.rollback()
        return [future.result(timeout=30) for future in futures]


# --- who may do what

ROUTES = [
    ("GET", "", None, {"admin", "contributor", "reviewer"}),
    ("POST", "", book(key=OTHER_KEY), {"admin", "contributor"}),
    ("PUT", "/{id}", book(revision=1, note="new"), {"admin", "contributor"}),
    ("GET", "/{id}/versions", None, {"admin", "contributor"}),
    ("POST", "/{id}/remove", None, {"admin"}),
    ("POST", "/{id}/put-back", None, {"admin"}),
    ("PUT", "/edition", {"edition": "17"}, {"admin"}),
    ("POST", "/zotero", {"items": [{"title": "Rivers"}]}, {"admin", "contributor"}),
    ("POST", "/many", {"sources": [book(key=OTHER_KEY)]}, {"admin", "contributor"}),
    ("GET", "/zotero", None, {"admin", "contributor"}),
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
    before = admin.ask("GET")
    answer = client(app).request(method, f"/api/sources{path}", json=body)
    assert (answer.status_code, answer.json()) == (401, {"error": "not_signed_in"})
    refused = [role for role in Role if role.value not in roles]
    for role in refused:
        Person(app, db, role).refused("not_allowed", method, path, body)
    assert admin.ask("GET") == before
    for role in Role:
        if role not in refused:
            Person(app, db, role).ask(method, path, body)


def test_a_page_that_shows_someone_else_changes_nothing(admin: Person) -> None:
    answer = admin.http.post("/api/sources", json=book(key=KEY), headers={USER_KEY: "someone-else"})
    assert (answer.status_code, answer.json()) == (401, {"error": "other_person"})
    assert admin.sources() == []


def test_a_reviewer_does_not_see_the_note(admin: Person, reviewer: Person) -> None:
    made = admin.add()
    assert reviewer.sources() == [made | {"note": None}]


# --- adding


def test_adding_one(admin: Person, helper: Person) -> None:
    assert admin.ask("GET") == {"edition": "18", "sources": []}
    before = datetime.now(UTC)
    made = helper.add(fields={"title": " Rivers ", "volume": ""}, always_listed=True)
    assert before <= datetime.fromisoformat(made.pop("updated_at")) <= datetime.now(UTC)
    source_id = made.pop("id")
    assert made == {
        "kind": "book",
        "fields": {"title": "Rivers"},
        "note": "in the blue box",
        "always_listed": True,
        "revision": 1,
        "removed": False,
    }
    second = admin.add(OTHER_KEY)
    assert [source["id"] for source in admin.sources()] == [source_id, second["id"]]
    assert source_id < second["id"]
    row = admin.db.get_one(Source, source_id)
    assert (row.updated_by, row.created_at) == (helper.id, row.updated_at)


def test_the_same_key_again_answers_with_what_is_there(admin: Person, helper: Person) -> None:
    made = admin.add()
    assert admin.add() == made
    assert helper.add(note="typed since") == made
    changed = admin.save(made, note="changed")
    assert admin.add() == changed
    removed = admin.ask("POST", f"/{made['id']}/remove")
    assert admin.add() == removed
    assert admin.sources() == [removed]
    assert len(admin.versions(made)) == 1


def test_the_same_key_twice_at_once(admin: Person, engine: Engine, root_engine: Engine) -> None:
    # Adding one looks at the row of who adds it.
    found = at_once(root_engine, engine, [admin.add, admin.add], hold="users")
    assert found[0] == found[1]
    assert admin.sources() == [found[0]]


@pytest.mark.parametrize("key", ["", "a" * 11, "a" * 13, "A" * 12, "a" * 11 + "-", "a" * 12 + "\n"])
def test_a_key_that_is_none_is_refused(admin: Person, key: str) -> None:
    admin.refused("invalid_request", "POST", "", book(key=key))


@pytest.mark.parametrize(
    "content",
    [
        {"kind": "scroll"},
        {"fields": {}},
        {"fields": None},
        {"fields": {"title": "x", "unknown": "y"}},
        {"fields": {"title": "x", "issued": {"date-parts": [[1987, 2, 30]]}}},
        {"fields": {"title": "half \ud83d"}},
        {"note": "x" * 20_001},
        {"note": "a\0b"},
        {"note": "half \ud83d"},
    ],
)
def test_what_is_no_source_is_refused(admin: Person, content: Json) -> None:
    made = admin.add(OTHER_KEY)
    admin.refused("bad_source", "POST", "", book(key=KEY, **content))
    admin.refused("bad_source", "PUT", f"/{made['id']}", book(revision=1, **content))
    assert admin.sources() == [made]


@pytest.mark.parametrize(
    "content",
    [{"always_listed": 1}, {"note": None}, {"kind": 1}, {"more": 1}],
)
def test_what_no_page_sends_is_refused(admin: Person, content: Json) -> None:
    made = admin.add(OTHER_KEY)
    admin.refused("invalid_request", "POST", "", book(key=KEY, **content))
    admin.refused("invalid_request", "PUT", f"/{made['id']}", book(revision=1, **content))


# --- changing


def test_a_note_is_kept_as_typed(admin: Person) -> None:
    note = " two\n\n\tlines: Ἐν ἀρχῇ 😀 \r\n"
    assert admin.add(note=note)["note"] == note
    assert admin.sources()[0]["note"] == note


def test_three_changes_and_what_was_there_before_each(admin: Person, helper: Person) -> None:
    first = admin.add()
    second = helper.save(first, fields={"title": "Rivers"})
    third = helper.save(second, kind="website", note="", always_listed=True)
    fourth = admin.save(third, note="last")
    assert [s["revision"] for s in (first, second, third, fourth)] == [1, 2, 3, 4]
    assert admin.sources() == [fourth]

    def earlier(source: Json, by: str) -> Json:
        names = ("revision", "kind", "fields", "note", "always_listed")
        return {name: source[name] for name in names} | {
            "created_at": source["updated_at"],
            "by": by,
        }

    kept = [
        earlier(third, "Test contributor"),
        earlier(second, "Test contributor"),
        earlier(first, "Test admin"),
    ]
    assert helper.versions(first) == kept
    # Putting one back is an ordinary save.
    fifth = admin.save(fourth, **{name: first[name] for name in ("kind", "fields", "note")})
    assert fifth["fields"] == first["fields"]
    assert admin.versions(first) == [earlier(fourth, "Test admin"), *kept]


def test_each_source_has_its_own_versions(admin: Person) -> None:
    one, two, three = admin.add(), admin.add(OTHER_KEY), admin.add("c" * 12)
    admin.save(one, note="one, later")
    changed = admin.save(two, note="two, later")
    admin.save(changed, note="two, last")
    assert [version["note"] for version in admin.versions(one)] == [one["note"]]
    assert [version["note"] for version in admin.versions(two)] == ["two, later", two["note"]]
    assert admin.versions(three) == []


def test_the_same_again_changes_nothing(admin: Person, helper: Person) -> None:
    made = admin.add()
    assert helper.save(made) == made
    fields = made["fields"] | {"title": f" {made['fields']['title']} ", "volume": ""}
    assert helper.save(made, fields=fields) == made
    assert admin.versions(made) == []
    # A save whose answer was lost is sent again, with the revision from before it.
    saved = admin.save(made, note="new")
    assert admin.save(made, note="new") == saved
    assert len(admin.versions(made)) == 1


def test_another_revision_is_refused(admin: Person, helper: Person) -> None:
    made = admin.add()
    now = helper.save(made, note="theirs")
    for revision in (-1, 0, 1, 3, 2**70):
        body = change(made, note="mine", revision=revision)
        admin.refused("source_changed", "PUT", f"/{made['id']}", body)
    assert admin.sources() == [now]
    assert len(admin.versions(made)) == 1
    assert admin.save(now, note="mine")["revision"] == 3


@pytest.mark.parametrize("same", [False, True])
def test_two_saves_at_once(
    admin: Person, helper: Person, engine: Engine, root_engine: Engine, same: bool
) -> None:
    made = admin.add()
    notes = ["one", "one" if same else "two"]

    def saving(who: Person, note: str) -> Callable[[], Json]:
        body = change(made, note=note)

        def call() -> Json:
            answer = who.http.put(f"/api/sources/{made['id']}", json=body)
            return {"status": answer.status_code, "body": answer.json()}

        return call

    calls = [saving(who, note) for who, note in zip((admin, helper), notes, strict=True)]
    found = sorted(
        at_once(root_engine, engine, calls, hold="sources"), key=lambda answer: answer["status"]
    )
    (now,) = admin.sources()
    assert now["revision"] == 2
    assert found[0] == {"status": 200, "body": now}
    if same:
        assert found[1] == found[0]
    else:
        assert found[1] == {"status": 409, "body": {"error": "source_changed"}}
    assert len(admin.versions(made)) == 1


def test_one_that_is_not_there(admin: Person) -> None:
    for method, path, body in [
        ("PUT", "/7", book(revision=1)),
        ("GET", "/7/versions", None),
        ("POST", "/7/remove", None),
        ("POST", "/7/put-back", None),
    ]:
        admin.refused("not_found", method, path, body)
    for path in ("/0", "/x", f"/{2**63}"):
        admin.refused("invalid_request", "PUT", path, book(revision=1))


# --- removing


def test_removing_and_putting_back(admin: Person, helper: Person) -> None:
    made = helper.add()
    path = f"/{made['id']}"
    admin.http.headers["CF-Connecting-IP"] = "203.0.113.9"
    for _ in range(2):  # the second changes nothing
        assert admin.ask("POST", f"{path}/remove") == made | {"removed": True}
    assert admin.sources() == [made | {"removed": True}]
    helper.refused("source_removed", "PUT", path, change(made, note="new"))
    helper.refused("source_removed", "PUT", path, change(made))
    assert helper.versions(made) == []
    for _ in range(2):
        assert admin.ask("POST", f"{path}/put-back") == made
    assert helper.save(made, note="new")["revision"] == 2
    written = select(AuditEntry).where(AuditEntry.action.like("source%")).order_by(AuditEntry.id)
    entries = admin.db.scalars(written).all()
    assert [(e.action, e.user_id, e.ip, e.detail) for e in entries] == [
        ("source_removed", admin.id, "203.0.113.9", {"source_id": str(made["id"])}),
        ("source_put_back", admin.id, "203.0.113.9", {"source_id": str(made["id"])}),
    ]


# --- the edition


def test_who_chose_the_edition_last_and_when(app: FastAPI, admin: Person) -> None:
    other = Person(app, admin.db, Role.ADMIN)

    def chosen(by: Person, edition: str) -> datetime:
        before = datetime.now(UTC)
        by.ask("PUT", "/edition", {"edition": edition})
        admin.db.rollback()
        row = admin.db.scalars(select(CitationSettings)).one()
        assert (row.edition, row.updated_by) == (edition, by.id)
        assert before <= row.updated_at <= datetime.now(UTC)
        return row.updated_at

    assert chosen(admin, "17") < chosen(other, "18")


def test_the_edition(admin: Person) -> None:
    other = admin.ask("PUT", "/edition", {"edition": "17"})
    assert other == {"edition": "17"}
    assert admin.ask("GET") == {"edition": "17", "sources": []}
    admin.ask("PUT", "/edition", {"edition": "18"})
    assert admin.ask("GET")["edition"] == "18"
    row = admin.db.scalars(select(CitationSettings)).one()
    assert (row.id, row.updated_by) == (1, admin.id)
    for wrong in ({"edition": "16"}, {"edition": 18}, {}, {"edition": "18", "more": 1}):
        admin.refused("invalid_request", "PUT", "/edition", wrong)


# --- what the formatter gets


def test_for_the_formatter(admin: Person) -> None:
    assert store.for_formatter(admin.db) == ("18", [])
    one, two = admin.add(always_listed=True), admin.add(OTHER_KEY, always_listed=True)
    admin.ask("POST", f"/{one['id']}/remove")
    admin.ask("PUT", "/edition", {"edition": "17"})
    admin.db.rollback()
    names = ("id", "kind", "fields")
    assert store.for_formatter(admin.db) == (
        "17",
        [
            {name: one[name] for name in names} | {"always_listed": False},
            {name: two[name] for name in names} | {"always_listed": True},
        ],
    )


# --- to and from Zotero

RIVERS = {
    "id": "http://zotero.org/users/1/items/AB",
    "type": "book",
    "title": "A History of <i>Rivers</i>",
    "author": [{"family": "Doe", "given": "Ann"}],
    "issued": {"date-parts": [["1998", 5]]},
    "URL": "www.example.org",
    "note": "in the blue box",
}


ANN, BOB = {"family": "Doe", "given": "Ann"}, {"family": "Roe", "given": "Bob"}


def look(who: Person, *items: Any) -> list[Json]:
    found: list[Json] = who.ask("POST", "/zotero", {"items": items})["found"]
    return found


def chosen(found: list[Json]) -> Json:
    """What the page sends to bring these in."""
    return {"sources": [one["content"] | {"key": one["key"]} for one in found]}


def test_looking_at_what_is_in_a_file(helper: Person) -> None:
    rivers, nothing, publisher = look(helper, RIVERS, 7, {"publisher": "River Press \ud83d"})
    key = rivers.pop("key")
    assert rivers == {
        "content": {
            "kind": "book",
            "fields": {
                "title": "A History of Rivers",
                "author": RIVERS["author"],
                "issued": {"date-parts": [[1998, 5]]},
            },
            "note": "in the blue box",
            "always_listed": False,
        },
        "title": "A History of Rivers",
        "left_out": ["URL"],
        "there": None,
    }
    none = {"key": None, "content": None, "there": None}
    assert nothing == none | {"title": "", "left_out": []}
    assert publisher == none | {"title": "River Press", "left_out": ["publisher"]}
    assert helper.sources() == []
    # It is brought in as it was shown.
    (made,) = helper.ask("POST", "/many", {"sources": [rivers["content"] | {"key": key}]})[
        "sources"
    ]
    assert {name: made[name] for name in rivers["content"]} == rivers["content"]
    assert helper.sources() == [made]


def test_what_is_there(admin: Person) -> None:
    (rivers,) = admin.ask("POST", "/many", chosen(look(admin, RIVERS)))["sources"]
    lakes = admin.add(fields={"title": "Lakes", "issued": {"date-parts": [[2001, 2]]}})
    ponds = admin.add(OTHER_KEY, fields={"title": "Ponds"})
    admin.ask("POST", f"/{ponds['id']}/remove")

    def there(*items: Json) -> list[int | None]:
        return [found["there"] for found in look(admin, *items)]

    assert there(
        RIVERS | {"id": "another"},
        RIVERS | {"title": "a history of RIVERS.", "note": "", "publisher": "River Press"},
        {"title": "“Lakes”", "issued": {"date-parts": [["2001"]]}, "type": "thesis"},
        {"title": "ponds"},
        {"title": "Lakes"},
        RIVERS | {"issued": None},
        {"publisher": "River Press"},
    ) == [rivers["id"], rivers["id"], lakes["id"], ponds["id"], None, None, None]
    # One that is still in the list is named before one that was removed.
    again = admin.add("c" * 12, fields={"title": "Ponds"})
    assert there({"title": "Ponds"}) == [again["id"]]
    # A letter that was typed in by hand has no title, and another key.
    letter = {"author": [ANN], "recipient": [BOB], "issued": {"date-parts": [[1952, 11, 3]]}}
    typed = admin.add("d" * 12, kind="letter", fields=letter | {"archive": "River Library"})
    sent = letter | {"type": "personal_communication", "genre": "Letter"}
    assert there(sent, sent | {"issued": {"date-parts": [[1952]]}}) == [typed["id"], None]
    # Its key finds it also when it says something else by now.
    admin.save(rivers, fields={"title": "Streams"})
    assert there(RIVERS) == [rivers["id"]]


@pytest.mark.parametrize(("path", "name"), [("/zotero", "items"), ("/many", "sources")])
def test_how_many_at_once(admin: Person, path: str, name: str) -> None:
    def some(count: int) -> Json:
        return {name: [book(key=f"{number:012}") for number in range(count)]}

    for body in (some(0), some(201), {name: None}, {}, some(1) | {"more": 1}):
        admin.refused("invalid_request", "POST", path, body)
    assert admin.sources() == []
    answer = admin.ask("POST", path, some(200))
    assert [len(found) for found in answer.values()] == [200]


def test_two_of_the_same_in_one_file_become_one(admin: Person) -> None:
    lakes = {"title": "Lakes"}
    found = look(admin, RIVERS, lakes, RIVERS | {"id": 2})
    one, two, three = admin.ask("POST", "/many", chosen(found))["sources"]
    assert one == three
    assert (one["fields"]["title"], two["fields"]["title"]) == ("A History of Rivers", "Lakes")
    assert len(admin.sources()) == 2


def test_the_same_file_again(admin: Person, helper: Person) -> None:
    body = chosen(look(admin, RIVERS, {"title": "Lakes"}))
    made = admin.ask("POST", "/many", body)
    assert helper.ask("POST", "/many", body) == made
    changed = admin.save(made["sources"][0], note="typed since")
    assert admin.ask("POST", "/many", body)["sources"] == [changed, made["sources"][1]]
    assert len(admin.sources()) == 2


def test_the_same_file_twice_at_once(admin: Person, engine: Engine, root_engine: Engine) -> None:
    # In both orders, so that neither waits for a source that the other is waiting to add.
    sources = [book(key=f"{number:012}") for number in range(40)]

    def adding(sent: list[Json]) -> Callable[[], Json]:
        return lambda: admin.ask("POST", "/many", {"sources": sent})

    calls = [adding(sources), adding(sources[::-1])]
    one, two = at_once(root_engine, engine, calls, hold="users")
    assert one["sources"] == two["sources"][::-1]
    assert len(admin.sources()) == 40


def test_all_or_none(admin: Person) -> None:
    wrongs: list[Json] = [{"fields": {}}, {"kind": "scroll"}, {"note": "a\0b"}]
    for wrong in wrongs:
        body = {"sources": [book(key=KEY), book(key=OTHER_KEY, **wrong)]}
        admin.refused("bad_source", "POST", "/many", body)
    body = {"sources": [book(key=KEY), book(key="A")]}
    admin.refused("invalid_request", "POST", "/many", body)
    assert admin.sources() == []


def test_the_file_for_zotero(admin: Person, helper: Person) -> None:
    made = admin.add()
    removed = admin.add(OTHER_KEY)
    admin.ask("POST", f"/{removed['id']}/remove")
    answer = helper.http.get("/api/sources/zotero")
    assert answer.status_code == 200
    day = datetime.now().astimezone().date()
    assert answer.headers["Content-Type"] == "application/json"
    assert answer.headers["Content-Disposition"] == (
        f'attachment; filename="Sources for Zotero, {day}.json"'
    )
    assert answer.headers["X-Content-Type-Options"] == "nosniff"
    assert answer.headers["Cache-Control"] == "no-store"
    (item,) = answer.json()
    assert item == {"id": str(made["id"]), "type": "book", "note": made["note"]} | made["fields"]
    # What went out is found again.
    assert look(admin, item)[0]["there"] == made["id"]


# --- sizes, and people who go


def largest() -> Json:
    """All that a source may hold, in characters that take the most room."""
    long = "\U0001f600" * 2000
    fields: Json = dict.fromkeys(TEXTS, long)
    fields["URL"] = "https://" + long[8:]
    fields[NAMES[0]] = [dict.fromkeys(NAME_PARTS, long)] * 100
    fields["issued"] = fields["accessed"] = {"literal": long}
    return book(fields=fields, note="\U0001f600" * 20_000)


def test_the_largest_source_is_stored_and_replaced(admin: Person, db: Session) -> None:
    whole = largest()
    content = store.Content(**whole)
    source = store.add(db, KEY, content, admin.id, datetime.now(UTC))
    source_id = source.id
    db.commit()
    whole["kind"] = "other"
    changed = store.Content(**whole)
    store.save(db, source_id, 1, changed, admin.id, datetime.now(UTC))
    db.commit()
    db.expunge_all()
    source = db.get_one(Source, source_id)
    assert (source.kind, source.fields, source.note) == ("other", whole["fields"], whole["note"])
    version = db.scalars(select(SourceVersion)).one()
    assert (version.kind, version.fields, version.note) == ("book", whole["fields"], whole["note"])


def test_looking_among_the_largest_sources(admin: Person, db: Session) -> None:
    content = store.Content(**largest())
    for key in (KEY, OTHER_KEY):
        store.add(db, key, content, admin.id, datetime.now(UTC))
    db.commit()
    assert look(admin, RIVERS)[0]["there"] is None


def test_the_largest_that_a_request_can_carry(admin: Person) -> None:
    """Every field and the note full, and a hundred names of a sensible length."""
    whole = largest()
    whole["fields"]["author"] = [dict.fromkeys(NAME_PARTS, "\u03bb" * 100)] * 100
    # As a browser sends it: json= would write each character as twelve.
    body = json.dumps(whole | {"key": KEY}, ensure_ascii=False).encode()
    answer = admin.http.post("/api/sources", content=body, headers={"Content-Type": JSON})
    assert answer.status_code == 200, answer.text
    (stored,) = admin.sources()
    assert (stored["fields"], stored["note"]) == (whole["fields"], whole["note"])


def test_deleting_a_person_keeps_their_sources(admin: Person, helper: Person) -> None:
    made = helper.add()
    helper.save(made, note="new")
    admin.db.delete(admin.db.get_one(User, helper.id))
    admin.db.commit()
    assert admin.sources()[0]["note"] == "new"
    assert [version["by"] for version in admin.versions(made)] == [None]
    assert admin.db.scalar(select(func.count()).select_from(SourceVersion)) == 1
    assert admin.db.scalar(text("SELECT updated_by FROM sources")) is None
