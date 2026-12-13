"""The error classes, importable as `openwist.errors` as in 0.1. They are also available from `openwist` itself."""
from ._errors import *  # noqa: F401,F403
from ._errors import (APIConnectionError, APIStatusError, APITimeoutError, AuthenticationError, BadRequestError,  # noqa: F401
                      InsufficientCreditError, MissingApiKeyError, NotFoundError, OpenwistError, OverloadedError,
                      PermissionDeniedError, RateLimitError, RequestTooLargeError, ServerError, UnknownNameError,
                      UnknownSubsetError)
