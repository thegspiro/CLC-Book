"""The marks for the index in a Word file, which become records and tags, through HTTP."""

import gzip
import hashlib
import io
import json
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from clcbook.app import create_app
from clcbook.config import Settings
from clcbook.models import Import, PieceVersion, Role, Subject
from clcbook.transfer import files
from clcbook.writing.document import Doc, plain_text, tags, textblocks, without_private
from tests.integration.test_bring_in import Importer
from tests.integration.test_mentions import opened, record, refined
from tests.integration.test_outline import Json, Writer, everything, live_steps, split, written
from tests.unit.test_document import p
from tests.word_files import field, index, note_ref, par, run, word_file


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


@pytest.fixture
def admin(app: FastAPI, db: Session) -> Importer:
    return Importer(app, db, Role.ADMIN)


SEE = field(' XE "Tom" \\t "See Avery, Thomas" ')
PIANO = "The piano came by sled over the lake, and nobody could say afterwards how "
WINTER = "The second winter was longer than the first, and the river froze to the mill."


def book_file(more: str = "") -> io.BytesIO:
    """Two chapters, the first with two sections, and six names."""
    body = (
        par(run("The hall") + index("Hill Street Hall"), "Heading1")
        + par(run("Thomas Avery") + index("Avery, Thomas") + run(" was born by the river."))
        + par("The piano", "SectionHead")
        + par(run(PIANO) + run("Tom", "<w:b/>") + index("Avery, Thomas:music") + run(" did it."))
        + par("The winter", "SectionHead")
        + par(run(WINTER) + index("winters") + SEE)
        + par("The mill", "Heading1")
        + par(run("Ruth Avery") + index("Avery, Ruth") + run(" kept it") + note_ref(1) + run("."))
        + par(index("Mill, the") + run("It burned."))
        + more
    )
    return word_file(body, {1: par(run("So said Ann Roe") + index("Roe, Ann") + run(" later."))})


@pytest.fixture
def ready(admin: Importer, settings: Settings) -> int:
    return admin.read(settings, book_file())


@pytest.fixture
def pieces(admin: Importer, ready: int) -> list[int]:
    return [each["id"] for each in admin.bring(ready)["pieces"]]


def marks(admin: Importer, import_id: int) -> dict[str, Json]:
    found = admin.call("GET", f"/{import_id}/index-marks")
    return {each["name"]: each for each in found["names"]}


def new(name: str, called: str | None = None, **more: Any) -> Json:
    """A new person for it."""
    key = "".join(char for char in name.lower() if char.isalpha()).ljust(12, "0")[:12]
    content: Json = {"kind": "person", "thing": None, "others": [], "note": ""}
    seen = more.pop("seen", [])
    made = content | {"key": key, "name": called or name} | more
    return {"name": name, "new": made, "seen": seen}


def take(admin: Importer, import_id: int, *names: Json, status: int = 200) -> Any:
    body = {"names": list(names)}
    return admin.call("POST", f"/{import_id}/index-marks", status, json=body)


def tagged(db: Session, piece_id: int) -> list[tuple[int, str, str]]:
    return [(one.subject_id, one.excerpt, one.sub) for one in tags(written(db, piece_id))]


def said(places: list[Json]) -> list[tuple[Any, ...]]:
    return [(one["piece"] and one["piece"]["id"], one["words"], one["why"]) for one in places]


def lines_of(doc: Doc) -> list[str]:
    return [
        plain_text(line.get("content", []), " ")
        for block in doc["content"]
        for line in textblocks(block)
    ]


def test_who_may(app: FastAPI, db: Session, ready: int, pieces: list[int]) -> None:
    for role in (Role.CONTRIBUTOR, Role.REVIEWER):
        who = Importer(app, db, role)
        refused = {"error": "not_allowed"}
        assert who.call("GET", "/in-the-book", 403) == refused
        assert who.call("GET", f"/{ready}/index-marks", 403) == refused
        assert take(who, ready, new("Avery, Thomas"), status=403) == refused


