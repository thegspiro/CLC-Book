"""Checking what was found in a Word file, bringing it in, and taking it out, through HTTP."""

import io
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from sqlalchemy import Engine, select, text
from sqlalchemy.orm import Session

from clcbook.app import create_app
from clcbook.config import Settings
from clcbook.models import (
    AuditEntry,
    Import,
    ImportAnswer,
    OutlineStep,
    PieceVersion,
    Role,
    Source,
    VersionReason,
)
from clcbook.sources import store as sources
from clcbook.transfer import answers, bring_in, files, matching, saved, store
from clcbook.word import reader
from clcbook.word.model import Doubt
from clcbook.writing.document import EMPTY, check, count_words, footnotes, suggestions
from tests.integration.conftest import NOW, wait_for_lock_waits
from tests.integration.test_imports import Sender
from tests.integration.test_outline import Json, everything, item, live_steps, order, timeless
from tests.unit.test_document import p
from tests.word_files import gone, ins, note_ref, par, picture, run, word_file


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


def cited(words: str) -> str:
    """A paragraph. What is between two _ is in italics."""
    parts = words.split("_")
    return par("".join(run(part, "<w:i/>" * (n % 2)) for n, part in enumerate(parts) if part))


NOTES = {
    1: cited("John Smith, _Barns of the North_ (Dunmere: Mill Press, 1950), 45."),
    2: cited("Smith, _Barns_, 47."),
    3: cited("Ann Roe, _Mills_ (Dunmere: Mill Press, 1961), 9."),
    4: cited("I heard this from my father."),
}


REQUESTS: tuple[tuple[str, str, Json], ...] = (
    ("GET", "found", {}),
    ("PUT", "answers", {"json": {"answers": []}}),
    ("POST", "bring-in", {}),
    ("POST", "take-out", {}),
)


def book_file(notes: Any = None) -> io.BytesIO:
    """Two chapters and a page after them, four footnotes, and two entries of a bibliography."""
    body = (
        par("One", "Heading1")
        + par(run("The first barn") + note_ref(1) + run(" and the second") + note_ref(2))
        + par(run("A gap ## here"))
        + par(picture())
        + par("Two", "Heading1")
        + par(run("The mill") + note_ref(3) + run(" burned") + note_ref(4) + run("."))
        + par("Thanks", "PlainTitle")
        + par("To all")
        + par("Bibliography", "PlainTitle")
        + cited("Smith, John. _Barns of the North_. Dunmere: Mill Press, 1950.").replace(
            "<w:pPr>", '<w:pPr><w:pStyle w:val="BibliographyText"/>'
        )
        + cited("Doe, Jane. _Weirs_. Dunmere: Mill Press, 1970.").replace(
            "<w:pPr>", '<w:pPr><w:pStyle w:val="BibliographyText"/>'
        )
    )
    return word_file(body, notes or NOTES)


class Importer(Sender):
    """An admin with a Word file that was read. The worker itself is in test_imports.py."""

    def read(self, settings: Settings, file: io.BytesIO | None = None) -> int:
        db = self.db
        db.rollback()
        before = store.current(db)
        if before is not None and before.brought_in_at is None:
            before.discarded_at = NOW
        book = reader.read(file or book_file())
        in_library = db.scalars(select(Source).where(Source.removed_at.is_(None)))
        known = [matching.Known(each.id, each.kind, each.fields) for each in in_library]
        works, proposals = matching.match(book, known)
        names = [
            files.put_picture(settings.data_dir, shown.data, shown.content_type)
            for piece in book.pieces
            for shown in piece.pictures
        ]
        blob = saved.dump(book, list(map(asdict, works)), list(map(asdict, proposals)), names)
        made = Import(
            file_name="made-up.docx",
            bytes=4,
            sha256=b"x" * 32,
            found=blob,
            created_at=NOW,
            created_by=self.id,
        )
        db.add(made)
        db.flush()
        answers.carry_over(db, made, saved.load(blob), NOW)
        db.commit()
        return made.id

    def found(self, import_id: int) -> Json:
        found: Json = self.call("GET", f"/{import_id}/found")
        return found

    def answer(self, import_id: int, *given: tuple[str, str, Any], status: int = 200) -> Any:
        body = [{"kind": kind, "item": item, "value": value} for kind, item, value in given]
        return self.call("PUT", f"/{import_id}/answers", status, json={"answers": body})

    def confirm(self, import_id: int, note: int, **more: Any) -> str:
        """As the proposal has it. The key of the work."""
        seen = self.found(import_id)["notes"][note]
        key: str = seen["proposal"]["work"]
        value = {"as": "source", "work": key, "locator": seen["proposal"]["locator"], "suffix": ""}
        self.answer(import_id, ("note", seen["id"], value | more))
        return key

    def bring(self, import_id: int, status: int = 200) -> Any:
        return self.call("POST", f"/{import_id}/bring-in", status)

    def out(self, import_id: int, status: int = 200) -> Any:
        return self.call("POST", f"/{import_id}/take-out", status)

    def library(self) -> dict[str, Source]:
        self.db.rollback()
        self.db.expire_all()
        return {str(each.fields.get("title")): each for each in sources.every(self.db)}


@pytest.fixture
def admin(app: FastAPI, db: Session) -> Importer:
    return Importer(app, db, Role.ADMIN)


@pytest.fixture
def ready(admin: Importer, settings: Settings) -> int:
    return admin.read(settings)


def in_book(db: Session, piece_id: int) -> list[Json]:
    found = everything(db)[piece_id].text
    assert found is not None and check(found) == found
    return footnotes(found)


