import catalog from './catalog.js';
import {
  OpenwistError, APIConnectionError, APITimeoutError, APIStatusError, BadRequestError, AuthenticationError, InsufficientCreditError,
  PermissionDeniedError, NotFoundError, RateLimitError, ServerError, fromResponse,
} from './errors.js';

export {
  OpenwistError, APIConnectionError, APITimeoutError, APIStatusError, BadRequestError, AuthenticationError, InsufficientCreditError,
  PermissionDeniedError, NotFoundError, RateLimitError, ServerError,
};
export const VERSION = '0.1.0';
export const DEFAULT_BASE_URL = 'https://api.openwist.com/v1';
export const DEFAULT_MODEL = 'exa-sage';
const MAX_WAIT = 60;
const norm = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '');
const env = k => (typeof process !== 'undefined' && process.env && process.env[k]) || undefined;

function checkBase(url) {
  let u; try { u = new URL(url); } catch { throw new TypeError('baseUrl is not a valid address.'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new TypeError('baseUrl must use https (http is allowed only for localhost), so your key is never sent in the clear.');
  return url.replace(/\/+$/, '');
}

class ModelInfo {
  constructor(d) { Object.assign(this, d); }
  ollamaRun() {
    if (!this.ollama || !this.ollama.length) throw new Error(`${this.name} has no Ollama command in the catalogue.`);
    return this.ollama[this.ollama.length - 1];
  }
}

export class Openwist {
  #key; #fetch; #sleep;
  constructor({ apiKey, baseUrl, timeout = 60000, maxRetries = 3, fetch: f, sleep } = {}) {
    const key = apiKey || env('OPENWIST_API_KEY') || undefined;
    if (key !== undefined && !/^[\x21-\x7e]{8,200}$/.test(key)) throw new TypeError('apiKey does not look like an Openwist key.');
    this.#key = key;
    this.baseUrl = checkBase(baseUrl || env('OPENWIST_BASE_URL') || DEFAULT_BASE_URL);
    this.timeout = timeout; this.maxRetries = maxRetries;
    this.#fetch = f || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    this.#sleep = sleep || (ms => new Promise(r => setTimeout(r, ms)));
    const self = this;
    this.chat = { completions: { create: p => self.#create(p) } };
    this.models = {
      list: async () => { const r = await self.#json('GET', '/models'); return Array.isArray(r) ? r : (r.data || []); },
      open: () => catalog.models.map(m => new ModelInfo(m)),
      get: name => {
        const k = norm(name), m = catalog.models.find(x => norm(x.slug) === k || norm(x.name) === k);
        if (!m) throw new RangeError(`Unknown open model "${name}". Available: ${catalog.models.map(x => x.slug).join(', ')}`);
        return new ModelInfo(m);
      },
    };
    this.datasets = {
      list: () => catalog.datasets.map(d => ({ ...d })),
      get: name => {
        const d = catalog.datasets.find(x => x.slug === String(name).toLowerCase() || x.name.toLowerCase() === String(name).toLowerCase());
        if (!d) throw new RangeError(`Unknown dataset "${name}". Available: ${catalog.datasets.map(x => x.slug).join(', ')}`);
        return { ...d };
      },
    };
  }
  toString() { return `Openwist(baseUrl=${this.baseUrl}, apiKey=${this.#key ? 'set' : 'missing'})`; }
  [Symbol.for('nodejs.util.inspect.custom')]() { return this.toString(); }
  toJSON() { return { baseUrl: this.baseUrl }; }

  #wait(attempt, retryAfter) { const b = retryAfter != null ? retryAfter : Math.min(MAX_WAIT, 0.5 * 2 ** attempt); return Math.min(MAX_WAIT, b + Math.random() * 0.25) * 1000; }

  async #open(method, path, body, stream) {
    if (!this.#key) throw new AuthenticationError('No API key. Pass apiKey or set OPENWIST_API_KEY. Create a key at https://platform.openwist.com/console/keys.');
    if (!this.#fetch) throw new OpenwistError('This runtime has no fetch. Use Node 18 or newer, or pass fetch in the options.');
    for (let attempt = 0; ; attempt++) {
      const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), this.timeout);
      let res;
      try {
        res = await this.#fetch(this.baseUrl + path, {
          method, signal: ctl.signal, credentials: 'omit',
          headers: { Authorization: 'Bearer ' + this.#key, Accept: stream ? 'text/event-stream' : 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
      } catch (e) {
        clearTimeout(timer);
        if (attempt < this.maxRetries) { await this.#sleep(this.#wait(attempt)); continue; }
        throw ctl.signal.aborted ? new APITimeoutError('The request timed out.') : new APIConnectionError('Could not reach the Openwist API: ' + (e && e.message || e));
      }
      clearTimeout(timer);
      if (res.ok) return res;
      let parsed = null; try { parsed = await res.json(); } catch { /* not json */ }
      const err = fromResponse(res.status, parsed, res.headers);
      if ((res.status === 429 || res.status === 503) && attempt < this.maxRetries) { await this.#sleep(this.#wait(attempt, err.retryAfter)); continue; }
      throw err;
    }
  }
  async #json(method, path, body) {
    const res = await this.#open(method, path, body, false);
    try { return await res.json(); } catch { throw new APIStatusError('The API returned something that is not JSON.', { status: res.status }); }
  }
  async *#chunks(body) {
    const res = await this.#open('POST', '/chat/completions', body, true);
    const dec = new TextDecoder(); let buf = '';
    const handle = line => {
      line = line.trim();
      if (!line.startsWith('data:')) return undefined;
      const p = line.slice(5).trim();
      if (p === '[DONE]') return null;
      let c; try { c = JSON.parse(p); } catch { return undefined; }
      if (c && c.error && typeof c.error === 'object') throw fromResponse(500, c, null);
      return c;
    };
    for await (const part of res.body) {
      buf += dec.decode(part, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        const c = handle(line);
        if (c === null) return;
        if (c !== undefined) yield c;
      }
    }
    if (buf) { const c = handle(buf); if (c) yield c; }
  }
  async #create({ model = DEFAULT_MODEL, messages, stream = false, ...rest } = {}) {
    if (!Array.isArray(messages) || !messages.length) throw new BadRequestError('messages must contain at least one message.');
    const body = { ...rest, model, messages };
    if (stream) { body.stream = true; return this.#chunks(body); }
    return this.#json('POST', '/chat/completions', body);
  }
  #messages(prompt, system) { return [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: prompt }]; }
  async ask(prompt, { system, model = DEFAULT_MODEL, ...rest } = {}) {
    const r = await this.chat.completions.create({ model, messages: this.#messages(prompt, system), ...rest });
    return (r.choices && r.choices[0] && r.choices[0].message && r.choices[0].message.content) || '';
  }
  async *stream(prompt, { system, model = DEFAULT_MODEL, ...rest } = {}) {
    for await (const c of await this.chat.completions.create({ model, messages: this.#messages(prompt, system), stream: true, ...rest })) {
      const d = c.choices && c.choices[0] && c.choices[0].delta;
      if (d && d.content) yield d.content;
    }
  }
}
export default Openwist;
