import json, pytest
import openwist as O
from conftest import S, KEY

def test_documented_first_call_and_response_shape(ow):
    assert ow.ask("hello") == "echo: hello"
    r = ow.chat.completions.create(model="exa-sage", messages=[{"role": "system", "content": "Be brief."}, {"role": "user", "content": "hi"}], max_tokens=300)
    assert r.choices[0].message.content == "echo: hi" and r.usage.total_tokens == 15 and r["model"] == "exa-sage"
    body = S.requests[-1][3]
    assert body == {"model": "exa-sage", "messages": [{"role": "system", "content": "Be brief."}, {"role": "user", "content": "hi"}], "max_tokens": 300}
    assert S.requests[-1][2]["authorization"] == "Bearer " + KEY and S.requests[-1][2]["user-agent"].startswith("openwist-python/0.2.0")

def test_model_aliases_and_default(ow):
    ow.ask("x"); assert S.requests[-1][3]["model"] == "exa-sage"
    for given, sent in [("swift", "exa-swift"), ("apex", "exa-apex"), ("exa-god", "exa-apex"), ("exa-swift", "exa-swift"), ("something-else", "something-else")]:
        ow.ask("x", model=given); assert S.requests[-1][3]["model"] == sent

def test_stream_yields_pieces_and_tracks_usage(ow):
    S.script.append(("ok", "Rift Valley haiku here"))
    pieces = list(ow.stream("haiku"))
    assert "".join(pieces) == "Rift Valley haiku here" and len(pieces) == 4
    assert S.requests[-1][3]["stream"] is True and S.requests[-1][3]["stream_options"] == {"include_usage": True}
    assert ow.usage.total_tokens == 15 and ow.usage.requests == 1

def test_midstream_error_raises(ow):
    S.script.append(("ok", "partial text", "midstream-error"))
    got = []
    with pytest.raises(O.OpenwistError, match="the stream broke"):
        for p in ow.stream("x"): got.append(p)
    assert "".join(got).startswith("partial")

def test_usage_accumulates_and_resets(ow):
    ow.ask("a"); ow.ask("b"); assert ow.usage.requests == 2 and ow.usage.total_tokens == 30
    ow.usage.reset(); assert ow.usage.total_tokens == 0

# ── errors and retries ────────────────────────────────────────────────
@pytest.mark.parametrize("status,code,exc", [(400, "invalid_request", O.BadRequestError), (401, "invalid_api_key", O.AuthenticationError),
    (402, "insufficient_credit", O.InsufficientCreditError), (403, "account_suspended", O.PermissionDeniedError),
    (404, "model_not_found", O.NotFoundError), (413, "context_length_exceeded", O.RequestTooLargeError), (500, "x", O.ServerError)])
def test_typed_errors(ow, status, code, exc, sleeps):
    S.script.append(("status", status, code, "boom"))
    with pytest.raises(exc) as e: ow.ask("x")
    assert e.value.status == status and e.value.code == code and e.value.message == "boom" and sleeps == []
    assert isinstance(e.value, O.OpenwistError)

def test_429_retried_with_retry_after_then_succeeds(ow, sleeps):
    S.script += [("status", 429, "rate_limit_tokens", "slow", {"Retry-After": "12"}), ("status", 503, "overloaded", "busy"), ("ok", "finally")]
    assert ow.ask("x") == "finally" and len(S.requests) == 3
    assert sleeps == [12.0, 1.0]

def test_retries_exhausted_raise_rate_limit_with_retry_after(base_url, sleeps):
    ow = O.Openwist(api_key=KEY, base_url=base_url, max_retries=1, sleep=sleeps.append, rand=lambda: 0.0)
    S.script += [("status", 429, "daily_tokens_reached", "cap", {"Retry-After": "90"})] * 2
    with pytest.raises(O.RateLimitError) as e: ow.ask("x")
    assert e.value.retry_after == 90.0 and e.value.code == "daily_tokens_reached" and len(S.requests) == 2
    assert sleeps == [60.0]          # waits are capped at 60 s

def test_402_never_retried_and_zero_retries(ow, base_url, sleeps):
    S.script.append(("status", 402, "insufficient_credit", "none"))
    with pytest.raises(O.InsufficientCreditError): ow.ask("x")
    assert len(S.requests) == 1
    S.reset(); S.script.append(("status", 503, "overloaded", "busy"))
    z = O.Openwist(api_key=KEY, base_url=base_url, max_retries=0, sleep=sleeps.append)
    with pytest.raises(O.OverloadedError): z.ask("x")

def test_connection_refused_is_typed_and_retried(sleeps):
    ow = O.Openwist(api_key=KEY, base_url="http://127.0.0.1:1/v1", max_retries=2, sleep=sleeps.append, rand=lambda: 0.0)
    with pytest.raises(O.APIConnectionError): ow.ask("x")
    assert len(sleeps) == 2

def test_missing_key_is_typed_and_models_catalogue_needs_none(monkeypatch, base_url):
    monkeypatch.delenv("OPENWIST_API_KEY", raising=False)
    ow = O.Openwist(base_url=base_url)
    with pytest.raises(O.MissingApiKeyError) as e: ow.ask("x")
    assert isinstance(e.value, O.AuthenticationError) and S.requests == []
    assert ow.models.get("chelone").hf_url == "https://huggingface.co/Openwist/Chelone-1.0"

