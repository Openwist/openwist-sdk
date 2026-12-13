/** The Openwist client: chat, models, datasets, images, audio and web search. Browser-safe. */
import * as E from "./errors.js";
import * as M from "./media.js";
import { DEFAULT_BASE_URL, Transport, checkBaseUrl } from "./http.js";
import { Answer, DEFAULT_MODEL, SearchResults, checkMessages, groundedPrompt, modelName, sourcesOf } from "./shared.js";
import { Conversation } from "./conversation.js";
import { Batch } from "./batch.js";
import { Recipes } from "./recipes.js";
import CATALOG from "./catalog.js";

export const VERSION = "0.2.0";
export const CATALOG_URL = "https://platform.openwist.com/catalog.json";
export { modelName, checkMessages, DEFAULT_MODEL };

const env = (k) => (typeof process !== "undefined" && process.env ? process.env[k] : undefined);
const camel = (s) => s.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
/** The catalogue keeps its own (snake_case) keys, as in 0.1, and every one also answers to its camelCase name. */
function withAliases(target, data) {
  Object.assign(target, data);
  for (const k of Object.keys(data)) {
    const c = camel(k);
    if (c !== k && !(c in target)) Object.defineProperty(target, c, { get() { return data[k]; }, enumerable: false });
  }
}
const camelKeys = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [camel(k), v]));

export class Usage {
  constructor() { this.reset(); }

  reset() {
    this.requests = this.promptTokens = this.completionTokens = this.totalTokens = 0;
    this.images = this.searches = this.speechChars = this.audioBytes = 0;
  }

  addChat(usage) {
    this.requests++;
    this.addTokens(usage);
  }

  addTokens(u) {
    if (u && typeof u === "object") {
      this.promptTokens += Number(u.prompt_tokens || 0);
      this.completionTokens += Number(u.completion_tokens || 0);
      this.totalTokens += Number(u.total_tokens || 0);
    }
  }

  add(o) { for (const [k, v] of Object.entries(o)) this[k] += v; }

  /** Snake-case totals, the same shape the Python SDK and the CLI print. */
  toDict() {
    return {
      requests: this.requests, prompt_tokens: this.promptTokens, completion_tokens: this.completionTokens, total_tokens: this.totalTokens,
      images: this.images, searches: this.searches, speech_chars: this.speechChars, audio_bytes: this.audioBytes,
    };
  }

  toJSON() { return this.toDict(); }
}

// ── chat ────────────────────────────────────────────────────────────────
class Completions {
  constructor(client) { this._c = client; }

  /** Create a chat completion. With `stream: true` the promise resolves to an async iterator of chunks. */
  async create(o = {}) {
    const { messages, model, stream = false, extraBody, timeout, signal } = o;
    const maxTokens = o.maxTokens ?? o.max_tokens;
    const streamOptions = o.streamOptions ?? o.stream_options;
    const body = { model: modelName(model), messages: checkMessages(messages) };
    if (maxTokens !== undefined && maxTokens !== null) {
      if (typeof maxTokens !== "number" || !Number.isInteger(maxTokens) || maxTokens < 1) {
        throw new E.BadRequestError("max_tokens must be a positive whole number", { code: "invalid_request" });
      }
      body.max_tokens = maxTokens;
    }
    Object.assign(body, extraBody || {});
    if (stream) {
      body.stream = true;
      body.stream_options = streamOptions || { include_usage: true };
      return this._stream(body, timeout, signal);
    }
    const r = await this._c._t.json("POST", "/chat/completions", { json: body, timeout, signal });
    this._c.usage.addChat(r.usage);
    return r;
  }

  async *_stream(body, timeout, signal) {
    this._c.usage.addChat(null);
    for await (const ev of this._c._t.sse("/chat/completions", body, { timeout, signal })) {
      if (ev.usage) this._c.usage.addTokens(ev.usage);
      yield ev;
    }
  }
}

// ── models / datasets ───────────────────────────────────────────────────
export class OpenModel {
  constructor(data) { withAliases(this, data); }

  ollamaRun() {
    if (this.gguf) return `ollama run hf.co/${this.gguf}:${this.ggufQuant || "Q8_0"}`;
    if (this.ollama && this.ollama.length) return this.ollama[0];
    throw new E.NotFoundError(`${this.name} has no GGUF build or Ollama command`, { code: "no_gguf" });
  }

