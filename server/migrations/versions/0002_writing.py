"""Writing: the pieces of the book, their earlier versions, and the steps of the outline.

As in 0001, every table and index is made only if it is missing, so a run that stopped
partway can simply be run again.
"""

import os
from typing import Any

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None

# Each comes after the tables it refers to.
TABLES = ("pieces", "piece_versions", "outline_steps")
INDEXES = (
    ("pieces", ("place", "part_id", "position")),
    ("piece_versions", ("piece_id", "created_at")),
)


def _id() -> sa.Column[int]:
    return sa.Column("id", sa.BigInteger, autoincrement=True, nullable=False)


def _number(name: str, *, default: str | None = None) -> sa.Column[int]:
    return sa.Column(name, sa.Integer, server_default=default, nullable=False)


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


def _columns(table: str) -> list[sa.schema.SchemaItem]:
    match table:
        case "pieces":
            return [
                _id(),
                sa.Column("kind", sa.Enum("part", "chapter", "page"), nullable=False),
                sa.Column(
                    "place",
                    sa.Enum("front", "body", "back", "loose", "aside", "trash"),
                    nullable=False,
                ),
                _reference("part_id"),
                _number("position"),
                sa.Column("title", sa.String(300), nullable=False),
                sa.Column(
                    "status",
                    sa.Enum("not_started", "drafting", "ready", "done"),
                    server_default="not_started",
                    nullable=False,
                ),
                sa.Column("note", sa.Text, nullable=False),
                sa.Column("text", sa.JSON, nullable=True),
                _number("words", default="0"),
                _number("revision", default="0"),
                _time("updated_at"),
                _reference("updated_by"),
                sa.Column("editor_hash", mysql.BINARY(32), nullable=True),
                _reference("editor_id"),
                sa.Column("editor_device", sa.String(80), nullable=True),
                _time("editor_seen_at", null=True),
                sa.Column("editor_saved", sa.Boolean, server_default="0", nullable=False),
                _time("trashed_at", null=True),
                sa.Column("came_from", sa.JSON, nullable=True),
                sa.PrimaryKeyConstraint("id", name="pk_pieces"),
                _foreign_key(table, "part_id", "pieces", "SET NULL"),
                _user_key(table, "updated_by"),
                _user_key(table, "editor_id"),
            ]
        case "piece_versions":
            return [
                _id(),
                _reference("piece_id", null=False),
                _number("revision"),
                sa.Column("title", sa.String(300), nullable=False),
                sa.Column("text", sa.JSON, nullable=False),
                _number("words"),
                _time("created_at"),
                _reference("created_by"),
                sa.Column(
                    "reason",
                    sa.Enum("writing", "outline", "restore", "unsent", "named"),
                    nullable=False,
                ),
                sa.Column("name", sa.String(120), nullable=True),
                sa.Column("device", sa.String(80), nullable=True),
                sa.PrimaryKeyConstraint("id", name="pk_piece_versions"),
                _foreign_key(table, "piece_id", "pieces", "CASCADE"),
                _user_key(table, "created_by"),
            ]
        case "outline_steps":
            return [
                _id(),
                _time("at"),
                _reference("user_id"),
                sa.Column("label", sa.String(200), nullable=False),
                sa.Column("undo", sa.JSON, nullable=False),
                _time("undone_at", null=True),
                sa.PrimaryKeyConstraint("id", name="pk_outline_steps"),
                _user_key(table, "user_id"),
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
    inspector = sa.inspect(op.get_bind())  # a new one: it caches what it has seen
    for table, columns in INDEXES:
        name = f"ix_{table}_{'_'.join(columns)}"
        if name not in {index["name"] for index in inspector.get_indexes(table)}:
            op.create_index(name, table, list(columns))


def downgrade() -> None:
    bind = op.get_bind()
    existing = set(sa.inspect(bind).get_table_names())
    if os.environ.get("ALLOW_DATA_LOSS") != "yes" and any(
        table in existing and bind.scalar(sa.text(f"SELECT EXISTS (SELECT 1 FROM {table})"))
        for table in TABLES
    ):
        raise RuntimeError(
            "this would delete the writing; set ALLOW_DATA_LOSS=yes if that is what you want"
        )
    for table in reversed(TABLES):
        if table in existing:
            op.drop_table(table)
