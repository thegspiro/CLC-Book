"""What is known of a person, a place, or a thing: a long text, and facts, each in a row.

A row of any kind may stand in any record, so that changing what a record is loses nothing.
"""

import re
import secrets
from typing import Any

from clcbook.sources.fields import FieldsError, Json, check_note, clean_field

# In the order in which they are listed when two records become one.
KINDS = ("born", "died", "role", "address", "in_use", "used_for", "date", "place_now", "other")
STORY_LENGTH = 100_000
WORDS_LENGTH = 500
PAGES_LENGTH = 100
MOST_ROWS = 200

_KEYS = {"id", "kind", "words", "from", "to", "source_id", "pages"}
_ID = re.compile(r"[a-z0-9]{12}")


def clean(facts: object) -> Json:
    """The facts as they are stored, and {} if there are none. A ValueError if they cannot be."""
    if facts == {}:
        return {}
    if not isinstance(facts, dict) or facts.keys() != {"story", "rows"}:
        raise FieldsError("a text and rows")
    story, rows = facts["story"], facts["rows"]
    if not isinstance(story, str) or not isinstance(rows, list) or len(rows) > MOST_ROWS:
        raise FieldsError(f"a text and at most {MOST_ROWS} rows")
    check_note(story, STORY_LENGTH)
    kept = [_row(row) for row in rows]
    if len({row["id"] for row in kept}) < len(kept):
        raise FieldsError("an id that comes twice")
    return {"story": story, "rows": kept} if story.strip() or kept else {}


def _row(row: object) -> Json:
    if not isinstance(row, dict) or row.keys() != _KEYS:
        raise FieldsError("not a fact")
    row_id, source_id = row["id"], row["source_id"]
    if not isinstance(row_id, str) or not _ID.fullmatch(row_id) or row["kind"] not in KINDS:
        raise FieldsError("not a kind of fact")
    # Whether there is such a source is not asked, as with a tag. type(), as True is an int too.
    if source_id is not None and (type(source_id) is not int or not 1 <= source_id < 2**63):
        raise FieldsError("not the number of a source")
    kept = {
        "id": row_id,
        "kind": row["kind"],
        "words": _line(row["words"], WORDS_LENGTH),
        # As a source has them: see sources/fields.py.
        "from": clean_field("issued", row["from"]) or None,
        "to": clean_field("issued", row["to"]) or None,
        "source_id": source_id,
        "pages": _line(row["pages"], PAGES_LENGTH),
    }
    if kept["pages"] and source_id is None:
        raise FieldsError("pages of nothing")
    if not any(kept[key] for key in ("words", "from", "to", "source_id")):
        raise FieldsError("nothing is in it")
    return kept


def _line(value: object, most: int) -> str:
    # Not the empty text that a source takes null for.
    if not isinstance(value, str) or len(line := clean_field("title", value)) > most:
        raise FieldsError(f"at most {most} characters")
    return str(line)


def rows_together(stays: list[Json], goes: list[Json]) -> list[Json]:
    """The rows of both, by their kind, without those that say the same as one that is there."""
    rows = list(stays)
    for row in goes:
        if any(_says(row) == _says(one) for one in stays):
            continue
        # As when the two were merged before, and the row was changed here since.
        if any(row["id"] == one["id"] for one in rows):
            row = row | {"id": secrets.token_hex(6)}
        rows.append(row)
    if len(rows) == len(stays):
        return stays
    return sorted(rows, key=lambda row: KINDS.index(row["kind"]))


def _says(row: Json) -> dict[str, Any]:
    return {key: value for key, value in row.items() if key != "id"}
