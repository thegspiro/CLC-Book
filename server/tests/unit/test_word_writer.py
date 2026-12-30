"""Writing a book as a Word file. Most tests read back what was written."""

import io
import zipfile
from typing import Any
from xml.etree import ElementTree

import pytest

from clcbook.word.model import Book, IndexMark, IndexPassage, Picture, Piece, Spot
from clcbook.word.package import Package
from clcbook.word.reader import read
from clcbook.word.templates import Layout
from clcbook.word.writer import (
    Bibliography,
    Contents,
    Credits,
    Index,
    Item,
    PartTitle,
    write,
)
from clcbook.writing.document import Doc, Node
from tests.word_files import ADDED_WORDS, allowed, outline, png, shape

LAYOUT = Layout(width=432, height=648, inner=63, outer=54, top=54, bottom=60, mirrored=True)
BOLD, ITALIC = {"type": "bold"}, {"type": "italic"}
A, B, C = "a" * 12, "b" * 12, "c" * 12


def text(words: str, *marks: Node) -> Node:
    node: Node = {"type": "text", "text": words}
    return node | {"marks": list(marks)} if marks else node


def para(*content: Node | str) -> Node:
    nodes = [text(each) if isinstance(each, str) else each for each in content]
    return {"type": "paragraph", "content": nodes} if nodes else {"type": "paragraph"}


def heading(level: int, *content: Node | str) -> Node:
    attrs = {"level": level, "id": C, "status": "drafting", "note": "secret", "marks": []}
    return para(*content) | {"type": "heading", "attrs": attrs}


def items(kind: str, *content: list[Node]) -> Node:
    return {"type": kind, "content": [{"type": "listItem", "content": each} for each in content]}


def footnote(note_id: str, *content: Node | str) -> Node:
    parts = [{"type": "words", "content": para(*content)["content"]}]
    return {"type": "footnote", "attrs": {"id": note_id, "unsure": False, "parts": parts}}


def doc(*blocks: Node) -> Doc:
    return {"type": "doc", "content": list(blocks)}


def chapter(*blocks: Node, number: int = 1, **more: Any) -> Piece:
    return Piece("body", "One", doc(*blocks), number=number, **more)


def shot(at: Spot, alone: bool = True, **more: Any) -> Picture:
    return Picture(at, alone, png(), "image/png", 144, 72, **more)


def written(*of: Item, **more: Any) -> bytes:
    return write(list(of), layout=LAYOUT, **more)


def back(*of: Item, **more: Any) -> Book:
    result = read(io.BytesIO(written(*of, **more)))
    for piece in result.pieces:
        allowed(piece.text)
    return result


def xml(data: bytes, name: str = "word/document.xml") -> ElementTree.Element:
    root: ElementTree.Element = Package(io.BytesIO(data)).xml(name)
    return root


# --- words


def test_a_text_comes_back_as_it_was() -> None:
    blocks = (
        para("Plain ", text("bold", BOLD), text(" both", BOLD, ITALIC), text(" italic", ITALIC)),
        heading(1, "A section"),
        para("One", {"type": "hardBreak"}, "two"),
        heading(2, "A ", text("topic", ITALIC)),
        {"type": "blockquote", "content": [para("q1"), para("q2")]},
        {"type": "sceneBreak"},
        items(
            "bulletList",
            [para("a"), items("orderedList", [para("a1")], [para("a2")])],
            [para("b")],
        ),
        items("orderedList", [para("1")]),
        para("between"),
        items("orderedList", [para("2")]),
        para("End"),
    )
    [piece] = back(chapter(*blocks)).pieces
    assert shape(piece.text) == shape(doc(*blocks))
    assert piece.text["content"][0] == blocks[0]


def test_titles_and_numbers() -> None:
    result = back(
        Piece("front", "Preface", doc(para("a"))),
        chapter(para("b")),
        Piece("body", "", doc(para("c")), number=2),
        Piece("back", "Thanks", doc(para("d"))),
    )
    assert outline(result) == [
        ("front", "Preface"),
        ("body", "One"),
        ("body", ""),
        ("back", "Thanks"),
    ]


