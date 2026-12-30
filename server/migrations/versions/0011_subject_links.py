"""Family: who is related to whom among the records of people.

As in 0002, the table is made only if it is missing, so a run that stopped partway can simply be
run again. Nothing that was there before is changed.
"""

import os

import sqlalchemy as sa
from alembic import op

revision = "0011"
down_revision = "0010"
branch_labels = None
depends_on = None

TABLE = "subject_links"


def _person(name: str) -> list[sa.schema.SchemaItem]:
    return [
        sa.Column(name, sa.BigInteger, autoincrement=False, nullable=False),
        sa.ForeignKeyConstraint(
            [name], ["subjects.id"], name=f"fk_{TABLE}_{name}_subjects", ondelete="RESTRICT"
        ),
    ]


def upgrade() -> None:
    if TABLE in sa.inspect(op.get_bind()).get_table_names():
        return
    op.create_table(
        TABLE,
        sa.Column("id", sa.BigInteger, autoincrement=True, nullable=False),
        *_person("from_id"),
        *_person("to_id"),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("words", sa.String(200), nullable=False),
        sa.PrimaryKeyConstraint("id", name=f"pk_{TABLE}"),
        sa.UniqueConstraint("from_id", "to_id", "kind", name=f"uq_{TABLE}_from_id"),
        # In the same statement, so that the table is never there without it.
        sa.Index(f"ix_{TABLE}_to_id", "to_id"),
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
            "this would delete how people are related; set ALLOW_DATA_LOSS=yes if that is what "
            "you want"
        )
    op.drop_table(TABLE)
