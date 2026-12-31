"""PDFs and Word files of the book, everything in one file, and how the book looks, over HTTP.

All of these are plain functions, which run in a thread: reading the whole book and typesetting
a few pages must not hold up anyone else.
"""

from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from pathlib import Path as FilePath
from typing import Annotated, Any, Literal, Self

from fastapi import APIRouter, Path, Request, Response
from fastapi.responses import FileResponse
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import delete, func, select, text
from sqlalchemy.dialects.mysql import insert
from sqlalchemy.orm import Session

from clcbook.auth.passkeys import clean_label
from clcbook.db import DbSession
from clcbook.errors import ApiError
from clcbook.exports import files, jobs, photos, stand_ins
from clcbook.exports.book import (
    LAYOUT_ID,
    Check,
    Entry,
    PieceNotFound,
    WhichNames,
    checks,
    chosen,
    citations_state,
    has_index,
    listed,
    name_checks,
    printed_photos,
    read_layout,
    read_photos,
    read_pieces,
    sample_pages,
    shown_pages,
    to_show,
)
from clcbook.exports.looks import LOOKS, PAGE_SIZES
from clcbook.exports.pictures import Pictures, Shown
from clcbook.exports.typesetting import Only
from clcbook.models import BookLayout, Export, Job, JobState, Layout, Role, Subject, User
from clcbook.sources import store
from clcbook.subjects import links
from clcbook.subjects import store as subject_store
from clcbook.subjects.published import has_one
from clcbook.writing.headings import TITLE_LENGTH
from clcbook.writing.mentions import refusals
from clcbook.writing.routes import Admin, PathId, PieceId, Writer

router = APIRouter(prefix="/api/exports")

MOST_UNFINISHED = 10
# One that has waited so long while nothing is being made waits for a worker that is not there.
STALLED_AFTER = timedelta(seconds=60)
_UNFINISHED = (JobState.WAITING, JobState.RUNNING)


@dataclass(frozen=True)
class _File:
    """What is made of a layout."""

    kind: str  # in the name of the download
    suffix: str
    media_type: str


