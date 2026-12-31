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
# Who else can be in "the apostles Paul and John".
_SAINTS = _BOOKS | {
    *("paul", "andrew", "philip", "thomas", "bartholomew", "simon", "barnabas", "silas"),
    *("stephen", "matthias", "elijah", "elisha", "nathan"),
}

# Before the name.
_SACRED = re.compile(
    r"(?<!\w)(?:"
    r"(?:(?:[Gg]ospel|Book)\s+(?:of|according\s+to)|[Ee]pistle\s+(?:of|to))"
    r"\s+(?:(?:St\.?|Saint)\s+)?"
    r"|(?:[Aa]postle|[Pp]rophet|St\.?|Saint)\s+"
    r")\Z"
)
# After what says that there are several, others can come first. "The apostles taught, and John" and
# "Peter and Paul, and John" are none of these.
_SEVERAL = re.compile(
    r"(?<!\w)(?:(?:[Gg]ospels|[Ee]pistles)\s+(?:of|to|according\s+to)|[Aa]postles|[Pp]rophets"
    r"|Sts\.?|Saints)\s+(?P<others>(?:\w+,\s+)*(?:\w+,?\s+and\s+)?)\Z"
)
_GOES_ON = re.compile(r",|\s+and\b")
# In "Main St. John came" it is a street.
_STREET = re.compile(r"\b(?!(?:In|At|On|From|The|To|And|Near|By|Of)\b)[^\W\d_a-z]\w*\s+St\.?\s+\Z")
_BEGINS = re.compile(r"(?:\A|[.!?:\u201c\"])\s*\Z")
_NO_COUNT = (
    r"(?!\s*(?:years?|months?|weeks?|days?|hours?|minutes?|times?|miles?|acres?|others"
    r"|dollars|cents|children|sons|daughters|men|women|people|o\W?clock|a\.?m|p\.?m)\b)"
)
_CHAPTER = re.compile(rf"\s+\d{{1,2}}(?![\d/]){_NO_COUNT}")
_VERSE = re.compile(rf"\s+\d{{1,2}}:\d{{1,3}}(?!\d){_NO_COUNT}")
# "1 John 4", but not "On May 3 John" or "World War II John".
_NUMBER_BEFORE = re.compile(r"(?<![\w.,:])(?:1st|2nd|3rd|[123]|II?I?)\s+\Z")
_ORDINAL_BEFORE = re.compile(r"(?<![\w.,:])(First|Second|Third)\s+\Z")
_OF_A_NUMBER = re.compile(
    r"\b(?:Jan|Feb|Mar|Apr|May|June?|July?|Aug|Sep|Sept|Oct|Nov|Dec|January|February|March|April"
    r"|August|September|October|November|December|War|[Aa]ge|[Aa]ged)\.?\s+\Z"
)
# Near "John 14" one of these says that it is no number of something else.
_BIBLE = re.compile(
    r"\b(?:Bible|[Ss]criptures?|Gospels?|Testament|verses?|Epistles?|Psalms?|Genesis|Exodus"
    r"|Leviticus|Deuteronomy|Proverbs|Ecclesiastes|Romans|Corinthians|Galatians|Ephesians"
    r"|Philippians|Colossians|Thessalonians|Hebrews|Revelation)\b"
)
_NEAR = 60  # characters, in the same sentence
_SENTENCE_ENDS = re.compile(r"[.!?](?=\s|\Z)")
_ITS_GOSPEL = re.compile(r"['\u2019]s\s+(?:Gospel|Epistle)\b(?!\s+[^\W\d_a-z])")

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


def is_building(last: str) -> bool:
    """The one of these words that is said so often of something else that it needs no other word
    after it: "the Church". Any other could be a family, as in "the Stone barn"."""
    return last == "church"


def is_other_word(name: str) -> bool:
    """Whether this one word, in small letters, is a book of the Bible or a common word."""
    return name in _BOOKS or name in _COMMON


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
        if is_building(said):
            is_led = re.search(r"\b[Tt]he\s+\Z", before) is not None
            return follows in _COMMON[said] or (is_led and follows not in _FAMILY)
        # "Young men came" and "the Young People", but "the Young men" can be the sons of Mark.
        is_sure = after.lstrip()[:1].isupper() or _BEGINS.search(before) is not None
        return follows in _COMMON[said] and is_sure

    def is_thing_in(self, subject_id: int, last: str, name: str) -> bool:
        """Whether this last name is no name in that of a record, both in plain words."""
        if last not in _COMMON:
            return False
        known, words = self._known[subject_id], name.split()
        for at, word in enumerate(words):
            if word != last:
                continue
            if at > 0 and known.is_first(words[at - 1]):
                return False
            follows = words[at + 1] if at + 1 < len(words) else ""
            is_led = at == 1 and words[0] == "the"
            # "Springfield Church" and "The Church", but not "The Church Fund".
            is_one = is_building(last) and at > 0 and not (is_led and follows)
            if follows not in _COMMON[last] and not is_one:
                return False
        return True


def _is_beside(known: _Known, before: str, after: str) -> bool:
    """Whether a last name of theirs is near enough to belong to it, as in "John B. Carter"."""
    near = [_ENDS.split(before)[-1].split()[-2:], _ENDS.split(after)[0].split()[:3]]
    words = {word for some in near for each in some for word in plain(each).split()}
    return any(word in words for last in known.lasts for word in last.split()[-1:])


def _is_sacred(said: str, before: str, after: str) -> bool:
    if _SACRED.search(before) and not _STREET.search(before):
        return True
    if several := _SEVERAL.search(before):
        others = several["others"]
        is_last = not others or re.search(r"\band\s+\Z", others) is not None
        if {*plain(others).split()} <= _SAINTS | {"and"} and all(
            word[0].isupper() for word in others.split() if word != "and"
        ):
            return is_last or _GOES_ON.match(after) is not None
    if said not in _BOOKS:
        return False
    if _VERSE.match(after) or _ITS_GOSPEL.match(after):
        return True
    if said in _NUMBERED:
        if number := _NUMBER_BEFORE.search(before):
            is_of_it = _OF_A_NUMBER.search(before[: number.start()]) is None
            return is_of_it and _CHAPTER.match(after) is not None
        if number := _ORDINAL_BEFORE.search(before):
            # "First John, then Ann" can be about who was the first to come.
            is_first = _BEGINS.search(before[: number.start()]) is not None
            return not is_first and re.match(r"\s+[^\W\d_]", after) is None
    return _CHAPTER.match(after) is not None and _is_bible_near(before, after)


def _is_bible_near(before: str, after: str) -> bool:
    near = _SENTENCE_ENDS.split(before[-_NEAR:])[-1], _SENTENCE_ENDS.split(after[:_NEAR])[0]
    return any(_BIBLE.search(words) for words in near)