  /** Weights are not downloaded by the JavaScript SDK: use `hf download` or the Python SDK. */
  download() {
    const repo = this.repo;
    throw new E.OpenwistError(`The JavaScript SDK does not download weights. Run: hf download ${repo || "<repo>"} --local-dir ./${this.slug}, or use the Python SDK (model.download).`, { code: "unsupported" });
  }
}

export class OpenDataset {
  constructor(data) { withAliases(this, data); }

  load(config) {
    const cfg = config || (this.configs && this.configs[0]);
    if (cfg && this.configs && this.configs.length && !this.configs.includes(cfg)) {
      throw new E.NotFoundError(`${this.name} has no subset '${cfg}'. Available: ${this.configs.join(", ")}`, { code: "no_subset" });
    }
    throw new E.OpenwistError(`The JavaScript SDK does not load datasets. Use the Python SDK (openwist[data]) or Hugging Face: ${this.download || "hf download " + this.repo + " --repo-type dataset"}`, { code: "unsupported" });
  }
}

class Models {
  constructor(c) { this._c = c; }

  /** Hosted Exa models, live from the API. */
  async list(o = {}) {
    const r = await this._c._t.json("GET", "/models", { signal: o.signal });
    return (r && !Array.isArray(r) ? r.data : r) || [];
  }

  /** The open-weight catalogue (it ships with the SDK, so this needs no network). Call `await ow.refreshCatalog()` first for the live one. */
  open() {
    return this._c._catalog().models.map((m) => new OpenModel(m));
  }

  get(name) {
    const key = String(name || "").trim().toLowerCase();
    const cat = this._c._catalog();
    for (const m of cat.models) if ([m.slug, m.name.toLowerCase(), (m.repo || "").toLowerCase()].includes(key)) return new OpenModel(m);
    const hosted = cat.api_models;
    const alias = modelName(key);
    if (Object.prototype.hasOwnProperty.call(hosted, alias)) return { id: alias, kind: "hosted", ...camelKeys(hosted[alias]) };
    throw new RangeError(`Unknown model "${name}". Open models: ${cat.models.map((x) => x.slug).join(", ")}`);
  }
}

class Datasets {
  constructor(c) { this._c = c; }

  list() { return this._c._catalog().datasets.map((d) => new OpenDataset(d)); }

  get(name) {
    const key = String(name || "").trim().toLowerCase();
    for (const d of this._c._catalog().datasets) if ([d.slug, d.name.toLowerCase(), (d.repo || "").toLowerCase()].includes(key)) return new OpenDataset(d);
    throw new RangeError(`Unknown dataset "${name}". Available: ${this._c._catalog().datasets.map((x) => x.slug).join(", ")}`);
  }

  async load(name, config, o) { return this.get(name).load(config, o); }
}

// ── media and search ────────────────────────────────────────────────────
const IMAGE_STYLES = ["realistic", "animated", "illustration", "logo", "draft"];

class Images {
  constructor(c) { this._c = c; }

  /** Create images from text. style: realistic, animated, illustration, logo or draft.
   *  size: 1024x1024, 1792x1024, 1024x1792, 1024x768 or 768x1024; or aspect: 1:1, 16:9, 9:16, 4:3, 3:4. */
  async generate(prompt, { n = 1, size, aspect, style, signal } = {}) {
    if (typeof prompt !== "string" || !prompt.trim()) throw new E.BadRequestError("prompt is required", { code: "invalid_request" });
    const body = { prompt: prompt.trim(), n, response_format: "b64_json" };
    for (const [k, v] of [["size", size], ["aspect", aspect], ["style", style]]) if (v) body[k] = v;
    const r = await this._c._t.json("POST", "/images/generations", { json: body, signal });
    const out = new M.ImageSet();
    for (const d of r.data || []) out.push(new M.Image(d.b64_json, d.mime_type || "image/png", prompt.trim(), this._c.io));
    out._io = this._c.io;
    this._c.usage.add({ images: out.length });
    return out;
  }
}

const MAX_AUDIO = 25 * 1024 * 1024;
const VOICES = ["autumn", "diana", "hannah", "austin", "daniel", "troy"];
const baseName = (s) => String(s).split(/[\\/]/).pop();

