"""Changes that were tracked in Word, which come in as suggestions."""

import random
from collections.abc import Callable
from itertools import groupby
from typing import Any, Literal

import pytest

from clcbook.word import atoms as atoms_module
from clcbook.word.model import Book, Doubt, Entry, IndexMark, Piece
from clcbook.word.reader import read
from clcbook.writing.document import (
    Node,
    footnotes,
    notes,
    plain_text,
    suggestions,
    textblocks,
    without_suggestions,
)
from tests.word_files import (
    ADDED_MARK,
    DELETED_MARK,
    allowed,
    bookmark,
    decided,
    field,
    gone,
    index,
    ins,
    item,
    note_ref,
    outline,
    par,
    picture,
    run,
    shape,
    word_file,
)

CHAPTER, TITLE, SECTION = "Heading1", "PlainTitle", "SectionHead"
ITALIC = "<w:i/>"
BREAK = "<w:r><w:br/></w:r>"


def book(body: str, *notes: str, **more: Any) -> Book:
    result = read(word_file(body, dict(enumerate(notes, 1)), **more))
    for piece in result.pieces:
        allowed(piece.text)
    return result


def chapter(body: str, *notes: str, **more: Any) -> Piece:
    [piece] = book(par("Title", CHAPTER) + body, *notes, **more).pieces
    return piece


def doubts(of: Book) -> list[tuple[str, str]]:
    return [(doubt.kind, doubt.words) for doubt in of.doubts]


def on(node: Node) -> dict[str, Any] | None:
    return next((m["attrs"] for m in node.get("marks", []) if m["type"] == "suggestion"), None)


def lines(piece: Piece) -> list[list[Node]]:
    return [
        line.get("content", []) for block in piece.text["content"] for line in textblocks(block)
    ]


def changes(line: list[Node]) -> list[tuple[str, str]]:
    """What each suggestion in a line is for, and what it puts there."""
    found: dict[str, tuple[str, str]] = {}
    for node in line:
        if attrs := on(node):
            found[attrs["id"]] = attrs["was"], "".join(each["text"] for each in attrs["words"])
    return list(found.values())


def only(body: str, *notes: str) -> list[tuple[str, str]]:
    """The changes in a chapter of one paragraph, all of them live."""
    piece = chapter(body, *notes)
    [line] = lines(piece)
    assert suggestions(piece.text) == len(changes(line))
    return changes(line)


# --- all accepted, and all rejected


def after(line: list[Node], how: Literal["accepted", "rejected"]) -> list[Any]:
    """A line in short, with every suggestion decided: each letter with its looks, and signs."""
    result: list[Any] = []

    def put(nodes: list[Node]) -> None:
        for node in nodes:
            looks = [m["type"] for m in node.get("marks", []) if m["type"] in ("bold", "italic")]
            if node["type"] == "text":
                result.extend((char, *looks) for char in node["text"])
            elif node["type"] == "footnote":
                parts = [after(part["content"], how) for part in node["attrs"]["parts"]]
                result.append(("^", str(parts)))
            else:
                result.append((node["type"],))

    for _, same in groupby(line, key=lambda node: (on(node) or {}).get("id")):
        nodes = list(same)
        attrs = on(nodes[0])
        if attrs is None or how == "rejected":
            put(nodes)
            continue
        accept(nodes, attrs, put)
    return result


def accept(nodes: list[Node], attrs: Node, put: Callable[[list[Node]], None]) -> None:
    """Puts what stands there afterwards, by the rules of the browser: liveOf() and inCommon() in
    web/src/writing/suggestions/suggestion.ts."""

    def seen(node: Node) -> tuple[str, list[str]]:
        looks = [m["type"] for m in node.get("marks", []) if m["type"] in ("bold", "italic")]
        return node["text"], looks

    def split(given: list[Node]) -> list[Node]:
        return [
            node | {"text": char} if node["type"] == "text" else node
            for node in given
            for char in node.get("text", "^")
        ]

    items, new = split(nodes), split(attrs["words"])
    places = [at for at, node in enumerate(items) if node["type"] == "text"]
    old = [items[at] for at in places]
    is_ahead, is_behind = places[0] > 0, places[-1] < len(items) - 1

    def common(one: list[Node], other: list[Node]) -> int:
        same = [seen(a) == seen(b) for a, b in zip(one, other, strict=False)]
        return [*same, False].index(False)

    front_first = not (is_ahead and not is_behind)
    if front_first:
        front = common(old, new)
        most = min(len(old), len(new)) - front
        back = min(common(old[::-1], new[::-1]), most)
    else:
        back = common(old[::-1], new[::-1])
        front = min(common(old, new), min(len(old), len(new)) - back)
    going, coming = places[front : len(old) - back], new[front : len(new) - back]
    at = going[-1] + 1 if going else places[front] if front < len(places) else places[-1] + 1
    if front == 0 and is_ahead:
        at = 0
    elif back == 0 and is_behind:
        at = len(items)
    put([node for i, node in enumerate(items[:at]) if i not in going])
    put(coming)
    put([node for i, node in enumerate(items[at:], at) if i not in going])


