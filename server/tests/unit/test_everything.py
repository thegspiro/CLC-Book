"""The one file with everything in it: its names, what is in it, and what stops it."""

import errno
import hashlib
import io
import os
import shutil
import zipfile
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from clcbook.exports import everything
from clcbook.exports.everything import Brought, Contents, pack
from clcbook.exports.worker import JobFailed
from clcbook.transfer import files
from tests.word_files import png

ALWAYS = ["Book.docx", "Sources for Zotero.json", "Read me.txt"]


@pytest.fixture
def data(tmp_path: Path) -> Path:
    folder = tmp_path / "data"
    folder.mkdir()
    return folder


@pytest.fixture
def book(tmp_path: Path) -> Path:
    path = tmp_path / "book.docx"
    path.write_bytes(b"PK the book")
    return path


def sent(data: Path, name: str, content: bytes = b"PK sent", *pictures: str) -> Brought:
    """A Word file that is on the drive."""
    sha256 = hashlib.sha256(content).digest()
    path = files.path_of(data, sha256)
    path.parent.mkdir(exist_ok=True)
    path.write_bytes(content)
    return Brought(name, sha256, list(pictures))


Pack = Callable[..., tuple[zipfile.ZipFile, int]]


@pytest.fixture
def packed(data: Path, book: Path, tmp_path: Path) -> Pack:
    def make(*brought: Brought, title: str = "", loose: bool = False) -> Any:
        contents = Contents(title, book, book if loose else None, b"[]", list(brought))
        with (tmp_path / "made.zip").open("wb") as file:
            missing = pack(file, data, contents, lambda: None)
        archive = zipfile.ZipFile(io.BytesIO((tmp_path / "made.zip").read_bytes()))
        assert archive.testzip() is None
        return archive, missing

    return make


def words(archive: zipfile.ZipFile) -> str:
    return archive.read("Read me.txt").decode()


def test_what_is_in_it(packed: Pack, data: Path) -> None:
    archive, missing = packed()
    assert (archive.namelist(), missing) == (ALWAYS, 0)
    assert "Loose" not in words(archive) and "Brought in" not in words(archive)
    pictures = [files.put_picture(data, png(size), "image/png") for size in (1, 2)]
    tiff = files.put_picture(data, b"II a picture", "image/tiff")
    first = sent(data, "Old chapters.docx", b"PK one", pictures[0], tiff, pictures[1])
    archive, missing = packed(first, sent(data, "Notes.docx", b"PK two"), title="Roads", loose=True)
    assert missing == 0
    assert archive.namelist() == [
        "Roads.docx",
        "Loose and set aside.docx",
        "Sources for Zotero.json",
        "Brought in/Old chapters.docx",
        "Brought in/Old chapters, pictures/01.png",
        "Brought in/Old chapters, pictures/02.tiff",
        "Brought in/Old chapters, pictures/03.png",
        "Brought in/Notes.docx",
        "Read me.txt",
    ]
    assert archive.read("Brought in/Old chapters.docx") == b"PK one"
    assert archive.read("Brought in/Old chapters, pictures/03.png") == png(2)
    said = words(archive)
    for name in ("Roads.docx", "Loose and set aside.docx", "Sources for Zotero.json", "Brought in"):
        assert name in said
    assert "backups" in said and "missing" not in said


def test_only_words_are_packed_smaller(packed: Pack, data: Path) -> None:
    """A picture and a Word file are packed already, and would only take time."""
    picture = files.put_picture(data, png(), "image/png")
    archive, _ = packed(sent(data, "a.docx", b"PK" + b"0" * 5000, picture), loose=True)
    small = [e.filename for e in archive.infolist() if e.compress_type != zipfile.ZIP_STORED]
    assert small == ["Sources for Zotero.json", "Read me.txt"]


def test_the_same_content_is_the_same_bytes(packed: Pack, data: Path, tmp_path: Path) -> None:
    brought = sent(data, "a.docx", b"PK", files.put_picture(data, png(), "image/png"))
    packed(brought)
    before = (tmp_path / "made.zip").read_bytes()
    os.utime(files.path_of(data, brought.sha256), (0, 0))
    packed(brought)
    assert (tmp_path / "made.zip").read_bytes() == before


def test_many_pictures_stay_in_order(packed: Pack, data: Path) -> None:
    names = [files.put_picture(data, png(size), "image/png") for size in range(1, 102)]
    archive, _ = packed(sent(data, "a.docx", b"PK", *names))
    found = [name for name in archive.namelist() if "pictures/" in name]
    assert found == sorted(found) and len(found) == 101
    assert found[0].endswith("/001.png")


@pytest.mark.parametrize(
    ("name", "stem"),
    [
        ("Old chapters.DOCX", "Old chapters"),
        ("no end", "no end"),
        ("../../etc/passwd.docx", "etc passwd"),
        ("C:\\book\\one.docx", "C book one"),
        ("What: a <draft>?.docx", "What a draft"),
        ("evil\u202efdp.docx", "evilfdp"),
        ("a\nb\0c.docx", "a b c"),
        ("ספר הנהר.docx", "ספר הנהר"),
        ("cafe\u0301.docx", "caf\u00e9"),
        (".docx", "Word file"),
        ("???.docx", "Word file"),
        ("CON.docx", "_CON"),
        ("lpt1.old.docx", "_lpt1.old"),
        ("Console.docx", "Console"),
        ("w" * 250 + ".docx", "w" * 120),
        ("漢" * 83 + ".docx", "漢" * 40),
    ],
)
def test_names_that_every_system_takes(packed: Pack, data: Path, name: str, stem: str) -> None:
    picture = files.put_picture(data, png(), "image/png")
    archive, _ = packed(sent(data, name, b"PK", picture))
    assert archive.namelist()[2:4] == [
        f"Brought in/{stem}.docx",
        f"Brought in/{stem}, pictures/01.png",
    ]