class Audio {
  constructor(c) { this._c = c; this.VOICES = VOICES; }

  /** Speech to text. `file` is bytes (Uint8Array, ArrayBuffer, Blob/File) or, from "@openwist/sdk/node", a path. */
  async transcribe(file, { language, filename, signal } = {}) {
    let data;
    if (typeof file === "string") {
      const io = M.needIO(this._c.io, "Transcribing a file by path");
      if (!io.exists(file)) { const e = new Error(`No audio file at ${file}`); e.code = "ENOENT"; throw e; }
      if (io.size(file) > MAX_AUDIO) throw new E.RequestTooLargeError("Audio is limited to 25 MB per request", { code: "audio_too_large" });
      data = io.readBytes(file); filename = filename || baseName(file);
    } else if (file instanceof Uint8Array) { data = file; filename = filename || "audio.webm"; }
    else if (file instanceof ArrayBuffer) { data = new Uint8Array(file); filename = filename || "audio.webm"; }
    else if (typeof Blob !== "undefined" && file instanceof Blob) {
      if (file.size > MAX_AUDIO) throw new E.RequestTooLargeError("Audio is limited to 25 MB per request", { code: "audio_too_large" });
      data = new Uint8Array(await file.arrayBuffer()); filename = filename || file.name || "audio.webm";
    } else throw new TypeError("transcribe needs a path, Uint8Array, ArrayBuffer or Blob");
    if (!data.length) throw new E.BadRequestError("The audio is empty", { code: "invalid_request" });
    if (data.length > MAX_AUDIO) throw new E.RequestTooLargeError("Audio is limited to 25 MB per request", { code: "audio_too_large" });
    const fd = new FormData();
    if (language) fd.append("language", language);
    fd.append("file", new Blob([data], { type: "application/octet-stream" }), baseName(filename));
    const r = await this._c._t.json("POST", "/audio/transcriptions", { body: fd, timeout: Math.max(this._c._t.timeout, 120), signal });
    this._c.usage.add({ audioBytes: data.length });
    return new M.Transcription(r);
  }

  /** Text to speech. Long text is split at sentence boundaries and joined into one clip. */
  async speech(text, { voice = "autumn", lang = "en", signal } = {}) {
    if (typeof text !== "string" || !text.trim()) throw new E.BadRequestError("text is required", { code: "invalid_request" });
    const parts = [];
    let mime = "audio/wav";
    for (const piece of M.splitText(text, 3500)) {
      const r = await this._c._t.request("POST", "/audio/speech", { json: { input: piece, voice, lang }, accept: "audio/*", timeout: Math.max(this._c._t.timeout, 120), signal });
      mime = (r.headers.get("content-type") || mime).split(";")[0];
      parts.push(await r.bytes());
    }
    this._c.usage.add({ speechChars: text.length });
    return new M.Speech(M.joinAudio(parts, mime), mime, voice, this._c.io);
  }
}

