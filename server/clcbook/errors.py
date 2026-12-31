"""Errors that reach the browser as {"error": code}, some with the piece or the
photo that it is about, or how many bytes of a file are here."""


class ApiError(Exception):
    """Raise to answer a request with this status and code."""

    def __init__(
        self,
        status: int,
        code: str,
        piece_id: int | None = None,
        *,
        received: int | None = None,
        photo_id: int | None = None,
    ) -> None:
        super().__init__(status, code)
        self.status = status
        self.code = code
        self.piece_id = piece_id
        self.received = received
        self.photo_id = photo_id
