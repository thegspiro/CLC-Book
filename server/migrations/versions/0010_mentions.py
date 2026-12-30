"""Find mentions: the places where somebody said that a name is not about a record.

As in 0002, the table is made only if it is missing, so a run that stopped partway can simply be
run again. Nothing that was there before is changed.
"""

import os

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None

TABLE = "mention_refusals"


def _is_there() -> bool:
    return TABLE in sa.inspect(op.get_bind()).get_table_names()


def upgrade() -> None:
    if _is_there():
        return
    op.create_table(
        TABLE,
        sa.Column("subject_id", sa.BigInteger, autoincrement=False, nullable=False),
        sa.Column("key", sa.String(64), nullable=False),
        sa.Column("refused_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("refused_by", sa.BigInteger, nullable=True),
        sa.PrimaryKeyConstraint("subject_id", "key", name=f"pk_{TABLE}"),
        sa.ForeignKeyConstraint(
            ["subject_id"],
            ["subjects.id"],
            name=f"fk_{TABLE}_subject_id_subjects",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["refused_by"], ["users.id"], name=f"fk_{TABLE}_refused_by_users", ondelete="SET NULL"
        ),
        mysql_engine="InnoDB",
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_0900_ai_ci",
    )


def downgrade() -> None:
    if not _is_there():
        return
    rows = sa.text(f"SELECT EXISTS (SELECT 1 FROM {TABLE})")
    if os.environ.get("ALLOW_DATA_LOSS") != "yes" and op.get_bind().scalar(rows):
        raise RuntimeError(
            "this would forget where somebody said no to a mention of a person, place, or thing; "
            "set ALLOW_DATA_LOSS=yes if that is what you want"
        )
    op.drop_table(TABLE)