def as_found(db: Session, import_id: int) -> saved.Saved:
    db.rollback()
    blob = db.scalar(select(Import.found).where(Import.id == import_id))
    assert blob is not None
    return saved.load(blob)


def audited(db: Session) -> list[Json]:
    db.rollback()
    every = db.scalars(select(AuditEntry).order_by(AuditEntry.id))
    return [
        {"action": each.action} | (each.detail or {})
        for each in every
        if each.action.startswith("import_")
    ]


# --- what was found, and the answers


def test_what_was_found(admin: Importer, ready: int) -> None:
    found = admin.found(ready)
    assert [(each["place"], each["title"], each["number"]) for each in found["pieces"]] == [
        ("body", "One", 1),
        ("body", "Two", 2),
        ("back", "Thanks", None),
    ]
    assert [(each["piece"], each["number"], each["before"]) for each in found["notes"]] == [
        (0, 1, "The first barn"),
        (0, 2, "The first barn and the second"),
        (1, 1, "The mill"),
        (1, 2, "The mill burned"),
    ]
    assert [each["proposal"]["group"] for each in found["notes"]][3] == "own_words"
    assert [(each["origin"], each["fields"]["title"]) for each in found["works"]] == [
        ("bibliography", "Barns of the North"),
        ("bibliography", "Weirs"),
        ("footnote", "Mills"),
    ]
    assert [(each["before"], each["was"]) for each in found["signs"]] == [("A gap", "##")]
    [shown] = found["pictures"]
    assert (shown["n"], shown["can_be_shown"], shown["is_sharp"]) == (0, True, False)
    assert found["answers"] == []


def test_answers_are_stored_and_taken_back(admin: Importer, db: Session, ready: int) -> None:
    found = admin.found(ready)
    note, work = found["notes"][3]["id"], found["works"][1]["key"]
    answer = {"answers": [{"kind": "note", "item": note, "value": {"as": "words"}}]}
    assert admin.answer(ready, ("note", note, {"as": "words"})) == answer
    assert admin.answer(ready, ("note", note, {"as": "words"})) == answer
    assert admin.found(ready)["answers"] == answer["answers"]
    # All or none.
    bad = (("work", work, {"skip": True}), ("note", "x" * 12, {"as": "words"}))
    assert admin.answer(ready, *bad, status=422) == {"error": "bad_answer"}
    assert admin.found(ready)["answers"] == answer["answers"]
    # Twice the same item in one, and one that was never answered.
    twice = (("work", work, {"skip": True}), ("work", work, None), ("note", note, None))
    assert admin.answer(ready, *twice) == {"answers": []}
    assert db.scalars(select(ImportAnswer)).all() == []


def test_what_is_refused(admin: Importer, db: Session, ready: int) -> None:
    given = ("title", "0", {"title": "a"})
    assert admin.answer(ready, *[given] * 101, status=422) == {"error": "invalid_request"}
    body = {"answers": [{"kind": "title", "item": "0"}]}
    admin.call("PUT", f"/{ready}/answers", 422, json=body)
    admin.answer(ready + 1, given, status=404)
    admin.call("GET", f"/{ready + 1}/found", 404)
    admin.bring(ready + 1, 404)
    admin.out(ready + 1, 404)
    assert admin.out(ready, 409) == {"error": "not_brought_in"}
    admin.call("POST", f"/{ready}/discard", 204)
    for method, path, more in REQUESTS:
        assert admin.call(method, f"/{ready}/{path}", 404, **more) == {"error": "not_found"}
    sending = admin.begin(4)
    assert admin.call("GET", f"/{sending}/found", 409) == {"error": "not_ready"}
    assert admin.bring(sending, 409) == {"error": "not_ready"}
    assert admin.answer(sending, status=409) == {"error": "not_ready"}
    assert everything(db) == {}


@pytest.mark.parametrize("role", [Role.CONTRIBUTOR, Role.REVIEWER])
def test_only_an_admin_may(app: FastAPI, db: Session, ready: int, role: Role) -> None:
    person = Importer(app, db, role)
    for method, path, more in REQUESTS:
        assert person.call(method, f"/{ready}/{path}", 403, **more) == {"error": "not_allowed"}


def test_two_answers_at_once_close_no_circle(
    admin: Importer, engine: Engine, root_engine: Engine, ready: int
) -> None:
    one, two = (work["key"] for work in admin.found(ready)["works"][:2])
    bodies = [
        {"answers": [{"kind": "work", "item": a, "value": {"same_as": b}}]}
        for a, b in ((one, two), (two, one))
    ]
    path = f"/api/imports/{ready}/answers"
    with ThreadPoolExecutor(2) as pool:
        with engine.connect() as holder:
            holder.execute(text("SELECT id FROM imports FOR UPDATE")).all()
            sent = [pool.submit(admin.http.put, path, json=body) for body in bodies]
            wait_for_lock_waits(root_engine, 2)
            holder.rollback()
        assert sorted(each.result(30).status_code for each in sent) == [200, 422]


# --- bringing in


