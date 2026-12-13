# Openwist public API: media and search endpoints (v1)

Status: implemented in `v1_media.py`, 31 live-server tests pass (`pytest gateway/test_v1_media.py`).
Not yet wired into the production gateway. This file is for whoever does that.

## What it adds

| Endpoint | Purpose | Meter kind | Units |
|---|---|---|---|
| `POST /v1/images/generations` | text to image | `image` | `n` |
| `POST /v1/audio/transcriptions` | speech to text | `transcription` | megabytes, rounded up, minimum 1 |
| `POST /v1/audio/speech` | text to speech | `speech` | thousands of characters, rounded up, minimum 1 |
| `POST /v1/search` | web search | `search` | 1 |

The existing `/v1/chat/completions` and `/v1/models` are untouched.

## Wiring (once, where the gateway app is created)

```python
import v1_media
v1_media.mount(app, v1_media.Deps(
    authorize=gateway_authorize,   # async (request) -> principal ; raises ApiError(401/403/429...)
    meter=gateway_meter,           # async (principal, kind, units) -> None ; raises ApiError(402/429...)
    refund=gateway_refund,         # async (principal, kind, units) -> None ; returns credit after a failure
    generate_image=...,            # async (prompt, style, opts) -> {"url": "https://... or data:..."}
    transcribe=...,                # async (audio: bytes, filename: str, language: str) -> str
    speak=...,                     # async (text, voice, lang) -> (audio_bytes, mime, voice_name)
    search=...,                    # async (query, limit) -> list[dict] | str (see below)
))
```

`mount` inserts the routes at index 0, so they win over any catch-all.
`authorize` and `meter` must be the **same** functions chat uses, so keys, per-key limits,
organisation pools, spending caps and the `429` headers behave identically.

### Provider adapters needed

The functions in the Exa backend are close but not identical:

- **transcribe**: `providers.groq_stt(bytes, filename)` has no `language` argument. Wrap it and pass the language through (Groq Whisper accepts `language`).
- **speak**: must return `(bytes, mime, voice_name)`; wrap `providers.groq_tts` / the existing speech fallback chain accordingly. The voices in the API are `autumn diana hannah austin daniel troy`.
- **search**: either a list of `{"title","url","snippet"}` dicts or the text block `ddg_search` produces today. `parse_search_text` handles the text form. Only `http`/`https` URLs survive normalisation.
- **generate_image**: wrap the existing image tool so it returns `{"url": ...}`. A `data:` URI is decoded locally; an `https` URL is fetched by `fetch_image` (default downloader, size-capped, no redirects to private addresses should be allowed in the injected fetcher: reuse the backend's existing SSRF-safe fetch if there is one).

## Contract

### `POST /v1/images/generations`
JSON body: `prompt` (required, ≤ 1000 chars), `n` (1–4, default 1), `style` (`realistic|animated|illustration|logo|draft`), `size` (`256x256 512x512 1024x1024 1792x1024 1024x1792 1024x768 768x1024`), `aspect` (`1:1 16:9 9:16 4:3 3:4`, wins over `size`), `response_format` (only `b64_json`).
200: `{"created": <unix>, "data": [{"b64_json": "...", "mime_type": "image/png"}]}`.

### `POST /v1/audio/transcriptions`
One of: `multipart/form-data` (`file`, `language`, `response_format`); JSON `{"audio_b64","filename","language","response_format"}`; or the raw body with `?filename=&language=&response_format=`.
Audio ≤ 25 MB (`413 audio_too_large`). Extensions: flac mp3 mp4 mpeg mpga m4a ogg wav webm opus.
200 `json`: `{"text": "..."}`; `text`: `text/plain`.

### `POST /v1/audio/speech`
JSON: `input` (≤ 4000 chars), `voice` (default `autumn`), `lang` (default `en`).
200: the audio bytes with the provider's `Content-Type` (default `audio/wav`), `Cache-Control: no-store`, `X-Voice`.

### `POST /v1/search`
JSON: `query` (≤ 400), `max_results` (1–10, default 5).
200: `{"object":"search.results","query":"...","results":[{"title","url","snippet"}]}`.

## Errors

Same shape as chat: `{"error":{"message","type","code"}}`.

| Status | Code | When |
|---|---|---|
| 400 | `invalid_request` | missing/invalid field, bad JSON, empty audio, bad base64 |
| 401/402/403/429 | whatever `authorize`/`meter` raise | identical to chat |
| 413 | `audio_too_large`, `request_too_large` | size limits |
| 502 | `image_unavailable`, `speech_unavailable`, `upstream_error` | provider failed; credit refunded |

Rule: the meter runs **before** the provider call (so a caller with no credit never costs a provider call); any failure after that calls `refund` for every charge made in the request.

## Pricing: your decision

No prices are set in code. The meter receives `(principal, kind, units)` and the gateway decides the rate.
A starting proposal, for you to confirm or change (these are placeholders for a decision, not published numbers):

| Kind | Unit | Suggested approach |
|---|---|---|
| `image` | per image | price above the provider's cost per image; the free-tier providers (Pollinations) are not guaranteed, so price for the paid fallback (Gemini/fal/Stability) |
| `transcription` | per MB | roughly per audio minute equivalent; Groq Whisper is cheap, so a small flat rate works |
| `speech` | per 1,000 chars | price above the TTS provider's cost |
| `search` | per call | a small flat fee |

Publish the final rates on `/pricing` (the API reference links there) before announcing.
Free-plan keys: decide whether these endpoints are open to them; the chat free-plan codes (`free_plan_*`) can be reused from `meter`.

## Security notes

- Request bodies are size-limited before parsing (40 MB JSON ceiling for base64 audio, 25 MB raw).
- Filenames are reduced to a safe basename and extension allow-list before reaching a provider.
- Search snippets and titles are returned as plain data; the SDK marks them untrusted when it feeds a model.
- Provider error text is never forwarded to the caller.
- Add these paths to whatever request logging redaction you have (audio and prompts can be personal data); do not log bodies.

## Before going live

1. Wire `Deps` with the real functions and run `pytest gateway/test_v1_media.py` plus a smoke test per endpoint with a real key.
2. Set prices, publish them, then deploy the platform docs (`docs/api.html`, `tools/sdk.html`, release notes) **at the same time**. They describe these endpoints as available.
3. Publish SDK 0.2.0 to PyPI and npm (see `RELEASE-SDK-0.2.0.md`).