_FILES = {
    Layout.DRAFT: _File("editing draft", ".pdf", "application/pdf"),
    Layout.READING: _File("reading copy", ".pdf", "application/pdf"),
    Layout.WORD: _File(
        "Word file",
        ".docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ),
    Layout.EVERYTHING: _File("everything", ".zip", "application/zip"),
}


class _Request(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")


PieceIds = Annotated[list[PieceId], Field(min_length=1)]


class WhatToCheck(_Request):
    """Without a list of pieces it is the whole book, which has to be said. Only of that can a
    part be made alone."""

    piece_ids: PieceIds | None
    only: Only | None = None
    # A page from before there were published names says nothing.
    names: WhichNames | None = None

    @model_validator(mode="after")
    def _is_of_the_whole_book(self) -> Self:
        if self.only is not None and self.piece_ids is not None:
            raise ValueError("only the whole book has a bibliography, an index, and a photo list")
        return self


class NewExport(WhatToCheck):
    layout: Literal["draft", "reading", "word", "everything"]
    # The pages of a part by itself are those of a book with the list, or without it.
    photo_list: bool = False
    # Of everything: without the originals of the photos, which can be most of it.
    without_photos: bool = False

    @model_validator(mode="after")
    def _only_everything_has_the_originals(self) -> Self:
        if self.without_photos and self.layout != "everything":
            raise ValueError("only the file of everything has the originals of the photos")
        return self

    @model_validator(mode="after")
    def _everything_has_no_choices(self) -> Self:
        chosen = (self.piece_ids, self.only, self.names)
        if self.layout == "everything" and (
            self.photo_list or any(one is not None for one in chosen)
        ):
            raise ValueError("everything is not a part")
        return self

    @model_validator(mode="after")
    def _the_list_is_of_the_whole_book(self) -> Self:
        if self.photo_list and self.piece_ids is not None:
            raise ValueError("only the whole book has a photo list")
        if self.layout == "word" and self.only == "photos":
            raise ValueError("Word makes the photo list from the pages of the whole book")
        return self

    @model_validator(mode="after")
    def _the_index_alone_is_a_pdf(self) -> Self:
        if self.layout == "word" and self.only == "index":
            raise ValueError("Word makes the index from the pages of the whole book")
        return self


def _look(name: str) -> str:
    if name not in LOOKS:
        raise ValueError("no such look")
    return name


def _page_size(name: str) -> str:
    if name not in PAGE_SIZES:
        raise ValueError("no such page size")
    return name


class LayoutBody(_Request):
    look: Annotated[str, AfterValidator(_look)]
    page_size: Annotated[str, AfterValidator(_page_size)]
    title: str
    subtitle: str
    author: str
    # Left out by a page from before there was any, which then changes nothing of it.
    names_note: str | None = None


class ChosenPiece(BaseModel):
    """`title` is what it was when the export was asked for."""

    id: int
    title: str


class ExportOut(BaseModel):
    """`title` is the book's when it was asked for. `pieces` is null for the whole book, and
    `only` names the one part of it that was made. `names` says which names the people in it have,
    and is null if none of them had another one. `pages` is null for all but a
    PDF. `notices` has check_pages, check_index, photo_unread:2 if so many photos are only a box, or
    file_missing:2 if so many files were not on the drive."""

    id: int
    layout: Layout
    state: JobState
    error: str | None
    created_at: datetime
    by: str | None
    title: str
    pieces: list[ChosenPiece] | None
    only: Only | None
    photo_list: bool
    without_photos: bool
    names: WhichNames | None
    pages: int | None
    bytes: int | None
    notices: list[str]
    may_delete: bool


class ExportsOut(BaseModel):
    """`stalled`: one waits, and the worker does not seem to run."""

    exports: list[ExportOut]
    stalled: bool


class ChecksOut(BaseModel):
    """`has_index`: something in the book is tagged for the index, or somebody is in a photo,
    whatever was chosen. `has_photos`: whether one is in the book.
    `published`: how many people have a published name."""

    checks: list[Check]
    has_index: bool
    has_photos: bool
    published: int


class EverythingOut(BaseModel):
    """About how many bytes the file of everything will have, and how many of these are the
    originals of so many photos. `room`: how many the drive has for it."""

    bytes: int
    photos: int
    photo_bytes: int
    room: int


class LayoutOut(BaseModel):
    look: str
    page_size: str
    title: str
    subtitle: str
    author: str
    names_note: str
    looks: list[str]
    page_sizes: list[str]


def _may_see(export: Export, user: User) -> bool:
    """Everything has the Word files that were sent and what is set aside in one file, which is
    for admins. So whoever asked for it and is no longer one does not see it either."""
    return user.role == Role.ADMIN or export.layout != Layout.EVERYTHING


def _may_delete(export: Export, user: User) -> bool:
    return user.role == Role.ADMIN or (_may_see(export, user) and export.created_by == user.id)


def _only(export: Export) -> Only | None:
    found: Only | None = export.scope.get("only")  # older ones do not say
    return found


def _names(asked: WhichNames | None, subjects: list[Subject]) -> WhichNames | None:
    """None if nobody has a published name. If it was not said, nobody's real name goes out."""
    return (asked or "published") if any(map(has_one, subjects)) else None


def _view(export: Export, job: Job, by: str | None, user: User) -> ExportOut:
    return ExportOut(
        id=export.id,
        layout=export.layout,
        state=job.state,
        error=job.error,
        created_at=export.created_at,
        by=by,
        title=export.title,
        pieces=export.scope["pieces"],
        only=_only(export),
        photo_list=export.scope.get("photo_list", False),
        without_photos=export.scope.get("without_photos", False),
        names=export.scope.get("names"),
        pages=export.pages,
        bytes=export.bytes,
        notices=export.notices or [],
        may_delete=_may_delete(export, user),
    )


def _data_dir(request: Request) -> FilePath:
    found: FilePath = request.app.state.settings.data_dir
    return found


def _chosen(db: Session, piece_ids: list[int] | None, *, with_texts: bool) -> list[Entry]:
    try:
        return chosen(read_pieces(db, with_texts=with_texts), piece_ids)
    except PieceNotFound:
        raise ApiError(404, "not_found") from None


def _photos(db: Session, request: Request) -> photos.Library:
    return read_photos(db, _data_dir(request))


# --- how the book looks


def _layout_view(layout: BookLayout) -> LayoutOut:
    return LayoutOut(
        look=layout.look,
        page_size=layout.page_size,
        title=layout.title,
        subtitle=layout.subtitle,
        author=layout.author,
        names_note=layout.names_note,
        looks=list(LOOKS),
        page_sizes=list(PAGE_SIZES),
    )


def _title(title: str) -> str:
    """As every other title, but it may be empty."""
    try:
        return clean_label(title, TITLE_LENGTH) if title.strip() else ""
    except ValueError:
        raise ApiError(422, "bad_title") from None


@router.get("/layout")
def get_layout(db: DbSession, user: Writer) -> LayoutOut:
    return _layout_view(read_layout(db))


@router.put("/layout")
def save_layout(body: LayoutBody, db: DbSession, user: Admin) -> LayoutOut:
    values: dict[str, Any] = {
        "look": body.look,
        "page_size": body.page_size,
        "title": _title(body.title),
        "subtitle": _title(body.subtitle),
        "author": _title(body.author),
    }
    if body.names_note is not None:
        values["names_note"] = _title(body.names_note)
    row = values | {"updated_at": datetime.now(UTC), "updated_by": user.id}
    # Two may save the first one at the same moment.
    db.execute(insert(BookLayout).values(id=LAYOUT_ID, **row).on_duplicate_key_update(**row))
    db.expire_all()
    return _layout_view(read_layout(db))


@router.get("/pages/{look}/{page_size}/{n}", response_class=Response)
def get_page(
    look: str,
    page_size: str,
    n: Annotated[int, Path(ge=1, le=2)],
    request: Request,
    db: DbSession,
    user: Writer,
) -> Response:
    """A picture of how the first pages of the book would look."""
    if look not in LOOKS or page_size not in PAGE_SIZES:
        raise ApiError(404, "not_found")
    pictures: Pictures = request.app.state.pictures
    layout = read_layout(db)
    entry = to_show(read_pieces(db, with_texts=False))
    shown = Shown(
        look=look,
        page_size=page_size,
        piece_id=entry.piece.id if entry else None,
        revision=entry.piece.revision if entry else 0,
        number=entry.number if entry else None,
        piece_title=entry.piece.title if entry else "",
        book_title=layout.title,
        citations=citations_state(db) if entry else None,
    )
    found = pictures.find(shown)
    if found is None:
        today = date.today()  # it is not printed on these
        book = (
            shown_pages(entry, layout, today, store.for_formatter(db))
            if entry
            else sample_pages(layout, today)
        )
        book["look"], book["page_size"] = look, page_size
        db.commit()  # gives the connection back, which others need meanwhile
        found = pictures.make(shown, book)
    if n > len(found):
        raise ApiError(404, "not_found")
    return Response(found[n - 1], media_type="image/png")


# --- the exports


@router.get("")
def list_exports(db: DbSession, user: Writer) -> ExportsOut:
    now = datetime.now(UTC)
    rows = db.execute(
        select(Export, Job, User.display_name)
        .join(Job, Export.job_id == Job.id)
        .outerjoin(User, Export.created_by == User.id)
        .order_by(Export.id.desc())
    ).all()
    waited = any(
        job.state in _UNFINISHED and job.created_at <= now - STALLED_AFTER for _, job, _ in rows
    )
    working = any(jobs.is_at_work(job, now) for _, job, _ in rows)
    return ExportsOut(
        exports=[
            _view(export, job, by, user) for export, job, by in rows if _may_see(export, user)
        ],
        stalled=waited and not working,
    )


@router.get("/everything")
def get_size_of_everything(request: Request, db: DbSession, user: Admin) -> EverythingOut:
    from clcbook.exports.everything import size  # which needs the worker, as nothing else here does

    found = size(db, _data_dir(request))
    return EverythingOut(**vars(found))


@router.post("", status_code=201)
def add_export(body: NewExport, request: Request, db: DbSession, user: Writer) -> ExportOut:
    now, user_id = datetime.now(UTC), user.id
    if body.layout == "everything" and user.role != Role.ADMIN:
        raise ApiError(403, "not_allowed")
    if body.only == "bibliography" and not listed(
        _chosen(db, None, with_texts=True), store.every(db)
    ):
        raise ApiError(409, "no_bibliography")
    if body.only == "index" and not has_index(
        *(_chosen(db, None, with_texts=True), subject_store.every(db), _photos(db, request))
    ):
        raise ApiError(409, "no_index")
    if body.only == "photos" and not printed_photos(
        _chosen(db, None, with_texts=True), _photos(db, request)
    ):
        raise ApiError(409, "no_photos")
    # One at a time from here on, or two could both be the tenth. The row is the one that a change
    # of the outline holds too (writing/pieces.py), and each has it for a moment only. What is
    # read after it is new, because the transaction before is ended first.
    db.commit()
    db.execute(text("SELECT version_num FROM alembic_version FOR UPDATE")).all()
    unfinished = select(func.count()).select_from(Export).join(Job, Export.job_id == Job.id)
    if (db.scalar(unfinished.where(Job.state.in_(_UNFINISHED))) or 0) >= MOST_UNFINISHED:
        raise ApiError(409, "too_many_exports")
    entries = _chosen(db, body.piece_ids, with_texts=False)
    subjects = subject_store.every(db)
    pieces = [{"id": entry.piece.id, "title": entry.piece.title} for entry in entries]
    layout = Layout(body.layout)
    job = jobs.add(db, layout.value, user_id, now)
    export = Export(
        job_id=job.id,
        layout=layout,
        scope={
            "pieces": None if body.piece_ids is None else pieces,
            "only": body.only,
            "photo_list": body.photo_list,
            "without_photos": body.without_photos,
            "names": None if layout == Layout.EVERYTHING else _names(body.names, subjects),
        },
        title=read_layout(db).title,
        created_at=now,
        created_by=user_id,
    )
    db.add(export)
    db.flush()
    return _view(export, job, user.display_name, user)


@router.post("/checks")
def check_book(body: WhatToCheck, request: Request, db: DbSession, user: Writer) -> ChecksOut:
    """What to look at before a file is made. It changes nothing."""
    entries = _chosen(db, body.piece_ids, with_texts=True)
    layout, sources, subjects = read_layout(db), store.every(db), subject_store.every(db)
    library, whole = _photos(db, request), body.piece_ids is None
    found: list[Check] = []
    records, names_note = subjects, ""
    if _names(body.names, subjects) == "published":
        seen = printed_photos(entries, library)
        changed = stand_ins.change(entries, subjects, refusals(db, subject_store.ends(db)), seen)
        records, names_note = changed.subjects, layout.names_note if changed.is_changed else ""
        found = name_checks(
            *(entries, layout, sources, subjects, links.every(db), changed),
            whole=whole,
            only=body.only,
            library=library,
        )
    found += checks(
        *(entries, layout, sources, records),
        names_note=names_note,
        whole=whole,
        only=body.only,
        library=library,
    )
    all_entries = entries if whole else _chosen(db, None, with_texts=True)
    return ChecksOut(
        checks=found,
        has_index=has_index(all_entries, subjects, library),
        has_photos=bool(printed_photos(all_entries, library)),
        published=sum(map(has_one, subjects)),
    )


@router.get("/{export_id}/file", response_class=FileResponse)
def get_file(export_id: PathId, request: Request, db: DbSession, user: Writer) -> FileResponse:
    row = db.execute(
        select(Export, Job.finished_at)
        .join(Job, Export.job_id == Job.id)
        .where(Export.id == export_id)
    ).one_or_none()
    if row is None:
        raise ApiError(404, "not_found")
    export, finished_at = row
    if not _may_see(export, user):
        raise ApiError(403, "not_allowed")
    if export.sha256 is None or finished_at is None:  # it is not made yet, or never was
        raise ApiError(404, "not_found")
    file = _FILES[export.layout]
    path = files.path_of(_data_dir(request), export.sha256, file.suffix)
    if not path.is_file():
        raise ApiError(404, "file_gone")
    # FileResponse opens the file itself, by its path. If the export is deleted in the moment
    # before that, the answer is a 500. That is accepted: the next one is the right 404.
    day = finished_at.astimezone().date()  # in the time zone of TZ
    only = _only(export)
    kind = "photo list" if only == "photos" else only or file.kind
    if export.scope.get("names") == "real":  # so that it is not sent to a reader by mistake
        kind += ", real names"
    name = files.download_name(export.title, kind, day, file.suffix)
    # nginx would keep up to a gigabyte of it for a slow visitor, in its /tmp, which is in memory.
    headers = {"X-Accel-Buffering": "no"} if export.layout == Layout.EVERYTHING else None
    return FileResponse(path, media_type=file.media_type, filename=name, headers=headers)


@router.delete("/{export_id}", status_code=204)
def delete_export(export_id: PathId, request: Request, db: DbSession, user: Writer) -> None:
    export = db.get(Export, export_id)
    if export is None:
        raise ApiError(404, "not_found")
    if not _may_delete(export, user):
        raise ApiError(403, "not_allowed")
    job_id, suffix = export.job_id, _FILES[export.layout].suffix
    # First the job and then the exports, as the worker does when it stores a file. It may just be
    # doing so, and then this waits, and reads what it stored.
    db.commit()
    held_job = select(Job).where(Job.id == job_id).with_for_update()
    job = db.scalars(held_job.execution_options(populate_existing=True)).one_or_none()
    if job is None or not jobs.is_at_work(job, datetime.now(UTC)):
        files.remove_unfinished(_data_dir(request), job_id)  # its worker is gone
    # All rows, not only this one: none may take up an equal file until this one is gone.
    held = db.execute(select(Export.id, Export.sha256).with_for_update()).all()
    sha256 = next((found for held_id, found in held if held_id == export_id), None)
    # The export goes with its job. If that is being done, the worker notices and drops it.
    db.execute(delete(Job).where(Job.id == job_id))
    if sha256 is not None and not any(
        found == sha256 for held_id, found in held if held_id != export_id
    ):
        # Before the commit, which is at the end of the request, because the rows are held only
        # until then: afterward the worker could take up an equal file just as it goes. If the
        # commit fails, the export stays in the list without its file. The download then says
        # file_gone, and it can be deleted again.
        files.remove(_data_dir(request), sha256, suffix)
