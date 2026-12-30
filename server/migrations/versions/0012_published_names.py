"""Published names: what a person is called in a book that hides the real names, and the note that
tells the readers so.

Each column is added only if it is missing, so a run that stopped partway can simply be run again.
Every row that was there says what it said before: nobody has a published name yet. The release
before this one can still write all three tables, as each column has a default.
"""

import os

import sqlalchemy as sa
from alembic import op

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None

NOTE = "Some names in this book have been changed."
# The table, the column, and what stands in it where nobody has said anything.
COLUMNS = (
    ("subjects", "published", ""),
    ("subject_versions", "published", ""),
    ("book_layout", "names_note", NOTE),
)


def _is_there(table: str, column: str) -> bool:
    return column in {one["name"] for one in sa.inspect(op.get_bind()).get_columns(table)}


def upgrade() -> None:
    for table, column, default in COLUMNS:
        if not _is_there(table, column):
            op.add_column(
                table,
                sa.Column(
                    column, sa.String(300), nullable=False, server_default=sa.text(f"'{default}'")
                ),
            )


def _is_used(table: str, column: str, default: str) -> bool:
    if not _is_there(table, column):
        return False
    rows = sa.text(f"SELECT EXISTS (SELECT 1 FROM {table} WHERE {column} <> :default)")
    return bool(op.get_bind().scalar(rows, {"default": default}))


def _has_stand_ins(table: str) -> bool:
    """Those of the other names, which are in the list of these."""
    rows = f"SELECT EXISTS (SELECT 1 FROM {table} WHERE others->'$[*].published' IS NOT NULL)"
    return bool(op.get_bind().scalar(sa.text(rows)))


def downgrade() -> None:
    if os.environ.get("ALLOW_DATA_LOSS") != "yes" and (
        any(_is_used(*one) for one in COLUMNS)
        or _has_stand_ins("subjects")
        or _has_stand_ins("subject_versions")
    ):
        raise RuntimeError(
            "this would forget the published names of people, and files would have their real "
            "names again; set ALLOW_DATA_LOSS=yes if that is what you want"
        )
    for table, column, _ in reversed(COLUMNS):
        if _is_there(table, column):
            op.drop_column(table, column)
