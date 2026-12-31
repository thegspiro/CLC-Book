"""The outline: every change to it, and the undoing of each.

A change is one transaction. Outline() locks everything (see pieces.py), its public methods each
make one change, and each ends in _finish(), which compares the rows with how they were and
stores the way back.

The way back, in outline_steps.undo:

    pieces  {id: {before, after}}: the columns that changed, but for the position
    moved   [id]: pieces that got a new place in a list
    order   [[place, part_id, [ids]]]: how each list that changed was ordered, but for the trash
    texts   {id: {version, after}}: the version that holds the earlier text, and a fingerprint
            of the text this step made. No version if only a status, a note, or tags in it
            changed: no words did, so none is kept, and by_ids is the way back
    made    {id: {title, status, note, text}}: pieces this step made, the text as a fingerprint
    went    [[from, heading, to, heading]]: the headings that went from one piece to another, and
            their ids there; null for the title of a piece, and all before its first heading
    where   {id: [place, part_id, joined]}: where it left every piece named above
    by_ids  another way to undo a move, a new name, status, or note, an added section, tags,
            or photos, for when the texts have been written in since

Before it changes anything, undoing checks that every piece is where the step left it and says
what the step made it say, and that what it would go back into is there. If every text is as
the step left it, undoing gives back exactly the one before. The fingerprint tells that, and not
the revision, because undoing a later step brings back the same text under a higher revision. If
a text has changed, by_ids is used, or the answer is changed_since. Nothing is overwritten that
the step did not itself write.

A piece that goes into another is hidden: see hidden.py for what that is, and for the rule that
_carry() and _settle() keep. Undoing a step carries back whatever hangs on what goes back, also
what was hidden after the step, and so is not named in it.

Deleting for good, or after 30 days, takes steps out of the history: those that name the piece,
and every older one that touched a piece which a removed one had changed, since it was made for
a state that can no longer be reached by undoing.
"""

import logging
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from typing import Any, Literal, NoReturn

from sqlalchemy import delete, select, true
from sqlalchemy.orm import Session

from clcbook.audit import record
from clcbook.errors import ApiError
from clcbook.models import (
    Import,
    OutlineStep,
    Piece,
    PieceKind,
    PieceStatus,
    PieceVersion,
    Place,
    Role,
    User,
    VersionReason,
)
from clcbook.writing import find, headings, mentions
from clcbook.writing.document import (
    EMPTY,
    Block,
    Doc,
    DocumentError,
    new_id,
    photo_blocks,
    plain_text,
    put,
    tag_marks,
    take,
    with_blocks,
    with_new_ids,
)
from clcbook.writing.headings import TITLE_LENGTH
from clcbook.writing.hidden import (
    Spot,
    carried,
    holder_of,
    hung_on,
    is_hidden,
    mended,
    settled,
    spots,
)
from clcbook.writing.pieces import (
    Person,
    change_text,
    checked,
    end_editing,
    fingerprint,
    is_with_other,
    keep_version,
    lock_outline,
)

_log = logging.getLogger("clcbook")

TRASH_LIFE = timedelta(days=30)
KEEP_STEPS = 100  # and all the steps of tags since the oldest of them
_COLUMNS = ("kind", "place", "part_id", "title", "status", "note", "trashed_at", "came_from")
# What a contributor's change may touch besides a text.
_OWN = frozenset({"title", "status", "note"})
_ENUMS = {"kind": PieceKind, "place": Place, "status": PieceStatus}

# What the step was. The screen has the words for each.
Code = Literal[
    "add",
    "rename",
    "status",
    "note",
    "move",
    "reshape",
    "combine",
    "split",
    "trash",
    "put_back",
    "import",
    "take_out",
    "replace",
    "tag",
    "photos",
]
# What these put into the texts is taken out by its ids, wherever it is now.
_BY_IDS_ONLY = ("tag", "photos")
Undo = dict[str, Any]
Group = tuple[Place, int | None]


@dataclass(frozen=True)
class Item:
    """A piece, or a section or topic in one."""

    piece_id: int
    heading_id: str | None = None


@dataclass(frozen=True)
class Incoming:
    """A piece out of a Word file, on its way to the end of its list."""

    kind: PieceKind
    place: Place
    title: str
    text: Doc


FROM_WORD = "From the Word file"  # the name of the first version of each


def not_possible() -> NoReturn:
    raise ApiError(409, "not_possible")


def not_found() -> NoReturn:
    raise ApiError(404, "not_found")


def _changed_since() -> NoReturn:
    raise ApiError(409, "changed_since")


def is_expired(piece: Piece, now: datetime) -> bool:
    return piece.trashed_at is not None and piece.trashed_at <= now - TRASH_LIFE


def text_of(piece: Piece) -> Doc:
    if piece.text is None:  # a part
        not_possible()
    return piece.text


def members(pieces: Iterable[Piece], place: Place, part_id: int | None = None) -> list[Piece]:
    """One list of the outline, in order. Parts and chapters without one share a list."""
    found = [p for p in pieces if p.place == place and p.part_id == part_id and not is_hidden(p)]
    return sorted(found, key=lambda piece: (piece.position, piece.id))


def chapters(pieces: Iterable[Piece]) -> list[Piece]:
    """The chapters of the book in reading order, which is the order of their numbers."""
    every = list(pieces)
    result: list[Piece] = []
    for entry in members(every, Place.BODY):
        is_part = entry.kind == PieceKind.PART
        result += members(every, Place.BODY, entry.id) if is_part else [entry]
    return result


def newest_step(db: Session) -> OutlineStep | None:
    newest = select(OutlineStep).where(OutlineStep.undone_at.is_(None))
    return db.scalars(newest.order_by(OutlineStep.id.desc()).limit(1)).first()


def may_undo(step: OutlineStep, user_id: int, is_admin: bool) -> bool:
    """An admin may undo anything; a contributor, what they did themselves within a chapter, and
    the tags they put on in several at once."""
    if is_admin:
        return True
    undo = step.undo
    changed = {
        key: change
        for key, change in undo["pieces"].items()
        # A hidden piece that is under another heading now, but in the same piece, is no change
        # that anyone made.
        if not (change["before"].keys() == {"came_from"} and _is_joined_alike(change))
    }
    return (
        step.user_id == user_id
        and not undo["made"]
        and not undo["order"]
        and (len(changed.keys() | undo["texts"].keys()) == 1 or step.label == "tag")
        and all(change["before"].keys() <= _OWN for change in changed.values())
    )


