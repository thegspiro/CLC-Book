"""Makes small Word files for the tests, out of the XML that a test is about."""

import io
import json
import struct
import zipfile
import zlib
from collections.abc import Mapping
from typing import Any, Literal
from xml.etree import ElementTree

from clcbook.sources.formatter import CITATIONS_DIR
from clcbook.word.model import Book
from clcbook.writing.document import Doc, Node, check

# Words of a note, words that were added, and what stands between them. The formatter has the
# same rule, and its tests read them too.
ADDED_WORDS: list[tuple[str, str, str]] = json.loads(
    (CITATIONS_DIR / "src" / "spaces.json").read_text("utf-8")
)

NAMESPACES = (
    'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
    'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" '
    'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
    'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" '
    'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" '
    'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" '
    'xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" '
    'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" '
    'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" '
    'xmlns:v="urn:schemas-microsoft-com:vml"'
)
_RELATIONSHIP = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"

# Heading 1 is numbered, and Plain Title is a heading 1 without its number. Section Head and
# Small Head are both at the second outline level, and differ in size only.
STYLES = """
<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/>
  <w:basedOn w:val="Normal"/>
  <w:pPr><w:numPr><w:numId w:val="1"/></w:numPr><w:outlineLvl w:val="0"/></w:pPr>
  <w:rPr><w:b/><w:sz w:val="40"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="PlainTitle"><w:name w:val="Plain Title"/>
  <w:basedOn w:val="Heading1"/><w:pPr><w:numPr><w:numId w:val="0"/></w:numPr></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="FrontHead"><w:name w:val="Front Head"/>
  <w:pPr><w:outlineLvl w:val="3"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="SectionHead"><w:name w:val="Section Head"/>
  <w:pPr><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:sz w:val="32"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="SmallHead"><w:name w:val="Small Head"/>
  <w:pPr><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:i/><w:sz w:val="28"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:rPr><w:i/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Indented"><w:name w:val="Indented"/>
  <w:pPr><w:ind w:left="720"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="ListText"><w:name w:val="List Text"/>
  <w:pPr><w:ind w:left="720"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="caption"/>
  <w:rPr><w:b/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="BibliographyText"><w:name w:val="Bibliography Text"/>
  <w:pPr><w:ind w:left="720" w:hanging="720"/></w:pPr></w:style>
<w:style w:type="character" w:styleId="Emphasis"><w:name w:val="Emphasis"/>
  <w:rPr><w:i/></w:rPr></w:style>
<w:style w:type="character" w:styleId="FootnoteReference"><w:name w:val="footnote reference"/>
  <w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>
"""

# List 1 numbers the chapters, 2 has bullets, 3 has numbers.
NUMBERING = "".join(
    f'<w:abstractNum w:abstractNumId="{number}">'
    + "".join(
        f'<w:lvl w:ilvl="{level}"><w:start w:val="1"/><w:numFmt w:val="{form}"/></w:lvl>'
        for level in range(9)
    )
    + "</w:abstractNum>"
    for number, form in ((1, "decimal"), (2, "bullet"), (3, "decimal"))
) + "".join(
    f'<w:num w:numId="{number}"><w:abstractNumId w:val="{number}"/></w:num>' for number in (1, 2, 3)
)


def part(root: str, content: str) -> str:
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f"<w:{root} {NAMESPACES}>{content}</w:{root}>"
    )


def run(text: str, properties: str = "") -> str:
    inside = f"<w:rPr>{properties}</w:rPr>" if properties else ""
    return f'<w:r>{inside}<w:t xml:space="preserve">{text}</w:t></w:r>'


def par(content: str = "", style: str = "", properties: str = "") -> str:
    """A paragraph. Content that does not begin with a tag is words."""
    if content and not content.startswith("<"):
        content = run(content)
    named = f'<w:pStyle w:val="{style}"/>' if style else ""
    return f"<w:p><w:pPr>{named}{properties}</w:pPr>{content}</w:p>"


