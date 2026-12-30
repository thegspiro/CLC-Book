"""The sources over HTTP."""

from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Path, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from clcbook.auth.guard import require
from clcbook.auth.routes import client_ip
from clcbook.db import DbSession
from clcbook.errors import ApiError
from clcbook.models import Role, Source, User
from clcbook.sources import store, zotero
from clcbook.sources.fields import FieldsError, check_note, clean

router = APIRouter(prefix="/api/sources")
Reader = Annotated[User, require(Role.ADMIN, Role.CONTRIBUTOR, Role.REVIEWER)]
Writer = Annotated[User, require(Role.ADMIN, Role.CONTRIBUTOR)]
Admin = Annotated[User, require(Role.ADMIN)]
PathId = Annotated[int, Path(ge=1, lt=2**63)]
MOST_AT_ONCE = 200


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
            check_note(self.note)
        except FieldsError:
            raise ApiError(422, "bad_source") from None
        return store.Content(self.kind, fields, self.note, self.always_listed)


class NewSource(_Content):
    key: Annotated[str, Field(pattern=r"^[a-z0-9]{12}$")]


class NewSources(_Request):
    sources: Annotated[list[NewSource], Field(min_length=1, max_length=MOST_AT_ONCE)]


class ItemsBody(_Request):
    """Some of the items of a file from Zotero. Whatever one is, the others are still read."""

    items: Annotated[list[Any], Field(min_length=1, max_length=MOST_AT_ONCE)]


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


class AddedOut(BaseModel):
    sources: list[SourceOut]


class FoundItem(BaseModel):
    key: str | None
    content: store.Content | None  # null if nothing could find the source
    title: str
    left_out: list[str]
    there: int | None  # the source here that seems to be the same


class FoundOut(BaseModel):
    found: list[FoundItem]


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


@router.post("/many")
def add_sources(body: NewSources, db: DbSession, user: Writer) -> AddedOut:
    wanted = [(source.key, source.content()) for source in body.sources]
    added = store.add_all(db, wanted, user.id, datetime.now(UTC))
    return AddedOut(sources=[_view(source, user) for source in added])


@router.post("/zotero")
def read_items(body: ItemsBody, db: DbSession, user: Writer) -> FoundOut:
    """What these items would be as sources. It changes nothing."""
    read = [zotero.read(item) for item in body.items]
    there = zotero.already_there(read, store.keys_and_fields(db))
    return FoundOut(
        found=[
            FoundItem(
                key=one.key,
                content=one.content,
                title=one.title,
                left_out=one.left_out,
                there=source_id,
            )
            for one, source_id in zip(read, there, strict=True)
        ]
    )


@router.get("/zotero", response_class=Response)
def get_file_for_zotero(db: DbSession, user: Writer) -> Response:
    day = datetime.now().astimezone().date()  # in the time zone of TZ
    name = f"Sources for Zotero, {day:%Y-%m-%d}.json"
    return Response(
        zotero.written(store.every(db)),
        media_type="application/json",
        headers={"Content-Disposition": f'attachment; filename="{name}"'},
    )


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
