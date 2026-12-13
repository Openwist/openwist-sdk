"""Live-server tests for v1_media: real Starlette app on a real socket, stub providers."""
import base64, json, socket, threading, time, urllib.request, urllib.error, uuid
import pytest, uvicorn
from starlette.applications import Starlette
import v1_media as V

PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==")
calls = {"meter": [], "refund": [], "image": [], "stt": [], "tts": [], "search": [], "fetch": []}
mode = {"fail": None}


async def authorize(request):
    auth = request.headers.get("authorization", "")
    if auth == "Bearer exa_sk_dead":
        raise V.ApiError(402, "insufficient_credit", "No credit left.")
    if auth == "Bearer exa_sk_slow":
        raise V.ApiError(429, "rate_limit_requests", "Slow down.", {"Retry-After": "7"})
    if not auth.startswith("Bearer exa_sk_"):
        raise V.ApiError(401, "invalid_api_key", "Bad key.")
    return {"org": "o1"}

async def meter(p, kind, units): calls["meter"].append((kind, units))
async def refund(p, kind, units): calls["refund"].append((kind, units))
async def gen(prompt, style, opts):
    calls["image"].append((prompt, style, opts))
    if mode["fail"] == "image": raise RuntimeError("provider down")
    if mode["fail"] == "empty": return {"url": "", "provider": "x"}
    if mode["fail"] == "datauri": return {"url": "data:image/png;base64," + base64.b64encode(PNG).decode(), "provider": "x"}
    return {"url": "https://img.test/a.png", "provider": "x"}
async def fetch(url): calls["fetch"].append(url); return PNG, "image/png"
async def stt(audio, filename, language):
    calls["stt"].append((len(audio), filename, language)); return "  hello world  "
async def tts(text, voice, lang):
    calls["tts"].append((text, voice, lang)); return b"RIFFfakewav", "audio/wav", "groq"
async def search(q, n):
    calls["search"].append((q, n))
    return ("[Web Search Results]\n\n[1] Rift Valley\nURL: https://a.test/1\nA valley in Kenya.\n"
            "\n[2] Bad row\nURL: javascript:alert(1)\nx\n\n[3] Lake Naivasha\nURL: https://b.test/3\nFresh water lake.\n[End of Results]")


@pytest.fixture(scope="module")
def base():
    app = Starlette()
    V.mount(app, V.Deps(authorize=authorize, meter=meter, refund=refund, generate_image=gen, fetch_image=fetch,
                        transcribe=stt, speak=tts, search=search, clock=lambda: 1000.0))
    s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error"))
    t = threading.Thread(target=server.run, daemon=True); t.start()
    for _ in range(100):
        try: socket.create_connection(("127.0.0.1", port), 0.1).close(); break
        except OSError: time.sleep(0.05)
    yield f"http://127.0.0.1:{port}"
    server.should_exit = True; t.join(5)


@pytest.fixture(autouse=True)
def reset():
    for v in calls.values(): v.clear()
    mode["fail"] = None


