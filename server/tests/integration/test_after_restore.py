"""Pages and drafts from before a restore, when the book has gone on without them.

A restore is done here as ops/backup/restore.sh does it: a number above all that are there, the
rows of the backup, and then the files after-restore*.sql, which are read from there.
ops/test/restore.sh tests the script itself, and with it how the number is found.
"""

import random
import time
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from sqlalchemy import Engine, insert, select, text, update
from sqlalchemy.orm import Session

from clcbook.app import create_app
from clcbook.config import Settings
from clcbook.models import (
    Audience,
    Base,
    GuestDevice,
    GuestPassword,
    Piece,
    PieceVersion,
    Role,
    Share,
)
from tests.integration import test_photos, test_subjects
from tests.integration.conftest import Alembic, make_user
from tests.integration.test_cli import finish, start
from tests.integration.test_outline import Json, book_text
from tests.integration.test_sources import OTHER_KEY, Person, change
from tests.integration.test_texts import Author, stored
from tests.photo_files import drawn, saved
from tests.unit.test_document import doc, p

OPS = Path(__file__).parents[3] / "ops" / "backup"
AFTERS = ("", "-sources", "-subjects", "-sharing", "-photos")
AFTER = [OPS / f"after-restore{of}.sql" for of in AFTERS]
SOURCE_TABLES = ("sources", "source_versions")
SUBJECT_TABLES = ("subjects", "subject_versions", "subject_links")
PHOTO_TABLES = ("photos", "photo_versions", "photo_files")
WRITING_TABLES = ("pieces", "piece_versions", "outline_steps")
SHARING_TABLES = ("shares", "guest_passwords", "guest_devices")
COMMENT_TABLES = ("comments", "comment_replies")
TABLES = (
    *WRITING_TABLES,
    *SOURCE_TABLES,
    *SUBJECT_TABLES,
    *SHARING_TABLES,
    *COMMENT_TABLES,
    *PHOTO_TABLES,
)
# Those whose ids a page that is still open may name.
# A device has no number of its own.
COUNTED = (
    *(name for name in TABLES if name != "guest_devices"),
    *("jobs", "exports", "imports", "uploads", "source_files", "source_passages"),
)
LEAP = 1_000_000  # as in restore.sh


@pytest.fixture
def app(db: Session, settings: Settings) -> Iterator[FastAPI]:
    app = create_app(settings)
    yield app
    app.state.engine.dispose()


@pytest.fixture
def admin(app: FastAPI, db: Session) -> Author:
    return Author(app, db, Role.ADMIN)


@dataclass
class Backup:
    rows: dict[str, list[dict[str, Any]]]
    next_ids: dict[str, int]


def back_up(db: Session) -> Backup:
    db.rollback()
    db.execute(text("SET SESSION information_schema_stats_expiry = 0"))
    next_id = "SELECT auto_increment FROM information_schema.tables WHERE table_name = :name"
    rows, next_ids = {}, {}
    for name in TABLES:
        rows[name] = [
            dict(row) for row in db.execute(select(Base.metadata.tables[name])).mappings()
        ]
        next_ids[name] = db.scalar(text(f"{next_id} AND table_schema = DATABASE()"), {"name": name})
    db.rollback()
    return Backup(rows, next_ids)


def highest(backup: Backup) -> int:
    revisions = [
        row["revision"] for rows in backup.rows.values() for row in rows if "revision" in row
    ]
    return max(0, *revisions, *(next_id or 1 for next_id in backup.next_ids.values()))


def restore(db: Session, backup: Backup, clock: int | None = None) -> None:
    """`clock` is what the server's clock says, in seconds since 2025. If it is wrong, it may say
    the same at each restore, or go back."""
    if clock is None:
        clock = int(time.time()) - 1_735_689_600
    fresh = max(clock, highest(back_up(db)) + LEAP, highest(backup) + LEAP)
    db.rollback()
    db.execute(text("SET FOREIGN_KEY_CHECKS = 0"))
    for name in TABLES:
        db.execute(text(f"TRUNCATE TABLE {name}"))
        if backup.rows[name]:
            db.execute(insert(Base.metadata.tables[name]), backup.rows[name])
        if backup.next_ids[name]:  # the devices count nothing
            db.execute(text(f"ALTER TABLE {name} AUTO_INCREMENT = {backup.next_ids[name]}"))
    db.execute(text("SET FOREIGN_KEY_CHECKS = 1"))
    db.execute(text(f"SET @fresh = {fresh}"))
    for script in AFTER:
        for statement in script.read_text().split(";"):
            if statement.strip():
                db.execute(text(statement))
    for name in TABLES:
        db.execute(text(f"ALTER TABLE {name} AUTO_INCREMENT = {fresh}"))
    db.commit()
    db.expire_all()


