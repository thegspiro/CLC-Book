"""The parts that are shared: where each is in the outline now, publishing, and taking down.

Every change here holds the row that a change of the outline holds too (writing/pieces.py), so
that two who publish the same part make one row, and none is published while it goes to the trash.
"""

import hashlib
import json
import secrets
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Literal

from sqlalchemy import JSON, func, select, text
from sqlalchemy.orm import Session, defer

from clcbook.auth.transactions import log
from clcbook.errors import ApiError
from clcbook.exports.book import chosen, read_layout
from clcbook.models import Audience, Piece, Place, Share
from clcbook.sharing import release
from clcbook.sharing.release import NotThere, Release
from clcbook.sources import store as sources
from clcbook.subjects import store as subjects
from clcbook.writing import headings
from clcbook.writing.hidden import is_hidden
from clcbook.writing.mentions import refusals
from clcbook.writing.outline import members

# Only what is there can be read. The rest is closed, and stays in the list until it is taken down:
# what is in the trash can come back, and what is gone is in no text.
type State = Literal["yes", "trash", "gone"]


# --- where a part is


@dataclass(frozen=True)
class Spot:
    piece_id: int | None  # None: it was deleted for good
    state: State


class Outline:
    """The pieces, and the headings in each, to find the parts in."""

    def __init__(self, pieces: Iterable[Piece], heading_ids: Mapping[int, Sequence[str]]) -> None:
        self.pieces = {piece.id: piece for piece in pieces}
        self._heading_ids = heading_ids
        every = self.pieces.values()
        aside = [*members(every, Place.LOOSE), *members(every, Place.ASIDE)]
        in_order = [*(entry.piece for entry in chosen(every, None)), *aside]
        self._order = {piece.id: n for n, piece in enumerate(in_order)}

    def spot(self, share: Share) -> Spot:
        """Where it is now. A section is in the chapter it was published from, if that has its
        heading, or else in whichever has it, first in what went from there to the trash.

        The same heading can be in two chapters, as an earlier version can bring back what has
        moved. So once its own chapter was deleted for good nobody can tell whether another one
        has it or its double, and it is gone until it is published again. See tidy()."""
        if share.piece_id is None:
            return Spot(None, "gone")
        own = self.pieces[share.piece_id]
        if not share.heading_id:
            return _spot(own)
        # A piece that went into another keeps its old text, but its words are in the other one.
        seen = [piece for piece in self.pieces.values() if not is_hidden(piece)]
        holders = [piece for piece in seen if self._holds(piece, share.heading_id)]
        if holders:

            def rank(one: Piece) -> tuple[bool, bool, bool, int]:
                is_from_it = (one.came_from or {}).get("piece_id") == own.id
                return one is not own, not is_from_it, one.place == Place.TRASH, one.id

            return _spot(min(holders, key=rank))
        if own in seen and own.place == Place.TRASH:
            return _spot(own)
        return Spot(own.id, "gone")

    def _holds(self, piece: Piece, heading_id: str) -> bool:
        """Also if it is that section, put in the trash alone, where its heading is the title."""
        origin = piece.came_from or {}
        return heading_id in self._heading_ids[piece.id] or (
            piece.place == Place.TRASH and origin.get("heading_id") == heading_id
        )

    def in_order(self, shares: Iterable[Share]) -> list[Share]:
        """As they stand in the outline, each section after its chapter. Those that are in no
        text come after the others of their chapter, and what is in the trash comes last."""

        def place(share: Share) -> tuple[int, int, int]:
            piece_id = self.spot(share).piece_id
            if piece_id is None:
                return len(self._order), 0, share.id
            ids = self._heading_ids[piece_id]
            if not share.heading_id:
                at = -1
            else:
                at = ids.index(share.heading_id) if share.heading_id in ids else len(ids)
            return self._order.get(piece_id, len(self._order)), at, share.id

        return sorted(shares, key=place)


def _spot(piece: Piece) -> Spot:
    return Spot(piece.id, "trash" if piece.place == Place.TRASH else "yes")


def read_outline(db: Session) -> Outline:
    """Without the texts: MySQL looks into them for the ids of the headings, and no more."""
    ids = func.json_extract(Piece.text, "$.content[*].attrs.id", type_=JSON)
    rows = db.execute(select(Piece, ids).options(defer(Piece.text))).all()
    return Outline([piece for piece, _ in rows], {piece.id: found or [] for piece, found in rows})


