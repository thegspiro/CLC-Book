"""Opens a photo, and reads what its file says about it: XMP first, then IPTC, then EXIF.

A file can say where it was taken. That is never asked for.
"""

import re
import unicodedata
import warnings
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from xml.etree import ElementTree

import pillow_heif
from PIL import Image, ImageFile, IptcImagePlugin, TiffImagePlugin

from clcbook.sources.fields import FieldsError, clean_field

Json = dict[str, Any]

MOST_PIXELS = 200_000_000
CAPTION_LENGTH = 2_000
CREDIT_LENGTH = 300
# Of what a file says in one place. A broken one can go on for as long as the file is.
_MOST_READ = 50_000
_MOST_XMP = 16_000_000
# All that kinds.py knows. Pillow would try some fifty more.
_FORMATS = ("JPEG", "PNG", "GIF", "TIFF", "WEBP", "HEIF", "AVIF", "BMP")
_ORIENTATION, _DESCRIPTION, _ARTIST, _COPYRIGHT = 274, 270, 315, 33432
_EXIF, _TAKEN = 34665, 36867
_REDUCED, _DNG = 254, 50706
_SIDEWAYS = (5, 6, 7, 8)
# What cameras and phones write as the description of every photo.
_JUNK = re.compile(
    r"(?:\w+ )*digital (?:still )?camera|sony dsc|exif_jpeg_\w*|dcim\S*|\w{0,4}dav|untitled",
    re.IGNORECASE,
)
_DAY = re.compile(r"\s*(\d{4})(?:[:-]?(\d\d)(?:[:-]?(\d\d))?)?(?!\d)")

pillow_heif.register_heif_opener()