def test_a_chapter_keeps_its_number_when_it_is_written_alone() -> None:
    data = written(chapter(para("a"), number=7), chapter(para("b"), number=8), chapter(para("c")))
    lists = [found.get("w:val") for found in xml(data).iter("w:numId")]
    assert lists[0] == lists[1] != lists[2]
    starts = {
        number.get("w:numId"): [found.get("w:val") for found in number.iter("w:startOverride")]
        for number in xml(data, "word/numbering.xml").iter("w:num")
    }
    assert starts[lists[0]] == ["7"]
    assert starts[lists[2]] == ["1"]


def test_every_numbered_list_begins_at_one() -> None:
    lists = items("orderedList", [para("a")])
    data = written(chapter(lists, para("x"), lists))
    numbers = [found.get("w:val") for found in xml(data).iter("w:numId")][1:]
    assert len(set(numbers)) == 2


def test_a_numbered_list_inside_another_begins_at_one_on_its_own_level() -> None:
    inner = items("orderedList", [para("b")])
    data = written(chapter(items("orderedList", [para("a"), inner])))
    lists = [found.get("w:val") for found in xml(data).iter("w:numId")]
    starts = {
        number.get("w:numId"): [
            (level.get("w:ilvl"), start.get("w:val"))
            for level in number.iter("w:lvlOverride")
            for start in level.iter("w:startOverride")
        ]
        for number in xml(data, "word/numbering.xml").iter("w:num")
    }
    assert [starts[number] for number in lists[1:]] == [[("0", "1")], [("1", "1")]]


def test_a_second_paragraph_of_an_item_has_no_number() -> None:
    piece = chapter(items("bulletList", [para("a"), para("more")], [para("b")]))
    assert len(list(xml(written(piece)).iter("w:numPr"))) == 3  # the chapter and two items


def test_characters_that_xml_forbids_do_not_break_the_file() -> None:
    [piece] = back(chapter(para('a\x0bb\x00c\r\n\td <&> "e" \ufffe\U0001f600'))).pieces
    assert shape(piece.text) == ['a bc   d <&> "e" \U0001f600']


def test_private_marks_and_notes_are_not_written() -> None:
    private: Node = {"type": "comeBack", "attrs": {"id": A, "note": "secret"}}
    stop: Node = {"type": "stop", "attrs": {"id": B, "note": "secret"}}
    data = written(chapter(heading(1, "A"), para(text("Words", private), stop, " more")))
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        assert all(b"secret" not in archive.read(name) for name in archive.namelist())
    assert shape(read(io.BytesIO(data)).pieces[0].text) == [("#", "A"), "Words more"]


def test_tags_are_not_written_and_divide_nothing() -> None:
    def chapter_with(*marks: Node) -> bytes:
        note = footnote(B, text("A", *marks), text("very"))
        return written(chapter(heading(1, "A"), para(text("Thom", *marks), text("as"), note)))

    says = {"id": A, "subject_id": 3, "sub": "secret", "listed": True}
    parts = []
    for data in (chapter_with({"type": "tag", "attrs": says}), chapter_with()):
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            parts.append({name: archive.read(name) for name in archive.namelist()})
    assert parts[0] == parts[1]


def test_suggestions_are_not_written() -> None:
    def teh(id_: str) -> Node:
        attrs = {"id": id_, "by": "secret", "was": "teh", "words": [text("secret")]}
        return text("teh", {"type": "suggestion", "attrs": attrs})

    given = para("In ", teh(A), " mill", footnote(B, "By ", teh(C), " mill"))
    plain = para("In teh mill", footnote(B, "By teh mill"))
    assert written(chapter(given)) == written(chapter(plain))


