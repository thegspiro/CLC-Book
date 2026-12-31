"""Makes the smaller copies of a photo: upright, in the colors of every screen or in grays, and
without anything else that the original says. The original is only read.

The process, `python -m clcbook.photos.making SOURCE SMALL LARGE OUT`, makes both copies that the
library shows, and writes into OUT what it read about the photo, or why it cannot be shown.

A picture of 200 million pixels takes 800 MB once it is decoded. So there is never a second one of
that size: everything is done to a part of it at a time, and what is large is made smaller first.
"""

import errno
import hashlib
import json
import os
import re
import resource
import sys
from collections.abc import Callable
from contextlib import suppress
from dataclasses import asdict
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageCms, ImageFile

from clcbook.photos import cut_short, reading
from clcbook.photos.reading import PhotoError

SMALL, LARGE = 400, 1600
# Beside the decoded picture there is room for what the decoder needs, and for the program.
MOST_MEMORY = 1_300_000_000
# How much larger than its copy a picture is before the last and best step.
_GAP = 1.5
_ROWS = 256  # at a time
_SUM = re.compile(r"[0-9a-f]{64}")
_TURNS = {
    2: Image.Transpose.FLIP_LEFT_RIGHT,
    3: Image.Transpose.ROTATE_180,
    4: Image.Transpose.FLIP_TOP_BOTTOM,
    5: Image.Transpose.TRANSPOSE,
    6: Image.Transpose.ROTATE_270,
    7: Image.Transpose.TRANSVERSE,
    8: Image.Transpose.ROTATE_90,
}


def make(source: Path, target: Path, longest: int) -> tuple[int, int]:
    """Writes a JPEG whose longer side has so many pixels, or as many as there are. Its width and
    height. The target is written in full or stays as it was.

    To be called only in a process that can be ended. A PhotoError if the photo cannot be shown."""
    image = _copy(source, longest)
    _write(image, target, quality=85)
    return image.size


def printable(source: Path, target: Path, longest: int) -> Path:
    """The same with less lost, for a printer. The file's name ends in .jpg."""
    target = target.with_name(target.name.removesuffix(".jpg") + ".jpg")
    _write(_copy(source, longest), target, quality=92, subsampling=0)
    return target


def part_of(target: Path, process: int) -> Path:
    """Where this process writes it. Two may be at the same copy, if a worker was away so long that
    another took its job."""
    return target.with_name(f"{target.name}.{process}.part")


def _copy(source: Path, longest: int) -> Image.Image:
    with reading.opened(source) as image:
        try:
            try:
                return _upright(image, longest)
            except OSError as error:
                content = b"" if "truncated" not in str(error) else source.read_bytes()
                if image.format != "JPEG" or not cut_short.lacks_only_its_end(content):
                    raise
                with cut_short.opened(content) as same, cut_short.as_it_is():
                    return _upright(same, longest)
        except MemoryError:
            raise PhotoError("photo_too_large") from None
        except OSError as error:
            if error.errno is not None:
                raise
            # Pillow has no other sign of it.
            code = "photo_too_large" if "memory" in str(error) else "photo_damaged"
            raise PhotoError(code) from error
        except Exception as error:
            raise PhotoError("photo_damaged") from error


def _upright(image: ImageFile.ImageFile, longest: int) -> Image.Image:
    turn = _TURNS.get(reading.orientation(image))
    size = _size(image, longest)
    # A JPEG can be decoded at a half, a quarter, or an eighth of its size.
    image.draft(None, (round(size[0] * _GAP), round(size[1] * _GAP)))
    image.load()
    profile = image.info.get("icc_profile")
    small = _smaller(image, longest).resize(size, Image.Resampling.LANCZOS)
    small = _true(small, profile)
    return small if turn is None else small.transpose(turn)


def _size(image: Image.Image, longest: int) -> tuple[int, int]:
    whole = max(image.size)
    if whole <= longest:
        return image.size
    width, height = (max(1, round(side * longest / whole)) for side in image.size)
    return width, height


