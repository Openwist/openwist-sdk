"""Openwist public API: media and search endpoints under /v1.

Adds four endpoints to the existing /v1 gateway (which already serves
/v1/chat/completions and /v1/models):

    POST /v1/images/generations     text -> image
    POST /v1/audio/transcriptions   speech -> text
    POST /v1/audio/speech           text -> speech
    POST /v1/search                 web search

The module is framework-light on purpose.  It builds plain Starlette routes
(FastAPI accepts them unchanged) and takes everything environment specific
through a `Deps` object, so the gateway keeps ownership of API-key checks,
credit and rate limiting, and the provider functions already used by the
Exa app (providers.speak, providers.groq_stt, tools/generate_image, ddg_search).

Wire it in once, where the gateway app is created:

    import v1_media
    v1_media.mount(app, v1_media.Deps(
        authorize=gateway_authorize,      # async (request) -> principal, raises ApiError
        meter=gateway_meter,              # async (principal, kind, units) -> None, raises ApiError
        generate_image=tools.generate_image,
        fetch_image=...,                  # optional, defaults to an httpx download
        transcribe=providers.groq_stt,
        speak=providers.speak,
        search=providers.ddg_search,
    ))
"""
from __future__ import annotations

import base64
import binascii
import json
import math
import re
import time
import uuid
from dataclasses import dataclass, field
from email.parser import BytesParser
from email.policy import default as _email_policy
from typing import Any, Awaitable, Callable, Optional

from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

# ── limits (documented in the API reference) ──────────────────────────
MAX_PROMPT_CHARS = 1000
MAX_IMAGES_PER_REQUEST = 4
MAX_SPEECH_CHARS = 4000
MAX_AUDIO_BYTES = 25 * 1024 * 1024
MAX_JSON_BYTES = 40 * 1024 * 1024          # base64 audio is 4/3 of the file
MAX_QUERY_CHARS = 400
MAX_SEARCH_RESULTS = 10
DEFAULT_SEARCH_RESULTS = 5

VOICES = ("autumn", "diana", "hannah", "austin", "daniel", "troy")
IMAGE_STYLES = ("realistic", "animated", "illustration", "logo", "draft")
ASPECTS = ("1:1", "16:9", "9:16", "4:3", "3:4")
SIZE_TO_ASPECT = {
    "256x256": "1:1", "512x512": "1:1", "1024x1024": "1:1",
    "1792x1024": "16:9", "1024x1792": "9:16",
    "1024x768": "4:3", "768x1024": "3:4",
}
AUDIO_EXTS = {"flac", "mp3", "mp4", "mpeg", "mpga", "m4a", "ogg", "wav", "webm", "opus"}
ERROR_TYPES = {400: "invalid_request_error", 401: "authentication_error", 402: "billing_error",
               403: "permission_error", 404: "not_found_error", 413: "invalid_request_error",
               429: "rate_limit_error", 502: "upstream_error", 503: "overloaded_error"}


class ApiError(Exception):
    """An error the client should see, in the documented JSON shape."""

    def __init__(self, status: int, code: str, message: str, headers: Optional[dict] = None):
        super().__init__(message)
        self.status, self.code, self.message, self.headers = status, code, message, headers or {}


def _error_response(e: ApiError) -> JSONResponse:
    body = {"error": {"message": e.message, "type": ERROR_TYPES.get(e.status, "api_error"), "code": e.code}}
    return JSONResponse(body, status_code=e.status, headers=e.headers)


@dataclass
class Deps:
    authorize: Callable[[Request], Awaitable[Any]]
    meter: Callable[[Any, str, int], Awaitable[None]]
    generate_image: Callable[..., Awaitable[dict]]
    transcribe: Callable[..., Awaitable[str]]
    speak: Callable[..., Awaitable[tuple]]
    search: Callable[..., Awaitable[Any]]
    fetch_image: Optional[Callable[[str], Awaitable[tuple]]] = None
    refund: Optional[Callable[[Any, str, int], Awaitable[None]]] = None   # give credit back when the provider fails
    clock: Callable[[], float] = field(default=time.time)