def test_what_was_marked_and_where_it_is(
    admin: Importer, db: Session, ready: int, pieces: list[int]
) -> None:
    hall = pieces[0]
    found = marks(admin, ready)
    assert list(found) == [
        *("Avery, Ruth", "Avery, Thomas", "Hill Street Hall", "Mill, the", "Roe, Ann", "winters")
    ]
    thomas = found["Avery, Thomas"]
    assert said(thomas["places"]) == [(hall, "Thomas Avery", None), (hall, "Tom", None)]
    assert [one["sub"] for one in thomas["places"]] == ["", "music"]
    assert (thomas["sees"], thomas["subject_ids"]) == (["Tom"], [])
    first = thomas["places"][0]
    assert first["piece"] == {"id": hall, "title": "The hall", "chapter": 1}
    assert (first["start"], first["end"], first["block"], first["after"]) == (
        *(0, 12, 0),
        " was born by the river.",
    )
    # It cannot be on the title, and at the beginning of a line there is nothing before it.
    assert said(found["Hill Street Hall"]["places"]) == [(None, "", "title")]
    assert said(found["Mill, the"]["places"]) == [(None, "", "start")]
    assert found["Mill, the"]["places"][0]["was_in"] == "The mill"
    [note] = found["Roe, Ann"]["places"]
    assert (note["where"], note["words"], note["block"]) == ("footnote", "Ann Roe", None)
    assert said(found["winters"]["places"]) == [(hall, "mill", None)]


def test_a_name_becomes_a_record_with_its_tags_and_one_undo_takes_these_off(
    admin: Importer, db: Session, ready: int, pieces: list[int]
) -> None:
    hall, mill = pieces
    before = [written(db, each) for each in pieces]
    steps = len(live_steps(db))
    ruth = record(db, "Ruth Avery")
    assert marks(admin, ready)["Avery, Ruth"]["subject_ids"] == [ruth]
    done = take(
        admin,
        ready,
        new("Avery, Thomas"),
        {"name": "Avery, Ruth", "subject_id": ruth},
        new("Roe, Ann"),
    )
    assert {name: done[name] for name in ("records", "pointers", "tags", "full")} == {
        **{"records": 2, "pointers": 1, "tags": 4, "full": 0},
    }
    assert done["outline"]["can_undo"]["code"] == "tag"
    db.rollback()
    thomas = db.scalars(select(Subject).where(Subject.name == "Avery, Thomas")).one()
    ann = db.scalars(select(Subject).where(Subject.name == "Roe, Ann")).one()
    assert thomas.others == [{"name": "Tom", "points": True}]
    assert tagged(db, hall) == [(thomas.id, "Thomas Avery", ""), (thomas.id, "Tom", "music")]
    assert tagged(db, mill) == [(ruth, "Ruth Avery", ""), (ann.id, "Ann Roe", "")]
    after = [written(db, each) for each in pieces]
    assert list(map(without_private, after)) == list(map(without_private, before))
    assert len(live_steps(db)) == steps + 1
    assert db.scalar(select(func.count()).select_from(PieceVersion)) == 2

    # Once more makes nothing more, also with the key of a try whose answer was lost.
    again = marks(admin, ready)["Avery, Thomas"]
    assert again["subject_ids"] == [thomas.id] and again["is_sure"]
    assert [one["tagged"] for one in again["places"]] == [[thomas.id]] * 2
    for one in (new("Avery, Thomas"), {"name": "Avery, Thomas", "subject_id": thomas.id}):
        done = take(admin, ready, one)
        assert (done["records"], done["pointers"], done["tags"]) == (0, 0, 0)
    assert len(live_steps(db)) == steps + 1

    admin.undo()
    assert [written(db, each) for each in pieces] == before
    assert db.scalar(select(func.count()).select_from(Subject)) == 3
    assert marks(admin, ready)["Avery, Thomas"]["places"][0]["tagged"] == []


def test_undo_after_somebody_wrote_on(
    admin: Importer, db: Session, ready: int, pieces: list[int]
) -> None:
    take(admin, ready, new("Avery, Thomas"))
    now = written(db, pieces[0])
    admin.write(pieces[0], *now["content"], p("And so on."))
    admin.undo()
    assert tagged(db, pieces[0]) == []
    assert lines_of(written(db, pieces[0]))[-1] == "And so on."


