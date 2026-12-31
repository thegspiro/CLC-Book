"""Comments: what guests wrote about the parts they read, and what the author answered.

As in 0002, every table and index is made only if it is missing, so a run that stopped partway can
simply be run again. Nothing that was there before is changed.
"""

import os
from typing import Any

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None

# In the order they are made. Downgrades drop them in the other one.
TABLES = ("comments", "comment_replies")
INDEX = "ix_comments_writer_hash"
_OPTIONS = {
    "mysql_engine": "InnoDB",
    "mysql_charset": "utf8mb4",
    "mysql_collate": "utf8mb4_0900_ai_ci",
}


def _id() -> sa.Column[Any]:
    return sa.Column("id", sa.BigInteger, autoincrement=True, nullable=False)


def _time(name: str, *, null: bool = False) -> sa.Column[Any]:
    return sa.Column(name, mysql.DATETIME(fsp=6), nullable=null)


def _comments() -> None:
    op.create_table(
        "comments",
        _id(),
        sa.Column("share_id", sa.BigInteger, autoincrement=False, nullable=True),
        sa.Column("part_title", sa.String(300), nullable=False),
        sa.Column("password_id", sa.BigInteger, autoincrement=False, nullable=True),
        sa.Column("writer_hash", mysql.BINARY(32), nullable=False),
        sa.Column("key", mysql.CHAR(36), nullable=False),
        sa.Column("name", sa.String(80), nullable=False),
        sa.Column("words", sa.Text, nullable=False),
        sa.Column("before", sa.String(60), nullable=False),
        sa.Column("after", sa.String(60), nullable=False),
        sa.Column("place", sa.Integer, nullable=True),
        sa.Column("said", sa.Text, nullable=False),
        _time("written_at"),
        _time("dealt_with_at", null=True),
        sa.PrimaryKeyConstraint("id", name="pk_comments"),
        # The key comes first, as one is also looked for by its key alone.
        sa.UniqueConstraint("key", "writer_hash", name="uq_comments_key"),
        sa.ForeignKeyConstraint(
            ["share_id"], ["shares.id"], name="fk_comments_share_id_shares", ondelete="SET NULL"
        ),
        sa.ForeignKeyConstraint(
            ["password_id"],
            ["guest_passwords.id"],
            name="fk_comments_password_id_guest_passwords",
            ondelete="SET NULL",
        ),
        **_OPTIONS,
    )


def _comment_replies() -> None:
    op.create_table(
        "comment_replies",
        _id(),
        sa.Column("comment_id", sa.BigInteger, autoincrement=False, nullable=False),
        sa.Column("key", mysql.CHAR(36), nullable=False),
        sa.Column("said", sa.Text, nullable=False),
        sa.Column("written_by", sa.BigInteger, autoincrement=False, nullable=True),
        _time("written_at"),
        sa.PrimaryKeyConstraint("id", name="pk_comment_replies"),
        # It serves the foreign key too.
        sa.UniqueConstraint("comment_id", "key", name="uq_comment_replies_comment_id"),
        sa.ForeignKeyConstraint(
            ["comment_id"],
            ["comments.id"],
            name="fk_comment_replies_comment_id_comments",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["written_by"],
            ["users.id"],
            name="fk_comment_replies_written_by_users",
            ondelete="SET NULL",
        ),
        **_OPTIONS,
    )


def upgrade() -> None:
    there = set(sa.inspect(op.get_bind()).get_table_names())
    for table, make in zip(TABLES, (_comments, _comment_replies), strict=True):
        if table not in there:
            make()
    inspector = sa.inspect(op.get_bind())  # a new one: it caches what it has seen
    if INDEX not in {index["name"] for index in inspector.get_indexes("comments")}:
        op.create_index(INDEX, "comments", ["writer_hash"])


def downgrade() -> None:
    bind = op.get_bind()
    there = set(sa.inspect(bind).get_table_names())
    # A reply is nothing without its comment, so this tells of all that would be lost.
    if (
        os.environ.get("ALLOW_DATA_LOSS") != "yes"
        and "comments" in there
        and bind.scalar(sa.text("SELECT EXISTS (SELECT 1 FROM comments)"))
    ):
        raise RuntimeError(
            "this would delete the comments of your readers; set ALLOW_DATA_LOSS=yes if that is "
            "what you want"
        )
    for table in reversed(TABLES):
        if table in there:
            op.drop_table(table)
