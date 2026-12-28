"""Hidden pieces: each hangs on a piece that can be seen, and each step says what went where.

A piece that went into another is hidden, with came_from {"joined": id, "heading": id}. Until now
the piece it was joined to could be hidden too, and so on, and by a mistake it could be one that
was deleted. From now on it is always one that can be seen, in the outline or in the trash, and
the heading is one in its text, or null: see clcbook/writing/hidden.py, which refuses the rest.

And a step that is not undone yet gets `went`, [[from, heading, to, heading]]: the headings that
it took from one piece to another. The ids of pieces that it names in `pieces` and `where` are
made to agree with that. So the steps are gone through from the newest back, as undoing them
would, and for each it is found where every hidden piece was just before and just after it.

A hidden piece whose chain leads to a deleted piece, or in a circle, is hung on the piece that has
its heading. If there is none, it becomes a loose piece, which it also was as far as its text goes.
Either way every version of it is there again.

Only rows change here, no table does. So MySQL commits nothing by itself: Alembic runs all of
this, and the change of the version number, in one transaction. A run that stops partway leaves
everything as it was, and one on a database that is right already changes nothing.

The way back leaves what 0002 can read: it follows a chain of any length, so also none. It wants
`head` in each step, which steps made since do not have. `went` stays, as it does no harm there and
could not be made as well again.

Nothing is imported from the server, whose code will change while this must not.
"""

import json
import logging
from collections.abc import Callable, Iterator, Mapping
from typing import Any

import sqlalchemy as sa
from alembic import op

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None

Json = dict[str, Any]
# A piece, and a heading in it. Null is the text before the first one, or the title of a piece.
Spot = tuple[int, str | None]
# The id and level of each heading of a text, in order.
Heads = list[tuple[str, int]]

_log = logging.getLogger("clcbook")
EMPTY = '{"type": "doc", "content": [{"type": "paragraph"}]}'


def _hold(bind: sa.Connection) -> bool:
    """Locks what is changed here, in the order in which the server does. False if it is not all
    there, as after a downgrade that stopped partway."""
    if not set(sa.inspect(bind).get_table_names()) >= {"pieces", "piece_versions", "outline_steps"}:
        return False
    bind.execute(sa.text("SELECT version_num FROM alembic_version FOR UPDATE")).all()
    bind.execute(
        sa.text("SELECT id FROM pieces FORCE INDEX (PRIMARY) ORDER BY id FOR UPDATE")
    ).all()
    return True


def _steps(bind: sa.Connection) -> Iterator[tuple[int, str, Json]]:
    """Those that can still be undone, newest first. What has another shape, no server wrote: it
    is left as it is, and must not stop the server from starting."""
    ids = "SELECT id FROM outline_steps WHERE undone_at IS NULL ORDER BY id DESC"
    for step_id in bind.scalars(sa.text(ids)).all():
        one = "SELECT label, `undo` FROM outline_steps WHERE id = :id FOR UPDATE"
        label, undo = bind.execute(sa.text(one), {"id": step_id}).one()
        undo = json.loads(undo)
        if _is_step(undo):
            yield step_id, label, undo
        else:
            _log.warning("outline step %s is not of a known shape; it is left as it is", step_id)


def _is_id(value: Any) -> bool:
    return type(value) is int


def _is_heading(value: Any) -> bool:
    return value is None or isinstance(value, str)


def _is_origin(value: Any) -> bool:
    """A came_from: of a hidden piece, of one in the trash, or of neither."""
    if value is None:
        return True
    return isinstance(value, dict) and (
        "joined" not in value or (_is_id(value["joined"]) and _is_heading(value.get("heading")))
    )


def _is_change(value: Any) -> bool:
    """An entry of `pieces`."""
    if not isinstance(value, dict):
        return False
    before, after = value.get("before"), value.get("after")
    return (
        isinstance(before, dict)
        and isinstance(after, dict)
        and ("came_from" in before) == ("came_from" in after)
        and _is_origin(before.get("came_from"))
        and _is_origin(after.get("came_from"))
    )


def _is_way(value: Any) -> bool:
    """`by_ids`"""
    return value is None or (
        isinstance(value, dict)
        and (
            value.get("way") != "move"
            or (
                _is_id(value.get("piece"))
                and _is_id(value.get("to"))
                and isinstance(value.get("heading"), str)
            )
        )
    )


