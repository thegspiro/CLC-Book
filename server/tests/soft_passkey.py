"""An authenticator in software: a real P-256 key and the bytes a browser would send.

It goes through py_webauthn's own checks. The switches make it misbehave.
"""

import hashlib
import json
import os
from dataclasses import dataclass
from typing import Any

import cbor2
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from webauthn.helpers import base64url_to_bytes, bytes_to_base64url

_USER_PRESENT = 0x01
_USER_VERIFIED = 0x04
_HAS_CREDENTIAL = 0x40


@dataclass
class _Credential:
    id: bytes
    key: ec.EllipticCurvePrivateKey
    user_handle: bytes


class SoftPasskey:
    def __init__(self, rp_id: str, origin: str) -> None:
        self.rp_id = rp_id
        self.origin = origin
        self.user_verified = True
        self.counter = 0  # what it reports; 0 means it keeps no counter
        self.reuse_credential = False  # register the last credential again, ignoring exclusions
        self.user_handle: bytes | None = None  # reported instead of the registered one
        self.send_user_handle = True  # some authenticators leave it out
        self._credentials: list[_Credential] = []

    def create(self, options: dict[str, Any]) -> dict[str, Any]:
        excluded = {base64url_to_bytes(c["id"]) for c in options.get("excludeCredentials", [])}
        if self.reuse_credential:
            credential = self._credentials[-1]
        else:
            assert not excluded & {c.id for c in self._credentials}, "already registered"
            credential = self._new(base64url_to_bytes(options["user"]["id"]))
        numbers = credential.key.public_key().public_numbers()
        public_key = cbor2.dumps(
            {1: 2, 3: -7, -1: 1, -2: numbers.x.to_bytes(32), -3: numbers.y.to_bytes(32)}
        )
        attested = bytes(16) + len(credential.id).to_bytes(2) + credential.id + public_key
        attestation = {
            "fmt": "none",
            "attStmt": {},
            "authData": self._authenticator_data(_HAS_CREDENTIAL, attested),
        }
        return self._answer(
            credential,
            {
                "clientDataJSON": self._client_data("webauthn.create", options),
                "attestationObject": bytes_to_base64url(cbor2.dumps(attestation)),
                "transports": ["internal", "hybrid"],
            },
        )

    def get(self, options: dict[str, Any]) -> dict[str, Any]:
        # One that has never registered answers with a key the server does not know.
        credential = self._credentials[-1] if self._credentials else self._new(os.urandom(64))
        client_data = self._client_data("webauthn.get", options)
        data = self._authenticator_data(0, b"")
        signed = data + hashlib.sha256(base64url_to_bytes(client_data)).digest()
        answer = self._answer(
            credential,
            {
                "clientDataJSON": client_data,
                "authenticatorData": bytes_to_base64url(data),
                "signature": bytes_to_base64url(
                    credential.key.sign(signed, ec.ECDSA(hashes.SHA256()))
                ),
                "userHandle": bytes_to_base64url(self.user_handle or credential.user_handle),
            },
        )
        if not self.send_user_handle:
            del answer["response"]["userHandle"]
        return answer

    def _new(self, user_handle: bytes) -> _Credential:
        credential = _Credential(
            os.urandom(32), ec.generate_private_key(ec.SECP256R1()), user_handle
        )
        self._credentials.append(credential)
        return credential

    def _authenticator_data(self, extra_flags: int, attested: bytes) -> bytes:
        flags = _USER_PRESENT | extra_flags | (_USER_VERIFIED if self.user_verified else 0)
        rp_hash = hashlib.sha256(self.rp_id.encode()).digest()
        return rp_hash + bytes([flags]) + self.counter.to_bytes(4) + attested

    def _client_data(self, kind: str, options: dict[str, Any]) -> str:
        data = {"type": kind, "challenge": options["challenge"], "origin": self.origin}
        return bytes_to_base64url(json.dumps(data).encode())

    def _answer(self, credential: _Credential, response: dict[str, Any]) -> dict[str, Any]:
        return {
            "id": bytes_to_base64url(credential.id),
            "rawId": bytes_to_base64url(credential.id),
            "type": "public-key",
            "response": response,
        }
