/** A chat that remembers, trims itself to the API limits, and saves to a file or an object. */
import * as E from "./errors.js";
import { MAX_CHARS, MAX_MESSAGES, groundedPrompt, modelName, sourcesOf } from "./shared.js";
import { needIO } from "./media.js";

const FILE_VERSION = 1;

const chars = (m) => (typeof m.content === "string" ? m.content.length
  : (m.content || []).reduce((n, p) => n + ((p && p.text) || "").length, 0));

export class Conversation {
  constructor(client, { system = null, model = null, web = false, maxChars = MAX_CHARS - 60_000, maxMessages = MAX_MESSAGES - 2 } = {}) {
    this.client = client; this.system = system; this.model = modelName(model); this.web = web;
    this.maxChars = maxChars; this.maxMessages = maxMessages;
    this.history = [];
    this.trimmed = 0;     // messages dropped from the front to stay inside the limits
    this.sources = [];    // sources of the latest web-grounded answer
  }

  get messages() {
    const head = this.system ? [{ role: "system", content: this.system }] : [];
    return head.concat(this.history.map((m) => ({ ...m })));
  }

  reset() { this.history = []; this.sources = []; this.trimmed = 0; }

  fork() {
    const c = new Conversation(this.client, { system: this.system, model: this.model, web: this.web, maxChars: this.maxChars, maxMessages: this.maxMessages });
    c.history = this.history.map((m) => ({ ...m }));
    return c;
  }

  /** Remove the last question and answer. Returns the removed question. */
  undo() {
    if (!this.history.length) return null;
    while (this.history.length && this.history[this.history.length - 1].role === "assistant") this.history.pop();
    return this.history.length ? this.history.pop().content : null;
  }

  _trim() {
    const over = () => this.history.length + (this.system ? 1 : 0) > this.maxMessages
      || this.history.reduce((n, m) => n + chars(m), 0) + (this.system || "").length > this.maxChars;
    while (over() && this.history.length > 1) {
      this.history.shift(); this.trimmed++;
      while (this.history.length > 1 && this.history[0].role !== "user") { this.history.shift(); this.trimmed++; }
    }
  }

  async _prepare(text, web, signal) {
    if (typeof text !== "string" || !text.trim()) throw new E.BadRequestError("Say something first", { code: "invalid_request" });
    const useWeb = web === undefined || web === null ? this.web : web;
    this.sources = [];
    if (useWeb) {
      const found = await this.client.search(text, { signal });
      this.sources = sourcesOf(found);
      return groundedPrompt(text, found);
    }
    return text;
  }

  async say(text, { web, maxTokens, signal } = {}) {
    const sent = await this._prepare(text, web, signal);
    this.history.push({ role: "user", content: sent });
    this._trim();
    let reply;
    try {
      const r = await this.client.chat.completions.create({ messages: this.messages, model: this.model, maxTokens, signal });
      reply = r.choices[0].message.content || "";
    } catch (e) { this.history.pop(); throw e; }
    this._finish(text, reply);
    return reply;
  }

  async *streamSay(text, { web, maxTokens, signal } = {}) {
    const sent = await this._prepare(text, web, signal);
    this.history.push({ role: "user", content: sent });
    this._trim();
    const parts = [];
    let done = false;
    try {
      const stream = await this.client.chat.completions.create({ messages: this.messages, model: this.model, stream: true, maxTokens, signal });
      for await (const ev of stream) {
        for (const ch of ev.choices || []) {
          const piece = (ch.delta || {}).content;
          if (piece) { parts.push(piece); yield piece; }
        }
      }
      done = true;
    } finally {
      if (done) this._finish(text, parts.join(""));
      else this.history.pop();      // interrupted or failed: leave history as it was
    }
  }

  _finish(original, reply) {
    // Store the user's own words, not the search-augmented prompt, so old turns stay small.
    this.history[this.history.length - 1] = { role: "user", content: original };
    this.history.push({ role: "assistant", content: reply });
  }

  async retry(opts) {
    const q = this.undo();
    if (q === null) throw new E.BadRequestError("Nothing to retry yet", { code: "invalid_request" });
    return this.say(q, opts);
  }

  // ---- persistence -----------------------------------------------------
  toDict() { return { version: FILE_VERSION, system: this.system, model: this.model, web: this.web, messages: this.history }; }

  toJSON() { return this.toDict(); }

  /** Load from an object made by toDict()/JSON.parse (works in browsers). */
  loadDict(data) {
    const msgs = data && typeof data === "object" && !Array.isArray(data) ? data.messages : null;
    if (!Array.isArray(msgs) || data.version !== FILE_VERSION) throw new E.OpenwistError("That file is not an Openwist conversation.");
    const clean = [];
    for (const m of msgs) {
      if (!(m && typeof m === "object" && ["user", "assistant"].includes(m.role) && typeof m.content === "string")) {
        throw new E.OpenwistError("The conversation file has an invalid message.");
      }
      clean.push({ role: m.role, content: m.content });
    }
    this.history = clean;
    if (typeof data.system === "string" && data.system) this.system = data.system;
    if (typeof data.model === "string") this.model = modelName(data.model);
    this.web = Boolean(data.web ?? this.web);
    return this;
  }

  /** Save to a private file (mode 0600). Node entry point only. */
  async save(path) {
    return needIO(this.client.io, "Saving a conversation").saveJsonPrivate(path, this.toDict());
  }

  async load(path) {
    const io = needIO(this.client.io, "Loading a conversation");
    let data;
    try { data = JSON.parse(io.readText(path)); } catch (e) { throw new E.OpenwistError(`Could not read the conversation file: ${e.message}`); }
    return this.loadDict(data);
  }
}
