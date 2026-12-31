"""The photos in the database. Every change holds the row of the photo it changes."""

import re
from collections.abc import Collection, Iterable
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, NoReturn

from sqlalchemy import and_, delete, func, or_, select
from sqlalchemy.dialects.mysql import insert
from sqlalchemy.orm import Session, defer

from clcbook.audit import record
from clcbook.errors import ApiError
from clcbook.exports import jobs
from clcbook.models import (
    Job,
    JobState,
    Photo,
    PhotoFile,
    PhotoPerson,
    PhotoState,
    PhotoVersion,
    Subject,
    User,
)
from clcbook.photos import PHOTOS, files
from clcbook.sources.fields import check_note, clean_field
from clcbook.subjects import store as subjects
from clcbook.uploads.store import Kept

Json = dict[str, Any]

CAPTION_LENGTH = 2_000
CREDIT_LENGTH = 300
PERMISSION_LENGTH = 1_000
MOST_PEOPLE = 100
WORDS_LENGTH = 200  # of a caption in the list
# After each time that the drive or the machine was in the way.
_PAUSES = (*(timedelta(minutes=minutes) for minutes in (1, 10, 60)), timedelta(hours=6))
MOST_TRIES = 4  # of one that is killed, or takes too long
# After a job that failed nothing is asked for by itself. Else a drive that is full, or something
# that is wrong with the program, would keep the worker busy for ever.
AFTER_FAILED = timedelta(minutes=5)
COPIES = 600_000  # bytes, about what the two smaller copies of a photo take
_LOOKS = ("bold", "italic")
# Who or what can be where. A thing, such as a hall or a feast, is added to a photo on its own page.
_KINDS = {"person": ("person", "thing"), "place": ("place",)}
_YEAR = re.compile(r"(?<!\d)\d{4}(?!\d)")


@dataclass(frozen=True)
class Content:
    """What is written about a photo."""

    caption: list[Json]
    credit: str
    taken: Json | None
    place_id: int | None
    people: list[int]
    permission: str
    note: str


@dataclass(frozen=True)
class Whole:
    """A photo, with its place and people as they are now: those that were merged are followed."""

    photo: Photo
    content: Content


@dataclass(frozen=True)
class Short:
    """What the wall needs of a photo."""

    id: int
    revision: int
    words: str
    credit: str
    year: int | None
    dated: bool  # also with a date in which no year is found
    permitted: bool
    place_id: int | None
    people: list[int]
    state: PhotoState
    problem: str | None
    removed: bool
    width: int | None
    height: int | None
    file_name: str
    file: str  # which file it has now: files.mark()


def clean(content: Content) -> Content:
    """As it is stored. A ValueError if it cannot be."""
    check_note(content.permission, PERMISSION_LENGTH)
    check_note(content.note)
    credit = str(clean_field("title", content.credit))
    if len(credit) > CREDIT_LENGTH:
        raise ValueError(f"at most {CREDIT_LENGTH} characters")
    if len(content.people) > MOST_PEOPLE:
        raise ValueError(f"at most {MOST_PEOPLE} people")
    return replace(
        content,
        caption=clean_caption(content.caption),
        credit=credit,
        taken=clean_field("issued", content.taken) or None,
    )


def clean_caption(value: object) -> list[Json]:
    """Text nodes with bold and italic. One of spaces alone is none."""
    if not isinstance(value, list):
        raise ValueError("a caption is a list")
    nodes = [_text_node(node) for node in value]
    words = words_of(nodes)
    check_note(words, CAPTION_LENGTH)
    return nodes if words.strip() else []


def _text_node(node: object) -> Json:
    if (
        not isinstance(node, dict)
        or not {"type", "text"} <= node.keys() <= {"type", "text", "marks"}
        or node["type"] != "text"
        or not isinstance(node["text"], str)
        or not node["text"]
    ):
        raise ValueError("not a text")
    if "marks" not in node:
        return {"type": "text", "text": node["text"]}
    marks = node["marks"]
    if not isinstance(marks, list) or not 0 < len(marks) <= len(_LOOKS):
        raise ValueError("not the marks of a caption")
    if any(mark not in [{"type": look} for look in _LOOKS] for mark in marks):
        raise ValueError("not a mark of a caption")
    if len(marks) == 2 and marks[0] == marks[1]:
        raise ValueError("a mark that comes twice")
    return {"type": "text", "text": node["text"], "marks": [{"type": m["type"]} for m in marks]}


