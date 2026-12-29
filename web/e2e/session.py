"""Signs in the one person there is, straight in the database of a browser test.

Only Chromium has a stand-in for a passkey, and other browsers have to be tested too. This is not
part of the server, which has no such way in: whoever runs it needs the database's password.
"""

import secrets
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from clcbook.auth.guard import COOKIE
from clcbook.auth.sessions import add_session
from clcbook.config import Settings
from clcbook.db import make_engine
from clcbook.models import Passkey, RecoveryCode, User

with Session(make_engine(Settings())) as db:  # type: ignore[call-arg]
    now = datetime.now(UTC)
    user = db.scalars(select(User)).one()
    # As after setting up, but nobody can sign in with these.
    db.add(
        Passkey(
            user_id=user.id,
            credential_id=secrets.token_bytes(32),
            public_key=b"",
            sign_count=0,
            label="Test",
            transports=[],
            created_at=now,
        )
    )
    db.add(
        RecoveryCode(
            user_id=user.id,
            code_hash=secrets.token_bytes(32),
            created_at=now,
            confirmed_at=now,
        )
    )
    token = add_session(db, user, "Test", now)
    db.commit()
print(COOKIE, token)