def test_a_page_from_before_cannot_write_over_newer_words(admin: Author) -> None:
    one = admin.chapter("One", p("a"))
    laptop = admin.open(one)
    backup = back_up(admin.db)
    assert admin.save(one, laptop, 1, p("ab"))["revision"] == 2
    restore(admin.db, backup)
    tablet = admin.open(one, take=True, device="Tablet")
    now = admin.save(one, tablet, admin.read(one)["revision"], p("a tablet"))
    admin.leave(one, tablet)
    admin.no_save("changed_since", one, laptop, 2, p("abc"))
    assert stored(admin.db, one).text == doc(p("a tablet"))
    assert admin.read(one)["revision"] == now["revision"]


@pytest.mark.parametrize("ahead", [0, 1, 5])
def test_the_page_that_had_the_piece_at_the_backup_is_refused(admin: Author, ahead: int) -> None:
    one = admin.chapter("One", *book_text())
    laptop = admin.open(one)
    admin.save(one, laptop, 1, p("at the backup"))
    backup = back_up(admin.db)
    for n in range(ahead):
        admin.save(one, laptop, 2 + n, p(f"later {n}"))
    restore(admin.db, backup)
    assert admin.read(one)["editing"] is None
    admin.no_save("changed_since", one, laptop, 2 + ahead, p("latest"))
    admin.unsent(one, p("latest"))
    # The first save after it always keeps what the backup had.
    token = admin.open(one)
    admin.save(one, token, admin.read(one)["revision"], p("anew"))
    kept = [admin.call("GET", f"/versions/{v['id']}")["text"] for v in admin.versions(one)]
    assert doc(p("latest")) in kept
    assert doc(p("at the backup")) in kept


@pytest.mark.parametrize("passed", [10, 1, 0, -3600])
def test_the_same_backup_restored_twice(admin: Author, passed: int) -> None:
    """Also if the clock says the same the second time, or went back."""
    one = admin.chapter("One", p("a"))
    backup = back_up(admin.db)
    restore(admin.db, backup, 70_000_000)
    between = admin.open(one)
    first = admin.read(one)["revision"]
    assert admin.save(one, between, first, p("ab"))["revision"] == first + 1
    restore(admin.db, backup, 70_000_000 + passed)
    token = admin.open(one)
    second = admin.read(one)["revision"]
    admin.save(one, token, second, p("a second time"))
    admin.leave(one, token)
    assert second > first + 1
    admin.no_save("changed_since", one, between, first + 1, p("abc"))


def test_another_piece_never_gets_the_number_of_one_that_is_gone(admin: Author) -> None:
    backup = back_up(admin.db)
    gone = admin.chapter("Gone", p("a"))
    token = admin.open(gone)
    restore(admin.db, backup)
    assert admin.chapter("New", p("b")) > gone
    admin.no_save("not_found", gone, token, 1, p("ab"))


def test_what_was_in_the_trash_has_its_30_days_anew(admin: Author) -> None:
    """Or it would be gone for good with the first look at the outline."""
    ids = {days: admin.chapter(f"{days} days", p("a")) for days in (1, 29, 31, 400)}
    kept = admin.chapter("Kept", p("a"))
    now = datetime.now(UTC)
    for piece_id in ids.values():
        admin.call("POST", "/outline/trash", {"item": {"piece_id": piece_id}})
    for days, piece_id in ids.items():
        old = update(Piece).where(Piece.id == piece_id)
        admin.db.execute(old.values(trashed_at=now - timedelta(days=days)))
        admin.db.commit()
    restore(admin.db, back_up(admin.db))
    outline = admin.outline()
    assert [entry["id"] for entry in outline["trash"]] == list(ids.values())  # in the same order
    for entry in outline["trash"]:
        ends = datetime.fromisoformat(entry["removed_at"]) - now
        assert abs(ends - timedelta(days=30)) < timedelta(minutes=5)
    assert stored(admin.db, kept).trashed_at is None


