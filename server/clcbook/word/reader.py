"""Reads a Word file as a book: chapters and pages, their texts, and what stands beside them.

The plan (docs/superpowers/plans/2026-12-29-stage-1-word-engine.md) says how each thing in a
file is understood. No word is lost: what does not come out in a text, a caption, a credit, or
the bibliography is in the words of a Doubt or a LeftOut.

The kinds of doubt:

    no_headings     the file has none, so all of it is one chapter
    untitled        a chapter or page has no title; the words are its first
    long_title      a title was cut, and all of it is the first paragraph
    note_in_title   a footnote on a title now stands at the first words
    topics          headings of this style became topics
    list_restarts   a numbered list went on here, and now begins at 1
    link_broken     a page or passage that these words lead to is not in the file
    page_typed      a page number of this book that was typed by hand, and may be wrong now
    no_caption, shared_caption, caption_alone    a picture and its caption do not fit
    credit_alone    a credit for a picture that is not in the file
    picture_missing a picture is not in the file; the words say where it was
    table, text_box these became plain paragraphs, from here on
    drawing         a diagram or chart, which could not be brought along; the words are in it
    equation, symbol    became plain characters
    underline, strike, small_caps, highlight, raised, lowered    a look that was not kept
    deleted         words that were deleted with changes tracked, and that were not brought along:
                    those that were added so before. An earlier release left all of them out
    hidden          words that Word did not show either, and that were not brought along
    added           added with changes tracked, and in the text already: a paragraph or line of
                    its own, a footnote, a picture, or an index mark
    change_beside   the words after a change that can be no suggestion where they stand, such as
                    in a title. The words before it are kept
    deleted_kept    deleted with changes tracked, and still there: a footnote, a picture, an index
                    mark, or words that can have no suggestion
    paragraphs      a paragraph or line was joined to another or divided with changes tracked;
                    that is as the file has it, and the words are its first
    comment         a comment from Word
    note_missing    a footnote has no text in the file
    note_repeated   a second reference to a footnote, which is only at the first
    note_unused     a footnote that nothing refers to
    sign            a ## in a caption or the bibliography, which cannot hold a mark
    unreadable      a whole file put inside this one
"""

from dataclasses import replace
from typing import BinaryIO, Literal

from clcbook.word.atoms import (
    Atom,
    Coming,
    Doubtful,
    Line,
    as_before,
    changes_in_notes,
    plain,
    settle,
)
from clcbook.word.inline import Lines, read_lines, words_around
from clcbook.word.model import Book, Doubt, Entry, LeftOut, Picture, Spot
from clcbook.word.package import Package
from clcbook.word.parts import (
    BIBLIOGRAPHY,
    Part,
    caption_marks,
    credits_in,
    has_picture,
    is_credit,
    is_heading,
    is_numbered,
    is_shown,
    may_be_credits,
    parts_of,
    rank,
    without_blanks,
)
from clcbook.word.pieces import Maker, words_in
from clcbook.writing.document import typed_in


def read(file: BinaryIO) -> Book:
    """The book in a .docx file. WordError if it cannot be read as one."""
    return book_in(Package(file))


def book_in(package: Package) -> Book:
    found = read_lines(package)
    lines, rest = without_blanks(found.lines)
    captions = caption_marks(lines)
    parts = parts_of(lines)
    book = Book()
    topics = _topics(book, parts)
    makers: list[Maker] = []
    credited: list[tuple[str, str]] = []
    numbers = _chapter_numbers(found, parts)
    for part in parts:
        shown = [line for line in part.lines if is_shown(line)]
        kept = set(map(id, shown))
        for line in part.lines:
            if id(line) not in kept:
                _report(book, line.atoms)
        _leave_out_made(book, part, "" if shown else part.title)
        has_note = part.head and _all_words(part.head) != plain(part.head.atoms).strip()
        if not shown and not has_note and any(line.made for line in part.lines):
            _report(book, part.head.atoms if part.head else [])
            continue
        if shown and not any(map(has_picture, shown)):
            if may_be_credits(part, shown) and all(is_credit(line, captions) for line in shown):
                credited += credits_in(shown, captions)
                _leave_out(book, "credits", part, shown)
                continue
            if BIBLIOGRAPHY.fullmatch(part.title):
                book.bibliography += _entries(shown)
                _leave_out(book, "bibliography", part, shown)
                continue
        maker = Maker(book, topics)
        maker.make(part, shown)
        makers.append(maker)
        book.pieces[-1].number = numbers.get(id(part.head))
        title = book.pieces[-1].title
        if part.head is None and part.place == "body":
            book.doubts.append(Doubt("no_headings", "", maker.number))
        elif not title:
            first = next(filter(None, (plain(line.atoms).strip() for line in shown)), "")
            named = "" if part.head else first
            book.doubts.append(Doubt("untitled", named, maker.number))
    _join(book, makers, credited)
    _report(book, rest)
    book.doubts += [Doubt("note_unused", words) for words in found.unused_notes]
    if around := words_around(package):
        book.left_out.append(LeftOut("headers", "", "\n".join(around)))
    return book