def words_of(caption: list[Json]) -> str:
    return "".join(node["text"] for node in caption)


def year_of(taken: Json | None) -> int | None:
    """The first year that a date names."""
    if not taken:
        return None
    if parts := taken.get("date-parts"):
        return int(parts[0][0])
    found = _YEAR.search(taken.get("literal", ""))
    return int(found[0]) if found else None


# --- reading


def _not_found() -> NoReturn:
    raise ApiError(404, "not_found")


def _hold(db: Session, photo_id: int) -> Photo:
    row = select(Photo).where(Photo.id == photo_id).with_for_update()
    photo = db.scalars(row.execution_options(populate_existing=True)).one_or_none()
    if photo is None:
        _not_found()
    return photo


def find(db: Session, photo_id: int) -> Photo:
    photo = db.get(Photo, photo_id)
    if photo is None:
        _not_found()
    return photo


def some(db: Session, ids: Collection[int]) -> dict[int, Photo]:
    """Those of these that there are, without their notes."""
    rows = select(Photo).where(Photo.id.in_(ids)).options(defer(Photo.note))
    return {photo.id: photo for photo in db.scalars(rows)} if ids else {}


def followed(ids: Iterable[int], ends: dict[int, int]) -> list[int]:
    """Each once, though two of them may be one person by now."""
    return list(dict.fromkeys(ends.get(one, one) for one in ids))


def chosen_people(db: Session, photo_id: int) -> list[int]:
    """The people as they were chosen, before any merge. In a change this is asked with the row of
    the photo held, and has to be of now and not of when the request began."""
    rows = select(PhotoPerson.subject_id).where(PhotoPerson.photo_id == photo_id)
    return list(db.scalars(rows.order_by(PhotoPerson.position).with_for_update(read=True)))


def content_of(photo: Photo, people: list[int], ends: dict[int, int]) -> Content:
    place_id = None if photo.place_id is None else ends.get(photo.place_id, photo.place_id)
    return Content(
        *(photo.caption, photo.credit, photo.taken, place_id, followed(people, ends)),
        *(photo.permission, photo.note),
    )


def whole(db: Session, photo: Photo) -> Whole:
    rows = select(PhotoPerson.subject_id).where(PhotoPerson.photo_id == photo.id)
    people = list(db.scalars(rows.order_by(PhotoPerson.position)))
    return Whole(photo, content_of(photo, people, subjects.ends(db)))


def every(db: Session) -> list[Short]:
    """The newest first."""
    ends = subjects.ends(db)
    people: dict[int, list[int]] = {}
    in_order = select(PhotoPerson.photo_id, PhotoPerson.subject_id).order_by(PhotoPerson.position)
    for photo_id, subject_id in db.execute(in_order):
        people.setdefault(photo_id, []).append(subject_id)
    # Without the notes, which can be long and are not shown on the wall.
    rows = db.execute(
        select(
            *(Photo.id, Photo.revision, Photo.caption, Photo.credit, Photo.taken, Photo.place_id),
            *(Photo.state, Photo.problem, Photo.removed_at, Photo.width, Photo.height),
            *(Photo.file_name, Photo.sha256, (Photo.permission != "").label("permitted")),
        ).order_by(Photo.id.desc())
    )
    return [
        Short(
            id=row.id,
            revision=row.revision,
            words=words_of(row.caption)[:WORDS_LENGTH],
            credit=row.credit,
            year=year_of(row.taken),
            dated=row.taken is not None,
            permitted=row.permitted,
            place_id=ends.get(row.place_id, row.place_id),
            people=followed(people.get(row.id, ()), ends),
            state=row.state,
            problem=row.problem,
            removed=row.removed_at is not None,
            width=row.width,
            height=row.height,
            file_name=row.file_name,
            file=files.mark(row.sha256),
        )
        for row in rows
    ]


