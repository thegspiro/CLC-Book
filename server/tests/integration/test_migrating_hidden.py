"""Migration 0003, on books that the server at 0002 wrote, and on some that it should not have."""

import json
import os
import random
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import Engine, event, text
from sqlalchemy.orm import Session

from clcbook.app import create_app
from clcbook.config import Settings
from clcbook.models import Role
from tests.integration.book_0002 import STORED, TABLES, dump, load, same, snapshot
from tests.integration.conftest import Alembic
from tests.integration.test_hidden import places, strays
from tests.integration.test_outline import check_all, everything, hidden
from tests.integration.test_texts import Author
from tests.unit.test_document import C, p

Json = dict[str, Any]
Enter = Callable[[Json], Author]
BOOKS: dict[str, Json] = json.loads(Path(os.environ.get("BOOKS", STORED)).read_text())


@pytest.fixture
def old(alembic: Alembic, engine: Engine) -> Iterator[Session]:
    alembic.upgrade("0002")
    with Session(engine) as db:
        yield db


@pytest.fixture
def enter(old: Session, alembic: Alembic, settings: Settings) -> Iterator[Enter]:
    """Puts the rows in, migrates, and signs someone in."""
    apps = []

    def entering(rows: Json) -> Author:
        load(old, rows)
        alembic.upgrade("head")
        apps.append(create_app(settings))
        return Author(apps[-1], old, Role.ADMIN)

    yield entering
    for app in apps:
        app.state.engine.dispose()


def listed(author: Author) -> list[int]:
    """The ids of all versions that someone can find, however often."""
    return sorted(
        version["id"]
        for key, piece in everything(author.db).items()
        if piece.text and not hidden(piece)
        for version in author.versions(key)
    )


def undo_everything(author: Author, before: Json) -> None:
    kept = [row["id"] for row in dump(author.db)["piece_versions"]]
    while author.outline()["can_undo"]:
        step = author.newest_step()
        answer = author.http.post("/api/outline/undo", json={"step_id": step})
        if str(step) not in before:  # it was written in since, or something is gone for good
            assert answer.status_code in (200, 409), answer.text
            if answer.status_code == 409:
                break
        else:
            assert answer.status_code == 200, answer.text
            assert same(before[str(step)], snapshot(author.db))
        check_all(author.db)
    # Only what the outline kept of a piece that is no more can be gone.
    pieces = everything(author.db)
    rows = dump(author.db)["piece_versions"]
    assert listed(author) == [row["id"] for row in rows]
    gone = set(kept) - {row["id"] for row in rows}
    assert not any(row["piece_id"] not in pieces for row in rows) and len(gone) < len(kept)


@pytest.mark.parametrize("name", BOOKS)
def test_every_version_is_there_and_every_step_can_be_undone(name: str, enter: Enter) -> None:
    rows, before = BOOKS[name]["rows"], BOOKS[name]["before"]
    author = enter(rows)
    check_all(author.db)
    now = dump(author.db)
    assert now["piece_versions"] == rows["piece_versions"]
    assert listed(author) == [row["id"] for row in rows["piece_versions"]]
    for old_row, row in zip(rows["pieces"], now["pieces"], strict=True):
        may_change = {"came_from"}
        if row["came_from"] is None and "joined" in (old_row["came_from"] or ""):
            assert row["place"] == "loose"  # it hung on nothing
            may_change |= {"place", "position"}
        assert {name for name in row if row[name] != old_row[name]} <= may_change
    undo_everything(author, before)


