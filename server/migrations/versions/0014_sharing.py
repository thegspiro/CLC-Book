"""Sharing: the parts of the book that were published, and the guest passwords.

As in 0002, every table and index is made only if it is missing, so a run that stopped partway can
simply be run again. Nothing that was there before is changed.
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

# In the order they are made. Downgrades drop them in the other one.
TABLES = ("shares", "guest_passwords", "guest_devices")
INDEXES = (("guest_passwords", "hash"), ("guest_devices", "password_id"))
_OPTIONS = {
    "mysql_engine": "InnoDB",
    "mysql_charset": "utf8mb4",
    "mysql_collate": "utf8mb4_0900_ai_ci",
}


def _id() -> sa.Column[Any]:
    return sa.Column("id", sa.BigInteger, autoincrement=True, nullable=False)


def _time(name: str, *, null: bool = False) -> sa.Column[Any]:
    return sa.Column(name, mysql.DATETIME(fsp=6), nullable=null)


def _user(table: str, name: str) -> list[sa.schema.SchemaItem]:
    return [
        sa.Column(name, sa.BigInteger, autoincrement=False, nullable=True),
        sa.ForeignKeyConstraint(
            [name], ["users.id"], name=f"fk_{table}_{name}_users", ondelete="SET NULL"
        ),
    ]


def _shares() -> None:
    op.create_table(
        "shares",
        _id(),
        # A link in other capitals is another link.
        sa.Column(
            "slug", mysql.VARCHAR(22, charset="ascii", collation="ascii_bin"), nullable=False
        ),
        sa.Column("piece_id", sa.BigInteger, autoincrement=False, nullable=True),
        sa.Column("heading_id", sa.String(12), server_default=sa.text("''"), nullable=False),
        sa.Column("audience", sa.Enum("private", "guests", "public"), nullable=False),
        sa.Column("title", sa.String(300), server_default=sa.text("''"), nullable=False),
        sa.Column("body", sa.JSON, nullable=True),
        sa.Column("fine", sa.JSON, nullable=False),
        sa.Column("text_digest", mysql.BINARY(32), nullable=True),
        sa.Column("names_digest", mysql.BINARY(32), nullable=True),
        _time("published_at", null=True),
        *_user("shares", "published_by"),
        sa.PrimaryKeyConstraint("id", name="pk_shares"),
        sa.UniqueConstraint("slug", name="uq_shares_slug"),
        # It serves the foreign key too.
        sa.UniqueConstraint("piece_id", "heading_id", name="uq_shares_piece_id"),
        sa.ForeignKeyConstraint(
            ["piece_id"], ["pieces.id"], name="fk_shares_piece_id_pieces", ondelete="SET NULL"
        ),
        **_OPTIONS,
    )


def _guest_passwords() -> None:
    op.create_table(
        "guest_passwords",
        _id(),
        sa.Column("label", sa.String(80), nullable=False),
        sa.Column("salt", mysql.BINARY(16), nullable=False),
        sa.Column("hash", mysql.BINARY(32), nullable=False),
        _time("created_at"),
        *_user("guest_passwords", "created_by"),
        _time("canceled_at", null=True),
        sa.Column("entered", sa.Integer, server_default="0", nullable=False),
        sa.Column("devices", sa.Integer, server_default="0", nullable=False),
        _time("last_used_at", null=True),
        sa.PrimaryKeyConstraint("id", name="pk_guest_passwords"),
        **_OPTIONS,
    )


def _guest_devices() -> None:
    op.create_table(
        "guest_devices",
        sa.Column("token_hash", mysql.BINARY(32), nullable=False),
        sa.Column("password_id", sa.BigInteger, autoincrement=False, nullable=False),
        _time("created_at"),
        _time("last_seen_at"),
        _time("expires_at"),
        sa.PrimaryKeyConstraint("token_hash", name="pk_guest_devices"),
        sa.ForeignKeyConstraint(
            ["password_id"],
            ["guest_passwords.id"],
            name="fk_guest_devices_password_id_guest_passwords",
            ondelete="CASCADE",
        ),
        **_OPTIONS,
    )


def upgrade() -> None:
    there = set(sa.inspect(op.get_bind()).get_table_names())
    for table, make in zip(TABLES, (_shares, _guest_passwords, _guest_devices), strict=True):
        if table not in there:
            make()
    inspector = sa.inspect(op.get_bind())  # a new one: it caches what it has seen
    for table, column in INDEXES:
        name = f"ix_{table}_{column}"
        if name not in {index["name"] for index in inspector.get_indexes(table)}:
            op.create_index(name, table, [column])


def downgrade() -> None:
    bind = op.get_bind()
    there = set(sa.inspect(bind).get_table_names())
    # A device is nothing without its password, so these two tell of all that would be lost.
    if os.environ.get("ALLOW_DATA_LOSS") != "yes" and any(
        bind.scalar(sa.text(f"SELECT EXISTS (SELECT 1 FROM {table})"))
        for table in ("shares", "guest_passwords")
        if table in there
    ):
        raise RuntimeError(
            "this would delete what was published and the guest passwords; set "
            "ALLOW_DATA_LOSS=yes if that is what you want"
        )
    for table in reversed(TABLES):
        if table in there:
            op.drop_table(table)
