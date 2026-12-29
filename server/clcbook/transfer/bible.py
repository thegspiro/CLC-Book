"""Verses of the Bible, which has no source of its own in a book."""

import re

_BIBLE = (
    r"(?:Gen(?:esis)?|Exod(?:us)?|Lev(?:iticus)?|Num(?:bers)?|Deut(?:eronomy)?|Josh(?:ua)?|"
    r"Judg(?:es)?|Ruth|Sam(?:uel)?|Kings|Kgs|Chron(?:icles)?|Ezra|Neh(?:emiah)?|Esther|Job|"
    r"Ps(?:alms?|a)?|Prov(?:erbs)?|Eccl(?:esiastes)?|Song of Solomon|Isa(?:iah)?|Jer(?:emiah)?|"
    r"Lam(?:entations)?|Ezek(?:iel)?|Dan(?:iel)?|Hos(?:ea)?|Joel|Amos|Obad(?:iah)?|Jonah|"
    r"Mic(?:ah)?|Nah(?:um)?|Hab(?:akkuk)?|Zeph(?:aniah)?|Hag(?:gai)?|Zech(?:ariah)?|"
    r"Mal(?:achi)?|Matt(?:hew)?|Mark|Luke|John|Acts|Rom(?:ans)?|Cor(?:inthians)?|"
    r"Gal(?:atians)?|Eph(?:esians)?|Phil(?:ippians|emon)?|Col(?:ossians)?|"
    r"Thess(?:alonians)?|Tim(?:othy)?|Tit(?:us)?|Heb(?:rews)?|James|Jas|Pet(?:er)?|Jude|"
    r"Rev(?:elation)?)\b\.?"
)
BIBLE_BEFORE = re.compile(rf"\b{_BIBLE}\s?$")
_VERSES = re.compile(
    rf"(?:\b(?:[1-3]|I{{1,3}})\s?)?\b{_BIBLE}\s?\d{{1,3}}:\d{{1,3}}"
    r"(?:\s?[-\u2013,;]\s?\d{1,3}(?::\d{1,3})?(?!\s?[A-Za-z])){0,20}"
)
_VERSION = r"\b(?:KJV|NKJV|NIV|ESV|NASB|RSV|NRSV|NLT|ASV|AMP|CSB|HCSB|CEV|TLB|MSG)\b"
_BESIDE = re.compile(rf"\b(?:see(?: also)?|cf|and)\b|{_VERSION}", re.IGNORECASE)
_TYPED_OUT = re.compile(r"^\s?[\"\u201c\u201d][^\"\u201c\u201d]+[\"\u201c\u201d]")


def is_only_bible(words: str) -> bool:
    """Whether it names verses, or has one typed out with the translation that it is from."""
    rest, count = _VERSES.subn("", words)
    if quoted := _TYPED_OUT.match(rest):
        rest = rest[quoted.end() :]
        count += len(re.findall(_VERSION, rest))
    return count > 0 and re.search(r"\w", _BESIDE.sub("", rest)) is None
