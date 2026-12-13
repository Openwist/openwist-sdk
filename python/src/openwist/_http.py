"""HTTP transport on the standard library: retries, streaming, safe redirects."""
from __future__ import annotations

import json
import os
import random
import socket
import time
import urllib.error
import urllib.parse
import urllib.request
import ssl
from typing import Any, Callable, Iterator, Optional

from . import _errors as E
from ._obj import Obj

DEFAULT_BASE_URL = "https://api.openwist.com/v1"
RETRY_STATUSES = (429, 503)
MAX_RETRY_WAIT = 60.0
MAX_BODY = 64 * 1024 * 1024   # refuse to read more than this from any response


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Never follow redirects: urllib would forward the Authorization header to the new host."""
    def redirect_request(self, *a, **k):
        return None


def _is_local(host: str) -> bool:
    return host in ("localhost", "127.0.0.1", "::1") or host.endswith(".localhost")


def check_base_url(url: str, allow_insecure: bool) -> str:
    p = urllib.parse.urlsplit(url)
    if p.scheme not in ("http", "https") or not p.hostname:
        raise ValueError("base_url must be an http(s) URL")
    if p.scheme == "http" and not (allow_insecure or _is_local(p.hostname)):
        raise ValueError("base_url must use https (your API key would travel in clear text); "
                         "pass allow_insecure=True only for a trusted private network")
    if p.username or p.password:
        raise ValueError("base_url must not contain credentials")
    return url.rstrip("/")


def retry_delay(attempt: int, retry_after: Optional[float], rand: Callable[[], float]) -> float:
    if retry_after is not None:
        return min(max(retry_after, 0.0), MAX_RETRY_WAIT) + rand()
    return min(0.5 * (2 ** attempt), 8.0) + rand() * 0.5


def _parse_retry_after(v: Optional[str]) -> Optional[float]:
    try:
        return float(v) if v is not None else None
    except ValueError:
        return None


class Response:
    """An open HTTP response (status, headers, body readers)."""
    def __init__(self, raw, status: int, headers):
        self.raw, self.status, self.headers = raw, status, headers

    def read(self) -> bytes:
        data = self.raw.read(MAX_BODY + 1)
        if len(data) > MAX_BODY:
            raise E.OpenwistError("The response is larger than the SDK accepts.")
        return data

    def json(self) -> Obj:
        try:
            return Obj(json.loads(self.read().decode("utf-8")))
        except ValueError:
            raise E.OpenwistError("The API returned a response that is not JSON.", status=self.status)

    def lines(self) -> Iterator[str]:
        for line in self.raw:
            yield line.decode("utf-8", "replace").rstrip("\r\n")

    def close(self) -> None:
        try:
            self.raw.close()
        except Exception:
            pass


class Transport:
    def __init__(self, *, api_key: Optional[str], base_url: str, timeout: float, max_retries: int,
                 headers: Optional[dict] = None, sleep: Callable[[float], None] = time.sleep,
                 rand: Callable[[], float] = random.random, user_agent: str = "openwist-python"):
        self.api_key, self.base_url, self.timeout = api_key, base_url, timeout
        self.max_retries, self.extra_headers = max_retries, dict(headers or {})
        self._sleep, self._rand, self.user_agent = sleep, rand, user_agent
        self._opener = urllib.request.build_opener(_NoRedirect, urllib.request.HTTPSHandler(context=ssl.create_default_context()))
        self.last_rate_limit: dict = {}

    def _key(self) -> str:
        if not self.api_key:
            raise E.MissingApiKeyError("No API key. Set OPENWIST_API_KEY or pass api_key=...", code="missing_api_key")
        return self.api_key

    def request(self, method: str, path: str, *, json_body: Any = None, data: Optional[bytes] = None,
                content_type: Optional[str] = None, accept: str = "application/json", auth: bool = True,
                timeout: Optional[float] = None, retries: Optional[int] = None, params: Optional[dict] = None) -> Response:
        url = self.base_url + path + ("?" + urllib.parse.urlencode(params) if params else "")
        headers = {"Accept": accept, "User-Agent": self.user_agent, **self.extra_headers}
        if auth:
            headers["Authorization"] = "Bearer " + self._key()
        body = data
        if json_body is not None:
            body, content_type = json.dumps(json_body).encode("utf-8"), "application/json"
        if content_type:
            headers["Content-Type"] = content_type
        limit = self.max_retries if retries is None else retries
        attempt = 0
        while True:
            req = urllib.request.Request(url, data=body, method=method, headers=headers)
            try:
                raw = self._opener.open(req, timeout=timeout or self.timeout)
                resp = Response(raw, raw.status, raw.headers)
                self._note_limits(resp.headers)
                return resp
            except urllib.error.HTTPError as e:
                retry_after = _parse_retry_after(e.headers.get("Retry-After"))
                err = self._http_error(e, method, url, retry_after)
                e.close()
                if e.code in RETRY_STATUSES and attempt < limit:
                    self._sleep(retry_delay(attempt, retry_after, self._rand))
                    attempt += 1
                    continue
                raise err from None
            except (socket.timeout, TimeoutError):
                raise E.APITimeoutError("The request timed out.", method=method, url=url) from None
            except urllib.error.URLError as e:
                reason = e.reason
                if isinstance(reason, (socket.timeout, TimeoutError)):
                    raise E.APITimeoutError("The request timed out.", method=method, url=url) from None
                # Only failures that happen before anything is sent are safe to retry.
                if isinstance(reason, (socket.gaierror, ConnectionRefusedError)) and attempt < limit:
                    self._sleep(retry_delay(attempt, None, self._rand))
                    attempt += 1
                    continue
                raise E.APIConnectionError(f"Could not reach the API: {reason}", method=method, url=url) from None

    def _note_limits(self, headers) -> None:
        lim = {k.lower(): v for k, v in headers.items() if k.lower().startswith("x-ratelimit-")}
        if lim:
            self.last_rate_limit = lim

    @staticmethod
    def _http_error(e: urllib.error.HTTPError, method: str, url: str, retry_after) -> E.OpenwistError:
        message, code, typ = f"HTTP {e.code}", None, None
        try:
            payload = json.loads(e.read(65536).decode("utf-8", "replace"))
            info = payload.get("error", payload) if isinstance(payload, dict) else {}
            if isinstance(info, dict):
                message, code, typ = info.get("message") or message, info.get("code"), info.get("type")
            elif isinstance(info, str):
                message = info
        except (ValueError, OSError):
            pass
        if 300 <= e.code < 400:
            message = "The API tried to redirect the request; the SDK does not follow redirects."
        return E.error_for(e.code, message, code, typ, retry_after, method, url)

    # ---- helpers ------------------------------------------------------
    def json(self, method: str, path: str, **kw) -> Obj:
        resp = self.request(method, path, **kw)
        try:
            return resp.json()
        finally:
            resp.close()

    def sse(self, path: str, body: dict, **kw) -> Iterator[Obj]:
        """POST and yield each `data:` event of a server-sent stream as an Obj."""
        resp = self.request("POST", path, json_body=body, accept="text/event-stream", **kw)
        try:
            for line in resp.lines():
                if not line.startswith("data:"):
                    continue
                chunk = line[5:].strip()
                if chunk == "[DONE]":
                    return
                try:
                    event = json.loads(chunk)
                except ValueError:
                    continue
                if isinstance(event, dict) and "error" in event and "choices" not in event:
                    info = event["error"] if isinstance(event["error"], dict) else {"message": str(event["error"])}
                    raise E.OpenwistError(info.get("message", "The stream ended with an error."),
                                          code=info.get("code"), type=info.get("type"))
                yield Obj(event)
        finally:
            resp.close()
