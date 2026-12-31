"""Photos: what is known of each, the people in it, its earlier versions, and which of the files in
the folder for photos on the server were taken in.

As in 0002, every table is made only if it is missing, so a run that stopped partway can simply
be run again. Nothing that was there before is changed.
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

# Each comes after the tables it refers to.
TABLES = ("photos", "photo_people", "photo_versions", "photo_folder_runs", "photo_folder_files")


def _reference(name: str, *, null: bool = True) -> sa.Column[int]:
    return sa.Column(name, sa.BigInteger, autoincrement=False, nullable=null)


def _id() -> sa.Column[int]:
    return sa.Column("id", sa.BigInteger, autoincrement=True, nullable=False)


def _time(name: str, *, null: bool = False) -> sa.Column[Any]:
    return sa.Column(name, mysql.DATETIME(fsp=6), nullable=null)


def _foreign_key(table: str, column: str, other: str, ondelete: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        [column], [f"{other}.id"], name=f"fk_{table}_{column}_{other}", ondelete=ondelete
    )


def _user_key(table: str, column: str) -> sa.ForeignKeyConstraint:
    return _foreign_key(table, column, "users", "SET NULL")


def _content() -> list[sa.schema.SchemaItem]:
    """What is written about a photo, in it and in each of its versions."""
    return [
        sa.Column("revision", sa.Integer, nullable=False),
        sa.Column("caption", sa.JSON, nullable=False),
        sa.Column("credit", sa.String(300), nullable=False),
        sa.Column("taken", sa.JSON, nullable=True),
        _reference("place_id"),
        sa.Column("permission", sa.String(1000), nullable=False),
        # The longest note takes 80,000 bytes, and a Text holds 65,535.
        sa.Column("note", mysql.MEDIUMTEXT, nullable=False),
    ]


def _columns(table: str) -> list[sa.schema.SchemaItem]:
    match table:
        case "photos":
            return [
                _id(),
                sa.Column("made_key", sa.String(12), nullable=False),
                sa.Column("sha256", mysql.BINARY(32), nullable=False),
                sa.Column("extension", sa.String(10), nullable=False),
                sa.Column("bytes", sa.BigInteger, nullable=False),
                sa.Column("file_name", sa.String(255), nullable=False),
                sa.Column("width", sa.Integer, nullable=True),
                sa.Column("height", sa.Integer, nullable=True),
                sa.Column("state", sa.Enum("waits", "ready", "faulty"), nullable=False),
                sa.Column("problem", sa.String(40), nullable=True),
                sa.Column("tries", sa.Integer, nullable=False, server_default=sa.text("0")),
                _time("try_at", null=True),
                *_content(),
                _time("created_at"),
                _reference("created_by"),
                _time("updated_at"),
                _reference("updated_by"),
                _time("removed_at", null=True),
                sa.PrimaryKeyConstraint("id", name="pk_photos"),
                sa.UniqueConstraint("made_key", name="uq_photos_made_key"),
                sa.UniqueConstraint("sha256", name="uq_photos_sha256"),
                _foreign_key(table, "place_id", "subjects", "RESTRICT"),
                _user_key(table, "created_by"),
                _user_key(table, "updated_by"),
            ]
        case "photo_people":
            return [
                _reference("photo_id", null=False),
                _reference("subject_id", null=False),
                sa.Column("position", sa.Integer, nullable=False),
                sa.PrimaryKeyConstraint("photo_id", "subject_id", name="pk_photo_people"),
                _foreign_key(table, "photo_id", "photos", "CASCADE"),
                _foreign_key(table, "subject_id", "subjects", "RESTRICT"),
            ]
        case "photo_versions":
            return [
                _id(),
                _reference("photo_id", null=False),
                *_content(),
                sa.Column("people", sa.JSON, nullable=False),
                sa.Column("change_key", sa.String(12), nullable=True),
                _time("created_at"),
                _reference("created_by"),
                sa.PrimaryKeyConstraint("id", name="pk_photo_versions"),
                sa.UniqueConstraint("photo_id", "revision", name="uq_photo_versions_photo_id"),
                _foreign_key(table, "photo_id", "photos", "CASCADE"),
                _foreign_key(table, "place_id", "subjects", "RESTRICT"),
                _user_key(table, "created_by"),
            ]
        case "photo_folder_runs":
            return [
                _id(),
                _reference("job_id"),
                sa.Column("files", sa.Integer, nullable=True),
                _time("started_at"),
                _reference("started_by"),
                _time("ended_at", null=True),
                sa.Column("stopped", sa.Boolean, nullable=False),
                sa.PrimaryKeyConstraint("id", name="pk_photo_folder_runs"),
                _foreign_key(table, "job_id", "jobs", "SET NULL"),
                _user_key(table, "started_by"),
            ]
        case "photo_folder_files":
            return [
                _id(),
                sa.Column("path_sha256", mysql.BINARY(32), nullable=False),
                sa.Column("name", sa.String(1000), nullable=False),
                sa.Column("bytes", sa.BigInteger, nullable=False),
                sa.Column("changed_ns", sa.BigInteger, nullable=False),
                sa.Column("result", sa.Enum("new", "there", "trouble", "other"), nullable=False),
                sa.Column("problem", sa.String(40), nullable=True),
                _reference("photo_id"),
                _reference("damaged_id"),
                _reference("run_id", null=False),
                sa.PrimaryKeyConstraint("id", name="pk_photo_folder_files"),
                sa.UniqueConstraint("path_sha256", name="uq_photo_folder_files_path_sha256"),
                _foreign_key(table, "photo_id", "photos", "CASCADE"),
                _foreign_key(table, "damaged_id", "photos", "SET NULL"),
                _foreign_key(table, "run_id", "photo_folder_runs", "CASCADE"),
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
    if (
        os.environ.get("ALLOW_DATA_LOSS") != "yes"
        and "photos" in existing
        and bind.scalar(sa.text("SELECT EXISTS (SELECT 1 FROM photos)"))
    ):
        raise RuntimeError(
            "this would delete what is written about the photos; set ALLOW_DATA_LOSS=yes if that "
            "is what you want"
        )
    for table in reversed(TABLES):
        if table in existing:
            op.drop_table(table)