def versions(db: Session, photo_id: int) -> list[tuple[PhotoVersion, Content, str | None]]:
    """The earlier ones, newest first, each with the name of who wrote it."""
    find(db, photo_id)
    ends = subjects.ends(db)
    rows = (
        select(PhotoVersion, User.display_name)
        .outerjoin(User, User.id == PhotoVersion.created_by)
        .where(PhotoVersion.photo_id == photo_id)
        .order_by(PhotoVersion.revision.desc())
    )
    return [
        (
            version,
            Content(
                caption=version.caption,
                credit=version.credit,
                taken=version.taken,
                place_id=ends.get(version.place_id, version.place_id)
                if version.place_id is not None
                else None,
                people=followed(version.people, ends),
                permission=version.permission,
                note=version.note,
            ),
            by,
        )
        for version, by in db.execute(rows)
    ]


# --- adding and writing


def add(
    db: Session, key: str, file: Kept, user_id: int | None, now: datetime
) -> tuple[Photo, bool]:
    """The photo of this file, and whether it was there before: not if it was made with this key, as
    when the answer to the first try was lost. Nothing that is written about one that was there is
    changed. One that had this file until it got a better one is that photo too."""
    was_there = db.scalar(select(Photo.id).where(Photo.sha256 == file.sha256)) is not None
    # Another request may be adding it at this moment, also with another key. This waits for that
    # one, and then leaves its row as it is.
    db.execute(
        insert(Photo)
        .values(
            made_key=key,
            sha256=file.sha256,
            extension=file.extension,
            bytes=file.bytes,
            file_name=file.file_name,
            state=PhotoState.WAITS,
            revision=1,
            caption=[],
            credit="",
            permission="",
            note="",
            created_at=now,
            created_by=user_id,
            updated_at=now,
            updated_by=user_id,
        )
        .on_duplicate_key_update(made_key=Photo.made_key)
    )
    # A plain read would show the rows as they were when this request began.
    held = select(Photo).with_for_update().execution_options(populate_existing=True)
    made = db.scalars(held.where(Photo.made_key == key)).one_or_none()
    if made is not None and made.sha256 != file.sha256:
        its = select(PhotoFile.id).where(PhotoFile.photo_id == made.id)
        if db.scalar(its.where(PhotoFile.sha256 == file.sha256)) is None:
            raise ApiError(409, "other_file")
        return made, False
    photo = made or db.scalars(held.where(Photo.sha256 == file.sha256)).one()
    is_new = made is not None and not was_there
    if (is_new or photo.removed_at is not None) and (one := _had_file(db, file.sha256)):
        if is_new:
            db.delete(photo)
        return one, True
    if photo.problem is not None:
        # The drive may have damaged the file, and what was sent now took its place.
        begin_anew(photo)
    if photo.state == PhotoState.WAITS:
        ask_for_copies(db, user_id, now)
    return photo, photo.made_key != key


def _had_file(db: Session, sha256: bytes) -> Photo | None:
    """The photo that had this file until it was given a better one: photos/other_file.py."""
    rows = select(PhotoFile.photo_id).where(PhotoFile.sha256 == sha256)
    photo_id = db.scalar(rows.order_by(PhotoFile.id.desc()).limit(1).with_for_update(read=True))
    return None if photo_id is None else _hold(db, photo_id)


def save(
    db: Session, photo_id: int, revision: int, content: Content, user_id: int, now: datetime
) -> Photo:
    photo = _hold(db, photo_id)
    if photo.removed_at is not None:
        raise ApiError(409, "photo_removed")
    chosen, ends = chosen_people(db, photo_id), subjects.ends(db)
    before = content_of(photo, chosen, ends)
    place_id = content.place_id
    content = replace(
        content,
        people=followed(content.people, ends),
        place_id=None if place_id is None else ends.get(place_id, place_id),
    )
    if before == content:
        return photo  # also when the answer to the first try was lost
    if photo.revision != revision:
        raise ApiError(409, "photo_changed")
    need(db, set(content.people) - set(before.people), "person")
    if content.place_id is not None and content.place_id != before.place_id:
        need(db, {content.place_id}, "place")
    change(db, photo, chosen, as_chosen(photo, chosen, content, ends), user_id, now)
    return photo


