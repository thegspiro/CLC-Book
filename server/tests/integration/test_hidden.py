"""The pieces that went into others: at random, through HTTP, against a real database.

Whatever is done to the outline, and undone, and deleted, no earlier version may drop out of
sight while the piece it is a version of is there, and none may stay behind when its words go.
"""

import random
from collections import Counter
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from clcbook.models import Piece, PieceVersion, Place, VersionReason
from clcbook.writing.document import EMPTY, new_id
from clcbook.writing.hidden import settled
from clcbook.writing.texts import list_versions
from tests.integration.test_outline import (
    PLACES,
    Json,
    Words,
    check_all,
    everything,
    heading_ids,
    hidden,
    random_change,
    timeless,
)
from tests.integration.test_texts import Author, admin, app  # noqa: F401
from tests.unit.test_document import A, B, h, p

Spot = tuple[int, str | None]


@dataclass
class Places:
    """Where each piece that went into another is, and which pieces have each heading."""

    at: dict[int, Spot]
    having: dict[str | None, list[int]]
    cut: dict[int, str]  # the sections in the trash, with the heading that each was


def places(db: Session) -> Places:
    found = Places({}, {}, {})
    for key, piece in everything(db).items():
        origin = piece.came_from or {}
        if hidden(piece):
            found.at[key] = (holder(piece), origin["heading"])
            continue
        for heading_id in heading_ids(piece.text or {"content": []}):
            found.having.setdefault(heading_id, []).append(key)
        if "heading_id" in origin:
            found.cut[key] = origin["heading_id"]
    return found


def strays(old: Places, now: Places, before: dict[int, Spot]) -> list[Any]:
    """The hidden pieces that are not with their words: where the heading goes, they go, also into
    the trash, where it is the title of a piece.

    But an undo can bring back the heading that they were under before the step, from which they
    had only been moved to the one above it. So `before` is allowed, where they were then, if that
    heading comes back with this undo.
    """
    found = []
    for key in now.at.keys() & old.at.keys():
        heading = old.at[key][1]
        if heading is None or len(old.having.get(heading, [])) != 1:
            continue
        having = [(piece_id, heading) for piece_id in now.having.get(heading, [])]
        cut = now.cut.items() - old.cut.items()
        there = [*having, *((piece_id, None) for piece_id, x in cut if x == heading)]
        first = before.get(key)
        came_back = first and old.having.get(first[1]) != now.having.get(first[1])
        allowed = {*there, first} if came_back else {*there}
        if len(there) == 1 and now.at[key] not in allowed:
            found.append((key, now.at[key], there[0]))
    return found


@dataclass
class State:
    """The outline before a step, to compare with what undoing the step gives back."""

    outline: Json
    pieces: dict[int, Any]  # the text of each one, or where it is if it went into another
    hung: dict[int, Spot]
    exact: bool = True  # until someone writes in it


