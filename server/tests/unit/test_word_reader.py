"""A whole Word file turned into pieces."""

import random
import re
from collections.abc import Callable
from typing import Any

import pytest

from clcbook.word.inline import marks_in
from clcbook.word.model import Book, Doubt, Entry, IndexMark, Link, Picture, Piece, Spot
from clcbook.word.package import Package
from clcbook.word.reader import read
from tests.word_files import (
    NUMBERING,
    allowed,
    bookmark,
    field,
    index,
    item,
    note_ref,
    outline,
    par,
    part,
    picture,
    png,
    run,
    shape,
    word_file,
)

DELETED = '<w:trPr><w:del w:id="1"/></w:trPr>'
CHAPTER, TITLE, SECTION, SMALL = "Heading1", "PlainTitle", "SectionHead", "SmallHead"


def book(body: str, *notes: str, **more: Any) -> Book:
    result = read(word_file(body, dict(enumerate(notes, 1)), **more))
    for piece in result.pieces:
        allowed(piece.text)
    return result


def chapter(body: str, *notes: str, **more: Any) -> Piece:
    """The one chapter of a book that has nothing else."""
    [piece] = book(par("Title", CHAPTER) + body, *notes, **more).pieces
    return piece


def doubts(of: Book) -> list[tuple[str, str]]:
    return [(doubt.kind, doubt.words) for doubt in of.doubts]


def caption(words: str) -> str:
    """A caption as Word makes it, with a number that Word counts."""
    label = run("Figure ") + field(" STYLEREF 1 \\s ", "2") + "<w:r><w:noBreakHyphen/></w:r>"
    return par(label + field(" SEQ Figure \\* ARABIC \\s 1 ", "5") + run(words), "Caption")


# --- pieces


def test_numbered_headings_are_chapters_and_the_others_stand_around_them() -> None:
    body = "".join(
        par(title, style) + par("Words")
        for title, style in (
            ("Preface", TITLE),
            ("One", CHAPTER),
            ("Between", TITLE),
            ("Two", CHAPTER),
            ("Thanks", TITLE),
        )
    )
    assert outline(book(body)) == [
        ("front", "Preface"),
        ("body", "One"),
        ("body", "Between"),
        ("body", "Two"),
        ("back", "Thanks"),
    ]


def test_chapters_have_the_numbers_that_word_shows() -> None:
    titles = (("Preface", TITLE), ("One", CHAPTER), ("Between", TITLE), ("Two", CHAPTER))
    result = book("".join(par(title, style) for title, style in titles))
    assert [piece.number for piece in result.pieces] == [None, 1, None, 2]


def test_without_numbers_the_familiar_names_decide() -> None:
    names = ("Foreword", "The Start", "Notes on a Barn", "Appendix A: Names", "About the Author")
    body = "".join(par(name, TITLE) + par("Words") for name in names)
    assert [place for place, _ in outline(book(body))] == ["front", "body", "body", "back", "back"]


def test_a_familiar_name_among_the_chapters_is_a_chapter() -> None:
    names = ("One", "Preface", "Two", "Glossary", "Three")
    body = "".join(par(name, TITLE) + par("Words") for name in names)
    assert {place for place, _ in outline(book(body))} == {"body"}


def test_a_numbered_heading_without_words_is_a_chapter_to_name() -> None:
    result = book(par("", CHAPTER) + par("a") + par("", TITLE) + par("b"))
    assert outline(result) == [("body", "")]
    assert shape(result.pieces[0].text) == ["a", "b"]
    assert result.doubts == [Doubt("untitled", "", 0)]


def test_a_chapter_without_words_is_kept() -> None:
    result = book(par("One", CHAPTER) + par("Two", CHAPTER) + par("Words"))
    assert outline(result) == [("body", "One"), ("body", "Two")]
    assert result.pieces[0].text == {"type": "doc", "content": [{"type": "paragraph"}]}


def test_a_file_without_headings_is_one_chapter() -> None:
    result = book(par("a") + par("b"))
    assert outline(result) == [("body", "")]
    assert doubts(result) == [("no_headings", "")]