# ── helpers ───────────────────────────────────────────────────────────
async def _json_body(request: Request, limit: int = 1_000_000) -> dict:
    ctype = (request.headers.get("content-type") or "").split(";")[0].strip().lower()
    if ctype and ctype != "application/json":
        raise ApiError(400, "invalid_request", "Send the request as application/json.")
    raw = b""
    async for chunk in request.stream():
        raw += chunk
        if len(raw) > limit:
            raise ApiError(413, "request_too_large", "The request body is too large.")
    try:
        body = json.loads(raw.decode("utf-8") or "{}")
    except (UnicodeDecodeError, ValueError):
        raise ApiError(400, "invalid_request", "The request body is not valid JSON.")
    if not isinstance(body, dict):
        raise ApiError(400, "invalid_request", "The request body must be a JSON object.")
    return body


def _text_field(body: dict, name: str, max_chars: int, required: bool = True) -> str:
    v = body.get(name)
    if v is None or v == "":
        if required:
            raise ApiError(400, "invalid_request", f"'{name}' is required.")
        return ""
    if not isinstance(v, str):
        raise ApiError(400, "invalid_request", f"'{name}' must be a string.")
    v = v.strip()
    if required and not v:
        raise ApiError(400, "invalid_request", f"'{name}' is required.")
    if len(v) > max_chars:
        raise ApiError(400, "invalid_request", f"'{name}' is longer than {max_chars} characters.")
    return v


def _int_field(body: dict, name: str, default: int, lo: int, hi: int) -> int:
    v = body.get(name, default)
    if isinstance(v, bool) or not isinstance(v, int):
        raise ApiError(400, "invalid_request", f"'{name}' must be a whole number.")
    if not lo <= v <= hi:
        raise ApiError(400, "invalid_request", f"'{name}' must be between {lo} and {hi}.")
    return v


def _safe_filename(name: str, fallback: str = "audio.webm") -> str:
    name = re.sub(r"[^A-Za-z0-9._-]", "_", (name or "").split("/")[-1].split("\\")[-1])[:80].strip("._")
    if "." not in name or name.rsplit(".", 1)[-1].lower() not in AUDIO_EXTS:
        return fallback
    return name


def parse_search_text(text: str) -> list:
    """providers.ddg_search returns a text block:  [n] title / URL: x / snippet."""
    out, cur = [], None
    for line in (text or "").splitlines():
        m = re.match(r"^\[(\d+)\]\s*(.*)$", line.strip())
        if m and not line.startswith("[Web Search") and not line.startswith("[End"):
            cur = {"title": m.group(2).strip(), "url": "", "snippet": ""}
            out.append(cur)
        elif cur is not None and line.startswith("URL:"):
            cur["url"] = line[4:].strip()
        elif cur is not None and line.strip() and not line.startswith("[End"):
            cur["snippet"] = (cur["snippet"] + " " + line.strip()).strip()
    return [r for r in out if r["url"].startswith(("http://", "https://"))]


def _normalise_results(raw: Any, limit: int) -> list:
    if isinstance(raw, str):
        items = parse_search_text(raw)
    else:
        items = []
        for r in raw or []:
            if not isinstance(r, dict):
                continue
            url = r.get("url") or r.get("href") or ""
            if str(url).startswith(("http://", "https://")):
                items.append({"title": str(r.get("title", "")), "url": str(url),
                              "snippet": str(r.get("snippet") or r.get("body") or "")})
    return [{"title": r["title"][:200], "url": r["url"], "snippet": r["snippet"][:500]} for r in items[:limit]]


def _split_data_uri(uri: str) -> Optional[tuple]:
    m = re.match(r"^data:([\w/+.-]+);base64,(.*)$", uri, re.S)
    if not m:
        return None
    try:
        return base64.b64decode(m.group(2), validate=False), m.group(1)
    except (binascii.Error, ValueError):
        return None


async def _default_fetch_image(url: str) -> tuple:
    import httpx  # the backend already depends on it
    async with httpx.AsyncClient(timeout=60.0, follow_redirects=True) as c:
        r = await c.get(url)
    if r.status_code != 200:
        raise ApiError(502, "image_unavailable", "The image could not be retrieved.")
    return r.content, (r.headers.get("content-type") or "image/png").split(";")[0]