def _is_joined_alike(change: dict[str, Any]) -> bool:
    before, after = (change[when]["came_from"] or {} for when in ("before", "after"))
    return "joined" in before and before["joined"] == after.get("joined")


def _columns(piece: Piece) -> dict[str, Any]:
    """As they are stored in a step."""
    values = {name: getattr(piece, name) for name in _COLUMNS}
    if piece.trashed_at is not None:
        values["trashed_at"] = piece.trashed_at.isoformat()
    return values


def _where(piece: Piece) -> list[Any]:
    return [piece.place, piece.part_id, (piece.came_from or {}).get("joined")]


def _changed_by(undo: Undo) -> set[int]:
    """The pieces that a step changed, moved, or made."""
    return {int(key) for key in undo["where"]}


def _named_by(undo: Undo) -> set[int]:
    """Those, and the parts and pieces they were in, before and after."""
    around = [name for _, *names in undo["where"].values() for name in names]
    for change in undo["pieces"].values():
        before = change["before"]
        around += [before.get("part_id"), (before.get("came_from") or {}).get("joined")]
    return _changed_by(undo) | {piece_id for piece_id in around if piece_id is not None}


def _state(piece: Piece) -> dict[str, Any]:
    """What a piece says, to see later whether anyone has changed it."""
    return {
        "title": piece.title,
        "status": piece.status,
        "note": piece.note,
        "text": fingerprint(piece.text),
    }


def _spot(doc: Doc, level: int, before: str | None) -> None:
    """Refuses a place where a heading of this level would change what is around it.

    A section before a topic would take that topic. A topic needs a section, or other topics,
    to stand among.
    """
    found = headings.levels(doc)
    ids = [heading_id for heading_id, _ in found]
    if before is not None and before not in ids:
        not_found()
    index = len(ids) if before is None else ids.index(before)
    before_topic = index < len(ids) and found[index][1] == 2
    if (level == 1 and before_topic) or (level == 2 and index == 0 and not before_topic):
        not_possible()


def _cut(doc: Doc, heading_id: str) -> tuple[Doc, list[Block], str | None]:
    """take(), and the id of the heading that came after."""
    ids = [found for found, _ in headings.levels(doc)]
    rest, blocks = take(doc, heading_id)
    after = ids.index(heading_id) + sum(block["type"] == "heading" for block in blocks)
    return rest, blocks, ids[after] if after < len(ids) else None


def _insert(
    doc: Doc, blocks: list[Block], before: str | None, *, moved: bool = False
) -> tuple[Doc, dict[str, str]]:
    """put(), and the id that each heading of the blocks has now. The first is the first."""
    there = {heading_id for heading_id, _ in headings.levels(doc)}
    result = put(doc, blocks, before, moved=moved)
    now = [found for found, _ in headings.levels(result) if found not in there]
    return result, dict(zip(_heading_ids(blocks), now, strict=True))


def _heading_ids(blocks: list[Block]) -> list[str]:
    return [block["attrs"]["id"] for block in blocks if block["type"] == "heading"]