def as_chosen(photo: Photo, chosen: list[int], content: Content, ends: dict[int, int]) -> Content:
    """The people and the place that stay are stored as they were chosen, so that taking apart what
    was merged gives back who was meant."""
    by_end: dict[int, list[int]] = {}
    for one in chosen:
        by_end.setdefault(ends.get(one, one), []).append(one)
    people = [one for person in content.people for one in by_end.get(person, [person])]
    stays = photo.place_id is not None and content.place_id == ends.get(
        photo.place_id, photo.place_id
    )
    return replace(content, people=people, place_id=photo.place_id if stays else content.place_id)


def need(db: Session, ids: set[int], kind: str) -> None:
    """Asked only of those that are new, so that nobody has to mend a record to save a photo."""
    if ids:
        there = select(Subject.id).where(Subject.id.in_(ids), Subject.kind.in_(_KINDS[kind]))
        if set(db.scalars(there.with_for_update(read=True))) != ids:
            raise ApiError(422, "bad_photo")


def change(
    db: Session,
    photo: Photo,
    chosen: list[int],
    content: Content,
    user_id: int | None,
    now: datetime,
    key: str | None = None,
) -> None:
    """Keeps what is written about it as an earlier version, and gives it the new words."""
    db.add(
        PhotoVersion(
            photo_id=photo.id,
            revision=photo.revision,
            caption=photo.caption,
            credit=photo.credit,
            taken=photo.taken,
            place_id=photo.place_id,
            people=chosen,
            change_key=key,
            permission=photo.permission,
            note=photo.note,
            created_at=photo.updated_at,
            created_by=photo.updated_by,
        )
    )
    photo.caption, photo.credit, photo.taken = content.caption, content.credit, content.taken
    photo.place_id, photo.permission = content.place_id, content.permission
    photo.note = content.note
    if content.people != chosen:
        db.execute(delete(PhotoPerson).where(PhotoPerson.photo_id == photo.id))
        db.add_all(
            PhotoPerson(photo_id=photo.id, subject_id=one, position=n)
            for n, one in enumerate(content.people)
        )
    photo.revision += 1
    photo.updated_at, photo.updated_by = now, user_id
    db.flush()


def set_removed(
    db: Session, photo_id: int, removed: bool, user_id: int, ip: str | None, now: datetime
) -> Photo:
    """Hides it, or puts it back. What is written about it, and its revision, stay the same."""
    photo = _hold(db, photo_id)
    if (photo.removed_at is not None) != removed:
        photo.removed_at = now if removed else None
        action = "photo_removed" if removed else "photo_put_back"
        record(db, action, user_id, ip, {"photo_id": str(photo.id)})
    return photo


# --- the smaller copies


def begin_anew(photo: Photo) -> None:
    photo.state, photo.problem = PhotoState.WAITS, None
    photo.tries, photo.try_at = 0, None


def try_again(db: Session, photo_id: int, user_id: int, now: datetime) -> Photo:
    """When somebody presses that. One that can be shown stays as it is."""
    photo = _hold(db, photo_id)
    if photo.state != PhotoState.READY:
        begin_anew(photo)
        ask_for_copies(db, user_id, now)
    return photo


def ask_for_copies(db: Session, user_id: int | None, now: datetime) -> None:
    """The worker makes those of every photo that waits. As a rule one job for that waits. Photos
    that are added at the same moment do not see each other's, and then a few do: those that come
    later find nothing left to do."""
    jobs.add_unless_waiting(db, PHOTOS, user_id, now)