def test_a_tag_that_somebody_changed_or_moved_since(
    admin: Importer, db: Session, ready: int, pieces: list[int]
) -> None:
    hall, mill = pieces
    before = [written(db, each) for each in pieces]
    take(admin, ready, new("Avery, Thomas"), new("Avery, Ruth"))
    changed = refined(written(db, hall), sub="childhood")
    admin.write(hall, *changed["content"][:2])
    admin.write(mill, *written(db, mill)["content"], *changed["content"][2:])
    assert [words for _, words, _ in tagged(db, mill)] == ["Ruth Avery", "Tom"]
    assert admin.undo()["tags_left"] == 1
    assert [each[1:] for each in tagged(db, hall)] == [("Thomas Avery", "childhood")]
    assert written(db, mill)["content"] == before[1]["content"] + before[0]["content"][2:]


def test_what_somebody_else_is_writing_in(
    app: FastAPI, admin: Importer, db: Session, ready: int, pieces: list[int]
) -> None:
    hall, _ = pieces
    opened(Writer(app, db, Role.CONTRIBUTOR), hall)
    found = admin.call("GET", f"/{ready}/index-marks")
    assert found["open"] == [{"id": hall, "title": "The hall", "chapter": 1, "mine": False}]
    refused = {"error": "still_writing", "piece_id": hall}
    assert take(admin, ready, new("Avery, Thomas"), status=409) == refused
    # Nothing of it was done.
    assert db.scalar(select(func.count()).select_from(Subject)) == 0
    assert tagged(db, hall) == []


def test_a_record_with_another_name_now_is_offered_and_not_sure(
    admin: Importer, db: Session, ready: int, pieces: list[int]
) -> None:
    take(admin, ready, new("Avery, Thomas", "Avery, T. B."))
    found = marks(admin, ready)["Avery, Thomas"]
    subject_id = found["places"][0]["tagged"][0]
    assert (found["subject_ids"], found["is_sure"]) == ([subject_id], False)
    # Merged into another, its tags are for that one.
    other = record(db, "Avery the Elder")
    db.get_one(Subject, subject_id).merged_into = other
    db.commit()
    found = marks(admin, ready)["Avery, Thomas"]
    assert found["subject_ids"] == [other] == found["places"][0]["tagged"]
    assert take(admin, ready, {"name": "Avery, Thomas", "subject_id": subject_id})["tags"] == 0


def test_only_the_capitals_are_others(
    admin: Importer, db: Session, ready: int, pieces: list[int]
) -> None:
    one = record(db, "Winters", kind="thing", thing="subject")
    found = marks(admin, ready)["winters"]
    assert (found["subject_ids"], found["is_sure"]) == ([one], False)


def test_what_is_refused(admin: Importer, db: Session, ready: int) -> None:
    assert admin.call("GET", f"/{ready}/index-marks", 409) == {"error": "not_brought_in"}
    assert take(admin, ready, new("Avery, Thomas"), status=409) == {"error": "not_brought_in"}
    assert admin.call("GET", "/in-the-book") == {"imports": []}
    admin.bring(ready)
    file = {"id": ready, "file_name": "made-up.docx"}
    assert admin.call("GET", "/in-the-book") == {"imports": [file]}
    admin.call("GET", f"/{ready + 1}/index-marks", 404)
    take(admin, ready + 1, new("Avery, Thomas"), status=404)
    thomas = new("Avery, Thomas")
    for bad in (
        {"name": "Avery, Thomas"},
        thomas | {"subject_id": 1},
        new("Avery, Thomas", kind="nobody"),
        new("Avery, Thomas", "x" * 301),
    ):
        take(admin, ready, bad, status=422)
    take(admin, ready, thomas, thomas, status=422)
    take(admin, ready, status=422)
    # All or nothing: the first of the two would have been possible.
    assert take(admin, ready, thomas, new("Nobody"), status=409) == {"error": "not_possible"}
    gone = record(db, "Gone")
    admin.http.post(f"/api/subjects/{gone}/remove")
    one = {"name": "Avery, Ruth", "subject_id": gone}
    assert take(admin, ready, thomas, one, status=409) == {"error": "subject_removed"}
    # Somebody has added the same person since the list was read.
    record(db, "Thomas Avery")
    assert take(admin, ready, thomas, status=409) == {"error": "changed_since"}
    db.rollback()
    names = db.scalars(select(Subject.name).order_by(Subject.id)).all()
    assert names == ["Gone", "Thomas Avery"]
    assert not any(tags(written(db, each)) for each in everything(db))
    # But it can be another one of that name.
    known = marks(admin, ready)["Avery, Thomas"]["subject_ids"]
    assert take(admin, ready, new("Avery, Thomas", seen=known))["records"] == 1