def test_an_empty_file_has_no_pieces() -> None:
    assert book("") == Book()
    assert book(par()) == Book()


def test_the_pages_before_the_first_chapter_are_split_at_their_own_headings() -> None:
    result = book(
        par("The Book")
        + par("Copyright")
        + par("Dedication", "FrontHead")
        + par("To you")
        + par("Thanks", "FrontHead")
        + par("To all")
        + par("One", CHAPTER)
        + par("Words")
    )
    assert outline(result) == [
        ("front", ""),
        ("front", "Dedication"),
        ("front", "Thanks"),
        ("body", "One"),
    ]
    assert shape(result.pieces[0].text) == ["The Book", "Copyright"]
    assert doubts(result) == [("untitled", "The Book")]


# --- titles


def test_a_title_is_plain_words() -> None:
    body = par(run("The ") + run("Big", "<w:i/>") + "<w:r><w:br/></w:r>" + run("Barn "), CHAPTER)
    assert book(body).pieces[0].title == "The Big Barn"


def test_a_note_in_a_title_goes_to_the_first_words() -> None:
    body = par(run("One") + note_ref(1), CHAPTER) + par("a") + par("b")
    result = book(body, par("Roe, 4"))
    assert result.pieces[0].title == "One"
    assert shape(result.pieces[0].text) == ["^a", "b"]
    assert doubts(result) == [("note_in_title", "Roe, 4")]


def test_a_sign_in_a_title_becomes_a_stop_at_the_first_words() -> None:
    result = book(par("One##", CHAPTER) + par("a"))
    assert result.pieces[0].title == "One"
    assert shape(result.pieces[0].text) == ["!a"]
    assert result.pieces[0].signs[0].at == Spot(0)
    result = book(par("One ##Maple##", CHAPTER))
    assert result.pieces[0].title == "One Maple"
    assert shape(result.pieces[0].text) == ["!"]


def test_a_title_that_is_too_long_is_also_the_first_paragraph() -> None:
    words = " ".join(["word"] * 100)
    result = book(par(words, CHAPTER) + par("a"))
    assert result.pieces[0].title == words[:300].strip()
    assert shape(result.pieces[0].text) == [words, "a"]
    assert doubts(result) == [("long_title", words[:300].strip())]


# --- what a text is made of


def test_sections_and_topics() -> None:
    styles = "SectionHead", "Heading2"
    body = par("A", styles[0]) + par("a") + par("Low", "", '<w:outlineLvl w:val="2"/>') + par("b")
    result = book(par("One", CHAPTER) + body)
    assert shape(result.pieces[0].text) == [("#", "A"), "a", ("##", "Low"), "b"]
    assert result.doubts == []


def test_at_one_outline_level_the_smaller_heading_is_a_topic_and_reported_once() -> None:
    result = book(
        par("One", CHAPTER)
        + par("A", SECTION)
        + par("B", SMALL)
        + par("C", SMALL)
        + par("D", SECTION)
    )
    assert shape(result.pieces[0].text) == [("#", "A"), ("##", "B"), ("##", "C"), ("#", "D")]
    assert doubts(result) == [("topics", "small head")]


def test_quotations() -> None:
    piece = chapter(
        par("a")
        + par("b", "Quote")
        + par()
        + par("c", "Indented")
        + par("d", "", '<w:ind w:left="720"/>')
        + par("e", "", '<w:ind w:firstLine="720"/>')
        + par("f", "", '<w:ind w:left="720" w:hanging="720"/>')
    )
    assert shape(piece.text) == ["a", ("blockquote", "b", "c", "d"), "e", "f"]


def test_lists_and_lists_in_them() -> None:
    piece = chapter(
        item("a")
        + item("b", level=1)
        + item("c", level=3)
        + item("d")
        + item("1", 3)
        + item("2", 3)
    )
    inner = ("bulletList", ("listItem", "b", ("bulletList", ("listItem", "c"))))
    assert shape(piece.text) == [
        ("bulletList", ("listItem", "a", inner), ("listItem", "d")),
        ("orderedList", ("listItem", "1"), ("listItem", "2")),
    ]


