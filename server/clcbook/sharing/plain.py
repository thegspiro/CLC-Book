"""Names in plain words, as they are compared."""

import re

from clcbook.models import Subject
from clcbook.subjects.names import parts
from clcbook.writing.mentions import evened


def plain(words: str) -> str:
    """Words as they are compared, with one space between them and no signs."""
    return " ".join(re.findall(r"\w+", evened(words)[0].lower()))


def every_name(subject: Subject) -> list[str]:
    return [subject.name, *(other["name"] for other in subject.others)]


def last_names(subject: Subject) -> set[str]:
    """In plain words. One name of somebody can have another last name than the others."""
    return {plain(parts(name)[1]) for name in every_name(subject)} - {""}


def is_in(some: str, words: str) -> bool:
    return bool(some) and f" {some} " in f" {words} "