def decided_book(of: Book, how: Literal["accepted", "rejected"]) -> list[Any]:
    """Titles and lines, without those that have nothing left in them."""
    return [
        (piece.title, [short for line in lines(piece) if (short := after(line, how))])
        for piece in of.pieces
    ]


def same_after(body: str, *notes: str) -> None:
    """Fails unless deciding here gives what Word gives."""
    result = book(body, *notes)
    said = dict(doubts(result))
    ways: list[Literal["accepted", "rejected"]] = []
    # What is said to have been left out, or to be as the file has it, cannot be accepted.
    if not said.keys() & {"change_beside", "paragraphs"}:
        ways.append("accepted")
    if "added" not in said:  # what is said to be in already cannot be rejected
        ways.append("rejected")
    for how in ways:
        there = book(decided(body, how), *(decided(note, how) for note in notes))
        assert decided_book(result, how) == decided_book(there, "rejected"), how
    for piece in result.pieces:
        found = {attrs["id"] for line in all_lines(piece) for n in line if (attrs := on(n))}
        assert suggestions(piece.text) == len(found)


def all_lines(piece: Piece) -> list[list[Node]]:
    """Those of the footnotes too, after the others."""
    inside = [
        part["content"]
        for note in notes(piece.text["content"])
        if note["type"] == "footnote"
        for part in note["attrs"]["parts"]
    ]
    return lines(piece) + inside


@pytest.mark.parametrize(
    "content",
    [
        run("the ") + gone("old") + ins("new") + run(" mill"),
        ins("Once ") + run("the mill"),
        run("the") + ins(" old") + run(" mill"),
        run("the mill") + ins(" burned"),
        run("the mill ") + ins("burned"),
        run("the mill") + gone(" burned"),
        run("the mill ") + gone("burned"),
        gone("the ") + run("mill"),
        gone("the") + run(" mill"),
        gone("the mill"),
        gone("the mill") + ins("a barn"),
        ins("a barn") + gone("the mill"),
        run("the ") + ins(run("very ", ITALIC)) + run("old"),
        run("the ") + gone("old") + ins(run("old", ITALIC)),
        run("the", ITALIC) + ins(" mill"),
        run("a") + ins("b") + run("c") + ins("d") + gone("e") + run("f"),
        ins("a") + run("b") + ins("c") + run("d"),
        ins("a") + run("b") + gone("c"),
        run("the") + ins(" old", "One") + ins(" red", "Two") + run(" mill"),
        run("the mill") + ins(" old") + note_ref(1) + run(" stood"),
        run("the mill") + note_ref(1) + ins(" old") + run(" stood"),
        run("the mill.") + note_ref(1) + ins(" It stood."),
        note_ref(1) + ins("It ") + note_ref(2) + run("stood"),
        run("the ") + gone("mill") + note_ref(1) + ins(" burned"),
        run("the ") + gone(run("mi") + bookmark("b") + run("ll")) + index("Mill") + ins("barn"),
        run(" the ") + ins(" ") + run(" mill ") + ins(" "),
        run("one") + BREAK + gone("two ") + run("three"),
        run("one") + ins(" ") + BREAK + run("two"),
    ],
)
def test_deciding_here_gives_what_word_gives(content: str) -> None:
    same_after(par("Title", CHAPTER) + par(content), par("Roe"), par("Doe"))


def test_the_same_whatever_the_changes_are() -> None:
    chance = random.Random(1961)

    def words() -> str:
        said = "".join(chance.choice("ab ") for _ in range(chance.randrange(1, 4)))
        return run(said, chance.choice(("", "", ITALIC, "<w:b/>")))

    def paragraph() -> str:
        makers: list[Callable[[], str]] = [
            words,
            lambda: ins(words()),
            lambda: gone(words()),
            lambda: bookmark("b"),
        ]
        return "".join(chance.choice(makers)() for _ in range(chance.randrange(1, 9)))

    for _ in range(300):
        body = par("Title", CHAPTER) + par(run("x") + note_ref(1) + run("y")) + par(paragraph())
        same_after(body, par(run("n") + paragraph()) + par(paragraph()))


