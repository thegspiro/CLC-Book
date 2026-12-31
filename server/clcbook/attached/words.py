"""Words out of files, as the database can keep them."""

import codecs
import unicodedata


class ReadingError(Exception):
    """A file that cannot be read. The screen has words for the code."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def decoded(data: bytes) -> str:
    """What is in a file of plain text. Old programs write Windows letters and do not say so."""
    if data.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
        return data.decode("utf-16", errors="replace")
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return data.decode("cp1252", errors="replace")


def clean(words: str) -> str:
    """Without what is no text, with one kind of line end, and with nothing around it."""
    words = words.replace("\r\n", "\n").replace("\r", "\n").replace("\xa0", " ")
    kept = "".join(
        char
        for char in words
        if char in "\n\t" or unicodedata.category(char) not in ("Cc", "Cs", "Co", "Cn")
    )
    return "\n".join(line.rstrip() for line in kept.split("\n")).strip()