def test_a_clock_that_is_behind(admin: Author) -> None:
    """The numbers still go on from the highest there is."""
    one = admin.chapter("One", p("a"))
    ahead = 2_000_000_000
    admin.db.execute(update(Piece).values(revision=ahead))
    admin.db.commit()
    backup = back_up(admin.db)
    found = set()
    for _ in range(3):
        restore(admin.db, backup)
        found.add(admin.read(one)["revision"])
    assert len(found) == 3
    assert ahead < min(found) and max(found) < 2**31 - 100_000_000


# --- sources


def test_a_source_changed_since_the_backup_is_not_written_over(app: FastAPI, db: Session) -> None:
    laptop, tablet = Person(app, db, Role.ADMIN), Person(app, db, Role.CONTRIBUTOR)
    made = laptop.add()
    backup = back_up(db)
    seen = laptop.save(made, note="after the backup")
    restore(db, backup)
    (back,) = tablet.sources()
    assert back == made | {"revision": back["revision"]}
    now = tablet.save(back, note="from the tablet")
    # The number of the second state would have been given out again, for the words of the tablet.
    for old in (made, seen):
        body = change(old, note="from the laptop")
        laptop.refused("source_changed", "PUT", f"/{made['id']}", body)
    assert laptop.sources() == [now]


def test_earlier_versions_of_a_source_stay_in_order(app: FastAPI, db: Session) -> None:
    admin = Person(app, db, Role.ADMIN)
    one, other = admin.add(), admin.add(OTHER_KEY)
    now = admin.save(admin.save(one, note="2"), note="3")
    backup = back_up(db)
    for _ in range(2):
        restore(db, backup, 70_000_000)  # a clock that stands
        first, second = admin.sources()
        assert (first["note"], second["note"]) == (now["note"], other["note"])
        assert min(first["revision"], second["revision"]) > now["revision"]
        admin.save(admin.save(first, note="4"), note="5")
        kept = admin.versions(first)
        assert [version["note"] for version in kept] == ["4", "3", "2", one["note"]]
        assert kept[1]["created_at"] == now["updated_at"]


def test_another_source_never_gets_the_number_of_one_that_is_gone(
    app: FastAPI, db: Session
) -> None:
    admin = Person(app, db, Role.ADMIN)
    backup = back_up(db)
    gone = admin.add()
    restore(db, backup)
    assert admin.add(OTHER_KEY)["id"] > gone["id"]
    admin.refused("not_found", "PUT", f"/{gone['id']}", change(gone, note="new"))


@pytest.mark.parametrize("table", SOURCE_TABLES)
def test_a_clock_that_is_behind_for_sources(app: FastAPI, db: Session, table: str) -> None:
    """Also when only a version has the highest number, as after a change by hand."""
    admin = Person(app, db, Role.ADMIN)
    made = admin.save(admin.add(), note="new")
    ahead = 2_000_000_000
    db.execute(text(f"UPDATE {table} SET revision = {ahead}"))
    db.commit()
    backup = back_up(db)
    found = set()
    for _ in range(3):
        restore(db, backup)
        found.add(admin.sources()[0]["revision"])
    assert len(found) == 3
    assert ahead < min(found) and max(found) < 2**31 - 100_000_000
    assert admin.save(admin.sources()[0], note="newer")["id"] == made["id"]


# --- people, places, and things


def test_a_record_changed_since_the_backup_is_not_written_over(app: FastAPI, db: Session) -> None:
    laptop, tablet = (test_subjects.Person(app, db, role) for role in (Role.ADMIN, Role.ADMIN))
    made, other = laptop.named("Avery", "Tom")
    laptop.merge(other, made)
    made = laptop.now(made)
    backup = back_up(db)
    seen = laptop.save(made, note="after the backup")
    restore(db, backup)
    back = tablet.now(made)
    assert back == made | {"revision": back["revision"]}
    assert tablet.now(other)["merged_into"] == made["id"]
    now = tablet.save(back, note="from the tablet")
    for old in (made, seen):
        body = test_subjects.change(old, note="from the laptop")
        laptop.refused("subject_changed", "PUT", f"/{made['id']}", body)
    assert laptop.now(made) == now
    assert [version["note"] for version in laptop.versions(made)] == ["", ""]


