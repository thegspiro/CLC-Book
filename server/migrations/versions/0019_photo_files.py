"""Other files of photos: those that a photo had before it was given another one, and those that are
looked at before a photo gets them.

As in 0002, each table is made only if it is missing, so a run that stopped partway can simply be
run again. Nothing that was there before is changed.
"""

import os

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision = "0019"
down_revision = "0018"
branch_labels = None
depends_on = None

TABLE, LOOKS = "photo_files", "photo_looks"


def _foreign_key(column: str, other: str, ondelete: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        [column], [f"{other}.id"], name=f"fk_{TABLE}_{column}_{other}", ondelete=ondelete
    )


def upgrade() -> None:
    there = sa.inspect(op.get_bind()).get_table_names()
    if TABLE not in there:
        _add_files()
    if LOOKS not in there:
        _add_looks()


def _add_files() -> None:
    op.create_table(
        TABLE,
        sa.Column("id", sa.BigInteger, autoincrement=True, nullable=False),
        sa.Column("photo_id", sa.BigInteger, autoincrement=False, nullable=False),
        sa.Column("sha256", mysql.BINARY(32), nullable=False),
        sa.Column("extension", sa.String(10), nullable=False),
        sa.Column("bytes", sa.BigInteger, nullable=False),
        sa.Column("file_name", sa.String(255), nullable=False),
        sa.Column("width", sa.Integer, nullable=True),
        sa.Column("height", sa.Integer, nullable=True),
        sa.Column("hidden_photo_id", sa.BigInteger, autoincrement=False, nullable=True),
        sa.Column("replaced_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("replaced_by", sa.BigInteger, autoincrement=False, nullable=True),
        sa.PrimaryKeyConstraint("id", name=f"pk_{TABLE}"),
        sa.UniqueConstraint("photo_id", "sha256", name=f"uq_{TABLE}_photo_id"),
        sa.Index(f"ix_{TABLE}_sha256", "sha256"),
        _foreign_key("photo_id", "photos", "CASCADE"),
        _foreign_key("hidden_photo_id", "photos", "SET NULL"),
        _foreign_key("replaced_by", "users", "SET NULL"),
        mysql_engine="InnoDB",
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_0900_ai_ci",
    )


def _add_looks() -> None:
    op.create_table(
        LOOKS,
        sa.Column("id", sa.BigInteger, autoincrement=True, nullable=False),
        sa.Column("sha256", mysql.BINARY(32), nullable=False),
        sa.Column("extension", sa.String(10), nullable=False),
        sa.Column("asked_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("state", sa.Enum("waits", "ready", "faulty", name="photostate"), nullable=False),
        sa.Column("problem", sa.String(40), nullable=True),
        sa.Column("width", sa.Integer, nullable=True),
        sa.Column("height", sa.Integer, nullable=True),
        sa.Column("said", sa.JSON, nullable=True),
        sa.PrimaryKeyConstraint("id", name=f"pk_{LOOKS}"),
        sa.UniqueConstraint("sha256", name=f"uq_{LOOKS}_sha256"),
        mysql_engine="InnoDB",
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_0900_ai_ci",
    )


def downgrade() -> None:
    bind = op.get_bind()
    there = sa.inspect(bind).get_table_names()
    if (
        TABLE in there
        and os.environ.get("ALLOW_DATA_LOSS") != "yes"
        and bind.scalar(sa.text(f"SELECT EXISTS (SELECT 1 FROM {TABLE})"))
    ):
        raise RuntimeError(
            "this would forget which files the photos had before; set ALLOW_DATA_LOSS=yes if that "
            "is what you want"
        )
    # Nothing is lost with these: each is made again when somebody asks.
    for table in (LOOKS, TABLE):
        if table in there:
            op.drop_table(table)