def look_for(
    db: Session, data_dir: Path, photo: Photo, size: files.Size, user_id: int, now: datetime
) -> Path | None:
    """The copy. None if it is not made yet: then it is asked for, also if it was lost. Only for
    who may see the photo. An ApiError with the reason if it cannot be made."""
    if photo.state == PhotoState.FAULTY:
        raise ApiError(409, photo.problem or "photo_damaged")
    path = files.copy(data_dir, photo, size)
    if path.is_file():
        return path
    photo = _hold(db, photo.id)
    if photo.state == PhotoState.READY and not path.is_file():
        begin_anew(photo)
    if photo.state == PhotoState.WAITS and (photo.try_at is None or photo.try_at <= now):
        ask_for_copies(db, user_id, now)
    return None


def next_waiting(db: Session, now: datetime) -> Photo | None:
    """One that may be tried now. Those that were put off are behind all others."""
    is_due = or_(Photo.try_at.is_(None), Photo.try_at <= now)
    waiting = select(Photo).where(Photo.state == PhotoState.WAITS, is_due)
    return db.scalars(waiting.order_by(Photo.tries, Photo.id).limit(1)).one_or_none()


def ask_for_those_put_off(db: Session, now: datetime) -> None:
    """To be called now and then. Nobody else asks for them once their pause is over, or for those
    that still waited when a job failed."""
    is_at_it = Job.state.in_((JobState.WAITING, JobState.RUNNING))
    has_failed = and_(Job.state == JobState.FAILED, Job.finished_at > now - AFTER_FAILED)
    hindered = select(Job.id).where(Job.kind == PHOTOS, or_(is_at_it, has_failed))
    if db.scalar(hindered.limit(1)) is None and next_waiting(db, now) is not None:
        ask_for_copies(db, None, now)


def still_needed(db: Session) -> int:
    """How many bytes the copies that are not made yet will take."""
    waiting = select(func.count()).where(Photo.state == PhotoState.WAITS)
    return COPIES * (db.scalar(waiting) or 0)


def copies_made(
    db: Session,
    photo_id: int,
    sha256: bytes,
    width: int,
    height: int,
    said: Json,
    now: datetime,
) -> None:
    """The worker made them. What the file says of itself (`caption`, `credit`, and `taken` as in
    photos/reading.py) is written only where nothing is, and only while nobody wrote anything."""
    photo = _hold(db, photo_id)
    if photo.sha256 != sha256:  # it was given another file meanwhile
        return
    begin_anew(photo)
    photo.state = PhotoState.READY
    photo.width, photo.height = width, height
    # Its revision does not tell: a restore gives each photo a new one.
    versions = select(PhotoVersion.id).where(PhotoVersion.photo_id == photo_id)
    if db.scalar(versions.limit(1)) is not None:
        return
    chosen = chosen_people(db, photo_id)
    before = content_of(photo, chosen, {})
    content = clean(
        replace(
            before,
            caption=before.caption or said["caption"],
            credit=before.credit or said["credit"],
            taken=before.taken or said["taken"],
        )
    )
    if content != before:
        # As a change of its own. A form that was opened before would otherwise write over it.
        change(db, photo, chosen, replace(content, people=chosen), photo.created_by, now)


def cannot_be_shown(db: Session, photo_id: int, sha256: bytes, problem: str) -> None:
    photo = _hold(db, photo_id)
    # Or it was given another file meanwhile, or another worker has made its copies.
    if photo.sha256 == sha256 and photo.state == PhotoState.WAITS:
        photo.state, photo.problem = PhotoState.FAULTY, problem


def put_off(db: Session, photo_id: int, sha256: bytes, problem: str, now: datetime) -> None:
    """The drive or the machine was in the way. It is tried again after a pause.

    One that the machine cannot do is given up in the end, until somebody asks for it. The drive
    is waited for without an end: the file is as good as it was."""
    photo = _hold(db, photo_id)
    if photo.sha256 != sha256 or photo.state != PhotoState.WAITS:
        return
    photo.tries = photo.tries + 1 if photo.problem == problem else 1
    photo.problem = problem
    photo.try_at = now + _PAUSES[min(photo.tries, len(_PAUSES)) - 1]
    if problem == "photo_too_large" and photo.tries >= MOST_TRIES:
        photo.state, photo.try_at = PhotoState.FAULTY, None
