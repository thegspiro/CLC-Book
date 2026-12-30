"""Who is related to whom. Each link is stored once, and read from both sides.

Links stay as they were made when a record is merged or removed. Whoever reads them follows each
to the one that its record was merged into, and nothing is concluded from them.
"""

from collections.abc import Iterable
from dataclasses import dataclass

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from clcbook.errors import ApiError
from clcbook.models import Subject, SubjectLink
from clcbook.sources.fields import clean_field
from clcbook.subjects import store

KINDS = ("parent", "spouse", "sibling", "other")
# The same whichever of the two is named first.
_MUTUAL = ("spouse", "sibling")
WORDS_LENGTH = 200


@dataclass(frozen=True)
class Link:
    """`from_id` is the parent of `to_id`, or is to them what `words` say, as "godmother of"."""

    id: int
    from_id: int
    to_id: int
    kind: str
    words: str  # only for "other"

    def pair(self) -> tuple[int, int, str]:
        return self.from_id, self.to_id, self.kind


def clean_words(kind: str, words: str) -> str:
    """A ValueError if this is no link."""
    words = str(clean_field("title", words))
    if kind not in KINDS or len(words) > WORDS_LENGTH or (words != "") != (kind == "other"):
        raise ValueError("not a kind of link")
    return words


def _read(row: SubjectLink, ends: dict[int, int]) -> Link:
    first, second = (ends.get(one, one) for one in (row.from_id, row.to_id))
    if row.kind in _MUTUAL and first > second:
        first, second = second, first
    return Link(row.id, first, second, row.kind, row.words)


def every(db: Session) -> list[Link]:
    """Each once, between those that the two are now. Two records of one person that were merged
    can be linked to each other, or both to the same relative."""
    ends = store.ends(db)
    found: dict[tuple[int, int, str, str], Link] = {}
    for row in db.scalars(select(SubjectLink).order_by(SubjectLink.id)):
        link = _read(row, ends)
        if link.from_id != link.to_id:
            found.setdefault((*link.pair(), link.words), link)
    return list(found.values())


def _held(db: Session, ends: dict[int, int]) -> list[Link]:
    """All, as they are at this moment and stay until this is done, for who holds the records."""
    # A plain read would show them as they were when this request began.
    rows = db.scalars(select(SubjectLink).order_by(SubjectLink.id).with_for_update())
    return [_read(row, ends) for row in rows]


def add(db: Session, from_id: int, to_id: int, kind: str, words: str) -> None:
    """Links the two, or leaves the link that says so already."""
    merged = store.hold_all(db)
    if not {from_id, to_id} <= merged.keys():
        raise ApiError(404, "not_found")
    ends = store.follow({one: into for one, into in merged.items() if into is not None})
    new = _read(SubjectLink(id=0, from_id=from_id, to_id=to_id, kind=kind, words=words), ends)
    kinds = select(Subject.kind).where(Subject.id.in_((new.from_id, new.to_id)))
    if new.from_id == new.to_id or set(db.scalars(kinds.with_for_update())) != {"person"}:
        raise ApiError(409, "cannot_link")
    links = _held(db, ends)
    there = [link for link in links if link.pair() == new.pair()]
    if any(link.words == words for link in there):
        return
    if there:
        raise ApiError(409, "link_exists")
    if kind == "parent" and new.from_id in _descendants(new.to_id, links):
        raise ApiError(409, "parent_circle")
    db.add(SubjectLink(from_id=new.from_id, to_id=new.to_id, kind=kind, words=words))
    db.flush()


def remove(db: Session, link_id: int) -> None:
    """With those that read the same since a merge, or it would still be there."""
    merged = store.hold_all(db)
    ends = store.follow({one: into for one, into in merged.items() if into is not None})
    links = _held(db, ends)
    gone = next((link for link in links if link.id == link_id), None)
    if gone is not None:
        same = [link.id for link in links if (link.pair(), link.words) == (gone.pair(), gone.words)]
        db.execute(delete(SubjectLink).where(SubjectLink.id.in_(same)))


def check_merge(db: Session, subject_id: int) -> None:
    """After a merge that still holds every record: refuses it if someone would be a parent of
    their own parent now."""
    db.flush()
    merged = store.hold_all(db)
    ends = store.follow({one: into for one, into in merged.items() if into is not None})
    end = ends.get(subject_id, subject_id)
    if end in _descendants(end, _held(db, ends)):
        raise ApiError(409, "parent_circle")


def _descendants(subject_id: int, links: Iterable[Link]) -> set[int]:
    children: dict[int, set[int]] = {}
    for link in links:
        if link.kind == "parent" and link.from_id != link.to_id:
            children.setdefault(link.from_id, set()).add(link.to_id)
    found: set[int] = set()
    left = [subject_id]
    while left:
        new = children.get(left.pop(), set()) - found
        found |= new
        left += new
    return found
