"""Makes small PDFs for the tests: pages with words, pages that are pictures of words, and pages
with nothing."""

import json
import tempfile
from pathlib import Path
from typing import Literal

import typst

FONTS = Path(__file__).parents[2] / "typeset" / "fonts"
_PAGE = {
    "words": "#pad(2cm)[{said}]",
    # As a scan has them: the words are only in a picture. The first page of it is drawn before.
    "scan": '#image("scan{n}.png", width: 21cm)',
    "empty": "#h(0pt)",
}


def pdf(*pages: tuple[str, str]) -> bytes:
    """Each page is its kind, which is "words", "scan", or "empty", with what it says."""
    files: dict[str, bytes] = {}
    sheets = []
    for n, (kind, said) in enumerate(pages):
        if kind == "scan":
            files[f"scan{n}.png"] = _made({"main.typ": _sheet(said).encode()}, "png")
        sheets.append(_PAGE[kind].format(said=f"#{json.dumps(said, ensure_ascii=False)}", n=n))
    main = _SETUP + "\n#pagebreak()\n".join(sheets)
    return _made({"main.typ": main.encode(), **files}, "pdf")


_SETUP = """#set page(width: 21cm, height: 29.7cm, margin: 0cm)
#set text(font: "Source Serif 4", size: 14pt)
"""


def _sheet(said: str) -> str:
    return _SETUP + f"#pad(2cm)[#{json.dumps(said, ensure_ascii=False)}]"


def _made(files: dict[str, bytes], kind: Literal["pdf", "png"]) -> bytes:
    with tempfile.TemporaryDirectory() as name:
        for file, content in files.items():
            (Path(name) / file).write_bytes(content)
        main = Path(name) / "main.typ"
        made = typst.compile(str(main), format=kind, font_paths=[str(FONTS)], ppi=200)
    assert isinstance(made, bytes)
    return made
