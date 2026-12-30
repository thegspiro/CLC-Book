"""The records of people, places, and things. Every change holds the row that it changes."""

import unicodedata
from dataclasses import dataclass, replace
from datetime import datetime
from typing import Any, NoReturn

from sqlalchemy import select
from sqlalchemy.dialects.mysql import insert
from sqlalchemy.orm import Session

from clcbook.audit import record
from clcbook.errors import ApiError
from clcbook.models import Subject, SubjectVersion, User
from clcbook.sources.fields import NOTE_LENGTH, check_note
from clcbook.subjects import facts as its

Json = dict[str, Any]

KINDS = ("person", "place", "thing")
THINGS = ("organization", "event", "ministry", "publication", "subject", "other")
NAME_LENGTH = 300
MOST_OTHERS = 50


@dataclass(frozen=True)
class Content:
    """What a record says."""

    kind: str
    thing: str | None  # what kind of thing, and null for a person or a place
    name: str
    # Each a name, whether the index prints a pointer from it, and if it has one, what stands in
    # for it in a file with published names.
    others: list[Json]
    note: str
    # What is known of it, as subjects/facts.py has it. None if whoever writes it says nothing of
    # that, as a page from before there were any facts does: then they stay as they are.
    facts: Json | None = None
    # What a person is called in a file with published names, or "". None as for the facts, and
    # then what stands in for each other name stays too.
    published: str | None = None


def clean(
    kind: str,
    thing: str | None,
    name: str,
    others: list[Json],
    note: str,
    facts: object = None,
    published: str | None = None,
) -> Content:
    """The record as it is stored, with its names trimmed. A ValueError if it cannot be one."""
    if kind not in KINDS or (thing not in THINGS if kind == "thing" else thing is not None):
        raise ValueError("not a kind of record")
    kept = [
        {"name": _name(other["name"]), "points": other["points"]}
        | _stand_in(other.get("published", ""))
        for other in others
    ]
    if len(kept) > MOST_OTHERS:
        raise ValueError(f"at most {MOST_OTHERS} other names")
    if len({_alike(other["name"]) for other in kept}) < len(kept):
        raise ValueError("a name that comes twice")
    check_note(note)
    known = None if facts is None else its.clean(facts)
    if published is not None:
        published = _stand_in(published).get("published", "")
    if kind != "person" and (published or any("published" in other for other in kept)):
        raise ValueError("only a person has a published name")
    return Content(kind, thing, _name(name), kept, note, known, published)


def _stand_in(name: str) -> Json:
    """Nothing if there is none, as in the records from before there were any."""
    return {"published": _name(name)} if name.strip() else {}


def _name(value: str) -> str:
    value = value.strip()
    if not 1 <= len(value) <= NAME_LENGTH:
        raise ValueError(f"1 to {NAME_LENGTH} characters")
    # The ends of lines, and half a character, which the database cannot take.
    if any(unicodedata.category(char) in ("Cc", "Cs", "Zl", "Zp") for char in value):
        raise ValueError("not one line of text")
    return value


def _alike(name: str) -> str:
    """The same for two names that differ in letter case only. A letter with an accent can be
    written as one character or as two, which nobody can see."""
    return unicodedata.normalize("NFC", name).casefold()


def both(stays: Content, goes: Content) -> Content:
    """What the one that stays says once the other is merged into it."""
    others = list(stays.others)
    there = {_alike(name) for name in (stays.name, *(other["name"] for other in others))}
    # Nobody's real name may come back because of a merge.
    has_names = stays.kind == "person"
    published = stays.published or goes.published if has_names else stays.published
    given = {"name": goes.name, "points": False} | _stand_in(goes.published or "")
    for other in (given, *goes.others):
        if _alike(other["name"]) not in there:
            there.add(_alike(other["name"]))
            others.append(
                other if has_names else {"name": other["name"], "points": other["points"]}
            )
    if len(others) > MOST_OTHERS:
        raise ApiError(409, "cannot_merge")
    note = _below(stays.note, goes.name, goes.note)
    if len(note) > NOTE_LENGTH:
        raise ApiError(409, "note_too_long")
    facts = stays.facts
    if goes.facts:
        facts = _facts_together(facts or {}, goes.name, goes.facts)
    return Content(stays.kind, stays.thing, stays.name, others, note, facts, published)