def test_a_list_that_begins_deep_and_one_that_is_too_deep() -> None:
    piece = chapter(item("a", level=2) + item("b"))
    assert shape(piece.text) == [
        ("bulletList", ("listItem", "a")),
        ("bulletList", ("listItem", "b")),
    ]
    chapter("".join(item("a", level=level) for level in range(9)))  # checked by allowed()


def test_a_numbered_list_that_goes_on_after_other_words_is_reported() -> None:
    result = book(par("One", CHAPTER) + item("a", 3) + par("x") + item("b", 3))
    assert result.doubts == [Doubt("list_restarts", "b", 0, Spot(2))]


def test_scene_breaks() -> None:
    piece = chapter(par("a") + par("~~") + par("b") + par("* * *") + par("c") + par("\u2014" * 3))
    assert shape(piece.text) == ["a", ("sceneBreak",), "b", ("sceneBreak",), "c", ("sceneBreak",)]


def test_a_sign_alone_is_a_stop_and_not_a_scene_break() -> None:
    piece = chapter(par("##") + par("--"))
    assert shape(piece.text) == ["!", "--"]


# --- signs and notes


def test_every_sign_is_listed_with_its_place() -> None:
    piece = chapter(par("a") + par("Opened in ## at") + par("##Add picture##"))
    marks = [
        node["attrs"]["id"]
        for block in piece.text["content"][1:]
        for node in block["content"]
        if node["type"] == "stop"
    ]
    assert [(sign.at, sign.was) for sign in piece.signs] == [
        (Spot(1, 10), "##"),
        (Spot(2, 0), "##Add picture##"),
    ]
    assert [sign.mark_id for sign in piece.signs] == marks


def test_a_sign_among_the_words_of_a_note_leaves_them_and_puts_a_stop_beside_it() -> None:
    piece = chapter(par(run("a") + note_ref(1) + run(" b")), par("Jane Roe, ##, 1:23"))
    assert shape(piece.text) == ["a^! b"]
    _, footnote, stop, _ = piece.text["content"][0]["content"]
    assert footnote["attrs"]["parts"][0]["content"][0]["text"] == "Jane Roe, ##, 1:23"
    assert stop["attrs"]["note"] == "Finish this footnote"
    assert [sign.was for sign in piece.signs] == ["##"]


# --- what stands beside the text


def test_index_marks_and_their_places() -> None:
    result = book(
        par(run("One") + index("Barns"), CHAPTER)
        + par("a")
        + par(run(" Jane") + index("Roe, Jane:birth") + run(" was") + note_ref(1)),
        par(run("See ") + index("Roe, Joe")),
    )
    [piece] = result.pieces
    note_id = piece.text["content"][1]["content"][-1]["attrs"]["id"]
    assert piece.index_marks == [
        IndexMark(Spot(-1, 3), "Barns"),
        IndexMark(Spot(1, 4), "Roe, Jane", "birth"),
        IndexMark(Spot(1, 3, note_id), "Roe, Joe"),
    ]


@pytest.mark.parametrize(
    ("code", "read"),
    [
        ('XE "Tom" \\t "See Avery"', IndexMark(Spot(0, 1), "Tom", see="Avery")),
        ('XE "Tom" \\t "See also Avery"', IndexMark(Spot(0, 1), "Tom", see="Avery", also=True)),
        ('XE "Tom" \\t "Avery"', IndexMark(Spot(0, 1), "Tom", see="Avery")),
        ('XE "Mill" \\r "_Index1"', IndexMark(Spot(0, 1), "Mill", is_passage=True)),
        ('XE "Mill" \\b \\r mill', IndexMark(Spot(0, 1), "Mill", is_passage=True)),
        # What is in quotation marks is no switch.
        ('XE "Tom" \\t "See \\r Avery"', IndexMark(Spot(0, 1), "Tom", see="r Avery")),
        ('XE "a \\r b"', IndexMark(Spot(0, 1), "a r b")),
    ],
)
def test_what_an_index_mark_says_besides_its_entry(code: str, read: IndexMark) -> None:
    piece = chapter(par(run("a") + field(f" {code} ")))
    assert piece.index_marks == [read]


