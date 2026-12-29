"""The sources over HTTP."""

from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Path, Request
from pydantic import BaseModel, ConfigDict, Field

from clcbook.auth.guard import require
from clcbook.auth.routes import client_ip
from clcbook.db import DbSession
from clcbook.errors import ApiError
from clcbook.models import Role, Source, User
from clcbook.sources import store
from clcbook.sources.fields import FieldsError, clean

router = APIRouter(prefix="/api/sources")
Reader = Annotated[User, require(Role.ADMIN, Role.CONTRIBUTOR, Role.REVIEWER)]
Writer = Annotated[User, require(Role.ADMIN, Role.CONTRIBUTOR)]
Admin = Annotated[User, require(Role.ADMIN)]
PathId = Annotated[int, Path(ge=1, lt=2**63)]
NOTE_LENGTH = 20_000


class _Request(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")


class _Content(_Request):
    kind: str
    fields: Any
    note: str
    always_listed: bool

    def content(self) -> store.Content:
        try:
            fields = clean(self.kind, self.fields)
            self.note.encode()  # refuses half a character, which the database cannot take
        except FieldsError, UnicodeEncodeError:
            raise ApiError(422, "bad_source") from None
        if len(self.note) > NOTE_LENGTH or "\0" in self.note:
            raise ApiError(422, "bad_source")
        return store.Content(self.kind, fields, self.note, self.always_listed)


class NewSource(_Content):
    key: Annotated[str, Field(pattern=r"^[a-z0-9]{12}$")]


class SourceChange(_Content):
    revision: int


class EditionBody(_Request):
    edition: store.Edition


class SourceOut(BaseModel):
    id: int
    kind: str
    fields: dict[str, Any]
    note: str | None  # null for a reviewer: it is private
    always_listed: bool
    revision: int
    updated_at: datetime
    removed: bool


class SourcesOut(BaseModel):
    edition: str
    sources: list[SourceOut]


class SourceVersionOut(BaseModel):
    revision: int
    kind: str
    fields: dict[str, Any]
    note: str
    always_listed: bool
    created_at: datetime
    by: str | None


class EditionOut(BaseModel):
    edition: str


def _view(source: Source, user: User) -> SourceOut:
    return SourceOut(
        id=source.id,
        kind=source.kind,
        fields=source.fields,
        note=None if user.role == Role.REVIEWER else source.note,
        always_listed=source.always_listed,
        revision=source.revision,
        updated_at=source.updated_at,
        removed=source.removed_at is not None,
    )


@router.get("")
def list_sources(db: DbSession, user: Reader) -> SourcesOut:
    return SourcesOut(
        edition=store.edition(db), sources=[_view(source, user) for source in store.every(db)]
    )


@router.post("")
def add_source(body: NewSource, db: DbSession, user: Writer) -> SourceOut:
    source = store.add(db, body.key, body.content(), user.id, datetime.now(UTC))
    return _view(source, user)


# Before the route below, whose path this one fits too.
@router.put("/edition")
def choose_edition(body: EditionBody, db: DbSession, user: Admin) -> EditionOut:
    store.set_edition(db, body.edition, user.id, datetime.now(UTC))
    return EditionOut(edition=body.edition)


@router.put("/{source_id}")
def save_source(source_id: PathId, body: SourceChange, db: DbSession, user: Writer) -> SourceOut:
    now = datetime.now(UTC)
    source = store.save(db, source_id, body.revision, body.content(), user.id, now)
    return _view(source, user)


@router.get("/{source_id}/versions")
def list_versions(source_id: PathId, db: DbSession, user: Writer) -> list[SourceVersionOut]:
    return [
        SourceVersionOut(
            revision=version.revision,
            kind=version.kind,
            fields=version.fields,
            note=version.note,
            always_listed=version.always_listed,
            created_at=version.created_at,
            by=by,
        )
        for version, by in store.versions(db, source_id)
    ]


@router.post("/{source_id}/remove")
def remove_source(source_id: PathId, request: Request, db: DbSession, user: Admin) -> SourceOut:
    now, ip = datetime.now(UTC), client_ip(request)
    return _view(store.set_removed(db, source_id, True, user.id, ip, now), user)


@router.post("/{source_id}/put-back")
def put_source_back(source_id: PathId, request: Request, db: DbSession, user: Admin) -> SourceOut:
    now, ip = datetime.now(UTC), client_ip(request)
    return _view(store.set_removed(db, source_id, False, user.id, ip, now), user)