@dataclass
class Book:
    author: Author
    rng: random.Random
    words: Words
    before: dict[int, State] = field(default_factory=dict)  # by the id of the step
    windows: set[int] = field(default_factory=set)  # the pieces that some window had open
    # The piece each one is a version of, and why it was kept.
    versions: dict[int, tuple[int, VersionReason]] = field(default_factory=dict)
    taken_back: dict[int, Spot] = field(default_factory=dict)  # where they were, by the last undo
    writes: bool = False  # often, so that most undoing goes by ids
    last: str = ""  # the heading that was last changed
    done: Counter[str] = field(default_factory=Counter)

    # --- what is there

    def pieces(self) -> dict[int, Piece]:
        return everything(self.author.db)

    def state(self) -> State:
        return State(
            timeless(self.author.outline()),
            {k: says(q) for k, q in self.pieces().items()},
            places(self.author.db).at,
        )

    def writable(self) -> list[Piece]:
        return [q for q in self.pieces().values() if q.text and q.place != "trash"]

    def written_in(self) -> None:
        for state in self.before.values():
            state.exact = False

    # --- what is done

    def change(self) -> None:
        before, step = self.state(), self.author.newest_step()
        while self.author.newest_step() == step:  # many are not possible
            method, path, body = self.a_change()
            answer = self.author.http.request(method, f"/api/outline{path}", json=body)
            assert answer.status_code in (200, 404, 409), answer.text
        self.done[path] += 1
        self.before[self.author.newest_step()] = before
        for made in {q.id for q in self.writable()} - before.pieces.keys():
            if self.rng.random() < 0.8:
                self.open(made)

    def a_change(self) -> tuple[str, str, Json]:
        outline, roll = self.author.outline(), self.rng.random()
        chapters = [entry for entry in outline["body"] if entry.get("sections")]
        if chapters and roll < 0.65:  # what makes pieces, and moves them into others
            sections = [(entry, s["id"]) for entry in chapters for s in entry["sections"]]
            # Often the same one as last time: a loss takes several changes to one section.
            again = [found for found in sections if found[1] == self.last]
            chapter, heading = self.rng.choice(
                again if again and self.rng.random() < 0.7 else sections
            )
            self.last = heading
            if self.writes and self.rng.random() < 0.3:
                new = {"piece_id": chapter["id"], "title": self.words.one(), "level": 1}
                return "POST", "/sections", new
            section = {"piece_id": chapter["id"], "heading_id": heading}
            other = self.rng.choice(chapters)["id"]
            return self.rng.choice(
                [
                    ("POST", "/reshape", {"item": item(chapter), "split_before": heading}),
                    ("POST", "/reshape", {"item": section, "into": "loose"}),
                    ("POST", "/reshape", {"item": item(chapter), "combine_with_previous": True}),
                    ("POST", "/reshape", {"item": section, "combine_with_previous": True}),
                    ("POST", "/move", {"item": section, "to": {"piece_id": other}}),
                ]
            )
        if roll < 0.7 or not any(outline[place] for place in PLACES):
            new = {"kind": "chapter", "place": "body", "title": self.words.one()}
            return "POST", "/pieces", new
        return random_change(self.rng, self.words, outline)

    def undo(self) -> None:
        if not self.author.outline()["can_undo"]:
            return
        step = self.author.newest_step()
        before = self.before.pop(step, None)
        self.taken_back = before.hung if before else {}
        answer = self.author.http.post("/api/outline/undo", json={"step_id": step})
        if before is None or not before.exact:
            assert answer.status_code in (200, 409), answer.text
            if answer.status_code == 409:
                self.done["refused"] += 1
                self.author.db.execute(text("DELETE FROM outline_steps"))
                self.author.db.commit()
                self.before.clear()
            else:
                self.done["undone by ids"] += 1
            return
        assert answer.status_code == 200, answer.text
        self.done["undone"] += 1
        # What came since can still be there, in the trash or in another piece. All else is as
        # it was, and what had gone into another piece is where it was in it.
        now = self.state()
        for entries in (now.outline["trash"], before.outline["trash"]):
            entries[:] = [entry for entry in entries if entry["id"] in before.pieces]
        assert now.outline == before.outline
        assert {key: now.pieces[key] for key in before.pieces} == before.pieces

    def open(self, piece_id: int) -> str:
        token = self.author.open(piece_id, take=True)
        self.windows.add(piece_id)
        self.done["opened"] += 1
        return token

    def save(self) -> None:
        """Writes something, and may take out some of what is there, headings among it."""
        if not (pieces := self.writable()):
            return
        piece = self.rng.choice(pieces)
        blocks = [*(piece.text or {})["content"]]
        if self.rng.random() < (0.2 if self.writes else 0.5):
            del blocks[self.rng.randrange(len(blocks))]
        word = self.words.one()
        new = p(word) if self.rng.random() < 0.5 else h(1, new_id(), word)
        blocks.insert(self.rng.randint(0, len(blocks)), new)
        piece_id, revision = piece.id, piece.revision
        self.author.save(piece_id, self.open(piece_id), revision, *blocks)
        self.written_in()

    def restore(self) -> None:
        found = [q.id for q in self.writable()]
        own = [key for key, (piece_id, _) in self.versions.items() if piece_id in found]
        if own:
            version_id = self.rng.choice(own)
            self.author.restore(self.versions[version_id][0], version_id, take=True)
            self.done["restored"] += 1
            self.written_in()

    def draft(self) -> None:
        """A window that was open, or still is, sends what it could not save."""
        there = sorted(self.windows & self.pieces().keys())
        if there:
            self.author.unsent(self.rng.choice(there), p(self.words.one()))
            self.done["drafts"] += 1

    def end(self) -> None:
        """Something in the trash goes for good, and with it what went into it, if any did."""
        trash = [entry["id"] for entry in self.author.outline()["trash"]]
        if not trash:
            return
        chosen = self.rng.choice(trash)
        pieces = self.pieces()
        gone = {key for key, piece in pieces.items() if holder(piece) == chosen}
        if self.rng.random() < 0.5:
            self.author.ask("DELETE", f"/trash/{chosen}")
        else:
            pieces[chosen].trashed_at = datetime.now(UTC) - timedelta(days=31)
            self.author.db.commit()
            self.author.outline()
        assert pieces.keys() - self.pieces().keys() == gone
        self.windows -= gone
        self.versions = {k: v for k, v in self.versions.items() if v[0] not in gone}
        self.written_in()
        self.done["ended"] += 1

    # --- what must be so after each

    def check(self, old: Places) -> None:
        check_all(self.author.db)
        pieces = self.pieces()
        assert self.windows <= pieces.keys()
        # Only a piece that nobody ever had open may go by an undo, and what the outline kept of
        # it, whose words are where they were before.
        rows = self.author.db.execute(
            select(PieceVersion.id, PieceVersion.piece_id, PieceVersion.reason)
        )
        now = {version_id: (piece_id, reason) for version_id, piece_id, reason in rows}
        for version_id in self.versions.keys() - now.keys():
            piece_id, reason = self.versions[version_id]
            assert piece_id not in pieces and reason == VersionReason.OUTLINE
        self.versions = now
        at = places(self.author.db).at
        seen: dict[int, int] = {}
        for key in {holder_id for holder_id, _ in at.values()}:
            assert self.author.read(key)["id"] == key
        for key, piece in pieces.items():
            if piece.text and not hidden(piece):
                # As the route does it, without the time that a request takes.
                for version in list_versions(self.author.db, key, datetime.now(UTC)):
                    assert version.id not in seen
                    seen[version.id] = key
        assert seen.keys() == now.keys()
        late = [key for key, (_, reason) in now.items() if reason == VersionReason.UNSENT]
        for version_id in late[-3:]:
            found = self.author.call("GET", f"/versions/{version_id}")
            assert found["piece_id"] == seen[version_id]
        assert strays(old, places(self.author.db), self.taken_back) == []


