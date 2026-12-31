"""Passages of recordings: from when to when, a copy of what is said there, and private notes.

The times are whole seconds, as a footnote says them, so that the passage of a footnote is the one
with its times.
"""

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime
from typing import NoReturn

from sqlalchemy import select
from sqlalchemy.orm import Session

from clcbook.attached import store
from clcbook.attached.words import clean
from clcbook.errors import ApiError
from clcbook.models import Role, SourceFile, SourcePart, SourcePassage, User

MOST_SECONDS = (2**31 - 1) // 1000  # no transcript goes further


@dataclass(frozen=True)
class Seen:
    """`now` is what the transcript says there today, if that is not what was copied."""

    passage: SourcePassage
    now: str | None


@dataclass(frozen=True)
class _Said:
    starts: int
    ends: int
    words: str


def _not_found() -> NoReturn:
    raise ApiError(404, "not_found")


def _hold(db: Session, passage_id: int) -> SourcePassage:
    row = select(SourcePassage).where(SourcePassage.id == passage_id).with_for_update()
    found = db.scalars(row.execution_options(populate_existing=True)).one_or_none()
    return found or _not_found()


def _hold_there(db: Session, passage_id: int) -> SourcePassage:
    passage = _hold(db, passage_id)
    if passage.removed_at is not None:
        raise ApiError(409, "passage_removed")
    return passage


# --- what is said there


def _transcripts(db: Session, file_ids: Iterable[int]) -> dict[int, int]:
    """Which transcript has the words of each of these files. Not those that were removed."""
    ids = set(file_ids)
    rows = db.execute(
        select(SourceFile.id, SourceFile.recording_id)
        .where(
            SourceFile.kind == "transcript",
            SourceFile.removed_at.is_(None),
            SourceFile.id.in_(ids) | SourceFile.recording_id.in_(ids),
        )
        .order_by(SourceFile.id)
    )
    found = {}
    for transcript, recording in rows:
        found[transcript] = transcript
        if recording is not None:
            found[recording] = transcript
    return found


def _said(db: Session, transcript_id: int, starts: int, ends: int) -> list[_Said]:
    """Every line that is heard between these seconds, if only a part of it."""
    rows = db.execute(
        select(SourcePart.starts_ms, SourcePart.ends_ms, SourcePart.words)
        .where(
            SourcePart.file_id == transcript_id,
            SourcePart.starts_ms < ends * 1000,
            SourcePart.ends_ms >= starts * 1000,
        )
        .order_by(SourcePart.n)
    )
    return [_Said(first or 0, last or 0, words) for first, last, words in rows]


def _words(said: list[_Said], starts: int, ends: int) -> str:
    """Those lines whose middle is in it: a whole second begins a little before a line, and ends a
    little after it, so the lines beside it reach into it. A short passage can be within one."""
    first, last = starts * 1000, ends * 1000
    inside = [one for one in said if first <= (one.starts + one.ends) / 2 < last]
    inside = inside or [one for one in said if one.starts < last and one.ends > first]
    return "\n".join(one.words for one in inside if one.words)


def words_of(db: Session, file_id: int, starts: int, ends: int) -> str:
    """What the transcript says there now. Empty without one."""
    transcript = _transcripts(db, [file_id]).get(file_id)
    return "" if transcript is None else _words(_said(db, transcript, starts, ends), starts, ends)


def seen(db: Session, passages: list[SourcePassage]) -> list[Seen]:
    transcripts = _transcripts(db, (one.file_id for one in passages))
    said: dict[int, list[_Said]] = {}
    for transcript in set(transcripts.values()):
        its = [one for one in passages if transcripts.get(one.file_id) == transcript]
        if its:
            # Read once for all of them. A transcript can have 50,000 lines.
            first, last = min(one.starts for one in its), max(one.ends for one in its)
            said[transcript] = _said(db, transcript, first, last)
    result = []
    for one in passages:
        lines = said.get(transcripts.get(one.file_id, 0), [])
        now = _words(lines, one.starts, one.ends)
        result.append(Seen(one, now if now and now != one.words else None))
    return result