def _is_step(undo: Any) -> bool:
    """Whether it has all that is read here, in the shape that the server gives it."""
    entries: dict[str, Callable[[Any], bool]] = {
        "pieces": _is_change,
        "texts": lambda v: (
            isinstance(v, dict)
            and "version" in v
            and (v["version"] is None or _is_id(v["version"]))
        ),
        "made": lambda v: True,
        "where": lambda v: isinstance(v, list) and len(v) == 3 and (v[2] is None or _is_id(v[2])),
    }
    if not isinstance(undo, dict):
        return False
    for name, is_right in entries.items():
        part = undo.get(name)
        if not isinstance(part, dict) or not all(
            key.isascii() and key.isdigit() and is_right(value) for key, value in part.items()
        ):
            return False
    went = undo.get("went", [])
    return (
        _is_heading(undo.get("head"))
        and _is_way(undo.get("by_ids"))
        and isinstance(went, list)
        and all(
            isinstance(entry, list)
            and len(entry) == 4
            and _is_id(entry[0])
            and _is_heading(entry[1])
            and _is_id(entry[2])
            and _is_heading(entry[3])
            for entry in went
        )
    )


def _store(bind: sa.Connection, step_id: int, undo: Json) -> None:
    change = sa.text("UPDATE outline_steps SET `undo` = :undo WHERE id = :id")
    bind.execute(change, {"undo": json.dumps(undo), "id": step_id})


def _heads(text: str | None) -> Heads:
    found = json.loads(text) if text else {}
    blocks = found.get("content") if isinstance(found, dict) else None
    attrs = [
        block.get("attrs")
        for block in (blocks if isinstance(blocks, list) else [])
        if isinstance(block, dict) and block.get("type") == "heading"
    ]
    return [
        (a["id"], a["level"])
        for a in attrs
        if isinstance(a, dict) and isinstance(a.get("id"), str) and _is_id(a.get("level"))
    ]


def _ids(heads: Heads) -> list[str]:
    return [heading_id for heading_id, _ in heads]


def _spot(came_from: Any) -> Spot | None:
    """Where a piece with this came_from is hidden, or None if it is not."""
    if not isinstance(came_from, dict) or "joined" not in came_from:
        return None
    joined, heading_id = came_from["joined"], came_from.get("heading")
    # No piece has the id 0, so what is not an id is as one that is gone.
    return joined if _is_id(joined) else 0, heading_id if isinstance(heading_id, str) else None


def _came_from(spot: Spot) -> Json:
    return {"joined": spot[0], "heading": spot[1]}


