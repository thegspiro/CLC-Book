"""Writes a made-up book in Word to the path it is given, for import.spec.ts.

Run it with the server and its tests on PYTHONPATH.
"""

import random
import sys
from pathlib import Path

from tests.word_files import index, note_ref, par, picture, png, run, word_file


def styled(words: str, style: str = "") -> str:
    """What is between two _ is in italics."""
    parts = words.split("_")
    runs = (run(part, "<w:i/>" * (at % 2)) for at, part in enumerate(parts) if part)
    return par("".join(runs), style)


notes: dict[int, str] = {}


def noted(words: str, note: str) -> str:
    notes[len(notes) + 1] = styled(note)
    return run(words) + note_ref(len(notes))


def chapter(title: str, lines: list[tuple[str, str]], more: str = "") -> str:
    said = "".join(par(noted(words, note) + run(".")) for words, note in lines)
    return par(title, "Heading1") + said + more


BARNS = "John Smith, _Barns of the North_ (Dunmere: Mill Press, 1950), "
WINTERS = "Ann Roe, “Winters on the Lake,” _Journal of Small Towns_ 12, no. 3 (1978): "
first = [
    ("Nobody expected the hall to last", BARNS + "45."),
    ("The roof was mended twice", "Smith, _Barns_, 47."),
    ("By then the lake had frozen over", WINTERS + "101."),
    ("Ruth kept the accounts", "I heard this from my father."),
    ("The stove came from the mill", "Smyth, _Barns_, 48."),
    ("They paid for it in apples", "Smith, _Barns_, 50. She was there when it burned."),
    ("The minister walked nine miles", "Ibid."),
    ("It is said that he sang all the way", "Verse 4 of the old song, as sung in Dunmere"),
]
many = [(f"In week {week} they met again", f"Smith, _Barns_, {60 + week}.") for week in range(1, 30)]
last = [
    ("The new building stood on the hill", "Jane Doe, _Weirs and Bridges_ (Dunmere: Mill Press, 1970), 9."),
    ("The bell was lent", "This is only my own recollection of that day."),
]
body = (
    chapter("A rented hall", first, par(run("They bought the land in ## year ## for a song.")))
    + chapter("The long winter", many, par(picture()) + par("The hall in the snow", "Caption"))
    + par("", "Heading1")
    + "".join(par(noted(words, note) + run(".")) for words, note in last)
    + par(run("The mortar") + index("Mortar") + run(" took a week to dry. ##"))
    + par("Thanks", "PlainTitle")
    + par("To everyone in Dunmere who opened a drawer for me.")
    + par("Bibliography", "PlainTitle")
    + styled("Smith, John. _Barns of the North_. Dunmere: Mill Press, 1950.", "BibliographyText")
    + styled("Poe, Cy. Letters from the hill, kept by his niece", "BibliographyText")
)
# So that it is sent in several pieces.
weight = random.Random(7).randbytes(2_300_000)
file = word_file(
    body, notes, {"word/media/image1.png": png(300, 150), "word/media/weight.bin": weight}
)
Path(sys.argv[1]).write_bytes(file.getvalue())
