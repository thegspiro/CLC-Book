"""Photos that somebody copied into the folder on the server, taken in by the worker."""

import errno
import hashlib
import io
import os
import shutil
import threading
import time
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from sqlalchemy import Engine, func, select, text, update
from sqlalchemy.orm import Session

from clcbook.app import create_app
from clcbook.config import Settings
from clcbook.exports import jobs, worker
from clcbook.exports.worker import HANDLERS, JobFailed, Running
from clcbook.models import Job, Photo, Role
from clcbook.photos import PHOTO_FOLDER, PHOTOS, folder, kinds, store
from clcbook.uploads import files as uploads
from clcbook.uploads.store import LEFT_FREE
from tests.integration.test_photos import Photographer
from tests.integration.test_restore_guards import wait_until
from tests.integration.test_worker import Worker
from tests.photo_files import drawn, saved

Json = dict[str, Any]


@pytest.fixture
def settings(settings: Settings, tmp_path: Path) -> Settings:
    data = tmp_path / "data"
    data.mkdir()
    return settings.model_copy(update={"data_dir": data})


@pytest.fixture
def app(db: Session, settings: Settings) -> Iterator[FastAPI]:
    app = create_app(settings)
    yield app
    app.state.engine.dispose()


@pytest.fixture
def admin(app: FastAPI, db: Session) -> Photographer:
    return Photographer(app, db, Role.ADMIN)


@pytest.fixture
def incoming(settings: Settings) -> Path:
    path = settings.data_dir / "incoming"
    path.mkdir()
    return path


@pytest.fixture
def begin(settings: Settings, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Any]:
    monkeypatch.setattr(worker, "LOOK_SECONDS", 0.05)
    begun: list[Worker] = []

    def begin(**handlers: Any) -> Worker:
        # The copies of the photos are for other tests.
        all_of_them = dict(HANDLERS) | {PHOTOS: lambda _: None} | handlers
        begun.append(Worker(settings, all_of_them, tmp_path / "alive"))
        return begun[-1]

    yield begin
    for one in begun:
        one.end()