def test_the_index_marks_alone() -> None:
    simple = '<w:fldSimple w:instr=" XE &quot;Mill&quot; \\r mill "/>'
    deleted = f'<w:del w:id="1">{index("Gone")}</w:del>'
    deleted += f'<w:moveFrom w:id="2">{index("Moved")}</w:moveFrom>'
    cut_off = '<w:r><w:fldChar w:fldCharType="begin"/></w:r>'
    box = f"<w:r><w:pict><w:txbxContent>{par(index('Box'))}</w:txbxContent></w:pict></w:r>"
    within = field(" TOC ", index("Within"))
    body = par(cut_off + run("a") + index("Barns:old") + simple + deleted + note_ref(1) + within)
    body += par(box + field(' XE "Tom" \\t "See also Avery" '))
    file = word_file(body, {1: par(index("Roe"))})
    found = [
        (one.mark.entry, one.mark.sub, one.mark.see, one.mark.also, one.mark.is_passage, one.where)
        for one in marks_in(Package(file))
    ]
    assert found == [
        ("Barns", "old", "", False, False, "text"),
        ("Mill", "", "", False, True, "text"),
        ("Within", "", "", False, False, "text"),
        ("Box", "", "", False, False, "box"),
        ("Tom", "", "Avery", True, False, "text"),
        ("Roe", "", "", False, False, "note"),
    ]


def test_links_know_where_they_lead() -> None:
    result = book(
        par("One", CHAPTER)
        + par(
            run("See page ") + field(" PAGEREF There ", "9") + run(" or ") + field(" REF no ", "x")
        )
        + par("Two", CHAPTER)
        + par(bookmark("there"))
        + par("Here", SECTION)
    )
    assert result.pieces[0].links == [
        Link(Spot(0, 9), "9", "page", piece=1, to=Spot(0)),
        Link(Spot(0, 14), "x", "passage"),
    ]
    assert result.doubts == [Doubt("link_broken", "x", 0, Spot(0, 14))]


def test_a_page_number_typed_by_hand_is_reported() -> None:
    result = book(
        par("One", CHAPTER) + par(run("a") + note_ref(1) + note_ref(2)),
        par("Read more on page 12."),
        par("Roe, page 7."),
    )
    assert doubts(result) == [("page_typed", "Read more on page 12")]


def test_doubts_know_their_place() -> None:
    result = book(par("One", CHAPTER) + par("a") + par(run("b ") + run("c", "<w:u/>")))
    assert result.doubts == [Doubt("underline", "c", 0, Spot(1, 2))]


# --- pictures


def test_a_picture_with_its_caption() -> None:
    result = book(par("One", CHAPTER) + par("a") + par(picture()) + caption(" - A barn") + par("b"))
    [piece] = result.pieces
    assert shape(piece.text) == ["a", "b"]
    [shown] = piece.pictures
    assert (shown.at, shown.alone, shown.data) == (Spot(1), True, png())
    assert shown.caption == [{"type": "text", "text": "A barn"}]
    assert result.doubts == []


def test_labels_of_captions_go_and_other_words_stay() -> None:
    for words, left in (
        ("Figure 3: The barn", "The barn"),
        ("Fig. 2.1 \u2013 The barn", "The barn"),
        ("Figures in a landscape", "Figures in a landscape"),
        ("1980 supper", "1980 supper"),
        ("Photo 1945, Main Street", "Photo 1945, Main Street"),
        ("Photo 4", ""),
        ("Photo 42nd Street", "Photo 42nd Street"),
        ("Photo 1950s supper", "Photo 1950s supper"),
        ("Figure 2-5th Street", "Figure 2-5th Street"),
        ("Figure 12.The barn", "The barn"),
    ):
        [shown] = chapter(par(picture()) + par(words, "Caption")).pictures
        assert "".join(node["text"] for node in shown.caption) == left