def brought(admin: Importer, settings: Settings, more: str) -> tuple[int, int]:
    """The book with more in its last chapter: the import, and that chapter."""
    ready = admin.read(settings, book_file(more))
    return ready, admin.bring(ready)["pieces"][1]["id"]


def test_a_tag_on_the_same_word_tells_nothing_of_another_name(
    admin: Importer, db: Session, settings: Settings
) -> None:
    more = par(run("They sent for Avery") + index("Avery, Thomas") + index("ordination")) + par(
        run("It was in June") + index("ordination")
    )
    ready, mill = brought(admin, settings, more)
    take(admin, ready, new("Avery, Thomas"))
    [thomas] = marks(admin, ready)["Avery, Thomas"]["subject_ids"]
    found = marks(admin, ready)["ordination"]
    # He is another name in the file, so he is not even offered.
    assert (found["subject_ids"], found["is_sure"], found["kin"]) == ([], False, [])
    take(admin, ready, new("ordination", kind="thing", thing="subject"))
    assert [words for one, words, _ in tagged(db, mill) if one != thomas] == ["Avery", "June"]


def test_each_of_two_with_one_last_name_gets_the_own_name(
    admin: Importer, db: Session, settings: Settings
) -> None:
    more = par(
        run("So Thomas Avery and Ruth Avery")
        + index("Avery, Thomas")
        + index("Avery, Ruth")
        + index("Avery, Ann")
        + run(" came.")
    ) + par(run("Then came Cy Poe") + index("Poe, Dan"))
    ready, mill = brought(admin, settings, more)
    found = marks(admin, ready)
    assert said(found["Avery, Thomas"]["places"])[-1] == (mill, "Thomas Avery", None)
    assert said(found["Avery, Ruth"]["places"])[-1] == (mill, "Ruth Avery", None)
    # Only a part of the name of another is left for her. The place is still told.
    assert said(found["Avery, Ann"]["places"]) == [(mill, "Avery", "other")]
    assert said(found["Poe, Dan"]["places"]) == [(mill, "Poe", None)]
    record(db, "Poe, Cy")
    assert said(marks(admin, ready)["Poe, Dan"]["places"]) == [(mill, "Poe", "other")]
    assert take(admin, ready, new("Avery, Ann"), new("Poe, Dan"))["tags"] == 0


def test_what_also_leads_to_another_is_no_other_name_of_it(
    admin: Importer, db: Session, settings: Settings
) -> None:
    also = field(' XE "winters" \\t "See also Avery, Thomas" ')
    ready, _ = brought(admin, settings, par(run("Cold.") + also))
    found = marks(admin, ready)
    assert found["winters"]["also"] == ["Avery, Thomas"]
    assert found["Avery, Thomas"]["sees"] == ["Tom"]


def test_a_passage_is_not_tagged_by_itself(
    admin: Importer, db: Session, settings: Settings
) -> None:
    flood = field(' XE "flood, the" \\r "_Index1" ')
    more = par(run("The water") + flood + run(" rose for nine days.")) + par(
        flood + run("It fell.")
    )
    ready, mill = brought(admin, settings, more)
    [one, other] = marks(admin, ready)["flood, the"]["places"]
    assert said([one, other]) == [(mill, "water", "passage"), (mill, "It", "passage")]
    assert take(admin, ready, new("flood, the", kind="thing", thing="event"))["tags"] == 0


