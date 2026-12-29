"""Exports: the jobs for the worker, the PDFs they make, and how the book looks.

As in 0002, every table and index is made only if it is missing, so a run that stopped
partway can simply be run again.
"""

import os
from typing import Any

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None

# Each comes after the tables it refers to.
TABLES = ("jobs", "exports", "book_layout")
INDEXES = (("jobs", ("state", "id")),)
# What somebody made. A job without an export is nothing by itself.
KEPT = ("exports", "book_layout")


def _id() -> sa.Column[int]:
    return sa.Column("id", sa.BigInteger, autoincrement=True, nullable=False)


def _reference(name: str, *, null: bool = True) -> sa.Column[int]:
    return sa.Column(name, sa.BigInteger, autoincrement=False, nullable=null)


def _string(name: str, length: int, *, null: bool = False) -> sa.Column[str]:
    return sa.Column(name, sa.String(length), nullable=null)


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
        case "jobs":
            return [
                _id(),
                _string("kind", 40),
                sa.Column("state", sa.Enum("waiting", "running", "done", "failed"), nullable=False),
                _time("created_at"),
                _reference("created_by"),
                sa.Column("claim", mysql.BINARY(16), nullable=True),
                _time("seen_at", null=True),
                sa.Column("tries", sa.Integer, server_default="0", nullable=False),
                _time("finished_at", null=True),
                _string("error", 64, null=True),
                sa.PrimaryKeyConstraint("id", name="pk_jobs"),
                _user_key(table, "created_by"),
            ]
        case "exports":
            return [
                _id(),
                _reference("job_id", null=False),
                sa.Column("layout", sa.Enum("draft"), nullable=False),
                sa.Column("scope", sa.JSON, nullable=False),
                _string("title", 300),
                _time("created_at"),
                _reference("created_by"),
                sa.Column("sha256", mysql.BINARY(32), nullable=True),
                sa.Column("bytes", sa.BigInteger, nullable=True),
                sa.Column("pages", sa.Integer, nullable=True),
                sa.Column("notices", sa.JSON, nullable=True),
                sa.PrimaryKeyConstraint("id", name="pk_exports"),
                sa.UniqueConstraint("job_id", name="uq_exports_job_id"),
                _foreign_key(table, "job_id", "jobs", "CASCADE"),
                _user_key(table, "created_by"),
            ]
        case "book_layout":
            return [
                _reference("id", null=False),
                _string("look", 40),
                _string("page_size", 40),
                _string("title", 300),
                _string("subtitle", 300),
                _string("author", 300),
                _time("updated_at"),
                _reference("updated_by"),
                sa.PrimaryKeyConstraint("id", name="pk_book_layout"),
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
        for table in KEPT
    ):
        raise RuntimeError(
            "this would delete the list of PDFs and how the book looks; set ALLOW_DATA_LOSS=yes "
            "if that is what you want"
        )
    for table in reversed(TABLES):
        if table in existing:
            op.drop_table(table)
