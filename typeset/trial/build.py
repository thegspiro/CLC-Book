"""Build the trial chapter: `python build.py OUTDIR` writes both reading copies."""

import io
import sys
import tempfile
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal

import typst
from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
FONT_DIR = HERE.parent / "fonts"
DPI = 300


def _sky(width: int, height: int, top: int, bottom: int) -> Image.Image:
    ramp = Image.linear_gradient("L").resize((width, height))
    return ramp.point(lambda v: top + (bottom - top) * v // 255)


def _feed_store() -> Image.Image:
    w, h = int(6.25 * DPI), int(4.3 * DPI)
    img = _sky(w, h, 150, 222)
    d = ImageDraw.Draw(img)
    d.rectangle((0, h - 190, w, h), fill=105)  # street
    d.rectangle((430, 420, 1350, h - 190), fill=88)  # store
    d.polygon([(390, 420), (890, 190), (1390, 420)], fill=55)
    for x in range(470, 1330, 46):  # clapboards
        d.line((x, 430, x, h - 195), fill=74, width=4)
    for x in (540, 800, 1060):  # upper windows
        d.rectangle((x, 500, x + 150, 700), fill=210, outline=40, width=14)
        d.line((x + 75, 500, x + 75, 700), fill=40, width=9)
    d.rectangle((520, 760, 1260, 860), fill=205)  # sign board
    for x in range(570, 1200, 90):
        d.rectangle((x, 785, x + 55, 835), fill=60)
    d.rectangle((760, 900, 1010, h - 190), fill=40)  # door
    for i in range(14):  # outside stair
        x, y = 1350 + i * 30, 720 + i * 27
        d.rectangle((x, y, x + 95, y + 14), fill=45)
    d.line((1360, 640, 1810, 1040), fill=45, width=10)
    d.line((440, 450, 250, 450), fill=45, width=22)  # hoist beam
    d.line((270, 450, 270, 720), fill=45, width=6)
    d.rectangle((215, 720, 325, 830), fill=70)
    return img


def _frame() -> Image.Image:
    w, h = int(4.5 * DPI), 3 * DPI
    img = _sky(w, h, 196, 236)
    d = ImageDraw.Draw(img)
    d.rectangle((0, 700, w, h), fill=128)  # ground
    for x in range(20, w, 75):  # stacked stone
        d.ellipse((x, 728 + x % 40, x + 62, 772 + x % 40), fill=100)
    for x in range(190, 1180, 120):  # studs
        d.rectangle((x, 330, x + 22, 700), fill=62)
    d.rectangle((180, 310, 1192, 345), fill=50)
    d.rectangle((180, 690, 1192, 722), fill=50)
    for x in range(190, 950, 240):  # rafters
        d.line((x, 318, x + 240, 140), fill=56, width=18)
        d.line((x + 240, 140, min(x + 480, 1180), 318), fill=56, width=18)
    d.line((430, 140, 1150, 140), fill=56, width=20)
    for offset in (0, 80):  # ladder
        d.line((1140 + offset, 740, 1070 + offset, 260), fill=40, width=12)
    for i in range(10):
        y = 700 - i * 44
        d.line((1135 - i * 6, y, 1215 - i * 6, y), fill=40, width=9)
    return img


def _portrait() -> Image.Image:
    w, h = int(2.25 * DPI), int(2.8 * DPI)
    img = _sky(w, h, 205, 150)
    d = ImageDraw.Draw(img)
    d.ellipse((75, 500, 600, 1150), fill=50)  # shoulders
    d.rectangle((285, 420, 390, 540), fill=170)  # neck
    d.ellipse((195, 130, 480, 330), fill=62)  # hair
    d.ellipse((210, 180, 465, 500), fill=188)  # face
    d.ellipse((265, 90, 410, 215), fill=62)  # bun
    d.polygon([(285, 530), (337, 640), (390, 530)], fill=225)  # collar
    for x in (275, 375):
        d.ellipse((x, 310, x + 24, 326), fill=60)
    d.arc((300, 385, 375, 430), 20, 160, fill=80, width=6)
    return img


def _png(img: Image.Image) -> bytes:
    buffer = io.BytesIO()
    img.save(buffer, "PNG", dpi=(DPI, DPI))
    return buffer.getvalue()


def build(layout: Literal["draft", "print"], out: Path, *, markers: bool = False) -> None:
    """Typeset the trial to `out`. `markers` adds the words the tests search for.

    Any Typst warning stops the build: a missing font and a layout that did not
    converge are both only warnings to Typst.
    """
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        for name in ("book.typ", "index.typ"):
            (root / name).write_bytes((HERE / name).read_bytes())
        for name, draw in (("feedstore", _feed_store), ("frame", _frame), ("portrait", _portrait)):
            (root / f"{name}.png").write_bytes(_png(draw()))
        pdf, warnings = typst.compile_with_warnings(
            root / "book.typ",
            root=root,
            font_paths=[FONT_DIR],
            ignore_system_fonts=True,
            sys_inputs={"layout": layout, "markers": "yes" if markers else "no"},
            timestamp=datetime(2026, 12, 27, tzinfo=UTC),
        )
    if warnings:
        raise RuntimeError("Typst warned: " + "; ".join(w.message for w in warnings))
    Path(out).write_bytes(pdf)


def main(argv: list[str]) -> None:
    if len(argv) != 1:
        raise SystemExit("usage: python build.py OUTDIR")
    outdir = Path(argv[0])
    outdir.mkdir(parents=True, exist_ok=True)
    for layout in ("draft", "print"):
        started = time.perf_counter()
        build(layout, outdir / f"trial-{layout}.pdf")
        print(f"trial-{layout}.pdf built in {time.perf_counter() - started:.2f} s")


if __name__ == "__main__":
    main(sys.argv[1:])
