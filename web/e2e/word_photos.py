"""Writes a made-up book in Word with pictures to the path it is given, for word-photos.spec.ts.

Run it with the server and its tests on PYTHONPATH.
"""

import io
import sys
import zipfile
from pathlib import Path

from PIL import Image, ImageDraw
from tests.word_files import note_ref, par, picture, run, word_file


def drawn(number: int, width: int, height: int) -> bytes:
    """A landscape, another one for each number."""
    image = Image.new("RGB", (width, height), (170 - 20 * number, 190, 210))
    pen = ImageDraw.Draw(image)
    pen.rectangle((0, height * 2 // 3, width, height), fill=(90, 110 + 15 * number, 70))
    side = height // 3
    pen.rectangle((side * (number + 1) // 2, side, side * (number + 3) // 2, side * 2), fill="#742")
    file = io.BytesIO()
    image.save(file, "PNG")
    return file.getvalue()


SIZES = [(1800, 1200), (480, 320), (300, 420), (640, 400), (500, 300)]
FIRST = "The hall was built in one summer by everybody who could hold a hammer."
SECOND = "Nobody had asked the county, and the county never came to look at it."
PIANO = "The piano came by sled over the lake, and nobody could say afterwards how."
WINTER = "The second winter was longer than the first, and the river froze to the mill."
MILL = "The mill stood empty for a year before the brothers bought it at an auction."


def shown(n: int) -> str:
    """The first is as wide as the text, and the others are narrow."""
    its = picture(f"rPic{n}")
    if n == 0:
        its = its.replace('cx="1828800" cy="914400"', 'cx="4572000" cy="3048000"')
    return par(its)


body = (
    par("The hall", "Heading1")
    + (par(FIRST) + shown(0) + par("The hall in its first spring", "Caption") + par(SECOND))
    + (par(PIANO) + shown(1) + par("The sled on the lake", "Caption"))
    + (par(WINTER) + shown(2))
    + par("The mill", "Heading1")
    + par(run(MILL) + note_ref(1))
    + (shown(3) + par("The mill before the auction", "Caption"))
)
notes = {1: par(run("The brothers told it.") + picture("rPic4"))}
links = {f"rPic{n}": ("image", f"media/p{n}.png") for n in range(len(SIZES))}
media: dict[str, str | bytes] = {
    f"word/media/p{n}.png": drawn(n, *size) for n, size in enumerate(SIZES)
}
file = word_file(body, notes, media, links)
with zipfile.ZipFile(file, "a") as archive:  # a picture in a note has its place told there
    related = archive.read("word/_rels/document.xml.rels")
    archive.writestr("word/_rels/footnotes.xml.rels", related)
Path(sys.argv[1]).write_bytes(file.getvalue())