def test_a_tag_on_the_word_before_the_mark_is_told(admin: Importer, ready: int) -> None:
    admin.bring(ready)
    found = marks(admin, ready)
    assert [one["by_word"] for one in found["Avery, Thomas"]["places"]] == [False, True]


def test_others_with_the_same_last_name(admin: Importer, db: Session, ready: int) -> None:
    admin.bring(ready)
    full = record(db, "Avery, Thomas B.")
    record(db, "Avery Hall", kind="place")
    found = marks(admin, ready)
    assert (found["Avery, Thomas"]["subject_ids"], found["Avery, Thomas"]["kin"]) == ([], [full])
    assert found["Roe, Ann"]["kin"] == []
    exact = record(db, "Avery, Thomas")
    found = marks(admin, ready)
    assert (found["Avery, Thomas"]["subject_ids"], found["Avery, Thomas"]["kin"]) == (
        *([exact], [full]),
    )
    assert take(admin, ready, {"name": "Avery, Thomas", "subject_id": full})["tags"] == 2


def test_single_places_can_be_left_out(
    admin: Importer, db: Session, ready: int, pieces: list[int]
) -> None:
    thomas = record(db, "Avery, Thomas")
    first, second = marks(admin, ready)["Avery, Thomas"]["places"]
    choice = {"name": "Avery, Thomas", "subject_id": thomas}
    assert take(admin, ready, choice | {"without": [first["number"]]})["tags"] == 1
    assert tagged(db, pieces[0]) == [(thomas, "Tom", "music")]
    # A tag of the same record that says something else is told apart from none.
    admin.write(pieces[0], *refined(written(db, pieces[0]), sub="songs")["content"])
    first, second = marks(admin, ready)["Avery, Thomas"]["places"]
    assert (first["differs"], second["differs"], second["tagged"]) == ([], [thomas], [])


def test_two_names_for_one_record_tag_no_words_twice(
    admin: Importer, db: Session, settings: Settings
) -> None:
    more = par(run("So Thomas Avery") + index("Avery, Thomas") + index("Avery") + run(" came."))
    ready, mill = brought(admin, settings, more)
    thomas = record(db, "Avery")
    chosen = [{"name": name, "subject_id": thomas} for name in ("Avery", "Avery, Thomas")]
    take(admin, ready, *chosen)
    assert len([words for _, words, _ in tagged(db, mill) if "Avery" in words]) == 1


def test_a_pointer_that_does_not_fit_is_told(
    admin: Importer, db: Session, ready: int, pieces: list[int]
) -> None:
    thomas = record(db, "Avery, Thomas")
    db.get_one(Subject, thomas).others = [{"name": f"n{n}", "points": True} for n in range(50)]
    db.commit()
    done = take(admin, ready, {"name": "Avery, Thomas", "subject_id": thomas})
    assert (done["pointers"], done["unpointed"], done["tags"]) == (0, 1, 2)


def aged(db: Session, import_id: int) -> bytes:
    """As if it was read before passages were told apart."""
    held = db.get_one(Import, import_id)
    whole = json.loads(gzip.decompress(held.found or b""))
    for piece in whole["book"]["pieces"]:
        for mark in piece["index_marks"]:
            del mark["also"], mark["is_passage"]
    held.found = gzip.compress(json.dumps(whole).encode())
    db.commit()
    return held.found