def _parse_multipart(content_type: str, raw: bytes) -> dict:
    """Minimal multipart/form-data reader (no python-multipart dependency)."""
    msg = BytesParser(policy=_email_policy).parsebytes(
        b"Content-Type: " + content_type.encode() + b"\r\nMIME-Version: 1.0\r\n\r\n" + raw)
    fields: dict = {}
    if not msg.is_multipart():
        raise ApiError(400, "invalid_request", "The multipart body could not be read.")
    for part in msg.iter_parts():
        name = part.get_param("name", header="content-disposition")
        if not name:
            continue
        fname = part.get_filename()
        payload = part.get_payload(decode=True) or b""
        fields[name] = {"filename": fname, "data": payload} if fname is not None or name == "file" \
            else payload.decode("utf-8", "replace").strip()
    return fields


async def _read_limited(request: Request, limit: int) -> bytes:
    raw = bytearray()
    async for chunk in request.stream():
        raw.extend(chunk)
        if len(raw) > limit:
            raise ApiError(413, "audio_too_large",
                           f"Audio is limited to {MAX_AUDIO_BYTES // (1024 * 1024)} MB per request.")
    return bytes(raw)


# ── handlers ──────────────────────────────────────────────────────────
def build_routes(deps: Deps) -> list:
    async def charge(request: Request, principal: Any, kind: str, units: int) -> None:
        await deps.meter(principal, kind, units)
        request.state.charges = getattr(request.state, "charges", []) + [(principal, kind, units)]

    def guarded(fn):
        async def handler(request: Request) -> Response:
            request.state.charges = []
            try:
                principal = await deps.authorize(request)
                return await fn(request, principal)
            except Exception as e:
                # Anything that fails after the meter ran gives the credit back.
                if deps.refund:
                    for p, kind, units in request.state.charges:
                        try:
                            await deps.refund(p, kind, units)
                        except Exception:
                            pass
                if isinstance(e, ApiError):
                    return _error_response(e)
                return _error_response(ApiError(502, "upstream_error", "The service could not complete that request. Nothing was charged."))
        return handler

    async def images(request: Request, principal: Any) -> Response:
        body = await _json_body(request)
        prompt = _text_field(body, "prompt", MAX_PROMPT_CHARS)
        n = _int_field(body, "n", 1, 1, MAX_IMAGES_PER_REQUEST)
        style = _text_field(body, "style", 20, required=False).lower()
        if style and style not in IMAGE_STYLES:
            raise ApiError(400, "invalid_request", "'style' must be one of: " + ", ".join(IMAGE_STYLES) + ".")
        size = _text_field(body, "size", 20, required=False)
        aspect = _text_field(body, "aspect", 10, required=False)
        if size and size not in SIZE_TO_ASPECT:
            raise ApiError(400, "invalid_request", "'size' must be one of: " + ", ".join(SIZE_TO_ASPECT) + ".")
        if aspect and aspect not in ASPECTS:
            raise ApiError(400, "invalid_request", "'aspect' must be one of: " + ", ".join(ASPECTS) + ".")
        fmt = body.get("response_format", "b64_json")
        if fmt != "b64_json":
            raise ApiError(400, "invalid_request", "'response_format' must be 'b64_json'.")
        opts = {"aspect": aspect or SIZE_TO_ASPECT.get(size, "")}
        opts = {k: v for k, v in opts.items() if v}
        await charge(request, principal, "image", n)
        fetch = deps.fetch_image or _default_fetch_image
        data = []
        for _ in range(n):
            img = await deps.generate_image(prompt, style, opts)
            url = img.get("url", "") if isinstance(img, dict) else ""
            if not url:
                raise ApiError(502, "image_unavailable", "The image could not be retrieved. Nothing was charged.")
            got = _split_data_uri(url) if url.startswith("data:") else await fetch(url)
            if not got or not got[0]:
                raise ApiError(502, "image_unavailable", "The image could not be retrieved. Nothing was charged.")
            data.append({"b64_json": base64.b64encode(got[0]).decode("ascii"), "mime_type": got[1]})
        return JSONResponse({"created": int(deps.clock()), "data": data})

    async def transcriptions(request: Request, principal: Any) -> Response:
        ctype = (request.headers.get("content-type") or "").lower()
        language, filename, audio = "", "audio.webm", b""
        if ctype.startswith("multipart/form-data"):
            fields = _parse_multipart(request.headers["content-type"], await _read_limited(request, MAX_AUDIO_BYTES + 65536))
            f = fields.get("file")
            if not isinstance(f, dict) or not f["data"]:
                raise ApiError(400, "invalid_request", "'file' is required.")
            audio, filename = f["data"], _safe_filename(f.get("filename") or "")
            language = str(fields.get("language", ""))[:10]
            fmt = str(fields.get("response_format", "json"))
        elif ctype.startswith("application/json"):
            body = await _json_body(request, MAX_JSON_BYTES)
            b64 = _text_field(body, "audio_b64", MAX_JSON_BYTES)
            try:
                audio = base64.b64decode(b64, validate=True)
            except (binascii.Error, ValueError):
                raise ApiError(400, "invalid_request", "'audio_b64' is not valid base64.")
            filename = _safe_filename(str(body.get("filename", "")))
            language, fmt = _text_field(body, "language", 10, required=False), str(body.get("response_format", "json"))
        else:
            audio = await _read_limited(request, MAX_AUDIO_BYTES)
            filename = _safe_filename(request.query_params.get("filename", ""))
            language, fmt = request.query_params.get("language", "")[:10], request.query_params.get("response_format", "json")
        if not audio:
            raise ApiError(400, "invalid_request", "The audio is empty.")
        if len(audio) > MAX_AUDIO_BYTES:
            raise ApiError(413, "audio_too_large", f"Audio is limited to {MAX_AUDIO_BYTES // (1024 * 1024)} MB per request.")
        if language and not re.fullmatch(r"[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?", language):
            raise ApiError(400, "invalid_request", "'language' must be a language code such as 'en' or 'sw'.")
        if fmt not in ("json", "text"):
            raise ApiError(400, "invalid_request", "'response_format' must be 'json' or 'text'.")
        await charge(request, principal, "transcription", max(1, math.ceil(len(audio) / (1024 * 1024))))
        text = (await deps.transcribe(audio, filename, language) or "").strip()
        if fmt == "text":
            return Response(text, media_type="text/plain; charset=utf-8")
        return JSONResponse({"text": text})

    async def speech(request: Request, principal: Any) -> Response:
        body = await _json_body(request)
        text = _text_field(body, "input", MAX_SPEECH_CHARS)
        voice = _text_field(body, "voice", 20, required=False).lower() or "autumn"
        if voice not in VOICES:
            raise ApiError(400, "invalid_request", "'voice' must be one of: " + ", ".join(VOICES) + ".")
        lang = _text_field(body, "lang", 10, required=False) or "en"
        if not re.fullmatch(r"[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?", lang):
            raise ApiError(400, "invalid_request", "'lang' must be a language code such as 'en'.")
        await charge(request, principal, "speech", max(1, math.ceil(len(text) / 1000)))
        audio, mime, _who = await deps.speak(text, voice, lang)
        if not audio:
            raise ApiError(502, "speech_unavailable", "Speech could not be generated. Nothing was charged.")
        return Response(audio, media_type=mime or "audio/wav",
                        headers={"Cache-Control": "no-store", "X-Voice": voice})

    async def search(request: Request, principal: Any) -> Response:
        body = await _json_body(request)
        query = _text_field(body, "query", MAX_QUERY_CHARS)
        limit = _int_field(body, "max_results", DEFAULT_SEARCH_RESULTS, 1, MAX_SEARCH_RESULTS)
        await charge(request, principal, "search", 1)
        raw = await deps.search(query, limit)
        return JSONResponse({"object": "search.results", "query": query,
                             "results": _normalise_results(raw, limit)})

    return [
        Route("/v1/images/generations", guarded(images), methods=["POST"]),
        Route("/v1/audio/transcriptions", guarded(transcriptions), methods=["POST"]),
        Route("/v1/audio/speech", guarded(speech), methods=["POST"]),
        Route("/v1/search", guarded(search), methods=["POST"]),
    ]


def mount(app, deps: Deps) -> None:
    """Add the routes to a FastAPI or Starlette app (before any catch-all route)."""
    app.router.routes[0:0] = build_routes(deps)
