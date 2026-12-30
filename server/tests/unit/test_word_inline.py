"""Paragraphs of a Word file, and what stands between their words."""

from typing import Any

import pytest

from clcbook.word import inline
from clcbook.word.atoms import Line, Picturing, plain, settle
from clcbook.word.inline import read_lines
from clcbook.word.model import WordError
from clcbook.word.package import Package
from tests.word_files import (
    ADDED_MARK,
    DELETED_MARK,
    bookmark,
    field,
    gone,
    index,
    ins,
    note_ref,
    par,
    part,
    picture,
    png,
    run,
    word_file,
)

BOLD, ITALIC = {"type": "bold"}, {"type": "italic"}


def lines(body: str, *notes: str, **more: Any) -> list[Line]:
    numbered = {number: note for number, note in enumerate(notes, 1)}
    return read_lines(Package(word_file(body, numbered, **more))).lines


def nodes(body: str, *notes: str, **more: Any) -> list[dict[str, Any]]:
    [line] = lines(body, *notes, **more)
    return settle(line.atoms)[0]


def found(body: str, *notes: str, **more: Any) -> list[Any]:
    [line] = lines(body, *notes, **more)
    return places(line)


def places(line: Line) -> list[Any]:
    return settle(line.atoms)[1]


def text(words: str, *marks: dict[str, str]) -> dict[str, Any]:
    node: dict[str, Any] = {"type": "text", "text": words}
    return node | {"marks": list(marks)} if marks else node


# --- words and their looks


def test_runs_that_look_alike_become_one_text() -> None:
    assert nodes(par(run("One ") + run("two"))) == [text("One two")]


def test_bold_and_italic() -> None:
    body = par(
        run("a")
        + run("b", "<w:b/>")
        + run("c", '<w:b w:val="1"/><w:i/>')
        + run("d", '<w:b w:val="0"/><w:i w:val="false"/>')
        + run("e", '<w:rStyle w:val="Emphasis"/>')
    )
    assert nodes(body) == [
        text("a"),
        text("b", BOLD),
        text("c", BOLD, ITALIC),
        text("d"),
        text("e", ITALIC),
    ]


def test_only_what_differs_from_the_paragraph_counts() -> None:
    # The style is italic, so the word set upright is the one that stands out.
    body = par(run("All ") + run("but", '<w:i w:val="0"/>') + run(" one", "<w:i/>"), "Quote")
    assert nodes(body) == [text("All "), text("but", ITALIC), text(" one")]


def test_breaks_tabs_and_hyphens() -> None:
    body = par(
        "<w:r><w:t>a</w:t><w:br/><w:t>b</w:t><w:tab/><w:t>c</w:t><w:noBreakHyphen/>"
        '<w:t>d</w:t><w:softHyphen/><w:t>e</w:t><w:br w:type="page"/><w:cr/><w:t>f</w:t></w:r>'
    )
    assert nodes(body) == [
        text("a"),
        {"type": "hardBreak"},
        text("b c\u2011de"),
        {"type": "hardBreak"},
        {"type": "hardBreak"},
        text("f"),
    ]


def test_space_and_breaks_at_the_ends_go() -> None:
    body = par("<w:r><w:tab/><w:t> a b </w:t><w:br/></w:r>")
    assert nodes(body) == [text("a b")]


def test_words_inside_any_wrapping_are_kept() -> None:
    inside = "".join(f"<w:{name}>{run(name + ' ')}</w:{name}>" for name in ("smartTag", "new"))
    inside += f"<w:sdt><w:sdtPr/><w:sdtContent>{run('sdt')}</w:sdtContent></w:sdt>"
    assert nodes(par(inside)) == [text("smartTag new sdt")]


def test_only_one_of_two_alternatives_is_read() -> None:
    body = par(
        "<w:r><mc:AlternateContent><mc:Choice><w:t>new</w:t></mc:Choice>"
        "<mc:Fallback><w:t>old</w:t></mc:Fallback></mc:AlternateContent></w:r>"
    )
    assert nodes(body) == [text("new")]


def test_words_that_were_added_and_deleted_again_are_reported_and_not_kept() -> None:
    body = par(ins(gone("old ")) + run("new") + ins(f"<w:moveFrom>{run('moved')}</w:moveFrom>"))
    assert nodes(body) == [text("new")]
    assert [(f.what.kind, f.what.words) for f in found(body)] == [
        ("deleted", "old"),
        ("deleted", "moved"),
    ]