@pytest.mark.parametrize("name", BOOKS)
def test_drafts_go_with_their_words_when_undoing_goes_by_ids(name: str, enter: Enter) -> None:
    """Something is written in every section before some of the steps are undone."""
    rng = random.Random(name)
    author = enter(BOOKS[name]["rows"])
    while author.outline()["can_undo"]:
        if rng.random() < 0.5:
            for key, piece in everything(author.db).items():
                if piece.text and piece.place != "trash":
                    blocks = piece.text["content"]
                    more = [[b, p("more")] if b["type"] == "heading" else [b] for b in blocks]
                    author.write(key, *(block for some in more for block in some))
        old, step = places(author.db), author.newest_step()
        find = text("SELECT `undo`->'$.pieces' FROM outline_steps WHERE id = :id")
        changes = json.loads(author.db.scalar(find, {"id": step}) or "{}")
        origins = {int(key): change["before"].get("came_from") for key, change in changes.items()}
        before = {k: (o["joined"], o["heading"]) for k, o in origins.items() if o and "joined" in o}
        answer = author.http.post("/api/outline/undo", json={"step_id": step})
        assert answer.status_code in (200, 409), answer.text
        check_all(author.db)
        assert listed(author) == [row["id"] for row in dump(author.db)["piece_versions"]]
        assert strays(old, places(author.db), before) == []
        if answer.status_code == 409:
            break


@pytest.mark.parametrize("name", BOOKS)
def test_again_and_back(name: str, old: Session, alembic: Alembic) -> None:
    """A second run changes nothing, and neither do the way back and up again. 0002 finds the
    `head` of each step as it was."""
    rows = BOOKS[name]["rows"]
    load(old, rows)
    alembic.upgrade("0003")
    once = dump(old)
    old.execute(text("UPDATE alembic_version SET version_num = '0002'"))
    old.commit()
    alembic.upgrade("0003")
    assert dump(old) == once
    old.rollback()  # the way back drops tables, which waits for whoever has read `users`
    alembic.downgrade("0002")
    assert dump(old) == once
    heads = [json.loads(step["undo"]).get("head", "none") for step in rows["outline_steps"]]
    kept = [json.loads(step["undo"]).get("head", "none") for step in once["outline_steps"]]
    assert kept == heads
    old.rollback()
    alembic.upgrade("0003")
    assert dump(old) == once


def test_the_draft_of_a_split_of_a_split_is_found_again(enter: Enter) -> None:
    rows = BOOKS["a_split_of_a_split"]["rows"]
    (draft,) = [row for row in rows["piece_versions"] if row["reason"] == "unsent"]
    (lost,) = [row for row in rows["pieces"] if row["id"] == draft["piece_id"]]
    one = rows["pieces"][0]["id"]
    assert json.loads(lost["came_from"])["joined"] not in {row["id"] for row in rows["pieces"]}
    author = enter(rows)
    assert draft["id"] in [version["id"] for version in author.versions(one)]
    assert everything(author.db)[lost["id"]].came_from == {"joined": one, "heading": C}


def test_the_draft_of_a_moved_section_goes_back_with_it(enter: Enter) -> None:
    rows = BOOKS["a_move_not_undone"]["rows"]
    (draft,) = [row["id"] for row in rows["piece_versions"] if row["reason"] == "unsent"]
    author = enter(rows)
    author.undo()
    assert draft in [version["id"] for version in author.versions(rows["pieces"][0]["id"])]


def test_the_draft_of_an_added_section_goes_to_the_trash_with_it(enter: Enter) -> None:
    """It was put back at the chapter, and went for good with that."""
    rows = BOOKS["a_section_added_and_cut"]["rows"]
    (draft,) = [row["id"] for row in rows["piece_versions"] if row["reason"] == "unsent"]
    one = rows["pieces"][0]["id"]
    author = enter(rows)
    author.write(one, *(everything(author.db)[one].text or {})["content"], p("written since"))
    (trashed,) = author.undo()["trash"]
    assert draft in [version["id"] for version in author.versions(trashed["id"])]
    author.ask("POST", "/trash", {"item": {"piece_id": one}})
    author.ask("DELETE", f"/trash/{one}")
    assert draft in [version["id"] for version in author.versions(trashed["id"])]


