"""The 0.1.0 test suite, kept to protect what 0.1.0 users rely on. Changed on purpose in 0.2.0: the catalogue has two more
models, and an API error exits 1 instead of 2 (2 now means wrong usage)."""
import io, json, os, sys, threading, unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
from openwist import (Openwist, AuthenticationError, InsufficientCreditError, RateLimitError, ServerError, BadRequestError,
                      APIConnectionError, PermissionDeniedError)
from openwist import cli

STATE = {"script": [], "seen": []}


class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass

    def _go(self):
        n = int(self.headers.get("content-length") or 0)
        body = json.loads(self.rfile.read(n) or b"null") if n else None
        STATE["seen"].append({"path": self.path, "auth": self.headers.get("authorization"), "ua": self.headers.get("user-agent"), "body": body})
        step = STATE["script"].pop(0) if STATE["script"] else ("json", 200, {}, {})
        kind, status, headers, payload = step
        self.send_response(status)
        for k, v in headers.items(): self.send_header(k, v)
        if kind == "sse":
            self.send_header("Content-Type", "text/event-stream"); self.end_headers()
            for line in payload: self.wfile.write(line.encode()); self.wfile.flush()
            return
        raw = json.dumps(payload).encode()
        self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(raw))); self.end_headers(); self.wfile.write(raw)
    do_GET = do_POST = _go


def ok(text="hi"):
    return ("json", 200, {}, {"id": "c1", "choices": [{"index": 0, "message": {"role": "assistant", "content": text}, "finish_reason": "stop"}], "usage": {"total_tokens": 9}})


def err(status, msg, headers=None, code="x"):
    return ("json", status, headers or {}, {"error": {"message": msg, "code": code}})


