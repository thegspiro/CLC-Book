"""Full downloads: the list of exports can hold one with everything in it too.

As in 0006, a run that stopped partway can simply be run again.
"""

import os

import sqlalchemy as sa
from alembic import op

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None

_IS_EVERYTHING = "SELECT EXISTS (SELECT 1 FROM exports WHERE layout = 'everything')"


def upgrade() -> None:
    # INSTANT fails where MySQL would have to write the rows anew. A value at the end needs none
    # of that.
    op.execute(
        "ALTER TABLE exports MODIFY layout ENUM('draft', 'word', 'everything') NOT NULL, "
        "ALGORITHM=INSTANT"
    )


def downgrade() -> None:
    bind = op.get_bind()
    if os.environ.get("ALLOW_DATA_LOSS") != "yes" and bind.scalar(sa.text(_IS_EVERYTHING)):
        raise RuntimeError(
            "this would delete the full downloads from the list of exports; set "
            "ALLOW_DATA_LOSS=yes if that is what you want"
        )
    # Each export goes with its job.
    op.execute("DELETE FROM jobs WHERE kind = 'everything'")
    op.execute("ALTER TABLE exports MODIFY layout ENUM('draft', 'word') NOT NULL")
