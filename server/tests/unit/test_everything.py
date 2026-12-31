"""The one file with everything in it: its names, what is in it, and what stops it."""

import csv
import errno
import hashlib
import io
import os
import shutil
import zipfile
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from clcbook.attached.packing import Attached
from clcbook.exports import everything
from clcbook.exports.everything import Brought, Contents, Faults, pack
from clcbook.exports.worker import JobFailed
from clcbook.photos.packing import Packed, called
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


Pack = Callable[..., tuple[zipfile.ZipFile, Faults]]
NONE = Faults([], [])


@pytest.fixture
def packed(data: Path, book: Path, tmp_path: Path) -> Pack:
    def make(*brought: Brought, title: str = "", loose: bool = False) -> Any:
        contents = Contents(title, book, book if loose else None, b"[]", list(brought))
        with (tmp_path / "made.zip").open("wb") as file:
            faults = pack(file, data, contents, lambda: None)
        archive = zipfile.ZipFile(io.BytesIO((tmp_path / "made.zip").read_bytes()))
        assert archive.testzip() is None
        return archive, faults

    return make


def words(archive: zipfile.ZipFile) -> str:
    return archive.read("Read me.txt").decode()


def test_what_is_in_it(packed: Pack, data: Path) -> None:
    archive, faults = packed()
    assert (archive.namelist(), faults) == (ALWAYS, NONE)
    assert "Loose" not in words(archive) and "Brought in" not in words(archive)
    pictures = [files.put_picture(data, png(size), "image/png") for size in (1, 2)]
    tiff = files.put_picture(data, b"II a picture", "image/tiff")
    first = sent(data, "Old chapters.docx", b"PK one", pictures[0], tiff, pictures[1])
    archive, faults = packed(first, sent(data, "Notes.docx", b"PK two"), title="Roads", loose=True)
    assert faults == NONE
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
    assert "backups" in said and "missing" not in said and "damaged" not in said


def test_what_is_said_of_it_is_true(packed: Pack, data: Path) -> None:
    """It is for somebody who may no longer have the site to look at."""
    without, _ = packed(sent(data, "a.docx"))
    assert "pictures" not in words(without)
    picture = files.put_picture(data, png(), "image/png")
    one_has_some, _ = packed(sent(data, "a.docx"), sent(data, "b.docx", b"PK b", picture))
    assert "pictures" in words(one_has_some)
    said = words(without)
    assert "holds everything" not in said
    _, _, left_out = said.partition("What is not in it")
    for thing in (
        *("notes", "outline", "status", "marks", "comments", "earlier versions", "trash"),
        *("tags", "topics", "suggested changes"),
    ):
        assert thing in left_out


def test_the_records_are_in_it_if_there_are_any(
    packed: Pack, data: Path, book: Path, tmp_path: Path
) -> None:
    assert "People and places.txt" not in words(packed()[0])
    contents = Contents("", book, None, b"[]", [], people=b"Avery, Thomas")
    with (tmp_path / "with.zip").open("wb") as file:
        pack(file, data, contents, lambda: None)
    with zipfile.ZipFile(tmp_path / "with.zip") as archive:
        assert archive.namelist() == [*ALWAYS[:2], "People and places.txt", ALWAYS[2]]
        assert archive.read("People and places.txt") == b"Avery, Thomas"
        said, _, left_out = words(archive).partition("What is not in it")
        assert "People and places.txt" in said and "your private notes about them" in said
        assert "private notes" not in left_out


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
    archive, faults = packed(gone, there)
    lost = ["Brought in/Gone.docx", "Brought in/There, pictures/02.png"]
    assert faults == Faults(lost, [])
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


class BreaksOff(io.FileIO):
    """On a drive that can read only so much of it."""

    def read(self, size: int | None = -1, /) -> bytes:
        if self.tell() >= 200:
            raise OSError(errno.EIO, "the drive fails")
        return super().read(size) or b""