def lay(path: Path, content: bytes, age: float = 3600) -> Path:
    """As a file that was copied there some time ago."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(content)
    os.utime(path, (time.time() - age,) * 2)
    return path


def many(incoming: Path, count: int) -> list[bytes]:
    """So many that begin as a photo does, and are no more than that."""
    contents = [b"\xff\xd8\xff" + str(n).encode() for n in range(count)]
    for n, content in enumerate(contents):
        lay(incoming / f"roll {n % 7}" / f"{n}.jpg", content)
    return contents


def seen(admin: Photographer) -> Json:
    found: Json = admin.ask("GET", "/folder")
    return found


def run_of(admin: Photographer) -> Json:
    found: Json = admin.ask("GET", "/folder/run")["run"]
    return found


def take_in(admin: Photographer) -> Json:
    """One run from its beginning to its end."""
    begun = admin.ask("POST", "/folder/take-in")["run"]
    assert begun["state"] == "running"
    wait_until(lambda: run_of(admin)["state"] != "running")
    return run_of(admin)


def counts(run: Json) -> tuple[str, int, int, int]:
    return run["state"], run["new"], run["there"], run["not_taken"]


def names(db: Session) -> list[str]:
    db.rollback()
    return sorted(db.scalars(select(Photo.file_name)))


def reading(monkeypatch: pytest.MonkeyPatch) -> list[bytes]:
    """The files that are opened to be copied."""
    copied, opened = folder._copied, []

    def counted(running: Running, found: folder.Found) -> Any:
        opened.append(found.path)
        return copied(running, found)

    monkeypatch.setattr(folder, "_copied", counted)
    return opened


def test_what_is_in_the_folder_becomes_the_library(
    admin: Photographer, db: Session, settings: Settings, incoming: Path, begin: Any
) -> None:
    first, second = saved(drawn()), saved(drawn(90), "TIFF")
    away = lay(settings.data_dir / "elsewhere" / "secret.jpg", saved(drawn(80)))
    lay(incoming / "Boats 1987" / "July" / "IMG_1.JPG", first)
    lay(incoming / "no ending", second)
    lay(incoming / "list.txt", b"What is in here")
    lay(incoming / "@eaDir" / "small.jpg", saved(drawn(70)))  # what the makers of a server add
    lay(incoming / ".hidden" / "x.jpg", saved(drawn(71)))
    lay(incoming / "Boats 1987" / "._IMG_1.JPG", saved(drawn(72)))
    (incoming / "link.jpg").symlink_to(away)
    (incoming / "all of it").symlink_to(away.parent)
    os.mkfifo(incoming / "pipe.jpg")
    before = {
        path: (path.stat().st_mtime_ns, path.stat().st_mode) for path in incoming.rglob("*.JPG")
    }
    now = seen(admin)
    assert (now["photos"], now["new"], now["run"]) == (2, 2, None)
    assert now["bytes"] == len(first) + len(second) and now["needed"] > now["bytes"]
    assert now["fits"] is True and now["folder"].endswith("/incoming")
    begin()
    assert counts(take_in(admin)) == ("ended", 2, 0, 0)
    # The folder is a part of the name, for whoever uses folders to sort.
    assert names(db) == ["Boats 1987/July/IMG_1.JPG", "no ending"]
    for content, extension in ((first, "jpg"), (second, "tif")):
        kept = settings.data_dir / "kept" / f"{hashlib.sha256(content).hexdigest()}.{extension}"
        assert kept.read_bytes() == content
    assert len(list((settings.data_dir / "kept").iterdir())) == 3  # with the one for parts
    assert not list((settings.data_dir / "kept" / ".clcbook-partial").iterdir())
    for path, was in before.items():
        assert (path.stat().st_mtime_ns, path.stat().st_mode) == was
        assert path.stat().st_nlink == 1  # its own, so that it can be changed or deleted
    now = seen(admin)
    assert (now["photos"], now["new"], now["bytes"], now["needed"]) == (2, 0, 0, 0)
    photo = next(one for one in admin.every() if "/" in one["file_name"])
    answer = admin.file(photo["id"], "original")
    assert "IMG_1.JPG" in answer.headers["content-disposition"]
    assert "July" not in answer.headers["content-disposition"]


def test_the_copies_are_made_too(
    admin: Photographer, db: Session, incoming: Path, begin: Any
) -> None:
    lay(incoming / "one.jpg", saved(drawn()))
    begin(**{PHOTOS: HANDLERS[PHOTOS]})
    take_in(admin)
    wait_until(lambda: [one["state"] for one in admin.every()] == ["ready"])


def test_a_second_run_reads_only_what_is_new(
    admin: Photographer,
    db: Session,
    settings: Settings,
    incoming: Path,
    begin: Any,
    monkeypatch: Any,
) -> None:
    contents = [saved(drawn(width)) for width in (60, 61, 62)]
    for n, content in enumerate(contents):
        lay(incoming / f"{n}.jpg", content)
    lay(incoming / "letter", b"Dear Ann")
    begin()
    assert counts(take_in(admin)) == ("ended", 3, 0, 0)
    opened = reading(monkeypatch)
    lay(incoming / "new.jpg", saved(drawn(63)))
    os.utime(incoming / "1.jpg", (1, 1))  # the same as before, but nothing can tell without a look
    lay(incoming / "2.jpg", saved(drawn(64)))
    assert seen(admin)["new"] == 3
    assert counts(take_in(admin)) == ("ended", 2, 2, 0)
    assert sorted(opened) == [b"1.jpg", b"2.jpg", b"new.jpg"]
    # One whose original is lost is brought back.
    lost = settings.data_dir / "kept" / f"{hashlib.sha256(contents[0]).hexdigest()}.jpg"
    lost.unlink()
    assert seen(admin)["new"] == 1
    assert counts(take_in(admin)) == ("ended", 0, 4, 0)
    assert lost.read_bytes() == contents[0] and len(names(db)) == 5


def test_the_same_bytes_are_one_photo(
    admin: Photographer, db: Session, incoming: Path, begin: Any
) -> None:
    content = saved(drawn())
    photo = admin.add(content, "sent.jpg")["photo"]
    admin.write(photo, note="mine")
    for name in ("a.jpg", "b.jpg", "c/a.jpg"):
        lay(incoming / name, content)
    twice = saved(drawn(90))
    lay(incoming / "x.jpg", twice)
    lay(incoming / "y.jpg", twice)
    begin()
    assert counts(take_in(admin)) == ("ended", 1, 4, 0)
    assert names(db) == ["sent.jpg", "x.jpg"] and admin.read(photo["id"])["note"] == "mine"


def test_one_that_has_a_better_file_since_does_not_come_in_again(
    admin: Photographer,
    db: Session,
    settings: Settings,
    incoming: Path,
    begin: Any,
    monkeypatch: Any,
) -> None:
    small, sharp = saved(drawn(60)), saved(drawn(900))
    lay(incoming / "small.jpg", small)
    begin()
    assert counts(take_in(admin)) == ("ended", 1, 0, 0)
    (photo,) = admin.every()
    given = {"upload_id": admin.send(sharp, "sharp.jpg")}
    now = admin.give(photo, **given)
    opened = reading(monkeypatch)
    assert seen(admin)["new"] == 0
    assert counts(take_in(admin)) == ("ended", 0, 1, 0) and opened == []
    # Also under another name, and if nothing can be told without a look.
    lay(incoming / "again" / "small.jpg", small)
    os.utime(incoming / "small.jpg", (1, 1))
    assert counts(take_in(admin)) == ("ended", 0, 2, 0) and len(opened) == 2
    assert [one["id"] for one in admin.every()] == [photo["id"]]
    assert admin.read(photo["id"])["file"] == now["file"]
    # Its own file is what counts, and not the one that the photo has now.
    kept = settings.data_dir / "kept"
    (kept / f"{hashlib.sha256(sharp).hexdigest()}.jpg").unlink()
    assert seen(admin)["new"] == 0
    lost = kept / f"{hashlib.sha256(small).hexdigest()}.jpg"
    lost.unlink()
    assert seen(admin)["new"] == 2
    assert counts(take_in(admin)) == ("ended", 0, 2, 0) and lost.read_bytes() == small
    assert len(names(db)) == 1


def test_a_better_file_from_the_folder_is_there_while_another_photo_has_it(
    admin: Photographer, db: Session, incoming: Path, begin: Any
) -> None:
    small = admin.add(saved(drawn(60)), "small.jpg")["photo"]
    lay(incoming / "sharp.jpg", saved(drawn(900)))
    begin()
    assert counts(take_in(admin)) == ("ended", 1, 0, 0)
    better = next(one for one in admin.every() if one["id"] != small["id"])
    body = {"photo_id": better["id"], "agreed": True}
    now = admin.give(small, **body)
    lay(incoming / "sharp again.jpg", saved(drawn(900)))
    assert counts(take_in(admin)) == ("ended", 0, 2, 0)
    assert admin.read(small["id"])["file"] == now["file"] and admin.read(better["id"])["removed"]
    assert len(names(db)) == 2


def test_one_that_is_still_being_copied_is_left_for_the_next_time(
    admin: Photographer, db: Session, incoming: Path, begin: Any, monkeypatch: Any
) -> None:
    whole = saved(drawn(600, 400))
    lay(incoming / "large.jpg", whole[:4000])
    lay(incoming / "good.jpg", saved(drawn()))
    read = folder._pieces

    def grows(file: io.BufferedReader) -> Iterator[bytes]:
        for piece in read(file):
            yield piece
            if os.fsencode(file.name).endswith(b"large.jpg"):
                lay(incoming / "large.jpg", whole)

    monkeypatch.setattr(folder, "_pieces", grows)
    begin()
    run = take_in(admin)
    assert counts(run) == ("ended", 1, 0, 1)
    assert run["troubles"] == [{"name": "large.jpg", "problem": "still_copied"}]
    assert names(db) == ["good.jpg"]
    monkeypatch.setattr(folder, "_pieces", read)
    assert counts(take_in(admin)) == ("ended", 1, 1, 0)


def test_one_that_was_written_a_moment_ago_is_waited_for(
    admin: Photographer, db: Session, incoming: Path, begin: Any, monkeypatch: Any
) -> None:
    """Some programs give a file its whole size first and fill it then, which its time tells."""
    monkeypatch.setattr(folder, "QUIET_SECONDS", 2.0)
    content, stop = saved(drawn(600, 400)), threading.Event()
    lay(incoming / "a.jpg", b"\xff\xd8\xff" + bytes(len(content) - 3), age=0)
    lay(incoming / "b.jpg", saved(drawn(61)), age=0)
    lay(incoming / "c.jpg", saved(drawn(62)))

    def fill() -> None:
        while not stop.wait(0.2):
            lay(incoming / "a.jpg", b"\xff\xd8\xff" + bytes(len(content) - 3), age=0)

    filling = threading.Thread(target=fill)
    filling.start()
    try:
        opened = reading(monkeypatch)
        begin()
        run = take_in(admin)
    finally:
        stop.set()
        filling.join()
    assert opened[0] == b"c.jpg"  # nothing else has to wait
    assert counts(run) == ("ended", 2, 0, 1)
    assert run["troubles"] == [{"name": "a.jpg", "problem": "still_copied"}]
    lay(incoming / "a.jpg", content)
    assert counts(take_in(admin)) == ("ended", 1, 2, 0)


def test_an_export_goes_before_a_file_that_is_waited_for(
    admin: Photographer, db: Session, incoming: Path, begin: Any
) -> None:
    lay(incoming / "a.jpg", saved(drawn()))
    lay(incoming / "b.jpg", saved(drawn(61)), age=0)
    begin(draft=lambda _: None)
    assert folder.QUIET_SECONDS >= 60  # a copy over the network can stop for a while
    admin.ask("POST", "/folder/take-in")
    wait_until(lambda: run_of(admin)["new"] == 1)  # what is done is told before that
    db.rollback()
    export = jobs.add(db, "draft", None, datetime.now(UTC))
    db.commit()

    def is_made() -> bool:
        db.rollback()
        return db.scalar(select(Job.state).where(Job.id == export.id)) == "done"

    wait_until(is_made)
    assert run_of(admin)["state"] == "running"
    assert counts(admin.ask("POST", "/folder/stop")["run"]) == ("stopped", 1, 0, 0)


@pytest.mark.parametrize("kind", ["JPEG", "PNG"])
def test_one_that_ends_too_early_is_named_and_gives_way_to_the_whole_one(
    admin: Photographer, db: Session, incoming: Path, begin: Any, kind: str
) -> None:
    """As after a copy over the network that stopped for so long that it looked done."""
    whole = saved(drawn(600, 400), kind)
    lay(incoming / "a.jpg", whole[: len(whole) * 2 // 3])
    lay(incoming / "b.jpg", saved(drawn()))
    begin()
    run = take_in(admin)
    early = [{"name": "a.jpg", "problem": "ends_early"}]
    assert counts(run) == ("ended", 2, 0, 0)
    assert (run["early"], run["troubles"], run["replaced"]) == (1, early, [])
    damaged = next(one["id"] for one in admin.every() if one["file_name"] == "a.jpg")
    assert seen(admin)["new"] == 0  # there is nothing better to be had
    again = take_in(admin)
    assert (counts(again), again["troubles"]) == (("ended", 0, 2, 0), early)
    lay(incoming / "a.jpg", b"")  # it is copied anew, and that is broken off too
    assert counts(take_in(admin)) == ("ended", 0, 1, 1)
    lay(incoming / "a.jpg", whole)
    run = take_in(admin)
    assert counts(run) == ("ended", 1, 1, 0)
    assert (run["early"], run["troubles"]) == (0, [])
    assert run["replaced"] == [{"photo_id": damaged, "name": "a.jpg"}]
    assert take_in(admin)["replaced"] == run["replaced"]
    admin.ask("POST", f"/{damaged}/remove")
    assert run_of(admin)["replaced"] == []


def test_one_that_was_found_to_be_damaged_gives_way_too(
    admin: Photographer, db: Session, incoming: Path, begin: Any
) -> None:
    whole = saved(drawn(600, 400), "TIFF")
    lay(incoming / "a.tif", whole[: len(whole) // 2])
    begin()
    assert take_in(admin)["troubles"] == []
    db.execute(update(Photo).values(state="faulty", problem="photo_damaged"))
    db.commit()
    lay(incoming / "a.tif", whole)
    replaced = take_in(admin)["replaced"]
    assert replaced == [{"photo_id": admin.every()[-1]["id"], "name": "a.tif"}]
    # The good one is not, also if somebody has worked on it and laid it there again.
    lay(incoming / "a.tif", saved(drawn(601, 400), "TIFF"))
    assert take_in(admin)["replaced"] == replaced


def test_a_file_mends_the_original_that_the_drive_has_damaged(
    admin: Photographer, db: Session, settings: Settings, incoming: Path, begin: Any
) -> None:
    content = saved(drawn())
    lay(incoming / "a.jpg", content)
    begin()
    take_in(admin)
    kept = next((settings.data_dir / "kept").glob("*.jpg"))
    kept.write_bytes(bytes(len(content)))  # as long as before
    assert seen(admin)["new"] == 0  # nobody has looked into it since
    db.execute(update(Photo).values(problem="photo_unreadable"))
    db.commit()
    assert seen(admin)["new"] == 1
    assert counts(take_in(admin)) == ("ended", 0, 1, 0)
    assert kept.read_bytes() == content and [one["problem"] for one in admin.every()] == [None]


def test_what_is_the_matter_with_another_file_says_nothing_of_the_one_in_the_folder(
    admin: Photographer, db: Session, incoming: Path, begin: Any
) -> None:
    lay(incoming / "a.jpg", saved(drawn()))
    begin()
    take_in(admin)
    (photo,) = admin.every()
    admin.give(photo, upload_id=admin.send(saved(drawn(900)), "sharp.jpg"))
    db.execute(update(Photo).values(problem="photo_unreadable"))
    db.commit()
    assert seen(admin)["new"] == 0


def test_a_damaged_one_that_was_given_another_file_is_not_offered_for_removal(
    admin: Photographer, db: Session, incoming: Path, begin: Any
) -> None:
    whole = saved(drawn(600, 400))
    lay(incoming / "a.jpg", whole[:-2])
    begin()
    take_in(admin)
    (photo,) = admin.every()
    better = saved(drawn(900, 600))
    lay(incoming / "a.jpg", whole)
    assert [one["photo_id"] for one in take_in(admin)["replaced"]] == [photo["id"]]
    admin.give(photo, upload_id=admin.send(better, "sharp.jpg"))
    assert run_of(admin)["replaced"] == []
    assert take_in(admin)["replaced"] == []


def test_one_without_an_ending_that_cannot_be_read_once_is_no_other_file(
    admin: Photographer, db: Session, incoming: Path, begin: Any, monkeypatch: Any
) -> None:
    lay(incoming / "scan", saved(drawn()))
    opens = os.open

    def fails(path: Any, *more: Any, **options: Any) -> int:
        if os.fsencode(path).endswith(b"/scan"):
            raise OSError(errno.EIO, "a drive that fails")
        return opens(path, *more, **options)

    begin()
    with monkeypatch.context() as patch:
        patch.setattr(os, "open", fails)
        run = take_in(admin)
    assert counts(run) == ("ended", 0, 0, 1)
    assert run["troubles"] == [{"name": "scan", "problem": "photo_not_read"}]
    assert counts(take_in(admin)) == ("ended", 1, 0, 0)


def test_two_workers_have_their_own_copies(tmp_path: Path) -> None:
    """One can be away for so long that another took its job. In containers all have one number."""
    first, second, other = (uploads.scratch(tmp_path, n) for n in (1, 1, 2))
    assert len({first, second, other}) == 3
    for path in (first, second, other):
        path.write_bytes(b"x")
    sending = first.with_name("7")
    sending.write_bytes(b"x")
    uploads.clear_scratch(tmp_path, {2})
    assert {path.name for path in first.parent.iterdir()} == {other.name, "7"}


def test_what_cannot_be_read_is_named(
    admin: Photographer, db: Session, incoming: Path, begin: Any, monkeypatch: Any
) -> None:
    lay(incoming / "closed.jpg", saved(drawn(61)))
    lay(incoming / "closed" / "x.jpg", saved(drawn(62)))
    lay(incoming / "empty.jpg", b"")
    lay(incoming / "large.jpg", saved(drawn(900, 900)))
    lay(incoming / "page.jpg", b"<html>")
    lay(incoming / "good.jpg", saved(drawn()))
    # The tests may run as root, who may read everything.
    opens, scans = os.open, os.scandir

    def may_not(path: Any, *more: Any, **options: Any) -> int:
        if os.fsencode(path).endswith(b"/closed.jpg"):
            raise PermissionError(13, "no")
        return opens(path, *more, **options)

    def may_not_look(path: Any) -> Any:
        if os.fsencode(path).endswith(b"/closed"):
            raise PermissionError(13, "no")
        return scans(path)

    begin()
    with monkeypatch.context() as patch:
        patch.setattr(kinds, "LARGEST", 3000)
        patch.setattr(os, "open", may_not)
        patch.setattr(os, "scandir", may_not_look)
        run = take_in(admin)
    assert {one["name"]: one["problem"] for one in run["troubles"]} == {
        "closed.jpg": "not_allowed_to_read",
        "closed": "not_allowed_to_read",
        "empty.jpg": "empty_file",
        "large.jpg": "too_big",
        "page.jpg": "wrong_kind",
    }
    assert counts(run) == ("ended", 1, 0, 5) and names(db) == ["good.jpg"]


def test_names_that_are_no_text_and_very_long_ones(
    admin: Photographer, db: Session, incoming: Path, begin: Any
) -> None:
    raw = os.fsencode(incoming) + b"/Caf\xe9 \x07 1950.jpg"
    with open(raw, "wb") as file:
        file.write(saved(drawn(61)))
    os.utime(raw, (1, 1))
    lay(incoming / "Zoë 😀.jpg", saved(drawn(62)))
    deep = incoming / ("a" * 200) / ("b" * 200) / "c.jpg"
    lay(deep, saved(drawn(63)))
    begin()
    assert counts(take_in(admin)) == ("ended", 3, 0, 0)
    (long,) = set(names(db)) - {"Café  1950.jpg", "Zoë 😀.jpg"}
    assert len(long) == 255 and long.startswith("…") and long.endswith("b/c.jpg")
    assert counts(take_in(admin)) == ("ended", 0, 3, 0)


def test_three_thousand_of_them(
    admin: Photographer, db: Session, incoming: Path, begin: Any, monkeypatch: Any
) -> None:
    many(incoming, 3000)
    began = time.monotonic()
    now = seen(admin)
    assert (now["photos"], now["new"]) == (3000, 3000) and time.monotonic() - began < 3
    begun = admin.ask("POST", "/folder/take-in")["run"]
    assert (begun["done"], begun["files"]) == (0, None)  # nobody has counted them yet
    begin()
    shown = []

    def is_over() -> bool:
        run = run_of(admin)
        shown.append(run["done"])
        assert run["files"] in (None, 3000)
        return str(run["state"]) != "running"

    wait_until(is_over, 150)  # some 15 ms for each, half of it for the asking
    assert counts(run_of(admin)) == ("ended", 3000, 0, 0)
    assert shown == sorted(shown) and len(set(shown)) > 3
    began = time.monotonic()
    assert seen(admin)["new"] == 0 and time.monotonic() - began < 3
    opened = reading(monkeypatch)
    began = time.monotonic()
    assert counts(take_in(admin)) == ("ended", 0, 3000, 0)
    assert time.monotonic() - began < 10 and opened == []


def test_one_that_is_stopped_halfway_goes_on_where_it_was(
    admin: Photographer, db: Session, incoming: Path, begin: Any, monkeypatch: Any
) -> None:
    many(incoming, 60)
    monkeypatch.setattr(folder, "STORE_SECONDS", 0.0)
    copied = folder._copied
    opened: list[bytes] = []

    def slow(running: Running, found: folder.Found) -> Any:
        if len(opened) == 25:
            while True:  # until the worker is told to stop
                running.go_on()
                time.sleep(0.02)
        opened.append(found.path)
        return copied(running, found)

    with monkeypatch.context() as patch:
        patch.setattr(folder, "_copied", slow)
        first = begin()
        admin.ask("POST", "/folder/take-in")
        wait_until(lambda: len(opened) == 25)
        first.end()
    run = run_of(admin)
    assert (run["state"], run["done"], run["files"], len(names(db))) == ("running", 25, 60, 25)
    again = reading(monkeypatch)
    begin()
    wait_until(lambda: run_of(admin)["state"] == "ended")
    assert counts(run_of(admin)) == ("ended", 60, 0, 0)
    assert len(again) == 35 and not set(again) & set(opened)


def test_an_export_goes_first_and_the_copies_come_in_between(
    admin: Photographer, db: Session, engine: Engine, incoming: Path, begin: Any, monkeypatch: Any
) -> None:
    many(incoming, 30)
    monkeypatch.setattr(folder, "STORE_SECONDS", 0.0)
    monkeypatch.setattr(folder, "TURN_FILES", 10)
    opened, order = reading(monkeypatch), []
    read = folder._pieces

    def asks(file: io.BufferedReader) -> Iterator[bytes]:
        if len(opened) == 3:
            with Session(engine) as asking:
                jobs.add(asking, "draft", admin.id, datetime.now(UTC))
                asking.commit()
        yield from read(file)

    monkeypatch.setattr(folder, "_pieces", asks)
    begin(
        draft=lambda _: order.append(("draft", len(opened))),
        **{PHOTOS: lambda _: order.append((PHOTOS, len(opened)))},
    )
    assert counts(take_in(admin)) == ("ended", 30, 0, 0)
    assert ("draft", 3) in order
    assert len([n for kind, n in order if kind == PHOTOS and n < 30]) >= 2


@pytest.fixture
def drive(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """What is free on it, which grows less with what is taken in."""
    usage, left = shutil.disk_usage, [10**15]
    keep = uploads.keep_copy

    def kept(data_dir: Path, path: Path, sha256: bytes, size: int, extension: str) -> None:
        keep(data_dir, path, sha256, size, extension)
        left[0] -= size

    monkeypatch.setattr(uploads, "keep_copy", kept)
    monkeypatch.setattr(shutil, "disk_usage", lambda path: usage(path)._replace(free=left[0]))
    return left


def test_no_room_is_said_before_it_starts_and_ends_it(
    admin: Photographer, db: Session, incoming: Path, begin: Any, drive: list[int]
) -> None:
    contents = [saved(drawn(width)) for width in (60, 61, 62)]
    for n, content in enumerate(contents):
        lay(incoming / f"{n}.jpg", content)
    begin()
    assert seen(admin)["fits"] is True
    drive[0] = LEFT_FREE + sum(map(len, contents))  # with nothing for the smaller copies
    now = seen(admin)
    assert now["fits"] is False and now["free"] == sum(map(len, contents)) < now["needed"]
    drive[0] = LEFT_FREE + len(contents[0]) + store.COPIES - 1
    run = take_in(admin)
    assert (run["state"], run["problem"], run["new"]) == ("failed", "no_room", 0)
    drive[0] = 10**15
    assert counts(take_in(admin)) == ("ended", 3, 0, 0)


def test_there_is_room_for_the_copies_of_all_that_were_taken_in(
    admin: Photographer, db: Session, incoming: Path, begin: Any, drive: list[int]
) -> None:
    """The database may be on the same drive, and would stop if that were full."""
    for width in (60, 61):
        admin.add(saved(drawn(width)))  # their copies are not made here either
    contents = many(incoming, 9)
    begin()
    before = seen(admin)
    assert before["needed"] == sum(map(len, contents)) + 11 * store.COPIES
    drive[0] = LEFT_FREE + 6 * store.COPIES + 100
    run = take_in(admin)
    assert (run["state"], run["problem"], run["new"]) == ("failed", "no_room", 4)
    assert drive[0] >= LEFT_FREE + 6 * store.COPIES
    drive[0] += 5 * store.COPIES
    assert counts(take_in(admin)) == ("ended", 5, 4, 0)


def test_a_file_that_does_not_fit_stops_no_other(
    admin: Photographer, db: Session, incoming: Path, begin: Any, drive: list[int]
) -> None:
    large = saved(drawn(900, 900))
    lay(incoming / "a.jpg", large + bytes(30_000_000))
    lay(incoming / "b.jpg", saved(drawn()))
    lay(incoming / "c.jpg", saved(drawn(90)))
    begin()
    drive[0] = LEFT_FREE + 25_000_000
    run = take_in(admin)
    assert counts(run) == ("ended", 2, 0, 1)
    assert run["troubles"] == [{"name": "a.jpg", "problem": "no_room_for_it"}]
    drive[0] = 10**15
    assert counts(take_in(admin)) == ("ended", 1, 2, 0)


def test_what_was_done_is_stored_before_it_ends_for_want_of_room(
    admin: Photographer, db: Session, incoming: Path, begin: Any, monkeypatch: Any
) -> None:
    many(incoming, 3)
    opened, read = reading(monkeypatch), folder._pieces

    def fills(file: io.BufferedReader) -> Iterator[bytes]:
        if len(opened) == 3:
            raise JobFailed("no_room")  # as if something else had filled the drive
        yield from read(file)

    monkeypatch.setattr(folder, "_pieces", fills)
    begin()
    run = take_in(admin)
    assert (run["state"], run["new"]) == ("failed", 2) and len(names(db)) == 2


@pytest.mark.parametrize("how", ["between two turns", "in the middle", "as an empty one"])
def test_the_folder_goes_away_while_they_are_taken_in(
    admin: Photographer, db: Session, incoming: Path, begin: Any, monkeypatch: Any, how: str
) -> None:
    """As when it is on another drive that is unplugged. Nobody is to think that all is in."""
    many(incoming, 9)
    monkeypatch.setattr(folder, "TURN_FILES", 100 if how == "in the middle" else 4)
    opened, copied = reading(monkeypatch), folder._copied

    def goes(running: Running, found: folder.Found) -> Any:
        done = copied(running, found)
        if len(opened) == 4:
            incoming.rename(incoming.with_name("away"))
            if how == "as an empty one":
                incoming.mkdir()
        return done

    monkeypatch.setattr(folder, "_copied", goes)
    begin()
    run = take_in(admin)
    assert (run["state"], run["problem"], run["new"]) == ("failed", "folder_gone", 4)
    assert run["not_taken"] == 0
    if incoming.exists():
        incoming.rmdir()
    incoming.with_name("away").rename(incoming)
    assert counts(take_in(admin)) == ("ended", 5, 4, 0)


def test_it_can_be_stopped(
    admin: Photographer, db: Session, incoming: Path, begin: Any, monkeypatch: Any
) -> None:
    many(incoming, 40)
    monkeypatch.setattr(folder, "STORE_SECONDS", 0.0)
    opened, read = reading(monkeypatch), folder._pieces

    def stops(file: io.BufferedReader) -> Iterator[bytes]:
        if len(opened) == 5:
            admin.ask("POST", "/folder/stop")
        yield from read(file)

    monkeypatch.setattr(folder, "_pieces", stops)
    begin()
    run = take_in(admin)
    assert run["state"] == "stopped"

    def is_over() -> bool:
        db.rollback()
        return not db.scalars(select(Job.id).where(Job.kind == PHOTO_FOLDER)).all()

    wait_until(is_over)
    assert run_of(admin)["new"] == 5 == len(names(db))  # what is in stays in
    monkeypatch.setattr(folder, "_pieces", read)
    assert counts(take_in(admin)) == ("ended", 35, 5, 0)
    assert admin.ask("POST", "/folder/stop")["run"]["state"] == "ended"


def test_pressed_twice_it_is_one_run(admin: Photographer, db: Session, incoming: Path) -> None:
    lay(incoming / "a.jpg", saved(drawn()))
    first = admin.ask("POST", "/folder/take-in")
    assert admin.ask("POST", "/folder/take-in") == first
    db.rollback()
    assert db.scalar(select(func.count()).select_from(Job)) == 1


def test_only_an_admin_may(app: FastAPI, db: Session) -> None:
    helper = Photographer(app, db, Role.CONTRIBUTOR)
    for method, path in (("GET", ""), ("GET", "/run"), ("POST", "/take-in"), ("POST", "/stop")):
        helper.refused("not_allowed", method, f"/folder{path}")


def test_the_folder_is_made_if_it_is_missing(
    admin: Photographer, settings: Settings, begin: Any
) -> None:
    now = seen(admin)
    assert (now["photos"], now["new"]) == (0, 0)
    path = settings.data_dir / "incoming"
    assert path.stat().st_mode & 0o777 == 0o770
    begin()
    assert counts(take_in(admin)) == ("ended", 0, 0, 0)
    path.rmdir()
    assert seen(admin)["photos"] == 0 and path.is_dir()


def test_a_photo_that_is_gone_from_the_database_is_taken_in_again(
    admin: Photographer, db: Session, incoming: Path, begin: Any
) -> None:
    """As after a restore of a backup from before it. The folder is as it was."""
    lay(incoming / "a.jpg", saved(drawn()))
    begin()
    take_in(admin)
    db.rollback()
    db.execute(text("DELETE FROM photos"))
    db.commit()
    assert seen(admin)["new"] == 1
    assert counts(take_in(admin)) == ("ended", 1, 0, 0)


def test_nothing_is_logged_of_the_names(
    admin: Photographer, incoming: Path, begin: Any, caplog: pytest.LogCaptureFixture
) -> None:
    lay(incoming / "Secret.jpg", b"")
    begin()
    take_in(admin)
    assert "ecret" not in caplog.text


def test_the_commands_make_the_folder(tmp_path: Path) -> None:
    folder.make_folder(tmp_path)
    folder.make_folder(tmp_path)
    assert (tmp_path / "incoming").is_dir()
    folder.make_folder(tmp_path / "not-there")  # and no more than a log entry comes of it
