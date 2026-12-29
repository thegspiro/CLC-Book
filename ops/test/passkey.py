"""A person with a passkey, for restore.sh: sets up, signs in, asks how the backups are, and has
PDFs made.

Run in the server's image, which has the packages it needs, with server/tests in /t/tests:
    passkey.py ADDRESS ORIGIN setup LINK | sign-in | me | backups | ask PIECE | pdf PIECE | pdfs |
        delete-pdfs
What a browser and a device would keep, the cookie and the key, is kept in /state.
"""

import base64
import hashlib
import http.client
import json
import sys
import time
from pathlib import Path
from typing import Any

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec

from tests.soft_passkey import SoftPasskey, _Credential

KEY = Path("/state/passkey.json")
COOKIE = Path("/state/cookie")
address, origin, command, *rest = sys.argv[1:]


def fetch(method: str, path: str, body: object = None) -> bytes:
    connection = http.client.HTTPConnection(address, timeout=30)
    headers = {"Origin": origin, "Content-Type": "application/json"}
    if COOKIE.exists():
        headers["Cookie"] = COOKIE.read_text()
    sent = None if body is None else json.dumps(body)
    connection.request(method, f"/api{path}", sent, headers)
    answer = connection.getresponse()
    content = answer.read()
    cookie = answer.getheader("Set-Cookie")
    if cookie:
        COOKIE.write_text(cookie.partition(";")[0])
    if answer.status >= 400:
        sys.exit(f"{answer.status} {content.decode()}")
    return content


def call(method: str, path: str, body: object = None) -> Any:
    content = fetch(method, path, body)
    return json.loads(content) if content else None


def load() -> SoftPasskey:
    kept = json.loads(KEY.read_text())
    passkey = SoftPasskey("localhost", origin)
    key = serialization.load_pem_private_key(kept["key"].encode(), None)
    assert isinstance(key, ec.EllipticCurvePrivateKey)
    credential = _Credential(base64.b64decode(kept["id"]), key, base64.b64decode(kept["user"]))
    passkey._credentials.append(credential)
    return passkey


def save(passkey: SoftPasskey) -> None:
    credential = passkey._credentials[-1]
    pem = credential.key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )
    kept = {
        "key": pem.decode(),
        "id": base64.b64encode(credential.id).decode(),
        "user": base64.b64encode(credential.user_handle).decode(),
    }
    KEY.write_text(json.dumps(kept))


if command == "setup":
    token = rest[0].partition("#")[2]
    begun = call("POST", "/setup/options", {"token": token})
    new = SoftPasskey("localhost", origin)
    answer = {
        "token": token,
        "challenge_id": begun["challenge_id"],
        "credential": new.create(begun["options"]),
        "label": "Test key",
    }
    call("POST", "/setup/verify", answer)
    save(new)
    code = call("POST", "/recovery-code")["code"]
    call("POST", "/recovery-code/confirm", {"code": code})
elif command == "sign-in":
    COOKIE.unlink(missing_ok=True)
    begun = call("POST", "/auth/options")
    signed = {"challenge_id": begun["challenge_id"], "credential": load().get(begun["options"])}
    print(call("POST", "/auth/verify", signed)["display_name"])
elif command == "me":
    print(call("GET", "/me")["display_name"])
elif command == "backups":
    print(json.dumps(call("GET", "/backups/status")))
elif command in ("ask", "pdf"):  # asks for one of this piece; "pdf" waits for it too
    wanted = {"layout": "draft", "piece_ids": [int(rest[0])]}
    asked = call("POST", "/exports", wanted)["id"]
    until = time.monotonic() + 60
    while command == "pdf":
        found = next(pdf for pdf in call("GET", "/exports")["exports"] if pdf["id"] == asked)
        if found["state"] == "done":
            break
        if found["state"] == "failed" or time.monotonic() > until:
            sys.exit(f"no PDF: {found['state']} {found['error']}")
        time.sleep(1)
elif command == "delete-pdfs":
    for pdf in call("GET", "/exports")["exports"]:
        call("DELETE", f"/exports/{pdf['id']}")
elif command == "pdfs":  # their numbers, and the checksum of what comes down
    for pdf in call("GET", "/exports")["exports"]:
        print(pdf["id"], hashlib.sha256(fetch("GET", f"/exports/{pdf['id']}/file")).hexdigest())