def _below(text: str, name: str, more: str) -> str:
    """The text with the other one below it, under the name of the record that this is from."""
    added = f"{name}\n{more}"
    # It is there already if the two were merged before, and taken apart again.
    if not more.strip() or f"\n\n{added}\n\n" in f"\n\n{text}\n\n":
        return text
    return f"{text}\n\n{added}" if text.strip() else added


def _facts_together(stays: Json, name: str, goes: Json) -> Json:
    story = _below(stays.get("story", ""), name, goes["story"])
    rows = its.rows_together(stays.get("rows", []), goes["rows"])
    if len(story) > its.STORY_LENGTH or len(rows) > its.MOST_ROWS:
        raise ApiError(409, "facts_too_long")
    return {"story": story, "rows": rows}


def follow(merged: dict[int, int]) -> dict[int, int]:
    """For each that was merged into another, the one at the end of its chain."""
    ends: dict[int, int] = {}
    for subject_id in merged:
        passed = []
        while subject_id in merged and subject_id not in ends:
            passed.append(subject_id)
            subject_id = merged[subject_id]
        ends |= dict.fromkeys(passed, ends.get(subject_id, subject_id))
    return ends


def _content(subject: Subject) -> Content:
    return Content(
        *(subject.kind, subject.thing, subject.name, subject.others, subject.note),
        *(subject.facts, subject.published),
    )


def _with_its_stand_ins(content: Content, subject: Subject) -> Content:
    """What a page says that knows of no published names, with those that are there."""
    if content.kind != "person":
        return replace(content, published="")
    there = {_alike(one["name"]): _stand_in(one.get("published", "")) for one in subject.others}
    others = [there.get(_alike(other["name"]), {}) | other for other in content.others]
    return replace(content, others=others, published=subject.published)


def _not_found() -> NoReturn:
    raise ApiError(404, "not_found")


def _hold(db: Session, subject_id: int) -> Subject:
    row = select(Subject).where(Subject.id == subject_id).with_for_update()
    subject = db.scalars(row.execution_options(populate_existing=True)).one_or_none()
    if subject is None:
        _not_found()
    return subject


def every(db: Session) -> list[Subject]:
    return list(db.scalars(select(Subject).order_by(Subject.id)))


def ends(db: Session) -> dict[int, int]:
    """For each merged record, the one that its tags stand for now."""
    rows = select(Subject.id, Subject.merged_into).where(Subject.merged_into.is_not(None))
    return follow({row.id: row.merged_into for row in db.execute(rows)})


def add(db: Session, key: str, content: Content, user_id: int, now: datetime) -> Subject:
    """Makes it, or finds the one that was made with this key, as it is now."""
    made = select(Subject).where(Subject.made_key == key)
    subject = db.scalars(made).one_or_none()
    if subject is not None:
        return subject
    # Another request may be adding it at this moment. This waits for that one, and then leaves
    # its row as it is.
    db.execute(
        insert(Subject)
        .values(
            made_key=key,
            kind=content.kind,
            thing=content.thing,
            name=content.name,
            others=content.others,
            note=content.note,
            facts=content.facts or {},
            published=content.published or "",
            revision=1,
            created_at=now,
            updated_at=now,
            updated_by=user_id,
        )
        .on_duplicate_key_update(made_key=key)
    )
    # A plain read would show the rows as they were when this request began.
    return db.scalars(made.with_for_update()).one()


def save(
    db: Session, subject_id: int, revision: int, content: Content, user_id: int, now: datetime
) -> Subject:
    subject = _hold(db, subject_id)
    # One that is merged stays as it is, so that taking it apart gives it back so.
    if subject.removed_at is not None or subject.merged_into is not None:
        raise ApiError(409, "subject_removed")
    if content.facts is None:
        content = replace(content, facts=subject.facts)
    if content.published is None:
        content = _with_its_stand_ins(content, subject)
    if _content(subject) == content:
        return subject  # also when the answer to the first try was lost
    if subject.revision != revision:
        raise ApiError(409, "subject_changed")
    _change(db, subject, content, user_id, now)
    return subject