def test_a_photo_described_since_the_backup_is_not_written_over(
    db: Session, settings: Settings, tmp_path: Path
) -> None:
    app = create_app(settings.model_copy(update={"data_dir": tmp_path}))
    laptop, tablet = (test_photos.Photographer(app, db, role) for role in (Role.ADMIN, Role.ADMIN))
    made = laptop.write(laptop.add(saved(drawn()))["photo"], note="at the backup")
    backup = back_up(db)
    seen = laptop.write(made, note="after the backup")
    restore(db, backup)
    back = tablet.read(made["id"])
    assert back == made | {"revision": back["revision"]}
    now = tablet.write(back, note="from the tablet")
    for old in (made, seen):
        body = test_photos.change(old, note="from the laptop")
        laptop.refused("photo_changed", "PUT", f"/{made['id']}", body)
    assert laptop.read(made["id"]) == now
    app.state.engine.dispose()


def test_another_record_never_gets_the_number_of_one_that_is_gone(
    app: FastAPI, db: Session
) -> None:
    admin = test_subjects.Person(app, db, Role.ADMIN)
    backup = back_up(db)
    gone = admin.add()
    restore(db, backup)
    assert admin.add(OTHER_KEY)["id"] > gone["id"]


# --- what is shared


def test_nothing_is_shared_after_a_restore(db: Session) -> None:
    """What was taken down or canceled since the backup must not open again."""
    now = datetime.now(UTC)
    piece_id = add_piece(db)
    body: Json = {"blocks": []}
    db.add_all(
        Share(slug=letter * 22, piece_id=piece_id, heading_id=heading, **how)
        for letter, heading, how in (
            ("a", "", {"audience": Audience.PUBLIC, "body": body, "published_at": now}),
            ("b", "h" * 12, {"audience": Audience.GUESTS, "body": body, "published_at": now}),
            ("c", "i" * 12, {"audience": Audience.PRIVATE}),
        )
    )
    long_ago = now - timedelta(days=100)
    works = GuestPassword(label="Readers", salt=b"s" * 16, hash=b"h" * 32, created_at=now)
    canceled = GuestPassword(
        label="Before", salt=b"s" * 16, hash=b"i" * 32, created_at=now, canceled_at=long_ago
    )
    db.add_all([works, canceled])
    db.flush()
    db.add(
        GuestDevice(
            token_hash=b"t" * 32,
            password_id=works.id,
            created_at=now,
            last_seen_at=now,
            expires_at=now + timedelta(days=30),
        )
    )
    db.commit()
    restore(db, back_up(db))
    shares = db.scalars(select(Share)).all()
    assert [(share.audience, share.body) for share in shares] == [(Audience.PRIVATE, None)] * 3
    ended = {found.label: found.canceled_at for found in db.scalars(select(GuestPassword))}
    assert ended["Before"] == long_ago  # when it was canceled is still known
    assert ended["Readers"] is not None and ended["Readers"] >= now - timedelta(minutes=5)
    assert db.scalars(select(GuestDevice)).all() == []


# --- what the update makes after the restore


def add_piece(db: Session) -> int:
    piece = Piece(kind="chapter", place="body", position=0, title="", updated_at=datetime.now(UTC))
    db.add(piece)
    db.commit()
    return piece.id


def next_ids(engine: Engine) -> dict[str, int]:
    """The id that each table gives next, without giving it."""
    with engine.connect() as connection:
        connection.execute(text("SET SESSION information_schema_stats_expiry = 0"))
        rows = connection.execute(
            text(
                "SELECT table_name, COALESCE(auto_increment, 1) FROM information_schema.tables "
                "WHERE table_schema = DATABASE()"
            )
        )
        found: dict[str, int] = {name: next_id for name, next_id in rows.all()}
    return {name: found[name] for name in COUNTED}


