"""Someone signed in, who attaches files to sources."""

import hashlib
import itertools
from typing import Any

from fastapi import FastAPI
from sqlalchemy import select
from sqlalchemy.orm import Session

from clcbook.attached.purposes import PURPOSES
from clcbook.models import Role, Source
from clcbook.uploads import store as uploads
from tests.integration.conftest import NOW
from tests.integration.test_outline import Json, Writer

STATUS = {"not_found": 404, "not_allowed": 403, "invalid_request": 422}
_numbers = itertools.count(1)
_sent: dict[int, uploads.Kept] = {}


def _take(db: Session, upload_id: int, user: object, purpose: str) -> uploads.Kept:
    return _sent[upload_id]


class Attacher(Writer):
    def __init__(self, app: FastAPI, db: Session, role: Role) -> None:
        super().__init__(app, db, role)
        self.data_dir = app.state.settings.data_dir
        uploads.take = _take

    def ask(self, method: str, path: str, body: Any = None, status: int = 200) -> Any:
        answer = self.http.request(method, f"/api/source-files{path}", json=body)
        assert answer.status_code == status, answer.text
        return answer.json()

    def refused(self, code: str, method: str, path: str, body: Any = None) -> None:
        assert self.ask(method, path, body, STATUS.get(code, 409)) == {"error": code}

    def source(self, key: str = "s" * 12) -> int:
        """The one with this key. It is made if it is not there."""
        self.db.rollback()
        found = self.db.scalar(select(Source.id).where(Source.made_key == key))
        if found is not None:
            return found
        made = Source(
            made_key=key,
            kind="newspaper",
            fields={"title": "River News"},
            note="",
            always_listed=False,
            revision=1,
            created_at=NOW,
            updated_at=NOW,
        )
        self.db.add(made)
        self.db.commit()
        return made.id

    def send(self, kind: Any, data: bytes, name: str) -> int:
        """The number of the upload."""
        extension = PURPOSES[kind].extension_of(data[:4096])
        assert extension is not None
        sha256 = hashlib.sha256(data).digest()
        kept = self.data_dir / "kept"
        kept.mkdir(exist_ok=True)
        (kept / f"{sha256.hex()}.{extension}").write_bytes(data)
        number = next(_numbers)
        _sent[number] = uploads.Kept(sha256, extension, len(data), name)
        return number

    def attach(self, kind: str, data: bytes, name: str, **more: Any) -> Json:
        upload = self.send(kind, data, name)
        body = {"key": f"{upload:012}", "source_id": self.source(), "kind": kind}
        made: Json = self.ask("POST", "", body | {"upload_id": upload} | more)
        return made

    def files(self) -> list[Json]:
        found: list[Json] = self.ask("GET", "")["files"]
        return found

    def parts(self, file: Json, which: str = "") -> list[Json]:
        found: list[Json] = self.ask("GET", f"/{file['id']}/parts{which}")["parts"]
        return found

    def find(self, words: str, **where: int) -> Json:
        found: Json = self.ask("POST", "/find", {"words": words, **where})
        return found
