"""Books as the server wrote them at migration 0002, and what each undo in them gives back.

The server at commit 8ef3d9c hung hidden pieces on other hidden ones, and stored less with each
step than hidden.py and the undoing need now. Migration 0003 puts that right, and is tested on
what that server really wrote, in data/book_0002.json. To make that file again, from the top of
the repository:

    mkdir /tmp/old && git archive 8ef3d9c | tar x -C /tmp/old
    cp server/tests/integration/book_0002.py /tmp/old/server/tests/integration/
    cd /tmp/old/server && BOOKS=/tmp/books.json python -m pytest tests/integration/book_0002.py

So this file may import only what is there in that commit too. SEEDS can name more random books
than are stored, as 1-40.
"""

import json
import os
import random
from datetime import datetime
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.orm import Session

from clcbook.models import Piece
from clcbook.writing.document import new_id
from clcbook.writing.pieces import fingerprint
from tests.integration.test_outline import PLACES, E, Words, everything, hidden, item, random_change
from tests.integration.test_texts import Author, admin, app  # noqa: F401
from tests.unit.test_document import A, B, C, D, h, p

Json = dict[str, Any]
TABLES = ("users", "pieces", "piece_versions", "outline_steps")
STORED = Path(__file__).parent / "data" / "book_0002.json"


# --- a whole database as JSON, and back


def _out(value: Any) -> Any:
    if isinstance(value, datetime):
        return {"at": value.isoformat(sep=" ")}
    return {"hex": value.hex()} if isinstance(value, bytes) else value


def _in(value: Any) -> Any:
    if isinstance(value, dict):
        return bytes.fromhex(value["hex"]) if "hex" in value else value["at"]
    return value


def dump(db: Session) -> Json:
    """Every row, the JSON columns as the text that MySQL gives."""
    db.rollback()
    return {
        table: [
            {name: _out(value) for name, value in row._mapping.items()}
            for row in db.execute(text(f"SELECT * FROM {table} ORDER BY id"))
        ]
        for table in TABLES
    }


def load(db: Session, rows: Json) -> None:
    db.execute(text("SET FOREIGN_KEY_CHECKS = 0"))
    for table in TABLES:
        for row in rows[table]:
            names = ", ".join(f"`{name}`" for name in row)
            values = ", ".join(f":{name}" for name in row)
            db.execute(
                text(f"INSERT INTO {table} ({names}) VALUES ({values})"),
                {name: _in(value) for name, value in row.items()},
            )
    db.execute(text("SET FOREIGN_KEY_CHECKS = 1"))
    db.commit()


# --- what an undo has to give back


def hangs(pieces: dict[int, Piece]) -> dict[str, list[Any]]:
    """The piece that has each hidden one, and the heading there: its own, or if that is not in the
    text, that of the one it is in. One that hangs on nothing is left out."""
    found: dict[str, list[Any]] = {}
    for key, piece in pieces.items():
        headings, passed = [], {key}
        while hidden(piece):
            origin = piece.came_from or {}
            headings.append(origin["heading"])
            if origin["joined"] not in pieces or origin["joined"] in passed:
                break
            piece = pieces[origin["joined"]]
            passed.add(piece.id)
        else:
            if headings:
                blocks = (piece.text or {})["content"]
                there = [b["attrs"]["id"] for b in blocks if b["type"] == "heading"]
                found[str(key)] = [piece.id, next((x for x in headings if x in there), None)]
    return found


def snapshot(db: Session) -> Json:
    """What each piece that can be seen says and is, the order of every list, and where each
    hidden piece hangs."""
    pieces = everything(db)
    seen = [piece for piece in pieces.values() if not hidden(piece)]
    lists: dict[str, list[int]] = {}
    for piece in sorted(seen, key=lambda q: (q.place == "trash", q.position, q.id)):
        lists.setdefault(f"{piece.place} {piece.part_id}", []).append(piece.id)
    says = {
        str(q.id): fingerprint([q.place, q.part_id, q.kind, q.title, q.status, q.note, q.text])
        for q in seen
    }
    return {"says": says, "lists": lists, "hangs": hangs(pieces)}


def same(before: Json, now: Json) -> bool:
    """Whether all is as it was. Pieces that came since may be there still, and the trash has no
    order that anyone made."""

    def known(state: Json) -> Json:
        lists = {
            name: [key for key in ids if str(key) in before["says"]]
            for name, ids in state["lists"].items()
        }
        lists = {
            name: sorted(ids) if name.startswith("trash") else ids for name, ids in lists.items()
        }
        says = {key: says for key, says in state["says"].items() if key in before["says"]}
        hung = {key: at for key, at in state["hangs"].items() if key in before["hangs"]}
        return {"says": says, "lists": {n: ids for n, ids in lists.items() if ids}, "hangs": hung}

    return known(before) == known(now)