def _read_with_texts(db: Session) -> Outline:
    pieces = db.scalars(select(Piece)).all()
    return Outline(
        pieces,
        {
            piece.id: [one for one, _ in headings.levels(piece.text)] if piece.text else []
            for piece in pieces
        },
    )


def readable(db: Session, share: Share) -> bool:
    """Whether readers get it, if they may read what is for its audience."""
    if share.audience == Audience.PRIVATE:
        return False
    if not share.heading_id:
        place = db.scalar(select(Piece.place).where(Piece.id == share.piece_id))
        return place is not None and place != Place.TRASH
    return read_outline(db).spot(share).state == "yes"


def _shared(db: Session, *audiences: Audience) -> list[Share]:
    return list(db.scalars(select(Share).where(Share.audience.in_(audiences))))


def readable_parts(db: Session, *audiences: Audience) -> list[Share]:
    """What these audiences can read, in the order of the outline."""
    if not (shares := _shared(db, *audiences)):
        return []
    outline = read_outline(db)
    return outline.in_order(share for share in shares if outline.spot(share).state == "yes")


# --- for the author


def tidy(db: Session) -> None:
    """Notes where each part is now, as long as the chapter it was in is still there to tell, and
    removes the private ones whose chapter was deleted for good. Commits if it changed anything."""
    if _is_tidy(db):
        return
    lock(db)
    shares, outline = _every(db), read_outline(db)
    for share in shares:
        if share.piece_id is not None:
            _note_place(db, share, outline)
        elif share.audience == Audience.PRIVATE:
            db.delete(share)
        db.flush()
    db.commit()


def _is_tidy(db: Session) -> bool:
    shares = _every(db)
    if any(one.piece_id is None and one.audience == Audience.PRIVATE for one in shares):
        return False
    if not any(one.heading_id for one in shares):
        return True
    outline = read_outline(db)
    return not any(_new_place(db, share, outline) for share in shares)


def _every(db: Session) -> list[Share]:
    """Without the copies."""
    return list(db.scalars(select(Share).options(defer(Share.body)).order_by(Share.id)))


def _new_place(db: Session, share: Share, outline: Outline) -> int | None:
    """The piece it is in, if that is another than its row says, and has no row of its own for
    the same heading, as it would for a double."""
    piece_id = outline.spot(share).piece_id
    if piece_id is None or piece_id == share.piece_id:
        return None
    asked = select(Share.id).where(Share.piece_id == piece_id, Share.heading_id == share.heading_id)
    return piece_id if db.scalar(asked) is None else None


def _note_place(db: Session, share: Share, outline: Outline) -> None:
    if piece_id := _new_place(db, share, outline):
        share.piece_id = piece_id


@dataclass(frozen=True)
class Listed:
    share: Share
    spot: Spot
    text_changed: bool
    names_changed: bool


def listed(db: Session) -> list[Listed]:
    """All that is not private, with what has changed since it was published. It may commit."""
    tidy(db)
    if not (shares := _shared(db, Audience.GUESTS, Audience.PUBLIC)):
        return []
    outline = _read_with_texts(db)
    people, library = release.people_of(subjects.every(db)), sources.for_formatter(db)
    refused, layout = refusals(db, subjects.ends(db)), read_layout(db)
    result = []
    for share in outline.in_order(shares):
        spot = outline.spot(share)
        piece = None if spot.piece_id is None else outline.pieces[spot.piece_id]
        try:
            part = release.part_of(piece, share.heading_id) if piece else None
        except NotThere:
            part = None
        if piece is None or part is None:  # nothing to compare it with, or to publish again
            result.append(Listed(share, spot, text_changed=False, names_changed=False))
            continue
        said, names = release.digests(piece, part, people, library, refused, layout)
        result.append(
            Listed(
                share,
                spot,
                text_changed=said != share.text_digest,
                names_changed=names != share.names_digest,
            )
        )
    return result


