"""Large files that arrive in pieces, on the drive."""

import errno
import hashlib
import os
from pathlib import Path
from typing import Any

import pytest

from clcbook import uploads
from clcbook.errors import ApiError
from clcbook.uploads import Purpose, files

PARTIAL = "kept/.clcbook-partial"  # what backups leave out: ops/backup/common.sh


@pytest.fixture
def data(tmp_path: Path) -> Path:
    folder = tmp_path / "data"
    folder.mkdir()
    return folder


def names(data: Path) -> set[str]:
    return {str(path.relative_to(data)) for path in data.rglob("*") if path.is_file()}


def refused(data: Path, at: int, chunk: bytes) -> tuple[str, int | None]:
    with pytest.raises(ApiError) as caught:
        files.append(data, 7, at, chunk)
    return caught.value.code, caught.value.received


def full(*_: Any) -> None:
    raise OSError(errno.ENOSPC, "full")


def test_pieces_come_together_and_only_the_whole_file_gets_a_name(data: Path) -> None:
    whole = os.urandom(3000)
    assert files.received(data, 7) == 0
    for at in (0, 1000, 2000):
        assert files.append(data, 7, at, whole[at : at + 1000]) == at + 1000
        assert files.received(data, 7) == at + 1000
        assert names(data) == {f"{PARTIAL}/7"}
    assert files.beginning(data, 7, 10) == whole[:10]
    sha256 = files.keep(data, 7, "png")
    assert sha256 == hashlib.sha256(whole).digest()
    # Until the database knows of it, it is there to go on with too, and can be kept again.
    assert files.keep(data, 7, "png") == sha256
    assert files.received(data, 7) == 3000
    assert names(data) == {f"kept/{sha256.hex()}.png", f"{PARTIAL}/7"}
    files.drop(data, 7)
    assert names(data) == {f"kept/{sha256.hex()}.png"}
    assert files.path_of(data, sha256, "png").read_bytes() == whole


def test_an_equal_file_is_stored_once_and_the_first_stays_untouched(data: Path) -> None:
    files.append(data, 7, 0, b"abcd")
    kept = files.path_of(data, files.keep(data, 7, "png"), "png")
    files.drop(data, 7)
    before = kept.stat()
    files.append(data, 8, 0, b"abcd")
    files.keep(data, 8, "png")
    files.drop(data, 8)
    assert names(data) == {str(kept.relative_to(data))}
    after = kept.stat()
    assert (after.st_ino, after.st_mtime_ns) == (before.st_ino, before.st_mtime_ns)


def test_one_that_a_failing_drive_cut_short_is_made_whole(data: Path) -> None:
    files.append(data, 7, 0, b"abcd")
    kept = files.path_of(data, files.keep(data, 7, "png"), "png")
    kept.unlink()
    kept.write_bytes(b"ab")
    files.keep(data, 7, "png")
    assert kept.read_bytes() == b"abcd"


def test_one_that_is_damaged_and_as_long_as_before_is_made_whole(data: Path) -> None:
    files.append(data, 7, 0, b"abcd")
    kept = files.path_of(data, files.keep(data, 7, "png"), "png")
    files.drop(data, 7)
    kept.write_bytes(b"abXd")
    files.append(data, 8, 0, b"abcd")
    files.keep(data, 8, "png")
    files.drop(data, 8)
    assert kept.read_bytes() == b"abcd"


def test_a_drive_without_second_names(data: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    def refuse(*_: Any) -> None:
        raise PermissionError(errno.EPERM, "no links here")

    monkeypatch.setattr(os, "link", refuse)
    files.append(data, 7, 0, b"abcd")
    sha256 = files.keep(data, 7, "png")
    assert names(data) == {f"kept/{sha256.hex()}.png"}
    files.drop(data, 7)


def test_what_is_there_already_is_not_added_again(data: Path) -> None:
    files.append(data, 7, 0, b"abcd")
    assert files.append(data, 7, 0, b"abcd") == 4
    assert files.append(data, 7, 1, b"b") == 4
    assert files.append(data, 7, 2, b"cdef") == 6  # as when only a part of it arrived
    assert files.append(data, 7, 6, b"") == 6
    assert files.beginning(data, 7, 100) == b"abcdef"


def test_a_gap_and_another_file_are_refused(data: Path) -> None:
    assert refused(data, 1, b"b") == ("wrong_place", 0)
    files.append(data, 7, 0, b"abcd")
    assert refused(data, 5, b"f") == ("wrong_place", 4)
    assert refused(data, 2, b"cXef") == ("other_file", None)
    assert files.received(data, 7) == 4


def test_a_full_drive_leaves_what_was_there(data: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    files.append(data, 7, 0, b"abcd")
    with monkeypatch.context() as patch:
        patch.setattr(os, "fsync", full)
        with pytest.raises(OSError, match="full"):
            files.append(data, 7, 4, b"efgh")
        with pytest.raises(OSError, match="full"):
            files.keep(data, 7, "png")
    assert names(data) == {f"{PARTIAL}/7"}
    assert files.received(data, 7) == 4
    assert files.append(data, 7, 4, b"efgh") == 8


def test_what_is_unfinished_can_be_listed_and_dropped(data: Path) -> None:
    assert list(files.unfinished(data)) == []
    files.append(data, 7, 0, b"abcd")
    second = data / PARTIAL / "7.whole"  # of a server that was cut off
    second.write_bytes(b"abcd")
    (data / PARTIAL / "someone's note").write_bytes(b"x")  # not ours to delete
    assert files.unfinished(data) == {7}
    assert files.last_piece_at(data, 7) is not None
    for _ in range(2):
        files.drop(data, 7)
    assert names(data) == {f"{PARTIAL}/someone's note"}
    assert files.last_piece_at(data, 7) is None


@pytest.mark.parametrize("extension", ["", ".png", "../x", "a/b", "PNG", "p" * 11, "png\n"])
def test_an_extension_can_lead_nowhere_else(data: Path, extension: str) -> None:
    with pytest.raises(ValueError, match="extension"):
        files.path_of(data, b"\0" * 32, extension)


def test_a_purpose_is_registered_once(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(uploads, "purposes", {})
    scan = Purpose("scan", 100, lambda _: "png")
    uploads.register(scan)
    uploads.register(scan)  # as when its module is loaded a second time
    assert uploads.purposes == {"scan": scan}
    with pytest.raises(ValueError, match="scan"):
        uploads.register(Purpose("scan", 200, lambda _: "png"))
    with pytest.raises(ValueError, match="name"):
        uploads.register(Purpose("p" * 41, 200, lambda _: "png"))