# --- keeping them


def of_source(db: Session, source_id: int, user: User) -> list[SourcePassage]:
    """Also of a recording that was removed: its footnotes are still there. Of the passages that
    were removed, those that this person can put back."""
    rows = (
        select(SourcePassage)
        .join(SourceFile, SourceFile.id == SourcePassage.file_id)
        .where(SourceFile.source_id == source_id)
        .order_by(SourcePassage.file_id, SourcePassage.starts, SourcePassage.ends, SourcePassage.id)
    )
    return [one for one in db.scalars(rows) if one.removed_at is None or may_remove(one, user)]


def _as_one(db: Session, file: SourceFile) -> set[int]:
    """A recording and its transcript are one: a passage can be older than the other of them."""
    ids = select(SourceFile.id).where(SourceFile.recording_id == file.id)
    return {file.id, *db.scalars(ids), *([] if file.recording_id is None else [file.recording_id])}


@dataclass(frozen=True)
class New:
    key: str
    file_id: int
    starts: int
    ends: int
    note_of: int | None  # another passage, whose note it begins with


def add(db: Session, new: New, user: User, now: datetime) -> SourcePassage:
    """Keeps it, or finds the one with this key, or the one with these times."""
    # The row of the file is held, so that of two that are the same one sees the other.
    file = store.hold(db, new.file_id)
    made = select(SourcePassage).where(SourcePassage.made_key == new.key).with_for_update()
    if (found := db.scalars(made).one_or_none()) is not None:
        return found
    if file.kind not in ("recording", "transcript"):
        raise ApiError(422, "invalid_request")
    if file.removed_at is not None:
        raise ApiError(409, "file_removed")
    same = (
        select(SourcePassage)
        .where(
            SourcePassage.file_id.in_(_as_one(db, file)),
            SourcePassage.starts == new.starts,
            SourcePassage.ends == new.ends,
            SourcePassage.removed_at.is_(None),
        )
        .order_by(SourcePassage.id)
        .limit(1)
        .with_for_update()
    )
    if (found := db.scalars(same).one_or_none()) is not None:
        return found
    note = ""
    if new.note_of is not None:
        note = (db.get(SourcePassage, new.note_of) or _not_found()).note
    passage = SourcePassage(
        made_key=new.key,
        file_id=file.id,
        starts=new.starts,
        ends=new.ends,
        words=words_of(db, file.id, new.starts, new.ends),
        words_at=now,
        note=note,
        created_at=now,
        created_by=user.id,
        updated_at=now,
        updated_by=user.id,
    )
    db.add(passage)
    db.flush()
    return passage


def put_note(
    db: Session, passage_id: int, before: str, note: str, user: User, now: datetime
) -> SourcePassage:
    """Puts this note in the place of the one that the person saw."""
    passage = _hold_there(db, passage_id)
    note = clean(note)
    if passage.note == note:
        return passage  # also when the answer to the first try was lost
    if passage.note != before:
        raise ApiError(409, "note_changed")
    passage.note = note
    passage.updated_at, passage.updated_by = now, user.id
    db.flush()
    return passage


def copy_words(db: Session, passage_id: int, now: datetime) -> SourcePassage:
    """Copies them again, as the transcript has them now. Nothing takes the place of words with
    none, as when the transcript is gone."""
    passage = _hold_there(db, passage_id)
    words = words_of(db, passage.file_id, passage.starts, passage.ends)
    if words and words != passage.words:
        passage.words, passage.words_at = words, now
        db.flush()
    return passage


def may_remove(passage: SourcePassage, user: User) -> bool:
    return user.role == Role.ADMIN or passage.created_by == user.id


def set_removed(
    db: Session, passage_id: int, removed: bool, user: User, now: datetime
) -> SourcePassage:
    passage = _hold(db, passage_id)
    if not may_remove(passage, user):
        raise ApiError(403, "not_allowed")
    if (passage.removed_at is not None) != removed:
        passage.removed_at = now if removed else None
        db.flush()
    return passage