class Maker:
    """Works on the outline, and notes what was there before each step."""

    def __init__(self, author: Author) -> None:
        self.author = author
        self.before: dict[int, Json] = {}
        self.windows: set[int] = set()

    def start(self) -> None:
        """What was done so far is not to be undone."""
        self.author.db.execute(text("DELETE FROM outline_steps"))
        self.author.db.commit()

    def ask(self, method: str, path: str, body: Json) -> bool:
        before, step = snapshot(self.author.db), self.author.newest_step()
        answer = self.author.http.request(method, f"/api/outline{path}", json=body)
        assert answer.status_code in (200, 404, 409), answer.text
        newest = self.author.newest_step()
        if newest == step:
            return False
        self.before[newest] = before
        return True

    def reshape(self, piece_id: int, heading_id: str | None = None, /, **how: Any) -> int:
        """The id of the piece that it made, or 0."""
        known = everything(self.author.db).keys()
        assert self.ask("POST", "/reshape", {"item": item(piece_id, heading_id), **how})
        return max(everything(self.author.db).keys() - known, default=0)

    def move(self, moved: int, heading_id: str | None, /, **to: Any) -> None:
        assert self.ask("POST", "/move", {"item": item(moved, heading_id), "to": to})

    def undo(self) -> None:
        step = self.author.newest_step()
        answer = self.author.http.post("/api/outline/undo", json={"step_id": step})
        if answer.status_code == 200:
            self.before.pop(step, None)
        else:
            assert answer.status_code == 409 and step not in self.before

    def open(self, piece_id: int) -> str:
        self.windows.add(piece_id)
        return self.author.open(piece_id, take=True)

    def book(self) -> Json:
        live = self.author.db.scalars(text("SELECT id FROM outline_steps WHERE undone_at IS NULL"))
        steps = set(live)
        kept = {str(key): state for key, state in self.before.items() if key in steps}
        return {"rows": dump(self.author.db), "before": kept}


# --- the books


def chapter(make: Maker, title: str, *ids: str) -> int:
    blocks = [
        block for heading in ids for block in (h(1, heading, f"{title} {heading[0]}"), p("x"))
    ]
    return make.author.chapter(title, p(title), *blocks)


def a_split_of_a_split(make: Maker) -> None:
    """The first of the two mistakes: the draft of `third` hangs on nothing."""
    one = chapter(make, "One", A, B, C, D)
    make.start()
    make.move(one, D, piece_id=one, before=B)
    second = make.reshape(one, split_before=B)
    third = make.reshape(second, split_before=C)
    make.open(third)
    make.undo()
    make.author.unsent(third, p("an hour of words"))
    make.undo()


def a_split_of_a_split_half_undone(make: Maker) -> None:
    one = chapter(make, "One", A, B, C)
    make.start()
    second = make.reshape(one, split_before=B)
    third = make.reshape(second, split_before=C)
    make.open(third)
    make.undo()
    make.author.unsent(third, p("an hour of words"))


def a_move_undone(make: Maker) -> None:
    """The second: the draft stayed in the chapter that its section has left."""
    one, two = chapter(make, "One", A, B), chapter(make, "Two", C)
    make.start()
    make.move(one, B, piece_id=two)
    loose = make.reshape(two, B, into="loose")
    make.open(loose)
    make.undo()
    make.author.unsent(loose, p("an hour of words"))
    make.undo()


def a_move_not_undone(make: Maker) -> None:
    one, two = chapter(make, "One", A, B), chapter(make, "Two", C)
    make.start()
    make.move(one, B, piece_id=two)
    loose = make.reshape(two, B, into="loose")
    make.open(loose)
    make.undo()
    make.author.unsent(loose, p("an hour of words"))


def chains(make: Maker) -> None:
    """Chapters in chapters in chapters, and out again by their headings."""
    ids = [chapter(make, "One", A), chapter(make, "Two", A, B), chapter(make, "Three", C)]
    ids += [chapter(make, "Four", D), chapter(make, "Five", E)]
    for piece_id in ids:
        make.author.unsent(piece_id, p(f"late words of {piece_id}"))
    one, two, three, four, five = ids
    make.start()
    make.reshape(four, combine_with_previous=True)
    make.reshape(three, combine_with_previous=True)
    make.reshape(two, combine_with_previous=True)  # its A gets another id
    make.move(one, C, piece_id=five)
    cut = make.reshape(five, C, into="loose")
    make.move(cut, None, piece_id=one)
    last = make.reshape(one, B, into="chapter")
    make.open(last)
    assert make.ask("POST", "/trash", {"item": item(one, A)})
    trashed = max(everything(make.author.db))
    assert make.ask("POST", "/put-back", {"item": item(trashed)})
    assert make.ask("PATCH", "/items", {"item": item(one, A), "title": "Renamed"})