def test_a_paragraph_that_was_only_a_stop_leaves_no_gap() -> None:
    stop: Node = {"type": "stop", "attrs": {"id": B, "note": "Add picture"}}
    data = written(chapter(para("a"), para(stop), para(), para("b")))
    styles = [found.get("w:val") for found in xml(data).iter("w:pStyle")]
    assert styles == ["Heading1", "BodyText", "BodyText"]  # and none for the two between
    assert list(xml(written(Piece("front", "", doc(para())))).iter("w:p"))


def test_the_pieces_are_not_changed() -> None:
    stop: Node = {"type": "stop", "attrs": {"id": B, "note": ""}}
    piece = chapter(para("a", stop))
    written(piece)
    assert piece.text == doc(para("a", stop))


# --- footnotes


def test_footnotes_are_real_ones_and_start_again_in_every_chapter() -> None:
    first = chapter(para("a", footnote(A, "Roe, ", text("Barns", ITALIC), ", 4."), " b"))
    second = chapter(para("c", footnote(B, "Doe.")), number=2)
    data = written(first, second)
    result = read(io.BytesIO(data))
    assert [shape(piece.text) for piece in result.pieces] == [["a^ b"], ["c^"]]
    note = result.pieces[0].text["content"][0]["content"][1]
    assert note["attrs"]["parts"] == [
        {"type": "words", "content": [text("Roe, "), text("Barns", ITALIC), text(", 4.")]}
    ]
    restarts = [found.get("w:val") for found in xml(data).iter("w:numRestart")]
    assert restarts == ["eachSect", "eachSect"]


def test_words_that_were_added_to_a_note_have_a_space_before_them() -> None:
    for first, other, space in ADDED_WORDS:
        note = footnote(A, first)
        note["attrs"]["parts"] = [
            {"type": "words", "content": [text(words)]} for words in (first, other)
        ]
        [piece] = back(chapter(para("a", note))).pieces
        [part] = piece.text["content"][0]["content"][1]["attrs"]["parts"]
        assert "".join(node["text"] for node in part["content"]) == f"{first}{space}{other}"


def test_a_citation_is_written_as_it_was_formatted_for_that_chapter() -> None:
    cited: Node = {
        "type": "footnote",
        "attrs": {
            "id": A,
            "unsure": False,
            "parts": [
                {"type": "source", "source_id": 3, "locator": None, "prefix": "", "suffix": ""}
            ],
        },
    }
    of = (chapter(para("a", cited)), chapter(para("b", cited), number=2))
    notes = {(0, A): [text("Jane Roe, "), text("Barns", ITALIC)], (1, A): [text("Roe")]}
    words = []
    for piece in back(*of, notes=notes).pieces:
        [part] = piece.text["content"][0]["content"][1]["attrs"]["parts"]
        words.append("".join(node["text"] for node in part["content"]))
    assert words == ["Jane Roe, Barns", "Roe"]
    with pytest.raises(ValueError, match=A):
        written(*of)


def test_source_needed_is_shown_or_not() -> None:
    needed: Node = {"type": "sourceNeeded", "attrs": {"id": A, "note": "secret"}}
    piece = chapter(para("Said", needed, "."))
    shown = back(piece, source_needed=True).pieces[0]
    assert shape(shown.text) == ["Said [source needed]."]
    assert shape(back(piece, source_needed=False).pieces[0].text) == ["Said."]


# --- pictures


def test_pictures_and_captions_come_back() -> None:
    crop = (0.1, 0.0, 0.25, 0.0)
    pictures = [
        shot(Spot(0), caption=[text("First")], description="A <barn>", crop=crop),
        shot(Spot(1, 2), alone=False, caption=[text("In words")]),
        shot(Spot(2), caption=[text("Last", ITALIC)]),
    ]
    [piece] = back(chapter(para("a"), para("bcde"), pictures=pictures)).pieces
    assert shape(piece.text) == ["a", "bcde"]
    assert [(shown.at, shown.alone, shown.caption) for shown in piece.pictures] == [
        (Spot(0), True, [text("First")]),
        (Spot(1, 2), False, [text("In words")]),
        (Spot(2), True, [text("Last", ITALIC)]),
    ]
    first = piece.pictures[0]
    assert (first.data, first.width, first.height, first.crop) == (png(), 144, 72, crop)
    assert first.description == "A <barn>"