def test_an_import_from_before_is_read_again_for_its_passages(
    admin: Importer, db: Session, settings: Settings
) -> None:
    more = par(run("The water") + field(' XE "flood" \\r "_a" ') + run(" rose for nine days."))
    ready, _ = brought(admin, settings, more)
    stored = aged(db, ready)
    found = admin.call("GET", f"/{ready}/index-marks")
    assert found["tells_passages"] is False
    assert marks(admin, ready)["flood"]["places"][0]["why"] is None
    file = book_file(more)
    held = db.get_one(Import, ready)
    held.sha256 = hashlib.sha256(file.getvalue()).digest()
    path = files.path_of(settings.data_dir, held.sha256)
    path.parent.mkdir(exist_ok=True)
    path.write_bytes(file.getvalue())
    db.commit()
    assert admin.call("GET", f"/{ready}/index-marks")["tells_passages"] is True
    assert marks(admin, ready)["flood"]["places"][0]["why"] == "passage"
    assert take(admin, ready, new("flood", kind="thing", thing="event"))["tags"] == 0
    # What is stored stays as it was.
    db.rollback()
    assert db.scalar(select(Import.found).where(Import.id == ready)) == stored


# --- the outline has changed since


def places_of(admin: Importer, import_id: int, name: str = "Avery, Thomas") -> list[Any]:
    return said(marks(admin, import_id)[name]["places"])


def heading(db: Session, piece_id: int, words: str) -> str:
    found: str = next(
        block["attrs"]["id"]
        for block in written(db, piece_id)["content"]
        if block["type"] == "heading" and plain_text(block["content"], " ") == words
    )
    return found


def test_a_chapter_that_was_split_moved_combined_and_trashed(
    admin: Importer, db: Session, ready: int, pieces: list[int]
) -> None:
    hall, mill = pieces
    split(admin, hall, heading(db, hall, "The piano"))
    made = max(everything(db))
    assert places_of(admin, ready) == [(hall, "Thomas Avery", None), (made, "Tom", None)]
    assert places_of(admin, ready, "winters") == [(made, "mill", None)]
    # A section goes into the other chapter, and that is joined to the first.
    admin.move(made, heading(db, made, "The winter"), piece_id=mill)
    assert places_of(admin, ready, "winters") == [(mill, "mill", None)]
    admin.ask("POST", "/reshape", {"item": {"piece_id": made}, "combine_with_previous": True})
    admin.ask("POST", "/reshape", {"item": {"piece_id": mill}, "combine_with_previous": True})
    assert places_of(admin, ready) == [(hall, "Thomas Avery", None), (hall, "Tom", None)]
    assert places_of(admin, ready, "winters") == [(hall, "mill", None)]
    take(admin, ready, new("Avery, Thomas"), new("winters", kind="thing", thing="subject"))
    assert [words for _, words, _ in tagged(db, hall)] == ["Thomas Avery", "Tom", "mill"]
    # In the trash it gets no tag, and what was deleted for good is said to be gone.
    admin.ask("POST", "/trash", {"item": {"piece_id": hall}})
    assert places_of(admin, ready) == [(None, "Thomas Avery", "trash"), (None, "Tom", "trash")]
    assert take(admin, ready, new("Avery, Ruth"))["tags"] == 0
    admin.ask("DELETE", f"/trash/{hall}")
    assert places_of(admin, ready) == [(None, "Thomas Avery", "gone"), (None, "Tom", "gone")]


def test_lines_that_were_written_in_or_deleted(
    admin: Importer, db: Session, ready: int, pieces: list[int]
) -> None:
    hall = pieces[0]
    _, piano, tom, winter, cold = written(db, hall)["content"]
    longer = tom | {"content": [*p("Listen. ")["content"], *tom["content"]]}
    admin.write(hall, p("New."), piano, longer, winter, cold)
    assert places_of(admin, ready) == [(None, "Thomas Avery", "gone"), (hall, "Tom", None)]
    take(admin, ready, new("Avery, Thomas"))
    assert [words for _, words, _ in tagged(db, hall)] == ["Tom"]


