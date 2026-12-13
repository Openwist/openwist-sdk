import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as O from "../src/node.js";
import { startServer, freePort } from "./helpers.js";

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.stop(); });
beforeEach(async () => { await srv.reset(); });
const rejects = (p, cls, msg) => assert.rejects(p, (e) => { assert.ok(e instanceof cls, `expected ${cls.name}, got ${e?.constructor?.name}: ${e?.message}`); if (msg) assert.match(e.message, msg); return true; });

test("documented first call and response shape", async () => {
  const ow = srv.client();
  assert.equal(await ow.ask("hello"), "echo: hello");
  const r = await ow.chat.completions.create({ model: "exa-sage", messages: [{ role: "system", content: "Be brief." }, { role: "user", content: "hi" }], max_tokens: 300 });
  assert.equal(r.choices[0].message.content, "echo: hi");
  assert.equal(r.usage.total_tokens, 15);
  const last = await srv.lastChat();
  assert.deepEqual(last.body, { model: "exa-sage", messages: [{ role: "system", content: "Be brief." }, { role: "user", content: "hi" }], max_tokens: 300 });
  assert.equal(last.headers.authorization, "Bearer " + srv.key);
  assert.match(last.headers["user-agent"], /^openwist-js\/0\.2\.0/);
});

test("model aliases and default", async () => {
  const ow = srv.client();
  await ow.ask("x"); assert.equal((await srv.lastChat()).body.model, "exa-sage");
  for (const [given, sent] of [["swift", "exa-swift"], ["apex", "exa-apex"], ["exa-god", "exa-apex"], ["exa-swift", "exa-swift"], ["something-else", "something-else"]]) {
    await ow.ask("x", { model: given }); assert.equal((await srv.lastChat()).body.model, sent);
  }
});

test("stream yields pieces and tracks usage", async () => {
  const ow = srv.client();
  await srv.script(["ok", "Rift Valley haiku here"]);
  const pieces = [];
  for await (const p of ow.stream("haiku")) pieces.push(p);
  assert.equal(pieces.join(""), "Rift Valley haiku here"); assert.equal(pieces.length, 4);
  const last = await srv.lastChat();
  assert.equal(last.body.stream, true); assert.deepEqual(last.body.stream_options, { include_usage: true });
  assert.equal(ow.usage.totalTokens, 15); assert.equal(ow.usage.requests, 1);
});

test("chat.completions.create({stream:true}) resolves to an async iterator of chunks", async () => {
  const ow = srv.client(); await srv.script(["ok", "a b"]);
  const chunks = []; for await (const c of await ow.chat.completions.create({ messages: [{ role: "user", content: "x" }], stream: true })) chunks.push(c);
  assert.equal(chunks[0].choices[0].delta.content, "a "); assert.ok(chunks.some((c) => c.usage));
});

test("mid-stream error raises after the partial text", async () => {
  const ow = srv.client(); await srv.script(["ok", "partial text", "midstream-error"]);
  const got = [];
  await rejects((async () => { for await (const p of ow.stream("x")) got.push(p); })(), O.OpenwistError, /the stream broke/);
  assert.ok(got.join("").startsWith("partial"));
});

test("usage accumulates and resets", async () => {
  const ow = srv.client(); await ow.ask("a"); await ow.ask("b");
  assert.equal(ow.usage.requests, 2); assert.equal(ow.usage.totalTokens, 30);
  ow.usage.reset(); assert.equal(ow.usage.totalTokens, 0);
});

for (const [status, code, cls] of [[400, "invalid_request", O.BadRequestError], [401, "invalid_api_key", O.AuthenticationError], [402, "insufficient_credit", O.InsufficientCreditError],
  [403, "account_suspended", O.PermissionDeniedError], [404, "model_not_found", O.NotFoundError], [413, "context_length_exceeded", O.RequestTooLargeError], [500, "x", O.ServerError]]) {
  test(`typed error ${status}`, async () => {
    const ow = srv.client(); await srv.script(["status", status, code, "boom"]);
    await assert.rejects(ow.ask("x"), (e) => {
      assert.ok(e instanceof cls); assert.ok(e instanceof O.OpenwistError);
      assert.equal(e.status, status); assert.equal(e.code, code); assert.equal(e.message, "boom"); assert.deepEqual(ow.sleeps, []); return true;
    });
  });
}

test("429 and 503 are retried, honouring Retry-After, then succeed", async () => {
  const ow = srv.client();
  await srv.script(["status", 429, "rate_limit_tokens", "slow", { "Retry-After": "12" }], ["status", 503, "overloaded", "busy"], ["ok", "finally"]);
  assert.equal(await ow.ask("x"), "finally");
  assert.equal((await srv.requests()).length, 3); assert.deepEqual(ow.sleeps, [12000, 1000]);
});