class _Book:
    """What is where, at one moment. It begins with now, and back() goes to before a step."""

    def __init__(self, bind: sa.Connection) -> None:
        self.bind = bind
        self.heads: dict[int, Heads] = {}  # of every piece with a text, also of the hidden
        self.raw: dict[int, Spot] = {}  # of the hidden pieces, as it is written down
        self.places: dict[int, str] = {}
        rows = sa.text("SELECT id, place, came_from FROM pieces ORDER BY id FOR UPDATE")
        for piece_id, place, came_from in bind.execute(rows).all():
            self.places[piece_id] = place
            spot = _spot(json.loads(came_from) if came_from else None)
            if spot is not None:
                self.raw[piece_id] = spot
            # One at a time, as each can have megabytes.
            text = sa.text("SELECT text FROM pieces WHERE id = :id FOR UPDATE")
            found = bind.scalar(text, {"id": piece_id})
            if found is not None:  # a part has none, and nothing can hang on it
                self.heads[piece_id] = _heads(found)
        self.now: dict[int, Spot] = {}  # of the hidden pieces, on pieces that can be seen
        self.loose: list[int] = []  # those that are hidden no more
        for key in sorted(self.raw):
            if key in self.raw and self.seen_from(self.raw[key]) is None:
                self._mend(key)
        for key in self.raw:
            spot = self.seen_from(self.raw[key])
            assert spot is not None
            self.now[key] = spot if spot[1] in _ids(self.heads[spot[0]]) else (spot[0], None)

    def _mend(self, piece_id: int) -> None:
        """Gives a chain that has no end one."""
        # The last one that is there, or the first of a circle that comes round to itself.
        passed = [piece_id]
        while (after := self.raw[passed[-1]][0]) in self.raw and after not in passed:
            passed.append(after)
        last = passed[-1]
        heading_id = self.raw[last][1]
        having = [
            key
            for key, heads in self.heads.items()
            if key not in self.raw and heading_id in _ids(heads)
        ]
        # In the trash only if it is nowhere else.
        having.sort(key=lambda key: (self.places[key] == "trash", key))
        if having:
            self.raw[last] = (having[0], heading_id)
        else:
            del self.raw[last]
            self.places[last] = "loose"
            self.loose.append(last)

    def seen_from(self, spot: Spot) -> Spot | None:
        """The same place in a piece that can be seen: under its own heading if that is there,
        or else under that of the piece it is in. None if there is no such piece."""
        piece_id, heading_id = spot
        headings, passed = [heading_id], set[int]()
        while piece_id in self.raw:
            if piece_id in passed:
                return None
            passed.add(piece_id)
            piece_id, heading_id = self.raw[piece_id]
            headings.append(heading_id)
        if piece_id not in self.heads:
            return None
        there = _ids(self.heads[piece_id])
        return piece_id, next((found for found in headings if found in there), headings[-1])

    def _links(self, piece_id: int) -> set[int]:
        """The pieces of the chain from this one on, with the one at its end."""
        passed = {piece_id}
        while piece_id in self.raw and self.raw[piece_id][0] not in passed:
            piece_id = self.raw[piece_id][0]
            passed.add(piece_id)
        return passed

    def back(self, label: str, undo: Json) -> None:
        """To before this step, which gets `went` if it has none, and names for every hidden piece
        the one that can be seen."""
        texts = {
            int(key): entry["version"]
            for key, entry in undo["texts"].items()
            if int(key) in self.heads
        }
        old = dict(self.heads)
        for key, version_id in texts.items():
            if version_id is not None:
                text = sa.text("SELECT text FROM piece_versions WHERE id = :id")
                found = self.bind.scalar(text, {"id": version_id})
                old[key] = _heads(found) if found else old[key]
        if "went" not in undo:
            undo["went"] = self._went(label, undo, old, list(texts))

        # What the step says it changed, and what it says of where that is now.
        after, changed = {}, {}
        for key, change in undo["pieces"].items():
            if int(key) not in self.heads or "came_from" not in change["before"]:
                continue
            after[int(key)] = _spot(change["after"]["came_from"])
            changed[int(key)] = _spot(change["before"]["came_from"])
        now = dict(self.now)
        for key, spot in after.items():
            if spot is not None and key in now:
                now[key] = self.seen_from(spot) or now[key]
        for key, where in undo["where"].items():
            if where[2] is not None and int(key) in now and self.raw[int(key)][0] == where[2]:
                where[2] = now[int(key)][0]
            elif int(key) in self.loose:
                undo["where"][key] = ["loose", None, None]

        # Then the same for before.
        gone_back = {(to, new): (source, x) for source, x, to, new in undo["went"]}
        before = {
            key: _nearest(gone_back.get(spot, spot), self.heads, old) for key, spot in now.items()
        }
        for key, (piece_id, _) in list(self.raw.items()):
            if str(piece_id) in undo["made"] and key in before:
                self.raw[key] = before[key]  # what it hung on was not there yet
        for key, spot in changed.items():
            if key in self.loose:
                continue
            if spot is None:
                self.raw.pop(key, None)
            else:
                self.raw[key] = spot
        self.heads = old
        for key, spot in changed.items():
            if key in self.loose:
                continue
            if spot is None:
                before.pop(key, None)
            else:
                before[key] = self.seen_from(spot) or before.get(key, spot)

        # The step named only the outer piece of a chain, and what was in that one followed.
        for key, spot in self.raw.items():
            if key in before and key not in changed and self._links(spot[0]) & changed.keys():
                before[key] = self.seen_from(spot) or before[key]

        for key in now.keys() | changed.keys():
            self._write_row(undo, key, now.get(key), before.get(key))
        self.now = before

    def _write_row(self, undo: Json, key: int, now: Spot | None, before: Spot | None) -> None:
        """What the step did to where this piece is hidden, if anything."""
        row = undo["pieces"].get(str(key), {"before": {}, "after": {}})
        if key in self.loose or (now is not None and now == before):  # and none is to hide it
            row["before"].pop("came_from", None)
            row["after"].pop("came_from", None)
        else:
            if now is not None and (before is not None or "came_from" in row["after"]):
                row["after"]["came_from"] = _came_from(now)
            if before is not None and (now is not None or "came_from" in row["before"]):
                row["before"]["came_from"] = _came_from(before)
        if row["before"]:
            undo["pieces"][str(key)] = row
            if now is not None:
                undo["where"].setdefault(str(key), ["trash", None, now[0]])
        else:
            undo["pieces"].pop(str(key), None)

    def _went(
        self, label: str, undo: Json, old: Mapping[int, Heads], texts: list[int]
    ) -> list[Any]:
        """The headings that this step took from one piece to another, as far as can be told."""
        made = [int(key) for key in undo["made"]]
        if made and undo.get("head") and texts:  # cut out of the only text that it changed
            (source, *_), (piece_id, *_) = texts, made
            cut = _section(old[source], undo["head"], to_the_end=label == "split")
            others = [[source, x, piece_id, x] for x in cut if x != undo["head"]]
            return [[source, undo["head"], piece_id, None], *others]
        for key, change in undo["pieces"].items():  # a piece that went into another
            spot = _spot(change["after"].get("came_from"))
            if spot is None or _spot(change["before"].get("came_from")) is not None:
                continue
            source, (target, heading_id) = int(key), spot
            if source not in self.heads or target not in old:
                return []
            ids = _ids(self.heads[source])
            new = self._new_ids(target, [heading_id, *ids], old)
            return [[source, None, target, heading_id], *_pairs(source, ids, target, new[1:])]
        how = undo.get("by_ids")
        if how and how["way"] == "move" and how["piece"] != how["to"]:
            source, target = how["to"], how["piece"]
            if source not in old or target not in old:
                return []
            left = set(_ids(self.heads[source]))
            ids = [x for x in _ids(old[source]) if x not in left]
            new = self._new_ids(target, ids, old)
            if how["heading"] not in new and how["heading"] in _ids(old[source]):
                ids = new = _section(old[source], how["heading"])  # it was written in since
            return _pairs(source, ids, target, new)
        return []

    def _new_ids(self, target: int, ids: list[Any], old: Mapping[int, Heads]) -> list[Any]:
        """The ids that these have in the text they came into, where one that was there already
        was given to neither: there they are what is new, in the same order. If it was written in
        since, that is not sure, and those that had to change are left out."""
        there = set(_ids(old[target]))
        new = [x for x in _ids(self.heads[target]) if x not in there]
        same = [None if x in there else x for x in ids]
        if len(new) == len(ids) and all(s in (None, n) for s, n in zip(same, new, strict=True)):
            return new
        return same