# How far the update came before it was cut off, if it was: nothing done, the tables made, all of
# them made, and one of them raised.
@pytest.mark.parametrize("cut_off_at", ["0001", "0002", "0003", "0004", "head", "raised"])
def test_a_backup_from_before_the_writing(
    alembic: Alembic, engine: Engine, cut_off_at: str
) -> None:
    """The restore finds no pieces to renumber, and then the update makes the tables."""
    alembic.upgrade("0001")
    with Session(engine) as session:
        session.add(make_user())
        session.commit()
        # restore.sh does this to every table there is.
        session.execute(text("ALTER TABLE users AUTO_INCREMENT = 60000000"))
    alembic.upgrade("head" if cut_off_at == "raised" else cut_off_at)
    if cut_off_at == "raised":
        with engine.connect() as connection:
            connection.execute(text("ALTER TABLE pieces AUTO_INCREMENT = 60000005"))
    assert finish(start("migrate")).returncode == 0
    ids = next_ids(engine)
    assert min(ids.values()) >= 60_000_000
    with Session(engine) as session:
        assert add_piece(session) == ids["pieces"]
    # Once is enough.
    assert finish(start("migrate")).returncode == 0
    assert next_ids(engine) == ids | {"pieces": ids["pieces"] + 1}


@pytest.mark.parametrize("cut_off_at", ["before", "0003", "0004", "head", "raised"])
@pytest.mark.parametrize("made_at", ["0002", "0003"])
def test_a_backup_from_before_the_sources(
    alembic: Alembic, engine: Engine, made_at: str, cut_off_at: str
) -> None:
    """It has pieces, whose next ids the restore made high. The update must do so for the rest."""
    alembic.upgrade(made_at)
    with Session(engine) as session:
        session.add(make_user())
        assert add_piece(session) == 1
        for table in ("users", "pieces", "piece_versions", "outline_steps"):
            session.execute(text(f"ALTER TABLE {table} AUTO_INCREMENT = 60000000"))
    if cut_off_at != "before":
        alembic.upgrade("head" if cut_off_at == "raised" else cut_off_at)
    if cut_off_at == "raised":
        with engine.connect() as connection:
            connection.execute(text("ALTER TABLE sources AUTO_INCREMENT = 60000005"))
    for _ in range(2):  # once is enough
        assert finish(start("migrate")).returncode == 0
        ids = next_ids(engine)
        assert {name: ids[name] for name in WRITING_TABLES} == {
            "pieces": 60_000_000,
            "piece_versions": 60_000_000,
            "outline_steps": 60_000_000,
        }
        later = (
            *SOURCE_TABLES,
            *SUBJECT_TABLES,
            *("source_files", "source_passages"),
            "shares",
            "guest_passwords",
            *COMMENT_TABLES,
            *PHOTO_TABLES,
        )
        assert min(ids[name] for name in later) >= 60_000_000
        if cut_off_at == "raised":
            assert ids["sources"] == 60_000_005


def test_pieces_that_count_from_1_go_on_so(alembic: Alembic, engine: Engine) -> None:
    alembic.upgrade("head")
    with Session(engine) as session:
        assert add_piece(session) == 1
        session.execute(text("ALTER TABLE users AUTO_INCREMENT = 60000000"))
    assert finish(start("migrate")).returncode == 0
    assert next_ids(engine)["pieces"] == 2


def test_a_backup_from_before_the_exports(alembic: Alembic, engine: Engine) -> None:
    """The restore renumbers what the backup has, and the update makes the tables of the exports.
    An id of before then names nothing, and so nobody else's PDF."""
    alembic.upgrade("0004")
    with Session(engine) as session:
        assert add_piece(session) == 1
        for name in ("users", *WRITING_TABLES, *SOURCE_TABLES):
            session.execute(text(f"ALTER TABLE {name} AUTO_INCREMENT = 60000000"))
    assert finish(start("migrate")).returncode == 0
    ids = next_ids(engine)
    assert {ids[name] for name in (*WRITING_TABLES, *SOURCE_TABLES)} == {60_000_000}
    assert min(ids["jobs"], ids["exports"], ids["imports"]) >= 60_000_000


def test_a_new_book_counts_from_1(engine: Engine) -> None:
    for _ in range(2):
        assert finish(start("migrate")).returncode == 0
    assert set(next_ids(engine).values()) == {1}
    with Session(engine) as session:
        assert add_piece(session) == 1


# --- any order of events


@dataclass
class Window:
    """A page as web/src/writing/desks.ts has it, or the draft that it left."""

    piece: int
    token: str
    base: int
    began: Json  # the text its next save starts from
    words: Json | None = None  # not sent yet