def test_a_caption_above_its_picture() -> None:
    [shown] = chapter(par("A barn", "Caption") + par(picture())).pictures
    assert shown.caption == [{"type": "text", "text": "A barn"}]


def test_a_picture_and_its_caption_in_one_paragraph() -> None:
    piece = chapter(par(picture() + run("A barn"), "Caption"))
    [shown] = piece.pictures
    assert (shown.alone, shown.caption) == (True, [{"type": "text", "text": "A barn"}])
    assert shape(piece.text) == [""]


def test_a_caption_for_several_pictures_goes_to_the_last_and_is_reported() -> None:
    result = book(par("One", CHAPTER) + par(picture() + picture()) + par("Barns", "Caption"))
    first, second = result.pieces[0].pictures
    assert (first.caption, len(second.caption)) == ([], 1)
    assert [doubt.kind for doubt in result.doubts] == ["shared_caption"]


def test_a_caption_without_a_picture_stays_in_the_text() -> None:
    result = book(par("One", CHAPTER) + par("a") + par("A barn", "Caption"))
    assert shape(result.pieces[0].text) == ["a", "A barn"]
    assert result.doubts == [Doubt("caption_alone", "A barn", 0, Spot(1))]


def test_a_picture_without_a_caption_is_reported() -> None:
    result = book(par("One", CHAPTER) + par(run("ab") + picture() + run("c")) + par("d"))
    [shown] = result.pieces[0].pictures
    assert (shown.at, shown.alone) == (Spot(0, 2), False)
    assert result.doubts == [Doubt("no_caption", "", 0, Spot(0, 2))]


def test_a_picture_in_a_title_stands_before_the_text() -> None:
    [shown] = book(par(run("One") + picture(), CHAPTER) + par("a")).pieces[0].pictures
    assert (shown.at, shown.alone) == (Spot(0), True)


def test_what_stands_in_a_caption_belongs_to_the_place_of_the_picture() -> None:
    piece = chapter(
        par(picture()) + par(run("A") + index("Barns") + note_ref(1), "Caption"), par("Roe")
    )
    assert piece.index_marks == [IndexMark(Spot(0), "Barns")]
    assert [node["type"] for node in piece.pictures[0].caption] == ["text", "footnote"]


def test_credits_go_to_their_pictures() -> None:
    def shot(name: str) -> str:
        return par(picture()) + par(bookmark(name)) + caption(f" - {name}")

    first = field(" REF one ", "Figure 1") + run(" \u2013 Jane Roe")
    both = field(" REF two ", run("Figure 2 - ") + "@")
    begin, end = both.split("@")
    result = book(
        par("One", CHAPTER)
        + "".join(map(shot, ("one", "two", "three")))
        + par("Pictures", TITLE)
        + par(first)
        + par(begin)
        + par(run("two") + end + field(" REF three ", "Figure 3") + run(" - Joe Roe"))
    )
    assert outline(result) == [("body", "One")]
    assert [shown.credit for shown in result.pieces[0].pictures] == ["Jane Roe", "", "Joe Roe"]
    [left] = result.left_out
    assert (left.kind, left.title) == ("credits", "Pictures")
    assert "Joe Roe" in left.words


def test_a_sentence_that_begins_with_a_reference_is_no_credit() -> None:
    result = book(
        par("One", CHAPTER)
        + par(picture())
        + par(run("A barn") + bookmark("one"), "Caption")
        + par("Two", CHAPTER)
        + par(field(" REF one ", "Figure 1") + run(" shows it."))
        + par("More")
    )
    assert shape(result.pieces[1].text) == ["Figure 1 shows it.", "More"]


# --- what the book makes for itself


def test_contents_and_index_are_left_out_with_their_words() -> None:
    result = book(
        par("Contents", "FrontHead")
        + par(field(" TOC ", "One 5"))
        + par("One", CHAPTER)
        + par("a")
        + par("Index", TITLE)
        + par(field(" INDEX ", "Roe, 4"))
    )
    assert outline(result) == [("body", "One")]
    assert [(left.kind, left.title, left.words) for left in result.left_out] == [
        ("contents", "Contents", "One 5"),
        ("index", "Index", "Roe, 4"),
    ]