class PhotoError(Exception):
    """The photo cannot be shown. The code is what the screen has words for."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class Found:
    width: int  # of the upright picture
    height: int
    caption: list[Json]  # a list of text nodes, as in a text
    credit: str
    taken: Json | None  # as the date of a source


@contextmanager
def opened(path: Path) -> Iterator[ImageFile.ImageFile]:
    """The picture, not decoded yet. Whatever is wrong with the file is a PhotoError."""
    # Pillow has a limit of its own, at which it warns, and gives up at twice that.
    Image.MAX_IMAGE_PIXELS = MOST_PIXELS
    with path.open("rb") as file, warnings.catch_warnings():
        warnings.simplefilter("ignore")
        try:
            image = Image.open(file, formats=_FORMATS)
        except Image.DecompressionBombError:
            raise PhotoError("photo_too_large") from None
        except MemoryError:
            raise PhotoError("photo_too_large") from None
        except Exception as error:
            _pass_on(error)
            raise PhotoError("photo_damaged") from error
        with image:
            if image.width * image.height > MOST_PIXELS:
                raise PhotoError("photo_too_large")
            if isinstance(image, TiffImagePlugin.TiffImageFile) and _is_raw(image):
                raise PhotoError("photo_raw")
            yield image


def _pass_on(error: Exception) -> None:
    """The drive's own errors have a number. They are not the photo's fault."""
    if isinstance(error, OSError) and error.errno is not None:
        raise error


def _is_raw(image: TiffImagePlugin.TiffImageFile) -> bool:
    """Many raw files are a TIFF whose first picture is a tiny one, to be shown in a list."""
    return _DNG in image.tag_v2 or bool(int(image.tag_v2.get(_REDUCED, 0)) & 1)


def orientation(image: ImageFile.ImageFile) -> int:
    """What has to be done to it. A TIFF and a HEIC are turned as they are decoded."""
    if image.format in ("TIFF", "HEIF"):
        return 1
    try:
        found = image.getexif().get(_ORIENTATION, 1)
    except Exception:  # what is in there can be anything
        return 1
    return found if found in range(1, 9) else 1


def read(path: Path) -> Found:
    with opened(path) as image:
        width, height = image.size
        if orientation(image) in _SIDEWAYS:
            width, height = height, width
        caption, credit, taken = "", "", None
        for ask in (_xmp, _iptc, _exif):
            said = _or_nothing(ask, image)
            caption = caption or _line(said.caption, CAPTION_LENGTH)
            credit = credit or _line(said.credit, CREDIT_LENGTH)
            taken = taken or _day(said.taken)
    nodes = [{"type": "text", "text": caption}] if caption else []
    return Found(width, height, nodes, credit, taken)


@dataclass(frozen=True)
class _Said:
    caption: str = ""
    credit: str = ""
    taken: str = ""


def _or_nothing(ask: Callable[[ImageFile.ImageFile], _Said], image: ImageFile.ImageFile) -> _Said:
    """These parts of a file are often broken, which is no reason to refuse the picture."""
    try:
        return ask(image)
    except Exception as error:
        _pass_on(error)
        return _Said()


def _line(words: str, most: int) -> str:
    """In one line, without what cannot be stored, and cut between two words."""
    words = words[:_MOST_READ]
    clean = "".join(
        " " if char.isspace() else char
        for char in words
        if char.isspace() or unicodedata.category(char) not in ("Cc", "Cs")
    )
    line = " ".join(clean.split())
    if _JUNK.fullmatch(line):
        return ""
    if len(line) > most:
        line = line[: most + 1].rpartition(" ")[0] or line[:most]
    return line


def _day(words: str) -> Json | None:
    """From 1987:06:14, 1987-06, or 19870600. What is 00 is not known."""
    found = _DAY.match(words)
    if found is None:
        return None
    parts = [int(part) for part in found.groups() if part is not None]
    while parts and parts[-1] == 0:
        parts.pop()
    try:
        return clean_field("issued", {"date-parts": [parts]}) or None
    except FieldsError:
        return None


# --- XMP

_RDF = "{http://www.w3.org/1999/02/22-rdf-syntax-ns#}"
_DC = "{http://purl.org/dc/elements/1.1/}"
_PHOTOSHOP = "{http://ns.adobe.com/photoshop/1.0/}"
_LANG = "{http://www.w3.org/XML/1998/namespace}lang"


def _xmp(image: ImageFile.ImageFile) -> _Said:
    packet = image.info.get("xmp") or image.info.get("XML:com.adobe.xmp") or b""
    if isinstance(packet, str):
        packet = packet.encode()
    if (
        len(packet) > _MOST_XMP or b"<!" in packet
    ):  # it could unfold to gigabytes, and no program writes any
        return _Said()
    root = ElementTree.fromstring(packet.strip(b"\0 \r\n\t"))
    said: dict[str, list[str]] = {}
    for rdf in root.iter(f"{_RDF}RDF"):
        for description in rdf.findall(f"{_RDF}Description"):
            for name, value in description.attrib.items():
                said.setdefault(name, [value])
            for one in description:
                said.setdefault(one.tag, _values(one))

    def first(*names: str) -> str:
        return next((words for name in names if (words := ", ".join(said.get(name, [])))), "")

    return _Said(
        first(f"{_DC}description"),
        first(f"{_PHOTOSHOP}Credit", f"{_DC}creator", f"{_DC}rights"),
        # Not xmp:CreateDate, which is the day on which a print was scanned.
        first("{http://ns.adobe.com/exif/1.0/}DateTimeOriginal", f"{_PHOTOSHOP}DateCreated"),
    )


def _values(one: ElementTree.Element) -> list[str]:
    items = list(one.iter(f"{_RDF}li"))
    if one.find(f"{_RDF}Alt") is not None:  # the same in several languages
        items = [item for item in items if item.get(_LANG) == "x-default"][:1] or items[:1]
    texts = [item.text or "" for item in items] or [one.text or ""]
    return [text.strip() for text in texts if text.strip()]


# --- IPTC


def _iptc(image: ImageFile.ImageFile) -> _Said:
    said = IptcImagePlugin.getiptcinfo(image) or {}

    def first(*numbers: int) -> str:
        for number in numbers:
            value = said.get((2, number), b"")
            words = ", ".join(map(_decoded, value if isinstance(value, list) else [value]))
            if words.strip():
                return words
        return ""

    return _Said(first(120), first(110, 80, 116), first(55))


def _decoded(words: bytes) -> str:
    """Older programs wrote the letters of their own system, and seldom said so."""
    words = words[:_MOST_READ]
    try:
        return words.decode()
    except UnicodeDecodeError as error:
        if error.end == len(words) == _MOST_READ:  # it was cut inside a letter
            return words[: error.start].decode()
        return words.decode("cp1252", errors="ignore")


# --- EXIF


def _exif(image: ImageFile.ImageFile) -> _Said:
    said = image.getexif()

    def words(tag: int) -> str:
        value = said.get(tag, "")
        if not isinstance(value, str):
            return ""
        # Pillow takes every byte for a letter, as the standard has it. Phones write UTF-8.
        return _decoded(value[:_MOST_READ].encode("latin-1", errors="ignore")).replace("\0", " ")

    # Not the day in the first part: that is of the last change, or of the scan.
    taken = said.get_ifd(_EXIF).get(_TAKEN, "")
    return _Said(
        words(_DESCRIPTION),
        words(_ARTIST) if words(_ARTIST).strip() else words(_COPYRIGHT),
        taken if isinstance(taken, str) else "",
    )