class Story:
    def __init__(self, author: Author, seed: int) -> None:
        self.author, self.db, self.chance = author, author.db, random.Random(seed)
        self.windows: list[Window] = []
        self.backups: list[Backup] = []
        self.count = 0

    def pieces(self) -> list[int]:
        self.db.rollback()
        return list(self.db.scalars(select(Piece.id)))

    def texts(self, piece_id: int) -> list[Json]:
        self.db.rollback()
        versions = select(PieceVersion.text).where(PieceVersion.piece_id == piece_id)
        return list(self.db.scalars(versions))

    def ask(self, method: str, path: str, body: Any) -> tuple[int, Any]:
        answer = self.author.http.request(method, f"/api{path}", json=body)
        assert answer.status_code < 500 and answer.status_code != 422
        return answer.status_code, answer.json() if answer.content else None

    def open(self, piece_id: int, take: bool) -> Window | None:
        body = {"device": "x", "take": take}
        status, found = self.ask("POST", f"/pieces/{piece_id}/editing", body)
        if status != 200:
            return None
        piece = found["piece"]
        return Window(piece_id, found["token"], piece["revision"], piece["text"])

    def save(self, window: Window) -> bool:
        """What it writes over is the text it began with, or is among the versions."""
        assert window.words is not None
        self.db.rollback()
        replaced = self.db.scalar(select(Piece.text).where(Piece.id == window.piece))
        body = {"token": window.token, "revision": window.base, "text": window.words}
        status, answer = self.ask("PUT", f"/pieces/{window.piece}/text", body)
        if status != 200:
            return False
        if replaced not in (window.began, window.words):
            assert replaced in self.texts(window.piece), "words are lost"
        window.base, window.began, window.words = answer["revision"], window.words, None
        return True

    def finish(self, window: Window) -> None:
        """Its words go in or are kept, by the rule of desks.ts, which compares the number."""
        self.windows.remove(window)
        if window.words is None or self.save(window):
            self.ask("POST", f"/pieces/{window.piece}/editing/leave", {"token": window.token})
            return
        there = window.piece in self.pieces()
        now = self.author.read(window.piece) if there else None
        if now is not None and now["revision"] == window.base:
            anew = self.open(window.piece, take=True)
            assert anew is not None
            if anew.base == window.base:
                window.token = anew.token
                assert self.save(window)
                return
        words = {"text": window.words, "reason": "unsent"}
        status, _ = self.ask("POST", f"/pieces/{window.piece}/versions", words)
        assert status == (200 if there else 404)  # and then it stays in the browser

    def write(self, window: Window) -> None:
        self.count += 1
        window.words = doc(p(f"words {self.count}"))

    def step(self) -> None:
        what = self.chance.choices(
            ("new", "open", "visit", "write", "save", "finish", "back up", "restore"),
            (1, 4, 6, 10, 10, 4, 2, 3),
        )[0]
        some = self.chance.choice(self.windows) if self.windows else None
        if what == "new":
            self.author.chapter(f"Piece {self.count}", p("made"))
        elif what == "open" and (pieces := self.pieces()):
            window = self.open(self.chance.choice(pieces), self.chance.random() < 0.7)
            self.windows += [window] if window else []
        elif what == "visit" and (pieces := self.pieces()):
            window = self.open(self.chance.choice(pieces), take=True)
            assert window is not None
            self.windows.append(window)
            for _ in range(self.chance.randint(1, 3)):
                self.write(window)
                assert self.save(window)
            self.finish(window)
        elif what == "write" and some is not None:
            self.write(some)
        elif what == "save" and some is not None and some.words is not None:
            if not self.save(some):
                self.finish(some)
        elif what == "finish" and some is not None:
            self.finish(some)
        elif what == "back up":
            self.backups.append(back_up(self.db))
        elif what == "restore":
            restore(self.db, self.chance.choice(self.backups), 70_000_000)  # a clock that stands


@pytest.mark.parametrize("seed", (2, 6, 10, 11))
def test_no_order_of_events_loses_words(admin: Author, seed: int) -> None:
    """Each of these seeds lost words before a restore gave out new numbers."""
    story = Story(admin, seed)
    admin.chapter("One", p("made"))
    story.backups.append(back_up(admin.db))
    for _ in range(200):
        story.step()
