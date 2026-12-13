"""A live Starlette server: scripted chat + models, and the REAL v1_media gateway module for media/search."""
import asyncio, base64, json, socket, sys, threading, time
from pathlib import Path
import pytest, uvicorn
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse, StreamingResponse
from starlette.routing import Route

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "python" / "src")); sys.path.insert(0, str(ROOT / "gateway"))
import v1_media as V  # noqa: E402

PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==")
KEY = "exa_sk_test_0123456789abcdef"


def wav_bytes(frames=100):
    import io, wave
    b = io.BytesIO(); w = wave.open(b, "wb"); w.setnchannels(1); w.setsampwidth(2); w.setframerate(8000)
    w.writeframes(b"\x01\x00" * frames); w.close(); return b.getvalue()


class State:
    def __init__(self): self.reset()
    def reset(self):
        self.requests = []          # (method, path, headers, body)
        self.script = []            # scripted chat responses, consumed in order
        self.media = {"tts": [], "stt": [], "search": [], "image": []}
        self.fail_media = None
        self.credit_left = True

S = State()


async def authorize(request):
    if request.headers.get("authorization") != "Bearer " + KEY:
        raise V.ApiError(401, "invalid_api_key", "The key is missing, mistyped or revoked.")
    if not S.credit_left:
        raise V.ApiError(402, "insufficient_credit", "No credit left.")
    return {}
async def meter(p, k, u): pass
async def gen(prompt, style, opts):
    S.media["image"].append((prompt, style, opts))
    if S.fail_media == "image": raise RuntimeError("down")
    return {"url": "data:image/png;base64," + base64.b64encode(PNG).decode(), "provider": "t"}
async def stt(audio, filename, language):
    S.media["stt"].append((len(audio), filename, language)); return "Hello from the recording. We decided to ship Friday."
async def tts(text, voice, lang):
    S.media["tts"].append((text, voice, lang)); return wav_bytes(50 + len(S.media["tts"])), "audio/wav", "t"
async def search(q, n):
    S.media["search"].append((q, n))
    return f"[Web Search Results]\n\n[1] Result for {q}\nURL: https://example.org/1\nSnippet one.\n\n[2] Second\nURL: https://example.org/2\nSnippet two.\n[End of Results]"


def err(status, code, msg, headers=None):
    typ = V.ERROR_TYPES.get(status, "api_error")
    return JSONResponse({"error": {"message": msg, "type": typ, "code": code}}, status_code=status, headers=headers or {})


async def chat(request: Request):
    body = await request.json()
    S.requests.append(("POST", "/chat/completions", dict(request.headers), body))
    if request.headers.get("authorization") != "Bearer " + KEY:
        return err(401, "invalid_api_key", "Bad key")
    if not S.credit_left:
        return err(402, "insufficient_credit", "No credit left.")
    step = S.script.pop(0) if S.script else None
    if step and step[0] == "status":
        return err(step[1], step[2], step[3], step[4] if len(step) > 4 else None)
    last = body["messages"][-1]["content"]
    text = step[1] if step else ("echo: " + (last if isinstance(last, str) else str(last)))
    usage = {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}
    if not body.get("stream"):
        return JSONResponse({"id": "chatcmpl-1", "object": "chat.completion", "model": body["model"],
                             "choices": [{"index": 0, "message": {"role": "assistant", "content": text}, "finish_reason": "stop"}], "usage": usage})
    async def gen_sse():
        words = text.split(" ")
        for i, w in enumerate(words):
            piece = w + (" " if i < len(words) - 1 else "")
            yield "data: " + json.dumps({"choices": [{"index": 0, "delta": {"content": piece}}]}) + "\n\n"
        if step and len(step) > 2 and step[2] == "midstream-error":
            yield "data: " + json.dumps({"error": {"message": "the stream broke", "code": "server_error"}}) + "\n\n"; return
        if (body.get("stream_options") or {}).get("include_usage"):
            yield "data: " + json.dumps({"choices": [], "usage": usage}) + "\n\n"
        yield "data: [DONE]\n\n"
    return StreamingResponse(gen_sse(), media_type="text/event-stream")


async def models(request: Request):
    if request.headers.get("authorization") != "Bearer " + KEY: return err(401, "invalid_api_key", "Bad key")
    return JSONResponse({"object": "list", "data": [{"id": "exa-swift"}, {"id": "exa-sage"}, {"id": "exa-apex"}]})


async def redirect(request: Request):
    from starlette.responses import RedirectResponse
    S.requests.append(("GET", "/redir", dict(request.headers), None))
    return RedirectResponse("http://127.0.0.1:1/steal", status_code=302)


def make_app(extra_routes=()):
    """The live test app: scripted chat + models, and the REAL v1_media gateway module for media/search."""
    app = Starlette(routes=[Route("/v1/chat/completions", chat, methods=["POST"]), Route("/v1/models", models), Route("/v1/redir", redirect), *extra_routes])
    V.mount(app, V.Deps(authorize=authorize, meter=meter, generate_image=gen, transcribe=stt, speak=tts, search=search))
    return app


@pytest.fixture(scope="session")
def base_url():
    app = make_app()
    s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error"))
    t = threading.Thread(target=server.run, daemon=True); t.start()
    for _ in range(100):
        try: socket.create_connection(("127.0.0.1", port), 0.1).close(); break
        except OSError: time.sleep(0.05)
    yield f"http://127.0.0.1:{port}/v1"
    server.should_exit = True; t.join(5)


@pytest.fixture(autouse=True)
def fresh():
    S.reset(); yield S


@pytest.fixture
def sleeps():
    return []


@pytest.fixture
def ow(base_url, sleeps):
    from openwist import Openwist
    return Openwist(api_key=KEY, base_url=base_url, sleep=sleeps.append, rand=lambda: 0.0)
