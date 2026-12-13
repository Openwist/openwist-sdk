"""Typed exceptions.  Every API error carries the status, code, type and message."""
from __future__ import annotations
from typing import Optional


class OpenwistError(Exception):
    """Base class for everything the SDK raises on purpose."""

    def __init__(self, message: str, *, status: Optional[int] = None, code: Optional[str] = None,
                 type: Optional[str] = None, retry_after: Optional[float] = None,
                 method: Optional[str] = None, url: Optional[str] = None):
        super().__init__(message)
        self.message, self.status, self.code, self.type = message, status, code, type
        self.retry_after, self.method, self.url = retry_after, method, url

    def __str__(self) -> str:
        bits = [self.message]
        if self.status:
            bits.append(f"(HTTP {self.status}{', ' + self.code if self.code else ''})")
        return " ".join(bits)


class APIConnectionError(OpenwistError):
    """The API could not be reached (DNS, refused connection, TLS)."""

class APITimeoutError(APIConnectionError):
    """The API did not answer within the timeout."""

class APIStatusError(OpenwistError):
    """The API answered with an error status. Every error below, except connection errors, is one of these."""


class BadRequestError(APIStatusError): """400: the request is malformed."""
class AuthenticationError(APIStatusError): """401: the key is missing, mistyped or revoked."""
class MissingApiKeyError(AuthenticationError): """No key was given and OPENWIST_API_KEY is not set."""
class InsufficientCreditError(APIStatusError): """402: the organisation has no credit left.  Never retried."""
class PermissionDeniedError(APIStatusError): """403: the organisation is suspended."""
class NotFoundError(APIStatusError): """404: unknown model or route."""
class UnknownNameError(NotFoundError, KeyError):
    """A model or dataset name that is not in the catalogue (also a KeyError, as in 0.1)."""
class UnknownSubsetError(NotFoundError, ValueError):
    """A dataset subset that does not exist (also a ValueError, as in 0.1)."""
class RequestTooLargeError(APIStatusError): """413: messages or audio are too large."""
class RateLimitError(APIStatusError): """429: a limit was reached; see retry_after."""
class ServerError(APIStatusError): """5xx other than 503."""
class OverloadedError(ServerError): """503: Exa could not answer just now.  Retried automatically."""

_BY_STATUS = {400: BadRequestError, 401: AuthenticationError, 402: InsufficientCreditError,
              403: PermissionDeniedError, 404: NotFoundError, 413: RequestTooLargeError,
              429: RateLimitError, 503: OverloadedError}


def error_for(status: int, message: str, code=None, type=None, retry_after=None, method=None, url=None) -> OpenwistError:
    cls = _BY_STATUS.get(status) or (ServerError if status >= 500 else APIStatusError)
    return cls(message, status=status, code=code, type=type, retry_after=retry_after, method=method, url=url)