class Outline:
    """The outline while one person changes it. Make one change with each."""

    def __init__(self, db: Session, user: User, now: datetime, ip: str | None = None) -> None:
        self.db = db
        self.user_id = user.id  # read before the lock, which begins a new transaction
        self.is_admin = user.role == Role.ADMIN
        self.now = now
        self.ip = ip
        self.put_back_in: Literal[Place.LOOSE] | None = None
        self.tags_left: int | None = None  # by undoing: what somebody has changed since
        self.photos_left: int | None = None  # the same
        self.pieces = {piece.id: piece for piece in lock_outline(db)}
        self._old_texts: dict[int, Doc] = {}
        self._mend()
        self._empty_trash()
        self._before = {key: _columns(piece) for key, piece in self.pieces.items()}
        self._orders = self._current_orders()
        self._versions: dict[int, PieceVersion | None] = {}  # of the texts it has changed
        self._moved: set[int] = set()
        self._went: dict[Spot, Spot] = {}
        self._by_ids: dict[str, Any] | None = None
        self._added: Spot | None = None

    @property
    def made(self) -> Spot | None:
        """What was added, or what became something with another id, by the id it has now."""
        return self._added or next(iter(self._went.values()), None)

    # --- finding, and refusing

    def _admin_only(self) -> None:
        if not self.is_admin:
            raise ApiError(403, "not_allowed")

    def _seen(self, piece_id: int) -> Piece:
        piece = self.pieces.get(piece_id)
        if piece is None or is_hidden(piece):
            not_found()
        return piece

    def _open(self, piece_id: int) -> Piece:
        """A piece that may be changed: not one in the trash."""
        piece = self._seen(piece_id)
        if piece.place == Place.TRASH:
            not_possible()
        return piece

    def _free(self, piece: Piece) -> None:
        """Refuses what somebody else is writing in: a tag is no reason to stop them. By the same
        rule as in texts.py, but an admin does not take it over here either."""
        if is_with_other(piece, Person(self.user_id, self.is_admin), self.now):
            raise ApiError(409, "still_writing", piece.id)

    def _heading(self, piece: Piece, heading_id: str) -> Block:
        return headings.find(text_of(piece), heading_id)

    # --- the lists

    def _members(self, place: Place, part_id: int | None = None) -> list[Piece]:
        return members(self.pieces.values(), place, part_id)

    def _current_orders(self) -> dict[Group, list[int]]:
        groups = {(p.place, p.part_id) for p in self.pieces.values() if not is_hidden(p)}
        return {group: [piece.id for piece in self._members(*group)] for group in groups}

    def _number(self) -> None:
        """Positions from 0 in every list, with no gaps."""
        for group in {(p.place, p.part_id) for p in self.pieces.values()}:
            for position, piece in enumerate(self._members(*group)):
                piece.position = position

    def _next(self, piece: Piece) -> Piece | None:
        row = self._members(piece.place, piece.part_id)
        index = row.index(piece) + 1
        return row[index] if index < len(row) else None

    def _place(self, piece: Piece, place: Place, part_id: int | None, before: int | None) -> None:
        """Puts a piece in a list, before that one or at the end, if it may be there."""
        if part_id is not None:
            part = self._open(part_id)
            if part.kind != PieceKind.PART or place != Place.BODY:
                not_possible()
        if piece.kind == PieceKind.PART:
            if place not in (Place.BODY, Place.TRASH) or part_id is not None:
                not_possible()
        elif place in (Place.FRONT, Place.BACK):
            piece.kind = PieceKind.PAGE
        elif place == Place.BODY:
            piece.kind = PieceKind.CHAPTER
        if before == piece.id:
            if (piece.place, piece.part_id) != (place, part_id):
                not_possible()
            return
        row = [other for other in self._members(place, part_id) if other is not piece]
        index = len(row)
        if before is not None:
            other = self._seen(before)
            if other not in row:
                not_possible()
            index = row.index(other)
        piece.place, piece.part_id = place, part_id
        self._moved.add(piece.id)
        row.insert(index, piece)
        for position, other in enumerate(row):
            other.position = position

    # --- the rows

    def write(self, piece: Piece, new: Doc, *, words_change: bool = True) -> None:
        """Changes a text: keeps the one before, if its words change, and ends the editing."""
        if new == piece.text:
            return
        ready = checked(new)
        self._old_texts.setdefault(piece.id, text_of(piece))
        if piece.id not in self._versions:
            self._versions[piece.id] = (
                keep_version(self.db, piece, VersionReason.OUTLINE, self.user_id, self.now)
                if words_change
                else None
            )
        change_text(piece, ready, self.user_id, self.now)
        end_editing(piece)

    def _make(self, kind: PieceKind, whole: headings.Whole, text: Doc | None) -> Piece:
        """A new piece. It is nowhere until it is given a place."""
        piece = Piece(
            kind=kind,
            place=Place.LOOSE,
            part_id=None,
            position=len(self.pieces),  # the end
            title=whole.title,
            status=PieceStatus(whole.status),
            note=whole.note,
            text=None,
            words=0,
            revision=0,
            updated_at=self.now,
            updated_by=self.user_id,
        )
        if text is not None:
            change_text(piece, checked(text), self.user_id, self.now)
        self.db.add(piece)
        self.db.flush()
        self.pieces[piece.id] = piece
        return piece

    def _hide(self, piece: Piece, spot: Spot) -> None:
        """For a piece whose words are now in another one, there. Its versions stay with it."""
        piece.place, piece.part_id, piece.position = Place.TRASH, None, 0
        piece.trashed_at = None
        piece.came_from = hung_on(spot)
        end_editing(piece)

    def _origins(self) -> dict[int, dict[str, Any] | None]:
        return {key: piece.came_from for key, piece in self.pieces.items()}

    def _carry(self, went: Mapping[Spot, Spot]) -> None:
        """These headings went from one piece to another, and what hangs on them goes along."""
        for key, came_from in carried(self._origins(), went).items():
            self.pieces[key].came_from = came_from

    def _settle(self) -> None:
        """The end of every change: each hidden piece is somewhere that is there."""
        settling = settled(self._origins(), self._old_texts, self._visible_texts())
        for key, came_from in settling.items():
            self.pieces[key].came_from = came_from

    def _visible_texts(self) -> dict[int, Doc]:
        """Of every piece that others may hang on. Those in the trash come last."""
        found = {
            key: piece.text
            for key, piece in self.pieces.items()
            if piece.text is not None and not is_hidden(piece)
        }
        in_trash = {key: self.pieces[key].place == Place.TRASH for key in found}
        return dict(sorted(found.items(), key=lambda entry: (in_trash[entry[0]], entry[0])))

    def _mend(self) -> None:
        """For rows that were wrong before this change. It is no part of the step."""
        for key, came_from in mended(self._origins(), self._visible_texts()).items():
            piece = self.pieces[key]
            piece.came_from = came_from
            if came_from is None:
                piece.place, piece.part_id, piece.trashed_at = Place.LOOSE, None, None
                piece.position = len(self.pieces)  # the end
                if piece.text is None:  # a part cannot be loose
                    piece.kind, piece.text = PieceKind.CHAPTER, EMPTY
            where = "a loose piece" if came_from is None else f"in piece {came_from['joined']}"
            _log.warning("hidden piece %s hung on nothing that can be seen; now %s", key, where)

    def _remove(self, piece: Piece, action: str, by: int | None) -> None:
        """Deletes for good, with what went into it, and with the steps that would need it."""
        origins = self._origins()
        gone = {key for key in origins if holder_of(origins, key) == piece.id}
        for key in sorted(gone):
            other = self.pieces[key]
            detail = {"piece_id": str(key), "title_length": str(len(other.title))}
            record(self.db, action, by, self.ip if by else None, detail)
        self._forget(gone)
        for key in gone:
            self._drop(self.pieces[key])
        self._settle()

    def _forget(self, gone: set[int]) -> None:
        """Takes out the steps that name these pieces, and the older ones that hang on those."""
        chain = set(gone)
        for step in reversed(self._live_steps()):
            # These need no piece.
            if step.label not in _BY_IDS_ONLY and _named_by(step.undo) & chain:
                chain |= _changed_by(step.undo)
                self.db.delete(step)
        self.db.flush()

    def _live_steps(self) -> list[OutlineStep]:
        """Oldest first."""
        live = select(OutlineStep).where(OutlineStep.undone_at.is_(None))
        return sorted(self.db.scalars(live), key=lambda step: step.id)

    def _drop(self, piece: Piece) -> None:
        del self.pieces[piece.id]
        self.db.delete(piece)
        self.db.flush()

    def _empty_trash(self) -> None:
        for piece in list(self.pieces.values()):
            if piece.id in self.pieces and is_expired(piece, self.now):
                self._remove(piece, "piece_expired", None)
        self._number()

    # --- turning sections into pieces and back

    def _cut_out(
        self, piece: Piece, heading_id: str, place: Place, part_id: int | None, before: int | None
    ) -> Piece:
        """A section or topic becomes a piece of its own."""
        rest, blocks, _ = _cut(text_of(piece), heading_id)
        made = self._stand_alone(piece, blocks, PieceKind.PAGE)
        self._place(made, place, part_id, before)
        self.write(piece, rest)
        return made

    def _stand_alone(self, source: Piece, blocks: list[Block], kind: PieceKind) -> Piece:
        whole = headings.from_heading(blocks)
        made = self._make(kind, whole, whole.text)
        head, *others = _heading_ids(blocks)
        self._went = {(source.id, head): (made.id, None)}
        self._went |= {(source.id, other): (made.id, other) for other in others}
        self._carry(self._went)
        return made

    def _put_into(
        self,
        piece: Piece,
        target: Piece,
        before: str | None,
        level: int = 1,
        heading_id: str = "",
        *,
        moved: bool = False,
    ) -> None:
        """A piece becomes a section, or a topic again, of another one. `moved` is for put(): it
        was in that text before."""
        if piece is target or piece.kind == PieceKind.PART:
            not_possible()
        _spot(text_of(target), level, before)
        blocks = headings.to_heading(
            piece.title, piece.status, piece.note, text_of(piece), level, heading_id or new_id()
        )
        text, ids = _insert(text_of(target), blocks, before, moved=moved)
        self.write(target, text)
        head, *others = ids
        self._went = {(piece.id, None): (target.id, ids[head])}
        self._went |= {(piece.id, other): (target.id, ids[other]) for other in others}
        self._carry(self._went)
        self._hide(piece, (target.id, ids[head]))

    # --- the changes

    def add_piece(
        self, kind: PieceKind, place: Place, title: str, part_id: int | None, before: int | None
    ) -> None:
        self._admin_only()
        if kind == PieceKind.CHAPTER and place in (Place.FRONT, Place.BACK):
            not_possible()
        if kind == PieceKind.PAGE and place == Place.BODY:
            not_possible()
        whole = headings.Whole(title, PieceStatus.NOT_STARTED, "", EMPTY)
        piece = self._make(kind, whole, None if kind == PieceKind.PART else EMPTY)
        self._place(piece, place, part_id, before)
        self._added = (piece.id, None)
        self._finish("add")

    def add_from_version(self, version_id: int) -> int:
        """A loose piece with the text of an earlier version, wherever that is. Its id."""
        self._admin_only()
        version = self.db.get(PieceVersion, version_id)
        if version is None or version.piece_id not in self.pieces:
            not_found()
        # New ids: it may come to stand beside what it is a copy of, and its marks count apart.
        text = {"type": "doc", "content": with_new_ids(version.text["content"])}
        whole = headings.Whole(version.title, PieceStatus.NOT_STARTED, "", text)
        piece = self._make(PieceKind.PAGE, whole, text)
        self._place(piece, Place.LOOSE, None, None)
        self._added = (piece.id, None)
        self._finish("add")
        return piece.id

    def bring_in(self, pieces: Sequence[Incoming]) -> list[int]:
        """Adds what was in a Word file, all in one step. The ids, in the same order."""
        self._admin_only()
        ids = []
        for each in pieces:
            whole = headings.Whole(each.title, PieceStatus.DRAFTING, "", each.text)
            piece = self._make(each.kind, whole, each.text)
            self._place(piece, each.place, None, None)
            # A version with a name stays for good, and the places of what is still kept beside
            # the import are places in this one.
            reason = VersionReason.NAMED
            keep_version(self.db, piece, reason, self.user_id, self.now, name=FROM_WORD)
            ids.append(piece.id)
        self._finish("import")
        return ids

    def take_out(self, piece_ids: Sequence[int]) -> None:
        """Puts these in the trash, all in one step."""
        self._admin_only()
        # The last first, so that each is put back before one that is still there, and not before
        # one that went with it.
        for piece_id in reversed(piece_ids):
            self._trash_piece(self._open(piece_id))
        self._finish("take_out")

    def add_section(self, piece_id: int, title: str, level: int, before: str | None) -> None:
        piece = self._open(piece_id)
        _spot(text_of(piece), level, before)
        blocks = headings.new_section(level, new_id(), title)
        text, ids = _insert(text_of(piece), blocks, before)
        self.write(piece, text)
        self._added = (piece.id, next(iter(ids.values())))
        self._by_ids = {
            "way": "unadd",
            "piece": piece.id,
            "heading": self._added[1],
            "added": fingerprint(blocks),
        }
        self._finish("add")

    def change_item(
        self, item: Item, title: str | None, status: PieceStatus | None, note: str | None
    ) -> None:
        piece = self._open(item.piece_id)
        given = {"title": title, "status": status, "note": note}
        changes = {name: value for name, value in given.items() if value is not None}
        if item.heading_id is None:
            if piece.kind == PieceKind.PART:
                self._admin_only()
            changes = {k: value for k, value in changes.items() if getattr(piece, k) != value}
            for name, value in changes.items():
                setattr(piece, name, value)
        else:
            text = text_of(piece)
            block = self._heading(piece, item.heading_id)
            has = {"title": plain_text(block.get("content", []), " ")} | block["attrs"]
            changes = {k: value for k, value in changes.items() if has[k] != value}
            if "title" in changes:
                text = headings.rename(text, item.heading_id, changes["title"])
            attrs = {k: str(value) for k, value in changes.items() if k != "title"}
            text = headings.replace(text, item.heading_id, attrs=attrs)
            before = _heading_state(block, changes)
            after = _heading_state(headings.find(text, item.heading_id), changes)
            self.write(piece, text, words_change="title" in changes)
            self._by_ids = {
                "way": "heading",
                "piece": piece.id,
                "heading": item.heading_id,
                "before": before,
                "after": after,
            }
        code: Code = "rename" if "title" in changes else "status" if "status" in changes else "note"
        self._finish(code)

    def replace(
        self, query: find.Query, new: str, chosen: Mapping[int, tuple[str, Sequence[int]]]
    ) -> None:
        """Replaces these matches in each piece, or none at all. With them comes the state in
        which the piece was when they were counted: see find.py."""
        self._admin_only()
        for piece_id, (state, numbers) in chosen.items():
            piece = self._open(piece_id)
            if find.state_of(piece.title, piece.revision) != state:
                _changed_since()
            try:
                title, text = find.replace(query, new, piece.title, piece.text, numbers)
            except find.NothingLeftError:
                raise ApiError(409, "nothing_left") from None
            except IndexError:
                not_possible()
            if title != piece.title:
                title = title.strip()
                if len(title) > TITLE_LENGTH:
                    not_possible()
                piece.title = title
            if text is not None:
                self.write(piece, text)
        self._finish("replace")

    def tag(self, chosen: Mapping[int, tuple[str, Sequence[mentions.Tagging]]]) -> None:
        """Puts these tags on in each piece, or none at all. With them comes the state in which
        the piece was when it was looked through, as for replace()."""
        ends = mentions.in_use(self.db)
        counted: dict[int, list[mentions.Tagging]] = {}
        for piece_id, (state, places) in chosen.items():
            piece = self._open(piece_id)
            self._free(piece)
            if find.state_of(piece.title, piece.revision) != state:
                _changed_since()
            try:
                # One that was merged since stands for the other. If it was removed, nobody would
                # see what they have said yes to.
                now = [replace(one, subject_id=ends[one.subject_id]) for one in places]
                counted[piece_id] = mentions.counted_here(text_of(piece), now)
            except KeyError:
                raise ApiError(409, "subject_removed") from None
            except IndexError:
                not_possible()
        self.put_tags(counted)

    def put_tags(self, chosen: Mapping[int, Sequence[mentions.Tagging]]) -> None:
        """The same for places in the texts as they are now, counted as they count here."""
        made: dict[str, dict[str, int]] = {}
        subs: dict[str, str] = {}
        instead: dict[str, list[dict[str, Any]]] = {}
        ends = mentions.in_use(self.db)
        for piece_id, places in chosen.items():
            piece = self._open(piece_id)
            self._free(piece)
            text = text_of(piece)
            there = {attrs["id"] for _, attrs in tag_marks(text["content"])}
            try:
                tagged, old = mentions.put_tags_over(text, places, ends)
            except IndexError:
                not_possible()
            self.write(piece, tagged, words_change=False)
            instead |= old
            new = [
                attrs for _, attrs in tag_marks(tagged["content"])
                if attrs["id"] not in there
            ]  # fmt: skip
            made[str(piece_id)] = {attrs["id"]: attrs["subject_id"] for attrs in new}
            subs |= {attrs["id"]: attrs["sub"] for attrs in new if attrs["sub"]}
        self._by_ids = {"way": "untag", "tags": made, "subs": subs, "instead": instead}
        self._finish("tag")

    def put_photos(
        self, chosen: Mapping[int, Sequence[tuple[int, Block]]], import_id: int, numbers: list[int]
    ) -> None:
        """Puts these pictures of a Word file where they stood: each before the block of the text
        that has this number now."""
        self._admin_only()
        made: dict[str, Any] = {}
        for piece_id, blocks in chosen.items():
            piece = self._open(piece_id)
            self.write(piece, with_blocks(text_of(piece), blocks))
            made |= {block["attrs"]["id"]: block["attrs"] for _, block in blocks}
        self._by_ids = {"way": "unput", "photos": made, "import": import_id, "numbers": numbers}
        self._finish("photos")

    def move(
        self,
        item: Item,
        place: Place | None,
        part_id: int | None,
        piece_id: int | None,
        before: int | str | None,
    ) -> None:
        piece = self._seen(item.piece_id)
        if item.heading_id is None or place or part_id or piece_id not in (None, piece.id):
            self._admin_only()
        piece = self._open(piece.id)
        if place is None and part_id is not None:
            place = Place.BODY
        if piece_id is not None or (place is None and item.heading_id is not None):
            if isinstance(before, int):
                not_found()
            target = self._open(piece.id if piece_id is None else piece_id)
            if item.heading_id is None:
                self._put_into(piece, target, before)
            else:
                self._move_heading(piece, item.heading_id, target, before)
        else:
            if isinstance(before, str):
                not_found()
            if place is None:
                if before is None:
                    not_possible()
                beside = self._open(before)
                place, part_id = beside.place, beside.part_id
            if item.heading_id is None:
                self._place(piece, place, part_id, before)
            else:
                self._cut_out(piece, item.heading_id, place, part_id, before)
        self._finish("move")

    def _move_heading(
        self, source: Piece, heading_id: str, target: Piece, before: str | None
    ) -> None:
        text_of(target)  # not a part
        level = self._heading(source, heading_id)["attrs"]["level"]
        rest, blocks, after = _cut(text_of(source), heading_id)
        if source is target and before in (heading_id, after):
            return
        if source is target and before in {b["attrs"]["id"] for b in blocks if "attrs" in b}:
            not_possible()  # into itself
        onto = rest if source is target else text_of(target)
        _spot(onto, level, before)
        text, ids = _insert(onto, blocks, before, moved=source is target)
        if source is not target:
            self.write(source, rest)
            self._went = {(source.id, old): (target.id, new) for old, new in ids.items()}
            self._carry(self._went)
        self.write(target, text)
        self._by_ids = {
            "way": "move",
            "piece": target.id,
            "heading": ids[heading_id],
            "to": source.id,
            "before": after,
        }

    def reshape(self, item: Item, into: Literal["topic", "section", "chapter", "loose"]) -> None:
        piece = self._seen(item.piece_id)
        if item.heading_id is None or into in ("chapter", "loose"):
            self._admin_only()
        piece = self._open(piece.id)
        if item.heading_id is None:
            if into not in ("chapter", "loose"):
                not_possible()  # which chapter? That is a move, or combining.
            place = Place.BODY if into == "chapter" else Place.LOOSE
            if piece.place != place:
                self._place(piece, place, None, None)
        elif into == "chapter":
            after = self._next(piece) if piece.place == Place.BODY else None
            part_id = piece.part_id if piece.place == Place.BODY else None
            before = after.id if after else None
            self._cut_out(piece, item.heading_id, Place.BODY, part_id, before)
        elif into == "loose":
            self._cut_out(piece, item.heading_id, Place.LOOSE, None, None)
        else:
            self._relevel(piece, item.heading_id, 1 if into == "section" else 2)
        self._finish("reshape")

    def _relevel(self, piece: Piece, heading_id: str, level: int) -> None:
        text = text_of(piece)
        self._heading(piece, heading_id)
        if level == 2 and headings.levels(text)[0][0] == heading_id:
            not_possible()  # no section before it to be a topic of
        self.write(piece, headings.replace(text, heading_id, attrs={"level": level}))

    def combine(self, item: Item) -> None:
        """Joins it to the one before: a chapter as a section, a section as a topic, and a topic
        as text."""
        piece = self._seen(item.piece_id)
        if item.heading_id is None:
            self._admin_only()
            piece = self._open(piece.id)
            if piece.kind == PieceKind.PART:
                not_possible()
            is_body = piece.place == Place.BODY
            row = chapters(self.pieces.values()) if is_body else self._members(piece.place)
            index = row.index(piece)
            if index == 0:
                not_possible()
            self._put_into(piece, row[index - 1], None)
        else:
            piece = self._open(piece.id)
            if self._heading(piece, item.heading_id)["attrs"]["level"] == 1:
                self._relevel(piece, item.heading_id, 2)
            else:
                self.write(piece, headings.fold(text_of(piece), item.heading_id))
        self._finish("combine")

    def split(self, item: Item, heading_id: str) -> None:
        """All from that heading on becomes a piece of its own, right after this one."""
        self._admin_only()
        piece = self._open(item.piece_id)
        if item.heading_id is not None:
            not_possible()
        text = text_of(piece)
        index = text["content"].index(self._heading(piece, heading_id))
        if index == 0:
            not_possible()
        made = self._stand_alone(piece, text["content"][index:], piece.kind)
        after = self._next(piece)
        self._place(made, piece.place, piece.part_id, after.id if after else None)
        self.write(piece, {"type": "doc", "content": text["content"][:index]})
        self._finish("split")

    def trash(self, item: Item) -> None:
        self._admin_only()
        piece = self._open(item.piece_id)
        if item.heading_id is None:
            self._trash_piece(piece)
        else:
            self._trash_section(piece, item.heading_id)
        self._finish("trash")

    def _trash_piece(self, piece: Piece) -> None:
        after = self._next(piece)
        came_from = {
            "place": piece.place,
            "part_id": piece.part_id,
            "before": after.id if after else None,
        }
        if piece.kind == PieceKind.PART:
            for chapter in self._members(Place.BODY, piece.id):
                self._place(chapter, Place.BODY, None, piece.id)
        self._place(piece, Place.TRASH, None, None)
        piece.trashed_at = self.now
        piece.came_from = came_from
        end_editing(piece)

    def _trash_section(self, piece: Piece, heading_id: str) -> None:
        level = self._heading(piece, heading_id)["attrs"]["level"]
        _, _, after = _cut(text_of(piece), heading_id)
        made = self._cut_out(piece, heading_id, Place.TRASH, None, None)
        made.trashed_at = self.now
        made.came_from = {
            "piece_id": piece.id,
            "before": after,
            "level": level,
            "heading_id": heading_id,
        }

    def put_back(self, item: Item) -> None:
        """Returns it to the chapter or list it was in, before the same neighbor if that is
        still there and else at the end. If the chapter or part is gone, it becomes loose."""
        self._admin_only()
        piece = self._seen(item.piece_id)
        if piece.place != Place.TRASH or item.heading_id is not None:
            not_possible()
        came_from = piece.came_from or {}
        if "piece_id" not in came_from or not self._return_section(piece, came_from):
            self._return_piece(piece, came_from)
        piece.trashed_at = None
        self._finish("put_back")

    def _return_section(self, piece: Piece, came_from: dict[str, Any]) -> bool:
        target = self.pieces.get(came_from["piece_id"])
        if target is None or target.place == Place.TRASH or target.text is None:
            return False
        level = came_from["level"]
        # Restoring an earlier version may have brought it, or a topic of it, back already. Then
        # this one is another, and so are its tags.
        own = {came_from["heading_id"], *_heading_ids(text_of(piece)["content"])}
        moved = own.isdisjoint(_heading_ids(target.text["content"]))
        for before in (came_from["before"], None):
            try:
                _spot(target.text, level, before)
            except ApiError:
                continue
            self._put_into(piece, target, before, level, came_from["heading_id"], moved=moved)
            return True
        return False

    def _return_piece(self, piece: Piece, came_from: dict[str, Any]) -> None:
        place, part_id = Place(came_from.get("place", Place.LOOSE)), came_from.get("part_id")
        part = self.pieces.get(part_id) if part_id is not None else None
        if "place" not in came_from or (
            part_id is not None and (part is None or part.place != Place.BODY)
        ):
            place, part_id = Place.LOOSE, None
            self.put_back_in = Place.LOOSE
        before = came_from.get("before") if self.put_back_in is None else None
        if before not in {other.id for other in self._members(place, part_id)}:
            before = None
        piece.came_from = None
        self._place(piece, place, part_id, before)

    def delete_for_good(self, piece_id: int) -> None:
        self._admin_only()
        piece = self._seen(piece_id)
        if piece.place != Place.TRASH:
            not_possible()
        self._remove(piece, "piece_deleted", self.user_id)
        self._number()
        self.db.flush()

    # --- the way back

    def _finish(self, code: Code) -> None:
        """Numbers the lists again, and stores how to undo what was done, if anything was."""
        self._settle()
        self._number()
        self.db.flush()
        undo: Undo = {
            "pieces": {},
            "moved": sorted(self._moved),
            "order": [],
            "texts": {},
            "made": {},
            "went": [[*old, *new] for old, new in self._went.items()],
            "by_ids": self._by_ids,
        }
        for key, piece in self.pieces.items():
            if key not in self._before:
                undo["made"][str(key)] = _state(piece)
                continue
            before, after = self._before[key], _columns(piece)
            changed = [name for name in _COLUMNS if before[name] != after[name]]
            if changed:
                undo["pieces"][str(key)] = {
                    "before": {name: before[name] for name in changed},
                    "after": {name: after[name] for name in changed},
                }
        orders = self._current_orders()
        for (place, part_id), ids in self._orders.items():
            if place != Place.TRASH and orders.get((place, part_id)) != ids:
                undo["order"].append([place, part_id, ids])
        for key, version in self._versions.items():
            undo["texts"][str(key)] = {
                "version": version.id if version else None,
                "after": fingerprint(self.pieces[key].text),
            }
        if not any(undo[name] for name in ("pieces", "order", "texts", "made")):
            return
        touched = {*map(int, (*undo["pieces"], *undo["texts"], *undo["made"])), *self._moved}
        undo["where"] = {str(key): _where(self.pieces[key]) for key in sorted(touched)}
        self.db.add(OutlineStep(at=self.now, user_id=self.user_id, label=code, undo=undo))
        self.db.flush()
        self._trim_steps()

    def _trim_steps(self) -> None:
        """Keeps the newest. Those of tags are not counted, as there can be hundreds in an hour,
        and one goes only when all that is older has gone: a text with a tag that no step can take
        off again would stand in the way of the steps before it."""
        is_other = OutlineStep.label != "tag"
        for undone, counted in (
            (OutlineStep.undone_at.is_(None), is_other),
            (OutlineStep.undone_at.is_not(None), true()),
        ):
            newest = select(OutlineStep.id).where(undone, counted).order_by(OutlineStep.id.desc())
            oldest = self.db.scalar(newest.offset(KEEP_STEPS - 1).limit(1))
            if oldest is not None:
                self.db.execute(delete(OutlineStep).where(undone, OutlineStep.id < oldest))

    def undo(self, step_id: int) -> None:
        """Undoes the newest step, wholly or not at all. It must be the one that is named: a
        request that is sent again, or from an old screen, must not undo another."""
        step = newest_step(self.db)
        if step is None or step.id != step_id:
            _changed_since()
        if not may_undo(step, self.user_id, self.is_admin):
            raise ApiError(403, "not_allowed")
        try:
            self._undo(step.label, step.undo)
        except DocumentError:
            _changed_since()
        self._settle()
        self._number()
        step.undone_at = self.now
        step.undo = {}
        self.db.flush()
        self._trim_steps()

    def _check_undo(self, undo: Undo) -> None:
        """Refuses unless all that the step touched is where it left it, and unless what that
        goes back into is there."""
        for key, where in undo["where"].items():
            piece = self.pieces.get(int(key))
            if piece is None or _where(piece) != where:
                _changed_since()
        for key, change in undo["pieces"].items():
            now = _columns(self.pieces[int(key)])
            for name, value in change["after"].items():
                # The time in the trash is not what anyone wrote, and undoing renews it. What a
                # hidden piece is joined to is in `where`; its heading may have gone since.
                if name == "trashed_at" or (name == "came_from" and "joined" in (value or {})):
                    continue
                if now[name] != value:
                    _changed_since()
            before = change["before"]
            joined = (before.get("came_from") or {}).get("joined")
            if joined is not None and joined not in self.pieces:
                _changed_since()
            if before.get("part_id") is not None:
                part = self.pieces.get(before["part_id"])
                if part is None or part.kind != PieceKind.PART:
                    _changed_since()
                # Where it will be, as this may be the step that put it in the trash.
                of_part = undo["pieces"].get(str(part.id), {"before": {}})["before"]
                if of_part.get("place", part.place) != Place.BODY:
                    _changed_since()

    def _undo(self, code: str, undo: Undo) -> None:
        how = undo["by_ids"]
        if how is not None and how["way"] == "untag":
            self._untag(how["tags"], how.get("subs", {}), how.get("instead", {}))
            return
        if how is not None and how["way"] == "unput":
            self._unput(how["photos"], how["import"], how["numbers"])
            return
        self._check_undo(undo)
        made = [self.pieces[int(key)] for key in undo["made"]]
        touched = [
            piece
            for piece, state in zip(made, undo["made"].values(), strict=True)
            if _state(piece) != state
        ]
        if code in ("add", "import") and made:
            for piece in made:
                self._unadd_piece(piece, piece in touched)
            return
        texts = {int(key): entry for key, entry in undo["texts"].items()}
        if touched or any(
            entry["version"] is None or fingerprint(self.pieces[key].text) != entry["after"]
            for key, entry in texts.items()
        ):
            if undo["by_ids"] is None:
                _changed_since()
            self._undo_by_ids(undo["by_ids"], undo["pieces"], undo["went"])
            return
        for key, entry in texts.items():
            version = self.db.get(PieceVersion, entry["version"])
            if version is None or version.piece_id != key:
                _changed_since()
            self.write(self.pieces[key], version.text)
        back: dict[Spot, Spot] = {(to, new): (source, old) for source, old, to, new in undo["went"]}
        self._carry(back)
        for piece in made:
            self._unmake(piece, back.get((piece.id, None), (next(iter(texts)), None)))
        self._restore_rows(undo)

    def _hang_back(self, changed: dict[str, Any], source: Piece, ids: Mapping[str, str]) -> None:
        """For what no longer hung on a heading of a moved section when that went back by ids. A
        save took the heading from it, and it has stayed behind. If another save brought the
        heading again, it is under that. If not, it goes with the rest of the section that it
        came with, unless its heading was only taken out of the section."""
        for key, change in changed.items():
            piece, before, after = (
                self.pieces[int(key)],
                change["before"]["came_from"],
                change["after"]["came_from"],
            )
            if before["joined"] != source.id or after["joined"] == source.id:
                continue
            now = piece.came_from or {}
            if after["heading"] in ids:
                piece.came_from = hung_on((source.id, ids[after["heading"]]))
            elif now["joined"] == after["joined"] and now["heading"] != after["heading"]:
                piece.came_from = hung_on((source.id, next(iter(ids.values()))))

    def _restore_rows(self, undo: Undo) -> None:
        moved = {key for key in undo["moved"] if key in self.pieces}
        for key, change in undo["pieces"].items():
            piece, before = self.pieces[int(key)], change["before"]
            for name, value in before.items():
                kind = _ENUMS.get(name)
                setattr(piece, name, kind(value) if kind else value)
            if "trashed_at" in before:
                # 30 new days, or it could be gone with the next look at the outline.
                piece.trashed_at = self.now if before["trashed_at"] else None
            if "place" in before or "part_id" in before:
                moved.add(piece.id)
                if piece.place == Place.TRASH:
                    end_editing(piece)
        for key in moved:
            self.pieces[key].position = len(self.pieces)  # the end, if no list says more
        for place, part_id, ids in undo["order"]:
            self._reorder(self._members(Place(place), part_id), ids, moved)

    def _reorder(self, row: list[Piece], ids: list[int], moved: set[int]) -> None:
        """Gives those that were moved their old places in a list, next to the same neighbors.
        The others stay as they are among themselves, whatever became of the list since."""
        result = [piece.id for piece in row if piece.id not in moved]
        back = {piece.id for piece in row} & moved
        for index in reversed(range(len(ids))):
            if ids[index] not in back:
                continue
            after = next((other for other in ids[index + 1 :] if other in result), None)
            before = next((other for other in reversed(ids[:index]) if other in result), None)
            if after is not None:
                result.insert(result.index(after), ids[index])
            elif before is not None:
                result.insert(result.index(before) + 1, ids[index])
            else:
                result.append(ids[index])
        for position, key in enumerate(result):
            self.pieces[key].position = position

    def _was_written_in(self, piece: Piece) -> bool:
        """Whether it has versions that hold more than what the outline itself moved."""
        other = PieceVersion.reason != VersionReason.OUTLINE
        found = select(PieceVersion.id).where(PieceVersion.piece_id == piece.id, other).limit(1)
        return self.db.scalar(found) is not None

    def _was_opened(self, piece: Piece) -> bool:
        """Whether anyone has it open, or ever had. A window that left, or whose token was ended,
        can still have words that are not here yet, so there must be a piece to send them to."""
        return piece.editor_hash is not None or piece.editor_seen_at is not None

    def _unadd_piece(self, piece: Piece, touched: bool) -> None:
        """Deletes it only if there is nothing in it. One made from a version began with words,
        and by now they may be nowhere else."""
        has_text = piece.text not in (None, EMPTY)
        hang_on_it = any(holder == piece.id for holder, _ in spots(self._origins()).values())
        holds = self._members(Place.BODY, piece.id) or hang_on_it
        is_kept = self._was_opened(piece) or self._was_written_in(piece)
        if touched or has_text or holds or is_kept:
            self._trash_piece(piece)
        else:
            self._drop(piece)

    def _unmake(self, piece: Piece, spot: Spot) -> None:
        """For a piece cut out of another, whose words are back there."""
        if self._was_opened(piece) or self._was_written_in(piece):
            self._hide(piece, spot)
        else:
            self._drop(piece)

    def _undo_by_ids(
        self, how: dict[str, Any], changed: dict[str, Any], went: list[list[Any]]
    ) -> None:
        """What hangs on a heading goes where that goes, and nothing else goes anywhere."""
        piece, heading_id = self.pieces[how["piece"]], how["heading"]
        text = text_of(piece)
        block = headings.find(text, heading_id)
        if how["way"] == "heading":
            if _heading_state(block, how["after"]) != how["after"]:
                _changed_since()
            attrs = {k: value for k, value in how["before"].items() if k != "title"}
            content = how["before"].get("title")
            new = headings.replace(text, heading_id, attrs=attrs, content=content)
            self.write(piece, new, words_change=content is not None)
            return
        rest, blocks, _ = _cut(text, heading_id)
        if how["way"] == "unadd":
            if fingerprint(blocks) == how["added"]:
                self.write(piece, rest)
            elif self.is_admin:
                self._trash_section(piece, heading_id)
            else:
                _changed_since()
            return
        source = self.pieces[how["to"]]
        onto = rest if source is piece else text_of(source)
        if blocks[0]["attrs"]["level"] == 1 and dict(headings.levels(onto)).get(how["before"]) == 2:
            _changed_since()  # it would take a topic that was not its own
        if source is not piece:
            # Restoring an earlier version, for one, brings the section back while it is here too.
            old_ids = {new: old for _, old, _, new in went}
            there = {found for found, _ in headings.levels(onto)}
            if any({found, old_ids.get(found)} & there for found in _heading_ids(blocks)):
                _changed_since()
        # They were in that text before, and so was a tag that runs on in it.
        restored, ids = _insert(onto, blocks, how["before"], moved=True)
        if source is not piece:
            self.write(piece, rest)
            self._carry({(piece.id, old): (source.id, new) for old, new in ids.items()})
            self._hang_back(changed, source, ids)
        self.write(source, restored)

    def _untag(
        self,
        tags: dict[str, dict[str, int]],
        subs: dict[str, str],
        instead: dict[str, list[dict[str, Any]]],
    ) -> None:
        """Takes off the tags of a step, wherever they are now: they may have been cut and pasted
        into another piece, or be in the trash. One that was taken off since is gone already. What
        somebody has made of one is theirs, and not of the step, so that one stays. `instead` are
        those that made way for one, which come back once none stands in their place."""
        made = {tag_id: subject_id for each in tags.values() for tag_id, subject_id in each.items()}
        found = [
            (piece, attrs)
            for piece in self.pieces.values()
            if piece.text is not None
            for _, attrs in tag_marks(piece.text["content"])
            if attrs["id"] in made
        ]
        changed = {
            attrs["id"] for _, attrs in found
            if (attrs["subject_id"], attrs["sub"], attrs["listed"])
            != (made[attrs["id"]], subs.get(attrs["id"], ""), True)
        }  # fmt: skip
        gone = made.keys() - changed
        back = mentions.coming_back(instead, (attrs["id"] for _, attrs in found), changed)
        for piece in {piece.id: piece for piece, attrs in found if attrs["id"] in gone}.values():
            self._free(piece)
            self.write(piece, mentions.without_tags(text_of(piece), gone, back), words_change=False)
        self.tags_left = len(changed)

    def _unput(self, made: dict[str, Any], import_id: int, numbers: list[int]) -> None:
        """Takes out the photos of a step, wherever they are now, as _untag() does with tags. One
        that somebody gave other words or another size stays. Nothing else in a text changes."""
        left = 0
        for piece in self.pieces.values():
            if piece.text is None:
                continue
            its = [one for one in photo_blocks(piece.text["content"]) if one["attrs"]["id"] in made]
            gone = [one for one in its if one["attrs"] == made[one["attrs"]["id"]]]
            left += len(its) - len(gone)
            if gone:
                self._free(piece)
                content = [block for block in piece.text["content"] if block not in gone]
                self.write(piece, {"type": "doc", "content": content}, words_change=False)
        # So that they are offered again, and not told of as taken out by somebody.
        held = self.db.get(Import, import_id, with_for_update=True)
        if held is not None and held.pieces is not None:
            ever = [n for n in held.pieces.get("photos", ()) if n not in numbers]
            held.pieces = held.pieces | {"photos": ever}
        self.photos_left = left


def _heading_state(block: Block, names: Iterable[str]) -> dict[str, Any]:
    """These of the heading's title (with its looks and marks), status, and note."""
    return {n: block.get("content", []) if n == "title" else block["attrs"][n] for n in names}