def test_words_beside_the_contents_stay() -> None:
    result = book(
        par("Opening", "FrontHead")
        + par("Hello")
        + par(field(" TOC ", "One 5"))
        + par("One", CHAPTER)
    )
    assert outline(result) == [("front", "Opening"), ("body", "One")]
    assert result.left_out[0].title == ""
    assert shape(result.pieces[0].text) == ["Hello"]
    assert len(result.left_out) == 1


def test_the_bibliography_and_its_groups() -> None:
    result = book(
        par("One", CHAPTER)
        + par("a")
        + par("Selected Bibliography", TITLE)
        + par("Books")
        + par(run("Roe, Jane. ") + run("Barns", "<w:i/>"), "BibliographyText")
        + par("Letters")
        + par("Films")
        + par("Roe, Joe. Talk", "BibliographyText")
    )
    assert outline(result) == [("body", "One")]
    title = {"type": "text", "text": "Barns", "marks": [{"type": "italic"}]}
    assert result.bibliography == [
        Entry("Books", [{"type": "text", "text": "Roe, Jane. "}, title]),
        Entry("Films", [{"type": "text", "text": "Roe, Joe. Talk"}]),
    ]
    assert "Letters" in result.left_out[0].words


def test_a_bibliography_without_a_style_of_its_own() -> None:
    body = par("One", TITLE) + par("a") + par("Works Cited", TITLE) + par("Roe. Barns") + par("Doe")
    assert [entry.group for entry in book(body).bibliography] == ["", ""]


# --- the whole


def everything(of: Book) -> str:
    """All words of a book, wherever they went."""

    def words(value: object) -> str:
        if isinstance(value, str):
            return value + " "
        if isinstance(value, dict):
            return words(list(value.values()))
        if isinstance(value, list | tuple):
            return "".join(map(words, value))
        if isinstance(value, Book | Piece | Picture | Entry | Doubt) or hasattr(value, "words"):
            return words(list(vars(value).values()))
        return ""

    return words(of)


def test_no_word_is_lost_whatever_the_file_is_made_of() -> None:
    chance = random.Random(1972)
    count = 0

    def word() -> str:
        nonlocal count
        count += 1
        return f"w{count}w"

    notes: list[str] = []

    def noted() -> str:
        notes.append(par(word()))
        return run(word()) + note_ref(len(notes))

    def unused_note() -> str:
        notes.append(par(word()))
        return ""

    makers: list[Callable[[], str]] = [
        lambda: par(word(), CHAPTER),
        lambda: par(word(), TITLE),
        lambda: par("", CHAPTER),
        lambda: par(word(), SECTION),
        lambda: par(word(), SMALL),
        lambda: par(noted(), CHAPTER),
        lambda: par(noted()),
        lambda: par(f"{word()} ##{word()} {word()}## {word()}"),
        lambda: par(f"{word()} ##Add {word()}##, {word()}## and ##"),
        lambda: par(word(), "Caption"),
        lambda: par(picture()),
        lambda: par(picture() + run(word())),
        lambda: par(word(), "Quote"),
        lambda: item(word(), chance.choice((2, 3)), chance.randrange(9)),
        lambda: item("", chance.choice((2, 3)), chance.randrange(9)),
        lambda: par(word(), "ListText"),
        lambda: f"<w:tbl><w:tr>{DELETED}<w:tc>{par(word())}</w:tc></w:tr></w:tbl>",
        lambda: par(field(" TOC ", word()) + run(word())),
        lambda: par("Bibliography", TITLE) + par(word(), "BibliographyText") + par(word()),
        lambda: par(
            run(f"{word()} ") + f"<w:del>{run(word())}</w:del>" + run(word(), "<w:vanish/>")
        ),
        lambda: f"<w:tbl><w:tr><w:tc>{par(word())}</w:tc></w:tr></w:tbl>",
        lambda: gone(word()),
        lambda: par(field(" TOC ", word())),
        lambda: par(f"<w:r><w:pict><w:txbxContent>{par(word())}</w:txbxContent></w:pict></w:r>"),
        unused_note,
        lambda: par("~~"),
        lambda: par(),
    ]
    for _ in range(300):
        first = count + 1
        notes.clear()
        body = "".join(chance.choice(makers)() for _ in range(chance.randrange(1, 25)))
        found = set(re.findall(r"\bw\d+w\b", everything(book(body, *notes))))
        assert found == {f"w{number}w" for number in range(first, count + 1)}