def _report(book: Book, atoms: list[Atom]) -> None:
    """The doubts on a line that belongs to no piece."""
    said = [each.what for each in settle(as_before(atoms))[1] if isinstance(each.what, Doubtful)]
    book.doubts += [Doubt(each.kind, each.words) for each in [*said, *changes_in_notes(atoms)]]


def _chapter_numbers(found: Lines, parts: list[Part]) -> dict[int, int]:
    """The number that Word prints before each title that has one, by the id of the line."""
    numbers: dict[int, int] = {}
    last: dict[tuple[str, int], int] = {}  # by series and level
    begun: set[tuple[str, int]] = set()
    for part in parts:
        head = part.head
        if head is None or not is_numbered(head):
            continue
        counting = found.numbering.counting(head.list_id, head.list_level)
        series = counting.series, head.list_level
        begins = counting.is_own_start and (head.list_id, head.list_level) not in begun
        begun.add((head.list_id, head.list_level))
        goes_on = series in last and not begins
        last[series] = numbers[id(head)] = last[series] + 1 if goes_on else counting.start
    return numbers


def _topics(book: Book, parts: list[Part]) -> set[tuple[int, int]]:
    """Which headings below the titles are topics: all but the highest kind.

    A heading that is a topic for its size alone, or that stands lower than a topic, is one that
    the writer may have meant otherwise.
    """
    headings = [line for part in parts for line in part.lines if is_heading(line)]
    ranks = sorted({rank(line) for line in headings})
    unsure = {each for each in ranks[1:] if each[0] == ranks[0][0]} | set(ranks[2:])
    names = {line.style.name: None for line in headings if rank(line) in unsure}
    book.doubts += [Doubt("topics", name) for name in names]
    return set(ranks[1:])


def _all_words(line: Line) -> str:
    there = [atom.value.atom if isinstance(atom.value, Coming) else atom for atom in line.atoms]
    notes = [typed_in(atom.value) for atom in there if isinstance(atom.value, dict)]
    return " ".join(filter(None, [plain(line.atoms).strip(), *notes]))


def _leave_out_made(book: Book, part: Part, title: str) -> None:
    """Reports the contents and index that Word had made in this part."""
    words: dict[str, list[str]] = {}
    for line in part.lines:
        if line.made:
            words.setdefault(line.made, []).append(line.made_words.strip())
    for kind in ("contents", "index"):
        if kind in words:
            said = "\n".join(filter(None, words[kind]))
            book.left_out.append(LeftOut(kind, title, said))


def _leave_out(
    book: Book, kind: Literal["credits", "bibliography"], part: Part, lines: list[Line]
) -> None:
    head = [part.head] if part.head and _all_words(part.head) != part.title else []
    words = "\n".join(_all_words(line) for line in head + lines)
    book.left_out.append(LeftOut(kind, part.title, words))
    _report(book, part.head.atoms if part.head else [])
    for line in lines:
        _report(book, line.atoms)
        if kind == "bibliography" and "##" in _all_words(line):
            book.doubts.append(Doubt("sign", _all_words(line)))


def _entries(lines: list[Line]) -> list[Entry]:
    """The entries. If some lines are in a style for them, the others are headings of groups."""
    styled = [any("bibliograph" in name for name in line.style.names) for line in lines]
    result = []
    group = ""
    for line, is_entry in zip(lines, styled, strict=True):
        nodes = settle(as_before(line.atoms))[0]
        if is_heading(line) or (any(styled) and not is_entry):
            group = words_in(nodes)
        else:
            result.append(Entry(group, nodes))
    return result


def _join(book: Book, makers: list[Maker], credited: list[tuple[str, str]]) -> None:
    """Brings together what stands in different pieces: links and credits."""
    places: dict[str, tuple[int, Spot]] = {}
    shots: dict[str, Picture] = {}
    for maker in reversed(makers):  # the first of two bookmarks with one name counts
        places |= {name: (maker.number, spot) for name, spot in maker.places.items()}
        shots |= maker.shots
    for name, words in credited:
        if name in shots and words:
            shots[name].credit = words
        elif words:
            book.doubts.append(Doubt("credit_alone", words))
    for maker, piece in zip(makers, book.pieces, strict=True):
        for position, linking in enumerate(maker.links):
            link = piece.links[position]
            if link.kind == "web":
                continue
            if linking.target.lower() in places:
                number, spot = places[linking.target.lower()]
                piece.links[position] = replace(link, piece=number, to=spot)
            else:
                book.doubts.append(Doubt("link_broken", link.shown, maker.number, link.at))