def test_looks_that_a_text_cannot_have_are_reported_once_for_each_stretch() -> None:
    body = par(
        run("under", '<w:u w:val="single"/>')
        + run("lined", '<w:u w:val="single"/>')
        + run(" plain ", '<w:u w:val="none"/>')
        + run("struck", "<w:strike/>")
        + run("2", '<w:vertAlign w:val="superscript"/>')
        + run("25")
        + run("th", '<w:vertAlign w:val="superscript"/>')
    )
    assert nodes(body) == [text("underlined plain struck225th")]
    assert [(f.offset, f.what.kind, f.what.words) for f in found(body)] == [
        (0, "underline", "underlined"),
        (17, "strike", "struck"),
        (23, "raised", "2"),
    ]


def test_hidden_words_are_reported_and_not_kept() -> None:
    body = par(run("shown") + run("hidden", "<w:vanish/>"))
    assert nodes(body) == [text("shown")]
    assert [(f.what.kind, f.what.words) for f in found(body)] == [("hidden", "hidden")]


def test_a_symbol_and_an_equation_are_reported() -> None:
    body = par(
        '<w:r><w:sym w:font="Wingdings" w:char="F04A"/></w:r>'
        "<m:oMath><m:r><m:t>x+1</m:t></m:r></m:oMath>"
    )
    assert nodes(body) == [text("\u25a1x+1")]
    assert [f.what.kind for f in found(body)] == ["symbol", "equation"]


def test_a_comment_is_reported_with_its_words() -> None:
    comments = f'<w:comment w:id="4">{par("Is this so?")}</w:comment>'
    more: dict[str, Any] = {
        "parts": {"word/comments.xml": part("comments", comments)},
        "links": {"rC": ("comments", "comments.xml")},
    }
    body = par(run("Words") + '<w:r><w:commentReference w:id="4"/></w:r>')
    assert [(f.offset, f.what.kind, f.what.words) for f in found(body, **more)] == [
        (5, "comment", "Is this so?")
    ]


# --- footnotes


def test_a_footnote_keeps_its_words_as_typed() -> None:
    note = par("<w:r><w:footnoteRef/></w:r>" + run(" Roe, ") + run("Title", "<w:i/>") + run(", 4."))
    [before, footnote, after] = nodes(par(run("a") + note_ref(1) + run("b")), note)
    assert (before, after) == (text("a"), text("b"))
    assert footnote["type"] == "footnote"
    assert footnote["attrs"]["unsure"] is True
    assert len(footnote["attrs"]["id"]) == 12
    assert footnote["attrs"]["parts"] == [
        {"type": "words", "content": [text("Roe, "), text("Title", ITALIC), text(", 4.")]}
    ]


def test_the_paragraphs_of_a_note_are_joined_and_nothing_in_it_is_a_break() -> None:
    note = par("One") + par() + par("<w:r><w:t>two</w:t><w:br/><w:t>three</w:t></w:r>")
    [_, footnote] = nodes(par(run("a") + note_ref(1)), note)
    assert footnote["attrs"]["parts"][0]["content"] == [text("One two three")]


@pytest.mark.parametrize("words", ["Verify", "##Cite##", "(verify)", "Find/Verify"])
def test_a_note_that_only_reminds_becomes_source_needed(words: str) -> None:
    [_, needed] = nodes(par(run("a") + note_ref(1)), par(words))
    assert needed["type"] == "sourceNeeded"
    assert needed["attrs"]["note"] == words.strip("#()")


def test_an_empty_note_becomes_source_needed() -> None:
    [_, needed] = nodes(par(run("a") + note_ref(1)), par())
    assert (needed["type"], needed["attrs"]["note"]) == ("sourceNeeded", "")


def test_an_endnote_is_a_footnote() -> None:
    endnotes = f'<w:endnote w:id="1">{par("At the end")}</w:endnote>'
    [_, footnote] = nodes(
        par(run("a") + note_ref(1, "endnote")),
        par("At the foot"),
        parts={"word/endnotes.xml": part("endnotes", endnotes)},
        links={"rE": ("endnotes", "endnotes.xml")},
    )
    assert footnote["attrs"]["parts"][0]["content"] == [text("At the end")]