def find(db: Session, piece_id: int, heading_id: str) -> Share | None:
    """What is kept of this part from when it was published, also if it is private now."""
    found = db.scalars(select(Share).where(Share.heading_id == heading_id)).all()
    own = next((share for share in found if share.piece_id == piece_id), None)
    if own is not None or not heading_id or not found:
        return own
    # It was published from another chapter and is in this one now.
    outline = read_outline(db)
    moved = next((share for share in found if outline.spot(share).piece_id == piece_id), None)
    # Or its chapter is gone for good. Publishing says that this is the one.
    return moved or next((share for share in found if share.piece_id is None), None)


def ticked(db: Session, piece_id: int, heading_id: str, made: Release) -> set[str]:
    """Which of its problems were ticked as fine before: those of its text when this part was
    published, and what is about no place in a text with any part. Whom it was for is in the key,
    so nothing that was fine for guests is taken as fine for anyone."""
    own = find(db, piece_id, heading_id)
    here = set(own.fine) if own else set()
    anywhere = {key for fine in db.scalars(select(Share.fine)) for key in fine}
    return {one.key for one in made.problems if one.key in (anywhere if one.is_beside else here)}


def digest(made: Release, audience: Audience) -> str:
    """Of all that the author looked at before publishing. The words around a problem are not in
    it, as they can be others for the same source each time."""
    keys = sorted(problem.key for problem in made.problems)
    seen = [made.title, made.book, made.blocks, keys, audience.value]
    return hashlib.sha256(json.dumps(seen, sort_keys=True).encode()).hexdigest()


def lock(db: Session) -> None:
    """Commits first, so that all that is read afterwards is new."""
    db.commit()
    db.execute(text("SELECT version_num FROM alembic_version FOR UPDATE")).all()


def _changed_since() -> ApiError:
    return ApiError(409, "changed_since")


def publish(
    db: Session,
    piece_id: int,
    heading_id: str,
    audience: Audience,
    seen: str,
    fine: Iterable[str],
    user_id: int,
    ip: str | None,
    now: datetime,
) -> None:
    """Stores the copy, in the caller's transaction, which must commit. `seen` is the digest of
    what the author looked at. Raises NotThere."""
    piece = db.get(Piece, piece_id)
    revision = piece.revision if piece else None
    # This takes a second, so nobody is made to wait for it.
    made = release.make(db, piece_id, heading_id, audience)
    keys = [problem.key for problem in made.problems]
    if digest(made, audience) != seen:
        raise _changed_since()
    if not set(keys) <= set(fine):
        raise ApiError(409, "names_left")
    if "nothing_written" in made.warnings:
        raise ApiError(409, "nothing_written")

    lock(db)
    piece = db.get(Piece, piece_id)
    if piece is None or piece.place == Place.TRASH or piece.revision != revision:
        raise _changed_since()
    part = release.part_of(piece, heading_id)  # the same text, so it is there
    records, library = subjects.every(db), sources.for_formatter(db)
    refused = refusals(db, subjects.ends(db))
    now_made_of = release.digests(piece, part, records, library, refused, read_layout(db))
    if now_made_of != (made.text_digest, made.names_digest):
        raise _changed_since()
    if audience == Audience.PUBLIC:
        told = {one.heading_id for one in made.problems if one.kind == "holds_guests_section"}
        if {one for one, _ in release.guests_sections(db, part, heading_id)} != told:
            raise _changed_since()
    share = find(db, piece_id, heading_id)
    if share is None:
        share = Share(slug=secrets.token_urlsafe(16), heading_id=heading_id)
        db.add(share)
    share.piece_id = piece_id
    share.audience = audience
    share.title = made.title
    share.body = {"blocks": made.blocks, "book": made.book}
    share.fine = keys
    share.text_digest, share.names_digest = now_made_of
    share.published_at, share.published_by = now, user_id
    log(db, "part_published", user_id, ip, {"slug": share.slug})
    db.flush()


def take_down(db: Session, share_id: int, user_id: int, ip: str | None) -> None:
    """In the caller's transaction, which must commit. Its link and what was ticked stay, unless
    its chapter was deleted for good."""
    lock(db)
    share = db.get(Share, share_id)
    if share is None:
        raise ApiError(404, "not_found")
    if share.audience == Audience.PRIVATE:
        return
    log(db, "part_taken_down", user_id, ip, {"slug": share.slug})
    if share.piece_id is None:
        db.delete(share)
    else:
        share.audience, share.body = Audience.PRIVATE, None
        _note_place(db, share, read_outline(db))
    db.flush()
