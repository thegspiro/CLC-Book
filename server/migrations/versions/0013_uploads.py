"""Large files: the photos, scans and recordings that were sent, or are being sent.

As in 0002, the table is made only if it is missing, so a run that stopped partway can simply be
run again. Nothing that was there before is changed.
"""

import os
from typing import Any

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None

TABLE = "uploads"


def _time(name: str, *, null: bool = True) -> sa.Column[Any]:
    return sa.Column(name, mysql.DATETIME(fsp=6), nullable=null)


def upgrade() -> None:
    if TABLE in sa.inspect(op.get_bind()).get_table_names():
        return
    op.create_table(
        TABLE,
        sa.Column("id", sa.BigInteger, autoincrement=True, nullable=False),
        sa.Column("key", sa.String(12), nullable=False),
        sa.Column("purpose", sa.String(40), nullable=False),
        sa.Column("file_name", sa.String(255), nullable=False),
        sa.Column("bytes", sa.BigInteger, nullable=False),
        sa.Column("sha256", mysql.BINARY(32), nullable=True),
        sa.Column("extension", sa.String(10), nullable=True),
        _time("created_at", null=False),
        sa.Column("created_by", sa.BigInteger, autoincrement=False, nullable=True),
        _time("done_at"),
        _time("taken_at"),
        _time("given_up_at"),
        sa.PrimaryKeyConstraint("id", name=f"pk_{TABLE}"),
        sa.ForeignKeyConstraint(
            ["created_by"], ["users.id"], name=f"fk_{TABLE}_created_by_users", ondelete="SET NULL"
        ),
        # It serves the foreign key too.
        sa.UniqueConstraint("created_by", "key", name=f"uq_{TABLE}_created_by"),
        mysql_engine="InnoDB",
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_0900_ai_ci",
    )


def downgrade() -> None:
    bind = op.get_bind()
    if TABLE not in sa.inspect(bind).get_table_names():
        return
    if os.environ.get("ALLOW_DATA_LOSS") != "yes" and bind.scalar(
        sa.text(f"SELECT EXISTS (SELECT 1 FROM {TABLE} WHERE taken_at IS NOT NULL)")
    ):
        raise RuntimeError(
            "this would forget where the files that the book uses came from; set "
            "ALLOW_DATA_LOSS=yes if that is what you want"
        )
    op.drop_table(TABLE)