def test_a_note_that_is_not_there_is_reported() -> None:
    body = par(run("a") + note_ref(9))
    assert nodes(body) == [text("a")]
    assert [f.what.kind for f in found(body)] == ["note_missing"]


def test_what_stands_in_a_note_is_found_with_its_id() -> None:
    note = par(run(" See ") + index("Roe, Jane") + run("page ") + field(" PAGEREF here \\h ", "43"))
    body = par(run("a") + note_ref(1))
    [line] = lines(body, note)
    note_id = settle(line.atoms)[0][1]["attrs"]["id"]
    assert [(f.note, f.offset, type(f.what).__name__) for f in places(line)] == [
        (note_id, 4, "Indexing"),
        (note_id, 9, "Linking"),
    ]


# --- fields


def test_the_result_of_a_field_is_words() -> None:
    body = par(run("On ") + field(' SAVEDATE \\@ "yyyy" ', "2015") + run("."))
    assert nodes(body) == [text("On 2015.")]


def test_the_short_form_of_a_field() -> None:
    body = par(f'<w:fldSimple w:instr=" PAGEREF here ">{run("43")}</w:fldSimple>')
    assert nodes(body) == [text("43")]
    assert [f.what.target for f in found(body)] == ["here"]


def test_an_index_mark_and_its_subheading() -> None:
    split = (
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> XE "</w:instrText></w:r>'
        "<w:r><w:instrText>Roe, Jane:early years</w:instrText></w:r>"
        '<w:r><w:instrText>" \\b </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>'
    )
    [mark] = found(par(run("Jane") + split + run(" spoke")))
    assert (mark.offset, mark.what.entry, mark.what.sub) == (4, "Roe, Jane", "early years")


def test_an_index_mark_that_sends_the_reader_elsewhere() -> None:
    [mark] = found(par(run("a") + field(' XE "J.R." \\t "See Roe, Jane" ')))
    assert (mark.what.entry, mark.what.see) == ("J.R.", "Roe, Jane")
    [mark] = found(par(run("a") + index("Time 9\\:30")))
    assert (mark.what.entry, mark.what.sub) == ("Time 9:30", "")


def test_a_reference_is_words_that_lead_somewhere() -> None:
    [link] = found(par(run("See ") + field(" REF there \\h ", "Figure 1") + run(".")))
    assert (link.offset, link.what.kind, link.what.target) == (4, "passage", "there")
    assert link.what.shown == "Figure 1"


def test_a_reference_that_shows_nothing_is_no_link() -> None:
    assert found(par(run("a") + field(" REF there \\h "))) == []


def test_web_links_in_both_forms() -> None:
    web = {"rW": ("hyperlink", "https://example.org/a")}
    body = par(
        f'<w:hyperlink r:id="rW">{run("one", "<w:u/>")}</w:hyperlink>'
        + field(' HYPERLINK "https://example.org/b" ', "two")
        + f'<w:hyperlink w:anchor="here">{run("three")}</w:hyperlink>'
    )
    assert [(f.what.kind, f.what.address or f.what.target) for f in found(body, links=web)] == [
        ("web", "https://example.org/a"),
        ("web", "https://example.org/b"),
        ("passage", "here"),
    ]


def test_a_reference_over_two_paragraphs_is_marked_in_both() -> None:
    begin, end = field(" REF there ", run("one") + "@").split("@")
    first, second = lines(par(begin) + par(run("two") + end + run("three")))
    assert places(first)[0].what.shown == "one"
    assert places(second)[0].what.shown == "two"
    assert plain(second.atoms) == "twothree"


def test_contents_and_index_are_kept_apart_from_the_words() -> None:
    begin, end = field(' TOC \\o "1-3" ', run("One") + "@").split("@")
    body = par(begin) + par(run("Two") + index("no")) + par(end + run("After"))
    first, second, third = lines(body)
    assert [plain(line.atoms) for line in (first, second, third)] == ["", "", "After"]
    assert (first.made, first.made_words, second.made_words) == ("contents", "One", "Two")
    assert third.made is None
    [made] = lines(par(field(" INDEX \\c 2 ", "Roe, 4")))
    assert (made.made, made.made_words) == ("index", "Roe, 4")


