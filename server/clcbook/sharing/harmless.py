"""Where the first or the last name of somebody is another word: "John 3:16", "the Church".

A book about a church is full of these, and whoever has to tick each soon ticks without reading. So
only what is quite certain is let go. A whole name never is, and in doubt it is told.
"""

import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass

from clcbook.models import Subject
from clcbook.sharing.plain import every_name, last_names, plain
from clcbook.subjects.names import parts
from clcbook.subjects.published import has_one

# Books of the Bible that are first names too.
_BOOKS = frozenset(
    {
        *("joshua", "ruth", "samuel", "ezra", "nehemiah", "esther", "job", "isaiah", "jeremiah"),
        *("ezekiel", "daniel", "hosea", "joel", "amos", "obadiah", "jonah", "micah", "nahum"),
        *("habakkuk", "zephaniah", "haggai", "zechariah", "malachi", "matthew", "mark", "luke"),
        *("john", "timothy", "titus", "philemon", "james", "peter", "jude"),
    }
)
_NUMBERED = frozenset({"samuel", "timothy", "peter", "john"})

_THING = r"[^\W\d_]\w*"
_AND = rf"(?:{_THING}(?:,\s+(?:and\s+)?|\s+and\s+))*"
# Before the name. After what says that there are several, others can come first.
_SACRED = re.compile(
    r"(?<!\w)(?:"
    r"(?:[Gg]ospel|Book|[Ee]pistle)\s+(?:of|to|according\s+to)\s+(?:(?:St\.?|Saint)\s+)?"
    r"|(?:[Aa]postle|[Pp]rophet|St\.?|Saint)\s+"
    rf"|(?:[Gg]ospels|[Ee]pistles)\s+(?:of|to|according\s+to)\s+{_AND}"
    rf"|(?:[Aa]postles|[Pp]rophets|Sts\.?|Saints)\s+{_AND}"
    r")\Z"
)
_NUMBER_BEFORE = re.compile(r"(?<![\w.,:])(First|Second|Third|1st|2nd|3rd|[123]|II|III)\s+\Z")
_BEGINS = re.compile(r"(?:\A|[.!?:\u201c\"])\s*\Z")
# "John 3:16" and "Mark 4", but not "John 12 years later".
_CHAPTER = re.compile(
    r"\s+\d{1,2}(?![\d/])(?!\s*(?:years?|months?|weeks?|days?|hours?|minutes?|times?|miles?|acres?"
    r"|dollars|cents|children|sons|daughters|men|women|people|o\W?clock|a\.?m|p\.?m)\b)"
)
_ITS_GOSPEL = re.compile(r"['\u2019]s\s+(?:Gospel|gospel|Epistle|epistle)\b")

# Last names that are common words, and what can follow each to make it another thing.
_COMMON: Mapping[str, frozenset[str]] = {
    "church": frozenset(
        {
            *("street", "road", "avenue", "lane", "council", "board", "school", "history"),
            *("treasurer", "clerk", "manual", "covenant", "record", "records", "secretary"),
            *("building", "conference", "hymnal", "of", "father", "fathers", "calendar"),
            *("service", "services", "bulletin", "members", "membership"),
        }
    ),
    "young": frozenset(
        {
            *("people", "peoples", "man", "men", "woman", "women", "ladies", "lady", "adult"),
            *("adults", "marrieds", "folks", "folk", "believers", "converts", "mothers"),
        }
    ),
    "stone": frozenset({"age", "wall", "walls"}),
    "king": frozenset({"james", "david", "solomon", "saul", "herod", "jesus", "of"}),
    "bishop": frozenset({"of"}),
    "elder": frozenset({"of"}),
    "day": frozenset({"school", "schools", "camp", "care", "nursery", "of"}),
    "love": frozenset({"feast", "feasts", "offering", "offerings"}),
    "white": frozenset({"house"}),
    "black": frozenset({"sea", "friday"}),
    "north": frozenset({"america", "carolina", "dakota", "africa", "korea", "sea", "pole", "side"}),
    "west": frozenset({"virginia", "indies", "germany", "africa", "coast", "side", "point"}),
    "cross": frozenset({"of"}),
    "temple": frozenset({"of", "mount"}),
    "lord": frozenset({"jesus", "god", "christ", "of"}),
    "christian": frozenset({"endeavor", "life", "faith", "church", "churches", "school"}),
    "good": frozenset({"friday", "news", "shepherd", "samaritan"}),
    "bell": frozenset({"tower"}),
    "hill": frozenset(),
    "field": frozenset(),
    "house": frozenset(),
    "hall": frozenset(),
    "book": frozenset(),
}
# "The Church family" are people, and so are "the Stone boys".
_FAMILY = frozenset(
    {
        *("family", "families", "boy", "boys", "girl", "girls", "brother", "brothers", "sister"),
        *("sisters", "children", "kids", "twins", "cousins", "couple", "clan", "household"),
        *("home", "house", "place", "farm", "ranch", "residence", "reunion", "estate"),
    }
)
_PEOPLE = frozenset(
    {
        *("mr", "mrs", "ms", "miss", "mister", "sir", "dr", "doctor", "professor", "prof", "rev"),
        *("reverend", "pastor", "elder", "bishop", "deacon", "brother", "bro", "sister", "sr"),
        *("uncle", "aunt", "grandpa", "grandma", "grandfather", "grandmother", "judge", "captain"),
    }
)
_ENDS = re.compile(r"[,;:!?]|(?<=\w\w)\.|(?<=\d)\.")  # not after an initial