def test_without_answers_every_word_comes_in_as_it_was(
    admin: Importer, db: Session, ready: int
) -> None:
    there = admin.add("Here before")
    found = as_found(db, ready)
    made = admin.bring(ready)["pieces"]
    assert [each["title"] for each in made] == ["One", "Two", "Thanks"]
    outline = admin.outline()
    one, two, thanks = (each["id"] for each in made)
    assert (order(outline), order(outline, "back")) == ([there, one, two], [thanks])
    pieces = everything(db)
    for each, piece in zip(made, found.book.pieces, strict=True):
        there_now = pieces[each["id"]]
        assert there_now.text == piece.text
        assert (there_now.status, there_now.revision, there_now.words) == (
            "drafting",
            1,
            count_words(piece.text),
        )
        [version] = db.scalars(select(PieceVersion).where(PieceVersion.piece_id == there_now.id))
        assert (version.name, version.reason) == ("From the Word file", VersionReason.NAMED)
        assert (version.text, version.revision) == (piece.text, 1)
    assert all(note["unsure"] for note in in_book(db, one) + in_book(db, two))
    # What is in the bibliography is still in it, and nothing else is a source yet.
    assert [(title, each.always_listed) for title, each in admin.library().items()] == [
        ("Barns of the North", True),
        ("Weirs", True),
    ]
    now = admin.current()
    assert now["state"] == "brought_in" and now["brought_in_at"] is not None
    assert audited(db) == [{"action": "import_brought_in", "import_id": str(ready), "pieces": "3"}]
    assert admin.answer(ready, status=409) == {"error": "brought_in"}
    assert admin.call("POST", f"/{ready}/discard", 409) == {"error": "brought_in"}
    assert len(admin.found(ready)["notes"]) == 4


def tracked_file() -> io.BytesIO:
    """The first chapter of book_file(), with changes tracked in the text and in a footnote."""
    body = par("One", "Heading1") + par(
        run("The first barn")
        + note_ref(1)
        + run(" and the ")
        + gone("second")
        + ins("other")
        + note_ref(2)
    )
    changed = {2: par(run("Smith, ") + run("Barns", "<w:i/>") + run(", 47.") + ins(" And more."))}
    return word_file(body, NOTES | changed)


def test_tracked_changes_come_in_as_suggestions(
    admin: Importer, db: Session, settings: Settings
) -> None:
    import_id = admin.read(settings, tracked_file())
    found = admin.found(import_id)
    assert [each["counts"]["suggestions"] for each in found["pieces"]] == [2]
    assert [(each["kind"], each["words"]) for each in found["doubts"][2:]] == [
        ("change_in_note", "Smith, Barns, 47. And more.")
    ]
    assert [each["suggested"] for each in found["notes"]] == [None, "Smith, Barns, 47. And more."]
    # What is asked about is the footnote as it was.
    assert found["notes"][1]["before"] == "The first barn and the second"
    assert "".join(node["text"] for node in found["notes"][1]["content"]) == "Smith, Barns, 47."
    assert all(
        mark["type"] == "italic"
        for each in found["notes"]
        for node in each["content"]
        for mark in node.get("marks", [])
    )
    [made] = admin.bring(import_id)["pieces"]
    text_now = everything(db)[made["id"]].text
    assert text_now is not None and check(text_now) == text_now
    assert suggestions(text_now) == 2


def test_a_footnote_with_suggestions_keeps_them_only_with_its_words(
    admin: Importer, db: Session, settings: Settings
) -> None:
    import_id = admin.read(settings, tracked_file())
    note = admin.found(import_id)["notes"][1]["id"]
    for answer, many in (("words", 2), ("source", 1)):
        if answer == "words":
            admin.answer(import_id, ("note", note, {"as": "words"}))
        else:
            admin.confirm(import_id, 1)
        [made] = admin.bring(import_id)["pieces"]
        text_now = everything(db)[made["id"]].text
        assert text_now is not None and suggestions(text_now) == many
        admin.out(import_id)
    # It is told of all the same.
    assert "change_in_note" in [each["kind"] for each in admin.found(import_id)["doubts"]]


def test_a_note_of_which_nothing_would_be_left(admin: Importer, settings: Settings) -> None:
    body = par("One", "Heading1") + par(run("The barn") + note_ref(1))
    file = word_file(body, {1: par(gone("Smith, 47."))})
    found = admin.found(admin.read(settings, file))
    assert found["notes"][0]["suggested"] == ""
    assert [(each["kind"], each["words"]) for each in found["doubts"]] == [("change_in_note", "")]


def test_answers_go_on_to_the_same_file_with_tracked_changes(
    admin: Importer, settings: Settings, ready: int
) -> None:
    admin.confirm(ready, 0)
    admin.confirm(ready, 1)
    again = admin.read(settings, tracked_file())
    notes = [each["id"] for each in admin.found(again)["notes"]]
    given = {each["item"] for each in admin.found(again)["answers"] if each["kind"] == "note"}
    assert given == set(notes)
    found = admin.found(again)
    assert found["notes"][1]["suggested"] == "Smith, Barns, 47. And more."
    assert "change_in_note" in [each["kind"] for each in found["doubts"]]


def test_an_import_of_an_earlier_release_still_opens(
    admin: Importer, db: Session, ready: int
) -> None:
    was = as_found(db, ready)
    was.book.doubts.append(Doubt("deleted", "made-up words", 0))
    held = db.scalars(select(Import).where(Import.id == ready)).one()
    held.found = saved.dump(was.book, was.works, was.proposals, was.pictures)
    db.commit()
    found = admin.found(ready)
    assert {"kind": "deleted", "words": "made-up words", "piece": 0} in found["doubts"]
    assert [each["counts"]["suggestions"] for each in found["pieces"]] == [0, 0, 0]
    assert len(admin.bring(ready)["pieces"]) == 3