# --- found in review


def gone(words: str) -> str:
    """A paragraph with only words that were added and deleted again."""
    return par(f"<w:ins><w:del>{run(words)}</w:del></w:ins>")


def test_what_stood_on_an_empty_line_is_reported_wherever_that_line_is() -> None:
    numbered = '<w:numPr><w:ilvl w:val="1"/><w:numId w:val="3"/></w:numPr>'
    for rest in (
        "",
        par(field(" TOC ", "One 5")),
        par("", SECTION, numbered),
        par("Index", TITLE) + gone("more") + par(field(" INDEX ", "Roe")),
    ):
        for before in ("", par("One", CHAPTER)):
            result = book(before + gone("words") + rest)
            assert ("deleted", "words") in doubts(result)
            assert ("more" in rest) == (("deleted", "more") in doubts(result))


def test_notes_that_are_used_nowhere_are_reported() -> None:
    result = book(par("One", CHAPTER), par("Roe"))
    assert result.doubts == [Doubt("note_unused", "Roe")]


def test_a_counted_label_in_the_middle_of_a_caption_stays() -> None:
    words = run("Smith House (Photo ") + field(" SEQ Photo ", "1") + run(")")
    [shown] = chapter(par(picture()) + par(words, "Caption")).pictures
    assert [node["text"] for node in shown.caption] == ["Smith House (Photo 1)"]


def test_a_credit_may_hold_a_link() -> None:
    web = {"rW": ("hyperlink", "https://example.org/a")}
    link = f'<w:hyperlink r:id="rW">{run("Site")}</w:hyperlink>'
    result = book(
        par("One", CHAPTER)
        + par(picture())
        + par(run("A barn") + bookmark("one"), "Caption")
        + par("Pictures", TITLE)
        + par(field(" REF one ", "Figure 1") + run(": From ") + link + run(" by Roe")),
        links=web,
    )
    assert result.pieces[0].pictures[0].credit == "From Site by Roe"
    assert result.doubts == []


def test_signs_that_a_caption_or_the_bibliography_cannot_hold_are_reported() -> None:
    result = book(
        par("One", CHAPTER)
        + par(picture())
        + par("A barn, 19##", "Caption")
        + par("Bibliography", TITLE)
        + par("Roe, ##", "BibliographyText")
    )
    assert sorted(doubts(result)) == [("sign", "A barn, 19##"), ("sign", "Roe, ##")]


def test_headers_and_footers_are_left_out_with_their_words() -> None:
    result = book(
        par("One", CHAPTER),
        parts={
            "word/header1.xml": part("hdr", par("Barns")),
            "word/footer1.xml": part("ftr", par(field(" PAGE ", "12"))),
        },
        links={"rH": ("header", "header1.xml"), "rF": ("footer", "footer1.xml")},
    )
    assert [(left.kind, left.words) for left in result.left_out] == [("headers", "Barns")]


def test_headings_without_any_style() -> None:
    body = "".join(
        par(str(level), "", f'<w:outlineLvl w:val="{level}"/>') for level in (0, 1, 2, 3)
    )
    result = book(body, parts={"word/styles.xml": part("styles", "")})
    assert shape(result.pieces[0].text) == [("#", "1"), ("##", "2"), ("##", "3")]


# --- found on the pull request


