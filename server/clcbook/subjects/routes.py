"""The records of people, places, and things over HTTP."""

from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Path, Request
from pydantic import BaseModel, ConfigDict, Field

from clcbook.auth.guard import require
from clcbook.auth.routes import client_ip
from clcbook.db import DbSession
from clcbook.errors import ApiError
from clcbook.models import Role, Subject, User
from clcbook.subjects import links, store

router = APIRouter(prefix="/api/subjects")
Writer = Annotated[User, require(Role.ADMIN, Role.CONTRIBUTOR)]
Admin = Annotated[User, require(Role.ADMIN)]
PathId = Annotated[int, Path(ge=1, lt=2**63)]


class _Request(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")


class OtherName(_Request):
    name: str
    points: bool  # whether the index prints it, with "see" and the name of the record
    published: str = ""  # what stands in for it in a file with published names


class _Content(_Request):
    kind: str
    thing: str | None
    name: str
    others: list[OtherName]
    note: str
    # Left out by a page from before there were any, which then changes none.
    facts: Any = None
    # So does a page from before there were published names.
    published: str | None = None

    def content(self) -> store.Content:
        others = [other.model_dump() for other in self.others]
        try:
            return store.clean(
                *(self.kind, self.thing, self.name, others, self.note),
                *(self.facts, self.published),
            )
        except ValueError:
            raise ApiError(422, "bad_subject") from None


class NewSubject(_Content):
    key: Annotated[str, Field(pattern=r"^[a-z0-9]{12}$")]


class SubjectChange(_Content):
    revision: int


class MergeBody(_Request):
    into: Annotated[int, Field(ge=1, lt=2**63)]


class NewLink(_Request):
    from_id: Annotated[int, Field(ge=1, lt=2**63)]
    to_id: Annotated[int, Field(ge=1, lt=2**63)]
    kind: str
    words: str


class LinksBack(_Request):
    # As many as can read the same after merges, and far more.
    links: Annotated[list[NewLink], Field(max_length=1000)]
    newest: Annotated[int, Field(ge=0, lt=2**63)]


class LinksOut(BaseModel):
    """All there are, between those that the records were merged into."""

    links: list[links.Link]


class TakenOut(LinksOut):
    # Both are sent again if it is undone.
    taken: list[links.Stored]
    newest: int  # the number of the newest link that was there


class SubjectOut(BaseModel):
    id: int
    kind: str
    thing: str | None
    name: str
    others: list[dict[str, Any]]
    note: str
    facts: dict[str, Any]
    published: str
    revision: int
    updated_at: datetime
    removed: bool
    merged_into: int | None


class SubjectsOut(BaseModel):
    subjects: list[SubjectOut]


class SubjectVersionOut(BaseModel):
    revision: int
    kind: str
    thing: str | None
    name: str
    others: list[dict[str, Any]]
    note: str
    facts: dict[str, Any]
    published: str
    created_at: datetime
    by: str | None


def _view(subject: Subject) -> SubjectOut:
    return SubjectOut(
        id=subject.id,
        kind=subject.kind,
        thing=subject.thing,
        name=subject.name,
        others=subject.others,
        note=subject.note,
        facts=subject.facts,
        published=subject.published,
        revision=subject.revision,
        updated_at=subject.updated_at,
        removed=subject.removed_at is not None,
        merged_into=subject.merged_into,
    )


@router.get("")
def list_subjects(db: DbSession, user: Writer) -> SubjectsOut:
    return SubjectsOut(subjects=[_view(subject) for subject in store.every(db)])


@router.post("")
def add_subject(body: NewSubject, db: DbSession, user: Writer) -> SubjectOut:
    return _view(store.add(db, body.key, body.content(), user.id, datetime.now(UTC)))


@router.get("/links")
def list_links(db: DbSession, user: Writer) -> LinksOut:
    return LinksOut(links=links.every(db))


def _clean_words(link: NewLink) -> str:
    try:
        return links.clean_words(link.kind, link.words)
    except ValueError:
        raise ApiError(422, "bad_subject") from None


@router.post("/links")
def add_link(body: NewLink, db: DbSession, user: Writer) -> LinksOut:
    links.add(db, body.from_id, body.to_id, body.kind, _clean_words(body))
    return LinksOut(links=links.every(db))


@router.delete("/links/{link_id}")
def remove_link(link_id: PathId, db: DbSession, user: Writer) -> TakenOut:
    taken, newest = links.remove(db, link_id)
    return TakenOut(links=links.every(db), taken=taken, newest=newest)


@router.post("/links/put-back")
def put_links_back(body: LinksBack, db: DbSession, user: Writer) -> LinksOut:
    taken = [
        links.Stored(one.from_id, one.to_id, one.kind, _clean_words(one)) for one in body.links
    ]
    links.put_back(db, taken, body.newest)
    return LinksOut(links=links.every(db))


@router.put("/{subject_id}")
def save_subject(
    subject_id: PathId, body: SubjectChange, db: DbSession, user: Writer
) -> SubjectOut:
    now = datetime.now(UTC)
    return _view(store.save(db, subject_id, body.revision, body.content(), user.id, now))


@router.get("/{subject_id}/versions")
def list_versions(subject_id: PathId, db: DbSession, user: Writer) -> list[SubjectVersionOut]:
    return [
        SubjectVersionOut(
            revision=version.revision,
            kind=version.kind,
            thing=version.thing,
            name=version.name,
            others=version.others,
            note=version.note,
            facts=version.facts,
            published=version.published,
            created_at=version.created_at,
            by=by,
        )
        for version, by in store.versions(db, subject_id)
    ]


@router.post("/{subject_id}/remove")
def remove_subject(subject_id: PathId, request: Request, db: DbSession, user: Admin) -> SubjectOut:
    now, ip = datetime.now(UTC), client_ip(request)
    return _view(store.set_removed(db, subject_id, True, user.id, ip, now))


@router.post("/{subject_id}/put-back")
def put_subject_back(
    subject_id: PathId, request: Request, db: DbSession, user: Admin
) -> SubjectOut:
    now, ip = datetime.now(UTC), client_ip(request)
    return _view(store.set_removed(db, subject_id, False, user.id, ip, now))


@router.post("/{subject_id}/merge")
def merge_subject(
    subject_id: PathId, body: MergeBody, request: Request, db: DbSession, user: Admin
) -> SubjectOut:
    """Answers with the one that went. What the other says now is in the list."""
    now, ip = datetime.now(UTC), client_ip(request)
    merged = store.merge(db, subject_id, body.into, user.id, ip, now)
    links.check_merge(db, merged.id)
    return _view(merged)


@router.post("/{subject_id}/unmerge")
def unmerge_subject(subject_id: PathId, request: Request, db: DbSession, user: Admin) -> SubjectOut:
    return _view(store.unmerge(db, subject_id, user.id, client_ip(request)))