def item(content: str, number: int = 2, level: int = 0) -> str:
    numbering = f'<w:numPr><w:ilvl w:val="{level}"/><w:numId w:val="{number}"/></w:numPr>'
    return par(content, "", numbering)


def field(code: str, result: str | None = None) -> str:
    """A field in the long form. The result is runs, or words."""
    shown = ""
    if result is not None:
        shown = '<w:r><w:fldChar w:fldCharType="separate"/></w:r>'
        shown += result if result.startswith("<") else run(result)
    return (
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r>'
        f'<w:r><w:instrText xml:space="preserve">{code}</w:instrText></w:r>'
        f'{shown}<w:r><w:fldChar w:fldCharType="end"/></w:r>'
    )


def index(entry: str) -> str:
    return field(f' XE "{entry}" ')


def bookmark(name: str) -> str:
    return f'<w:bookmarkStart w:id="1" w:name="{name}"/><w:bookmarkEnd w:id="1"/>'


def note_ref(number: int, kind: str = "footnote") -> str:
    return f'<w:r><w:{kind}Reference w:id="{number}"/></w:r>'


def ins(content: str, by: str = "Editor") -> str:
    """Added with changes tracked. Content that does not begin with a tag is words."""
    inside = content if content.startswith("<") else run(content)
    return f'<w:ins w:id="1" w:author="{by}">{inside}</w:ins>'


def gone(content: str, by: str = "Editor") -> str:
    """Deleted with changes tracked."""
    inside = content if content.startswith("<") else run(content)
    for end in ("<w:t>", "<w:t ", "</w:t>"):
        inside = inside.replace(end, end.replace("w:t", "w:delText"))
    inside = inside.replace("w:instrText", "w:delInstrText")
    return f'<w:del w:id="1" w:author="{by}">{inside}</w:del>'


ADDED_MARK = '<w:rPr><w:ins w:id="1" w:author="Editor"/></w:rPr>'
DELETED_MARK = '<w:rPr><w:del w:id="1" w:author="Editor"/></w:rPr>'

_W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
_ADDED, _GONE = (_W + "ins", _W + "moveTo"), (_W + "del", _W + "moveFrom")


def decided(xml: str, how: Literal["accepted", "rejected"]) -> str:
    """The same content after all its tracked changes were accepted or rejected, as Word does it.

    Only a paragraph that is gone with its mark goes. No two are joined.
    """
    kept, dropped = (_ADDED, _GONE) if how == "accepted" else (_GONE, _ADDED)
    root = ElementTree.fromstring(part("body", xml))

    def settle(element: ElementTree.Element) -> None:
        inside: list[ElementTree.Element] = []
        for each in element:
            if each.tag in dropped:
                continue
            marks = [mark.tag for mark in each.findall(f"{_W}pPr/{_W}rPr/*")]
            settle(each)
            is_empty = all(child.tag == _W + "pPr" for child in each)
            if each.tag == _W + "p" and is_empty and any(mark in dropped for mark in marks):
                continue
            inside += each if each.tag in kept else [each]
        element[:] = inside

    settle(root)
    for element in root.iter():
        element.tag = element.tag.replace("delText", "t").replace("delInstrText", "instrText")
    return "".join(ElementTree.tostring(each, "unicode") for each in root)


def png(width: int = 2, height: int = 1) -> bytes:
    """A real picture, all black."""

    def chunk(kind: bytes, data: bytes) -> bytes:
        check = struct.pack(">I", zlib.crc32(kind + data))
        return struct.pack(">I", len(data)) + kind + data + check

    header = struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0)
    rows = zlib.compress(b"".join(b"\0" + bytes(width) for _ in range(height)))
    return b"\x89PNG\r\n\x1a\n" + b"".join(
        (chunk(b"IHDR", header), chunk(b"IDAT", rows), chunk(b"IEND", b""))
    )


