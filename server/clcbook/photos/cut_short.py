"""Pictures that end too early, as when a camera or a copy was stopped at the very end.

Browsers show whatever there is of one. Here it is shown only if nothing of the picture is missing
that anyone would see. One that was cut in the middle is damaged, and whoever has a better file has
to hear of it.

Of a JPEG that is cut off Pillow says so. It says nothing of a PNG that was closed properly with
too few rows in it, and shows the rest as black.
"""

import re
import zlib
from collections.abc import Iterator
from contextlib import contextmanager
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageChops, ImageFile

# So little may be missing at the lower end, as a part of the height, or as rows of an eighth.
_MOST_MISSING, _FEW_ROWS = 0.02, 4
# In bytes. The small squares that a JPEG is made of take from one to some hundreds each.
_TAILS = (64, 1024)
_MARKER = re.compile(rb"\xff([\x01-\xcf\xd8-\xfe])")  # what is not a part of the picture's data
_FRAMES = frozenset(range(0xC0, 0xD0)) - {0xC4, 0xC8, 0xCC}
_SCAN, _END = 0xDA, 0xD9
_PNG_START = 8  # bytes, before its first part
_SAMPLES = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}  # for each kind of color of a PNG
# Where each round of an interlaced PNG begins, and its steps: across and down.
_ROUNDS = (
    *((0, 0, 8, 8), (4, 0, 8, 8), (0, 4, 4, 8), (2, 0, 4, 4)),
    *((0, 2, 2, 4), (1, 0, 2, 2), (0, 1, 1, 2)),
)
_AT_ONCE = 1 << 20


def lacks_only_its_end(content: bytes) -> bool:
    """Of a JPEG that Pillow calls truncated."""
    last = _last_scan(content)
    if last is None:
        return False
    # The last part of many JPEGs only makes the whole picture a trace finer.
    return last == "finer" or _ends_at_the_bottom(content)


def opened(content: bytes) -> ImageFile.ImageFile:
    """It is to be decoded inside `with as_it_is()`."""
    image = Image.open(BytesIO(content), formats=("JPEG",))
    assert isinstance(image, ImageFile.ImageFile)
    return image


@contextmanager
def as_it_is() -> Iterator[None]:
    """Has Pillow decode what there is. What is missing is gray, or like what is beside it."""
    ImageFile.LOAD_TRUNCATED_IMAGES = True
    try:
        yield
    finally:
        ImageFile.LOAD_TRUNCATED_IMAGES = False


def _last_scan(content: bytes) -> str | None:
    """The data comes in one or more scans. Whether the last of them has begun, and what it is
    for: "finer" or "first". None if more of them were to come."""
    colors, at = 0, 2
    exact: set[tuple[int, bool]] = set()  # which of the values of a color are there in full
    kind = "first"
    while (found := _MARKER.search(content, at)) is not None:
        marker, at = found[1][0], found.end()
        if marker == _END:
            break
        size = int.from_bytes(content[at : at + 2], "big")
        part = content[at + 2 : at + size]
        at += size
        if marker in _FRAMES and len(part) > 5:
            colors = part[5]
        elif marker == _SCAN and part and len(part) >= 4 + 2 * part[0]:
            count = part[0]
            first, last, steps = part[1 + 2 * count : 4 + 2 * count]
            kind = "finer" if steps >> 4 else "first"
            if steps & 15 == 0:
                for color in part[1 : 1 + 2 * count : 2]:
                    exact |= {(color, False)} if first == 0 else set()
                    exact |= {(color, True)} if last == 63 else set()
    return kind if colors and len(exact) == 2 * colors else None


def _ends_at_the_bottom(content: bytes) -> bool:
    """Whether the data ends in the last rows of the picture. Where it ends is seen from what
    changes if a little less of it is there."""
    with as_it_is():
        there = _eighth(content)
        for tail in _TAILS:
            changed = ImageChops.difference(there, _eighth(content[:-tail])).getbbox()
            if changed is not None:
                missing = there.height - changed[1]
                return missing <= max(_FEW_ROWS, there.height * _MOST_MISSING)
    return False


def _eighth(content: bytes) -> Image.Image:
    image = opened(content)
    image.draft(None, (max(1, image.width // 8), max(1, image.height // 8)))
    return image.convert("RGB")


def png_lacks_rows(source: Path) -> bool:
    """Whether more of a PNG is missing than nobody would see."""
    with source.open("rb") as file:
        file.seek(_PNG_START)
        head: bytes | None = None
        there = 0
        unpack = zlib.decompressobj()
        while len(start := file.read(8)) == 8:
            size, kind = int.from_bytes(start[:4], "big"), start[4:]
            if kind == b"IHDR":
                head = file.read(size)
            elif kind == b"IDAT" and head is not None:
                enough = _size_of_png(head) * (1 - _MOST_MISSING)
                while size and (packed := file.read(min(size, _AT_ONCE))):
                    size -= len(packed)
                    while packed and not unpack.eof:
                        there += len(unpack.decompress(packed, _AT_ONCE))
                        packed = unpack.unconsumed_tail
                        if there >= enough:
                            return False
                file.seek(size, 1)
            elif kind == b"IEND":
                break
            else:
                file.seek(size, 1)
            file.seek(4, 1)  # its checksum
    return True


def _size_of_png(head: bytes) -> int:
    """In bytes, once it is unpacked. Each row has one more, which says how it is written."""
    width, height = (int.from_bytes(head[at : at + 4], "big") for at in (0, 4))
    bits = head[8] * _SAMPLES[head[9]]
    rounds = _ROUNDS if head[12] else ((0, 0, 1, 1),)
    size = 0
    for left, top, across, down in rounds:
        columns, rows = -((left - width) // across), -((top - height) // down)
        if columns > 0 and rows > 0:
            size += rows * (1 + (columns * bits + 7) // 8)
    return size
