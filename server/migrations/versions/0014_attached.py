"""Texts and recordings: the files of the sources, and the words in them.

As in 0002, each table is made only if it is missing, so a run that stopped partway can simply be
run again. Nothing that was there before is changed.
"""

import os
from typing import Any

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None

# Each comes after the tables it refers to.
TABLES = ("source_files", "source_parts")


def _reference(name: str, *, null: bool = True) -> sa.Column[int]:
    return sa.Column(name, sa.BigInteger, autoincrement=False, nullable=null)


def _time(name: str, *, null: bool = False) -> sa.Column[Any]:
    return sa.Column(name, mysql.DATETIME(fsp=6), nullable=null)


def _foreign_key(table: str, column: str, other: str, ondelete: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        [column], [f"{other}.id"], name=f"fk_{table}_{column}_{other}", ondelete=ondelete
    )


def _columns(table: str) -> list[sa.schema.SchemaItem]:
    match table:
        case "source_files":
            return [
                sa.Column("id", sa.BigInteger, autoincrement=True, nullable=False),
                sa.Column("made_key", sa.String(12), nullable=False),
                _reference("source_id", null=False),
                sa.Column("kind", sa.String(20), nullable=False),
                _reference("recording_id"),
                sa.Column("file_name", sa.String(255), nullable=False),
                sa.Column("extension", sa.String(10), nullable=False),
                sa.Column("sha256", mysql.BINARY(32), nullable=False),
                sa.Column("bytes", sa.BigInteger, nullable=False),
                sa.Column("first_page", sa.Integer, nullable=False),
                sa.Column("has_pages", sa.Boolean, nullable=False),
                _reference("job_id"),
                _time("read_at", null=True),
                # Compared byte by byte: what is alike was made the same before.
                sa.Column("sought", mysql.LONGTEXT(collation="utf8mb4_bin"), nullable=True),
                _time("created_at"),
                _reference("created_by"),
                _time("removed_at", null=True),
                sa.PrimaryKeyConstraint("id", name="pk_source_files"),
                sa.UniqueConstraint("made_key", name="uq_source_files_made_key"),
                _foreign_key(table, "source_id", "sources", "RESTRICT"),
                _foreign_key(table, "recording_id", "source_files", "RESTRICT"),
                _foreign_key(table, "job_id", "jobs", "SET NULL"),
                _foreign_key(table, "created_by", "users", "SET NULL"),
                sa.Index("ix_source_files_source_id", "source_id"),
                sa.Index("ix_source_files_recording_id", "recording_id"),
                sa.Index("ix_source_files_job_id", "job_id"),
            ]
        case "source_parts":
            return [
                _reference("file_id", null=False),
                sa.Column("n", sa.Integer, autoincrement=False, nullable=False),
                sa.Column("begins", sa.Integer, nullable=False),
                sa.Column("starts_ms", sa.Integer, nullable=True),
                sa.Column("ends_ms", sa.Integer, nullable=True),
                sa.Column("words", mysql.MEDIUMTEXT, nullable=False),
                sa.Column("was", mysql.MEDIUMTEXT, nullable=True),
                sa.Column("scan", sa.String(10), nullable=True),
                _time("updated_at", null=True),
                _reference("updated_by"),
                sa.PrimaryKeyConstraint("file_id", "n", name="pk_source_parts"),
                _foreign_key(table, "file_id", "source_files", "CASCADE"),
                _foreign_key(table, "updated_by", "users", "SET NULL"),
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
        for table in TABLES
    ):
        raise RuntimeError(
            "this would forget which texts and recordings belong to the sources, and what was "
            "corrected in them; set ALLOW_DATA_LOSS=yes if that is what you want"
        )
    for table in reversed(TABLES):
        if table in existing:
            op.drop_table(table)
