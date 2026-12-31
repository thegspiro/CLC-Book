"""The parts of a written Word file that hold no text of the book: its looks and its lists."""

from dataclasses import dataclass
from xml.sax.saxutils import quoteattr

_MAIN = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
RELATIONSHIPS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
_PACKAGE = "http://schemas.openxmlformats.org/package/2006"
_DRAWING = "http://schemas.openxmlformats.org/drawingml/2006"
_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
_WORD_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml"

BULLETS = 2  # the list that every bullet belongs to
_CHAPTERS, _POINTS, _NUMBERS = 1, 2, 3  # the kinds of list
LIST_INDENT = 360  # of each level, in twentieths of a point
QUOTE_INDENT = 720  # at both sides
CAPTION_SIZE, CREDIT_SIZE = 0.9, 0.8  # against that of the text


@dataclass(frozen=True)
class Layout:
    """The page and its letters. Sizes are in points."""

    width: float = 612
    height: float = 792
    inner: float = 72  # the margin at the spine if mirrored, and else at the left
    outer: float = 72
    top: float = 72
    bottom: float = 72
    mirrored: bool = False  # left and right pages are each other's mirror image
    font: str = "Times New Roman"
    size: float = 12
    line_spacing: float = 1.15  # 2 is double
    first_line: float = 18  # how far the first line of a paragraph is set in

    @property
    def text_width(self) -> float:
        return self.width - self.inner - self.outer

    @property
    def text_height(self) -> float:
        return self.height - self.top - self.bottom


def part(name: str, content: str) -> str:
    """A part of the file with this root element."""
    return (
        f'{_HEAD}<w:{name} xmlns:w="{_MAIN}" xmlns:r="{RELATIONSHIPS}"'
        f' xmlns:wp="{_DRAWING}/wordprocessingDrawing" xmlns:a="{_DRAWING}/main"'
        f' xmlns:pic="{_DRAWING}/picture">{content}</w:{name}>'
    )


def _style(
    key: str,
    name: str,
    paragraph: str = "",
    letters: str = "",
    based_on: str = "Normal",
    kind: str = "paragraph",
) -> str:
    base = f'<w:basedOn w:val="{based_on}"/>' if based_on else ""
    default = ' w:default="1"' if key == "Normal" else ""
    return (
        f'<w:style w:type="{kind}"{default} w:styleId="{key}"><w:name w:val="{name}"/>{base}'
        + (f"<w:pPr>{paragraph}</w:pPr>" if paragraph else "")
        + (f"<w:rPr>{letters}</w:rPr>" if letters else "")
        + "</w:style>"
    )


def _size(points: float) -> str:
    half = round(points * 2)
    return f'<w:sz w:val="{half}"/><w:szCs w:val="{half}"/>'


def styles(layout: Layout, *, has_photos: bool = False) -> str:
    """With photos the caption stands close under its photo, and there are two more."""
    font = quoteattr(layout.font)
    line = round(240 * layout.line_spacing)
    single = '<w:spacing w:before="{}" w:after="{}" w:line="240" w:lineRule="auto"/>'
    center = '<w:jc w:val="center"/>'
    keep = "<w:keepNext/><w:keepLines/>"
    size = layout.size
    bold = "<w:b/>"

    def heading(level: int, times: float, before: int) -> str:
        place = single.format(before, 120) + (center if level == 1 else "")
        return _style(
            f"Heading{level}",
            f"heading {level}",
            f'{keep}{place}<w:outlineLvl w:val="{level - 1}"/>',
            f"{bold}{_size(size * times)}",
        )

    title = f"{single.format(240, 240)}{center}"
    photo_styles = _style("Photo", "Photo", title) + _style(
        "PhotoCredit",
        "Photo Credit",
        f"{single.format(0, 240)}{center}",
        _size(size * CREDIT_SIZE),
    )
    first_line = f'<w:ind w:firstLine="{round(layout.first_line * 20)}"/>'
    hanging = '<w:ind w:left="720" w:hanging="720"/>'
    return part(
        "styles",
        "<w:docDefaults><w:rPrDefault><w:rPr>"
        f"<w:rFonts w:ascii={font} w:eastAsia={font} w:hAnsi={font} w:cs={font}/>{_size(size)}"
        '<w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault/></w:docDefaults>'
        + _style(
            "Normal",
            "Normal",
            f'<w:spacing w:before="0" w:after="0" w:line="{line}" w:lineRule="auto"/>',
            based_on="",
        )
        + _style("BodyText", "Body Text", first_line)
        + heading(1, 1.6, 480)
        + heading(2, 1.25, 280)
        + heading(3, 1.1, 200)
        + _style(
            "PartTitle",
            "Part Title",
            f'{keep}{single.format(2400, 240)}{center}<w:outlineLvl w:val="0"/>',
            bold + _size(size * 2),
        )
        + _style("Title", "Title", f"{single.format(2400, 480)}{center}", _size(size * 2.2))
        + _style("Subtitle", "Subtitle", title, "<w:i/>" + _size(size * 1.2))
        + _style("Author", "Author", f"{single.format(720, 0)}{center}", _size(size * 1.2))
        + _style("BookNote", "Book Note", single.format(0, 0))
        + _style(
            "Quote",
            "Quote",
            f'{single.format(120, 120)}<w:ind w:left="{QUOTE_INDENT}" w:right="{QUOTE_INDENT}"/>',
        )
        + _style("ListParagraph", "List Paragraph")
        + _style("SceneBreak", "Scene Break", title)
        + _style("Picture", "Picture", title)
        + _style(
            "Caption",
            "caption",
            f"{single.format(0, 240)}{center}" if has_photos else title,
            _size(size * CAPTION_SIZE),
        )
        + (photo_styles if has_photos else "")
        + _style("Bibliography", "Bibliography", hanging)
        + _style("PictureCredit", "Picture Credit", hanging)
        + _style("TOCHeading", "TOC Heading", title, bold + _size(size * 1.6))
        + "".join(
            _style(f"TOC{level}", f"toc {level}", f'<w:ind w:left="{(level - 1) * 360}"/>')
            for level in (1, 2, 3)
        )
        + _style("Index1", "index 1", '<w:ind w:left="360" w:hanging="360"/>')
        + _style("Index2", "index 2", '<w:ind w:left="720" w:hanging="360"/>')
        + _style("Footer", "footer", single.format(0, 0) + center)
        + _style("FootnoteText", "footnote text", single.format(0, 60), _size(size * 0.85))
        + _style(
            "FootnoteReference",
            "footnote reference",
            letters='<w:vertAlign w:val="superscript"/>',
            based_on="",
            kind="character",
        ),
    )


