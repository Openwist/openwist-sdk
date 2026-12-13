/** Run one instruction over many inputs: concurrent, resumable, and safe to re-run. */
import * as E from "./errors.js";
import { dumps, hasOwn, sha256Hex } from "./util.js";
import { needIO } from "./media.js";

export const MAX_ITEMS = 100_000;
const FIELD = /\{([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*)\}/g;

export class MissingFieldError extends Error {
  constructor(field) { super(field); this.field = field; }
}

const isPlain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
export const errText = (e) => (e instanceof E.OpenwistError ? e.toString() : String(e?.message ?? e));

/** Fill {name} and {a.b} from `values`. Only plain lookups: no code, no formatting, no prototype access. */
export function render(template, values) {
  return template.replace(FIELD, (_, path) => {
    let cur = values;
    for (const part of path.split(".")) {
      if (isPlain(cur) && hasOwn(cur, part)) cur = cur[part];
      else if (Array.isArray(cur) && /^\d+$/.test(part) && Number(part) < cur.length) cur = cur[Number(part)];
      else throw new MissingFieldError(path);
    }
    return typeof cur === "string" ? cur : dumps(cur);
  });
}

const csvCell = (s) => (/[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s);

export class BatchResult {
  constructor(records, stopped = null, io = null) {
    this.records = [...records].sort((a, b) => a.index - b.index);
    this.stopped = stopped; this._io = io;
  }

  get okCount() { return this.records.filter((r) => r.ok).length; }

  get errorCount() { return this.records.length - this.okCount; }

  outputs() { return this.records.map((r) => (r.ok ? r.output : null)); }

  errors() { return this.records.filter((r) => !r.ok); }

  toJsonl() { return this.records.map((r) => JSON.stringify(r) + "\n").join(""); }

  /** safe=true stops spreadsheets from running model output that starts with = + - @ as a formula. */
  toCsv({ safe = true } = {}) {
    const cell = (v) => {
      const s = typeof v === "string" ? v : v === null || v === undefined ? "" : dumps(v);
      return csvCell(safe && ["=", "+", "-", "@", "\t", "\r"].includes(s.slice(0, 1)) ? "'" + s : s);
    };
    const rows = [["index", "input", "output", "error"], ...this.records.map((r) => [String(r.index), cell(r.input), cell(r.output), cell(r.error)])];
    return rows.map((r) => r.join(",") + "\r\n").join("");
  }

  async writeJsonl(path) { return needIO(this._io, "Writing results").writeText(path, this.toJsonl()); }

  async writeCsv(path, o) { return needIO(this._io, "Writing results").writeText(path, this.toCsv(o)); }
}

async function openStore(checkpoint, io) {
  if (!checkpoint) return null;
  if (typeof checkpoint === "string") {
    needIO(io, "A checkpoint file");
    const cached = [];
    if (io.exists(checkpoint)) {
      for (const line of io.readText(checkpoint).split(/\r?\n/)) {
        try { cached.push(JSON.parse(line)); } catch { /* a half-written last line after a crash is ignored */ }
      }
    }
    const w = io.openAppend(checkpoint);
    return { cached, append: (rec) => w.write(JSON.stringify(rec) + "\n"), close: () => w.close() };
  }
  return { cached: await checkpoint.load(), append: (rec) => checkpoint.append(rec), close: () => {} };
}

export class Batch {
  constructor(client) { this._c = client; }

  /** Ask the model about every item.
   *  prompt      template; {input} is the item, or {field} for object items
   *  checkpoint  a .jsonl path (Node entry point) or { load(), append(record) }: finished items are saved as they
   *              complete and skipped on the next run
   *  onError     "record" keeps going and records the error; "raise" stops at the first failure
   *  func        run your own async function(item) -> text per item instead of a plain question
   *  Running out of credit stops the batch cleanly: finished work is kept and result.stopped says why. */
  async run(items, o = {}) {
    const { prompt = "{input}", system, model, maxTokens, web = false, concurrency = 4, checkpoint, resume = true,
      onError = "record", progress, func, signal } = o;
    items = [...items];
    if (items.length > MAX_ITEMS) throw new RangeError(`A batch holds at most ${MAX_ITEMS} items`);
    if (!["record", "raise"].includes(onError)) throw new RangeError('onError must be "record" or "raise"');
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 32) throw new RangeError("concurrency must be from 1 to 32");
    const total = items.length;
    const done = new Map();
    const pending = [];
    items.forEach((item, i) => {
      let src;
      try {
        src = func ? dumps(sortKeys(item)) : render(prompt, { input: item, ...(isPlain(item) ? item : {}) });
      } catch (e) {
        if (!(e instanceof MissingFieldError)) throw e;
        done.set(i, { index: i, input: item, key: "", ok: false, output: null, error: `The prompt uses {${e.field}}, which this item does not have` });
        return;
      }
      const key = sha256Hex(src + "\0" + (system || "") + "\0" + String(model ?? "None")).slice(0, 16);
      pending.push([i, item, src, key]);
    });

    const store = await openStore(checkpoint, this._c.io);
    const cache = new Map();
    if (store && resume) for (const rec of store.cached) if (rec && rec.ok) cache.set(`${rec.index}\0${rec.key}`, rec);
    const stop = { reason: null, error: null };
    let count = done.size;

    const finish = (rec, save = true) => {
      done.set(rec.index, rec);
      count++;
      if (store && save) store.append(rec);
      if (progress) progress(count, total, rec);
    };

    const work = async ([i, item, text, key]) => {
      const hit = cache.get(`${i}\0${key}`);
      if (hit) return finish({ ...hit, resumed: true }, false);
      if (stop.reason) return finish({ index: i, input: item, key, ok: false, output: null, error: "skipped: " + stop.reason }, false);
      try {
        const out = func ? await func(item) : await this._c.ask(text, { system, model, web, maxTokens, signal });
        finish({ index: i, input: item, key, ok: true, output: out, error: null });
      } catch (e) {
        if (e instanceof E.InsufficientCreditError || e instanceof E.AuthenticationError || e instanceof E.PermissionDeniedError) {
          stop.reason = stop.reason || (e instanceof E.InsufficientCreditError ? "out of credit" : "the API refused the key");
          finish({ index: i, input: item, key, ok: false, output: null, error: errText(e) }, false);
        } else {
          if (onError === "raise") { stop.error = stop.error || e; stop.reason = stop.reason || "stopped after an error"; }
          finish({ index: i, input: item, key, ok: false, output: null, error: errText(e) }, false);
        }
      }
    };

    try {
      let next = 0;
      const worker = async () => { while (next < pending.length) await work(pending[next++]); };
      await Promise.all(Array.from({ length: Math.min(concurrency, pending.length) }, worker));
    } finally {
      if (store) store.close();
    }
    if (stop.error) throw stop.error;
    return new BatchResult([...done.keys()].sort((a, b) => a - b).map((i) => done.get(i)), stop.reason, this._c.io);
  }
}

function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (isPlain(v)) return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
  return v;
}
