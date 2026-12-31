"""Whether a file has its end, told without decoding it."""

import pytest

from clcbook.photos.kinds import EndOf
from tests.photo_files import drawn, exif, saved


def is_early(content: bytes, extension: str, piece: int = 4_000_000) -> bool:
    end = EndOf(extension)
    for at in range(0, len(content), piece):
        end.feed(content[at : at + piece])
    return end.is_missing


PLAIN = saved(drawn(600, 400))
# With a smaller picture inside its beginning, which has an end of its own.
WITHIN = saved(drawn(600, 400), exif=exif({}, None) + saved(drawn(40, 30)))
FINER = saved(drawn(600, 400), progressive=True)


@pytest.mark.parametrize("content", [PLAIN, WITHIN, FINER])
def test_a_jpeg(content: bytes) -> None:
    assert not is_early(content, "jpg")
    assert not is_early(content + bytes(5000), "jpg")  # some cameras put more behind it
    for count in (len(content) - 2, len(content) // 2):
        assert is_early(content[:count], "jpg")
        assert is_early(content[:count] + bytes(len(content) - count), "jpg")  # its size came first


def test_a_png() -> None:
    content = saved(drawn(600, 400), "PNG")
    assert not is_early(content, "png") and not is_early(content + b"more", "png")
    assert is_early(content[:-1], "png")


def test_an_end_that_is_cut_in_two_by_the_reading() -> None:
    begins = len(PLAIN) - 1
    assert PLAIN.endswith(b"\xff\xd9") and not is_early(PLAIN, "jpg", begins)
    content = saved(drawn(), "PNG")
    assert not is_early(content, "png", len(content) - 3)


def test_of_other_kinds_nothing_is_said() -> None:
    assert not is_early(saved(drawn(), "TIFF")[:500], "tif")
    assert not is_early(b"\xff\xd8\xff" + bytes(9), "gif")
    assert is_early(b"\xff\xd8\xff" + bytes(9), "jpg")