def an_outer_piece_folded(make: Maker) -> None:
    """The old server named only the outer piece of a chain when its heading went into the text
    before it. The inner one followed."""
    one, two = chapter(make, "One", A), chapter(make, "Two")
    make.author.unsent(two, p("late words"))
    make.start()
    make.reshape(two, combine_with_previous=True)
    last = [b for b in (everything(make.author.db)[one].text or {})["content"] if "attrs" in b][-1]
    heading = last["attrs"]["id"]
    assert make.ask("POST", "/trash", {"item": item(one, heading)})
    trashed = max(everything(make.author.db))
    assert make.ask("POST", "/put-back", {"item": item(trashed)})
    make.reshape(one, heading, combine_with_previous=True)
    make.reshape(one, heading, combine_with_previous=True)


def a_section_added_and_cut(make: Maker) -> None:
    """The draft hangs on the added section, which the step before it made."""
    one = chapter(make, "One", A)
    make.start()
    assert make.ask("POST", "/sections", {"piece_id": one, "title": "Added", "level": 1})
    text_now = everything(make.author.db)[one].text or {}
    added = text_now["content"][-2]["attrs"]["id"]
    loose = make.reshape(one, added, into="loose")
    make.open(loose)
    make.undo()
    make.author.unsent(loose, p("an hour of words"))


BOOKS = [a_split_of_a_split, a_split_of_a_split_half_undone, a_move_undone, a_move_not_undone]
BOOKS += [chains, an_outer_piece_folded, a_section_added_and_cut]


def at_random(make: Maker, seed: int) -> None:
    """Every third one is also written in, often, and has things deleted for good."""
    rng = random.Random(seed)
    words, author = Words(rng), make.author
    for _ in range(4):
        author.chapter(words.one(), *words.text(), h(1, new_id(), words.one()), p(words.one()))
    make.start()
    last = ""

    def change() -> None:
        nonlocal last
        outline = author.outline()
        there = [(e["id"], s["id"]) for e in outline["body"] for s in e.get("sections", [])]
        if not there or rng.random() < 0.4:
            if any(outline[place] for place in PLACES):
                make.ask(*random_change(rng, words, outline))
            return
        again = [found for found in there if found[1] == last]
        piece_id, last = rng.choice(again if again and rng.random() < 0.6 else there)
        known = everything(author.db).keys()
        whole, section = {"item": item(piece_id)}, {"item": item(piece_id, last)}
        ways: list[tuple[str, Json]] = [
            ("/reshape", whole | {"split_before": last}),
            ("/reshape", section | {"into": rng.choice(["loose", "chapter"])}),
            ("/reshape", whole | {"combine_with_previous": True}),
            ("/reshape", section | {"combine_with_previous": True}),
            ("/move", section | {"to": {"piece_id": rng.choice(there)[0]}}),
        ]
        make.ask("POST", *rng.choice(ways))
        for made in everything(author.db).keys() - known:
            if everything(author.db)[made].place != "trash" and rng.random() < 0.7:
                make.open(made)

    def undo() -> None:
        if author.outline()["can_undo"]:
            make.undo()

    def draft() -> None:
        found = sorted(make.windows & everything(author.db).keys())
        if found:
            # Those of a piece that hangs on nothing are refused: it is one of the mistakes.
            body = {"text": {"type": "doc", "content": [p(words.one())]}, "reason": "unsent"}
            path = f"/api/pieces/{rng.choice(found)}/versions"
            assert author.http.post(path, json=body).status_code in (200, 404)

    def write() -> None:
        pieces = [q for q in everything(author.db).values() if q.text and q.place != "trash"]
        if not pieces:
            return
        piece = rng.choice(pieces)
        blocks = [*(piece.text or {})["content"]]
        if rng.random() < 0.3:
            del blocks[rng.randrange(len(blocks))]
        blocks.insert(rng.randint(0, len(blocks)), p(words.one()))
        piece_id, revision = piece.id, piece.revision
        author.save(piece_id, make.open(piece_id), revision, *blocks)
        make.before.clear()

    def end() -> None:
        trash = [entry["id"] for entry in author.outline()["trash"]]
        if trash:
            author.ask("DELETE", f"/trash/{rng.choice(trash)}")
            make.before.clear()

    more = [write, end] if seed % 3 == 0 else []
    for _ in range(rng.randint(3, 6)):
        for act in [change] * rng.randint(4, 9) + [undo] * rng.randint(1, 4) + more:
            act()
            if rng.random() < 0.4:
                draft()
            if more and rng.random() < 0.3:  # so that undoing goes by ids
                write()


def seeds() -> list[int]:
    first, _, last = os.environ.get("SEEDS", "1-3").partition("-")
    return list(range(int(first), int(last or first) + 1))


@pytest.mark.parametrize("name", [*(book.__name__ for book in BOOKS), *map(str, seeds())])
def test_make(admin: Author, name: str) -> None:  # noqa: F811
    out = Path(os.environ["BOOKS"])
    make = Maker(admin)
    for book in BOOKS:
        if book.__name__ == name:
            book(make)
    if name.isdigit():
        at_random(make, int(name))
    books = json.loads(out.read_text()) if out.exists() else {}
    books[name] = make.book()
    out.write_text(json.dumps(books, ensure_ascii=False, separators=(",", ":")) + "\n")
