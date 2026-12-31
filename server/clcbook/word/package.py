"""Opens a Word file, which is a zip of XML parts, without trusting it.

Nothing is unpacked to disk, and what a file may unpack to is limited before it is read. XML
names come out with the short prefixes that everybody writes, such as w:p, whatever the file
itself calls them.
"""

import posixpath
import zipfile
import zlib
from dataclasses import dataclass
from functools import lru_cache
from typing import BinaryIO
from urllib.parse import unquote
from xml.etree import ElementTree

from clcbook.word.model import WordError

MAX_PARTS = 10_000
MAX_XML = 32 * 1024 * 1024
MAX_TOTAL = 1024 * 1024 * 1024
MAX_DEPTH = 150
_CHUNK = 65_536

_OLD_FILE = bytes.fromhex("d0cf11e0a1b11ae1")  # .doc, and also .docx with a password

_PREFIXES = {
    "http://schemas.openxmlformats.org/wordprocessingml/2006/main": "w",
    "http://purl.oclc.org/ooxml/wordprocessingml/main": "w",
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships": "r",
    "http://purl.oclc.org/ooxml/officeDocument/relationships": "r",
    "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing": "wp",
    "http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing": "wp",
    "http://schemas.openxmlformats.org/drawingml/2006/main": "a",
    "http://purl.oclc.org/ooxml/drawingml/main": "a",
    "http://schemas.openxmlformats.org/drawingml/2006/picture": "pic",
    "http://purl.oclc.org/ooxml/drawingml/picture": "pic",
    "http://schemas.openxmlformats.org/drawingml/2006/diagram": "dgm",
    "http://purl.oclc.org/ooxml/drawingml/diagram": "dgm",
    "http://schemas.openxmlformats.org/drawingml/2006/chart": "c",
    "http://purl.oclc.org/ooxml/drawingml/chart": "c",
    "http://schemas.openxmlformats.org/officeDocument/2006/math": "m",
    "http://purl.oclc.org/ooxml/officeDocument/math": "m",
    "http://schemas.openxmlformats.org/markup-compatibility/2006": "mc",
    "urn:schemas-microsoft-com:vml": "v",
    "http://schemas.openxmlformats.org/package/2006/relationships": "rel",
    "http://schemas.openxmlformats.org/package/2006/content-types": "ct",
}

type Element = ElementTree.Element[str]


@lru_cache(maxsize=4096)  # not all names there ever were: a file can make up its own
def _short(name: str) -> str:
    space, brace, local = name[1:].partition("}")
    if not brace:
        return name
    prefix = _PREFIXES.get(space)
    return f"{prefix}:{local}" if prefix else name


def child(element: Element | None, *names: str) -> Element | None:
    """The first child with this name, and so on down. find() cannot take short prefixes."""
    for name in names:
        if element is None:
            return None
        element = next((found for found in element if found.tag == name), None)
    return element


class _Builder:
    """Builds the tree while refusing a DOCTYPE, and with it entities, and too much depth."""

    def __init__(self) -> None:
        self.tree = ElementTree.TreeBuilder()
        self.depth = 0
        self.data = self.tree.data

    def doctype(self, name: str, public: str | None, system: str | None) -> None:
        raise WordError("damaged")

    def start(self, tag: str, attributes: dict[str, str]) -> None:
        self.depth += 1
        if self.depth > MAX_DEPTH:
            raise WordError("damaged")
        self.tree.start(_short(tag), {_short(key): value for key, value in attributes.items()})

    def end(self, tag: str) -> None:
        self.depth -= 1
        self.tree.end(_short(tag))

    def close(self) -> Element:
        return self.tree.close()


@dataclass(frozen=True)
class Related:
    """Where a relationship leads: to a part, by its name in the zip, or outside the file."""

    kind: str  # the last word of its type, such as image
    target: str
    external: bool


class Package:
    def __init__(self, file: BinaryIO) -> None:
        file.seek(0)
        start = file.read(len(_OLD_FILE))
        file.seek(0)
        if start == _OLD_FILE:
            raise WordError("old_or_locked")
        try:
            self._zip = zipfile.ZipFile(file)
        except zipfile.BadZipFile, NotImplementedError, ValueError, EOFError, OSError:
            raise WordError("not_word") from None
        parts = self._zip.infolist()
        self._sizes = {part.filename: part.file_size for part in parts}
        if len(parts) > MAX_PARTS or sum(part.file_size for part in parts) > MAX_TOTAL:
            raise WordError("too_big")
        if "[Content_Types].xml" not in self._sizes:
            raise WordError("not_word")
        targets = [
            related.target
            for related in self.related("").values()
            if related.kind == "officeDocument"
        ]
        if not targets or targets[0] not in self._sizes:
            raise WordError("not_word")
        self.main = targets[0]
        self._defaults: dict[str, str] = {}
        self._overrides: dict[str, str] = {}
        for entry in self.xml("[Content_Types].xml"):
            kind = entry.get("ContentType", "")
            if entry.tag == "ct:Default":
                self._defaults[entry.get("Extension", "").lower()] = kind
            elif entry.tag == "ct:Override":
                self._overrides[entry.get("PartName", "").lstrip("/")] = kind

    def __contains__(self, name: str) -> bool:
        return name in self._sizes

    def picture(self, name: str) -> bytes:
        return self.data(name)

    def data(self, name: str) -> bytes:
        """A part, unpacked bit by bit, so that one that lies about its size stops at that size."""
        try:
            # The other methods unpack without a limit. Word uses only these.
            if self._zip.getinfo(name).compress_type not in (
                zipfile.ZIP_STORED,
                zipfile.ZIP_DEFLATED,
            ):
                raise WordError("damaged")
            with self._zip.open(name) as part:
                return b"".join(iter(lambda: part.read(_CHUNK), b""))
        except (
            zipfile.BadZipFile,
            zlib.error,
            EOFError,
            KeyError,
            NotImplementedError,
            OSError,
            RuntimeError,
            ValueError,
        ):
            raise WordError("damaged") from None

    def xml(self, name: str) -> Element:
        if self._sizes.get(name, 0) > MAX_XML:
            raise WordError("too_big")
        parser = ElementTree.XMLParser(target=_Builder())
        try:
            parser.feed(self.data(name))
            root: Element = parser.close()
        except ElementTree.ParseError, LookupError, ValueError:
            raise WordError("damaged") from None
        return root

    def related(self, name: str) -> dict[str, Related]:
        """The relationships of a part, by id. Those of the whole file belong to ""."""
        folder, file = posixpath.split(name)
        relationships = posixpath.join(folder, "_rels", f"{file}.rels")
        if relationships not in self:
            return {}
        result = {}
        for entry in self.xml(relationships):
            target = entry.get("Target", "")
            external = entry.get("TargetMode") == "External"
            if not external:
                target = posixpath.normpath(posixpath.join("/", folder, unquote(target)))[1:]
            kind = entry.get("Type", "").rpartition("/")[2]
            result[entry.get("Id", "")] = Related(kind, target, external)
        return result

    def content_type(self, name: str) -> str:
        extension = name.rpartition(".")[2].lower()
        return self._overrides.get(name) or self._defaults.get(
            extension, "application/octet-stream"
        )