def test_one_that_cannot_be_read_to_its_end_is_missing_too(
    packed: Pack, data: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Nothing of it is left in the zip, not even between the others."""
    monkeypatch.setattr(everything, "_CHUNK", 100)
    first, broken, last = (sent(data, f"{n}.docx", os.urandom(500)) for n in "abc")
    path = files.path_of(data, broken.sha256)
    open_ = Path.open

    def opened(self: Path, *given: Any, **more: Any) -> Any:
        return BreaksOff(self) if self == path else open_(self, *given, **more)

    with monkeypatch.context() as patch:
        patch.setattr(Path, "open", opened)
        archive, faults = packed(first, broken, last)
    assert faults == Faults(["Brought in/b.docx"], [])
    assert [name for name in archive.namelist() if "/" in name] == [
        "Brought in/a.docx",
        "Brought in/c.docx",
    ]
    made = (tmp_path / "made.zip").read_bytes()
    path.unlink()
    packed(first, broken, last)
    assert (tmp_path / "made.zip").read_bytes() == made
    # Also if it is the last of them.
    with monkeypatch.context() as patch:
        path.write_bytes(b"x" * 500)
        patch.setattr(Path, "open", opened)
        assert packed(broken)[1] == Faults(["Brought in/b.docx"], [])


def test_one_that_is_not_what_it_was_is_there_and_said_to_be_damaged(
    packed: Pack, data: Path
) -> None:
    picture = files.put_picture(data, png(), "image/png")
    changed, whole = sent(data, "Changed.docx", b"PK 1"), sent(data, "Whole.docx", b"PK", picture)
    files.path_of(data, changed.sha256).write_bytes(b"PK ?")
    archive, faults = packed(changed, whole)
    assert faults == Faults([], ["Brought in/Changed.docx"])
    assert archive.read("Brought in/Changed.docx") == b"PK ?"
    said = words(archive)
    assert "1 file is damaged" in said and "missing" not in said
    files.picture_path(data, picture).write_bytes(b"")  # as after a loss of power
    archive, faults = packed(changed, whole)
    assert faults.damaged == ["Brought in/Changed.docx", "Brought in/Whole, pictures/01.png"]
    assert "2 files are damaged" in words(archive)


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
    needed = 5000 + book.stat().st_size + everything._LEFT_FREE
    for free, fits in ((needed, True), (needed - 1, False)):
        monkeypatch.setattr(shutil, "disk_usage", lambda _, free=free: usage._replace(free=free))
        if fits:
            everything.look_for_room(data, contents)
        else:
            with pytest.raises(JobFailed) as caught:
                everything.look_for_room(data, contents)
            assert caught.value.code == "no_room"


def test_it_ends_when_the_drive_fills_up_meanwhile(
    data: Path, book: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """What it needs was there at the beginning, but something else took it."""
    monkeypatch.setattr(everything, "_CHUNK", 100)
    contents = Contents("", book, None, b"[]", [sent(data, "a.docx", os.urandom(5000))])
    usage, path = shutil.disk_usage(data), tmp_path / "made.zip"

    def filling(_: Any) -> Any:
        return usage._replace(free=everything._LEFT_FREE + 3000 - path.stat().st_size)

    with path.open("wb", buffering=0) as file, pytest.raises(JobFailed) as caught:
        monkeypatch.setattr(shutil, "disk_usage", filling)
        pack(file, data, contents, lambda: None)
    assert caught.value.code == "no_room"
    assert path.stat().st_size < 3500


def attached(data: Path, source: str, name: str, content: bytes, **more: Any) -> Attached:
    path = data / hashlib.sha256(content).hexdigest()
    path.write_bytes(content)
    extension = name.rpartition(".")[2]
    source_id = more.pop("source_id", len(source))
    sha256 = hashlib.sha256(content).digest()
    return Attached(source, source_id, name, extension, path, sha256, **more)


def test_the_texts_and_recordings_are_in_folders_of_their_sources(
    data: Path, book: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    talk = "Lee, Ann: A Talk"
    files_of = [
        attached(data, talk, "talk.mp3", b"ID3 sound"),
        attached(data, talk, "talk.srt", b"lines", words=lambda: b"WEBVTT", words_ending=", c.vtt"),
        attached(data, talk, "talk.vtt", b"other", words=lambda: b"More", words_ending=", c.vtt"),
        attached(data, talk, "TALK.mp3", b"ID3 other"),
        attached(data, talk, "again.mp3", b"ID3 third", source_id=99),
        attached(data, "", "CON.pdf", b"%PDF-"),
    ]
    contents = Contents("", book, None, b"[]", [], attached=files_of)
    files_of[4].path.write_bytes(b"ID3 not the same")
    files_of[5].path.unlink()
    with (tmp_path / "with.zip").open("wb") as file:
        faults = pack(file, data, contents, lambda: None)
    base = "Texts and recordings"
    with zipfile.ZipFile(tmp_path / "with.zip") as archive:
        assert archive.namelist() == [
            *ALWAYS[:2],
            f"{base}/Lee, Ann A Talk/talk.mp3",
            f"{base}/Lee, Ann A Talk/talk.srt",
            f"{base}/Lee, Ann A Talk/talk, c.vtt",
            f"{base}/Lee, Ann A Talk/talk (2).vtt",
            f"{base}/Lee, Ann A Talk/talk (2), c.vtt",
            f"{base}/Lee, Ann A Talk/TALK (2).mp3",
            f"{base}/Lee, Ann A Talk (2)/again.mp3",
            ALWAYS[2],
        ]
        assert archive.read(f"{base}/Lee, Ann A Talk/talk, c.vtt") == b"WEBVTT"
        said = words(archive)
    assert faults == Faults([f"{base}/Source/_CON.pdf"], [f"{base}/Lee, Ann A Talk (2)/again.mp3"])
    assert f"\n{base}\n" in said and "somebody corrected" in said
    needed = sum(one.path.stat().st_size for one in files_of[:5]) + everything._LEFT_FREE
    usage = shutil.disk_usage(data)
    monkeypatch.setattr(shutil, "disk_usage", lambda _: usage._replace(free=needed - 1))
    with pytest.raises(JobFailed):
        everything.look_for_room(data, contents)


def test_nothing_is_said_of_texts_and_recordings_where_there_are_none(packed: Pack) -> None:
    assert "recordings" not in words(packed()[0])


# --- the photos


def packed_photo(data: Path, name: str, content: bytes, **more: str) -> Packed:
    path = data / hashlib.sha256(content).hexdigest()
    path.write_bytes(content)
    said = {"Number": "7", "Caption": name} | more
    return Packed(name, "jpg", path, hashlib.sha256(content).digest(), said)


def zipped(data: Path, tmp_path: Path, contents: Contents) -> tuple[zipfile.ZipFile, Faults]:
    with (tmp_path / "with.zip").open("wb") as file:
        faults = pack(file, data, contents, lambda: None)
    return zipfile.ZipFile(io.BytesIO((tmp_path / "with.zip").read_bytes())), faults


def table(archive: zipfile.ZipFile) -> list[dict[str, str]]:
    # With the sign by which Excel knows that letters with accents are in it.
    text = archive.read("Photos.csv").decode("utf-8-sig")
    assert archive.read("Photos.csv").startswith(b"\xef\xbb\xbf")
    return list(csv.DictReader(io.StringIO(text, newline="")))


def test_the_originals_of_the_photos_and_what_is_known_of_them(
    data: Path, book: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    several = [
        packed_photo(data, "The mill: seen from Zürich", b"\xff\xd8 mill"),
        packed_photo(data, "the MILL seen from Zürich", b"\xff\xd8 other"),
        packed_photo(
            data,
            "=SUM(A1)",
            b"\xff\xd8 sum",
            Credit="- by hand",
            **{"Notes to yourself": 'a "b",\nc'},
        ),
        packed_photo(data, "Gone", b"\xff\xd8 gone"),
        packed_photo(data, "Changed", b"\xff\xd8 changed"),
    ]
    several[3].path.unlink()
    several[4].path.write_bytes(b"\xff\xd8 not the same")
    contents = Contents("", book, None, b"[]", [], photos=several)
    archive, faults = zipped(data, tmp_path, contents)
    names = [
        *("Photos/The mill seen from Zürich.jpg", "Photos/the MILL seen from Zürich (2).jpg"),
        *("Photos/=SUM(A1).jpg", "Photos/Changed.jpg"),
    ]
    assert archive.namelist() == [*ALWAYS[:2], *names, "Photos.csv", ALWAYS[2]]
    assert faults == Faults(["Photos/Gone.jpg"], ["Photos/Changed.jpg"])
    assert archive.read(names[0]) == b"\xff\xd8 mill"
    rows = table(archive)
    # One that is missing is named nowhere as if it were there.
    assert [row["File"] for row in rows] == [*names[:3], "", names[3]]
    assert rows[0]["Caption"] == "The mill: seen from Zürich"
    # A spreadsheet would take these for something to reckon.
    assert (rows[2]["Caption"], rows[2]["Credit"]) == ("'=SUM(A1)", "'- by hand")
    assert rows[2]["Notes to yourself"] == 'a "b",\nc'
    said = words(archive)
    assert "\nPhotos\n" in said and "\nPhotos.csv\n" in said and "just as they were sent" in said
    assert "removed" in said and "left out" not in said
    needed = sum(one.path.stat().st_size for one in several if one.path.exists())
    usage = shutil.disk_usage(data)
    free = needed + everything._LEFT_FREE - 1
    monkeypatch.setattr(shutil, "disk_usage", lambda _: usage._replace(free=free))
    with pytest.raises(JobFailed):
        everything.look_for_room(data, contents)
    everything.look_for_room(data, replace(contents, without_photos=True))


def test_without_the_photos_only_what_is_known_of_them_is_there(
    data: Path, book: Path, tmp_path: Path
) -> None:
    one = packed_photo(data, "The mill", b"\xff\xd8 mill")
    contents = Contents("", book, None, b"[]", [], photos=[one], without_photos=True)
    archive, faults = zipped(data, tmp_path, contents)
    assert (archive.namelist(), faults) == ([*ALWAYS[:2], "Photos.csv", ALWAYS[2]], NONE)
    assert [(row["File"], row["Caption"]) for row in table(archive)] == [("", "The mill")]
    said = words(archive)
    assert "\nPhotos\n" not in said and "just as they were sent" not in said
    _, _, not_in_it = said.partition("What is not in it")
    assert "The originals of the photos" in not_in_it


def test_nothing_is_said_of_photos_where_there_are_none(packed: Pack) -> None:
    assert "photo" not in words(packed()[0]).lower()


@pytest.mark.parametrize(
    ("caption", "year", "sent_as", "name"),
    [
        ("The mill", 1931, "IMG_1.jpg", "The mill, 1931"),
        ("The mill in 1931", 1931, "IMG_1.jpg", "The mill in 1931"),
        ("", 1931, "Hall roof.jpg", "Hall roof, 1931"),
        ("", None, "Hall.roof.jpg", "Hall.roof"),
        ("word " * 40, None, "IMG_1.jpg", "word " * 15 + "word…"),
    ],
)
def test_a_photo_is_named_by_what_it_shows(
    caption: str, year: int | None, sent_as: str, name: str
) -> None:
    assert called(caption, year, sent_as) == name