def test_a_contents_block_is_kept_apart_even_without_a_field() -> None:
    body = (
        '<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/>'
        f"</w:docPartObj></w:sdtPr><w:sdtContent>{par('Contents')}</w:sdtContent></w:sdt>"
    )
    [line] = lines(body)
    assert (line.made, line.made_words, line.atoms) == ("contents", "Contents", [])


def test_a_field_that_never_ends_hides_nothing() -> None:
    begin = field(" TOC ", "One").replace('<w:r><w:fldChar w:fldCharType="end"/></w:r>', "")
    first, second = lines(par(begin) + par("Two"))
    assert (plain(first.atoms), plain(second.atoms)) == ("One", "Two")


# --- other things


def test_bookmarks_are_places() -> None:
    [here] = found(par(run("ab") + bookmark("here") + run("c")))
    assert (here.offset, here.what.name) == (2, "here")


def test_a_bookmark_between_paragraphs_belongs_to_the_next() -> None:
    first, second = lines(par("a") + bookmark("here") + par("b"))
    assert places(first) == []
    assert places(second)[0].what.name == "here"


def test_a_picture_with_its_size_and_crop() -> None:
    crop = '<a:srcRect l="10000" b="25000"/>'
    [image] = found(par(run("a") + picture(description="A barn", crop=crop)))
    assert isinstance(image.what, Picturing)
    shown = image.what.picture
    assert (image.offset, shown.data, shown.content_type) == (1, png(), "image/png")
    assert (shown.width, shown.height, shown.description) == (144, 72, "A barn")
    assert shown.crop == (0.1, 0, 0, 0.25)


def test_a_description_that_is_only_a_path_is_kept_apart() -> None:
    for path in ("C:\\Photos\\Barn 1.JPG", "/home/me/barn.png", "DSC_0003.jpg"):
        [image] = found(par(picture(description=path)))
        assert (image.what.picture.description, image.what.picture.original) == ("", path)


def test_a_picture_in_the_old_form() -> None:
    old = (
        '<w:r><w:pict><v:shape style="width:1in;height:36.5pt" alt="A barn">'
        '<v:imagedata r:id="rPic"/></v:shape></w:pict></w:r>'
    )
    [image] = found(par(old))
    shown = image.what.picture
    assert (shown.width, shown.height, shown.description) == (72, 36.5, "A barn")


def test_a_picture_that_is_not_in_the_file_is_reported() -> None:
    links = {"rFar": ("image", "https://example.org/a.png"), "rGone": ("image", "media/no.png")}
    body = par(picture("rFar") + picture("rGone") + picture("rNowhere"))
    assert [f.what.kind for f in found(body, links=links)] == ["picture_missing"] * 3


def test_a_diagram_is_reported_with_its_words() -> None:
    diagram = (
        "<w:r><w:drawing><wp:inline><a:graphic><a:graphicData>"
        '<dgm:relIds r:dm="rD"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>'
    )
    data = part(
        "data", "<a:p><a:r><a:t>Elders</a:t></a:r></a:p><a:p><a:r><a:t>Staff</a:t></a:r></a:p>"
    )
    more: dict[str, Any] = {
        "parts": {"word/diagrams/data1.xml": data},
        "links": {"rD": ("diagramData", "diagrams/data1.xml")},
    }
    [drawing] = found(par(diagram), **more)
    assert (drawing.what.kind, drawing.what.words) == ("drawing", "Elders\nStaff")


def test_a_text_box_follows_its_paragraph() -> None:
    box = (
        "<w:r><mc:AlternateContent><mc:Choice><w:drawing><wps:txbx><w:txbxContent>"
        f"{par('In the box')}</w:txbxContent></wps:txbx></w:drawing></mc:Choice><mc:Fallback>"
        f"<w:pict><w:txbxContent>{par('In the box')}</w:txbxContent></w:pict></mc:Fallback>"
        "</mc:AlternateContent></w:r>"
    )
    first, second, third = lines(par(box + run("One")) + par("Two"))
    assert [plain(line.atoms) for line in (first, second, third)] == ["One", "In the box", "Two"]
    assert [f.what.kind for f in places(second)] == ["text_box"]