def numbering(lists: list[tuple[int, int, int]]) -> str:
    """The lists. Each has its number, its level, and what it starts at; level -1 is chapters."""

    def levels(kind: int) -> str:
        result = ""
        for level in range(9):
            set_in = LIST_INDENT * (level + 2)
            place = f'<w:pPr><w:ind w:left="{set_in}" w:hanging="{LIST_INDENT}"/></w:pPr>'
            form, words = ("decimal", "lowerLetter", "lowerRoman")[level % 3], f"%{level + 1}."
            suffix = ""
            if kind == _POINTS:
                form, words = "bullet", "\u2022\u2013"[level % 2]
            elif kind == _CHAPTERS:
                form, words = "decimal", f"Chapter %{level + 1}."
                suffix, place = '<w:suff w:val="space"/>', ""
            result += (
                f'<w:lvl w:ilvl="{level}"><w:start w:val="1"/><w:numFmt w:val="{form}"/>{suffix}'
                f'<w:lvlText w:val="{words}"/><w:lvlJc w:val="left"/>{place}</w:lvl>'
            )
        return result

    kinds = "".join(
        f'<w:abstractNum w:abstractNumId="{kind}"><w:multiLevelType w:val="multilevel"/>'
        f"{levels(kind)}</w:abstractNum>"
        for kind in (_CHAPTERS, _POINTS, _NUMBERS)
    )
    used = f'<w:num w:numId="{BULLETS}"><w:abstractNumId w:val="{_POINTS}"/></w:num>'
    for number, level, start in lists:
        kind = _CHAPTERS if level < 0 else _NUMBERS
        used += (
            f'<w:num w:numId="{number}"><w:abstractNumId w:val="{kind}"/>'
            f'<w:lvlOverride w:ilvl="{max(level, 0)}"><w:startOverride w:val="{start}"/>'
            "</w:lvlOverride></w:num>"
        )
    return part("numbering", kinds + used)


def settings(layout: Layout, is_updated: bool) -> str:
    """With `is_updated`, Word works out the contents and index when the file is opened."""
    return part(
        "settings",
        ("<w:mirrorMargins/>" if layout.mirrored else "")
        + ('<w:updateFields w:val="true"/>' if is_updated else "")
        + '<w:footnotePr><w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr>'
        '<w:compat><w:compatSetting w:name="compatibilityMode"'
        ' w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat>',
    )


def footer() -> str:
    return part(
        "ftr",
        '<w:p><w:pPr><w:pStyle w:val="Footer"/></w:pPr><w:fldSimple w:instr=" PAGE ">'
        "<w:r><w:t>1</w:t></w:r></w:fldSimple></w:p>",
    )


def core(title: str, author: str) -> str:
    """The title and author of the file, already escaped."""
    return (
        f'{_HEAD}<cp:coreProperties xmlns:cp="{_PACKAGE}/metadata/core-properties"'
        ' xmlns:dc="http://purl.org/dc/elements/1.1/">'
        f"<dc:title>{title}</dc:title><dc:creator>{author}</dc:creator></cp:coreProperties>"
    )


def content_types(pictures: dict[str, str]) -> str:
    """Pictures are by extension."""
    defaults = {
        "rels": "application/vnd.openxmlformats-package.relationships+xml",
        "xml": "application/xml",
        **pictures,
    }
    named = {
        "word/document.xml": f"{_WORD_TYPE}.document.main+xml",
        "docProps/core.xml": "application/vnd.openxmlformats-package.core-properties+xml",
    } | {
        f"word/{name}{'1' if name == 'footer' else ''}.xml": f"{_WORD_TYPE}.{name}+xml"
        for name in ("styles", "numbering", "settings", "footnotes", "footer")
    }
    return (
        f'{_HEAD}<Types xmlns="{_PACKAGE}/content-types">'
        + "".join(
            f'<Default Extension="{extension}" ContentType="{kind}"/>'
            for extension, kind in defaults.items()
        )
        + "".join(
            f'<Override PartName="/{name}" ContentType="{kind}"/>' for name, kind in named.items()
        )
        + "</Types>"
    )


def relationships(targets: dict[str, tuple[str, str]]) -> str:
    """By id: the kind, with its whole address if it is an unusual one, and the target."""
    inside = ""
    for key, (kind, target) in targets.items():
        whole = kind if "://" in kind else f"{RELATIONSHIPS}/{kind}"
        inside += f'<Relationship Id="{key}" Type="{whole}" Target="{target}"/>'
    return f'{_HEAD}<Relationships xmlns="{_PACKAGE}/relationships">{inside}</Relationships>'


CORE_KIND = f"{_PACKAGE}/relationships/metadata/core-properties"
