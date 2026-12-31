"""Makes the book of what was found and what was answered, and takes it out again.

Each is one transaction. Outline() begins it, and has its turn after whoever is changing the
outline (see writing/pieces.py). Only then is the row of the import held and read. So of two who
press "Bring it in" at once, the second waits, finds the book there, and gets the same answer. It
must be in this order: Outline() commits, and would let go of whatever was held before.

What was made stands in imports.pieces, also after it was taken out:

    pieces   [{id, title, revision, taken_out}]: as they were when they were made
    earlier  the same, for what was made and taken out, or stayed, before these. It is there from
             the second time on, until all of it is in `pieces` when these are taken out too
    sources  {key: revision}: the sources as this import and those before it left them. One that
             has another revision now was edited by a person, and is used as it is
    photos   [n]: the pictures that were ever put into the texts of `pieces`: see photos.py
"""

from collections.abc import Mapping
from datetime import datetime
from pathlib import Path
from types import MappingProxyType
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session, defer

from clcbook.audit import record
from clcbook.errors import ApiError
from clcbook.models import Import, Piece, PieceKind, Place, Source, User
from clcbook.sources import store as sources
from clcbook.transfer import photos, store
from clcbook.transfer.answers import Answers, as_source, chain, stored
from clcbook.transfer.saved import Json, Saved
from clcbook.writing.document import Doc, DocumentError, Node
from clcbook.writing.headings import DEFAULT_TITLE
from clcbook.writing.hidden import holder_of, is_hidden
from clcbook.writing.outline import Incoming, Outline


def bring_in(
    db: Session, user: User, import_id: int, data_dir: Path, now: datetime, ip: str | None
) -> list[Json]:
    """The pieces, each as {id, title}. If the book is there already, nothing more is made."""
    outline = Outline(db, user, now, ip)
    held = store.hold(db, import_id)
    found = store.read(db, held)
    before: list[Json] = held.pieces["pieces"] if held.pieces else []
    if held.brought_in_at is not None:
        return _named(before)
    if any(each["taken_out"] and _is_back(outline, each["id"]) for each in before):
        raise ApiError(409, "put_back")  # by undoing, for one, and then it would be there twice
    answers = stored(db, import_id, newest=True)
    adding = _Adding(db, outline.user_id, now, ip, _left_by_imports(db))
    source_ids = adding.add(found, answers)
    with_photos, numbers = photos.of_new(db, held, found, data_dir)
    pieces = incoming(found, answers, source_ids, with_photos)
    try:
        ids = outline.bring_in(pieces)
    except DocumentError:
        raise ApiError(409, "bad_text") from None
    held.brought_in_at = now
    held.pieces = {
        "pieces": [
            {
                "id": piece_id,
                "title": piece.title,
                "revision": outline.pieces[piece_id].revision,
                "taken_out": False,
            }
            for piece_id, piece in zip(ids, pieces, strict=True)
        ],
        "earlier": [each for each in before if each["id"] in outline.pieces],
        "sources": adding.made,
        "photos": numbers,
    }
    detail = {"import_id": str(import_id), "pieces": str(len(ids))}
    record(db, "import_brought_in", outline.user_id, ip, detail)
    return _named(held.pieces["pieces"])


def _named(pieces: list[Json]) -> list[Json]:
    return [{"id": each["id"], "title": each["title"]} for each in pieces]


def _is_back(outline: Outline, piece_id: int) -> bool:
    piece = outline.pieces.get(piece_id)
    return piece is not None and not _is_in_trash(piece)


def _is_in_trash(piece: Piece) -> bool:
    """Not one that went into another. That is hidden, but its words are in the outline."""
    return piece.place == Place.TRASH and not is_hidden(piece)


# --- the sources


def _left_by_imports(db: Session) -> dict[str, int]:
    """The revision that each source had when an import last wrote it. A revision only grows."""
    left: dict[str, int] = {}
    for made in db.scalars(select(Import.pieces).where(Import.pieces.is_not(None))):
        for key, revision in made["sources"].items():
            left[key] = max(revision, left.get(key, 0))
    return left


