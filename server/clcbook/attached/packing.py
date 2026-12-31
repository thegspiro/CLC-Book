"""The files of the sources, for the file of everything: what was sent, and beside it the words of
those that say more on the site than in the file itself."""

from collections.abc import Callable, Iterator
from contextlib import AbstractContextManager
from dataclasses import dataclass
from pathlib import Path

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from clcbook.attached import store, transcripts
from clcbook.models import Source, SourceFile, SourcePart, SourcePassage
from clcbook.subjects.in_words import source_in_words

type Reading = Callable[[], AbstractContextManager[Session]]


@dataclass(frozen=True)
class Attached:
    source: str  # what its folder is called
    source_id: int
    file_name: str
    extension: str
    path: Path
    sha256: bytes
    # The words as they are on the site. None if they are those of the file. Read one at a time,
    # when they are wanted: all of them together may not fit into the memory.
    words: Callable[[], bytes] | None = None
    words_ending: str = ""


def every(db: Session, data_dir: Path, reading: Reading) -> list[Attached]:
    """Those that were not removed, of sources that were not either."""
    says_more = set(
        db.scalars(
            select(SourcePart.file_id)
            .where(or_(SourcePart.was.is_not(None), SourcePart.scan == "read"))
            .distinct()
        )
    )
    rows = db.execute(
        select(SourceFile, Source)
        .join(Source, Source.id == SourceFile.source_id)
        .where(SourceFile.removed_at.is_(None), Source.removed_at.is_(None))
        .order_by(Source.id, SourceFile.id)
    )
    return [_packed(file, source, data_dir, reading, file.id in says_more) for file, source in rows]


def _packed(
    file: SourceFile, source: Source, data_dir: Path, reading: Reading, says_more: bool
) -> Attached:
    file_id = file.id  # the session is closed when the words are read

    def words() -> bytes:
        with reading() as db:
            return written(db, file_id)

    return Attached(
        source_in_words(source),
        source.id,
        file.file_name,
        file.extension,
        store.path_of(data_dir, file),
        file.sha256,
        words if says_more else None,
        ", corrected.vtt" if file.kind == "transcript" else ", its words.txt",
    )


def written(db: Session, file_id: int) -> bytes:
    file = store.get(db, file_id)
    parts = db.scalars(
        select(SourcePart).where(SourcePart.file_id == file_id).order_by(SourcePart.n)
    )
    if file.kind == "transcript":
        lines = (
            transcripts.Line(part.starts_ms or 0, part.ends_ms or 0, part.words)
            for part in parts
            if part.words
        )
        return transcripts.written(lines).encode()
    return "\n\n".join(_pages(file, list(parts))).encode() + b"\n"


def _pages(file: SourceFile, parts: list[SourcePart]) -> Iterator[str]:
    for part in parts:
        if file.has_pages:
            printed = file.first_page + part.n
            # What comes before page 1 has no number of its own.
            yield f"--- Page {printed} ---" if printed > 0 else f"--- Sheet {part.n + 1} ---"
        if part.words:
            yield part.words


def _time(seconds: int) -> str:
    """As in a footnote, such as 12:34 or 1:02:03."""
    hours, minutes = seconds // 3600, seconds // 60 % 60
    return (f"{hours}:{minutes:02}" if hours else f"{minutes}") + f":{seconds % 60:02}"


def passages(db: Session) -> bytes | None:
    """The passages of recordings, as a text: what was said, and the private notes. None if there
    are none. Those of a recording that was removed are in it, as footnotes still cite them."""
    rows = db.execute(
        select(SourcePassage, SourceFile.file_name, Source)
        .join(SourceFile, SourceFile.id == SourcePassage.file_id)
        .join(Source, Source.id == SourceFile.source_id)
        .where(SourcePassage.removed_at.is_(None), Source.removed_at.is_(None))
        .order_by(Source.id, SourceFile.id, SourcePassage.starts, SourcePassage.ends)
    ).all()
    if not rows:
        return None
    said = []
    for passage, file_name, source in rows:
        times = f"{_time(passage.starts)}\u2013{_time(passage.ends)}"
        said.append(f"{source_in_words(source)}\n{file_name}, {times}")
        if passage.words:
            said.append(f"What was said:\n{passage.words}")
        if passage.note:
            said.append(f"Notes:\n{passage.note}")
        said.append("----")
    return "\n\n".join(said[:-1]).encode() + b"\n"
