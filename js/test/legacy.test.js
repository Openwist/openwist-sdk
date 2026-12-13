// The 0.1.0 test suite, kept to protect what 0.1.0 users rely on. Changed on purpose in 0.2.0: the catalogue has two more models,
// and the refused-connection test uses a free port (a request is retried only if none was sent).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { freePort } from './helpers.js';
import { Openwist, AuthenticationError, InsufficientCreditError, RateLimitError, ServerError, BadRequestError, APIConnectionError, PermissionDeniedError } from '../src/index.js';

const S = { script: [], seen: [] };
const srv = http.createServer((req, res) => {
  let b = ''; req.on('data', c => b += c); req.on('end', () => {
    S.seen.push({ path: req.url, auth: req.headers.authorization, body: b ? JSON.parse(b) : null });
    const [kind, status, headers, payload] = S.script.shift() || ['json', 200, {}, {}];
    res.writeHead(status, { ...headers, 'Content-Type': kind === 'sse' ? 'text/event-stream' : 'application/json' });
    if (kind === 'sse') { for (const l of payload) res.write(l); res.end(); } else res.end(JSON.stringify(payload));
  });
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${srv.address().port}/v1`;
const sleeps = [];
const mk = (o = {}) => new Openwist({ apiKey: 'exa_sk_test12345', baseUrl: url, sleep: async ms => { sleeps.push(ms); }, ...o });
const ok = t => ['json', 200, {}, { id: 'c1', choices: [{ index: 0, message: { role: 'assistant', content: t }, finish_reason: 'stop' }], usage: { total_tokens: 9 } }];
const er = (s, m, h = {}) => ['json', s, h, { error: { message: m, code: 'x' } }];
const reset = () => { S.script = []; S.seen = []; sleeps.length = 0; };
test.after(() => srv.close());

test('ask sends the key, model and messages', async () => {
  reset(); S.script = [ok('two')];
  assert.equal(await mk().ask('q', { system: 's' }), 'two');
  assert.equal(S.seen[0].path, '/v1/chat/completions'); assert.equal(S.seen[0].auth, 'Bearer exa_sk_test12345');
  assert.deepEqual(S.seen[0].body.messages[0], { role: 'system', content: 's' }); assert.equal(S.seen[0].body.model, 'exa-sage');
});
test('create returns the full response', async () => {
  reset(); S.script = [ok('x')];
  const r = await mk().chat.completions.create({ messages: [{ role: 'user', content: 'a' }], max_tokens: 5 });
  assert.equal(r.choices[0].message.content, 'x'); assert.equal(r.usage.total_tokens, 9); assert.equal(S.seen[0].body.max_tokens, 5);
});
test('429 and 503 are retried, honouring Retry-After', async () => {
  reset(); S.script = [er(429, 'slow', { 'Retry-After': '7' }), er(503, 'busy'), ok('done')];
  assert.equal(await mk().ask('q'), 'done'); assert.equal(S.seen.length, 3);
  assert.ok(sleeps[0] >= 7000 && sleeps[0] < 8000);
});
test('rate limit surfaces retryAfter after the retries run out', async () => {
  reset(); S.script = Array(4).fill(er(429, 'slow', { 'Retry-After': '3' }));
  await assert.rejects(mk().ask('q'), e => e instanceof RateLimitError && e.retryAfter === 3 && e.status === 429);
  assert.equal(S.seen.length, 4);
});
test('other errors are typed and not retried', async () => {
  for (const [s, C] of [[402, InsufficientCreditError], [401, AuthenticationError], [403, PermissionDeniedError], [400, BadRequestError], [500, ServerError]]) {
    reset(); S.script = Array(3).fill(er(s, 'm'));
    await assert.rejects(mk().ask('q'), e => e instanceof C && e.status === s && /m/.test(e.message));
    assert.equal(S.seen.length, 1);
  }
});
test('streaming yields text pieces', async () => {
  reset(); const c = t => 'data: ' + JSON.stringify({ choices: [{ delta: { content: t } }] }) + '\n\n';
  S.script = [['sse', 200, {}, [': ping\n\n', c('Rift '), 'data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n', c('Valley'), 'data: [DONE]\n\n']]];
  let out = ''; for await (const p of mk().stream('q')) out += p;
  assert.equal(out, 'Rift Valley'); assert.equal(S.seen[0].body.stream, true);
});
test('a stream that cannot start raises the typed error', async () => {
  reset(); S.script = [er(402, 'no credit')];
  await assert.rejects(async () => { for await (const _ of mk().stream('q')); }, InsufficientCreditError);
});
test('models.list reads the API', async () => {
  reset(); S.script = [['json', 200, {}, { data: [{ id: 'exa-swift' }] }]];
  assert.deepEqual((await mk().models.list()).map(m => m.id), ['exa-swift']);
});
test('connection failures are retried then raised', async () => {
  reset(); const ow = new Openwist({ apiKey: 'exa_sk_test12345', baseUrl: `http://127.0.0.1:${await freePort()}/v1`, maxRetries: 1, sleep: async ms => { sleeps.push(ms); } });
  await assert.rejects(ow.ask('q'), APIConnectionError); assert.equal(sleeps.length, 1);
});
test('a missing key fails before any request', async () => {
  reset(); delete process.env.OPENWIST_API_KEY;
  await assert.rejects(new Openwist({ baseUrl: url }).ask('q'), AuthenticationError); assert.equal(S.seen.length, 0);
});
test('the key never shows up when the client is printed', () => {
  const ow = mk(); assert.ok(!String(ow).includes('exa_sk')); assert.ok(!JSON.stringify(ow).includes('exa_sk'));
});
test('https is required except for localhost; keys are validated', () => {
  assert.throws(() => new Openwist({ apiKey: 'exa_sk_test12345', baseUrl: 'http://api.example.com/v1' }), TypeError);
  assert.throws(() => new Openwist({ apiKey: 'short' }), TypeError);
  new Openwist({ apiKey: 'exa_sk_test12345' });
});
test('empty messages are rejected locally', async () => {
  await assert.rejects(mk().chat.completions.create({ messages: [] }), BadRequestError);
});
test('the open-weight catalogue works offline', () => {
  reset(); const ow = mk();
  assert.deepEqual(ow.models.open().map(m => m.slug), ['chelone', 'logistes', 'glaux', 'aletheia', 'anan-1', 'sophia']);
  assert.equal(ow.models.get('Chelone 1.0').hf_url, 'https://huggingface.co/Openwist/Chelone-1.0');
  assert.equal(ow.models.get('ALETHEIA').ollamaRun(), 'ollama run hf.co/Openwist/Aletheia-1.0-GGUF:Q8_0');
  assert.throws(() => ow.models.get('nope'), RangeError);
  const d = ow.datasets.get('theo'); assert.equal(d.total, 36349); assert.deepEqual(d.configs, ['ev', 'humanoid', 'code']); assert.equal(d.license, 'CC BY 4.0');
  assert.equal(S.seen.length, 0);
});
