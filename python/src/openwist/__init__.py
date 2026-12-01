"""Openwist SDK: the Exa API, open-weight models, datasets and developer tools in one package."""
__version__ = "0.1.0"

from .client import Openwist, DEFAULT_BASE_URL, DEFAULT_MODEL  # noqa: E402
from .errors import (  # noqa: E402
    APIConnectionError, APIStatusError, APITimeoutError, AuthenticationError, BadRequestError, InsufficientCreditError,
    NotFoundError, OpenwistError, PermissionDeniedError, RateLimitError, ServerError,
)

__all__ = ["Openwist", "DEFAULT_BASE_URL", "DEFAULT_MODEL", "OpenwistError", "APIConnectionError", "APITimeoutError", "APIStatusError",
           "AuthenticationError", "BadRequestError", "InsufficientCreditError", "NotFoundError", "PermissionDeniedError", "RateLimitError", "ServerError", "__version__"]