class T(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        cls.url = f"http://127.0.0.1:{cls.srv.server_port}/v1"

    @classmethod
    def tearDownClass(cls): cls.srv.shutdown()

    def setUp(self):
        STATE["script"], STATE["seen"] = [], []
        self.sleeps = []
        self.ow = Openwist("exa_sk_test12345", base_url=self.url, _sleep=self.sleeps.append)

    def test_ask_and_headers(self):
        STATE["script"] = [ok("two")]
        self.assertEqual(self.ow.ask("q", system="s"), "two")
        s = STATE["seen"][0]
        self.assertEqual(s["path"], "/v1/chat/completions"); self.assertEqual(s["auth"], "Bearer exa_sk_test12345")
        self.assertTrue(s["ua"].startswith("openwist-python/")); self.assertEqual(s["body"]["messages"][0], {"role": "system", "content": "s"})
        self.assertEqual(s["body"]["model"], "exa-sage")

    def test_completion_attribute_access(self):
        STATE["script"] = [ok("x")]
        r = self.ow.chat.completions.create(messages=[{"role": "user", "content": "a"}], max_tokens=5)
        self.assertEqual(r.choices[0].message.content, "x"); self.assertEqual(r.usage.total_tokens, 9)
        self.assertEqual(STATE["seen"][0]["body"]["max_tokens"], 5)

    def test_retry_after_honoured_then_success(self):
        STATE["script"] = [err(429, "slow", {"Retry-After": "7"}), err(503, "busy"), ok("done")]
        self.assertEqual(self.ow.ask("q"), "done")
        self.assertEqual(len(STATE["seen"]), 3); self.assertGreaterEqual(self.sleeps[0], 7); self.assertLess(self.sleeps[0], 8)

    def test_rate_limit_raised_after_retries(self):
        STATE["script"] = [err(429, "slow", {"Retry-After": "3"})] * 4
        with self.assertRaises(RateLimitError) as c: self.ow.ask("q")
        self.assertEqual(c.exception.retry_after, 3.0); self.assertEqual(len(STATE["seen"]), 4)

    def test_no_retry_on_402_and_others(self):
        for status, exc in [(402, InsufficientCreditError), (401, AuthenticationError), (403, PermissionDeniedError), (400, BadRequestError), (500, ServerError)]:
            STATE["script"], STATE["seen"] = [err(status, "m")] * 3, []
            with self.assertRaises(exc) as c: self.ow.ask("q")
            self.assertEqual(len(STATE["seen"]), 1); self.assertEqual(c.exception.status, status)
            self.assertIn("m", str(c.exception))

    def test_max_retries_zero(self):
        ow = Openwist("exa_sk_test12345", base_url=self.url, max_retries=0, _sleep=self.sleeps.append)
        STATE["script"] = [err(503, "busy"), ok()]
        with self.assertRaises(ServerError): ow.ask("q")
        self.assertEqual(self.sleeps, [])

    def test_stream(self):
        ch = lambda t: "data: " + json.dumps({"choices": [{"delta": {"content": t}}]}) + "\n\n"
        STATE["script"] = [("sse", 200, {}, [": ping\n\n", ch("Rift "), "data: {\"choices\":[{\"delta\":{\"role\":\"assistant\"}}]}\n\n", ch("Valley"), "data: [DONE]\n\n"])]
        self.assertEqual("".join(self.ow.stream("q")), "Rift Valley")
        self.assertTrue(STATE["seen"][0]["body"]["stream"])

    def test_stream_error_status_raises_before_yield(self):
        STATE["script"] = [err(402, "no credit")]
        with self.assertRaises(InsufficientCreditError): list(self.ow.stream("q"))

    def test_models_list(self):
        STATE["script"] = [("json", 200, {}, {"data": [{"id": "exa-swift"}, {"id": "exa-sage"}]})]
        self.assertEqual([m.id for m in self.ow.models.list()], ["exa-swift", "exa-sage"])

    def test_connection_error(self):
        ow = Openwist("exa_sk_test12345", base_url="http://127.0.0.1:1/v1", max_retries=1, _sleep=self.sleeps.append)
        with self.assertRaises(APIConnectionError): ow.ask("q")
        self.assertEqual(len(self.sleeps), 1)

    def test_missing_key(self):
        os.environ.pop("OPENWIST_API_KEY", None)
        with self.assertRaises(AuthenticationError): Openwist(base_url=self.url).ask("q")
        self.assertEqual(STATE["seen"], [])
        self.assertNotIn("exa_sk", repr(self.ow))

    def test_base_url_must_be_https(self):
        with self.assertRaises(ValueError): Openwist("exa_sk_test12345", base_url="http://api.example.com/v1")
        Openwist("exa_sk_test12345", base_url="https://api.openwist.com/v1")

    def test_bad_key_format(self):
        with self.assertRaises(ValueError): Openwist("short")
        with self.assertRaises(ValueError): Openwist("has space in the key 12345")

    def test_empty_messages(self):
        with self.assertRaises(BadRequestError): self.ow.chat.completions.create(messages=[])

    def test_catalogue_offline(self):
        ow = Openwist(base_url=self.url)
        names = [m.slug for m in ow.models.open()]
        self.assertEqual(names, ["chelone", "logistes", "glaux", "aletheia", "anan-1", "sophia"])   # 0.2 adds two models
        m = ow.models.get("Chelone 1.0")
        self.assertEqual(m.hf_url, "https://huggingface.co/Openwist/Chelone-1.0")
        self.assertEqual(ow.models.get("ALETHEIA").ollama_run(), "ollama run hf.co/Openwist/Aletheia-1.0-GGUF:Q8_0")
        with self.assertRaises(KeyError): ow.models.get("nope")
        d = ow.datasets.get("theo")
        self.assertEqual((d.total, d.configs), (36349, ["ev", "humanoid", "code"])); self.assertEqual(d.license, "CC BY 4.0")
        with self.assertRaises(ValueError): ow.datasets.load("theo", "bogus")
        self.assertEqual(STATE["seen"], [])

    def test_optional_extras_explain_themselves(self):
        ow = Openwist(base_url=self.url)
        for call in (lambda: ow.tools.lint("x"), lambda: ow.tools.scribe("x")):
            try: call()
            except ImportError as e: self.assertIn("pip install", str(e))

    def test_cli(self):
        o, e = io.StringIO(), io.StringIO()
        os.environ["OPENWIST_API_KEY"], os.environ["OPENWIST_BASE_URL"] = "exa_sk_test12345", self.url
        try:
            STATE["script"] = [ok("pong")]
            self.assertEqual(cli.main(["ask", "--no-stream", "ping"], o, e), 0); self.assertEqual(o.getvalue().strip(), "pong")
            o = io.StringIO(); STATE["script"] = [("json", 200, {}, {"data": [{"id": "exa-sage"}]})]
            self.assertEqual(cli.main(["models"], o, e), 0); self.assertIn("chelone", o.getvalue()); self.assertIn("exa-sage", o.getvalue())
            o = io.StringIO(); self.assertEqual(cli.main(["datasets"], o, e), 0); self.assertIn("theo", o.getvalue())
            o = io.StringIO(); STATE["script"] = [("json", 200, {}, {"data": [{"id": "a"}]})]
            self.assertEqual(cli.main(["doctor"], o, e), 0); self.assertIn("ok", o.getvalue())
            o, e = io.StringIO(), io.StringIO(); STATE["script"] = [err(401, "bad key")]
            self.assertEqual(cli.main(["ask", "--no-stream", "x"], o, e), 1); self.assertIn("bad key", e.getvalue())   # 0.2: API errors exit 1; 2 means wrong usage
        finally:
            os.environ.pop("OPENWIST_API_KEY"); os.environ.pop("OPENWIST_BASE_URL")


if __name__ == "__main__":
    unittest.main()
