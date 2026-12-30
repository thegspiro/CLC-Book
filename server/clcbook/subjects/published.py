"""The published name of a person, and every way in which the real one can be said."""

from collections.abc import Iterator

from clcbook.models import Subject
from clcbook.sources.fields import Json
from clcbook.subjects.names import parts, spoken


def has_one(subject: Subject) -> bool:
    return bool(subject.published) and subject.merged_into is None


def _plural(name: str) -> str:
    return name + ("es" if name.casefold().endswith(("s", "x", "z", "ch", "sh")) else "s")


def _initials(given: str) -> str:
    return "".join(f"{word[0]}." for word in given.split())


def _ways(real: str, published: str) -> Iterator[tuple[str, str]]:
    """How the one can be said, and the same way to say the other. The whole name comes first."""
    yield real, published
    yield spoken(real), spoken(published)
    given, last, _ = parts(real)
    new_given, new_last, _ = parts(published)
    first, new_first = given.split()[0], new_given.split()[0]
    more = given.split()[1:]
    if last:
        # "Hale" alone, if that is all there is, stands for each part of the name.
        yield f"{given} {last}", f"{new_given} {new_last}".strip()
        yield f"{first} {last}", f"{new_first} {new_last}".strip()
        if more:
            yield f"{first} {more[0][0]}. {last}", f"{new_first} {new_last}".strip()
            short = f"{_initials(new_given)} {new_last}" if new_last else new_first
            yield f"{_initials(given)} {last}", short
        yield f"{first[0]}. {last}", f"{new_first[0]}. {new_last}" if new_last else new_first
        yield last, new_last or new_first
        yield _plural(last), _plural(new_last or new_first)
    yield given, new_given
    yield first, new_first
    if more and last:
        yield _initials(given), _initials(new_given)


def forms(subject: Subject) -> dict[str, str]:
    """Each way to say the real name of somebody, and what is printed for it. What was given for
    another name goes before what follows from the name itself."""
    given = [(other["name"], other["published"]) for other in subject.others if has_stand_in(other)]
    every = [(subject.name, subject.published), *given]
    found: dict[str, str] = {}
    for real, published in every:
        for one, new in ((real, published), (spoken(real), spoken(published))):
            found.setdefault(one, new)
    for real, published in every:
        for one, new in _ways(real, published):
            found.setdefault(one, new)
    return found


def has_stand_in(other: Json) -> bool:
    """Whether something stands in for this other name of somebody."""
    return bool(other.get("published"))


def names_said(subject: Subject) -> list[str]:
    """What Find mentions looks for. With a published name, the first and the last name alone too:
    each would give the real name away."""
    names = [subject.name, *(other["name"] for other in subject.others)]
    return [*names, *filter(is_telling, forms(subject))] if has_one(subject) else names


def is_telling(form: str) -> bool:
    """One letter is no name."""
    return sum(char.isalpha() for char in form) > 1
