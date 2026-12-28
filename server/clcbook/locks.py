"""The one named lock on the database, shared by everything that must not run at the same time.

A migration holds it for its whole run, and `clcbook setup-link` through all of its commits.
So a downgrade cannot find the tables empty while the first account is being made.
"""

DATABASE_LOCK = "clcbook_database"


class LockBusy(RuntimeError):
    """The lock was not had in time."""
