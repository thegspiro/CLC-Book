"""Word files that arrive in pieces, and the pictures out of them, on the drive."""

import errno
import hashlib
import os
import time
from pathlib import Path
from typing import Any

import pytest

from clcbook.errors import ApiError
from clcbook.transfer import files
from clcbook.transfer.store import clean_name
from tests.word_files import png

PARTIAL = ".clcbook-partial"  # what backups leave out: ops/backup/common.sh


@pytest.fixture
def data(tmp_path: Path) -> Path:
    folder = tmp_path / "data"
    folder.mkdir()
    return folder


def names(data: Path) -> set[str]:
    return {str(path.relative_to(data)) for path in data.rglob("*") if path.is_file()}


def refused(data: Path, at: int, chunk: bytes) -> str:
    with pytest.raises(ApiError) as caught:
        files.append(data, 7, at, chunk)
    return caught.value.code


def test_pieces_come_together_and_only_the_whole_file_gets_a_name(data: Path) -> None:
    whole = os.urandom(3000)
    assert files.received(data, 7) == 0
    for at in (0, 1000, 2000):
        assert files.append(data, 7, at, whole[at : at + 1000]) == at + 1000
        assert files.received(data, 7) == at + 1000
        assert names(data) == {f"imports/{PARTIAL}/7.docx"}
    sha256 = files.keep(data, 7)
    assert sha256 == hashlib.sha256(whole).digest()
    # Until the database knows of it, it is there to go on with too, and can be kept again.
    assert files.keep(data, 7) == sha256
    assert files.received(data, 7) == 3000
    assert names(data) == {f"imports/{sha256.hex()}.docx", f"imports/{PARTIAL}/7.docx"}
    files.drop(data, 7)
    assert names(data) == {f"imports/{sha256.hex()}.docx"}
    assert files.path_of(data, sha256).read_bytes() == whole
    assert files.received(data, 7) == 0
    files.append(data, 8, 0, whole)
    assert files.keep(data, 8) == sha256  # an equal file is no trouble
    files.drop(data, 8)
    assert names(data) == {f"imports/{sha256.hex()}.docx"}


def test_a_drive_without_second_names(data: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    def refuse(*_: Any) -> None:
        raise PermissionError(errno.EPERM, "no links here")

    monkeypatch.setattr(os, "link", refuse)
    files.append(data, 7, 0, b"abcd")
    sha256 = files.keep(data, 7)
    assert names(data) == {f"imports/{sha256.hex()}.docx"}
    assert files.path_of(data, sha256).read_bytes() == b"abcd"
    files.drop(data, 7)


def test_what_is_there_already_is_not_added_again(data: Path) -> None:
    files.append(data, 7, 0, b"abcd")
    assert files.append(data, 7, 0, b"abcd") == 4
    assert files.append(data, 7, 1, b"b") == 4
    assert files.append(data, 7, 2, b"cdef") == 6  # as when only a part of it arrived
    assert files.append(data, 7, 6, b"") == 6
    files.keep(data, 7)
    files.drop(data, 7)
    (kept,) = (data / "imports").glob("*.docx")
    assert kept.read_bytes() == b"abcdef"


def test_a_gap_and_another_file_are_refused(data: Path) -> None:
    assert refused(data, 1, b"b") == "wrong_place"
    files.append(data, 7, 0, b"abcd")
    assert refused(data, 5, b"f") == "wrong_place"
    assert refused(data, 2, b"cXef") == "other_file"
    assert files.received(data, 7) == 4


def test_a_full_drive_leaves_what_was_there(data: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    def full(*_: Any) -> None:
        raise OSError(errno.ENOSPC, "full")

    files.append(data, 7, 0, b"abcd")
    with monkeypatch.context() as patch:
        patch.setattr(os, "fsync", full)
        with pytest.raises(OSError, match="full"):
            files.append(data, 7, 4, b"efgh")
        with pytest.raises(OSError, match="full"):
            files.put_picture(data, png(), "image/png")
    assert files.received(data, 7) == 4
    assert files.append(data, 7, 4, b"efgh") == 8
    assert names(data) == {f"imports/{PARTIAL}/7.docx"}


def test_what_was_sent_can_be_dropped(data: Path) -> None:
    files.drop(data, 7)
    files.append(data, 7, 0, b"abcd")
    files.drop(data, 7)
    assert names(data) == set()


@pytest.mark.parametrize(
    ("beginning", "content_type", "ending", "shown"),
    [
        (png(), "image/png", "png", "image/png"),
        (b"\xff\xd8\xff\xe0", "image/jpeg", "jpg", "image/jpeg"),
        (b"GIF89a", "image/gif", "gif", "image/gif"),
        (b"GIF87a", "application/octet-stream", "gif", "image/gif"),
        (png(), "image/jpeg", "png", "image/png"),  # it is what it is, and not what it says
        (b"<html>", "image/png", "bin", None),
        (b"<svg/>", "image/svg+xml", "svg", None),
        (b"\x01\x00\x00\x00", "image/x-emf", "emf", None),
        (b"II*\x00", "IMAGE/TIFF", "tiff", None),
        (b"x", "../../x", "bin", None),
        (b"", "image/png", "bin", None),
    ],
)
def test_the_name_of_a_picture_says_what_it_is(
    data: Path, beginning: bytes, content_type: str, ending: str, shown: str | None
) -> None:
    name = files.put_picture(data, beginning, content_type)
    assert name == f"{hashlib.sha256(beginning).hexdigest()}.{ending}"
    assert names(data) == {f"pictures/{name}"}
    assert files.picture_path(data, name).read_bytes() == beginning
    assert files.shown_type(name) == shown


def test_a_picture_that_is_there_is_not_written_again(data: Path) -> None:
    path = files.picture_path(data, files.put_picture(data, png(), "image/png"))
    os.utime(path, (1, 1))
    files.put_picture(data, png(), "image/png")
    assert path.stat().st_mtime == 1  # or a backup would read it again
    path.write_bytes(b"cut")
    files.put_picture(data, png(), "image/png")
    assert path.read_bytes() == png()


def test_what_a_worker_left_behind_is_cleared(data: Path) -> None:
    files.clear_left_behind(data)
    partial = data / "pictures" / PARTIAL
    partial.mkdir(parents=True)
    for name, age in (("old", 3600), ("new", 0)):
        (partial / name).write_bytes(b"x")
        os.utime(partial / name, (time.time() - age,) * 2)
    files.append(data, 7, 0, b"abcd")
    os.utime(data / "imports" / PARTIAL / "7.docx", (1, 1))  # one may go on sending days later
    files.clear_left_behind(data)
    assert names(data) == {f"pictures/{PARTIAL}/new", f"imports/{PARTIAL}/7.docx"}


@pytest.mark.parametrize(
    ("name", "shown"),
    [
        ("My Book.docx", "My Book.docx"),
        ("Ἐν ἀρχῇ 😀.docx", "Ἐν ἀρχῇ 😀.docx"),
        ("../../etc/passwd", "passwd"),
        ("C:\\made-up\\book.docx", "book.docx"),
        ("a\0b\nc\u202e\ud800.docx", "abc.docx"),
        ("é" * 300, "é" * 255),
        ("../", "Word file"),
        ("", "Word file"),
    ],
)
def test_the_name_that_is_shown(name: str, shown: str) -> None:
    assert clean_name(name) == shown
