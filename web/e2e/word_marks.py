"""Writes a made-up book in Word with marks for its index to the path it is given, for
index-marks.spec.ts. With a number behind it the book has so many names more.

Run it with the server and its tests on PYTHONPATH.
"""

import sys
from pathlib import Path

from tests.word_files import field, index, note_ref, par, run, word_file

body = (
    par("The rented hall", "Heading1")
    + par(
        run("It rained all day. Then ")
        + run("Thomas Avery", "<w:b/>")
        + index("Avery, Thomas")
        + run(" brought a piano to the hall on Hill Street")
        + index("Hill Street Hall")
        + run(", and nobody could say afterwards how he had done it.")
    )
    + par("The winter", "SectionHead")
    + par(
        run("Avery")
        + index("Avery, Thomas:first winter")
        + field(' XE "Brother Tom" \\t "See Avery, Thomas" ')
        + run(" kept the stove going, and the mortar")
        + index("mortar")
        + run(" took a week to dry.")
        + note_ref(1)
    )
    + par(run("The mill") + index("Avery, Ruth"), "Heading1")
    + par(
        run("Ruth Avery")
        + index("Avery, Ruth")
        + run(" kept the books of the mill for eleven years, and wrote in pencil only.")
    )
)
FIRST = ("Ann", "Cy", "Dan", "Eve", "Joe", "Zoe")
LAST = ("Avery", "Roe", "Poe", "Doe", "Simek", "van der Berg")
for number in range(int(sys.argv[2]) if len(sys.argv) > 2 else 0):
    first, last = FIRST[number % 6], LAST[(number // 6 + number) % 6]
    said, entry = f"{first} {last}", f"{last}, {first}"
    if number % 5 == 4:
        said = entry = ("Springfield, Ohio", "Hill Street Mission", "ordination", "The Lantern")[
            number // 5 % 4
        ] + (f" {number}" if number >= 20 else "")
    body += par(run(f"In week {number + 1} they wrote to {said}") + index(entry) + run(" again."))
notes = {1: par(run("So Ann Roe") + index("Ann Roe") + run(" told it."))}
Path(sys.argv[1]).write_bytes(word_file(body, notes).getvalue())
