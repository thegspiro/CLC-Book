"""Sources: what the footnotes cite, their earlier versions, and the edition of the style.

As in 0002, every table is made only if it is missing, so a run that stopped partway can simply
be run again. Nothing that was there before is changed.
"""

import os
from typing import Any

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision = "sources"
down_revision = "0003"
branch_labels = None
depends_on = None

# Each comes after the tables it refers to.
TABLES = ("sources", "source_versions", "citation_settings")
# Those that hold what someone wrote. The edition can be chosen again.
WRITTEN = ("sources", "source_versions")


def _id(*, counts: bool = True) -> sa.Column[int]:
    return sa.Column("id", sa.BigInteger, autoincrement=counts, nullable=False)


def _reference(name: str, *, null: bool = True) -> sa.Column[int]:
    return sa.Column(name, sa.BigInteger, autoincrement=False, nullable=null)


def _time(name: str, *, null: bool = False) -> sa.Column[Any]:
    return sa.Column(name, mysql.DATETIME(fsp=6), nullable=null)


def _foreign_key(table: str, column: str, other: str, ondelete: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        [column], [f"{other}.id"], name=f"fk_{table}_{column}_{other}", ondelete=ondelete
    )


def _user_key(table: str, column: str) -> sa.ForeignKeyConstraint:
    return _foreign_key(table, column, "users", "SET NULL")


def _content() -> list[sa.schema.SchemaItem]:
    """What a source says, in it and in each of its versions."""
    return [
        sa.Column("revision", sa.Integer, nullable=False),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("fields", sa.JSON, nullable=False),
        # The longest note takes 80,000 bytes, and a Text holds 65,535.
        sa.Column("note", mysql.MEDIUMTEXT, nullable=False),
        sa.Column("always_listed", sa.Boolean, nullable=False),
    ]


def _columns(table: str) -> list[sa.schema.SchemaItem]:
    match table:
        case "sources":
            return [
                _id(),
                sa.Column("made_key", sa.String(12), nullable=False),
                *_content(),
                _time("created_at"),
                _time("updated_at"),
                _reference("updated_by"),
                _time("removed_at", null=True),
                sa.PrimaryKeyConstraint("id", name="pk_sources"),
                sa.UniqueConstraint("made_key", name="uq_sources_made_key"),
                _user_key(table, "updated_by"),
            ]
        case "source_versions":
            return [
                _id(),
                _reference("source_id", null=False),
                *_content(),
                _time("created_at"),
                _reference("created_by"),
                sa.PrimaryKeyConstraint("id", name="pk_source_versions"),
                sa.UniqueConstraint("source_id", "revision", name="uq_source_versions_source_id"),
                _foreign_key(table, "source_id", "sources", "CASCADE"),
                _user_key(table, "created_by"),
            ]
        case "citation_settings":
            return [
                _id(counts=False),
                sa.Column("edition", sa.String(4), nullable=False),
                _time("updated_at"),
                _reference("updated_by"),
                sa.PrimaryKeyConstraint("id", name="pk_citation_settings"),
                _user_key(table, "updated_by"),
            ]
    raise ValueError(table)


def upgrade() -> None:
    existing = set(sa.inspect(op.get_bind()).get_table_names())
    for table in TABLES:
        if table not in existing:
            op.create_table(
                table,
                *_columns(table),
                mysql_engine="InnoDB",
                mysql_charset="utf8mb4",
                mysql_collate="utf8mb4_0900_ai_ci",
            )


def downgrade() -> None:
    bind = op.get_bind()
    existing = set(sa.inspect(bind).get_table_names())
    if os.environ.get("ALLOW_DATA_LOSS") != "yes" and any(
        table in existing and bind.scalar(sa.text(f"SELECT EXISTS (SELECT 1 FROM {table})"))
        for table in WRITTEN
    ):
        raise RuntimeError(
            "this would delete the sources; set ALLOW_DATA_LOSS=yes if that is what you want"
        )
    for table in reversed(TABLES):
        if table in existing:
            op.drop_table(table)
