"""The HTTP layer: urllib only, so the SDK has no required dependencies. Retries 429 and 503 and connection failures with backoff."""
from __future__ import annotations

import json
import random
import socket
import time
import urllib.error
import urllib.request
from typing import Any, Callable, Dict, Iterator, Optional

from . import errors

RETRY_STATUS = (429, 503)
MAX_WAIT = 60.0


class _Obj:
    """A JSON object whose keys read as attributes: ``r.choices[0].message.content``."""

    def __init__(self, data: Dict[str, Any]) -> None:
        object.__setattr__(self, "_d", data)

    def __getattr__(self, k: str) -> Any:
        try:
            return _wrap(self._d[k])
        except KeyError:
            raise AttributeError(k) from None

    def __getitem__(self, k: str) -> Any:
        return _wrap(self._d[k])

    def get(self, k: str, default: Any = None) -> Any:
        return _wrap(self._d[k]) if k in self._d else default

    def __contains__(self, k: object) -> bool:
        return k in self._d

    def to_dict(self) -> Dict[str, Any]:
        return self._d

    def __repr__(self) -> str:
        return f"{type(self).__name__}({self._d!r})"


def _wrap(v: Any) -> Any:
    if isinstance(v, dict):
        return _Obj(v)
    if isinstance(v, list):
        return [_wrap(x) for x in v]
    return v


class Transport:
    def __init__(self, api_key: Optional[str], base_url: str, timeout: float, max_retries: int,
                 sleep: Callable[[float], None] = time.sleep, user_agent: str = "") -> None:
        self._key, self.base_url, self.timeout, self.max_retries, self._sleep, self._ua = api_key, base_url.rstrip("/"), timeout, max_retries, sleep, user_agent

    def _request(self, method: str, path: str, body: Any, stream: bool) -> urllib.request.Request:
        if not self._key:
            raise errors.AuthenticationError("No API key. Pass api_key=... or set OPENWIST_API_KEY. Create a key at https://platform.openwist.com/console/keys.")
        h = {"Authorization": "Bearer " + self._key, "Accept": "text/event-stream" if stream else "application/json", "User-Agent": self._ua}
        data = None
        if body is not None:
            h["Content-Type"] = "application/json"
            data = json.dumps(body).encode("utf-8")
        return urllib.request.Request(self.base_url + path, data=data, headers=h, method=method)

    def _wait(self, attempt: int, retry_after: Optional[float]) -> float:
        base = retry_after if retry_after is not None else min(MAX_WAIT, 0.5 * (2 ** attempt))
        return min(MAX_WAIT, base + random.random() * 0.25)

    def _open(self, method: str, path: str, body: Any, stream: bool):
        """Opens the connection, retrying where it is safe, and returns the response object."""
        attempt = 0
        while True:
            req = self._request(method, path, body, stream)
            try:
                return urllib.request.urlopen(req, timeout=self.timeout)
            except urllib.error.HTTPError as e:
                try:
                    raw = e.read()
                    parsed = json.loads(raw.decode("utf-8")) if raw else None
                except Exception:
                    parsed = None
                err = errors.from_response(e.code, parsed, {k.lower(): v for k, v in e.headers.items()})
                if e.code in RETRY_STATUS and attempt < self.max_retries:
                    self._sleep(self._wait(attempt, getattr(err, "retry_after", None)))
                    attempt += 1
                    continue
                raise err from None
            except (socket.timeout, TimeoutError) as e:
                if attempt < self.max_retries:
                    self._sleep(self._wait(attempt, None)); attempt += 1; continue
                raise errors.APITimeoutError("The request timed out.") from e
            except urllib.error.URLError as e:
                if isinstance(getattr(e, "reason", None), (socket.timeout, TimeoutError)):
                    if attempt < self.max_retries:
                        self._sleep(self._wait(attempt, None)); attempt += 1; continue
                    raise errors.APITimeoutError("The request timed out.") from e
                if attempt < self.max_retries:
                    self._sleep(self._wait(attempt, None)); attempt += 1; continue
                raise errors.APIConnectionError("Could not reach the Openwist API: " + str(getattr(e, "reason", e))) from e

    def json(self, method: str, path: str, body: Any = None) -> Any:
        with self._open(method, path, body, False) as r:
            raw = r.read()
        try:
            return json.loads(raw.decode("utf-8"))
        except ValueError as e:
            raise errors.APIStatusError("The API returned something that is not JSON.", status=200) from e

    def stream(self, path: str, body: Any) -> Iterator[Dict[str, Any]]:
        """Yields each decoded ``data:`` chunk of a server-sent-events response until ``[DONE]``."""
        r = self._open("POST", path, body, True)
        try:
            for line in r:
                line = line.decode("utf-8", "replace").strip()
                if not line or line.startswith(":") or not line.startswith("data:"):
                    continue
                payload = line[5:].strip()
                if payload == "[DONE]":
                    return
                try:
                    chunk = json.loads(payload)
                except ValueError:
                    continue
                if isinstance(chunk, dict) and isinstance(chunk.get("error"), dict):
                    raise errors.from_response(500, chunk, None)
                yield chunk
        except (socket.timeout, TimeoutError) as e:
            raise errors.APITimeoutError("The stream timed out.") from e
        finally:
            r.close()