def test_with_answers(admin: Importer, db: Session, ready: int) -> None:
    found = admin.found(ready)
    barns = admin.confirm(ready, 0)
    assert admin.confirm(ready, 1, suffix="for more") == barns
    mills = admin.confirm(ready, 2)
    admin.answer(
        ready,
        ("note", found["notes"][3]["id"], {"as": "words"}),
        ("title", "1", {"title": "The Mill"}),
        ("work", mills, {"kind": "book", "fields": {"title": "Mills and Weirs"}}),
        ("sign", found["signs"][0]["mark_id"], {"keep": False}),
    )
    one, two, _ = admin.bring(ready)["pieces"]
    library = admin.library()
    assert {title: each.always_listed for title, each in library.items()} == {
        "Barns of the North": False,
        "Weirs": True,
        "Mills and Weirs": False,
    }
    assert library["Barns of the North"].made_key == barns
    source = {"type": "source", "source_id": library["Barns of the North"].id, "prefix": ""}
    assert in_book(db, one["id"]) == [
        {
            "id": note["id"],
            "unsure": False,
            "parts": [source | {"locator": {"type": "page", "value": value}, "suffix": suffix}],
        }
        for note, value, suffix in zip(found["notes"], ("45", "47"), ("", "for more"), strict=False)
    ]
    mill, father = in_book(db, two["id"])
    assert mill["parts"][0]["source_id"] == library["Mills and Weirs"].id
    typed = found["notes"][3]
    words = [{"type": "words", "content": typed["content"]}]
    assert father == {"id": typed["id"], "unsure": False, "parts": words}
    assert two["title"] == everything(db)[two["id"]].title == "The Mill"
    assert "stop" not in str(everything(db)[one["id"]].text)


def test_works_that_are_the_same_skipped_or_in_the_library(
    admin: Importer, db: Session, ready: int
) -> None:
    kept = sources.add(db, "k" * 12, sources.Content("book", {"title": "Kept"}, "", False), 1, NOW)
    db.commit()
    kept_id = kept.id
    barns, weirs, mills = (work["key"] for work in admin.found(ready)["works"])
    for note in (0, 2):
        admin.confirm(ready, note)
    admin.answer(
        ready,
        ("work", weirs, {"skip": True}),
        ("work", barns, {"same_as": mills}),
        ("work", mills, {"source_id": kept_id}),
    )
    one, two, _ = admin.bring(ready)["pieces"]
    assert admin.library().keys() == {"Kept"}
    cited_ids = [
        note["parts"][0].get("source_id") for each in (one, two) for note in in_book(db, each["id"])
    ]
    assert cited_ids == [kept_id, None, kept_id, None]


def test_a_work_that_a_footnote_cites_is_not_skipped(admin: Importer, ready: int) -> None:
    key = admin.confirm(ready, 0)
    skip = ("work", key, {"skip": True})
    assert admin.answer(ready, skip, status=422) == {"error": "bad_answer"}
    note = admin.found(ready)["notes"][0]["id"]
    # In the order in which they are given.
    assert admin.answer(ready, skip, ("note", note, None), status=422) == {"error": "bad_answer"}
    admin.answer(ready, ("note", note, None), skip)
    admin.bring(ready)
    assert "Barns of the North" not in admin.library()


def test_a_source_that_is_removed_meanwhile(
    admin: Importer, db: Session, settings: Settings
) -> None:
    fields = {"title": "Barns of the North", "author": [{"family": "Smith", "given": "John"}]}
    content = sources.Content("book", fields | {"issued": {"date-parts": [[1950]]}}, "", False)
    source_id = sources.add(db, "k" * 12, content, admin.id, NOW).id
    db.commit()
    ready = admin.read(settings)
    assert admin.found(ready)["works"][0]["source_id"] == source_id
    admin.confirm(ready, 0)
    admin.http.post(f"/api/sources/{source_id}/remove")
    weirs = admin.found(ready)["works"][1]["key"]
    refused = ("work", weirs, {"source_id": source_id})
    assert admin.answer(ready, refused, status=422) == {"error": "bad_answer"}
    one, *_ = admin.bring(ready)["pieces"]
    # A removed source still prints wherever it is cited, so nothing is lost.
    assert in_book(db, one["id"])[0]["parts"][0]["source_id"] == source_id
    assert admin.library()["Barns of the North"].removed_at is not None


def test_pressed_twice(admin: Importer, db: Session, ready: int) -> None:
    first = admin.bring(ready)
    assert admin.bring(ready) == first
    assert len(everything(db)) == 3
    assert len(audited(db)) == 1


def test_two_who_bring_it_in_at_once(
    admin: Importer, app: FastAPI, db: Session, engine: Engine, root_engine: Engine, ready: int
) -> None:
    people = [admin, Importer(app, db, Role.ADMIN)]
    with ThreadPoolExecutor(2) as pool:
        with engine.connect() as holder:
            holder.execute(text("SELECT version_num FROM alembic_version FOR UPDATE")).all()
            sent = [pool.submit(each.bring, ready) for each in people]
            wait_for_lock_waits(root_engine, 2)
            holder.rollback()
        one, other = (each.result(30) for each in sent)
    assert one == other and len(everything(db)) == 3
    assert len(admin.library()) == 2