def is_common(last: str) -> bool:
    return last in _COMMON


@dataclass(frozen=True)
class _Known:
    firsts: frozenset[str]
    lasts: frozenset[str]

    def is_first(self, word: str) -> bool:
        """Or an initial of one."""
        return word in self.firsts or (len(word) == 1 and any(o[0] == word for o in self.firsts))


class Harmless:
    def __init__(self, subjects: Iterable[Subject]) -> None:
        self._known = {
            one.id: _Known(
                frozenset(
                    word for name in every_name(one) for word in plain(parts(name)[0]).split()
                ),
                frozenset(last_names(one)),
            )
            for one in subjects
            if has_one(one)
        }

    def is_so(self, subject_id: int, line: str, start: int, end: int) -> bool:
        """Whether the name of this person, which stands here in the line, is no name here."""
        known, said = self._known[subject_id], plain(line[start:end])
        before, after = line[:start], line[end:]
        if said in known.lasts:
            return said in _COMMON and self._is_thing(known, said, before, after)
        if said not in known.firsts:
            return False
        return not _is_beside(known, before, after) and _is_sacred(said, before, after)

    def _is_thing(self, known: _Known, said: str, before: str, after: str) -> bool:
        earlier = plain(before).split()[-2:]
        if any(map(known.is_first, earlier)) or (earlier and earlier[-1] in _PEOPLE):
            return False
        follows = (plain(after[:60]).split() or [""])[0] if after[:1].isspace() else ""
        if follows in _COMMON[said]:
            return True
        return re.search(r"\b[Tt]he\s+\Z", before) is not None and follows not in _FAMILY

    def is_thing_in(self, subject_id: int, last: str, name: str, *, is_tagged: bool) -> bool:
        """Whether this last name is no name in that of a record, both in plain words. A tag for the
        record on "the Church" says already what that is."""
        if last not in _COMMON:
            return False
        known, words = self._known[subject_id], name.split()
        for at, word in enumerate(words):
            if word != last:
                continue
            if at > 0 and known.is_first(words[at - 1]):
                return False
            follows = words[at + 1] if at + 1 < len(words) else ""
            is_led = at == 0 or (at == 1 and words[0] == "the")
            is_alone = at == 1 and not follows  # "The Church"
            if is_led and not is_alone and not is_tagged and follows not in _COMMON[last]:
                return False
        return True


def _is_beside(known: _Known, before: str, after: str) -> bool:
    """Whether a last name of theirs is near enough to belong to it, as in "John B. Carter"."""
    near = [_ENDS.split(before)[-1].split()[-2:], _ENDS.split(after)[0].split()[:3]]
    words = {word for some in near for each in some for word in plain(each).split()}
    return any(word in words for last in known.lasts for word in last.split()[-1:])


def _is_sacred(said: str, before: str, after: str) -> bool:
    if _SACRED.search(before):
        return True
    if said in _BOOKS and (_CHAPTER.match(after) or _ITS_GOSPEL.match(after)):
        return True
    number = _NUMBER_BEFORE.search(before)
    if number is None or said not in _NUMBERED:
        return False
    # "First John came in" can be about who was the first to come.
    is_first = number[1] == "First" and _BEGINS.search(before[: number.start()])
    return not (is_first and re.match(r"\s+[^\W\d_]", after))