class _Adding:
    """Puts into the library what the book needs there."""

    def __init__(
        self, db: Session, user_id: int, now: datetime, ip: str | None, made: dict[str, int]
    ) -> None:
        self.db = db
        self.user_id = user_id
        self.now = now
        self.ip = ip
        self.made = made  # the revision that each had when the import last wrote it

    def add(self, found: Saved, answers: Answers) -> dict[str, int]:
        """The id of the source for each work that a confirmed footnote cites, or that is in the
        bibliography. By the key of the work that counts."""
        works = {work["key"]: work for work in found.works}
        cited = {
            chain(answers, value["work"])[-1]
            for (kind, _), value in answers.items()
            if kind == "note" and value["as"] == "source"
        }
        ids: dict[str, int] = {}
        for work in found.works:
            key = chain(answers, work["key"])[-1]
            answer = answers.get(("work", key), {})
            is_listed = work["origin"] == "bibliography" and "skip" not in answer
            if key not in ids and (key in cited or is_listed):
                ids[key] = self._source(works[key], answer, is_cited=key in cited)
        return ids

    def _source(self, work: Json, answer: Json, is_cited: bool) -> int:
        source_id = answer.get("source_id", work["source_id"])
        if source_id is not None and "fields" not in answer:
            if not is_cited:
                self._list(source_id)
            return int(source_id)
        says = answer if "fields" in answer else work
        # Citing lists it. What nothing cites would be in no bibliography without this.
        content = sources.Content(says["kind"], says["fields"], "", always_listed=not is_cited)
        return self._made(work["key"], content)

    def _list(self, source_id: int) -> None:
        """What is in the library may be there for its footnotes only. This one stood in the
        bibliography of the file, and is cited nowhere in it."""
        source = self.db.get_one(Source, source_id)
        if source.removed_at is not None or source.always_listed:
            return
        content = sources.Content(source.kind, source.fields, source.note, always_listed=True)
        was = source.revision
        source = sources.save(self.db, source.id, was, content, self.user_id, self.now)
        if self.made.get(source.made_key) == was:
            self.made[source.made_key] = source.revision

    def _made(self, key: str, content: sources.Content) -> int:
        """Makes it, or finds the one of an earlier time. If nobody has edited that one since, it
        is given what the answers say now."""
        db, user_id, now = self.db, self.user_id, self.now
        source = sources.add(db, key, content, user_id, now)
        if source.removed_at is not None:
            sources.set_removed(db, source.id, False, user_id, self.ip, now)
        if source.revision == self.made.get(key, 1):
            source = sources.save(db, source.id, source.revision, content, user_id, now)
            self.made[key] = source.revision
        return source.id


# --- the texts


def incoming(
    found: Saved,
    answers: Answers,
    source_ids: Mapping[str, int],
    with_photos: Mapping[int, Doc] = MappingProxyType({}),
) -> list[Incoming]:
    """Every piece as it goes into the outline."""
    gone = {item for (kind, item), value in answers.items() if kind == "sign" and not value["keep"]}
    notes = {item: value for (kind, item), value in answers.items() if kind == "note"}

    def confirmed(attrs: Node) -> Node:
        value = notes.get(attrs["id"])
        if value is None:
            return attrs
        if value["as"] == "words":
            return attrs | {"unsure": False}
        source_id = source_ids[chain(answers, value["work"])[-1]]
        return as_source(attrs["id"], source_id, value["locator"], value["suffix"])

    def settled(nodes: list[Node]) -> list[Node]:
        """A copy with the footnotes as they were confirmed, and without the marks that go."""
        result: list[Node] = []
        for node in nodes:
            if node["type"] == "stop" and node["attrs"]["id"] in gone:
                continue
            new = node
            if node["type"] == "footnote":
                new = node | {"attrs": confirmed(node["attrs"])}
            if "content" in node:
                new = node | {"content": settled(node["content"])}
            if "marks" in node:
                new = new | {"marks": [mark for mark in node["marks"] if not _is_of(mark, gone)]}
            for name in ("content", "marks"):
                if new.get(name) == []:
                    new = {key: value for key, value in new.items() if key != name}
            if result and _are_one(result[-1], new):
                result[-1] = result[-1] | {"text": result[-1]["text"] + new["text"]}
            else:
                result.append(new)
        return result

    pieces = []
    for number, piece in enumerate(found.book.pieces):
        title = answers.get(("title", str(number)), {}).get("title")
        pieces.append(
            Incoming(
                PieceKind.CHAPTER if piece.place == "body" else PieceKind.PAGE,
                Place(piece.place),
                title or piece.title or DEFAULT_TITLE,
                {"type": "doc", "content": settled(with_photos.get(number, piece.text)["content"])},
            )
        )
    return pieces


