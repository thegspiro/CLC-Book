"""Finished PDFs on the drive, and the note that stays when the last one is deleted."""

import errno
import os
from pathlib import Path
from typing import Any

import pytest

from clcbook.exports import files

NOTE = "about-this-folder.txt"


def put(data: Path, content: bytes) -> bytes:
    source = data.parent / "book.pdf"
    source.write_bytes(content)
    with files.incoming(data, source) as file:
        file.put()
    return file.sha256


def names(data: Path) -> set[str]:
    """Every file under exports, also one that was left unfinished."""
    folder = data / "exports"
    return {str(path.relative_to(folder)) for path in folder.rglob("*") if path.is_file()}


@pytest.fixture
def data(tmp_path: Path) -> Path:
    folder = tmp_path / "data"
    folder.mkdir()
    return folder


def test_a_note_stays_when_the_last_pdf_is_deleted(data: Path) -> None:
    sha256 = put(data, b"one")
    assert names(data) == {NOTE, f"{sha256.hex()}.pdf"}
    files.remove(data, sha256, ".pdf")
    assert names(data) == {NOTE}
    words = (data / "exports" / NOTE).read_text("ascii")
    assert "Export" in words and "backup" in words


def test_a_note_that_is_there_is_left_alone(data: Path) -> None:
    put(data, b"one")
    note = data / "exports" / NOTE
    note.write_text("changed by hand")
    put(data, b"two")
    assert note.read_text() == "changed by hand"
    note.unlink()
    put(data, b"three")
    assert "Export" in note.read_text()


def test_without_a_pdf_there_is_no_note(data: Path) -> None:
    """An empty folder has to go on looking like a drive that is not mounted."""
    source = data.parent / "book.pdf"
    source.write_bytes(b"one")
    files.clear_left_behind(data)
    with files.incoming(data, source):
        pass  # as when the export was deleted while it was made
    files.clear_left_behind(data)
    assert names(data) == set()


@pytest.mark.parametrize("where", ["write", "replace"])
def test_the_pdf_is_kept_if_the_note_cannot_be_written(
    data: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture, where: str
) -> None:
    replace, fsync = Path.replace, os.fsync
    synced: list[int] = []

    def replace_but_the_note(self: Path, target: Path) -> Path:
        if target.name == NOTE:
            raise OSError(errno.ENOSPC, "full")
        return replace(self, target)

    def fsync_but_the_note(handle: int) -> None:
        synced.append(handle)
        if len(synced) == 2:  # the first is the PDF's
            raise OSError(errno.ENOSPC, "full")
        fsync(handle)

    with monkeypatch.context() as patch:
        if where == "replace":
            patch.setattr(Path, "replace", replace_but_the_note)
        else:
            patch.setattr(os, "fsync", fsync_but_the_note)
        sha256 = put(data, b"one")
    assert names(data) == {f"{sha256.hex()}.pdf"}
    assert "OSError" in caplog.text
    # The next one makes up for it.
    put(data, b"two")
    assert NOTE in names(data)


def test_a_pdf_that_cannot_be_put_leaves_no_note(
    data: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def full(*_: Any) -> None:
        raise OSError(errno.ENOSPC, "full")

    monkeypatch.setattr(Path, "replace", full)
    with pytest.raises(OSError, match="full"):
        put(data, b"one")
    assert names(data) == set()
