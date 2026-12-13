/** HTTP transport on fetch: retries, streaming, safe redirects, timeouts and AbortSignal. */
import * as E from "./errors.js";
import { sleep as defaultSleep } from "./util.js";

export const DEFAULT_BASE_URL = "https://api.openwist.com/v1";
export const RETRY_STATUSES = [429, 503];
export const MAX_RETRY_WAIT = 60;
export const MAX_BODY = 64 * 1024 * 1024;
const PRE_SEND_CODES = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ConnectionRefused", "FailedToOpenSocket", "DNS_FAILED"];

const isLocal = (h) => h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]" || h.endsWith(".localhost");

export function checkBaseUrl(url, allowInsecure = false) {
  let p;
  try { p = new URL(url); } catch { throw new TypeError("baseUrl must be an http(s) URL"); }
  if (!["http:", "https:"].includes(p.protocol) || !p.hostname) throw new TypeError("baseUrl must be an http(s) URL");
  if (p.protocol === "http:" && !(allowInsecure || isLocal(p.hostname))) {
    throw new TypeError("baseUrl must use https (your API key would travel in clear text); pass allowInsecure: true only for a trusted private network");
  }
  if (p.username || p.password) throw new TypeError("baseUrl must not contain credentials");
  return url.replace(/\/+$/, "");
}

/** Seconds to wait before retry `attempt` (0-based). */
export function retryDelay(attempt, retryAfter, rand) {
  if (retryAfter !== null && retryAfter !== undefined) return Math.min(Math.max(retryAfter, 0), MAX_RETRY_WAIT) + rand();
  return Math.min(0.5 * 2 ** attempt, 8) + rand() * 0.5;
}