def req(base, path, body=None, key="exa_sk_ok", raw=None, ctype="application/json", method="POST", headers=None):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else b"")
    h = {"Content-Type": ctype, **(headers or {})}
    if key: h["Authorization"] = "Bearer " + key
    r = urllib.request.Request(base + path, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(r, timeout=10) as resp: return resp.status, {k.title(): v for k, v in resp.headers.items()}, resp.read()
    except urllib.error.HTTPError as e: return e.code, {k.title(): v for k, v in e.headers.items()}, e.read()


def err(res): return json.loads(res[2])["error"]


# ── auth / errors shared by every route ───────────────────────────────
@pytest.mark.parametrize("path,body", [("/v1/images/generations", {"prompt": "x"}), ("/v1/audio/speech", {"input": "x"}),
                                       ("/v1/search", {"query": "x"}), ("/v1/audio/transcriptions", {"audio_b64": "AAAA"})])
def test_auth_and_billing_errors_in_documented_shape(base, path, body):
    r = req(base, path, body, key=None); assert r[0] == 401 and err(r)["code"] == "invalid_api_key"
    r = req(base, path, body, key="exa_sk_dead"); assert r[0] == 402 and err(r) == {"message": "No credit left.", "type": "billing_error", "code": "insufficient_credit"}
    r = req(base, path, body, key="exa_sk_slow"); assert r[0] == 429 and r[1]["Retry-After"] == "7"
    assert calls["meter"] == []          # nothing charged on auth failures


# ── images ────────────────────────────────────────────────────────────
def test_image_ok_returns_b64_and_maps_size_to_aspect(base):
    r = req(base, "/v1/images/generations", {"prompt": " a zebra ", "style": "Realistic", "size": "1792x1024"})
    assert r[0] == 200
    j = json.loads(r[2]); assert j["created"] == 1000 and len(j["data"]) == 1
    assert base64.b64decode(j["data"][0]["b64_json"]) == PNG and j["data"][0]["mime_type"] == "image/png"
    assert calls["image"] == [("a zebra", "realistic", {"aspect": "16:9"})]
    assert calls["meter"] == [("image", 1)] and calls["fetch"] == ["https://img.test/a.png"]

def test_image_n_and_data_uri(base):
    mode["fail"] = "datauri"
    j = json.loads(req(base, "/v1/images/generations", {"prompt": "x", "n": 3})[2])
    assert len(j["data"]) == 3 and calls["meter"] == [("image", 3)] and calls["fetch"] == []

@pytest.mark.parametrize("body,frag", [({}, "'prompt' is required"), ({"prompt": "  "}, "required"), ({"prompt": 5}, "string"),
    ({"prompt": "x" * 1001}, "1000"), ({"prompt": "x", "n": 0}, "between 1 and 4"), ({"prompt": "x", "n": 9}, "between 1 and 4"),
    ({"prompt": "x", "n": True}, "whole number"), ({"prompt": "x", "style": "oil"}, "style"), ({"prompt": "x", "size": "5x5"}, "size"),
    ({"prompt": "x", "aspect": "2:1"}, "aspect"), ({"prompt": "x", "response_format": "url"}, "b64_json")])
def test_image_validation(base, body, frag):
    r = req(base, "/v1/images/generations", body); assert r[0] == 400 and frag in err(r)["message"] and err(r)["code"] == "invalid_request"
    assert calls["meter"] == [] and calls["image"] == []

def test_image_bad_json_and_wrong_type(base):
    assert req(base, "/v1/images/generations", raw=b"{nope")[0] == 400
    assert req(base, "/v1/images/generations", raw=b"[1]")[0] == 400
    assert req(base, "/v1/images/generations", raw=b"prompt=x", ctype="text/plain")[0] == 400

def test_image_failure_refunds(base):
    mode["fail"] = "image"
    r = req(base, "/v1/images/generations", {"prompt": "x", "n": 2})
    assert r[0] == 502 and err(r)["code"] == "upstream_error" and "provider down" not in r[2].decode()
    assert calls["meter"] == calls["refund"] == [("image", 2)]
    mode["fail"] = "empty"; calls["meter"].clear(); calls["refund"].clear()
    r = req(base, "/v1/images/generations", {"prompt": "x"}); assert r[0] == 502 and err(r)["code"] == "image_unavailable"
    assert calls["refund"] == [("image", 1)]


# ── transcription ─────────────────────────────────────────────────────
def multipart(fields, file=None):
    b = "----" + uuid.uuid4().hex; out = b""
    for k, v in fields.items():
        out += f'--{b}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode()
    if file:
        out += f'--{b}\r\nContent-Disposition: form-data; name="file"; filename="{file[0]}"\r\nContent-Type: audio/wav\r\n\r\n'.encode() + file[1] + b"\r\n"
    return out + f"--{b}--\r\n".encode(), "multipart/form-data; boundary=" + b

def test_stt_multipart(base):
    body, ct = multipart({"language": "sw"}, ("../../my talk.WAV", b"\x00\x01\x02" * 10))
    r = req(base, "/v1/audio/transcriptions", raw=body, ctype=ct)
    assert r[0] == 200 and json.loads(r[2]) == {"text": "hello world"}
    assert calls["stt"] == [(30, "my_talk.WAV", "sw")] and calls["meter"] == [("transcription", 1)]

def test_stt_multipart_text_format_and_binary_content(base):
    body, ct = multipart({"response_format": "text"}, ("a.webm", bytes(range(256)) * 4))
    r = req(base, "/v1/audio/transcriptions", raw=body, ctype=ct)
    assert r[0] == 200 and r[2] == b"hello world" and r[1]["Content-Type"].startswith("text/plain")
    assert calls["stt"][0][0] == 1024

def test_stt_json_base64_and_raw(base):
    audio = b"abc" * 50
    r = req(base, "/v1/audio/transcriptions", {"audio_b64": base64.b64encode(audio).decode(), "filename": "x.mp3", "language": "en"})
    assert r[0] == 200 and calls["stt"][-1] == (150, "x.mp3", "en")
    r = req(base, "/v1/audio/transcriptions?filename=r.ogg&language=fr", raw=audio, ctype="audio/ogg")
    assert r[0] == 200 and calls["stt"][-1] == (150, "r.ogg", "fr")

def test_stt_bad_filename_falls_back(base):
    req(base, "/v1/audio/transcriptions", {"audio_b64": base64.b64encode(b"x").decode(), "filename": "evil.exe"})
    assert calls["stt"][-1][1] == "audio.webm"

def test_stt_validation(base):
    ok = base64.b64encode(b"x").decode()
    for body, frag in [({}, "required"), ({"audio_b64": "!!!"}, "base64"), ({"audio_b64": ok, "language": "x y"}, "language"),
                       ({"audio_b64": ok, "response_format": "srt"}, "response_format")]:
        r = req(base, "/v1/audio/transcriptions", body); assert r[0] == 400 and frag in err(r)["message"], (body, r)
    r = req(base, "/v1/audio/transcriptions", raw=b"", ctype="audio/wav"); assert r[0] == 400
    body, ct = multipart({"language": "en"}); assert req(base, "/v1/audio/transcriptions", raw=body, ctype=ct)[0] == 400
    assert calls["meter"] == []

def test_stt_too_large_is_413_and_not_charged(base):
    r = req(base, "/v1/audio/transcriptions", raw=b"\0" * (V.MAX_AUDIO_BYTES + 1), ctype="audio/wav")
    assert r[0] == 413 and err(r)["code"] == "audio_too_large" and calls["meter"] == []


# ── speech ────────────────────────────────────────────────────────────
def test_speech_ok(base):
    r = req(base, "/v1/audio/speech", {"input": "Habari", "voice": "Diana", "lang": "sw"})
    assert r[0] == 200 and r[2] == b"RIFFfakewav" and r[1]["Content-Type"] == "audio/wav" and r[1]["X-Voice"] == "diana"
    assert calls["tts"] == [("Habari", "diana", "sw")] and calls["meter"] == [("speech", 1)]

def test_speech_defaults_units_and_validation(base):
    req(base, "/v1/audio/speech", {"input": "a" * 2500}); assert calls["tts"][0][1:] == ("autumn", "en") and calls["meter"] == [("speech", 3)]
    calls["meter"].clear()
    for body, frag in [({}, "required"), ({"input": "a" * 4001}, "4000"), ({"input": "x", "voice": "bob"}, "voice"), ({"input": "x", "lang": "e n"}, "lang")]:
        r = req(base, "/v1/audio/speech", body); assert r[0] == 400 and frag in err(r)["message"]
    assert calls["meter"] == []


# ── search ────────────────────────────────────────────────────────────
def test_search_parses_and_filters_unsafe_urls(base):
    r = req(base, "/v1/search", {"query": "rift valley", "max_results": 3}); j = json.loads(r[2])
    assert r[0] == 200 and j["object"] == "search.results" and j["query"] == "rift valley"
    assert j["results"] == [{"title": "Rift Valley", "url": "https://a.test/1", "snippet": "A valley in Kenya."},
                            {"title": "Lake Naivasha", "url": "https://b.test/3", "snippet": "Fresh water lake."}]
    assert calls["search"] == [("rift valley", 3)] and calls["meter"] == [("search", 1)]

def test_search_validation(base):
    for body, frag in [({}, "required"), ({"query": "x" * 401}, "400"), ({"query": "x", "max_results": 11}, "between 1 and 10")]:
        r = req(base, "/v1/search", body); assert r[0] == 400 and frag in err(r)["message"]

def test_search_accepts_structured_results_and_limits(base):
    V_search = V.parse_search_text("")
    assert V_search == []
    assert V._normalise_results([{"title": "T", "href": "https://x.test", "body": "b"}, {"title": "no url"}, "junk"], 5) == \
        [{"title": "T", "url": "https://x.test", "snippet": "b"}]
    assert len(V._normalise_results([{"url": f"https://x.test/{i}"} for i in range(9)], 4)) == 4

def test_method_not_allowed_and_unknown(base):
    assert req(base, "/v1/search", method="GET", key="exa_sk_ok")[0] == 405
