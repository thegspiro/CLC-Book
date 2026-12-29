"""What a style means once the styles it is based on are counted."""

from clcbook.word.package import Package
from clcbook.word.styles import Numbering, Styles
from tests.word_files import part, word_file

LOOP = """
<w:style w:type="paragraph" w:styleId="One"><w:name w:val="One"/><w:basedOn w:val="Two"/></w:style>
<w:style w:type="paragraph" w:styleId="Two"><w:name w:val="Two"/><w:basedOn w:val="One"/>
  <w:pPr><w:outlineLvl w:val="2"/></w:pPr></w:style>
"""


def styles(content: str | None = None) -> Styles:
    parts = {} if content is None else {"word/styles.xml": part("styles", content)}
    opened = Package(word_file("", parts=parts))
    return Styles(opened.xml("word/styles.xml"))


def test_a_style_takes_what_it_does_not_say_from_the_one_it_is_based_on() -> None:
    title = styles().get("PlainTitle")
    assert title.names == ("plain title", "heading 1", "normal")
    assert title.level == 0
    assert title.size == 40
    assert title.bold and not title.italic
    assert title.list_id == "0"


def test_what_no_style_says_comes_from_the_defaults() -> None:
    quote = styles().get("Quote")
    assert quote.size == 22
    assert quote.level is None
    assert quote.list_id is None
    assert quote.italic


def test_no_style_and_an_unknown_one_are_the_default_style() -> None:
    assert styles().get(None).names == ("normal",)
    assert styles().get("Nowhere").names == ("normal",)


def test_a_circle_of_styles_ends() -> None:
    assert styles(LOOP).get("One").level == 2


def test_an_indent_counts_but_a_hanging_one_does_not() -> None:
    assert styles().get("Indented").indent == 720
    assert styles().get("BibliographyText").indent == 0


def test_a_file_without_styles_has_plain_ones() -> None:
    assert Styles(None).get("Heading1").level is None


def test_how_a_list_is_numbered() -> None:
    opened = Package(word_file(""))
    lists = Numbering(opened.xml("word/numbering.xml"))
    assert lists.form("2", 0) == "bullet"
    assert lists.form("3", 8) == "decimal"
    assert lists.form("0", 0) is None
    assert lists.form("99", 0) is None
    assert Numbering(None).form("1", 0) is None


def test_a_list_can_change_the_form_of_one_level() -> None:
    content = (
        '<w:abstractNum w:abstractNumId="7"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl>'
        '</w:abstractNum><w:num w:numId="5"><w:abstractNumId w:val="7"/>'
        '<w:lvlOverride w:ilvl="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl>'
        "</w:lvlOverride></w:num>"
    )
    opened = Package(word_file("", parts={"word/numbering.xml": part("numbering", content)}))
    assert Numbering(opened.xml("word/numbering.xml")).form("5", 0) == "bullet"


def test_a_heading_is_known_by_its_name_if_the_style_gives_no_level() -> None:
    content = "".join(
        f'<w:style w:type="paragraph" w:styleId="{key}"><w:name w:val="{name}"/>'
        f'<w:basedOn w:val="{base}"/></w:style>'
        for key, name, base in (
            ("H2", "Heading 2", ""),
            ("Own", "Mine", "H2"),
            ("T", "TOC Heading", ""),
        )
    )
    known = styles(content)
    assert [known.get(key).level for key in ("H2", "Own", "T")] == [1, 1, None]


def test_a_long_chain_of_styles_stays_small() -> None:
    content = "".join(
        f'<w:style w:type="paragraph" w:styleId="S{i}"><w:name w:val="S{i}"/>'
        f'<w:basedOn w:val="S{i + 1}"/></w:style>'
        for i in range(5_000)
    )
    assert len(styles(content).get("S0").names) <= 50


def test_a_list_that_takes_its_levels_from_a_list_style() -> None:
    lists = (
        '<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl>'
        '</w:abstractNum><w:abstractNum w:abstractNumId="2"><w:numStyleLink w:val="Lists"/>'
        '</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>'
        '<w:num w:numId="2"><w:abstractNumId w:val="2"/></w:num>'
    )
    named = (
        '<w:style w:type="numbering" w:styleId="Lists"><w:name w:val="Lists"/>'
        '<w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:style>'
    )
    opened = Package(word_file("", parts={"word/numbering.xml": part("numbering", lists)}))
    assert Numbering(opened.xml("word/numbering.xml"), styles(named)).form("2", 0) == "decimal"