def test_the_same_around_notes_and_nothing_left_out_unsaid() -> None:
    chance = random.Random(1912)
    compared = 0
    for _ in range(600):
        count = 0

        def note() -> str:
            nonlocal count
            count += 1
            return note_ref(count)

        def words(letters: str = "ab. ") -> str:
            said = "".join(chance.choice(letters) for _ in range(chance.randrange(1, 4)))
            return run(said, chance.choice(("", "", "", ITALIC)))

        makers: list[Callable[[], str]] = [
            *[note] * 3,
            *[lambda: ins(words("abcd. "))] * 3,
            words,
            lambda: gone(words()),
            lambda: BREAK,
        ]
        content = "".join(chance.choice(makers)() for _ in range(chance.randrange(2, 9)))
        body = par("Title", CHAPTER) + par(content)
        notes_there = [par(f"Roe, {n}.") for n in range(1, count + 1)]
        same_after(body, *notes_there)
        said = dict(doubts(book(body, *notes_there)))
        compared += not said.keys() & {"change_beside", "paragraphs"}
    assert compared > 300


def test_added_words_on_both_sides_of_a_note() -> None:
    def accepted(content: str) -> tuple[str, list[tuple[str, str]]]:
        result = book(par("One", CHAPTER) + par(content), par("Roe"), par("Doe"), par("Poe"))
        [line] = lines(result.pieces[0])
        short = "".join(each[0] for each in after(line, "accepted"))
        return short, [each for each in doubts(result) if each[0] != "note_unused"]

    first, second = note_ref(1), note_ref(2)
    fell = ("change_beside", "It fell.")
    for content, shown, said in (
        (run("It stood") + ins(" there.") + first + ins(" It fell."), "It stood there.^", [fell]),
        (
            run("the ") + gone("mill") + ins("barn.") + first + ins(" It fell."),
            "the barn.^",
            [fell],
        ),
        (
            run("It stood.") + first + ins(" It fell.") + second + ins(" So."),
            "It stood.^ It fell.^",
            [("change_beside", "So.")],
        ),
        # With a letter of its own after the note, nothing is left out.
        (
            run("It stood") + ins(" there.") + first + ins(" It fell.") + run(" So."),
            "It stood there.^ It fell. So.",
            [],
        ),
        (
            run("It stood") + ins(" there.") + first + ins(" It fell.") + second + run(" So."),
            "It stood there.^ It fell.^ So.",
            [],
        ),
        (
            ins("Once ") + first + ins("more ") + run("it stood"),
            "Once ^it stood",
            [("change_beside", "more")],
        ),
        (
            ins("Once ") + first + run("i") + ins("t stood"),
            "Once ^i",
            [("change_beside", "t stood")],
        ),
        (run("the ") + gone("mill") + first + ins("barn"), "the ^barn", []),
    ):
        assert accepted(content) == (shown, said)


def test_added_words_among_notes_only_keep_their_order() -> None:
    body = note_ref(1) + ins("a") + note_ref(2) + ins("b") + note_ref(3)
    result = book(par("One", CHAPTER) + par(body), par("Roe"), par("Doe"), par("Poe"))
    assert shape(result.pieces[0].text) == ["^a^b^"]
    assert doubts(result) == [("added", "a"), ("added", "b")]


def test_rejecting_all_is_the_text_as_it_was() -> None:
    body = par(run("the ") + gone("old") + ins("new") + run(" mill") + note_ref(1))
    note = par(run("Roe, ") + gone("45") + ins("46"))
    changed = chapter(body, note)
    as_it_was = chapter(decided(body, "rejected"), decided(note, "rejected"))
    assert [shape(each.text) for each in (changed, as_it_was)] == [["the old mill^"]] * 2
    [line], [line_before] = lines(changed), lines(as_it_was)
    assert without_suggestions(line)[0] == line_before[0]
    assert footnotes(changed.text)[0]["parts"] == footnotes(as_it_was.text)[0]["parts"]


# --- what a suggestion is


def test_words_for_others() -> None:
    piece = chapter(par(run("the ") + gone("old") + ins("new") + run(" mill")))
    [[_, node, _]] = lines(piece)
    attrs = on(node)
    assert attrs is not None
    assert (node["text"], attrs["by"], attrs["was"]) == ("old", "Editor", "old")
    assert attrs["words"] == [{"type": "text", "text": "new"}]


def test_added_words_stand_on_one_letter_that_stays() -> None:
    assert only(par(run("the") + ins(" old") + run(" mill"))) == [("e", "e old")]
    assert only(par(ins("Once ") + run("the mill"))) == [("t", "Once t")]
    assert only(par(run("the mill") + ins("."))) == [("l", "l.")]
    # That letter has one suggestion at most.
    assert only(par(ins("a") + run("b") + ins("c") + run("d"))) == [("b", "abc")]