def test_one_picture_used_twice_is_stored_once() -> None:
    data = written(chapter(para("a"), pictures=[shot(Spot(0)), shot(Spot(1))]))
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        assert [name for name in archive.namelist() if "media" in name] == ["word/media/image1.png"]


def test_a_picture_is_made_to_fit_the_page() -> None:
    big = Picture(Spot(0), True, png(), "image/png", 630, 315)
    tall = Picture(Spot(0), True, png(), "image/png", 100, 5340)
    unknown = Picture(Spot(0), True, png(), "image/png", 0, 0)
    [piece] = back(chapter(para("a"), pictures=[big, tall, unknown])).pieces
    first, second, third = piece.pictures
    assert (first.width, first.height) == (315, 157.5)
    assert second.height < 534 and round(second.width / second.height, 3) == round(100 / 5340, 3)
    assert third.width > 0 and third.height > 0


def test_the_path_of_a_picture_stays_private() -> None:
    data = written(chapter(para("a"), pictures=[shot(Spot(0), original="C:\\Secret\\a.jpg")]))
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        assert all(b"Secret" not in archive.read(name) for name in archive.namelist())


def test_a_picture_that_word_cannot_show_is_named() -> None:
    odd = Picture(Spot(0), True, b"?", "image/odd", 10, 10, "A barn", caption=[text("Barn")])
    [piece] = back(chapter(para("a"), pictures=[odd])).pieces
    assert shape(piece.text)[0] == "[Picture that Word cannot show: A barn]"
    assert "Barn" in shape(piece.text)


# --- the rest of a book


def test_the_index_marks_come_back_and_the_index_is_one_that_word_makes() -> None:
    marks = [
        IndexMark(Spot(-1, 1), "Barns"),
        IndexMark(Spot(0, 2), 'Roe: "Jane"', "birth"),
        IndexMark(Spot(0, 3, A), "Doe"),
        IndexMark(Spot(9, 9), "Late", see="Doe"),
    ]
    piece = chapter(para("abcd", footnote(A, "Doe.")), index_marks=marks)
    result = back(piece, Index("Index", [(1, "Barns"), (1, "Doe"), (2, "birth")]))
    [read_back] = result.pieces
    note_id = read_back.text["content"][0]["content"][1]["attrs"]["id"]
    assert read_back.index_marks == [
        IndexMark(Spot(-1, 1), "Barns"),
        IndexMark(Spot(0, 2), 'Roe: "Jane"', "birth"),
        IndexMark(Spot(0, 3, note_id), "Doe"),
        IndexMark(Spot(0, 4), "Late", see="Doe"),
    ]
    [left] = result.left_out
    assert (left.kind, left.title) == ("index", "Index")
    assert left.words.split("\n") == ["Barns", "Doe", "birth"]


def codes(data: bytes, name: str = "word/document.xml") -> list[str]:
    """What each field says."""
    return [
        "".join(code.text or "" for code in paragraph.iter("w:instrText")).strip()
        for paragraph in xml(data, name).iter("w:p")
    ]


def test_the_index_has_two_columns_and_word_makes_it_when_the_file_is_opened() -> None:
    data = written(chapter(para("a")), Index("Index", [(1, "Barns"), (2, "old")]))
    assert [code for code in codes(data) if code] == ['INDEX \\h " " \\c "2" \\k ", "']
    styles = [found.get("w:val") for found in xml(data).iter("w:pStyle")]
    assert styles[-2:] == ["Index1", "Index2"]
    assert [found.get("w:val") for found in xml(data, "word/settings.xml").iter("w:updateFields")]