def _pairs(source: int, ids: list[str], target: int, new: list[Any]) -> list[Any]:
    return [[source, x, target, y] for x, y in zip(ids, new, strict=True) if y is not None]


def _section(heads: Heads, heading_id: str, *, to_the_end: bool = False) -> list[str]:
    """The ids of a heading and of those that belong to it."""
    ids = _ids(heads)
    if heading_id not in ids:
        return [heading_id]
    start = ids.index(heading_id)
    end = start + 1
    while end < len(ids) and (to_the_end or heads[end][1] > heads[start][1]):
        end += 1
    return ids[start:end]


def _nearest(spot: Spot, now: Mapping[int, Heads], old: Mapping[int, Heads]) -> Spot:
    """The same place in the text of before, or the nearest one above it that is there."""
    piece_id, heading_id = spot
    there = _ids(old.get(piece_id, []))
    if heading_id is None or heading_id in there:
        return spot
    ids = _ids(now.get(piece_id, []))
    above = ids[: ids.index(heading_id)] if heading_id in ids else []
    return piece_id, next((x for x in reversed(above) if x in there), None)


def upgrade() -> None:
    bind = op.get_bind()
    if not _hold(bind):
        return
    book = _Book(bind)
    move = sa.text("UPDATE pieces SET came_from = :came_from WHERE id = :id")
    rows = bind.execute(sa.text("SELECT id, came_from FROM pieces FOR UPDATE")).all()
    was = {piece_id: json.loads(came_from) if came_from else None for piece_id, came_from in rows}
    for piece_id, spot in book.now.items():
        if was[piece_id] != _came_from(spot):
            bind.execute(move, {"came_from": json.dumps(_came_from(spot)), "id": piece_id})
    for piece_id in book.loose:
        at = "SELECT COALESCE(MAX(position) + 1, 0) FROM pieces WHERE place = 'loose'"
        position = bind.scalar(sa.text(at))
        loose = (
            "UPDATE pieces SET place = 'loose', part_id = NULL, position = :position, "
            "trashed_at = NULL, came_from = NULL, kind = IF(text IS NULL, 'chapter', kind), "
            "text = COALESCE(text, CAST(:empty AS JSON)) WHERE id = :id"
        )
        bind.execute(sa.text(loose), {"position": position, "empty": EMPTY, "id": piece_id})
    for step_id, label, undo in _steps(bind):
        before = json.dumps(undo)
        book.back(label, undo)
        if json.dumps(undo) != before:
            _store(bind, step_id, undo)


def downgrade() -> None:
    bind = op.get_bind()
    if not _hold(bind):
        return
    for step_id, _, undo in _steps(bind):
        if "head" not in undo:
            made = {int(key) for key in undo["made"]}
            heads = [x for _, x, to, new in undo.get("went", []) if to in made and new is None]
            undo["head"] = heads[0] if heads else None
            _store(bind, step_id, undo)