def test_nothing_stays_if_it_fails_half_way(
    admin: Importer, db: Session, ready: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken(*_: Any) -> None:
        raise ValueError("made up")

    with monkeypatch.context() as patch:
        patch.setattr(bring_in, "record", broken)  # the very last thing that is done
        with pytest.raises(ValueError, match="made up"):
            admin.bring(ready)
    assert everything(db) == {} and admin.library() == {}
    for table in (PieceVersion, OutlineStep, AuditEntry):
        assert not [each for each in db.scalars(select(table)) if "import" in str(vars(each))]
    assert db.scalars(select(PieceVersion.id)).all() == []
    assert admin.current()["state"] == "ready"
    admin.bring(ready)


def test_a_text_that_may_not_be_stored(admin: Importer, db: Session, settings: Settings) -> None:
    ready = admin.read(settings, book_file(NOTES | {4: par("long " * 2_001)}))
    assert [doubt["kind"] for doubt in admin.found(ready)["doubts"]][-1] == "long_note"
    assert admin.bring(ready, 409) == {"error": "bad_text"}
    assert everything(db) == {} and admin.library() == {}


# --- undoing, and taking out


def test_undo_of_bringing_in(admin: Importer, db: Session, ready: int) -> None:
    before = timeless(admin.outline())
    made = [each["id"] for each in admin.bring(ready)["pieces"]]
    assert admin.outline()["can_undo"]["code"] == "import"
    after = timeless(admin.undo())
    assert {each["id"] for each in after["trash"]} == set(made)
    assert after | {"trash": []} == before
    # The import does not know of it, and taking it out puts that right.
    stayed = admin.out(ready)["stayed"]
    assert [(each["id"], each["in_trash"]) for each in stayed] == [(each, True) for each in made]
    assert admin.current()["state"] == "ready"
    assert len(admin.bring(ready)["pieces"]) == 3


def test_undo_of_taking_out(admin: Importer, db: Session, ready: int) -> None:
    admin.bring(ready)
    before = timeless(admin.outline())
    assert admin.out(ready) == {"stayed": []}
    assert admin.outline()["can_undo"]["code"] == "take_out"
    assert timeless(admin.undo()) == before
    # It is there again, so it is not brought in beside itself.
    assert admin.current()["state"] == "ready"
    assert admin.bring(ready, 409) == {"error": "put_back"}
    assert admin.out(ready) == {"stayed": []}
    assert len(admin.bring(ready)["pieces"]) == 3
    assert len(admin.outline()["body"]) == 2


def test_a_contributor_undoes_neither(
    app: FastAPI, admin: Importer, db: Session, ready: int
) -> None:
    helper = Importer(app, db, Role.CONTRIBUTOR)
    admin.bring(ready)
    assert helper.outline()["can_undo"] is None
    admin.out(ready)
    assert helper.outline()["can_undo"] is None


def test_taking_out_and_bringing_in_again(admin: Importer, db: Session, ready: int) -> None:
    other = admin.add("Here before")
    key = admin.confirm(ready, 0)
    given = admin.found(ready)["answers"]
    first = admin.bring(ready)["pieces"]
    after = admin.add("Written here")
    assert admin.out(ready) == {"stayed": []}
    outline = admin.outline()
    assert (order(outline), order(outline, "back")) == ([other, after], [])
    assert len(outline["trash"]) == 3
    # The answer was lost, and it is asked for again.
    assert admin.out(ready) == {"stayed": []}
    now = admin.current()
    assert (now["state"], now["brought_in_at"]) == ("ready", None)
    assert admin.found(ready)["answers"] == given
    assert audited(db) == [
        {"action": "import_brought_in", "import_id": str(ready), "pieces": "3"},
        {"action": "import_taken_out", "import_id": str(ready), "pieces": "3", "stayed": "0"},
    ]
    source_id = admin.library()["Barns of the North"].id
    second = admin.bring(ready)["pieces"]
    assert [each["title"] for each in second] == [each["title"] for each in first]
    assert {each["id"] for each in second}.isdisjoint(each["id"] for each in first)
    assert len(admin.library()) == 2
    [part] = in_book(db, second[0]["id"])[0]["parts"]
    assert part["source_id"] == source_id and key == admin.library()["Barns of the North"].made_key
    admin.out(ready)
    admin.call("POST", f"/{ready}/discard", 204)
    assert admin.call("GET", "/current") == {"import": None}


def test_put_back_one_by_one_they_stand_in_order(admin: Importer, db: Session, ready: int) -> None:
    one, two, _ = (each["id"] for each in admin.bring(ready)["pieces"])
    after = admin.add("Written here")
    admin.out(ready)
    for piece_id in (one, two):
        outline = admin.ask("POST", "/put-back", {"item": item(piece_id)})
    assert order(outline) == [one, two, after]


def test_what_was_changed_since_stays_and_is_named(
    admin: Importer, db: Session, settings: Settings
) -> None:
    body = "".join(par(f"Chapter {n}", "Heading1") + par("Words") for n in range(8))
    ready = admin.read(settings, word_file(body))
    ids = [each["id"] for each in admin.bring(ready)["pieces"]]
    written, renamed, noted, trashed, joined, deleted, opened, status = ids
    admin.write(written, p("Written since"))
    admin.ask("PATCH", "/items", {"item": item(renamed), "title": "Another name"})
    admin.ask("PATCH", "/items", {"item": item(noted), "note": "Ask Ann"})
    admin.ask("POST", "/trash", {"item": item(trashed)})
    # Into a chapter of its own, so that nobody has written in any other of these.
    here = admin.add("Written here")
    admin.move(joined, piece_id=here)
    admin.ask("POST", "/trash", {"item": item(deleted)})
    admin.ask("DELETE", f"/trash/{deleted}")
    opening = {"device": "Laptop", "take": False}
    assert admin.http.post(f"/api/pieces/{opened}/editing", json=opening).status_code == 200
    admin.ask("PATCH", "/items", {"item": item(status), "status": "done"})
    expected = [
        {"id": written, "title": "Chapter 0", "in_trash": False},
        {"id": renamed, "title": "Another name", "in_trash": False},
        {"id": noted, "title": "Chapter 2", "in_trash": False},
        {"id": trashed, "title": "Chapter 3", "in_trash": True},
        {"id": here, "title": "Written here", "in_trash": False},
    ]
    assert admin.out(ready) == {"stayed": expected}
    assert order(admin.outline()) == [written, renamed, noted, here]
    assert admin.out(ready) == {"stayed": expected}
    # They are there beside what is brought in now, and that was said.
    admin.bring(ready)
    assert len(admin.outline()["body"]) == 4 + 8


def test_what_stayed_is_known_for_as_long_as_it_is_in_the_book(
    admin: Importer, db: Session, ready: int
) -> None:
    def there() -> list[Any]:
        return [(each["id"], each["title"], each["in_trash"]) for each in admin.current()["stayed"]]

    one, two, _ = (each["id"] for each in admin.bring(ready)["pieces"])
    admin.write(one, p("Written since"))
    admin.ask("PATCH", "/items", {"item": item(two), "note": "Ask Ann"})
    assert there() == []  # nothing was taken out, and it is all as it should be
    admin.out(ready)
    assert there() == [(one, "One", False), (two, "Two", False)]
    admin.ask("PATCH", "/items", {"item": item(one), "title": "Mine"})
    admin.ask("POST", "/trash", {"item": item(two)})
    assert there() == [(one, "Mine", False)]
    again = [each["id"] for each in admin.bring(ready)["pieces"]]
    assert admin.bring(ready)["pieces"][0]["id"] == again[0]
    assert there() == [(one, "Mine", False)]
    admin.write(again[1], p("Written too"))
    stayed = [each["id"] for each in admin.out(ready)["stayed"] if not each["in_trash"]]
    assert stayed == [one, again[1]] == [each[0] for each in there()]
    here = admin.add("Written here")
    admin.move(one, piece_id=here)  # its words are in that one now
    assert there() == [(here, "Written here", False), (again[1], "Two", False)]
    for piece_id in (here, again[1]):
        admin.ask("POST", "/trash", {"item": item(piece_id)})
    assert there() == []


def test_what_was_put_back_after_a_second_time_goes_out_too(
    admin: Importer, db: Session, ready: int
) -> None:
    first = [each["id"] for each in admin.bring(ready)["pieces"]]
    admin.out(ready)
    admin.bring(ready)
    admin.ask("POST", "/put-back", {"item": item(first[0])})
    assert admin.out(ready) == {"stayed": []}
    assert order(admin.outline()) == []


def test_a_chapter_that_was_saved_in_the_editor_stays(
    admin: Importer, db: Session, ready: int
) -> None:
    one, *_ = (each["id"] for each in admin.bring(ready)["pieces"])
    path = f"/api/pieces/{one}"
    opened = admin.http.post(f"{path}/editing", json={"device": "", "take": False}).json()
    new = {"type": "doc", "content": [*opened["piece"]["text"]["content"], p("More")]}
    body = {"token": opened["token"], "revision": 1, "text": new}
    assert admin.http.put(f"{path}/text", json=body).status_code == 200
    assert [each["title"] for each in admin.out(ready)["stayed"]] == ["One"]
    assert everything(db)[one].text == new


def test_what_the_answers_say_now_goes_into_a_source_that_nobody_edited(
    admin: Importer, db: Session, ready: int
) -> None:
    barns, weirs, _ = (work["key"] for work in admin.found(ready)["works"])
    admin.confirm(ready, 0)
    admin.bring(ready)
    library = admin.library()
    ids = {title: each.id for title, each in library.items()}
    fields = {"title": "Weirs", "publisher": "By hand"}
    change = {"kind": "book", "fields": fields, "note": "", "always_listed": False, "revision": 1}
    assert admin.http.put(f"/api/sources/{ids['Weirs']}", json=change).status_code == 200
    admin.out(ready)
    note = admin.found(ready)["notes"][0]["id"]
    for title in ("Barns, Corrected", "Barns, Corrected Again"):
        admin.answer(
            ready,
            ("note", note, None),
            ("work", barns, {"kind": "book", "fields": {"title": title}}),
            ("work", weirs, {"kind": "book", "fields": {"title": "Not taken"}}),
        )
        admin.bring(ready)
        admin.out(ready)
        library = admin.library()
        assert {name: each.id for name, each in library.items()} == {
            title: ids["Barns of the North"],
            "Weirs": ids["Weirs"],
        }
        # Nothing cites it any more, so only this keeps it in the bibliography.
        assert library[title].always_listed
        assert library["Weirs"].fields == fields and not library["Weirs"].always_listed


def test_a_source_that_was_removed_after_taking_out_is_put_back(
    admin: Importer, db: Session, ready: int
) -> None:
    admin.bring(ready)
    admin.out(ready)
    source_id = admin.library()["Weirs"].id
    assert admin.http.post(f"/api/sources/{source_id}/remove").status_code == 200
    admin.bring(ready)
    assert admin.library()["Weirs"].removed_at is None


# --- another file


def test_the_next_file_takes_the_answers(
    admin: Importer, db: Session, settings: Settings, ready: int
) -> None:
    key = admin.confirm(ready, 1)
    weirs = admin.found(ready)["works"][1]["key"]
    father = admin.found(ready)["notes"][3]["id"]
    admin.answer(ready, ("note", father, {"as": "words"}), ("work", weirs, {"skip": True}))
    admin.read(settings, word_file(par("Not the book")))  # sent by mistake
    second = admin.read(settings, book_file(NOTES | {1: cited("Quite another note, 45.")}))
    found = admin.found(second)
    ids = [note["id"] for note in found["notes"]]
    given = {(each["kind"], each["item"]): each["value"] for each in found["answers"]}
    place = {"type": "page", "value": "47"}
    assert given == {
        ("note", ids[1]): {"as": "source", "work": key, "locator": place, "suffix": ""},
        ("note", ids[3]): {"as": "words"},
        ("work", weirs): {"skip": True},
    }
    admin.bring(second)
    assert admin.library().keys() == {"Barns of the North"}


def test_the_next_file_after_the_first_was_brought_in(
    admin: Importer, db: Session, settings: Settings, ready: int
) -> None:
    for note in (0, 1, 2):
        admin.confirm(ready, note)
    admin.bring(ready)
    admin.out(ready)
    second = admin.read(settings)
    found = admin.found(second)
    library = admin.library()
    assert {work["source_id"] for work in found["works"]} == {each.id for each in library.values()}
    assert len(found["answers"]) == 3
    one, *_ = admin.bring(second)["pieces"]
    assert admin.library().keys() == library.keys()
    source_id = library["Barns of the North"].id
    assert [note["parts"][0]["source_id"] for note in in_book(db, one["id"])] == [source_id] * 2


SHORT_BOOK = (
    cited("John Smith, _Barns of the North_ (Dunmere: Mill Press, 1950), 45."),
    cited("Ann Roe, _Mills_ (Dunmere: Mill Press, 1961), 9."),
    cited("I heard this from my father."),
    cited("Hob Vance, _Wells_ (Dunmere: Mill Press, 1972), 3."),
)


def short_file(*notes: str, listed: bool = True) -> io.BytesIO:
    """A chapter with these footnotes, and one entry of a bibliography unless it is not listed."""
    line = "".join(run(f" word {number}") + note_ref(number) for number in range(1, len(notes) + 1))
    entry = cited("Smith, John. _Barns of the North_. Dunmere: Mill Press, 1950.").replace(
        "<w:pPr>", '<w:pPr><w:pStyle w:val="BibliographyText"/>'
    )
    body = par("One", "Heading1") + par(line)
    if listed:
        body += par("Bibliography", "PlainTitle") + entry
    return word_file(body, dict(enumerate(notes, 1)))


def test_a_file_with_less_in_it_does_not_lose_the_answers_for_the_whole_one(
    admin: Importer, db: Session, settings: Settings
) -> None:
    barns, _, father, _ = SHORT_BOOK
    first = admin.read(settings, short_file(*SHORT_BOOK))
    for number in (0, 1, 3):
        admin.confirm(first, number)
    admin.answer(first, ("note", admin.found(first)["notes"][2]["id"], {"as": "words"}))
    # One chapter of it, sent by mistake. There an answer is taken back, and another one given.
    part = admin.read(settings, short_file(barns, father))
    notes = [note["id"] for note in admin.found(part)["notes"]]
    assert {each["item"] for each in admin.found(part)["answers"]} == set(notes)
    admin.answer(part, ("note", notes[1], None))
    admin.confirm(part, 0, suffix="for more")
    found = admin.found(admin.read(settings, short_file(*SHORT_BOOK)))
    given = {each["item"]: each["value"] for each in found["answers"]}
    ids = [note["id"] for note in found["notes"]]
    assert given.keys() == {ids[0], ids[1], ids[3]}
    assert given[ids[0]]["suffix"] == "for more"


def test_the_only_answer_that_was_taken_back_does_not_return(
    admin: Importer, db: Session, settings: Settings
) -> None:
    barns = SHORT_BOOK[0]
    admin.confirm(admin.read(settings, short_file(barns)), 0)
    second = admin.read(settings, short_file(barns))
    [answer] = admin.found(second)["answers"]
    admin.answer(second, ("note", answer["item"], None))
    for _ in range(2):  # nor with the file after that
        assert admin.found(admin.read(settings, short_file(barns)))["answers"] == []


def test_a_file_that_could_take_no_answer_does_not_lose_it(
    admin: Importer, db: Session, settings: Settings
) -> None:
    barns, mills, *_ = SHORT_BOOK
    admin.confirm(admin.read(settings, short_file(barns, cited("Ibid."))), 1)
    # The same words, and another source: nothing was taken back here.
    part = admin.read(settings, short_file(mills, cited("Ibid.")))
    assert admin.found(part)["answers"] == []
    found = admin.found(admin.read(settings, short_file(barns, cited("Ibid."))))
    assert [each["item"] for each in found["answers"]] == [found["notes"][1]["id"]]


def test_own_words_that_were_taken_back_do_not_return_where_another_source_is_meant(
    admin: Importer, db: Session, settings: Settings
) -> None:
    barns, mills, *_ = SHORT_BOOK
    first = admin.read(settings, short_file(barns, cited("Ibid.")))
    admin.answer(first, ("note", admin.found(first)["notes"][1]["id"], {"as": "words"}))
    second = admin.read(settings, short_file(mills, cited("Ibid.")))
    [answer] = admin.found(second)["answers"]
    admin.answer(second, ("note", answer["item"], None))
    admin.answer(second, ("note", answer["item"], None))  # twice is once
    assert admin.found(second)["answers"] == []
    third = admin.read(settings, short_file(barns, cited("Ibid.")))
    assert admin.found(third)["answers"] == []
    admin.answer(third, ("note", admin.found(third)["notes"][1]["id"], {"as": "words"}))
    assert len(admin.found(third)["answers"]) == 1  # and it can be given again


def test_a_part_without_the_chosen_source_does_not_lose_the_choice(
    admin: Importer, db: Session, settings: Settings
) -> None:
    barns, mills, *_ = SHORT_BOOK
    whole = (barns, cited("Ibid."), mills)
    first = admin.read(settings, short_file(*whole))
    notes = admin.found(first)["notes"]
    other = notes[2]["proposal"]["work"]
    assert notes[1]["proposal"]["work"] != other
    value = {"as": "source", "work": other, "locator": None, "suffix": ""}
    admin.answer(first, ("note", notes[1]["id"], value))
    part = admin.read(settings, short_file(*whole[:2]))
    assert admin.found(part)["answers"] == []
    [answer] = admin.found(admin.read(settings, short_file(*whole)))["answers"]
    assert answer["value"] == value


def test_the_last_choice_counts_also_where_it_cannot_be_kept(
    admin: Importer, db: Session, settings: Settings
) -> None:
    barns, mills, _, wells = SHORT_BOOK
    first = admin.read(settings, short_file(barns, cited("Ibid.")))
    admin.confirm(first, 1)
    second = admin.read(settings, short_file(barns, cited("Ibid."), wells))
    notes = admin.found(second)["notes"]
    value = {"as": "source", "work": notes[2]["proposal"]["work"], "locator": None, "suffix": ""}
    admin.answer(second, ("note", notes[1]["id"], value))
    third = admin.read(settings, short_file(barns, cited("Ibid."), mills))
    assert admin.found(third)["answers"] == []  # not the one from before it


def test_what_three_files_say_is_never_a_circle(
    admin: Importer, db: Session, settings: Settings
) -> None:
    barns, mills, _, wells = SHORT_BOOK

    def read(*notes: str) -> tuple[int, list[str]]:
        import_id = admin.read(settings, short_file(*notes, listed=False))
        found = admin.found(import_id)
        return import_id, [note["proposal"]["work"] for note in found["notes"]]

    def same(*notes: str) -> None:
        part, (one, other) = read(*notes)
        admin.answer(part, ("work", one, {"same_as": other}))

    # Older than the rest: what would close the circle is left out, and does not fall back to it.
    alone, [key] = read(barns)
    admin.answer(alone, ("work", key, {"kind": "book", "fields": {"title": "Old"}}))
    same(barns, mills)
    same(wells, barns)
    same(mills, wells)
    whole, works = read(barns, mills, wells)
    given = {each["item"]: each["value"] for each in admin.found(whole)["answers"]}
    assert given == {works[1]: {"same_as": works[2]}, works[2]: {"same_as": works[0]}}
    for number in range(3):
        admin.confirm(whole, number)
    admin.bring(whole)
    assert admin.library().keys() == {"Barns of the North"}


def test_what_two_files_say_against_each_other_is_not_carried_over(
    admin: Importer, db: Session, settings: Settings
) -> None:
    first = admin.read(settings, short_file(*SHORT_BOOK))
    key = admin.confirm(first, 0)
    part = admin.read(settings, short_file(SHORT_BOOK[2]))
    admin.answer(part, ("work", key, {"skip": True}))
    given = admin.found(admin.read(settings, short_file(*SHORT_BOOK)))["answers"]
    assert given == [{"kind": "work", "item": key, "value": {"skip": True}}]


def test_an_entry_that_is_in_the_library_stays_in_the_bibliography(
    admin: Importer, db: Session, settings: Settings
) -> None:
    first = admin.read(settings, short_file(*SHORT_BOOK))
    admin.confirm(first, 0)
    admin.bring(first)
    admin.out(first)
    assert not admin.library()["Barns of the North"].always_listed  # a footnote cited it
    second = admin.read(settings, short_file(SHORT_BOOK[2]))
    assert admin.found(second)["works"][0]["source_id"] is not None
    admin.bring(second)
    [barns] = admin.library().values()
    assert barns.always_listed
    # What a person has taken out of the library stays out.
    admin.out(second)
    third = admin.read(settings, short_file(SHORT_BOOK[2]))
    assert admin.http.post(f"/api/sources/{barns.id}/remove").status_code == 200
    admin.bring(third)
    [barns] = admin.library().values()
    assert barns.removed_at is not None


def test_a_source_that_an_earlier_import_changed_was_not_edited_by_a_person(
    admin: Importer, db: Session, settings: Settings
) -> None:
    def corrected(import_id: int, title: str) -> None:
        key = admin.found(import_id)["works"][0]["key"]
        admin.answer(import_id, ("work", key, {"kind": "book", "fields": {"title": title}}))
        admin.bring(import_id)
        admin.out(import_id)

    first = admin.read(settings, short_file(*SHORT_BOOK))
    corrected(first, "Not Yet Right")
    corrected(first, "Still Not Right")
    second = admin.read(settings, short_file(*SHORT_BOOK))
    corrected(second, "Now It Is Right")
    assert admin.library().keys() == {"Now It Is Right"}


def test_an_empty_file(admin: Importer, db: Session, settings: Settings) -> None:
    ready = admin.read(settings, word_file(""))
    assert admin.bring(ready) == {"pieces": []}
    assert admin.current()["state"] == "brought_in"
    assert admin.out(ready) == {"stayed": []}
    assert everything(db) == {} and live_steps(db) == []


def test_a_chapter_without_words(admin: Importer, db: Session, settings: Settings) -> None:
    ready = admin.read(settings, word_file(par("One", "Heading1")))
    [made] = admin.bring(ready)["pieces"]
    assert everything(db)[made["id"]].text == EMPTY
    admin.undo()
    assert [each["id"] for each in admin.outline()["trash"]] == [made["id"]]
