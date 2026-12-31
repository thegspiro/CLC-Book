"""Passages of recordings: from when to when, what was said there, and notes about it.

As in 0002, the table is made only if it is missing, so a run that stopped partway can simply be run
again. Nothing that was there before is changed.
"""

import os

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision = "0020"
down_revision = "0019"
branch_labels = None
depends_on = None

TABLE = "source_passages"


def _foreign_key(column: str, other: str, ondelete: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        [column], [f"{other}.id"], name=f"fk_{TABLE}_{column}_{other}", ondelete=ondelete
    )


def upgrade() -> None:
    if TABLE in sa.inspect(op.get_bind()).get_table_names():
        return
    op.create_table(
        TABLE,
        sa.Column("id", sa.BigInteger, autoincrement=True, nullable=False),
        sa.Column("made_key", sa.String(12), nullable=False),
        sa.Column("file_id", sa.BigInteger, autoincrement=False, nullable=False),
        sa.Column("starts", sa.Integer, nullable=False),
        sa.Column("ends", sa.Integer, nullable=False),
        sa.Column("words", mysql.MEDIUMTEXT, nullable=False),
        sa.Column("words_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("note", mysql.MEDIUMTEXT, nullable=False),
        sa.Column("created_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("created_by", sa.BigInteger, autoincrement=False, nullable=True),
        sa.Column("updated_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("updated_by", sa.BigInteger, autoincrement=False, nullable=True),
        sa.Column("removed_at", mysql.DATETIME(fsp=6), nullable=True),
        sa.PrimaryKeyConstraint("id", name=f"pk_{TABLE}"),
        sa.UniqueConstraint("made_key", name=f"uq_{TABLE}_made_key"),
        sa.Index(f"ix_{TABLE}_file_id", "file_id"),
        _foreign_key("file_id", "source_files", "RESTRICT"),
        _foreign_key("created_by", "users", "SET NULL"),
        _foreign_key("updated_by", "users", "SET NULL"),
        mysql_engine="InnoDB",
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_0900_ai_ci",
    )


def downgrade() -> None:
    bind = op.get_bind()
    if TABLE not in sa.inspect(bind).get_table_names():
        return
    if os.environ.get("ALLOW_DATA_LOSS") != "yes" and bind.scalar(
        sa.text(f"SELECT EXISTS (SELECT 1 FROM {TABLE})")
    ):
        raise RuntimeError(
            "this would forget the passages of recordings, with the notes about them; set "
            "ALLOW_DATA_LOSS=yes if that is what you want"
        )
    op.drop_table(TABLE)