function parseRetryAfter(v) {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

async function readLimited(body, limit) {
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > limit) { try { await reader.cancel(); } catch { /* ignore */ } return null; }
    chunks.push(value);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

export class Reply {
  constructor(res, done) { this.res = res; this.status = res.status; this.headers = res.headers; this._done = done; }

  async bytes() {
    try {
      const b = await readLimited(this.res.body, MAX_BODY);
      if (b === null) throw new E.OpenwistError("The response is larger than the SDK accepts.");
      return b;
    } finally { this._done(); }
  }

  async json() {
    const b = await this.bytes();
    try { return JSON.parse(new TextDecoder().decode(b)); } catch {
      throw new E.OpenwistError("The API returned a response that is not JSON.", { status: this.status });
    }
  }

  close() { this._done(); try { if (!this.res.body?.locked) this.res.body?.cancel()?.catch?.(() => {}); } catch { /* ignore */ } }
}

export class Transport {
  constructor({ apiKey, baseUrl, timeout, maxRetries, headers = {}, sleep = defaultSleep, rand = Math.random, userAgent = "openwist-js", fetch: f } = {}) {
    this.apiKey = apiKey; this.baseUrl = baseUrl; this.timeout = timeout; this.maxRetries = maxRetries;
    this.extraHeaders = { ...headers }; this._sleep = sleep; this._rand = rand; this.userAgent = userAgent;
    this._fetch = f || ((...a) => globalThis.fetch(...a));
    this.lastRateLimit = {};
  }

  _key() {
    if (!this.apiKey) throw new E.MissingApiKeyError("No API key. Set OPENWIST_API_KEY or pass apiKey.", { code: "missing_api_key" });
    return this.apiKey;
  }

  /** Send a request. `timeoutUntil: "headers"` stops the timer once the response starts (streams). */
  async request(method, path, o = {}) {
    const { json, body, contentType, accept = "application/json", auth = true, timeout, retries, params, signal, timeoutUntil = "body" } = o;
    let url = this.baseUrl + path;
    if (params) url += "?" + new URLSearchParams(params).toString();
    const headers = { Accept: accept, ...this.extraHeaders };
    if (typeof process !== "undefined" && process.versions?.node) headers["User-Agent"] = this.userAgent;
    if (auth) headers.Authorization = "Bearer " + this._key();
    let payload = body;
    if (json !== undefined) { payload = JSON.stringify(json); headers["Content-Type"] = "application/json"; }
    else if (contentType) headers["Content-Type"] = contentType;
    const limit = retries ?? this.maxRetries;
    const ms = (timeout ?? this.timeout) * 1000;
    let attempt = 0;
    for (;;) {
      if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
      const ctl = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, ms);
      const onAbort = () => ctl.abort(signal.reason);
      signal?.addEventListener("abort", onAbort, { once: true });
      const done = () => { clearTimeout(timer); signal?.removeEventListener("abort", onAbort); };
      let res;
      try {
        res = await this._fetch(url, { method, headers, body: payload, redirect: "manual", signal: ctl.signal });
      } catch (e) {
        done();
        if (signal?.aborted) throw e;
        if (timedOut) throw new E.APITimeoutError("The request timed out.", { method, url });
        const code = e?.cause?.code || e?.cause?.errors?.[0]?.code || e?.code || "";
        if (PRE_SEND_CODES.some((c) => String(code).includes(c)) && attempt < limit) {
          await this._sleep(retryDelay(attempt, null, this._rand) * 1000);
          attempt++;
          continue;
        }
        throw new E.APIConnectionError(`Could not reach the API: ${e?.cause?.message || e?.message || e}`, { method, url });
      }
      if (res.type === "opaqueredirect" || res.status >= 300) {
        let retryAfter = null, err;
        try {
          retryAfter = parseRetryAfter(res.headers.get("retry-after"));
          err = await this._httpError(res, method, url, retryAfter);
        } finally { done(); }
        if (RETRY_STATUSES.includes(res.status) && attempt < limit) {
          await this._sleep(retryDelay(attempt, retryAfter, this._rand) * 1000);
          attempt++;
          continue;
        }
        throw err;
      }
      this._noteLimits(res.headers);
      if (timeoutUntil === "headers") done();
      return new Reply(res, done);
    }
  }

  _noteLimits(headers) {
    const lim = {};
    headers.forEach((v, k) => { if (k.toLowerCase().startsWith("x-ratelimit-")) lim[k.toLowerCase()] = v; });
    if (Object.keys(lim).length) this.lastRateLimit = lim;
  }

  async _httpError(res, method, url, retryAfter) {
    let message = `HTTP ${res.status}`, code = null, type = null;
    if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
      try { await res.body?.cancel(); } catch { /* ignore */ }
      return E.errorFor(res.status || 302, "The API tried to redirect the request; the SDK does not follow redirects.", null, null, retryAfter, method, url);
    }
    try {
      const raw = await readLimited(res.body, 65536);
      const payload = JSON.parse(new TextDecoder().decode(raw ?? new Uint8Array()));
      const info = payload && typeof payload === "object" && !Array.isArray(payload) ? (payload.error ?? payload) : {};
      if (info && typeof info === "object") { message = info.message || message; code = info.code ?? null; type = info.type ?? null; }
      else if (typeof info === "string") message = info;
    } catch { /* keep the generic message */ }
    return E.errorFor(res.status, message, code, type, retryAfter, method, url);
  }

  async json(method, path, o = {}) {
    const r = await this.request(method, path, o);
    return r.json();
  }

  /** POST and yield each `data:` event of a server-sent stream. */
  async *sse(path, body, o = {}) {
    const r = await this.request("POST", path, { ...o, json: body, accept: "text/event-stream", timeoutUntil: "headers" });
    const reader = r.res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) { buf += dec.decode(); break; }
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.search(/\r?\n/)) !== -1) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + (buf[i] === "\r" ? 2 : 1));
          const ev = parseLine(line);
          if (ev === DONE) return;
          if (ev !== undefined) yield ev;
        }
      }
      for (const line of buf.split(/\r?\n/)) {      // a last line with no newline
        const ev = parseLine(line);
        if (ev === DONE) return;
        if (ev !== undefined) yield ev;
      }
    } finally {
      try { await reader.cancel(); } catch { /* ignore */ }
      try { reader.releaseLock(); } catch { /* ignore */ }
      r.close();
    }
  }
}

const DONE = Symbol("done");

function parseLine(line) {
  if (!line.startsWith("data:")) return undefined;
  const chunk = line.slice(5).trim();
  if (chunk === "[DONE]") return DONE;
  let ev;
  try { ev = JSON.parse(chunk); } catch { return undefined; }
  if (ev && typeof ev === "object" && "error" in ev && !("choices" in ev)) {
    const info = ev.error && typeof ev.error === "object" ? ev.error : { message: String(ev.error) };
    throw new E.OpenwistError(info.message || "The stream ended with an error.", { code: info.code, type: info.type });
  }
  return ev;
}
