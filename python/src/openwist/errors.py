"""Typed errors. Every error carries the HTTP status, the API's error code and the request id when there is one."""
from __future__ import annotations

from typing import Any, Optional


class OpenwistError(Exception):
    """Base class for every error the SDK raises."""

    def __init__(self, message: str, *, status: Optional[int] = None, code: Optional[str] = None,
                 request_id: Optional[str] = None, body: Any = None) -> None:
        super().__init__(message)
        self.message = message
        self.status = status
        self.code = code
        self.request_id = request_id
        self.body = body

    def __str__(self) -> str:
        bits = [self.message]
        if self.status:
            bits.append(f"(HTTP {self.status}" + (f", {self.code}" if self.code else "") + (f", request {self.request_id}" if self.request_id else "") + ")")
        return " ".join(bits)


class APIConnectionError(OpenwistError):
    """The server could not be reached."""


class APITimeoutError(APIConnectionError):
    """The request took longer than the timeout."""


class APIStatusError(OpenwistError):
    """The API answered with an error status."""


class BadRequestError(APIStatusError):
    """400 or 422: the request was not valid."""


class AuthenticationError(APIStatusError):
    """401: the key is missing, wrong or revoked."""


class InsufficientCreditError(APIStatusError):
    """402: the organisation has no credit left. Never retried; add credit in the console."""


class PermissionDeniedError(APIStatusError):
    """403: the key is not allowed to do this (for example a monthly cap was reached)."""


class NotFoundError(APIStatusError):
    """404."""


class RateLimitError(APIStatusError):
    """429: too many requests or tokens. ``retry_after`` is the number of seconds the API asked you to wait."""

    def __init__(self, message: str, *, retry_after: Optional[float] = None, **kw: Any) -> None:
        super().__init__(message, **kw)
        self.retry_after = retry_after


class ServerError(APIStatusError):
    """5xx: something went wrong on the server, or it is busy (503)."""

    def __init__(self, message: str, *, retry_after: Optional[float] = None, **kw: Any) -> None:
        super().__init__(message, **kw)
        self.retry_after = retry_after


def from_response(status: int, body: Any, headers: Any) -> OpenwistError:
    """Builds the right error from a status, a decoded JSON body (or None) and the response headers."""
    err = body.get("error") if isinstance(body, dict) else None
    if isinstance(err, dict):
        message, code = str(err.get("message") or ""), err.get("code") or err.get("type")
    elif isinstance(body, dict) and isinstance(body.get("detail"), str):
        message, code = body["detail"], None
    else:
        message, code = "", None
    message = message or f"The API answered with status {status}."
    rid = headers.get("x-request-id") if headers else None
    ra = None
    if headers and headers.get("retry-after"):
        try:
            ra = max(0.0, float(headers.get("retry-after")))
        except ValueError:
            ra = None
    kw = dict(status=status, code=code if code is None else str(code), request_id=rid, body=body)
    if status == 401:
        return AuthenticationError(message, **kw)
    if status == 402:
        return InsufficientCreditError(message, **kw)
    if status == 403:
        return PermissionDeniedError(message, **kw)
    if status == 404:
        return NotFoundError(message, **kw)
    if status == 429:
        return RateLimitError(message, retry_after=ra, **kw)
    if status in (400, 409, 413, 422):
        return BadRequestError(message, **kw)
    if status >= 500:
        return ServerError(message, retry_after=ra, **kw)
    return APIStatusError(message, **kw)