def test_a_table_becomes_paragraphs_and_is_reported() -> None:
    rows = (("Year", "Members"), ("1980", "40"))
    body = "".join(
        "<w:tr>" + "".join(f"<w:tc>{par(cell)}</w:tc>" for cell in row) + "</w:tr>" for row in rows
    )
    table = lines(f"<w:tbl>{body}</w:tbl>")
    assert [plain(line.atoms) for line in table] == ["Year", "Members", "1980", "40"]
    [found_here] = [each.what for line in table for each in places(line)]
    assert (found_here.kind, found_here.words) == ("table", "Year | Members\n1980 | 40")


def test_a_list_and_a_heading_know_what_they_are() -> None:
    numbered = '<w:numPr><w:ilvl w:val="1"/><w:numId w:val="3"/></w:numPr>'
    item, title, plain_title, level = lines(
        par("a", "", numbered)
        + par("b", "Heading1")
        + par("c", "PlainTitle")
        + par("d", "", '<w:outlineLvl w:val="2"/>')
    )
    assert (item.list_id, item.list_level, item.form) == ("3", 1, "decimal")
    assert (title.level, title.form) == (0, "decimal")
    assert (plain_title.level, plain_title.form) == (0, None)
    assert (level.level, level.form) == (2, None)


HIDDEN = "<w:rPr><w:vanish/></w:rPr>"


def test_what_is_not_words_is_kept_from_a_hidden_run() -> None:
    hidden = (index("Barns") + note_ref(1)).replace("<w:r>", f"<w:r>{HIDDEN}")
    body = par(run("a") + hidden + run("b"))
    assert [node["type"] for node in nodes(body, par("Roe"))] == ["text", "footnote", "text"]
    assert [each.what.entry for each in found(body, par("Roe"))] == ["Barns"]


def test_a_field_that_is_partly_hidden_does_not_end_the_one_around_it() -> None:
    inner = field(" PAGE ", "x").replace("<w:r>", f"<w:r>{HIDDEN}", 1)
    body = par(field(' HYPERLINK "https://example.org" ', run("aa") + inner + run("bb")))
    [link] = found(body)
    assert link.what.shown == "aaxbb"


def test_words_that_a_paragraph_style_hides_are_reported() -> None:
    style = (
        '<w:style w:type="paragraph" w:styleId="Ghost"><w:name w:val="Ghost"/>'
        "<w:rPr><w:vanish/></w:rPr></w:style>"
    )
    body = par(run("gone") + run("here", '<w:vanish w:val="0"/>'), "Ghost")
    more: dict[str, Any] = {"parts": {"word/styles.xml": part("styles", style)}}
    assert nodes(body, **more) == [text("here")]
    assert [(each.what.kind, each.what.words) for each in found(body, **more)] == [
        ("hidden", "gone")
    ]


def test_two_looks_of_the_same_words_are_both_reported() -> None:
    body = par(run("a", '<w:u w:val="single"/><w:highlight w:val="yellow"/>'))
    assert sorted(each.what.kind for each in found(body)) == ["highlight", "underline"]


@pytest.mark.parametrize(
    "box",
    [
        "<w:drawing><wps:txbx><w:txbxContent>{}</w:txbxContent></wps:txbx></w:drawing>",
        "<w:pict><v:shape><w:txbxContent>{}</w:txbxContent></v:shape></w:pict>",
    ],
)
def test_a_picture_in_a_text_box_comes_once(box: str) -> None:
    old = '<w:r><w:pict><v:rect><v:imagedata r:id="rPic"/></v:rect></w:pict></w:r>'
    body = par(run("a") + f"<w:r>{box.format(par(picture() + old))}</w:r>")
    shown = [each.what for line in lines(body) for each in places(line)]
    assert len([what for what in shown if isinstance(what, Picturing)]) == 2


def test_word_art_and_symbols_say_what_they_were() -> None:
    art = '<w:r><w:pict><v:shape><v:textpath string="Grand Opening"/></v:shape></w:pict></w:r>'
    symbol = '<w:r><w:sym w:font="Wingdings" w:char="F04A"/></w:r>'
    assert [each.what.words for each in found(par(art + symbol))] == [
        "Grand Opening",
        "Wingdings F04A",
    ]


def test_see_is_only_taken_off_the_front() -> None:
    [mark] = found(par(field(' XE "TVA" \\t "See Tennessee Valley" ')))
    assert mark.what.see == "Tennessee Valley"


def test_an_index_mark_without_quotation_marks() -> None:
    assert [each.what.entry for each in found(par(field(" XE Maple ")))] == ["Maple"]