def test_added_words_keep_their_looks_and_those_of_the_letter() -> None:
    piece = chapter(par(run("Barns", ITALIC) + ins(run(" ", "") + run("now", "<w:b/>"))))
    [[_, node]] = lines(piece)
    attrs = on(node)
    assert attrs is not None
    assert attrs["words"] == [
        {"type": "text", "text": "s", "marks": [{"type": "italic"}]},
        {"type": "text", "text": " "},
        {"type": "text", "text": "now", "marks": [{"type": "bold"}]},
    ]


def test_a_look_that_changed_is_a_change_and_the_same_again_is_none() -> None:
    assert only(par(gone("Barns") + ins(run("Barns", ITALIC)))) == [("Barns", "Barns")]
    assert only(par(gone("Barns") + ins("Barns") + run(" stood"))) == []
    formatted = "<w:rPrChange w:id='1' w:author='x'><w:rPr><w:i/></w:rPr></w:rPrChange>"
    assert only(par(run("Barns", formatted))) == []


def test_what_stands_between_does_not_divide_a_change_and_a_break_or_a_note_does() -> None:
    marked = gone("one") + bookmark("b") + index("One") + gone(" two") + ins("three")
    assert only(par(marked + run("."))) == [("one two", "three")]
    assert only(par(gone("one") + note_ref(1) + gone("two") + run(".")), par("Roe")) == [
        ("one", ""),
        ("two", ""),
    ]
    assert only(par(gone("one") + BREAK + gone("two") + run("."))) == [("one", ""), ("two", "")]


def test_added_words_after_a_note_at_the_end_have_the_note_with_them() -> None:
    body = run("It stood.") + note_ref(1)
    [line] = lines(chapter(par(body + ins(" It fell.")), par("Roe")))
    assert [on(node) is not None for node in line] == [False, True, True]
    [line] = lines(chapter(par(run("It stood") + ins(".") + note_ref(1)), par("Roe")))
    assert [on(node) is not None for node in line] == [False, True, False]


def test_who_suggested_it() -> None:
    body = gone("a", "Ann") + ins("b", "Joe") + run(" ") + ins("c", "") + run("d")
    long = gone("x", "y" * 300)
    [line] = lines(chapter(par(body + long)))
    said = {attrs["id"]: attrs["by"] for node in line if (attrs := on(node))}
    assert list(said.values()) == ["Ann", "", "y" * 100]


def test_added_and_deleted_again_is_in_neither() -> None:
    result = book(par("One", CHAPTER) + par(run("a ") + ins(run("b") + gone("never")) + run("c")))
    [line] = lines(result.pieces[0])
    assert changes(line) == [(" ", " b")]
    assert doubts(result) == [("deleted", "never")]
    result = book(par("One", CHAPTER) + par(run("a ") + gone(ins("never")) + run("c")))
    assert (shape(result.pieces[0].text), doubts(result)) == (["a c"], [("deleted", "never")])


def test_moved_words() -> None:
    marks = '<w:moveFromRangeStart w:id="1" w:name="m"/>', '<w:moveFromRangeEnd w:id="1"/>'
    away = f"{marks[0]}<w:moveFrom w:author='Ann'>{run('red ')}</w:moveFrom>{marks[1]}"
    there = f"<w:moveToRangeStart w:id='2'/><w:moveTo w:author='Ann'>{run('red ')}</w:moveTo>"
    assert only(par(run("the ") + away + run("old ") + there + run("mill"))) == [
        ("red ", ""),
        (" ", " red "),
    ]


