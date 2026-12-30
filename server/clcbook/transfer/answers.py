"""What a person decided about the things that were found in a Word file.

One row for each answer, beside the import, so that what was found never changes and every answer
can be taken back. The kinds, what `item` names in each, and what the answer can be:

    title   the number of a piece, from 0    {"title"}
    work    the key of a work                {"kind", "fields"}, {"same_as": key}, {"source_id"},
                                             or {"skip": true}, not to be added
    note    the id of a footnote             {"as": "words"}, or
                                             {"as": "source", "work", "locator", "suffix"}
    sign    the id of a Come back mark       {"keep": false} takes the mark away

A work that is the same as another stands for that one, and through it for whatever that is the
same as. chain() follows them.
"""

from collections import Counter
from collections.abc import Callable, Iterable, Mapping, Sequence
from datetime import datetime
from typing import Any, NoReturn

from sqlalchemy import select
from sqlalchemy.orm import Session

from clcbook.auth.passkeys import clean_label
from clcbook.errors import ApiError
from clcbook.models import Import, ImportAnswer, Source
from clcbook.sources.fields import FieldsError, clean
from clcbook.transfer import saved, store
from clcbook.transfer.saved import Json, Saved
from clcbook.writing import document
from clcbook.writing.document import DocumentError, Node
from clcbook.writing.headings import TITLE_LENGTH

# By kind and item.
type Answers = dict[tuple[str, str], Json]


def _bad() -> NoReturn:
    raise ApiError(422, "bad_answer")


# How the row of an answer says that it was taken back, with what the answer was. The next file must
# not take the answer from a file before this one then.
_TAKEN_BACK = "taken_back"


def stored(db: Session, import_id: int, *, newest: bool = False) -> Answers:
    """With `newest`, those that are there now, and not when this transaction began to read."""
    given, _ = _given_and_taken_back(db, import_id, newest=newest)
    return given


def _given_and_taken_back(
    db: Session, import_id: int, *, newest: bool = False
) -> tuple[Answers, Answers]:
    rows = select(ImportAnswer).where(ImportAnswer.import_id == import_id)
    rows = rows.order_by(ImportAnswer.kind, ImportAnswer.item)
    if newest:
        rows = rows.with_for_update().execution_options(populate_existing=True)
    given: Answers = {}
    taken_back: Answers = {}
    for row in db.scalars(rows):
        if _TAKEN_BACK in row.value:
            taken_back[row.kind, row.item] = row.value[_TAKEN_BACK]
        else:
            given[row.kind, row.item] = row.value
    return given, taken_back


# --- the works


def chain(answers: Answers, key: str) -> list[str]:
    """The work, the one that it is the same as, and so on. The last is the one that counts."""
    keys = [key]
    while True:
        other = answers.get(("work", keys[-1]), {}).get("same_as")
        if other is None or other in keys:  # no answer closes a circle, but this must always end
            return keys
        keys.append(other)


def is_skipped(answers: Answers, key: str) -> bool:
    return "skip" in answers.get(("work", chain(answers, key)[-1]), {})


def as_source(note_id: str, source_id: int, locator: Json | None, suffix: str) -> Node:
    """What a footnote holds once a person has confirmed which source it means."""
    part = {"type": "source", "source_id": source_id, "locator": locator}
    return {"id": note_id, "unsure": False, "parts": [part | {"prefix": "", "suffix": suffix}]}


# --- checking


def footnotes_of(found: Saved) -> list[tuple[str, str]]:
    """The id of every footnote in the texts, and all its words, in the order of the book."""
    return [
        (node["attrs"]["id"], document.typed_in(node))
        for piece in found.book.pieces
        for node in document.notes(piece.text["content"])
        if node["type"] == "footnote"
    ]