def test_a_passage_has_a_bookmark_for_its_pages() -> None:
    marks = [
        IndexPassage(Spot(0, 1), "Barns", end=Spot(2, 2)),
        IndexPassage(Spot(0, 1), "Doe", "youth", end=Spot(1, 0)),
    ]
    pictures = [shot(Spot(0), caption=[text("First")])]
    piece = chapter(para("ab"), para("cd"), para("ef"), index_marks=marks, pictures=pictures)
    data = written(piece)
    said = "".join(codes(data))
    assert said == 'XE "Barns" \\r "_Index1"  XE "Doe:youth" \\r "_Index2"'
    # Each opens and closes once, and no picture has the same.
    starts = {
        one.get("w:id", ""): one.get("w:name", "") for one in xml(data).iter("w:bookmarkStart")
    }
    ends = [one.get("w:id", "") for one in xml(data).iter("w:bookmarkEnd")]
    assert sorted(starts) == sorted(ends) and len(set(starts.values())) == 4
    where = [
        "".join(
            {"w:t": each.text or "", "w:bookmarkStart": "[", "w:bookmarkEnd": "]"}.get(each.tag, "")
            for each in paragraph.iter()
        )
        for paragraph in xml(data).iter("w:p")
    ]
    assert where[-3:] == ["a[[b", "]cd", "ef]"]
    [read_back] = read(io.BytesIO(data)).pieces
    assert shape(read_back.text) == ["ab", "cd", "ef"]
    assert read_back.index_marks == [
        IndexMark(Spot(0, 1), "Barns", is_passage=True),
        IndexMark(Spot(0, 1), "Doe", "youth", is_passage=True),
    ]


def test_a_pointer_from_a_name_that_has_pages_says_see_also() -> None:
    marks = [
        IndexMark(Spot(0), "Hall", see="Avery"),
        IndexMark(Spot(0), "Tom", see="Avery"),
        IndexMark(Spot(0), "Hall", "early"),
    ]
    data = written(chapter(para("a"), index_marks=marks))
    [said] = [code for code in codes(data) if code]
    assert said == 'XE "Hall" \\t "see also Avery"  XE "Tom" \\t "see Avery"  XE "Hall:early"'
    # As Word has it, the words are slanted and the name is not.
    slanted = [run for run in xml(data).iter("w:r") if list(run.iter("w:i"))]
    assert [next(run.iter("w:instrText")).text for run in slanted] == ["see also", "see"]
    marks[0] = IndexMark(Spot(0), "Hall", see="Avery", also=True)
    assert back(chapter(para("a"), index_marks=marks)).pieces[0].index_marks == marks


def test_an_index_mark_in_a_text_without_words_goes_to_the_title() -> None:
    marks = [IndexMark(Spot(0), "Barns")]
    [piece] = back(chapter({"type": "sceneBreak"}, index_marks=marks)).pieces
    assert piece.index_marks == [IndexMark(Spot(-1, 3), "Barns")]


def test_the_contents_list_what_follows_until_word_adds_the_pages() -> None:
    data = written(
        Contents("Contents"),
        PartTitle("Part One"),
        chapter(heading(1, "A"), heading(2, "B"), para("a")),
        Piece("back", "Thanks", doc(para("a"))),
    )
    [left] = read(io.BytesIO(data)).left_out
    assert left.words.split("\n") == ["Contents", "Part One", "Chapter 1. One", "A", "B", "Thanks"]
    assert [found.get("w:val") for found in xml(data, "word/settings.xml").iter("w:updateFields")]


def test_a_file_without_contents_or_index_does_not_ask_to_be_updated() -> None:
    assert not list(xml(written(chapter(para("a"))), "word/settings.xml").iter("w:updateFields"))


def test_the_bibliography() -> None:
    entries = [[text("Doe. "), text("Barns", ITALIC)], [text("Roe.")]]
    result = back(chapter(para("a")), Bibliography("Bibliography", entries))
    assert [entry.content for entry in result.bibliography] == entries
    alone = back(Bibliography("Bibliography", entries))
    assert (alone.pieces, len(alone.bibliography)) == ([], 2)


