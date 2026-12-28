"""Errors that reach the browser as {"error": code}."""


class ApiError(Exception):
    """Raise to answer a request with this status and code."""

    def __init__(self, status: int, code: str) -> None:
        super().__init__(status, code)
        self.status = status
        self.code = code
