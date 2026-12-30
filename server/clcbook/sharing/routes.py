"""What the author shares, over HTTP. All of it is for admins; readers have reading.py.

All of these are plain functions, which run in a thread: making a release takes about a second.
"""

from datetime import UTC, datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from clcbook.auth.routes import client_ip
from clcbook.db import DbSession
from clcbook.errors import ApiError
from clcbook.models import Audience
from clcbook.sharing import release, store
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
    """`fine`: it was ticked when this part was published before."""

    key: str
    kind: str
    name: str
    words: str
    subject_id: int | None
    source_id: int | None
    heading_id: str | None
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
    """`piece_id` is where a section is now. `is_there` is "gone" if its heading is in no text:
    the copy can still be read. In the trash it cannot."""

    id: int
    slug: str
    piece_id: int
    heading_id: str | None
    audience: Audience
    title: str
    published_at: datetime | None
    text_changed: bool
    names_changed: bool
    is_there: store.State


class SharingOut(BaseModel):
    parts: list[PartOut]
    passwords: list[dict[str, Any]]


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
        passwords=[],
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
    before = store.find(db, body.piece_id, heading_id)
    fine = set(before.fine) if before else set()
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