class Checker:
    """Refuses, as bad_answer, whatever does not fit what was found."""

    def __init__(self, found: Saved, is_in_library: Callable[[int], bool]) -> None:
        self.is_in_library = is_in_library
        self.items = {
            "title": {str(number) for number in range(len(found.book.pieces))},
            "work": {work["key"] for work in found.works},
            "note": {note_id for note_id, _ in footnotes_of(found)},
            "sign": {sign.mark_id for piece in found.book.pieces for sign in piece.signs},
        }

    def check(self, answers: Answers, kind: str, item: str, value: object) -> Json | None:
        """The answer as it is stored. The others are those that are there already."""
        if item not in self.items.get(kind, ()):
            _bad()
        if value is None:
            return None
        if not isinstance(value, dict):
            _bad()
        if kind == "title":
            return self._title(value)
        if kind == "work":
            return self._work(answers, item, value)
        if kind == "note":
            return self._note(answers, item, value)
        if value.keys() != {"keep"} or not isinstance(value["keep"], bool):
            _bad()
        return value

    def _title(self, value: Json) -> Json:
        if value.keys() != {"title"} or not isinstance(value["title"], str):
            _bad()
        try:
            return {"title": clean_label(value["title"], TITLE_LENGTH)}
        except ValueError:
            _bad()

    def _work(self, answers: Answers, key: str, value: Json) -> Json:
        if value.keys() == {"kind", "fields"}:
            try:
                return {"kind": value["kind"], "fields": clean(value["kind"], value["fields"])}
            except FieldsError:
                _bad()
        if value.keys() == {"same_as"}:
            other = value["same_as"]
            if not self._is_work(other) or key in chain(answers, other):
                _bad()
        elif value.keys() == {"source_id"}:
            source_id = value["source_id"]
            # type(), because True and 1.0 equal 1.
            is_id = type(source_id) is int and 1 <= source_id <= document.MAX_SOURCE_ID
            if not is_id or not self.is_in_library(source_id):
                _bad()
        elif value.keys() != {"skip"} or value["skip"] is not True:
            _bad()
        after = answers | {("work", key): value}
        if is_skipped(after, key) and any(
            kind == "note" and note["as"] == "source" and key in chain(after, note["work"])
            for (kind, _), note in answers.items()
        ):
            _bad()  # a person has confirmed a footnote for it, as in another window
        return value

    def _note(self, answers: Answers, note_id: str, value: Json) -> Json:
        if value == {"as": "words"}:
            return value
        if value.keys() != {"as", "work", "locator", "suffix"} or value["as"] != "source":
            _bad()
        if not self._is_work(value["work"]) or is_skipped(answers, value["work"]):
            _bad()
        attrs = as_source(note_id, 1, value["locator"], value["suffix"])
        note = {"type": "footnote", "attrs": attrs}
        try:
            document.check({"type": "doc", "content": [{"type": "paragraph", "content": [note]}]})
        except DocumentError:
            _bad()
        return value

    def _is_work(self, key: object) -> bool:
        return isinstance(key, str) and key in self.items["work"]


def put(
    db: Session,
    import_id: int,
    given: Sequence[tuple[str, str, Any]],
    user_id: int,
    now: datetime,
) -> Answers:
    """Stores these, or takes back those that are None, all or none. They are as they are now.

    It commits first and then holds the import. So of two who answer at once, the second is
    checked with the answers of the first, and nothing changes while the book is brought in.
    """
    db.commit()
    held = store.hold(db, import_id)
    found = store.read(db, held)
    if held.brought_in_at is not None:
        raise ApiError(409, "brought_in")
    answers = stored(db, import_id)
    checker = Checker(found, lambda source_id: _is_in_library(db, source_id))
    for kind, item, value in given:
        answer = checker.check(answers, kind, item, value)
        row = db.get(ImportAnswer, (import_id, kind, item))
        if answer is None:
            if (was := answers.pop((kind, item), None)) is None or row is None:
                continue
            value = {_TAKEN_BACK: was}
        else:
            answers[kind, item] = value = answer
            row = row or ImportAnswer(import_id=import_id, kind=kind, item=item)
        row.value, row.updated_at, row.updated_by = value, now, user_id
        db.add(row)
        db.flush()  # the same item may come twice
    return answers


def _is_in_library(db: Session, source_id: int) -> bool:
    there = select(Source.id).where(Source.id == source_id, Source.removed_at.is_(None))
    return db.scalar(there) is not None


# --- when another file is sent


def carry_over(db: Session, sent: Import, found: Saved, now: datetime) -> None:
    """Gives the new import the answers of the earlier ones, where the words are the same.

    The last one that speaks of a thing counts, also where an answer was taken back in it. What it
    does not speak of can be in one before it: the last may have been a single chapter, or another
    file by mistake.
    """
    others = select(ImportAnswer.import_id).where(ImportAnswer.import_id != sent.id).distinct()
    made = {key: source_id for key, source_id in db.execute(select(Source.made_key, Source.id))}
    answers: Answers = {}
    settled: set[tuple[str, str]] = set()
    for import_id in db.scalars(others.order_by(ImportAnswer.import_id.desc())).all():
        blob = db.scalar(select(Import.found).where(Import.id == import_id))
        if blob is None:
            continue
        old = saved.load(blob)
        given, taken_back = _given_and_taken_back(db, import_id)
        for key, value in carried(old, given, found, made).items():
            if key in settled:
                continue
            # Each file is free of circles, but several together may not be. The newer links stay.
            if "same_as" in value and key[1] in chain(answers, value["same_as"]):
                settled.add(key)
            else:
                answers[key] = value
        there = in_both(old, found, made)
        settled |= answers.keys() | carried(old, taken_back, found, made).keys()
        settled |= {there[key] for key in (*given, *taken_back) if key in there}
        if len(settled) == len(found.works) + len(footnotes_of(found)):
            break
    for (kind, item), value in answers.items():
        if kind == "note" and value["as"] == "source" and is_skipped(answers, value["work"]):
            continue  # of two files, each with one of these, and no footnote cites what is skipped
        db.add(
            ImportAnswer(
                import_id=sent.id,
                kind=kind,
                item=item,
                value=value,
                updated_at=now,
                updated_by=sent.created_by,
            )
        )