test("retries exhausted raise RateLimitError with retryAfter; waits are capped at 60 s", async () => {
  const ow = srv.client({ maxRetries: 1 });
  await srv.script(["status", 429, "daily_tokens_reached", "cap", { "Retry-After": "90" }], ["status", 429, "daily_tokens_reached", "cap", { "Retry-After": "90" }]);
  await assert.rejects(ow.ask("x"), (e) => { assert.ok(e instanceof O.RateLimitError); assert.equal(e.retryAfter, 90); assert.equal(e.code, "daily_tokens_reached"); return true; });
  assert.equal((await srv.requests()).length, 2); assert.deepEqual(ow.sleeps, [60000]);
});

test("402 is never retried; maxRetries 0 means no retries", async () => {
  const ow = srv.client(); await srv.script(["status", 402, "insufficient_credit", "none"]);
  await rejects(ow.ask("x"), O.InsufficientCreditError); assert.equal((await srv.requests()).length, 1);
  await srv.reset(); await srv.script(["status", 503, "overloaded", "busy"]);
  await rejects(srv.client({ maxRetries: 0 }).ask("x"), O.OverloadedError);
});

test("connection refused is typed and retried before anything is sent", async () => {
  const port = await freePort();
  const ow = srv.client({ baseUrl: `http://127.0.0.1:${port}/v1`, maxRetries: 2 });
  await rejects(ow.ask("x"), O.APIConnectionError); assert.equal(ow.sleeps.length, 2);
});

test("missing key is typed; the open catalogue needs no key", async () => {
  const saved = process.env.OPENWIST_API_KEY; delete process.env.OPENWIST_API_KEY;
  try {
    const ow = new O.Openwist({ baseUrl: srv.base });
    await assert.rejects(ow.ask("x"), (e) => { assert.ok(e instanceof O.MissingApiKeyError); assert.ok(e instanceof O.AuthenticationError); return true; });
    assert.equal((await srv.requests()).length, 0);
    assert.equal((await ow.models.get("chelone")).hfUrl, "https://huggingface.co/Openwist/Chelone-1.0");
  } finally { if (saved !== undefined) process.env.OPENWIST_API_KEY = saved; }
});

test("key from the environment; the key never shows in inspect, JSON or String()", async () => {
  const saved = process.env.OPENWIST_API_KEY; process.env.OPENWIST_API_KEY = srv.key;
  try {
    const ow = new O.Openwist({ baseUrl: srv.base });
    assert.equal(await ow.ask("x"), "echo: x");
    const util = await import("node:util");
    for (const s of [String(ow), JSON.stringify(ow), util.inspect(ow, { depth: 0 }), util.inspect(ow, { depth: 0 }), JSON.stringify(ow.usage)]) assert.ok(!s.includes(srv.key));
  } finally { if (saved === undefined) delete process.env.OPENWIST_API_KEY; else process.env.OPENWIST_API_KEY = saved; }
});

test("a wrong key gives AuthenticationError and the message never contains the key", async () => {
  await assert.rejects(new O.Openwist({ apiKey: "exa_sk_wrong", baseUrl: srv.base }).ask("x"), (e) => { assert.ok(e instanceof O.AuthenticationError); assert.ok(!String(e).includes(srv.key)); return true; });
});

test("redirects are not followed and the key is not forwarded", async () => {
  const ow = srv.client();
  await rejects(ow._t.json("GET", "/redir"), O.OpenwistError, /redirect/);
  assert.equal((await srv.requests()).length, 1);
});

test("plain http base URLs are refused unless local or allowed", () => {
  assert.throws(() => new O.Openwist({ apiKey: "exa_sk_test12345", baseUrl: "http://api.example.com/v1" }), /https/);
  new O.Openwist({ apiKey: "exa_sk_test12345", baseUrl: "http://api.example.com/v1", allowInsecure: true });
  new O.Openwist({ apiKey: "exa_sk_test12345", baseUrl: "http://localhost:8000/v1" });
  new O.Openwist({ apiKey: "exa_sk_test12345", baseUrl: "http://[::1]:8000/v1" });
  for (const bad of ["ftp://x.com", "https://user:pw@x.com", "not a url"]) assert.throws(() => new O.Openwist({ apiKey: "exa_sk_test12345", baseUrl: bad }));
});

test("constructor validation", () => {
  assert.throws(() => new O.Openwist({ apiKey: "a b\nc", baseUrl: srv.base }), TypeError);
  assert.throws(() => new O.Openwist({ apiKey: "short", baseUrl: srv.base }), /does not look like/);
  assert.throws(() => new O.Openwist({ apiKey: "exa_sk_test12345", baseUrl: srv.base, maxRetries: 99 }));
  assert.throws(() => new O.Openwist({ apiKey: "exa_sk_test12345", baseUrl: srv.base, timeout: 0 }));
});

