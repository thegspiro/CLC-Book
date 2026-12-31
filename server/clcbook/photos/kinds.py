"""The kinds of files that a photo comes in, told from their first bytes and never by their name."""

import re

LARGEST = 500_000_000  # bytes, of one photo
# What a browser is told of each when the original is downloaded.
MEDIA_TYPES = {
    "jpg": "image/jpeg",
    "png": "image/png",
    "gif": "image/gif",
    "tif": "image/tiff",
    "webp": "image/webp",
    "heic": "image/heic",
    "avif": "image/avif",
    "bmp": "image/bmp",
}
_HEIC = frozenset({b"heic", b"heix", b"heim", b"heis", b"hevc", b"hevx", b"mif1", b"msf1"})
_AVIF = frozenset({b"avif", b"avis"})
_BEGINNINGS = (
    (b"\xff\xd8\xff", "jpg"),
    (b"\x89PNG\r\n\x1a\n", "png"),
    (b"GIF87a", "gif"),
    (b"GIF89a", "gif"),
    (b"II*\0", "tif"),
    (b"MM\0*", "tif"),
    (b"II+\0", "tif"),
    (b"MM\0+", "tif"),
)


def extension_of(first: bytes) -> str | None:
    """None for what is no photo, or a raw file that says so at once."""
    if first[:4] == b"II*\0" and first[8:10] == b"CR":  # of a Canon camera
        return None
    for beginning, extension in _BEGINNINGS:
        if first.startswith(beginning):
            return extension
    if first[:4] == b"RIFF" and first[8:12] == b"WEBP":
        return "webp"
    # Two letters begin many a text. The length of what follows does not.
    if first[:2] == b"BM" and first[14:18] in (
        b"\x0c\0\0\0",
        b"\x28\0\0\0",
        b"\x6c\0\0\0",
        b"\x7c\0\0\0",
    ):
        return "bmp"
    return _in_boxes(first)


def _in_boxes(first: bytes) -> str | None:
    """HEIC and AVIF begin as a film does. The brands that they name tell them apart."""
    size = int.from_bytes(first[:4], "big")
    if first[4:8] != b"ftyp" or not 16 <= size <= len(first):
        return None
    brands = {first[8:12]} | {first[at : at + 4] for at in range(16, size - 3, 4)}
    if brands & _AVIF:
        return "avif"
    return "heic" if brands & _HEIC else None


_MARKER = re.compile(rb"\xff([\x02-\xcf\xda-\xfe])")  # of the parts of a JPEG that say their length
_PICTURE = 0xDA


class EndOf:
    """Whether a file has its end, seen from the pieces in which it is read. Nothing is decoded.
    It is told of a JPEG and a PNG only."""

    def __init__(self, extension: str) -> None:
        self._mark = {"jpg": b"\xff\xd9", "png": b"IEND\xaeB`\x82"}.get(extension)
        self._is_jpeg = extension == "jpg"
        self._rest: bytes | None = None  # of the piece before, as the mark may be cut in two
        self.is_missing = self._mark is not None

    def feed(self, piece: bytes) -> None:
        if self._mark is None or not self.is_missing:
            return
        # The beginning of a JPEG can hold a smaller one, with an end of its own.
        at = _picture_in(piece) if self._rest is None and self._is_jpeg else 0
        there = (self._rest or b"") + piece[at:]
        self.is_missing = self._mark not in there
        self._rest = there[1 - len(self._mark) :]


def _picture_in(first: bytes) -> int:
    """Where the picture itself begins in the first piece of a JPEG."""
    at = 2
    while (found := _MARKER.search(first, at)) is not None:
        at = found.end() + int.from_bytes(first[found.end() : found.end() + 2], "big")
        if found[1][0] == _PICTURE:
            break
    return min(at, len(first))
