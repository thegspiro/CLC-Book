"""The same written about many photos at once, and taken back again. All of them, or none."""

from collections.abc import Collection
from dataclasses import replace
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter
from pydantic import AfterValidator, BaseModel, Field
from sqlalchemy import select, tuple_
from sqlalchemy.orm import Session

from clcbook.db import DbSession
from clcbook.errors import ApiError
from clcbook.models import Photo, PhotoVersion
from clcbook.photos import store
from clcbook.photos.routes import Body, SubjectId
from clcbook.subjects import store as subjects
from clcbook.writing.routes import Writer

MOST = 500

router = APIRouter(prefix="/api/photos/change")


class One(Body):
    """A photo as it was when it was looked at, or as a change has left it."""

    id: Annotated[int, Field(ge=1, lt=2**63)]
    revision: int


def _each_once(photos: list[One]) -> list[One]:
    if len({one.id for one in photos}) != len(photos):
        raise ValueError("the same photo twice")
    return photos


Those = Annotated[list[One], Field(min_length=1, max_length=MOST), AfterValidator(_each_once)]


class Values(Body):
    """Only what is sent is changed."""

    credit: str = ""
    taken: Any = None
    place_id: SubjectId | None = None
    permission: str = ""


class Change(Body):
    # The same one again is the same change, as when the answer to the first try was lost.
    key: Annotated[str, Field(pattern=r"^[a-z0-9]{12}$")]
    photos: Those
    set: Values
    add_people: Annotated[list[SubjectId], Field(max_length=store.MOST_PEOPLE)] = Field(default=[])
    remove_people: list[SubjectId] = Field(default=[])


class Undo(Body):
    photos: Those


class ChangedOut(BaseModel):
    """Those that were changed, with their new revision. It is all that undo needs: what was there
    before is kept as an earlier version."""

    photos: list[One]


class UndoneOut(ChangedOut):
    left: int  # those that are not as the change has left them


@router.post("")
def change_photos(body: Change, db: DbSession, user: Writer) -> ChangedOut:
    given = body.set.model_dump(exclude_unset=True)
    now = datetime.now(UTC)
    held, ends = _hold(db, body.photos), subjects.ends(db)
    if done := _done(db, body):
        return ChangedOut(photos=done)
    add, remove = store.followed(body.add_people, ends), store.followed(body.remove_people, ends)
    if (place_id := given.get("place_id")) is not None:
        given["place_id"] = ends.get(place_id, place_id)
    writes = []
    changed = []
    new_people: set[int] = set()
    new_places: set[int] = set()
    for one in body.photos:
        photo = held.get(one.id)
        if photo is None:
            raise ApiError(404, "not_found")
        if photo.removed_at is not None:
            raise ApiError(409, "photo_removed")
        chosen = store.chosen_people(db, photo.id)
        before = store.content_of(photo, chosen, ends)
        people = store.followed([*before.people, *add], ends)
        people = [each for each in people if each not in remove]
        content = _clean(replace(before, **given, people=people))
        if content == before:
            continue
        if photo.revision != one.revision:
            raise ApiError(409, "photo_changed")
        new_people |= set(people) - set(before.people)
        if content.place_id is not None and content.place_id != before.place_id:
            new_places.add(content.place_id)
        writes.append((photo, chosen, content))
    store.need(db, new_people, "person")
    store.need(db, new_places, "place")
    for photo, chosen, content in writes:
        as_chosen = store.as_chosen(photo, chosen, content, ends)
        store.change(db, photo, chosen, as_chosen, user.id, now, body.key)
        changed.append(One(id=photo.id, revision=photo.revision))
    return ChangedOut(photos=changed)


def _done(db: Session, body: Change) -> list[One]:
    """What this same change has done already. As it was all or none, nothing of it is left."""
    # With the photos held, but of now, and not of when this request began.
    rows = select(PhotoVersion.photo_id, PhotoVersion.revision).where(
        PhotoVersion.photo_id.in_([one.id for one in body.photos]),
        PhotoVersion.change_key == body.key,
    )
    after = {row.photo_id: row.revision + 1 for row in db.execute(rows.with_for_update(read=True))}
    return [One(id=one.id, revision=after[one.id]) for one in body.photos if one.id in after]


def _clean(content: store.Content) -> store.Content:
    try:
        return store.clean(content)
    except ValueError:
        raise ApiError(422, "bad_photo") from None


@router.post("/undo")
def undo_change(body: Undo, db: DbSession, user: Writer) -> UndoneOut:
    """Puts back what was there before, where nobody has changed anything since."""
    now = datetime.now(UTC)
    held = _hold(db, body.photos)
    earlier = select(PhotoVersion).where(
        tuple_(PhotoVersion.photo_id, PhotoVersion.revision).in_(
            [(one.id, one.revision - 1) for one in body.photos]
        )
    )
    before = {version.photo_id: version for version in db.scalars(earlier)}
    undone = []
    for one in body.photos:
        photo, version = held.get(one.id), before.get(one.id)
        if (
            photo is None
            or version is None
            or photo.revision != one.revision
            or photo.removed_at is not None
        ):
            continue
        content = store.Content(
            *(version.caption, version.credit, version.taken, version.place_id),
            *(version.people, version.permission, version.note),
        )
        store.change(db, photo, store.chosen_people(db, photo.id), content, user.id, now)
        undone.append(One(id=photo.id, revision=photo.revision))
    return UndoneOut(photos=undone, left=len(body.photos) - len(undone))


def _hold(db: Session, those: Collection[One]) -> dict[int, Photo]:
    """In one order, so that two requests with the same photos do not wait for each other."""
    ids = [one.id for one in those]
    rows = select(Photo).where(Photo.id.in_(ids)).order_by(Photo.id).with_for_update()
    photos = db.scalars(rows.execution_options(populate_existing=True))
    return {photo.id: photo for photo in photos}