def test_env_key_and_repr_never_leaks_key(monkeypatch, base_url):
    monkeypatch.setenv("OPENWIST_API_KEY", KEY)
    ow = O.Openwist(base_url=base_url); assert ow.ask("x") == "echo: x"
    assert KEY not in repr(ow) and KEY not in str(ow.__dict__.get("_t").__dict__.get("extra_headers"))

def test_bad_key_401(base_url):
    with pytest.raises(O.AuthenticationError) as e: O.Openwist(api_key="exa_sk_wrong", base_url=base_url).ask("x")
    assert KEY not in str(e.value)

def test_redirects_are_not_followed_and_key_not_forwarded(ow):
    with pytest.raises(O.OpenwistError, match="redirect"): ow._t.json("GET", "/redir")
    assert len(S.requests) == 1

def test_plain_http_base_url_refused_unless_local_or_allowed():
    with pytest.raises(ValueError, match="https"): O.Openwist(api_key=KEY, base_url="http://api.example.com/v1")
    O.Openwist(api_key=KEY, base_url="http://api.example.com/v1", allow_insecure=True)
    O.Openwist(api_key=KEY, base_url="http://localhost:8000/v1")
    for bad in ["ftp://x.com", "https://user:pw@x.com", "not a url"]:
        with pytest.raises(ValueError): O.Openwist(api_key=KEY, base_url=bad)

def test_key_validation(base_url):
    with pytest.raises(ValueError): O.Openwist(api_key="a b\nc", base_url=base_url)
    with pytest.raises(ValueError): O.Openwist(api_key=KEY, base_url=base_url, max_retries=99)
    with pytest.raises(ValueError): O.Openwist(api_key=KEY, base_url=base_url, timeout=0)

def test_client_side_message_validation(ow):
    for msgs in [[], "hi", [{"role": "assistant", "content": "x"}], [{"role": "tool", "content": "x"}], [{"role": "user", "content": 5}],
                 [{"role": "user", "content": "x"}] * 101]:
        with pytest.raises(O.BadRequestError): ow.chat.completions.create(messages=msgs)
    with pytest.raises(O.RequestTooLargeError): ow.ask("x" * 400_001)
    with pytest.raises(O.BadRequestError): ow.ask("x", max_tokens=0)
    assert S.requests == []
    ow.chat.completions.create(messages=[{"role": "user", "content": [{"type": "text", "text": "parts ok"}]}])

def test_rate_limit_headers_exposed(ow):
    ow.ask("x"); assert isinstance(ow.rate_limit, dict)

# ── catalogue ─────────────────────────────────────────────────────────
def test_models_list_live_and_open_catalogue(ow):
    assert [m.id for m in ow.models.list()] == ["exa-swift", "exa-sage", "exa-apex"]
    names = {m["slug"] for m in ow.models.open()}
    assert {"chelone", "logistes", "glaux", "aletheia"} <= names
    a = ow.models.get("aletheia")
    assert a.ollama_run() == "ollama run hf.co/Openwist/Aletheia-1.0-GGUF:Q8_0" and a.gguf_url.endswith("Aletheia-1.0-GGUF")
    assert ow.models.get("ANAN-1").ollama_run() == "ollama run LimitAI/anan-1"
    assert ow.models.get("sage").kind == "hosted" and ow.models.get("exa-god").id == "exa-apex"
    with pytest.raises(O.NotFoundError): ow.models.get("gpt-9")

def test_download_and_load_need_extras(ow):
    with pytest.raises((ImportError, O.NotFoundError)): ow.models.get("chelone").download("/tmp/x")
    with pytest.raises(O.NotFoundError): ow.models.get("anan-1").download("/tmp/x")
    th = ow.datasets.get("theo")
    assert th.attribution.startswith("Theo by Openwist") and th.configs[:3] == ["ev", "humanoid", "code"] and th.license == "CC BY 4.0"
    with pytest.raises(O.NotFoundError, match="no subset"): th.load("nope")
    with pytest.raises(ImportError, match=r"openwist\[data\]"): th.load("ev", split="train")
    assert [d.slug for d in ow.datasets.list()] == ["theo"]

def test_tools_need_extras(ow):
    for fn in (lambda: ow.tools.lint("Modelfile"), lambda: ow.tools.scribe("x.pdf"), lambda: ow.tools.nia):
        with pytest.raises(ImportError, match=r"openwist\[tools\]"): fn()

def test_catalogue_refresh_falls_back_offline(base_url):
    ow = O.Openwist(api_key=KEY, base_url=base_url, catalog_url="http://127.0.0.1:1/catalog.json")
    assert len(ow.models.open(refresh=True)) == 6

def test_obj_attribute_access():
    o = O.Obj({"a": {"b": [{"c": 1}]}}); assert o.a.b[0].c == 1 and o.to_dict() == {"a": {"b": [{"c": 1}]}}
    with pytest.raises(AttributeError): o.nope


def test_errors_module_kept_from_010():
    from openwist.errors import APIStatusError, RateLimitError, OpenwistError
    assert issubclass(RateLimitError, APIStatusError) and issubclass(APIStatusError, OpenwistError)
    assert O.RateLimitError is RateLimitError