def test_too_long_a_change(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(atoms_module, "SUGGESTED_LENGTH", 5)
    result = book(par("One", CHAPTER) + par(gone("old") + ins("newest") + run(" mill")))
    assert shape(result.pieces[0].text) == ["old mill"]
    assert (doubts(result), changes(lines(result.pieces[0])[0])) == (
        [("change_beside", "newest")],
        [],
    )
    result = book(par("One", CHAPTER) + par(run("a") + ins("12345") + run("b") + ins("6")))
    assert doubts(result) == [("change_beside", "12345")]


def test_too_long_a_deletion_says_how_it_begins(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(atoms_module, "SUGGESTED_LENGTH", 5)
    result = book(par("One", CHAPTER) + par(run("a ") + gone("long words " * 20) + run("b")))
    assert suggestions(result.pieces[0].text) == 0
    [(kind, words)] = doubts(result)
    assert (kind, len(words)) == ("deleted_kept", 80)
    assert words.startswith("long words long")


# --- fields


def test_a_field_that_is_gone_or_added() -> None:
    page = field(" PAGEREF here ", "43")
    piece = chapter(par(run("See ") + gone(page) + ins("below") + run(".")))
    assert changes(lines(piece)[0]) == [("43", "below")]
    assert [(link.shown, link.at.offset) for link in piece.links] == [("43", 4)]
    piece = chapter(par(run("See ") + ins(page) + run(".")))
    assert changes(lines(piece)[0]) == [(" ", " 43")]
    assert [link.shown for link in piece.links] == ["43"]


def test_only_the_code_or_the_result_of_a_field_was_changed() -> None:
    begin, separate, end = (
        f'<w:r><w:fldChar w:fldCharType="{kind}"/></w:r>' for kind in ("begin", "separate", "end")
    )

    def code(words: str) -> str:
        return f"<w:r><w:instrText>{words}</w:instrText></w:r>"

    changed = begin + gone(code(" PAGEREF one ")) + ins(code(" PAGEREF two ")) + separate
    changed += gone("43") + ins("44") + end
    piece = chapter(par(run("See ") + changed) + par(bookmark("one") + run("There")))
    assert changes(lines(piece)[0]) == [("43", "44")]
    assert [(link.shown, link.to is not None) for link in piece.links] == [("43", True)]
    changed = begin + code(' XE "Mill') + ins(code("s")) + code('" ') + end
    result = book(par("One", CHAPTER) + par(run("a") + changed))
    assert [mark.entry for mark in result.pieces[0].index_marks] == ["Mill"]
    assert doubts(result) == [("change_beside", "Mills")]


def test_a_page_typed_by_hand_is_found_beside_an_added_one() -> None:
    page = ins(field(" PAGEREF here ", "43"))
    result = book(par("One", CHAPTER) + par(run("See page 12") + ins(" or ") + page))
    assert ("page_typed", "See page 12") in doubts(result)


# --- signs


def test_a_sign_beside_a_change() -> None:
    piece = chapter(
        par(run("Built in ##") + ins(" about") + run(" and ") + gone("then ") + run("x"))
    )
    [line] = lines(piece)
    assert shape(piece.text) == ["Built in !____ and then x"]
    assert changes(line) == [("_", "_ about"), ("then ", "")]


def test_a_sign_that_was_filled_in() -> None:
    result = book(
        par("One", CHAPTER) + par(run("Built in ") + gone("##") + ins("1920") + run(" and"))
    )
    [line] = lines(result.pieces[0])
    assert shape(result.pieces[0].text) == ["Built in !____ and"]
    assert changes(line) == [("____", "1920")]
    assert doubts(result) == [("deleted_kept", "##")]


def test_a_note_to_self_that_was_changed() -> None:
    result = book(
        par("One", CHAPTER) + par(run("It ended. ##Add ") + ins("old ") + run("map## Then"))
    )
    assert shape(result.pieces[0].text) == ["It ended. !Then"]
    assert doubts(result) == [("change_beside", "##Add old map##")]


def test_a_change_between_two_signs_that_stay_in_the_text() -> None:
    piece = chapter(par(run("At ##Maple ") + gone("Hall") + ins("House") + run("##.")))
    [line] = lines(piece)
    assert (shape(piece.text), changes(line)) == (["At Maple Hall."], [("Hall", "House")])
    assert len(piece.signs) == 1


def test_an_added_sign_is_only_words() -> None:
    piece = chapter(par(run("Built") + ins(" ##") + run(" and")))
    assert (piece.signs, changes(lines(piece)[0])) == ([], [("t", "t ##")])


# --- whole paragraphs


def test_a_paragraph_that_was_added() -> None:
    for mark in ("", ADDED_MARK):
        result = book(
            par("One", CHAPTER) + par("a") + par(ins(run("New ") + BREAK + run("one")), "", mark)
        )
        assert shape(result.pieces[0].text) == ["a", "New /one"]
        assert suggestions(result.pieces[0].text) == 0
        assert result.doubts[0].kind == "added" and result.doubts[0].at is not None


def test_a_line_that_was_added_after_a_break() -> None:
    result = book(
        par("One", CHAPTER) + par(BREAK + run("a") + BREAK + ins("new") + BREAK + run("b"))
    )
    assert shape(result.pieces[0].text) == ["a/new/b"]
    assert doubts(result) == [("added", "new")]


def test_an_empty_paragraph_that_was_added_is_none() -> None:
    numbered = '<w:numPr><w:numId w:val="3"/></w:numPr>' + ADDED_MARK
    piece = chapter(par("a") + par("", "", numbered) + par("", SECTION, ADDED_MARK) + par("b"))
    assert shape(piece.text) == ["a", "b"]


def test_a_paragraph_that_goes_stays_until_that_is_accepted() -> None:
    result = book(par("One", CHAPTER) + par("a") + par(gone("b c"), "", DELETED_MARK) + par("d"))
    [_, line, _] = lines(result.pieces[0])
    assert (changes(line), doubts(result)) == ([("b c", "")], [])


def test_paragraphs_that_were_joined_or_divided() -> None:
    for mark in (ADDED_MARK, DELETED_MARK):
        result = book(par("One", CHAPTER) + par("First", "", mark) + par("second"))
        assert shape(result.pieces[0].text) == ["First", "second"]
        assert doubts(result) == [("paragraphs", "First")]


def test_breaks_that_were_added_or_deleted() -> None:
    result = book(par("One", CHAPTER) + par(run("one") + gone(BREAK) + run("two")))
    assert shape(result.pieces[0].text) == ["one/two"]
    assert doubts(result) == [("paragraphs", "one\ntwo")]
    result = book(par("One", CHAPTER) + par(run("one") + ins(BREAK) + run("two")))
    assert shape(result.pieces[0].text) == ["onetwo"]
    assert changes(lines(result.pieces[0])[0]) == [("e", "e ")]
    assert doubts(result) == [("paragraphs", "onetwo")]


def test_rows_and_cells() -> None:
    def row(words: str, properties: str = "") -> str:
        return f"<w:tr>{properties}<w:tc>{par(words)}</w:tc></w:tr>"

    def marked(name: str) -> str:
        return f"<w:trPr><w:{name} w:id='1' w:author='Ann'/></w:trPr>"

    never = "<w:trPr><w:ins w:id='1'/><w:del w:id='1'/></w:trPr>"
    cell = f"<w:tr><w:tc><w:tcPr><w:cellDel w:id='1'/></w:tcPr>{par('Cell')}</w:tc></w:tr>"
    rows = row("Old", marked("del")) + row("New", marked("ins")) + row("Both", never) + cell
    result = book(par("One", CHAPTER) + f"<w:tbl>{row('Stays')}{rows}</w:tbl>")
    assert shape(result.pieces[0].text) == ["Stays", "Old", "New", "Cell"]
    assert [changes(line) for line in lines(result.pieces[0])] == [
        [],
        [("Old", "")],
        [],
        [("Cell", "")],
    ]
    said = doubts(result)
    assert ("added", "New") in said and ("deleted", "Both") in said


def test_paragraphs_inside_a_change() -> None:
    result = book(par("One", CHAPTER) + f"<w:del>{par('old')}</w:del><w:ins>{par('new')}</w:ins>")
    assert [changes(line) for line in lines(result.pieces[0])] == [[("old", "")], []]
    assert doubts(result) == [("added", "new")]


def test_a_change_between_two_paragraphs() -> None:
    body = par(field(" REF there ", "below")) + ins(bookmark("there")) + gone("loose") + par("a")
    result = book(par("One", CHAPTER) + body)
    assert [link.to is not None for link in result.pieces[0].links] == [True]
    assert doubts(result) == [("deleted", "loose")]


# --- where no suggestion can stand


def test_a_title_keeps_its_words() -> None:
    result = book(par(run("The ") + gone("Old") + ins("New") + run(" Mill"), CHAPTER) + par("a"))
    assert outline(result) == [("body", "The Old Mill")]
    assert result.doubts[0].kind == "change_beside"
    assert (result.doubts[0].words, result.doubts[0].piece) == ("The New Mill", 0)


def test_a_title_that_goes_keeps_its_words_too() -> None:
    result = book(
        par("One", CHAPTER) + par("a") + par(gone("Two"), CHAPTER, DELETED_MARK) + par("b")
    )
    assert outline(result) == [("body", "One"), ("body", "Two")]
    assert doubts(result) == [("deleted_kept", "Two")]


def test_a_title_that_was_added_is_one() -> None:
    result = book(par("One", CHAPTER) + par("a") + par(ins("Two"), CHAPTER, ADDED_MARK) + par("b"))
    assert outline(result) == [("body", "One"), ("body", "Two")]
    assert doubts(result) == [("added", "Two")]


def test_a_section_can_have_a_change() -> None:
    piece = chapter(par(run("The ") + gone("old") + run(" mill"), SECTION) + par("a"))
    assert shape(piece.text)[0] == ("#", "The old mill")
    assert changes(lines(piece)[0]) == [("old", "")]


def test_a_title_that_is_too_long_has_its_changes_in_the_text() -> None:
    long = run("word " * 100) + gone("old") + run(" end")
    result = book(par(long, CHAPTER) + par("a"))
    assert changes(lines(result.pieces[0])[0]) == [("old", "")]
    assert [kind for kind, _ in doubts(result)] == ["long_title"]


def test_a_caption_keeps_its_words() -> None:
    label = run("Figure ") + field(" SEQ Figure ", gone("1") + ins("2"))
    changed = par(label + run(" - The ") + gone("old") + ins("red") + run(" barn"), "Caption")
    result = book(par("One", CHAPTER) + par(picture()) + changed)
    [shown] = result.pieces[0].pictures
    assert shown.caption == [{"type": "text", "text": "The old barn"}]
    assert doubts(result) == [("change_beside", "The red barn")]
    # The number alone is not a change of it.
    result = book(par("One", CHAPTER) + par(picture()) + par(label + run(" - Barn"), "Caption"))
    assert doubts(result) == []
    # Nor is a sign that was added behind it, also inside the field.
    label = run("Figure ") + field(" SEQ Figure ", run("1") + ins(" -"))
    result = book(par("One", CHAPTER) + par(picture()) + par(label + run(" Barn"), "Caption"))
    assert doubts(result) == []


def test_a_caption_with_a_number_that_shows_nothing() -> None:
    for number in (field(" SEQ Figure "), field(" SEQ Figure ", ins("1"))):
        result = book(par("One", CHAPTER) + par(picture()) + par(number + run("Barn"), "Caption"))
        assert result.pieces[0].pictures[0].caption == [{"type": "text", "text": "Barn"}]


def test_only_the_number_of_a_caption_is_dropped() -> None:
    for content, words in (
        (ins("In 1950. ") + run("Figure 3. The barn"), "In 1950. The barn"),
        (ins("1950 ") + run("Figure 3. The barn"), "1950 The barn"),
        (run("Figure 3") + ins("4") + run(". The ") + ins("old ") + run("barn"), "The old barn"),
        (run("Figure 3. ") + ins("1950 ") + run("The barn"), "1950 The barn"),
        (run("Figure 3") + gone(". ") + ins(" - Old. ") + run("The barn"), "Old. The barn"),
        (run("Figure 3 ") + gone("-") + ins(":") + run(" The barn"), None),
    ):
        result = book(par("One", CHAPTER) + par(picture()) + par(content, "Caption"))
        assert result.pieces[0].pictures[0].caption == [{"type": "text", "text": "The barn"}]
        assert doubts(result) == ([("change_beside", words)] if words else [])


def test_credits_and_the_bibliography_keep_their_words() -> None:
    result = book(
        par("One", CHAPTER)
        + par(picture())
        + par(run("A barn") + bookmark("one"), "Caption")
        + par("Picture Credits", TITLE)
        + par(field(" REF one ", "Figure 1") + run(": By ") + gone("Roe") + ins("Doe"))
        + par("Bibliography", TITLE)
        + par(run("Roe. ") + gone("Barns") + ins("Mills"))
        + par(gone("Doe. Weirs"))
        + par(ins("Poe. Dams"))
    )
    assert result.pieces[0].pictures[0].credit == "By Roe"
    said = [entry.content for entry in result.bibliography]
    assert said == [
        [{"type": "text", "text": w}] for w in ("Roe. Barns", "Doe. Weirs", "Poe. Dams")
    ]
    assert [entry.group for entry in result.bibliography] == [Entry("", []).group] * 3
    assert doubts(result) == [
        ("change_beside", "Figure 1: By Doe"),
        ("change_beside", "Roe. Mills"),
        ("deleted_kept", "Doe. Weirs"),
        ("added", "Poe. Dams"),
    ]


def test_a_row_of_stars_and_a_reminder() -> None:
    result = book(par("One", CHAPTER) + par("a") + par(run("**") + ins("*")) + par("b"))
    assert shape(result.pieces[0].text) == ["a", ("sceneBreak",), "b"]
    assert doubts(result) == [("change_beside", "***")]
    note = par(gone("Verify") + ins("Roe, 45."))
    result = book(par("One", CHAPTER) + par(run("a") + note_ref(1)), note)
    assert shape(result.pieces[0].text) == ["a?"]
    assert doubts(result) == [("change_beside", "Roe, 45.")]


# --- what stands in the text without being words


def test_a_note_a_picture_and_an_index_mark_that_were_deleted_stay() -> None:
    body = run("a") + gone(note_ref(1) + index("Roe: youth") + picture(description="A barn"))
    result = book(par("One", CHAPTER) + par(body + run("b")), par(gone("Roe, 45.")))
    [piece] = result.pieces
    assert shape(piece.text) == ["a^b"]
    assert suggestions(piece.text) == 1  # the words in the note
    assert (len(piece.index_marks), len(piece.pictures)) == (1, 1)
    kept = [words for kind, words in doubts(result) if kind == "deleted_kept"]
    assert kept == ["Roe, 45.", "Roe, youth", "A barn"]


def test_a_note_a_picture_and_an_index_mark_that_were_added_come_in() -> None:
    body = run("a") + ins(run(" new") + note_ref(1) + index("Roe") + picture(description="A barn"))
    result = book(par("One", CHAPTER) + par(body), par(ins("Roe, 45.")))
    [piece] = result.pieces
    assert shape(piece.text) == ["a^"]
    assert changes(lines(piece)[0]) == [("a", "a new")]
    assert piece.index_marks == [IndexMark(piece.index_marks[0].at, "Roe")]
    said = [words for kind, words in doubts(result) if kind == "added"]
    assert said == ["Roe, 45.", "Roe", "A barn"]


def test_an_added_paragraph_with_only_a_note() -> None:
    result = book(
        par("One", CHAPTER) + par("a") + par(ins(note_ref(1))) + par("b"), par(ins("Roe"))
    )
    assert shape(result.pieces[0].text) == ["a", "^", "b"]
    assert doubts(result) == [("added", "Roe")]


def test_an_added_link_keeps_its_address() -> None:
    web = {"rW": ("hyperlink", "https://example.org/a")}
    link = f'<w:hyperlink r:id="rW">{run("here")}</w:hyperlink>'
    piece = chapter(par(run("Look ") + ins(link)), links=web)
    assert [(each.shown, each.address) for each in piece.links] == [
        ("here", "https://example.org/a")
    ]


def test_a_caption_or_a_credit_is_not_made_by_what_was_added() -> None:
    body = par(run("The mill") + ins(field(" SEQ Figure ", "1")))
    result = book(par("One", CHAPTER) + par(picture()) + body)
    assert shape(result.pieces[0].text) == ["The mill"]
    assert [kind for kind, _ in doubts(result)] == ["no_caption"]


def test_a_text_box() -> None:
    box = f"<w:r><w:pict><w:txbxContent>{par('Boxed')}</w:txbxContent></w:pict></w:r>"
    piece = chapter(par(run("a") + gone(box)))
    assert [changes(line) for line in lines(piece)] == [[], [("Boxed", "")]]


def test_changes_inside_a_list() -> None:
    piece = chapter(item(run("one") + ins(" more")) + item(gone("two")))
    assert shape(piece.text) == [("bulletList", ("listItem", "one"), ("listItem", "two"))]
    assert [changes(line) for line in lines(piece)] == [[("e", "e more")], [("two", "")]]


# --- notes


def test_changes_in_a_note() -> None:
    note = par(run("Roe, ") + gone("45") + ins("46") + BREAK + run("b")) + par(ins("Doe"))
    result = book(par("One", CHAPTER) + par(run("a") + note_ref(1)), note)
    [each] = footnotes(result.pieces[0].text)
    [_, inside, _] = all_lines(result.pieces[0])[1]
    assert (each["parts"][0]["content"][0]["text"], changes([inside])) == (
        "Roe, 45 b Doe",
        [("45", "46")],
    )
    assert doubts(result) == [("added", "Doe")]
    assert isinstance(result.doubts[0], Doubt) and result.doubts[0].at is not None
    assert result.doubts[0].at.note == each["id"]


def test_no_word_of_either_version_is_lost() -> None:
    chance = random.Random(1950)
    count = 0

    def word() -> str:
        nonlocal count
        count += 1
        return f"w{count}w"

    def change(content: str = "") -> str:
        content = content or run(f"{word()} ")
        return chance.choice((ins, gone, both, never))(content)

    def both(content: str) -> str:
        return ins(gone(content))

    def never(content: str) -> str:
        return gone(ins(content))

    def pieces() -> str:
        makers: list[Callable[[], str]] = [
            lambda: run(word()),
            lambda: run(f" {word()}##"),
            lambda: run(f"##Add {word()}"),
            change,
            change,
            lambda: change(field(" PAGEREF x ", word())),
            lambda: chance.choice((ins, gone))(index(word())),
            lambda: change(BREAK),
            lambda: BREAK,
            lambda: change("<w:r><w:t>#</w:t></w:r>"),
        ]
        return "".join(chance.choice(makers)() for _ in range(chance.randrange(1, 7)))

    for _ in range(300):
        first = count + 1
        styles = ("", "", CHAPTER, TITLE, SECTION, "Caption", "BibliographyText", "ListText")
        marks = ("", "", ADDED_MARK, DELETED_MARK)
        body = "".join(
            chance.choice((par(picture()), par("Bibliography", TITLE), par("Photo Credits", TITLE)))
            if chance.random() < 0.15
            else par(pieces(), chance.choice(styles), chance.choice(marks))
            for _ in range(chance.randrange(1, 8))
        )
        noted = par(pieces()) + par(pieces())
        result = book(par(run("x") + note_ref(1)) + body, noted)
        said = str(result) + "".join(
            plain_text(line, " ") for piece in result.pieces for line in all_lines(piece)
        )
        missing = [n for n in range(first, count + 1) if f"w{n}w" not in said]
        assert not missing, missing
        for piece in result.pieces:
            found = {a["id"] for line in all_lines(piece) for n in line if (a := on(n))}
            assert suggestions(piece.text) == len(found)