def test_the_place_within_a_web_page_is_kept() -> None:
    web = {"rW": ("hyperlink", "https://example.org/a")}
    body = par(
        f'<w:hyperlink r:id="rW" w:anchor="one">{run("one")}</w:hyperlink>'
        + field(' HYPERLINK "https://example.org/b" \\l "two" ', "two")
        + field(' HYPERLINK \\l "three" ', "three")
    )
    assert [each.what.address or each.what.target for each in found(body, links=web)] == [
        "https://example.org/a#one",
        "https://example.org/b#two",
        "three",
    ]


def test_a_note_used_twice_is_read_once() -> None:
    body = par(run("a") + note_ref(1) + run("b") + note_ref(1))
    kinds = [node["type"] for node in nodes(body, par("Roe"))]
    assert kinds == ["text", "footnote", "text"]
    assert [each.what.kind for each in found(body, par("Roe"))] == ["note_repeated"]


def test_notes_that_nothing_refers_to_are_handed_over() -> None:
    notes = {1: par("Roe"), 2: par("Doe"), 3: par(), 4: par("Used")}
    result = read_lines(
        Package(word_file(par(run("a") + ins(gone(note_ref(1))) + note_ref(4)), notes))
    )
    assert result.unused_notes == ["Roe", "Doe"]


def test_too_many_words_are_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(inline, "MAX_CHARACTERS", 10)
    with pytest.raises(WordError) as caught:
        lines(par("a" * 11))
    assert caught.value.code == "too_big"


def test_a_file_without_a_body_is_not_a_word_file() -> None:
    with pytest.raises(WordError) as caught:
        lines("", parts={"word/document.xml": part("workbook", "")})
    assert caught.value.code == "not_word"


# --- found on the pull request


def test_a_row_that_was_added_and_deleted_is_reported_and_not_brought_along() -> None:
    def row(words: str, properties: str = "") -> str:
        return f"<w:tr>{properties}<w:tc>{par(words)}</w:tc><w:tc>{par('9')}</w:tc></w:tr>"

    deleted = "<w:trPr><w:ins w:id='1'/><w:del w:id='1'/></w:trPr>"
    result = lines(f"<w:tbl>{row('Old', deleted)}{row('New')}</w:tbl>" + par("After"))
    assert [plain(line.atoms) for line in result] == ["New", "9", "After"]
    said = [(each.what.kind, each.what.words) for each in places(result[0])]
    assert said == [("table", "New | 9"), ("deleted", "Old | 9")]


def test_an_empty_paragraph_that_was_added_has_no_number_and_a_deleted_one_keeps_it() -> None:
    numbered = '<w:numPr><w:numId w:val="3"/></w:numPr>'
    [added, *others] = lines(
        par("", "Heading1", numbered + ADDED_MARK)
        + par(gone("Old"), "Heading1", numbered + DELETED_MARK)
        + par("New", "", numbered + ADDED_MARK)
    )
    assert (added.form, added.level) == (None, None)
    assert [(line.form, line.level) for line in others] == [("decimal", 0), ("decimal", None)]


def test_a_chart_is_reported_with_its_names_and_not_its_numbers() -> None:
    chart = (
        '<w:r><w:drawing><wp:inline><a:graphic><a:graphicData><c:chart r:id="rC"/>'
        "</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>"
    )

    def series(name: str) -> str:
        return (
            f"<c:ser><c:tx>{name}</c:tx><c:cat><c:strRef><c:f>Sheet1!A2</c:f><c:strCache><c:pt>"
            "<c:v>Elders</c:v></c:pt></c:strCache></c:strRef></c:cat><c:val><c:numRef><c:numCache>"
            "<c:pt><c:v>12</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser>"
        )

    cached = "<c:strRef><c:strCache><c:pt><c:v>Members</c:v></c:pt></c:strCache></c:strRef>"
    data = part(
        "data",
        "<a:p><a:r><a:t>Growth</a:t></a:r></a:p>" + series(cached) + series("<c:v>Guests</c:v>"),
    )
    more: dict[str, Any] = {
        "parts": {"word/charts/chart1.xml": data},
        "links": {"rC": ("chart", "charts/chart1.xml")},
    }
    [drawing] = found(par(chart), **more)
    assert drawing.what.words == "Growth\nMembers\nElders\nGuests"