def _is_of(mark: Node, ids: set[str]) -> bool:
    return "attrs" in mark and mark["attrs"]["id"] in ids


def _are_one(one: Node, other: Node) -> bool:
    """Whether only a mark had divided them."""
    return one["type"] == other["type"] == "text" and one.get("marks") == other.get("marks")


# --- the way back


def take_out(db: Session, user: User, import_id: int, now: datetime, ip: str | None) -> list[Json]:
    """Puts the pieces in the trash. Those that stayed as they are: {id, title, in_trash}.

    The import is as it was before, with its answers. The sources stay in the library. This may
    be asked for again: then it says the same, and takes along what was put back meanwhile.
    """
    outline = Outline(db, user, now, ip)
    held: Import = store.hold(db, import_id)
    if held.discarded_at is not None:
        raise ApiError(404, "not_found")
    if held.pieces is None:
        raise ApiError(409, "not_brought_in")
    out: list[int] = []
    stayed: dict[int, Json] = {}
    pieces: list[Json] = []
    earlier = held.pieces.get("earlier", [])
    for at, made in enumerate([*earlier, *held.pieces["pieces"]]):
        piece = outline.pieces.get(made["id"])
        if piece is None or (made["taken_out"] and _is_in_trash(piece)):
            pieces.append(made)
            continue
        is_out = not _is_in_trash(piece) and not _was_changed(piece, made)
        pieces.append(made | {"taken_out": is_out})
        if is_out:
            out.append(piece.id)
        else:
            there = _where_it_is(outline.pieces, piece)
            in_trash = _is_in_trash(there)
            if in_trash and at < len(earlier):
                continue  # that was said the last time, or is somebody's answer to it
            stayed[there.id] = {"id": there.id, "title": there.title, "in_trash": in_trash}
    outline.take_out(out)
    if held.brought_in_at is not None or out:
        detail = {"import_id": str(import_id), "pieces": str(len(out)), "stayed": str(len(stayed))}
        record(db, "import_taken_out", outline.user_id, ip, detail)
    held.brought_in_at = None
    held.pieces = {"pieces": pieces, "earlier": [], "sources": held.pieces["sources"]}
    return list(stayed.values())


def still_there(db: Session, held: Import) -> list[Json]:
    """What stayed when the import was taken out, and is in the outline now: {id, title,
    in_trash}. Bringing it in, or having brought it in again, makes it stand there twice."""
    if held.pieces is None:
        return []
    made = held.pieces.get("earlier", [])
    if held.brought_in_at is None:
        made = held.pieces["pieces"]
    stayed = [each["id"] for each in made if not each["taken_out"]]
    if not stayed:
        return []
    # Without the texts, as this is asked for with every look at the import.
    pieces = {piece.id: piece for piece in db.scalars(select(Piece).options(defer(Piece.text)))}
    places = [_where_it_is(pieces, pieces[each]) for each in stayed if each in pieces]
    return [
        {"id": piece.id, "title": piece.title, "in_trash": False}
        for piece in dict.fromkeys(places)
        if not _is_in_trash(piece)
    ]


def _was_changed(piece: Piece, made: Mapping[str, Any]) -> bool:
    """Whether anyone has written in it. Every save that changes a word raises the revision. One
    that is only open goes: what its window still holds is kept beside it, as with any piece that
    is put in the trash."""
    is_same = (piece.revision, piece.title, piece.note) == (made["revision"], made["title"], "")
    return is_hidden(piece) or not is_same


def _where_it_is(pieces: Mapping[int, Piece], piece: Piece) -> Piece:
    """The piece, or the one that it went into, which has its words now."""
    if not is_hidden(piece):
        return piece
    origins = {key: other.came_from for key, other in pieces.items()}
    return pieces[holder_of(origins, piece.id)]