def test_a_short_chapter_that_begins_with_a_reference_is_no_credit() -> None:
    first = par("One", CHAPTER) + par(picture()) + par(run("A barn") + bookmark("one"), "Caption")
    said = par(field(" REF one ", "Figure 1") + run(" survived the flood."))
    for title, style in (("Two", CHAPTER), ("Pictures", CHAPTER), ("Conclusion", TITLE)):
        result = book(first + par(title, style) + said)
        assert [piece.title for piece in result.pieces] == ["One", title]
        assert shape(result.pieces[1].text) == ["Figure 1 survived the flood."]
        assert result.pieces[0].pictures[0].credit == ""


def test_chapters_begin_at_the_number_that_the_list_begins_at() -> None:
    def numbered(words: str, number: int) -> str:
        return par(words, CHAPTER, f'<w:numPr><w:numId w:val="{number}"/></w:numPr>')

    def begun(number: int, start: int) -> str:
        return (
            f'<w:num w:numId="{number}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0">'
            f'<w:startOverride w:val="{start}"/></w:lvlOverride></w:num>'
        )

    numbering = part("numbering", NUMBERING + begun(7, 7) + begun(8, 3))
    result = book(
        numbered("a", 7) + numbered("b", 7) + numbered("c", 1) + numbered("d", 8)
        + numbered("e", 8) + numbered("f", 7),
        parts={"word/numbering.xml": numbering},
    )  # fmt: skip
    assert [piece.number for piece in result.pieces] == [7, 8, 9, 3, 4, 5]


def test_a_list_may_have_its_own_start() -> None:
    numbering = part("numbering", NUMBERING.replace('<w:start w:val="1"/>', '<w:start w:val="4"/>'))
    result = book(par("a", CHAPTER) + par("b", CHAPTER), parts={"word/numbering.xml": numbering})
    assert [piece.number for piece in result.pieces] == [4, 5]


def test_an_item_may_have_more_than_one_paragraph() -> None:
    piece = chapter(
        item("a", 3) + par("more of a", "ListText") + item("b", 3) + par("x") + par("y", "ListText")
    )
    assert shape(piece.text) == [
        ("orderedList", ("listItem", "a", "more of a"), ("listItem", "b")),
        "x",
        "y",
    ]


def test_an_empty_item_keeps_its_place() -> None:
    piece = chapter(item("a", 3) + item("", 3) + item("c", 3) + item("d") + item(""))
    assert shape(piece.text) == [
        ("orderedList", ("listItem", "a"), ("listItem", ""), ("listItem", "c")),
        ("bulletList", ("listItem", "d"), ("listItem", "")),
    ]


def test_as_many_captions_as_pictures_go_to_them_in_order() -> None:
    result = book(
        par("One", CHAPTER)
        + par(picture() + picture())
        + par("Barn", "Caption")
        + par("Mill", "Caption")
        + par("a")
    )
    named = [shown.caption[0]["text"] for shown in result.pieces[0].pictures]
    assert (named, shape(result.pieces[0].text), result.doubts) == (["Barn", "Mill"], ["a"], [])


def test_a_shared_caption_and_then_one_above_its_picture() -> None:
    result = book(
        par("One", CHAPTER)
        + par(picture() + picture())
        + par("Barns", "Caption")
        + par("Mill", "Caption")
        + par(picture())
        + par("a")
    )
    named = ["".join(node["text"] for node in shown.caption) for shown in result.pieces[0].pictures]
    assert named == ["", "Barns", "Mill"]
    assert [doubt.kind for doubt in result.doubts] == ["shared_caption"]


def test_an_item_goes_on_as_far_in_as_its_own_words() -> None:
    def numbered(words: str, left: int) -> str:
        list_of_it = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="3"/></w:numPr>'
        return par(words, "", f'{list_of_it}<w:ind w:left="{left}" w:hanging="360"/>')

    piece = chapter(numbered("a", 1440) + numbered("b", 720) + par("more of b", "ListText"))
    assert shape(piece.text) == [("orderedList", ("listItem", "a"), ("listItem", "b", "more of b"))]
