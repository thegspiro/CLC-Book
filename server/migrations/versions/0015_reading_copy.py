"""The reading copy: the list of exports can hold one too.

As in 0006, a run that stopped partway can simply be run again.
"""

import os

import sqlalchemy as sa
from alembic import op

revision = "0015"
down_revision = "0013"  # 0014, the photos, once that is there
branch_labels = None
depends_on = None

_IS_READING = "SELECT EXISTS (SELECT 1 FROM exports WHERE layout = 'reading')"


def upgrade() -> None:
    # INSTANT fails where MySQL would have to write the rows anew. A value at the end needs none
    # of that.
    op.execute(
        "ALTER TABLE exports MODIFY layout ENUM('draft', 'word', 'everything', 'reading') "
        "NOT NULL, ALGORITHM=INSTANT"
    )


def downgrade() -> None:
    bind = op.get_bind()
    if os.environ.get("ALLOW_DATA_LOSS") != "yes" and bind.scalar(sa.text(_IS_READING)):
        raise RuntimeError(
            "this would delete the reading copies from the list of exports; set "
            "ALLOW_DATA_LOSS=yes if that is what you want"
        )
    # Each export goes with its job.
    op.execute("DELETE FROM jobs WHERE kind = 'reading'")
    op.execute("ALTER TABLE exports MODIFY layout ENUM('draft', 'word', 'everything') NOT NULL")
