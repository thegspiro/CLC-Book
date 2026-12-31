"""What the author shares, over HTTP. All of it is for admins; readers have reading.py.

All of these are plain functions, which run in a thread: making a release takes about a second.
"""

from datetime import UTC, datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from clcbook.auth.passkeys import clean_label
from clcbook.auth.routes import client_ip
from clcbook.db import DbSession
from clcbook.errors import ApiError
from clcbook.models import Audience
from clcbook.sharing import passwords, release, store
from clcbook.sharing.release import NotThere
from clcbook.writing.routes import Admin, HeadingId, PathId, PieceId

router = APIRouter(prefix="/api/sharing")

Digest = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]
# Whom a part can be published for.
Readers = Literal["guests", "public"]


class _Request(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")


class PreviewBody(_Request):
    """Without a heading it is the whole chapter."""

    piece_id: PieceId
    heading_id: HeadingId | None
    audience: Readers


class PublishBody(PreviewBody):
    """`digest` is that of the preview, and `fine` has the key of each problem that was ticked."""

    digest: Digest
    fine: list[Digest]


class ProblemOut(BaseModel):
    """`fine`: it was ticked when this part was published before, or any other part for the same
    readers if it is about no place in the text."""

    key: str
    kind: str
    name: str
    words: str
    subject_id: int | None
    source_id: int | None
    heading_id: str | None
    other: str | None
    fine: bool


class WarningOut(BaseModel):
    code: str
    count: int


class PreviewOut(BaseModel):
    title: str
    blocks: list[dict[str, Any]]
    problems: list[ProblemOut]
    warnings: list[WarningOut]
    real_names: list[str]
    digest: str


class PartOut(BaseModel):
    """`piece_id` is where a section is now, or null if its chapter was deleted for good. Readers
    get it only while `is_there` is "yes". It is "gone" without a piece, or if its heading is in
    no text."""

    id: int
    slug: str
    piece_id: int | None
    heading_id: str | None
    audience: Audience
    title: str
    published_at: datetime | None
    text_changed: bool
    names_changed: bool
    is_there: store.State


class PasswordOut(BaseModel):
    """`entered` is how many times, and `devices` is on about how many."""

    id: int
    label: str
    created_at: datetime
    canceled_at: datetime | None
    entered: int
    devices: int
    last_used_at: datetime | None


class SharingOut(BaseModel):
    parts: list[PartOut]
    passwords: list[PasswordOut]


class NewPassword(_Request):
    # Generous, so that a label that is merely too long is answered with invalid_label.
    label: Annotated[str, Field(max_length=1000)]
    password: Annotated[str, Field(max_length=200)]


class SuggestionOut(BaseModel):
    password: str


class PasswordId(BaseModel):
    id: int


def _view(db: Session) -> SharingOut:
    return SharingOut(
        parts=[
            PartOut(
                id=one.share.id,
                slug=one.share.slug,
                piece_id=one.spot.piece_id,
                heading_id=one.share.heading_id or None,
                audience=one.share.audience,
                title=one.share.title,
                published_at=one.share.published_at,
                text_changed=one.text_changed,
                names_changed=one.names_changed,
                is_there=one.spot.state,
            )
            for one in store.listed(db)
        ],
        passwords=[
            PasswordOut(
                id=one.id,
                label=one.label,
                created_at=one.created_at,
                canceled_at=one.canceled_at,
                entered=one.entered,
                devices=one.devices,
                last_used_at=one.last_used_at,
            )
            for one in passwords.every(db)
        ],
    )


def _warning(warning: str) -> WarningOut:
    code, _, count = warning.partition(":")
    return WarningOut(code=code, count=int(count or 1))


@router.get("")
def get_sharing(db: DbSession, user: Admin) -> SharingOut:
    return _view(db)


@router.post("/preview")
def preview(body: PreviewBody, db: DbSession, user: Admin) -> PreviewOut:
    """The part as readers would get it, and what to look at first. It changes nothing."""
    audience, heading_id = Audience(body.audience), body.heading_id or ""
    try:
        made = release.make(db, body.piece_id, heading_id, audience)
    except NotThere:
        raise ApiError(404, "not_found") from None
    fine = store.ticked(db, body.piece_id, heading_id, made)
    return PreviewOut(
        title=made.title,
        blocks=made.blocks,
        problems=[
            ProblemOut(
                key=one.key,
                kind=one.kind,
                name=one.name,
                words=one.words,
                subject_id=one.subject_id,
                source_id=one.source_id,
                heading_id=one.heading_id,
                other=one.other,
                fine=one.key in fine,
            )
            for one in made.problems
        ],
        warnings=[_warning(warning) for warning in made.warnings],
        real_names=made.real_names,
        digest=store.digest(made, audience),
    )


@router.post("/publish")
def publish(body: PublishBody, request: Request, db: DbSession, user: Admin) -> SharingOut:
    try:
        store.publish(
            db,
            body.piece_id,
            body.heading_id or "",
            Audience(body.audience),
            body.digest,
            body.fine,
            user.id,
            client_ip(request),
            datetime.now(UTC),
        )
    except NotThere:
        raise ApiError(404, "not_found") from None
    db.commit()  # so that the outline is not held while the list is made
    return _view(db)


@router.post("/{share_id}/take-down")
def take_down(share_id: PathId, request: Request, db: DbSession, user: Admin) -> SharingOut:
    store.take_down(db, share_id, user.id, client_ip(request))
    db.commit()
    return _view(db)


# --- guest passwords


@router.get("/passwords/suggestion")
def suggest_password(user: Admin) -> SuggestionOut:
    return SuggestionOut(password=passwords.suggest())


@router.post("/passwords")
def add_password(body: NewPassword, db: DbSession, user: Admin) -> PasswordId:
    """The password is in no answer after this. Only a scrambled form of it is kept."""
    try:
        label = clean_label(body.label)
    except ValueError:
        raise ApiError(422, "invalid_label") from None
    return PasswordId(id=passwords.add(db, label, body.password, user.id, datetime.now(UTC)))


@router.post("/passwords/{password_id}/cancel", status_code=204)
def cancel_password(password_id: PathId, db: DbSession, user: Admin) -> None:
    passwords.cancel(db, password_id, datetime.now(UTC))