def _smaller(image: Image.Image, longest: int) -> Image.Image:
    """In one of the modes of _flat, and by a whole number smaller."""
    by = max(1, int(max(image.size) / (longest * _GAP)))
    level = _level(image)
    width, height = image.size
    rows = max(1, _ROWS // by) * by
    small: Image.Image | None = None
    for top in range(0, height, rows):
        part = _flat(level(image.crop((0, top, width, min(height, top + rows)))))
        if by > 1:
            part = part.reduce(by)
        if small is None:
            small = Image.new(part.mode, (part.width, -(-height // by)))
        small.paste(part, (0, top // by))
    assert small is not None  # no picture is without rows
    return small


def _level(image: Image.Image) -> Callable[[Image.Image], Image.Image]:
    """Brings more than 8 bits of gray down to 8, which Pillow would only cut off."""
    if image.mode.startswith("I;16"):
        white: float = 65535
    elif image.mode in ("I", "F"):
        # Such a file seldom says what its white is.
        most = image.getextrema()[1]
        assert isinstance(most, int | float)
        usual = (255, 65535) if image.mode == "I" else (1, 255, 65535)
        white = next((white for white in usual if most <= white), most)
    else:
        return lambda part: part
    scale = 255 / white
    return lambda part: part.convert("F").point(lambda value: value * scale + 0.0).convert("L")


def _flat(part: Image.Image) -> Image.Image:
    """In 8 bits of RGB, L, CMYK, or LAB. What is transparent becomes white."""
    if part.has_transparency_data:
        is_gray = part.mode in ("1", "L", "LA", "La")
        part = part.convert("RGBA")
        white = Image.new("RGBA", part.size, "white")
        white.alpha_composite(part)
        return white.convert("L" if is_gray else "RGB")
    if part.mode in ("RGB", "L", "CMYK", "LAB"):
        return part
    return part.convert("L" if part.mode == "1" else "RGB")


def _true(image: Image.Image, profile: object) -> Image.Image:
    """In the colors of sRGB, which is what a picture without a profile is taken for."""
    is_gray = image.mode == "L"
    with suppress(ImageCms.PyCMSError, OSError, ValueError, TypeError):  # a profile that is no good
        given = None
        if image.mode == "LAB":
            given = ImageCms.ImageCmsProfile(ImageCms.createProfile("LAB"))
        elif isinstance(profile, bytes) and profile:
            given = ImageCms.ImageCmsProfile(BytesIO(profile))
        if given is not None:
            image = (
                ImageCms.profileToProfile(
                    image,
                    given,
                    ImageCms.createProfile("sRGB"),
                    renderingIntent=ImageCms.Intent.RELATIVE_COLORIMETRIC,
                    outputMode="RGB",
                    flags=ImageCms.Flags.BLACKPOINTCOMPENSATION,
                )
                or image
            )
    return image.convert("L" if is_gray else "RGB")


def _write(image: Image.Image, target: Path, **options: int) -> None:
    image.info.clear()  # or a comment would be written along
    target.parent.mkdir(parents=True, exist_ok=True)
    part = part_of(target, os.getpid())
    try:
        with part.open("wb") as file:
            image.save(file, "JPEG", optimize=True, progressive=True, **options)
            file.flush()
            os.fsync(file.fileno())
        part.replace(target)
    finally:
        part.unlink(missing_ok=True)


# --- in the process


def _work(source: Path, small: Path, large: Path) -> dict[str, object]:
    found = reading.read(source)
    image = _copy(source, LARGE)
    _write(image, large, quality=85)
    image.thumbnail((SMALL, SMALL), Image.Resampling.LANCZOS)
    _write(image, small, quality=80)
    return asdict(found)


def _is_as_sent(source: Path) -> bool:
    """False if the drive has changed it, or a restore has not brought back all of it yet. The name
    of a kept file says what is in it."""
    if not _SUM.fullmatch(source.stem):
        return True
    try:
        with source.open("rb") as file:
            return hashlib.file_digest(file, "sha256").hexdigest() == source.stem
    except OSError:
        return False


def main(source: str, small: str, large: str, out: str) -> None:
    # What the photo needs beyond that ends this process alone, and not another on the machine.
    resource.setrlimit(resource.RLIMIT_DATA, (MOST_MEMORY, MOST_MEMORY))
    try:
        answer = _work(Path(source), Path(small), Path(large))
    except PhotoError as error:
        # Only its type: its words can quote what is in the file.
        cause = type(error.__cause__).__name__ if error.__cause__ else ""
        answer = {"problem": error.code, "why": cause}
        if error.code == "photo_damaged" and not _is_as_sent(Path(source)):
            answer = {"problem": "photo_unreadable", "why": "not what was sent"}
    except MemoryError:
        answer = {"problem": "photo_too_large", "why": "MemoryError"}
    except OSError as error:
        is_full = error.errno in (errno.ENOSPC, errno.EDQUOT)
        problem = "no_room" if is_full else "photo_unreadable"
        answer = {"problem": problem, "why": type(error).__name__}
    Path(out).write_text(json.dumps(answer), encoding="utf-8")


if __name__ == "__main__":
    main(*sys.argv[1:])