def test_the_credits_come_back_to_their_pictures() -> None:
    pictures = [
        shot(Spot(0), caption=[text("First")], credit="Jane Roe"),
        shot(Spot(1), caption=[text("Second")]),
    ]
    result = back(chapter(para("a"), pictures=pictures), Credits("Pictures"))
    assert [shown.credit for shown in result.pieces[0].pictures] == ["Jane Roe", ""]
    assert result.left_out[0].words == "First \u2013 Jane Roe"


def test_a_credit_without_a_caption_names_the_picture_by_its_description() -> None:
    pictures = [shot(Spot(0), credit="Joe Doe", description="A barn"), shot(Spot(0), credit="Me")]
    result = back(chapter(para("a"), pictures=pictures), Credits("Pictures"))
    assert shape(result.pieces[1].text) == ["A barn \u2013 Joe Doe", "Picture \u2013 Me"]


def test_the_page_follows_the_layout() -> None:
    data = written(chapter(para("a")), title="Barns", author="Jane <Roe>")
    [size] = xml(data).iter("w:pgSz")
    assert (size.get("w:w"), size.get("w:h")) == ("8640", "12960")
    [margins] = xml(data).iter("w:pgMar")
    assert (margins.get("w:left"), margins.get("w:right")) == ("1260", "1080")
    assert list(xml(data, "word/settings.xml").iter("w:mirrorMargins"))
    fonts = next(xml(data, "word/styles.xml").iter("w:rFonts"))
    assert fonts.get("w:ascii") == LAYOUT.font
    core = zipfile.ZipFile(io.BytesIO(data)).read("docProps/core.xml").decode()
    assert "Barns" in core and "Jane &lt;Roe&gt;" in core


def test_the_same_book_gives_the_same_file() -> None:
    assert written(chapter(para("a"))) == written(chapter(para("a")))


def test_an_empty_book_is_a_file_that_opens() -> None:
    assert back() == Book()


# --- found in review


def test_every_piece_begins_on_a_new_page() -> None:
    root = xml(written(chapter(para("a")), chapter(para("b"), number=2)))
    assert [found.get("w:val") for found in root.iter("w:type")] == ["nextPage", "nextPage"]


def test_the_block_of_contents_ends_before_its_section_does() -> None:
    [block] = xml(written(Contents("Contents"), chapter(para("a")))).iter("w:sdt")
    assert not list(block.iter("w:sectPr"))


def test_the_credits_may_come_before_the_pictures() -> None:
    pictures = [shot(Spot(0), caption=[text("First")], credit="Jane Roe")]
    result = back(Credits("Pictures"), chapter(para("a"), pictures=pictures))
    assert [shown.credit for piece in result.pieces for shown in piece.pictures] == ["Jane Roe"]


def test_a_picture_fits_between_the_margins_of_its_paragraph() -> None:
    def width(block: Node) -> float:
        wide = Picture(Spot(0), False, png(), "image/png", 600, 300)
        [shown] = back(chapter(block, pictures=[wide])).pieces[0].pictures
        return shown.width

    assert width(para("a")) == LAYOUT.text_width - LAYOUT.first_line
    assert width({"type": "blockquote", "content": [para("a")]}) == LAYOUT.text_width - 72
    assert width(items("bulletList", [para("a")])) == LAYOUT.text_width - 36


def test_a_break_in_a_heading_divides_words_in_the_contents() -> None:
    title = heading(1, "One", {"type": "hardBreak"}, "two", footnote(A, "Roe"))
    [left] = back(Contents("Contents"), chapter(title)).left_out
    assert left.words.split("\n")[-1] == "One two"


def test_an_index_mark_in_a_footnote_that_is_gone_goes_to_the_end_of_its_paragraph() -> None:
    marks = [IndexMark(Spot(0, 0, A), "Gone"), IndexMark(Spot(-1, 0, A), "Also")]
    [piece] = back(chapter(para("ab"), index_marks=marks)).pieces
    assert piece.index_marks == [IndexMark(Spot(-1, 3), "Also"), IndexMark(Spot(0, 2), "Gone")]