def test_no_two_have_the_same_name(packed: Pack, data: Path) -> None:
    """Also not for Windows, to which large and small letters are one."""
    picture = files.put_picture(data, png(), "image/png")
    long = "w" * 200
    archive, _ = packed(
        *(sent(data, name, name.encode(), picture) for name in ("One.docx", "one.docx", "One ")),
        *(sent(data, "One.docx", content, picture) for content in (b"PK 1", b"PK 2")),
        sent(data, "One (2).docx", b"PK 3"),
        *(sent(data, f"{long}{end}.docx", end.encode()) for end in "ab"),
        title="Loose and set aside",
        loose=True,
    )
    names = archive.namelist()
    assert len({name.casefold() for name in names}) == len(names)
    assert names[:2] == ["Loose and set aside (2).docx", "Loose and set aside.docx"]
    assert archive.read("Brought in/One.docx") == b"One.docx"
    assert archive.read("Brought in/one (2).docx") == b"one.docx"
    assert archive.read("Brought in/One (4).docx") == b"PK 1"
    assert archive.read("Brought in/One (2) (2).docx") == b"PK 3"
    assert "Brought in/one (2), pictures/01.png" in names


@pytest.mark.parametrize("title", ["Read me", "Sources for Zotero", "Brought in"])
def test_a_title_like_one_of_the_other_names(packed: Pack, data: Path, title: str) -> None:
    archive, _ = packed(sent(data, "a.docx"), title=title)
    assert archive.namelist() == [
        f"{title}.docx",
        "Sources for Zotero.json",
        "Brought in/a.docx",
        "Read me.txt",
    ]


def test_what_is_missing_is_named_and_the_rest_is_there(packed: Pack, data: Path) -> None:
    names = [files.put_picture(data, png(size), "image/png") for size in (1, 2, 3)]
    gone, there = sent(data, "Gone.docx", b"PK gone"), sent(data, "There.docx", b"PK", *names)
    files.path_of(data, gone.sha256).unlink()
    files.picture_path(data, names[1]).unlink()
    archive, missing = packed(gone, there)
    assert missing == 2
    assert archive.namelist() == [
        *ALWAYS[:2],
        "Brought in/There.docx",
        "Brought in/There, pictures/01.png",
        "Brought in/There, pictures/03.png",
        "Read me.txt",
    ]
    said = words(archive)
    assert "2 files are missing" in said
    assert "Brought in/Gone.docx" in said and "Brought in/There, pictures/02.png" in said
    files.picture_path(data, names[1]).write_bytes(png(2))
    assert "1 file is missing" in words(packed(gone, there)[0])


def test_a_file_too_large_for_an_old_zip(
    packed: Pack, data: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(zipfile, "ZIP64_LIMIT", 1000)
    content = os.urandom(3000)
    archive, _ = packed(sent(data, "a.docx", content))
    assert archive.read("Brought in/a.docx") == content


class Full(io.FileIO):
    """On a drive that has room for so many bytes."""

    room = 0

    def write(self, given: Any, /) -> int:
        if self.tell() + len(given) > self.room:
            raise OSError(errno.ENOSPC, "full")
        return super().write(given)


def test_the_drive_is_full_at_any_place(data: Path, book: Path, tmp_path: Path) -> None:
    contents = Contents("", book, None, b"[]", [sent(data, "a.docx", b"PK" * 50)])
    path = tmp_path / "made.zip"
    with path.open("wb") as file:
        pack(file, data, contents, lambda: None)
    for room in range(path.stat().st_size):
        with Full(path, "wb") as full, pytest.raises(OSError, match="full") as caught:
            full.room = room
            pack(full, data, contents, lambda: None)
        assert caught.value.errno == errno.ENOSPC


def test_it_asks_often_whether_to_go_on(
    data: Path, book: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(everything, "_CHUNK", 100)
    monkeypatch.setattr(everything, "_SYNC_AFTER", 1000)
    contents = Contents("", book, None, b"[]", [sent(data, "a.docx", os.urandom(5000))])
    asked, synced = 0, 0

    class Enough(Exception):
        pass

    def go_on() -> None:
        nonlocal asked
        asked += 1
        if asked == 60:
            raise Enough

    def fsync(_: int) -> None:
        nonlocal synced
        synced += 1

    monkeypatch.setattr(os, "fsync", fsync)
    with (tmp_path / "made.zip").open("wb") as file:
        pack(file, data, contents, go_on)
        assert 50 < asked < 60
        # What is written goes to the drive bit by bit, or the end could take minutes.
        assert synced >= 5
        asked = 0
        contents = Contents("", book, None, b"[]", [sent(data, "a.docx", os.urandom(50_000))])
        with pytest.raises(Enough):
            pack(file, data, contents, go_on)


def test_it_does_not_begin_what_the_drive_has_no_room_for(
    data: Path, book: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    contents = Contents("", book, None, b"[]", [sent(data, "a.docx", b"x" * 5000)])
    usage = shutil.disk_usage(data)
    needed = 5000 + everything._LEFT_FREE
    for free, fits in ((needed, True), (needed - 1, False)):
        monkeypatch.setattr(shutil, "disk_usage", lambda _, free=free: usage._replace(free=free))
        if fits:
            everything.look_for_room(data, contents)
        else:
            with pytest.raises(JobFailed) as caught:
                everything.look_for_room(data, contents)
            assert caught.value.code == "no_room"
