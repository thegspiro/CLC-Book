"""Imports: the Word files that were sent, what was found in them, and what was decided.

As in 0002, each table is made only if it is missing, so a run that stopped partway can simply
be run again.
"""

import os
from typing import Any

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None

# Each comes after the tables it refers to.
TABLES = ("imports", "import_answers")


def _reference(name: str, *, null: bool = True) -> sa.Column[int]:
    return sa.Column(name, sa.BigInteger, autoincrement=False, nullable=null)


def _string(name: str, length: int) -> sa.Column[str]:
    return sa.Column(name, sa.String(length), nullable=False)


def _time(name: str, *, null: bool = False) -> sa.Column[Any]:
    return sa.Column(name, mysql.DATETIME(fsp=6), nullable=null)


def _foreign_key(table: str, column: str, other: str, ondelete: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        [column], [f"{other}.id"], name=f"fk_{table}_{column}_{other}", ondelete=ondelete
    )


def _columns(table: str) -> list[sa.schema.SchemaItem]:
    match table:
        case "imports":
            return [
                sa.Column("id", sa.BigInteger, autoincrement=True, nullable=False),
                _reference("job_id"),
                sa.Column("sha256", mysql.BINARY(32), nullable=True),
                _string("file_name", 255),
                sa.Column("bytes", sa.BigInteger, nullable=False),
                sa.Column("found", mysql.LONGBLOB, nullable=True),
                _time("created_at"),
                _reference("created_by"),
                _time("brought_in_at", null=True),
                sa.Column("pieces", sa.JSON, nullable=True),
                _time("discarded_at", null=True),
                sa.PrimaryKeyConstraint("id", name="pk_imports"),
                _foreign_key(table, "job_id", "jobs", "SET NULL"),
                _foreign_key(table, "created_by", "users", "SET NULL"),
            ]
        case "import_answers":
            return [
                _reference("import_id", null=False),
                _string("kind", 20),
                _string("item", 40),
                sa.Column("value", sa.JSON, nullable=False),
                _time("updated_at"),
                _reference("updated_by"),
                sa.PrimaryKeyConstraint("import_id", "kind", "item", name="pk_import_answers"),
                _foreign_key(table, "import_id", "imports", "CASCADE"),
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
            "this would delete what was found in the Word files and what was decided about it; "
            "set ALLOW_DATA_LOSS=yes if that is what you want"
        )
    for table in reversed(TABLES):
        if table in existing:
            op.drop_table(table)