def test_what_held_only_a_stop_leaves_no_gap_anywhere() -> None:
    stop: Node = {"type": "stop", "attrs": {"id": B, "note": ""}}
    quote = {"type": "blockquote", "content": [para("q"), para(stop), para("r")]}
    lists = items("bulletList", [para("a"), para(stop)], [para(stop)])
    data = written(chapter(quote, heading(1, stop), lists, para("z")))
    styles = [found.get("w:val") for found in xml(data).iter("w:pStyle")]
    # The empty item keeps its bullet, or the numbers of a list would change.
    assert styles == ["Heading1", "Quote", "Quote", "ListParagraph", "ListParagraph", "BodyText"]


def test_source_needed_after_a_space_has_one_space() -> None:
    needed: Node = {"type": "sourceNeeded", "attrs": {"id": A, "note": ""}}
    [piece] = back(chapter(para("Said ", needed, "."))).pieces
    assert shape(piece.text) == ["Said [source needed]."]


def test_signs_in_index_entries() -> None:
    marks = [
        IndexMark(Spot(0), "Roe; Jane: a\\b"),
        IndexMark(Spot(0), "x", see='a\\"b": 9'),
        IndexMark(Spot(0), "“The Lantern”", "in „Hall“", see="“Mill”"),
    ]
    assert back(chapter(para("a"), index_marks=marks)).pieces[0].index_marks == marks
    # Word may take a curly one for the end of the entry too.
    said = "".join(codes(written(chapter(para("a"), index_marks=marks))))
    assert "\\“The Lantern\\”:in \\„Hall\\“" in said and "\\“Mill\\”" in said


# --- found on the pull request


def test_each_caption_comes_back_to_its_own_picture() -> None:
    barn, mill = [text("Barn")], [text("Mill")]
    for captions in ([barn, mill], [barn, []], [[], mill], [barn, [], mill]):
        pictures = [shot(Spot(0, at), alone=False, caption=c) for at, c in enumerate(captions)]
        result = back(chapter(para("abcd"), para("e"), pictures=pictures))
        assert [shown.caption for shown in result.pieces[0].pictures] == captions
        assert shape(result.pieces[0].text) == ["abcd", "e"]


def test_the_caption_of_a_picture_that_word_cannot_show_goes_to_no_other() -> None:
    odd = shot(Spot(0, 1), alone=False, caption=[text("Barn")])
    odd.content_type = "image/x-odd"
    mill = shot(Spot(0, 2), alone=False, caption=[text("Mill")])
    [shown] = back(chapter(para("abc"), pictures=[odd, mill])).pieces[0].pictures
    assert shown.caption == [text("Mill")]


def test_a_caption_that_was_typed_again_in_word_still_finds_its_picture() -> None:
    file = written(chapter(para("a"), pictures=[shot(Spot(0), caption=[text("Barn")])]))
    changed = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(file)) as old, zipfile.ZipFile(changed, "w") as new:
        for name in old.namelist():
            new.writestr(name, old.read(name).replace(b'w:name="_Picture1"', b'w:name="other"'))
    [shown] = read(changed).pieces[0].pictures
    assert shown.caption == [text("Barn")]


def test_an_excerpt_comes_back_with_its_numbers() -> None:
    result = back(chapter(para("a"), number=7), chapter(para("b"), number=8), chapter(number=3))
    assert [piece.number for piece in result.pieces] == [7, 8, 3]


def test_all_of_an_item_comes_back_to_it() -> None:
    inner = items("orderedList", [para("b"), para("c")])
    first = items("orderedList", [para("a"), inner, para("d")], [para()], [para("e")])
    assert shape(back(chapter(first)).pieces[0].text) == shape(doc(first))


def test_the_credits_come_back_whatever_their_page_is_called() -> None:
    shown = shot(Spot(0), caption=[text("Barn")], credit="Jane Roe")
    result = back(chapter(para("a"), pictures=[shown]), Credits("With thanks"))
    assert outline(result) == [("body", "One")]
    assert result.pieces[0].pictures[0].credit == "Jane Roe"