def in_both(
    old: Saved, new: Saved, made: Mapping[str, int]
) -> dict[tuple[str, str], tuple[str, str]]:
    """What the new file has as the old one had it: kind and item there, and what they are here.

    A footnote is not among them if it is found to mean another source or place now. What was
    decided about it in a file before the old one may be right again.
    """
    before, after = footnotes_of(old), footnotes_of(new)
    count_before, count_after = (Counter(words for _, words in each) for each in (before, after))
    same = _same_works(old, new, made)
    was, now = _proposed(old), _proposed(new)
    there = _in_turn(after)
    result = {("work", key): ("work", other) for key, other in same.items()}
    for (words, turn), note_id in _in_turn(before).items():
        if count_before[words] != count_after[words]:
            continue
        other = there[words, turn]
        work, locator = was.get(note_id, _NOTHING)
        if (same.get(work or ""), locator) == now.get(other, _NOTHING):
            result["note", note_id] = ("note", other)
    return result


def carried(old: Saved, given: Answers, new: Saved, made: Mapping[str, int]) -> Answers:
    """The answers on works and footnotes of the old file that hold for the new one too.

    `made` is the id of each source by its made_key: what was a work of the old file can be in
    the library by now.
    """
    result: Answers = {}
    same = _same_works(old, new, made)
    works = {work["key"]: work for work in new.works}
    for (kind, item), value in given.items():
        if kind != "work" or item not in same:
            continue
        key = same[item]
        if "same_as" in value:
            other = same.get(value["same_as"])
            if other is None or key in chain(result, other):
                continue
            value = {"same_as": other}
        elif "fields" in value and key != item and works[key]["source_id"] is not None:
            continue  # it went into the library with these fields, and was found there
        result.setdefault(("work", key), value)
    return result | _carried_notes(old, given, new, same)


def _carried_notes(old: Saved, given: Answers, new: Saved, same: Mapping[str, str]) -> Answers:
    result: Answers = {}
    before, after = footnotes_of(old), footnotes_of(new)
    count_before, count_after = (Counter(words for _, words in each) for each in (before, after))
    there = _in_turn(after)
    proposed_before, proposed = _proposed(old), _proposed(new)
    for (words, turn), note_id in _in_turn(before).items():
        value, other = given.get(("note", note_id)), there.get((words, turn))
        if value is None or other is None:
            continue
        if value["as"] == "source":
            work = same.get(value["work"])
            if work is None:
                continue
            # "Ibid." and "Smith, 45" mean what the footnotes before them say, and those can be
            # others now. With one of them more, all after it stand in other turns as well. So an
            # answer holds only where the new file says the same, or still what the old one said.
            now = proposed.get(other, _NOTHING)
            if now != (work, value["locator"]):
                old_work, locator = proposed_before.get(note_id, _NOTHING)
                was = (same.get(old_work or ""), locator)
                if now != was or count_before[words] != count_after[words]:
                    continue
            value = value | {"work": work}
        result["note", other] = value
    return result


_NOTHING: tuple[str | None, Json | None] = (None, None)


def _proposed(book: Saved) -> dict[str, tuple[str | None, Json | None]]:
    """The work and the place that each footnote was found to mean."""
    return {each["note"]: (each["work"], each["locator"]) for each in book.proposals}


def _in_turn(items: Iterable[tuple[str, str]]) -> dict[tuple[str, int], str]:
    """The ids by their words, and by which of those with the same words it is."""
    turns: Counter[str] = Counter()
    result = {}
    for item_id, words in items:
        result[words, turns[words]] = item_id
        turns[words] += 1
    return result


def _same_works(old: Saved, new: Saved, made: Mapping[str, int]) -> dict[str, str]:
    """The key that each work of the old file has in the new one, if it is there."""
    keys = {work["key"] for work in new.works}
    by_source = {work["source_id"]: work["key"] for work in new.works if work["source_id"]}
    by_words = _in_turn((work["key"], work["words"]) for work in new.works)
    result = {}
    for (words, turn), key in _in_turn((work["key"], work["words"]) for work in old.works).items():
        if key in keys:
            result[key] = key
        elif made.get(key) in by_source:
            result[key] = by_source[made[key]]
        elif (words, turn) in by_words:
            result[key] = by_words[words, turn]
    return result