// ── the client ──────────────────────────────────────────────────────────
export class Openwist {
  constructor(opts = {}) {
    const { apiKey, baseUrl, timeout = 60, maxRetries = 3, headers, allowInsecure = false, catalogUrl = CATALOG_URL, io = null, ...transport } = opts;
    let key = apiKey !== undefined && apiKey !== null ? apiKey : env("OPENWIST_API_KEY");
    key = typeof key === "string" ? key.trim() : null;
    if (key && !/^[\x21-\x7e]{8,200}$/.test(key)) throw new TypeError("apiKey does not look like an Openwist key (8 to 200 printable characters, no spaces).");
    if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 10) throw new TypeError("maxRetries must be a whole number from 0 to 10");
    if (!(timeout > 0)) throw new TypeError("timeout must be positive (seconds)");
    const url = checkBaseUrl(baseUrl || env("OPENWIST_BASE_URL") || DEFAULT_BASE_URL, allowInsecure);
    this._t = new Transport({ apiKey: key || null, baseUrl: url, timeout, maxRetries, headers, userAgent: `openwist-js/${VERSION}`, ...transport });
    this._catalogUrl = catalogUrl; this._catalogCache = null;
    this.io = io;
    this.usage = new Usage();
    this.chat = { completions: new Completions(this) };
    this.models = new Models(this);
    this.datasets = new Datasets(this);
    this.images = new Images(this);
    this.audio = new Audio(this);
    this.batch = new Batch(this);
    this.recipes = new Recipes(this);
  }

  toString() { return `Openwist(baseUrl=${this._t.baseUrl}, apiKey=${this._t.apiKey ? "set" : "not set"})`; }

  [Symbol.for("nodejs.util.inspect.custom")]() { return this.toString(); }

  toJSON() { return { baseUrl: this._t.baseUrl, apiKey: this._t.apiKey ? "set" : "not set" }; }

  /** The x-ratelimit-* headers of the most recent response. */
  get rateLimit() { return { ...this._t.lastRateLimit }; }

  get baseUrl() { return this._t.baseUrl; }

  get hasKey() { return Boolean(this._t.apiKey); }

  /** The key, for display code only (e.g. the CLI shows its last four characters). Not enumerable elsewhere. */
  get _key() { return this._t.apiKey; }

  _catalog() {
    if (!this._catalogCache) this._catalogCache = structuredClone(CATALOG);
    return this._catalogCache;
  }

  /** Reads the live catalogue from the platform. Resolves to true when it was updated, false when offline or unreadable (the built-in one stays). */
  async refreshCatalog() {
    this._catalog();
    try {
      const url = checkBaseUrl(this._catalogUrl, false);
      const res = await fetch(url, { headers: { Accept: "application/json" }, redirect: "manual", signal: AbortSignal.timeout(15000) });
      if (!res.ok) return false;
      const live = JSON.parse(await res.text());
      if (!Array.isArray(live.models) || !Array.isArray(live.datasets)) return false;
      this._catalogCache = { models: live.models, datasets: live.datasets, api_models: apiModels(live.api_models) || this._catalogCache.api_models };
      return true;
    } catch { return false; }
  }

  _messages(prompt, system) {
    return (system ? [{ role: "system", content: system }] : []).concat([{ role: "user", content: prompt }]);
  }

  /** One question, one answer as text. `web: true` grounds the answer in a web search. */
  async ask(prompt, { system, model, web = false, maxTokens, signal } = {}) {
    if (web) return (await this.answer(prompt, { system, model, maxTokens, signal })).text;
    const r = await this.chat.completions.create({ messages: this._messages(prompt, system), model, maxTokens, signal });
    return contentOf(r);
  }

  /** The answer as it is written, piece by piece (an async iterator of strings). */
  async *stream(prompt, { system, model, web = false, maxTokens, signal } = {}) {
    if (web) prompt = groundedPrompt(prompt, await this.search(prompt, { signal }));
    const s = await this.chat.completions.create({ messages: this._messages(prompt, system), model, stream: true, maxTokens, signal });
    for await (const ev of s) {
      for (const ch of ev.choices || []) {
        const piece = (ch.delta || {}).content;
        if (piece) yield piece;
      }
    }
  }

  /** Search the web, then answer with the results as evidence. Returns text and sources. */
  async answer(question, { system, model, maxResults = 5, maxTokens, signal } = {}) {
    const found = await this.search(question, { maxResults, signal });
    const r = await this.chat.completions.create({ messages: this._messages(groundedPrompt(question, found), system), model, maxTokens, signal });
    return new Answer({ text: contentOf(r), sources: sourcesOf(found), usage: r.usage ?? null });
  }

  /** Web search results (title, url, snippet). */
  async search(query, { maxResults = 5, signal } = {}) {
    if (typeof query !== "string" || !query.trim()) throw new E.BadRequestError("query is required", { code: "invalid_request" });
    const r = await this._t.json("POST", "/search", { json: { query: query.trim().slice(0, 400), max_results: maxResults }, signal });
    this.usage.add({ searches: 1 });
    return new SearchResults(r);
  }

  /** A chat that remembers what was said and keeps itself inside the API limits. */
  conversation(o = {}) { return new Conversation(this, o); }
}

function apiModels(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (Array.isArray(v) && v.length >= 5) out[k] = { name: v[0], input_per_million: v[1], output_per_million: v[2], best_for: v[3], about: v[4] };
  }
  return out;
}

function contentOf(r) {
  const c = r?.choices?.[0]?.message?.content;
  if (c === undefined) throw new E.OpenwistError("The API answered without any text.");
  return c || "";
}