test("client-side message validation (nothing is sent)", async () => {
  const ow = srv.client();
  const u = { role: "user", content: "x" };
  for (const msgs of [[], "hi", [{ role: "assistant", content: "x" }], [{ role: "tool", content: "x" }], [{ role: "user", content: 5 }], Array(101).fill(u)]) await rejects(ow.chat.completions.create({ messages: msgs }), O.BadRequestError);
  await rejects(ow.ask("x".repeat(400_001)), O.RequestTooLargeError);
  await rejects(ow.ask("x", { maxTokens: 0 }), O.BadRequestError);
  assert.equal((await srv.requests()).length, 0);
  await ow.chat.completions.create({ messages: [{ role: "user", content: [{ type: "text", text: "parts ok" }] }] });
});

test("rate-limit headers are exposed", async () => { const ow = srv.client(); await ow.ask("x"); assert.equal(typeof ow.rateLimit, "object"); });

test("models: live list, open catalogue, hosted aliases", async () => {
  const ow = srv.client();
  assert.deepEqual((await ow.models.list()).map((m) => m.id), ["exa-swift", "exa-sage", "exa-apex"]);
  const names = new Set((await ow.models.open()).map((m) => m.slug));
  for (const n of ["chelone", "logistes", "glaux", "aletheia"]) assert.ok(names.has(n));
  const a = await ow.models.get("aletheia");
  assert.equal(a.ollamaRun(), "ollama run hf.co/Openwist/Aletheia-1.0-GGUF:Q8_0"); assert.ok(a.ggufUrl.endsWith("Aletheia-1.0-GGUF"));
  assert.equal((await ow.models.get("ANAN-1")).ollamaRun(), "ollama run LimitAI/anan-1");
  assert.equal((await ow.models.get("sage")).kind, "hosted"); assert.equal((await ow.models.get("exa-god")).id, "exa-apex");
  assert.throws(() => ow.models.get("gpt-9"), RangeError);
  assert.throws(() => ow.models.get("constructor"), RangeError);
});

test("download and dataset load explain what to use instead; subset is checked first", async () => {
  const ow = srv.client();
  const m = await ow.models.get("chelone");
  assert.throws(() => m.download(), (e) => e.code === "unsupported" && /hf download Openwist\/Chelone-1.0/.test(e.message));
  const th = await ow.datasets.get("theo");
  assert.match(th.attribution, /^Theo by Openwist/); assert.deepEqual(th.configs.slice(0, 3), ["ev", "humanoid", "code"]); assert.equal(th.license, "CC BY 4.0");
  assert.throws(() => th.load("nope"), (e) => e instanceof O.NotFoundError && /no subset/.test(e.message));
  assert.throws(() => th.load("ev"), (e) => e.code === "unsupported" && /Python SDK/.test(e.message));
  assert.deepEqual((await ow.datasets.list()).map((d) => d.slug), ["theo"]);
});

test("catalogue refresh falls back offline", async () => {
  const ow = srv.client({ catalogUrl: "http://127.0.0.1:1/catalog.json" });
  assert.equal(await ow.refreshCatalog(), false);          // offline: told so, and the built-in catalogue stays
  assert.equal(ow.models.open().length, 6);
  assert.equal(ow.models.get("sophia").slug, "sophia");
  assert.throws(() => ow.models.get("nope"), RangeError);
  assert.throws(() => ow.datasets.get("nope"), RangeError);
});

test("AbortSignal cancels a request and a timeout becomes APITimeoutError", async () => {
  const ow = srv.client();
  const ctl = new AbortController(); ctl.abort();
  await assert.rejects(ow.ask("x", { signal: ctl.signal }), (e) => e.name === "AbortError");
  const http = await import("node:http");
  const hang = http.createServer(() => {}).listen(0, "127.0.0.1");
  await new Promise((r) => hang.once("listening", r));
  try {
    const slow = srv.client({ baseUrl: `http://127.0.0.1:${hang.address().port}/v1`, timeout: 0.2 });
    await rejects(slow.ask("x"), O.APITimeoutError);
    const ctl2 = new AbortController(); setTimeout(() => ctl2.abort(), 50);
    await assert.rejects(srv.client({ baseUrl: `http://127.0.0.1:${hang.address().port}/v1` }).ask("x", { signal: ctl2.signal }), (e) => e.name === "AbortError");
  } finally { hang.closeAllConnections?.(); hang.close(); }
});

test("package.json version, VERSION and the user agent agree", async () => {
  const fs = await import("node:fs");
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, O.VERSION);
  const ow = srv.client(); await ow.ask("x");
  assert.equal((await srv.lastChat()).headers["user-agent"], `openwist-js/${pkg.version}`);
});