def test_steps_of_the_new_server_go_back_too(enter: Enter, alembic: Alembic) -> None:
    """They get the `head` that 0002 reads."""
    author = enter(BOOKS["chains"]["rows"])
    entry = next(e for e in author.outline()["body"] if e.get("sections"))
    section = entry["sections"][-1]["id"]
    what = {"item": {"piece_id": entry["id"], "heading_id": section}}
    author.ask("POST", "/reshape", {**what, "into": "loose"})
    author.ask("PATCH", "/items", {"item": {"piece_id": entry["id"]}, "title": "New"})
    author.db.rollback()
    alembic.downgrade("0002")
    *_, cut, renamed = [json.loads(row["undo"]) for row in dump(author.db)["outline_steps"]]
    assert (cut["head"], renamed["head"]) == (section, None)
    assert cut["went"][0][:2] == [entry["id"], section]


# --- what no server should have written


def edited(rows: Json, **came_from: Json) -> Json:
    """With another came_from for some pieces: id_3={...}."""
    changed = json.loads(json.dumps(rows))
    for row in changed["pieces"]:
        if (new := came_from.get(f"id_{row['id']}")) is not None:
            row |= {"came_from": json.dumps(new), "place": "trash", "part_id": None}
    return changed  # type: ignore[no-any-return]


@pytest.mark.parametrize(
    "circle",
    [
        {"id_3": {"joined": 3, "heading": None}},
        {"id_2": {"joined": 3, "heading": None}, "id_3": {"joined": 2, "heading": "no" * 6}},
        {"id_2": {"joined": 3, "heading": None}, "id_3": {"joined": 999, "heading": None}},
        {"id_3": {"joined": 999}},
        {"id_3": {"joined": "2", "heading": None}},
        {"id_3": {"joined": None}},
        {"id_3": {"joined": [2], "heading": 5}},
    ],
)
def test_a_chain_without_an_end(enter: Enter, circle: Json) -> None:
    """The last piece of it becomes a loose one, with its versions. No step stands in the way."""
    rows = edited(BOOKS["a_split_of_a_split_half_undone"]["rows"], **circle)
    author = enter(rows)
    check_all(author.db)
    outline = author.outline()
    assert len(outline["loose"]) == 1
    assert listed(author) == [row["id"] for row in rows["piece_versions"]]
    author.ask("PATCH", "/items", {"item": {"piece_id": 1}, "title": "Goes on"})
    author.undo()
    author.http.post("/api/outline/undo", json={"step_id": author.newest_step()})
    check_all(author.db)
    author.unsent(3, p("and more"))


STEP: Json = {"pieces": {}, "moved": [], "order": [], "texts": {}, "made": {}, "where": {}}
HIDDEN = {"joined": 1, "heading": None}