def picture(relationship: str = "rPic", description: str = "", crop: str = "") -> str:
    """A run that holds a picture of 144 by 72 points."""
    size = 'cx="1828800" cy="914400"'
    return (
        f"<w:r><w:drawing><wp:inline><wp:extent {size}/>"
        f'<wp:docPr id="1" name="Picture 1" descr="{description}"/><a:graphic><a:graphicData>'
        f'<pic:pic><pic:blipFill><a:blip r:embed="{relationship}"/>{crop}</pic:blipFill>'
        f"<pic:spPr><a:xfrm><a:ext {size}/></a:xfrm></pic:spPr></pic:pic>"
        "</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>"
    )


def word_file(
    body: str,
    notes: Mapping[int, str] | None = None,
    parts: Mapping[str, str | bytes] | None = None,
    links: Mapping[str, tuple[str, str]] | None = None,
) -> io.BytesIO:
    """A .docx with this body.

    Notes are paragraphs by number. Parts are more files, or None in place of a usual one.
    Links are relationships of the document: id to kind and target.
    """
    related = {
        "rStyles": ("styles", "styles.xml"),
        "rNumbering": ("numbering", "numbering.xml"),
        "rNotes": ("footnotes", "footnotes.xml"),
        "rPic": ("image", "media/image1.png"),
        **(links or {}),
    }
    relationships = "".join(
        f'<Relationship Id="{key}" Type="{_RELATIONSHIP}/{kind}" Target="{target}"'
        + (' TargetMode="External"' if "://" in target else "")
        + "/>"
        for key, (kind, target) in related.items()
    )
    package = "http://schemas.openxmlformats.org/package/2006"
    separators = '<w:footnote w:type="separator" w:id="-1"><w:p/></w:footnote>'
    files: dict[str, str | bytes] = {
        "[Content_Types].xml": (
            f'<Types xmlns="{package}/content-types">'
            '<Default Extension="xml" ContentType="application/xml"/>'
            '<Default Extension="png" ContentType="image/png"/></Types>'
        ),
        "_rels/.rels": (
            f'<Relationships xmlns="{package}/relationships"><Relationship Id="rId1" '
            f'Type="{_RELATIONSHIP}/officeDocument" Target="word/document.xml"/></Relationships>'
        ),
        "word/document.xml": part("document", f"<w:body>{body}</w:body>"),
        "word/_rels/document.xml.rels": (
            f'<Relationships xmlns="{package}/relationships">{relationships}</Relationships>'
        ),
        "word/styles.xml": part("styles", STYLES),
        "word/numbering.xml": part("numbering", NUMBERING),
        "word/footnotes.xml": part(
            "footnotes",
            separators
            + "".join(
                f'<w:footnote w:id="{number}">{content}</w:footnote>'
                for number, content in (notes or {}).items()
            ),
        ),
        "word/media/image1.png": png(),
        **(parts or {}),
    }
    result = io.BytesIO()
    with zipfile.ZipFile(result, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, content in files.items():
            archive.writestr(name, content)
    result.seek(0)
    return result


def outline(book: Book) -> list[tuple[str, str]]:
    return [(piece.place, piece.title) for piece in book.pieces]


def shape(text: Doc) -> list[Any]:
    """A text in short: words for a paragraph, and a name and what it holds for the rest.

    ^ is a footnote, ? a source needed, ! a stop, and / a break.
    """

    def short(node: Node) -> Any:
        signs = {"footnote": "^", "sourceNeeded": "?", "stop": "!", "hardBreak": "/"}
        inside = node.get("content", [])
        words = "".join(signs.get(each["type"]) or each.get("text", "") for each in inside)
        if node["type"] == "paragraph":
            return words
        if node["type"] == "heading":
            return ("#" * node["attrs"]["level"], words)
        return (node["type"], *map(short, inside))

    return [short(block) for block in text["content"]]


def allowed(text: Doc) -> None:
    """Fails unless the editor would take this text."""
    assert check(text) == text
