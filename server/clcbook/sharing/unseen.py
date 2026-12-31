"""Takes out what nobody sees: soft hyphens, spaces without a width, and the like. One of them
inside a name hides it from every search, while readers see the name. All of this is on copies."""

import unicodedata
from collections.abc import Iterable, Iterator
from typing import Any

from clcbook.models import BookLayout, Source, Subject
from clcbook.sources.fields import Json
from clcbook.subjects.published import names_said
from clcbook.writing.document import Doc, Node
from clcbook.writing.find import Line, lines
from clcbook.writing.mentions import Mention, Names

_JOINERS = "\u200c\u200d"
# Signs of the same category that can be seen: they stand under or before a number.
_SEEN = frozenset(
    "\u0600\u0601\u0602\u0603\u0604\u0605\u06dd\u070f\u0890\u0891\u08e2\U000110bd\U000110cd"
)
# The scripts whose letters have another shape beside a joiner, by how Unicode names them.
_JOINING = frozenset(
    {
        *("ARABIC", "SYRIAC", "MONGOLIAN", "NKO", "MANDAIC", "ADLAM", "DEVANAGARI", "BENGALI"),
        *("GURMUKHI", "GUJARATI", "ORIYA", "TAMIL", "TELUGU", "KANNADA", "MALAYALAM", "SINHALA"),
        *("TIBETAN", "MYANMAR", "KHMER", "BALINESE", "JAVANESE", "SUNDANESE"),
    }
)  # fmt: skip


def _takes_joiner(char: str) -> bool:
    """Or it is a picture, as a family is made of several."""
    script = unicodedata.name(char, "").split(" ")[0]
    return script in _JOINING or script == "VARIATION" or unicodedata.category(char) in ("So", "Sk")


def _is_needed(words: str, at: int) -> bool:
    return (
        words[at] in _JOINERS
        and 0 < at < len(words) - 1
        and _takes_joiner(words[at - 1])
        and _takes_joiner(words[at + 1])
    )


def _kept(words: str) -> Iterator[int]:
    for at, char in enumerate(words):
        if unicodedata.category(char) != "Cf" or char in _SEEN or _is_needed(words, at):
            yield at


def seen(words: str) -> str:
    if words.isascii():
        return words
    return "".join(words[at] for at in _kept(words))


def _all_seen(value: Any) -> Any:
    """Every string in it, however deep."""
    if isinstance(value, str):
        return seen(value)
    if isinstance(value, dict):
        return {name: _all_seen(inner) for name, inner in value.items()}
    if isinstance(value, list):
        return [_all_seen(inner) for inner in value]
    return value


# --- a text


def seen_text(text: Doc) -> Doc:
    """Without the texts and the footnotes that had nothing else in them."""
    return {**text, "content": _nodes(text["content"])}


def _nodes(nodes: Iterable[Node]) -> list[Node]:
    found: list[Node] = []
    for node in nodes:
        if node["type"] == "text":
            if words := seen(node["text"]):
                found.append(node | {"text": words})
        elif node["type"] == "footnote":
            every = [_part(part) for part in node["attrs"]["parts"]]
            if kept := [part for part in every if part["type"] != "words" or part["content"]]:
                found.append(node | {"attrs": node["attrs"] | {"parts": kept}})
        elif "content" in node:
            found.append(node | {"content": _nodes(node["content"])})
        else:
            found.append(node)
    return found


def _part(part: Node) -> Node:
    if part["type"] == "words":
        return part | {"content": _nodes(part["content"])}
    beside = {name: part[name] for name in ("prefix", "suffix", "locator") if name in part}
    return part | dict(_all_seen(beside))


def still_refused(
    title: str, text: Doc, subjects: Iterable[Subject], refused: set[tuple[int, str]]
) -> set[tuple[int, str]]:
    """What somebody said no to in Find mentions, also as it is without what nobody sees. The key
    of a no is made of the words around it. `text` is as it was."""
    hidden = [
        line for line in lines({"title": title}, text)
        if not line.words.isascii() and seen(line.words) != line.words
    ]  # fmt: skip
    if not refused or not hidden:
        return refused
    ids = {subject_id for subject_id, _ in refused}
    names = Names({one.id: names_said(one) for one in subjects if one.id in ids}, {})
    more = set(refused)
    for line in hidden:
        places = list(_kept(line.words))
        shown = Line(line.where, [])
        shown.words = seen(line.words)
        for found, spots in names.places(line.words):
            for start, end in spots:
                key = Mention(0, start, end, found, line).key
                first = sum(at < start for at in places)
                last = sum(at < end for at in places)
                new = Mention(0, first, last, found, shown).key
                more |= {(one, new) for one in found if (one, key) in refused}
    return more


# --- the records


def seen_subject(one: Subject) -> Subject:
    """Itself, if there is nothing to take out."""
    said = {"name": one.name, "published": one.published or "", "others": one.others}
    clean = _all_seen(said)
    if clean == said:
        return one
    return Subject(
        id=one.id,
        kind=one.kind,
        thing=one.thing,
        note=one.note,
        removed_at=one.removed_at,
        merged_into=one.merged_into,
        **clean,
    )


def seen_source(source: Json) -> Json:
    """As the formatter takes it."""
    return source | {"fields": _all_seen(source["fields"])}


def as_record(source: Json) -> Source:
    """One that no session knows."""
    return Source(id=source["id"], kind=source["kind"], fields=source["fields"])


def seen_layout(layout: BookLayout) -> BookLayout:
    """Only what is said of the book."""
    return BookLayout(
        title=seen(layout.title), subtitle=seen(layout.subtitle), author=seen(layout.author)
    )
