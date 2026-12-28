"""Accounts: users, passkeys, sign-in state, and the audit log.

MySQL cannot undo a half-applied change, so every table and index is made only if it is
missing. A run that stopped partway can simply be run again.
"""

import os
from typing import Any

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None

# Each comes after the tables it refers to.
TABLES = (
    "users",
    "passkeys",
    "challenges",
    "login_sessions",
    "recovery_codes",
    "setup_links",
    "audit_log",
)
INDEXES = (
    ("passkeys", ("user_id",)),
    ("challenges", ("user_id",)),
    ("challenges", ("expires_at",)),
    ("login_sessions", ("user_id",)),
    ("login_sessions", ("expires_at",)),
    ("setup_links", ("user_id",)),
    ("setup_links", ("expires_at",)),
    ("audit_log", ("user_id", "at")),
)


def _id() -> sa.Column[int]:
    return sa.Column("id", sa.BigInteger, autoincrement=True, nullable=False)


def _time(name: str, *, null: bool = False) -> sa.Column[Any]:
    return sa.Column(name, mysql.DATETIME(fsp=6), nullable=null)


def _digest(name: str) -> sa.Column[bytes]:
    return sa.Column(name, mysql.BINARY(32), nullable=False)


def _user_id(*, null: bool = False) -> sa.Column[int]:
    return sa.Column("user_id", sa.BigInteger, autoincrement=False, nullable=null)


def _primary_key(table: str, column: str) -> sa.PrimaryKeyConstraint:
    return sa.PrimaryKeyConstraint(column, name=f"pk_{table}")


def _user_key(table: str, ondelete: str = "CASCADE") -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["user_id"], ["users.id"], name=f"fk_{table}_user_id_users", ondelete=ondelete
    )


def _columns(table: str) -> list[sa.schema.SchemaItem]:
    match table:
        case "users":
            return [
                _id(),
                sa.Column("handle", mysql.BINARY(64), nullable=False),
                sa.Column("display_name", sa.String(120), nullable=False),
                sa.Column(
                    "role",
                    sa.Enum("admin", "contributor", "reviewer", name="role"),
                    nullable=False,
                ),
                _time("created_at"),
                _time("disabled_at", null=True),
                _primary_key(table, "id"),
                sa.UniqueConstraint("handle", name="uq_users_handle"),
            ]
        case "passkeys":
            return [
                _id(),
                _user_id(),
                sa.Column("credential_id", mysql.VARBINARY(1023), nullable=False),
                sa.Column("public_key", sa.LargeBinary, nullable=False),
                sa.Column("sign_count", mysql.BIGINT(unsigned=True), nullable=False),
                sa.Column("label", sa.String(80), nullable=False),
                sa.Column("transports", sa.JSON, nullable=False),
                _time("created_at"),
                _time("last_used_at", null=True),
                _primary_key(table, "id"),
                sa.UniqueConstraint("credential_id", name="uq_passkeys_credential_id"),
                _user_key(table),
            ]
        case "challenges":
            return [
                _digest("id"),
                _user_id(null=True),
                sa.Column(
                    "purpose", sa.Enum("register", "sign_in", name="purpose"), nullable=False
                ),
                _digest("challenge"),
                _time("expires_at"),
                _primary_key(table, "id"),
                _user_key(table),
            ]
        case "login_sessions":
            return [
                _digest("token_hash"),
                _user_id(),
                _time("created_at"),
                _time("last_seen_at"),
                _time("expires_at"),
                sa.Column("user_agent", sa.String(255), nullable=False),
                _primary_key(table, "token_hash"),
                _user_key(table),
            ]
        case "recovery_codes":
            return [
                _user_id(),
                _digest("code_hash"),
                _time("created_at"),
                _time("confirmed_at", null=True),
                _primary_key(table, "user_id"),
                sa.UniqueConstraint("code_hash", name="uq_recovery_codes_code_hash"),
                _user_key(table),
            ]
        case "setup_links":
            return [
                _digest("token_hash"),
                _user_id(),
                _time("created_at"),
                _time("expires_at"),
                _time("used_at", null=True),
                _primary_key(table, "token_hash"),
                _user_key(table),
            ]
        case "audit_log":
            return [
                _id(),
                _time("at"),
                _user_id(null=True),
                sa.Column("action", sa.String(64), nullable=False),
                sa.Column("ip", sa.String(45), nullable=True),
                sa.Column("detail", sa.JSON, nullable=True),
                _primary_key(table, "id"),
                _user_key(table, ondelete="SET NULL"),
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
        # The log is checked too: it outlives its users, and can have entries before any.
        table in existing and bind.scalar(sa.text(f"SELECT EXISTS (SELECT 1 FROM {table})"))
        for table in ("users", "audit_log")
    ):
        raise RuntimeError(
            "this would delete accounts or the audit log; "
            "set ALLOW_DATA_LOSS=yes if that is what you want"
        )
    for table in reversed(TABLES):
        if table in existing:
            op.drop_table(table)