def item(entry: Json) -> Json:
    return {"piece_id": entry["id"]}


def holder(piece: Piece) -> int:
    return int((piece.came_from or {})["joined"]) if hidden(piece) else piece.id


def says(piece: Piece) -> Any:
    return piece.came_from if hidden(piece) else (piece.title, piece.text)


# --- rows that were wrong before


@pytest.mark.parametrize(
    ("came_from", "now"),
    [
        ({"joined": 2, "heading": None}, {"joined": 1, "heading": A}),  # on a hidden one
        ({"joined": 999, "heading": B}, {"joined": 1, "heading": B}),
        ({"joined": 999, "heading": "z" * 12}, None),
        ({"joined": 3, "heading": None}, None),
        ({"joined": 4, "heading": None}, None),  # a part
        ({"joined": "1"}, None),
    ],
)
@pytest.mark.parametrize("by", ["change", "trash"])
def test_a_row_that_was_wrong_before_stops_nothing(
    admin: Author,  # noqa: F811
    caplog: pytest.LogCaptureFixture,
    came_from: Json,
    now: Json | None,
    by: str,
) -> None:
    one = admin.chapter("One", p("x"), h(1, B, "B"), h(1, A, "A"), p("b"))
    two, three = admin.chapter("Two", p("y")), admin.chapter("Three", p("z"))
    part, old = admin.add("Part", kind="part"), admin.chapter("Old", p("old"))
    assert (one, two, three, part) == (1, 2, 3, 4)
    kept = admin.unsent(three, p("an hour of words"))
    admin.ask("POST", "/trash", {"item": {"piece_id": old}})
    pieces = everything(admin.db)
    for piece_id, origin in ((two, {"joined": one, "heading": A}), (three, came_from)):
        pieces[piece_id].place, pieces[piece_id].came_from = Place.TRASH, origin
    if by == "trash":
        pieces[old].trashed_at = datetime.now(UTC) - timedelta(days=31)
    admin.db.commit()
    if by == "change":
        admin.ask("PATCH", "/items", {"item": {"piece_id": one}, "title": "New"})
    else:
        assert admin.outline()["trash"] == []
    assert "hidden piece 3 hung on nothing" in caplog.text
    check_all(admin.db)
    piece = everything(admin.db)[three]
    assert (piece.came_from, piece.place) == (now, "trash" if now else "loose")
    assert kept["id"] in [v["id"] for v in admin.versions(now["joined"] if now else three)]
    if by == "change":  # which is undone alone
        admin.undo()
        assert everything(admin.db)[three].came_from == now


def test_a_change_that_would_break_the_rule_is_not_made() -> None:
    with pytest.raises(LookupError):
        settled({2: {"joined": 1, "heading": None}}, {}, {3: EMPTY})


# --- at random


@pytest.mark.parametrize(("seed", "writes"), [(301, False), (324, True)])
def test_every_version_stays_in_sight_and_with_its_words(
    admin: Author,  # noqa: F811
    seed: int,
    writes: bool,
) -> None:
    rng = random.Random(seed)
    words = Words(rng)
    for _ in range(4):
        admin.chapter(words.one(), *words.text(), h(1, new_id(), words.one()), p(words.one()))
    admin.db.execute(text("DELETE FROM outline_steps"))
    admin.db.commit()
    book = Book(admin, rng, words, writes=writes)
    for _ in range(12):
        # Some changes on top of each other, and then most of them undone, with late words
        # between any two. Undoing gives back less after writing, so that comes seldom or often.
        acts = [book.change] * rng.randint(2, 7) + [book.undo] * rng.randint(2, 6)
        if writes:
            acts = [
                one for act in acts for one in ((act, book.save) if rng.random() < 0.5 else (act,))
            ]
        elif rng.random() < 0.6:
            acts.insert(rng.randint(0, len(acts)), rng.choice([book.save, book.restore, book.end]))
        for act in acts:
            for one in (act, book.draft) if rng.random() < 0.4 else (act,):
                old = places(admin.db)
                book.taken_back = {}
                one()
                book.check(old)
    assert book.done["undone by ids" if writes else "undone"] > 10, book.done
    assert book.done["drafts"] > 15, book.done
