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


@dataclass(frozen=True)
class Stored:
    """A link as it was made, before any merge."""

    from_id: int
    to_id: int
    kind: str
    words: str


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
        if not _is_hidden(link):
            found.setdefault((*link.pair(), link.words), link)
    return list(found.values())


def _held(db: Session, ends: dict[int, int]) -> list[Link]:
    """All, as they are at this moment and stay until this is done, for who holds the records."""
    # A plain read would show them as they were when this request began.
    rows = db.scalars(select(SubjectLink).order_by(SubjectLink.id).with_for_update())
    return [_read(row, ends) for row in rows]


def _ends(merged: dict[int, int | None]) -> dict[int, int]:
    return store.follow({one: into for one, into in merged.items() if into is not None})


def add(db: Session, from_id: int, to_id: int, kind: str, words: str) -> None:
    """Links the two, or leaves the link that says so already."""
    merged = store.hold_all(db)
    if not {from_id, to_id} <= merged.keys():
        raise ApiError(404, "not_found")
    ends = _ends(merged)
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
    _refuse_circle(new, links)
    db.add(SubjectLink(from_id=new.from_id, to_id=new.to_id, kind=kind, words=words))
    db.flush()


def remove(db: Session, link_id: int) -> tuple[list[Stored], int]:
    """With those that read the same since a merge, or it would still be there. Answers with all
    that it took off, and with the newest link that was there, for put_back."""
    merged = store.hold_all(db)
    ends = _ends(merged)
    links = _held(db, ends)
    gone = next((link for link in links if link.id == link_id), None)
    newest = max((link.id for link in links), default=0)
    if gone is None:
        return [], newest
    same = [link.id for link in links if (link.pair(), link.words) == (gone.pair(), gone.words)]
    these = SubjectLink.id.in_(same)
    rows = db.scalars(select(SubjectLink).where(these).order_by(SubjectLink.id).with_for_update())
    taken = [Stored(row.from_id, row.to_id, row.kind, row.words) for row in rows]
    db.execute(delete(SubjectLink).where(these))
    return taken, newest


def put_back(db: Session, taken: Iterable[Stored], newest: int) -> None:
    """Exactly as they were stored: one of the two may be merged into another now, or be apart from
    it again. Those that are there already stay as they are.

    So it can also link two that are no people any more: such links stay when somebody changes what
    a record is, and whoever takes one off by mistake gets it back. `add` makes no new ones."""
    merged = store.hold_all(db)
    ends = _ends(merged)
    links = _held(db, ends)
    rows = select(SubjectLink).order_by(SubjectLink.id).with_for_update()
    # Those that are put back together read the same when they were taken off, so none of them can
    # be against another.
    hidden = {link.from_id for link in links if link.kind == "parent" and _is_hidden(link)}
    there = {(row.from_id, row.to_id, row.kind): row.words for row in db.scalars(rows)}
    for one in taken:
        if not {one.from_id, one.to_id} <= merged.keys():
            raise ApiError(404, "not_found")
        if one.from_id == one.to_id:
            raise ApiError(409, "cannot_link")
        pair = (one.from_id, one.to_id)
        if one.kind in _MUTUAL:
            pair = min(pair), max(pair)
        key = (*pair, one.kind)
        if key in there:
            if there[key] != one.words:
                raise ApiError(409, "link_exists")
            continue
        there[key] = one.words
        row = SubjectLink(from_id=pair[0], to_id=pair[1], kind=one.kind, words=one.words)
        new = _read(row, ends)
        # Two that a merge had put beside each other may stand there again.
        if not _is_hidden(new) and any(
            link.pair() == new.pair() and link.words != new.words and link.id > newest
            for link in links
        ):
            raise ApiError(409, "link_exists")
        # Both are one person now, so which of the two is above the other cannot be seen. Once they
        # are apart it might be against another link inside the same person.
        if new.kind == "parent" and _is_hidden(new) and new.from_id in hidden:
            raise ApiError(409, "parent_circle")
        _refuse_circle(new, links)
        links.append(new)
        db.add(row)
    db.flush()


def _is_hidden(link: Link) -> bool:
    """Both were merged into one, so it is not shown."""
    return link.from_id == link.to_id


def _refuse_circle(new: Link, links: list[Link]) -> None:
    if (
        new.kind == "parent"
        and not _is_hidden(new)
        and new.from_id in _descendants(new.to_id, links)
    ):
        raise ApiError(409, "parent_circle")


def check_merge(db: Session, subject_id: int) -> None:
    """After a merge that still holds every record: refuses it if someone would be a parent of
    their own parent now."""
    db.flush()
    merged = store.hold_all(db)
    ends = _ends(merged)
    end = ends.get(subject_id, subject_id)
    if end in _descendants(end, _held(db, ends)):
        raise ApiError(409, "parent_circle")


def _descendants(subject_id: int, links: Iterable[Link]) -> set[int]:
    children: dict[int, set[int]] = {}
    for link in links:
        if link.kind == "parent" and not _is_hidden(link):
            children.setdefault(link.from_id, set()).add(link.to_id)
    found: set[int] = set()
    left = [subject_id]
    while left:
        new = children.get(left.pop(), set()) - found
        found |= new
        left += new
    return found