@pytest.mark.parametrize(
    "undo",
    [
        {},
        {"moves": []},
        [],
        {"pieces": 1},
        None,
        STEP | {"where": {"1": ["body"]}},
        STEP | {"where": {"1": None}},
        STEP | {"where": {"1": ["trash", None, "x"]}},
        STEP | {"where": {"x": ["trash", None, 1]}},
        STEP | {"texts": {"1": {}}},
        STEP | {"texts": {"1": {"version": "x"}}},
        STEP | {"texts": {"1": None}},
        STEP | {"pieces": {"1": {}}},
        STEP | {"pieces": {"1": {"before": {"came_from": HIDDEN}}}},
        STEP | {"pieces": {"1": {"before": {"came_from": HIDDEN}, "after": {}}}},
        STEP | {"pieces": {"1": {"before": {"came_from": {"joined": []}}, "after": {}}}},
        STEP | {"pieces": {"1": {"before": {"came_from": 5}, "after": {"came_from": HIDDEN}}}},
        STEP | {"by_ids": {"way": "move"}},
        STEP | {"by_ids": []},
        STEP | {"made": []},
        STEP | {"head": 1},
        STEP | {"went": [[1, None]]},
        STEP | {"went": None},
    ],
)
def test_a_step_that_no_server_wrote_is_left_alone(
    old: Session, alembic: Alembic, undo: Any, caplog: pytest.LogCaptureFixture
) -> None:
    load(old, BOOKS["chains"]["rows"])
    insert = "INSERT INTO outline_steps (at, label, `undo`) VALUES (NOW(6), 'x', :undo)"
    old.execute(text(insert), {"undo": json.dumps(undo)})
    old.commit()
    before = dump(old)["outline_steps"][-1]
    others = dump(old)["outline_steps"][:-1]
    old.rollback()
    alembic.upgrade("0003")
    assert f"outline step {before['id']} is not of a known shape" in caplog.text
    after = dump(old)["outline_steps"]
    assert after[-1] == before
    # Those before it are read all the same.
    assert all("went" in json.loads(row["undo"]) for row in after[:-1] if not row["undone_at"])
    assert len(after) == len(others) + 1
    old.rollback()
    alembic.downgrade("0002")
    assert dump(old)["outline_steps"][-1] == before


@pytest.mark.parametrize("way", ["heading", "none"])
def test_nothing_can_hang_on_a_part(enter: Enter, old: Session, way: str) -> None:
    """It has no text, and the outline refused every change after it."""
    insert = (
        "INSERT INTO pieces (id, kind, place, position, title, note, updated_at) "
        "VALUES (50, 'part', 'body', 2, 'Part', '', NOW(6))"
    )
    old.execute(text(insert))
    old.commit()
    heading = C if way == "heading" else "z" * 12
    new = {"joined": 50, "heading": heading}
    author = enter(edited(BOOKS["a_split_of_a_split_half_undone"]["rows"], id_3=new))
    check_all(author.db)
    author.ask("PATCH", "/items", {"item": {"piece_id": 1}, "title": "Goes on"})
    piece = everything(author.db)[3]
    assert (piece.place, piece.came_from) == (
        ("trash", {"joined": 2, "heading": C}) if way == "heading" else ("loose", None)
    )


# --- when it stops partway


@contextmanager
def stops_after(statements: int, *, word: str) -> Iterator[None]:
    """As if the connection was lost after so many statements that begin with this word."""
    count = 0

    def look(_c: Any, _cursor: Any, statement: str, *_: Any) -> None:
        nonlocal count
        count += statement.startswith(word)
        if count > statements:
            raise ConnectionError("lost")

    event.listen(Engine, "before_cursor_execute", look)
    try:
        yield
    finally:
        event.remove(Engine, "before_cursor_execute", look)


@pytest.mark.parametrize("statements", [0, 1, 3, 6])
def test_a_run_that_stops_partway_leaves_all_as_it_was(
    old: Session, alembic: Alembic, statements: int
) -> None:
    load(old, BOOKS["chains"]["rows"])
    before = dump(old)
    old.rollback()
    with stops_after(statements, word="UPDATE"), pytest.raises(ConnectionError):
        alembic.upgrade("0003")
    assert dump(old) == before
    assert old.scalar(text("SELECT version_num FROM alembic_version")) == "0002"
    old.rollback()
    alembic.upgrade("0003")
    once = dump(old)
    assert once != before
    old.rollback()
    # And the way back.
    steps = (
        "UPDATE outline_steps SET `undo` = JSON_REMOVE(`undo`, '$.head') WHERE undone_at IS NULL"
    )
    old.execute(text(steps))
    old.commit()
    before = dump(old)
    old.rollback()
    with stops_after(min(statements, 3), word="UPDATE"), pytest.raises(ConnectionError):
        alembic.downgrade("0002")
    assert dump(old) == before
    assert set(before) == set(TABLES)
    assert old.scalar(text("SELECT version_num FROM alembic_version")) == "0003"