def _change(db: Session, subject: Subject, content: Content, user_id: int, now: datetime) -> None:
    """Keeps what it says as an earlier version, and gives it the new words."""
    db.add(
        SubjectVersion(
            subject_id=subject.id,
            revision=subject.revision,
            kind=subject.kind,
            thing=subject.thing,
            name=subject.name,
            others=subject.others,
            note=subject.note,
            facts=subject.facts,
            published=subject.published,
            created_at=subject.updated_at,
            created_by=subject.updated_by,
        )
    )
    subject.kind, subject.thing, subject.name = content.kind, content.thing, content.name
    subject.others, subject.note = content.others, content.note
    subject.facts = content.facts or {}
    subject.published = content.published or ""
    subject.revision += 1
    subject.updated_at, subject.updated_by = now, user_id


def set_removed(
    db: Session, subject_id: int, removed: bool, user_id: int, ip: str | None, now: datetime
) -> Subject:
    """Hides it from the list, or puts it back. What it says, and its revision, stay the same."""
    subject = _hold(db, subject_id)
    if (subject.removed_at is not None) != removed:
        if subject.merged_into is not None:
            raise ApiError(409, "subject_removed")
        subject.removed_at = now if removed else None
        action = "subject_removed" if removed else "subject_put_back"
        record(db, action, user_id, ip, {"subject_id": str(subject.id)})
    return subject


def hold_all(db: Session) -> dict[int, int | None]:
    """Holds every record, always in this order. So no two that change how records belong together
    make a circle, and none waits for one that waits for it. For each, what it was merged into."""
    rows = select(Subject.id, Subject.merged_into).order_by(Subject.id).with_for_update()
    return {row.id: row.merged_into for row in db.execute(rows)}


def merge(
    db: Session, subject_id: int, into: int, user_id: int, ip: str | None, now: datetime
) -> Subject:
    """Merges it into the other, or into the one that the other was merged into."""
    merged = hold_all(db)
    if not {subject_id, into} <= merged.keys():
        _not_found()
    last = follow({one: other for one, other in merged.items() if other is not None})
    end = last.get(into, into)
    if into == subject_id or end == subject_id:
        raise ApiError(409, "cannot_merge")
    goes, stays = _hold(db, subject_id), _hold(db, end)
    if goes.merged_into is not None:
        if last[subject_id] == end:
            return goes  # the answer to the first try was lost
        raise ApiError(409, "cannot_merge")
    if goes.removed_at is not None:
        raise ApiError(409, "subject_removed")
    if stays.removed_at is not None:
        raise ApiError(409, "cannot_merge")
    content = both(_content(stays), _content(goes))
    if content != _content(stays):
        _change(db, stays, content, user_id, now)
    goes.merged_into = stays.id
    detail = {"subject_id": str(goes.id), "into": str(stays.id)}
    record(db, "subject_merged", user_id, ip, detail)
    return goes


def unmerge(db: Session, subject_id: int, user_id: int, ip: str | None) -> Subject:
    """Gives it back as it was. What the other took from it stays there."""
    subject = _hold(db, subject_id)
    if subject.merged_into is not None:
        detail = {"subject_id": str(subject.id), "from": str(subject.merged_into)}
        subject.merged_into = None
        record(db, "subject_unmerged", user_id, ip, detail)
    return subject


def versions(db: Session, subject_id: int) -> list[tuple[SubjectVersion, str | None]]:
    """The earlier ones, newest first, each with the name of who wrote it."""
    if db.get(Subject, subject_id) is None:
        _not_found()
    rows = (
        select(SubjectVersion, User.display_name)
        .outerjoin(User, User.id == SubjectVersion.created_by)
        .where(SubjectVersion.subject_id == subject_id)
        .order_by(SubjectVersion.revision.desc())
    )
    return [(version, by) for version, by in db.execute(rows)]
