"""What can be attached to a source. What a file is, its first bytes say, and never its name."""

import codecs
import re
from typing import Literal

Kind = Literal["text", "recording", "transcript"]

# How each is served. A browser may not guess: app.py sends nosniff.
MEDIA_TYPES = {
    "pdf": "application/pdf",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "txt": "text/plain; charset=utf-8",
    "srt": "text/plain; charset=utf-8",
    "vtt": "text/plain; charset=utf-8",
    "mp3": "audio/mpeg",
    "m4a": "audio/mp4",
    "wav": "audio/wav",
    "flac": "audio/flac",
    "ogg": "audio/ogg",
}
# What a browser may show or play by itself. All others are only downloaded.
SHOWN = frozenset({"pdf", "mp3", "m4a", "wav", "flac", "ogg"})

_MARKS = (codecs.BOM_UTF8, codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)
# A time as both kinds of transcript have it, up to its arrow.
_ARROW = re.compile(rb"\d{1,2}\s*:\s*\d{2}\s*[.,]\s*\d{1,3}\s*-->")


def of_text(first: bytes) -> str | None:
    if b"%PDF-" in first[:1024]:  # some programs put something of their own before it
        return "pdf"
    if first.startswith(b"PK\x03\x04"):
        return "docx"
    if first.startswith(b"{\\rtf"):  # its words stand between signs that nobody wants to read
        return None
    return "txt" if _is_words(first) else None


def of_recording(first: bytes) -> str | None:
    if first.startswith(b"ID3"):
        return "mp3"
    if first.startswith(b"RIFF") and first[8:12] == b"WAVE":
        return "wav"
    if first.startswith(b"fLaC"):
        return "flac"
    if first.startswith(b"OggS"):
        return "ogg"
    if first[4:8] == b"ftyp":  # also a film, of which a browser then plays the sound
        return "m4a"
    # The first frame of an MP3 with nothing before it: 11 bits, a version, and layer 3.
    if len(first) > 2 and first[0] == 0xFF and first[1] & 0xE6 == 0xE2 and first[1] & 0x18 != 0x08:
        return "mp3"
    return None


def of_transcript(first: bytes) -> str | None:
    if not _is_words(first):
        return None
    plain = first.replace(b"\0", b"")  # UTF-16 has one beside each of these signs
    if re.match(rb"(?:\xef\xbb\xbf|\xff\xfe|\xfe\xff)?WEBVTT(?:\s|$)", plain):
        return "vtt"
    return "srt" if _ARROW.search(plain) else None


def _is_words(first: bytes) -> bool:
    if first.startswith(_MARKS):
        return True
    return bool(first) and not re.search(rb"[\x00-\x08\x0e-\x1a\x1c-\x1f]", first)
