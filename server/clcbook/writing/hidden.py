"""The pieces that went into others, and the one rule about them.

A piece that goes into another is not deleted, since its earlier versions hang on it, older steps
of the outline name it, and a window may still have words of it that are not here yet. It is
hidden: in the trash, with came_from {"joined": id, "heading": id}, no trashed_at, and no part in
the outline.

The rule: a hidden piece hangs on the piece that has its words now, which is one that can be seen,
in the outline or in the trash, and never one that is hidden too. It is there under a heading
that is in the text, or under null, which is the text before the first heading. Its versions are
listed there, and it goes for good only together with that piece.

Two things keep the rule, and every change of a text or of the outline goes through them. A third
is for rows that broke it before, as after a change by hand:

    carried()  when headings go from one piece to another, by a change or by undoing one: what
               hangs on them goes along
    settled()  at the end of every change: where a heading is gone from its text, the nearest
               one before it that stayed takes its place, or null. If the piece itself is not
               there, the change is not made at all: that is a mistake here, and nothing that
               anyone wrote may get lost by it.
    mended()   before every change of the outline: what hangs on nothing that can be seen gets
               another place, so that one bad row does not stop all work.
"""

from collections.abc import Mapping
from typing import Any

from clcbook.models import Piece
from clcbook.writing import headings
from clcbook.writing.document import Doc

# The came_from of pieces, by their ids. It may have those of pieces that are not hidden.
Origins = Mapping[int, dict[str, Any] | None]
# A piece, and a heading in it or null.
Spot = tuple[int, str | None]


def is_hidden(piece: Piece) -> bool:
    """Whether it went into another piece."""
    return "joined" in (piece.came_from or {})


def hung_on(spot: Spot) -> dict[str, Any]:
    """The came_from of a piece that is hidden there."""
    return {"joined": spot[0], "heading": spot[1]}


def spots(origins: Origins) -> dict[int, Spot]:
    """Where each hidden piece is."""
    return {
        key: (origin["joined"], origin.get("heading"))
        for key, origin in origins.items()
        if origin is not None and "joined" in origin
    }


def holder_of(origins: Origins, piece_id: int) -> int:
    """The piece that has the words of this one now: itself, unless it is hidden."""
    joined: int = (origins.get(piece_id) or {}).get("joined", piece_id)
    return joined


def mended(origins: Origins, now: Mapping[int, Doc]) -> dict[int, dict[str, Any] | None]:
    """A new came_from for each hidden piece that does not hang on one of `now`: on the one at the
    end of its chain, or else on the first that has its heading, or None, so that it is to be a
    piece of its own again. `now` has the text of every piece that can be seen."""
    hidden = spots(origins)
    result: dict[int, dict[str, Any] | None] = {}
    for key, (piece_id, heading_id) in hidden.items():
        if piece_id in now:
            continue
        chain, passed = [heading_id], {key}
        while piece_id in hidden and piece_id not in passed:
            passed.add(piece_id)
            piece_id, above = hidden[piece_id]
            chain.append(above)
        if piece_id in now:
            there = {found for found, _ in headings.levels(now[piece_id])}
            result[key] = hung_on((piece_id, next((x for x in chain if x in there), None)))
            continue
        having = (
            other
            for other, text in now.items()
            if heading_id in {found for found, _ in headings.levels(text)}
        )
        other = next(having, None)
        result[key] = None if other is None else hung_on((other, heading_id))
    return result


def carried(origins: Origins, went: Mapping[Spot, Spot]) -> dict[int, dict[str, Any]]:
    """What changes in came_from when what is at each of these spots goes to another."""
    return {key: hung_on(went[spot]) for key, spot in spots(origins).items() if spot in went}


def settled(
    origins: Origins, old: Mapping[int, Doc], now: Mapping[int, Doc]
) -> dict[int, dict[str, Any]]:
    """What changes in came_from so that every heading there is one that is in its text. `now`
    has the text of every piece that can be seen, and `old` that of those whose text changed."""
    found = {key: [heading_id for heading_id, _ in headings.levels(text)]
             for key, text in now.items()}  # fmt: skip
    result = {}
    for key, (piece_id, heading_id) in spots(origins).items():
        if piece_id not in found:
            raise LookupError(f"hidden piece {key} hangs on {piece_id}, which cannot be seen")
        if heading_id is None or heading_id in found[piece_id]:
            continue
        nearest = None
        for before, _ in headings.levels(old[piece_id]) if piece_id in old else ():
            if before == heading_id:
                break
            if before in found[piece_id]:
                nearest = before
        else:
            nearest = None  # it was not in that text either
        result[key] = hung_on((piece_id, nearest))
    return result
