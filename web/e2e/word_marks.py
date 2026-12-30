"""Writes a made-up book in Word with marks for its index to the path it is given, for
index-marks.spec.ts.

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
notes = {1: par(run("So Ann Roe") + index("Ann Roe") + run(" told it."))}
Path(sys.argv[1]).write_bytes(word_file(body, notes).getvalue())
