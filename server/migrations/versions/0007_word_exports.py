"""Word exports: the list of PDFs can hold Word files too.

A run that stopped partway can simply be run again: the statement gives the column its whole
definition, and MySQL does that at once or not at all.
"""

import os

import sqlalchemy as sa
from alembic import op

revision = "0007"
down_revision = "0005"
branch_labels = None
depends_on = None

_IS_WORD = "SELECT EXISTS (SELECT 1 FROM exports WHERE layout = 'word')"


def upgrade() -> None:
    # INSTANT fails where MySQL would have to write the rows anew. A value at the end needs none
    # of that.
    op.execute(
        "ALTER TABLE exports MODIFY layout ENUM('draft', 'word') NOT NULL, ALGORITHM=INSTANT"
    )


def downgrade() -> None:
    bind = op.get_bind()
    if os.environ.get("ALLOW_DATA_LOSS") != "yes" and bind.scalar(sa.text(_IS_WORD)):
        raise RuntimeError(
            "this would delete the Word files from the list of exports; set ALLOW_DATA_LOSS=yes "
            "if that is what you want"
        )
    # Each export goes with its job.
    op.execute("DELETE FROM jobs WHERE kind = 'word'")
    op.execute("ALTER TABLE exports MODIFY layout ENUM('draft') NOT NULL")