def test_taken_out_after_somebody_wrote_in_it_and_in_again(
    admin: Importer, db: Session, ready: int, pieces: list[int]
) -> None:
    hall = pieces[0]
    admin.write(hall, *written(db, hall)["content"], p("Mine."))
    admin.out(ready)
    # What stayed is still to be had.
    assert admin.call("GET", "/in-the-book")["imports"] != []
    assert places_of(admin, ready) == [(hall, "Thomas Avery", None), (hall, "Tom", None)]
    assert places_of(admin, ready, "Avery, Ruth") == [(None, "Ruth Avery", "trash")]
    again, other = (each["id"] for each in admin.bring(ready)["pieces"])
    assert places_of(admin, ready) == [(again, "Thomas Avery", None), (again, "Tom", None)]
    # Without the new one it is the one that was written in.
    admin.ask("POST", "/trash", {"item": {"piece_id": again}})
    assert places_of(admin, ready) == [(hall, "Thomas Avery", None), (hall, "Tom", None)]
    assert places_of(admin, ready, "Avery, Ruth") == [(other, "Ruth Avery", None)]


def test_all_of_it_taken_out(admin: Importer, db: Session, ready: int, pieces: list[int]) -> None:
    admin.out(ready)
    assert admin.call("GET", "/in-the-book") == {"imports": []}
    assert places_of(admin, ready) == [(None, "Thomas Avery", "trash"), (None, "Tom", "trash")]


def test_two_imports_of_the_same_file(
    admin: Importer, db: Session, settings: Settings, ready: int, pieces: list[int]
) -> None:
    other = admin.read(settings, book_file())
    hall, _ = (each["id"] for each in admin.bring(other)["pieces"])
    imports = admin.call("GET", "/in-the-book")["imports"]
    assert [each["id"] for each in imports] == [other, ready]
    assert places_of(admin, ready)[1] == (pieces[0], "Tom", None)
    assert places_of(admin, other)[1] == (hall, "Tom", None)
    # The line that the first has lost is not looked for in the second, nor in what was split
    # off from that.
    whole = written(db, pieces[0])["content"]
    admin.write(pieces[0], whole[0])
    assert places_of(admin, ready)[1] == (None, "Tom", "gone")
    split(admin, hall, heading(db, hall, "The piano"))
    assert places_of(admin, ready)[1] == (None, "Tom", "gone")
    # Of which of the two that is a part, nobody can tell until the first has its own again.
    assert places_of(admin, other)[1] == (None, "Tom", "gone")
    admin.write(pieces[0], *whole)
    assert places_of(admin, other)[1] == (max(everything(db)), "Tom", None)
    take(admin, ready, new("Avery, Thomas"))
    assert tagged(db, hall) == []
    thomas = marks(admin, other)["Avery, Thomas"]
    assert len(thomas["subject_ids"]) == 1
    take(admin, other, {"name": "Avery, Thomas", "subject_id": thomas["subject_ids"][0]})
    assert [words for _, words, _ in tagged(db, hall)] == ["Thomas Avery"]
    assert db.scalar(select(func.count()).select_from(Subject)) == 1


def test_a_place_with_as_many_tags_as_it_can_have(
    admin: Importer, db: Session, settings: Settings
) -> None:
    same = "".join(index(f"Name {number}") for number in range(22))
    ready = admin.read(settings, book_file(par(run("They sang") + same + run("."))))
    _, mill = (each["id"] for each in admin.bring(ready)["pieces"])
    done = take(admin, ready, *(new(f"Name {n}", key=f"{n:012d}") for n in range(22)))
    assert (done["tags"], done["full"], done["records"]) == (20, 2, 22)
    assert len(tagged(db, mill)) == 20
    assert take(admin, ready, new("Avery, Ruth"))["tags"] == 1


def test_a_book_with_many_marks_is_quick(admin: Importer, db: Session, settings: Settings) -> None:
    lines = "".join(
        par(run(f"{PIANO} in week {n} Ann {n} Roe") + index(f"Roe, Ann {n % 400}") + run(" came."))
        for n in range(2000)
    )
    ready = admin.read(settings, book_file(lines))
    admin.bring(ready)
    started = time.perf_counter()
    found = marks(admin, ready)
    assert len(found) > 400
    read = time.perf_counter() - started
    chosen = [new(f"Roe, Ann {n}", key=f"{n:012d}") for n in range(400)]
    assert take(admin, ready, *chosen)["tags"] == 2000
    wrote = time.perf_counter() - started - read
    assert read < 3 and wrote < 6, (read, wrote)
    assert len(live_steps(db)) == 2
