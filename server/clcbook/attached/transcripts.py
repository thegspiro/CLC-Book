"""Transcripts with times: SRT and WebVTT, which programs write in many ways of their own."""

import html
import re
from collections.abc import Iterable
from dataclasses import dataclass

from clcbook.attached.words import ReadingError, clean, decoded

MOST_LINES = 50_000
MOST_LETTERS = 10_000  # in one line
LAST_MS = 2**31 - 1  # the largest number that the column holds, nearly 600 hours
_TIME = r"(?:(\d{1,4})\s*:\s*)?(\d{1,2})\s*:\s*(\d{1,2})\s*[.,]\s*(\d{1,3})"
_TIMES = re.compile(rf"\s*{_TIME}\s*-->\s*{_TIME}(?:\s.*)?")
# None of these may look twice at the same signs: a file can have millions of them in a row.
_SPEAKER = re.compile(r"<v(?:\.[^\s<>]*)?\s([^<>]*)>")
_TAG = re.compile(r"</?[a-zA-Z][^<>]*>|<\d[\d:.]*>|\{\\[^{}]*\}")


@dataclass(frozen=True)
class Line:
    starts_ms: int
    ends_ms: int
    words: str


def _milliseconds(hours: str | None, minutes: str, seconds: str, rest: str) -> int:
    whole = (int(hours or 0) * 60 + int(minutes)) * 60 + int(seconds)
    return whole * 1000 + int(rest.ljust(3, "0"))


def read(data: bytes) -> list[Line]:
    """In the order of their times. Those with no words are left out."""
    lines = decoded(data).replace("\r\n", "\n").replace("\r", "\n").split("\n")
    # After an empty line, WebVTT can have notes and styles. In SRT it can only be more words.
    ends_when_empty = lines[0].startswith("WEBVTT")
    found: list[Line] = []
    at = 0
    while at < len(lines):
        times = _TIMES.fullmatch(lines[at])
        at += 1
        if times is None:
            continue
        starts, ends = _milliseconds(*times.groups()[:4]), _milliseconds(*times.groups()[4:])
        if ends > LAST_MS or starts > LAST_MS:
            raise ReadingError("not_transcript")
        said: list[str] = []
        # Some programs leave the empty line out, and then the next times end it.
        while at < len(lines) and not _TIMES.fullmatch(lines[at]):
            if ends_when_empty and not lines[at].strip():
                break
            said.append(lines[at])
            at += 1
        if said and at < len(lines) and lines[at].strip() and said[-1].strip().isdecimal():
            said.pop()  # the number of the next one, which stands right before its times
        if words := _plain(said):
            found.append(Line(starts, max(starts, ends), words[:MOST_LETTERS]))
    if not found:
        raise ReadingError("not_transcript")
    if len(found) > MOST_LINES:
        raise ReadingError("too_long")
    return sorted(found, key=lambda line: line.starts_ms)


def _plain(said: list[str]) -> str:
    joined = _SPEAKER.sub(lambda found: f"{found[1].strip()}: ", "\n".join(said))
    return " ".join(clean(html.unescape(_TAG.sub("", joined))).split())


def _written(ms: int) -> str:
    seconds, rest = divmod(ms, 1000)
    return f"{seconds // 3600:02}:{seconds // 60 % 60:02}:{seconds % 60:02}.{rest:03}"


def written(lines: Iterable[Line]) -> str:
    """As WebVTT, which every program of today reads."""
    said = [
        f"{_written(line.starts_ms)} --> {_written(line.ends_ms)}\n"
        + html.escape(" ".join(line.words.split()), quote=False)
        for line in lines
    ]
    return "\n\n".join(["WEBVTT", *said]) + "\n"
