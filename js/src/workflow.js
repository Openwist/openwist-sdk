/** JSON workflows: describe a chain of steps once, run it whenever (Node entry point).
 *
 *   {"name": "meeting-notes",
 *    "inputs": {"audio": {"required": true}},
 *    "steps": [
 *       {"id": "t", "use": "transcribe", "file": "{{inputs.audio}}"},
 *       {"id": "n", "use": "ask", "prompt": "Summarise:\n{{t.text}}"},
 *       {"id": "w", "use": "write", "path": "notes.md", "content": "{{n.text}}"}]}
 *
 * Workflows cannot run programs. They read and write files only inside the working folder unless
 * allowOutside is set, and they cannot see environment variables or keys.
 */
import fs from "node:fs";
import path from "node:path";
import * as E from "./errors.js";
import { hasOwn, text as asText } from "./util.js";
import { readTextFile, homedir } from "./nodeio.js";

export const MAX_MAP_ITEMS = 1000;
export const MAX_STEPS = 200;
export const MAX_DEPTH = 3;
const PLACEHOLDER = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*)\s*\}\}/g;
const FULL_PLACEHOLDER = /^\{\{\s*([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*)\s*\}\}$/;
const ID = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const STEP_FIELDS = {
  ask: ["prompt", "system", "model", "max_tokens", "web"],
  search: ["query", "max_results"],
  image: ["prompt", "style", "size", "aspect", "n", "dir"],
  speech: ["text", "voice", "lang", "path"],
  transcribe: ["file", "language"],
  read: ["path"],
  write: ["path", "content", "append", "overwrite"],
  extract: ["text", "fields"],
  summarize: ["text", "length", "bullets", "language"],
  translate: ["text", "to", "source"],
  classify: ["text", "labels"],
  set: ["values"],
  map: ["over", "as", "steps"],
};
const REQUIRED = {
  ask: ["prompt"], search: ["query"], image: ["prompt"], speech: ["text", "path"], transcribe: ["file"], read: ["path"],
  write: ["path", "content"], extract: ["text", "fields"], summarize: ["text"], translate: ["text", "to"],
  classify: ["text", "labels"], set: ["values"], map: ["over", "steps"],
};

export class WorkflowError extends E.OpenwistError {}

const DRY = Symbol.for("openwist.dry");
/** Stands in for a step's output during a dry run. */
const dryOut = (name) => new Proxy({}, {
  get: (_, k) => (k === DRY ? true : typeof k === "string" ? `<${name}.${k}>` : undefined),
  has: () => true,
});

const isPlain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function lookup(scope, dotted) {
  let cur = scope;
  for (const part of dotted.split(".")) {
    if (cur && cur[DRY]) return cur[part];
    if (isPlain(cur) && hasOwn(cur, part)) cur = cur[part];
    else if (Array.isArray(cur) && /^\d+$/.test(part) && Number(part) < cur.length) cur = cur[Number(part)];
    else throw new WorkflowError(`'{{${dotted}}}' is not available at this point`);
  }
  return cur;
}

/** Replace {{a.b}} in strings (recursively). A string that is only one placeholder keeps the value's type. */
export function fill(value, scope) {
  if (typeof value === "string") {
    const m = FULL_PLACEHOLDER.exec(value.trim());
    if (m) return lookup(scope, m[1]);
    return value.replace(PLACEHOLDER, (_, p) => asText(lookup(scope, p)));
  }
  if (Array.isArray(value)) return value.map((v) => fill(v, scope));
  if (isPlain(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, scope)]));
  return value;
}

// ── glob (no dependencies; fs.glob needs Node 22) ───────────────────────
function globFiles(pattern) {
  const abs = path.resolve(pattern).split(path.sep);
  const root = abs[0] === "" ? path.sep : abs[0] + path.sep;
  const segs = abs.slice(1);
  let k = 0;
  while (k < segs.length && !/[*?]/.test(segs[k])) k++;
  const base = path.join(root, ...segs.slice(0, k));
  const rest = segs.slice(k);
  if (!rest.length) return fs.existsSync(base) ? [base] : [];
  let re = "^";
  rest.forEach((seg, i) => {
    const last = i === rest.length - 1;
    if (seg === "**") { re += last ? ".*" : "(?:[^/]+/)*"; return; }
    const body = seg.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]");
    re += (/^[*?]/.test(seg) ? "(?!\\.)" : "") + body + (last ? "" : "/");
  });
  const rx = new RegExp(re + "$");
  const deep = rest.includes("**");
  const out = [];
  const walk = (dir, rel, depth) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const r = rel ? rel + "/" + e.name : e.name, full = path.join(dir, e.name);
      if (e.isDirectory()) { if (deep ? depth < 20 : depth < rest.length - 1) walk(full, r, depth + 1); }
      else if (rx.test(r)) out.push(full);
    }
  };
  walk(base, "", 0);
  return out;
}

/** realpath for paths that may not exist yet: resolve the deepest existing ancestor, then add the rest. */
function resolveReal(p) {
  let cur = path.resolve(p);
  const tail = [];
  for (;;) {
    try { return path.join(fs.realpathSync(cur), ...tail.reverse()); } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return path.resolve(p);
      tail.push(path.basename(cur)); cur = parent;
    }
  }
}

export class Workflow {
  constructor(client, spec, { workdir = ".", allowOutside = false, overwrite = false, log } = {}) {
    this.client = client; this.spec = spec;
    this.workdir = resolveReal(workdir);
    this.allowOutside = allowOutside; this.overwrite = overwrite; this.log = log || (() => {});
    this.dry = false;
    this.problems = this.validate();
    if (this.problems.length) throw new WorkflowError("The workflow is not valid:\n- " + this.problems.join("\n- "));
  }

  get name() { return String(this.spec.name || "workflow"); }

  // ---- validation ----------------------------------------------------------
  validate() {
    const out = [];
    const spec = this.spec;
    if (!isPlain(spec) || !Array.isArray(spec.steps) || !spec.steps.length) return ["'steps' must be a non-empty list"];
    if (spec.inputs !== undefined && !isPlain(spec.inputs)) out.push("'inputs' must be an object");
    const seen = new Set();
    let count = 0;
    const walk = (steps, depth, where0) => {
      if (depth > MAX_DEPTH) { out.push(`${where0}: map steps are nested too deeply`); return; }
      steps.forEach((st, i) => {
        const where = `${where0}step ${i + 1}`;
        count++;
        if (!isPlain(st)) { out.push(`${where}: must be an object`); return; }
        const kind = st.use, sid = st.id;
        if (typeof kind !== "string" || !hasOwn(STEP_FIELDS, kind)) {
          out.push(`${where}: unknown 'use' ${pyRepr(kind)}. Known: ${Object.keys(STEP_FIELDS).sort().join(", ")}`); return;
        }
        if (sid !== undefined && sid !== null) {
          if (typeof sid !== "string" || !ID.test(sid) || sid === "inputs" || sid === "item") out.push(`${where}: 'id' must be letters, digits and _ and not 'inputs'`);
          else if (seen.has(sid) && depth === 0) out.push(`${where}: duplicate id '${sid}'`);
          if (typeof sid === "string") seen.add(sid);
        }
        for (const k of Object.keys(st)) if (![...STEP_FIELDS[kind], "use", "id"].includes(k)) out.push(`${where} (${kind}): unknown field '${k}'`);
        for (const k of REQUIRED[kind]) if (!hasOwn(st, k)) out.push(`${where} (${kind}): '${k}' is required`);
        if (kind === "map" && Array.isArray(st.steps)) walk(st.steps, depth + 1, where + " > ");
      });
    };
    walk(spec.steps, 0, "");
    if (count > MAX_STEPS) out.push(`a workflow holds at most ${MAX_STEPS} steps`);
    return out;
  }

  // ---- running ---------------------------------------------------------------
  async run(inputs = {}, { dryRun = false } = {}) {
    inputs = { ...inputs };
    const declared = this.spec.inputs || {};
    for (const [name, rule] of Object.entries(declared)) {
      if (isPlain(rule) && rule.required && !hasOwn(inputs, name) && !hasOwn(rule, "default")) throw new WorkflowError(`Input '${name}' is required`);
      if (!hasOwn(inputs, name) && isPlain(rule) && hasOwn(rule, "default")) inputs[name] = rule.default;
    }
    const extra = Object.keys(inputs).filter((k) => !hasOwn(declared, k));
    if (extra.length) throw new WorkflowError("Unknown input: " + extra.sort().join(", "));
    const scope = { inputs };
    this.dry = dryRun;
    await this._steps(this.spec.steps, scope, 0);
    const { inputs: _drop, ...rest } = scope;
    return rest;
  }

  async _steps(steps, scope, depth) {
    for (let i = 0; i < steps.length; i++) {
      const st = steps[i];
      const kind = st.use, sid = st.id || `step${i + 1}`;
      const label = `${sid} (${kind})`;
      let out;
      try {
        if (kind === "map") out = await this._map(st, scope, depth);
        else {
          const args = {};
          for (const [k, v] of Object.entries(st)) if (k !== "use" && k !== "id") args[k] = fill(v, scope);
          this.log((this.dry ? "would run " : "running ") + label);
          out = this.dry ? dryOut(sid) : await this[`_do_${kind}`](args);
          if (this.dry && kind === "write") this._safe(args.path);       // still check the path
        }
      } catch (e) {
        if (e instanceof WorkflowError) throw e;
        if (e instanceof E.OpenwistError) throw new WorkflowError(`${label} failed: ${e.toString()}`, { status: e.status, code: e.code });
        if (e instanceof Error && !(e instanceof TypeError || e instanceof ReferenceError)) throw new WorkflowError(`${label} failed: ${e.message}`);
        throw e;
      }
      scope[sid] = out;
    }
  }

  async _map(st, scope, depth) {
    const over = st.over;
    let items;
    if (isPlain(over) && hasOwn(over, "glob")) {
      const pattern = fill(over.glob, scope);
      items = globFiles(String(this._abs(pattern))).filter((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } })
        .map((p) => String(this._safe(p))).sort();
    } else {
      items = fill(over, scope);
      if (typeof items === "string" && !items.startsWith("<")) items = items.split(/\r?\n/).filter((l) => l.trim());
    }
    if (!Array.isArray(items)) items = this.dry ? [] : items;
    if (!Array.isArray(items)) throw new WorkflowError("'over' must be a list or {\"glob\": pattern}");
    if (items.length > MAX_MAP_ITEMS) throw new WorkflowError(`map can handle at most ${MAX_MAP_ITEMS} items`);
    const v = st.as === undefined ? "item" : st.as;
    if (typeof v !== "string" || !ID.test(v)) throw new WorkflowError("'as' must be a plain name");
    const results = [];
    for (const item of this.dry ? items.slice(0, 1) : items) {
      const inner = { ...scope, [v]: item };
      await this._steps(st.steps, inner, depth + 1);
      results.push(Object.fromEntries(Object.entries(inner).filter(([k]) => !hasOwn(scope, k))));
    }
    return { items: results, count: items.length };
  }

  // ---- files -------------------------------------------------------------------
  _abs(p) {
    let s = String(p);
    if (this.allowOutside && (s === "~" || s.startsWith("~/") || s.startsWith("~\\"))) s = path.join(homedir(), s.slice(1));
    return path.isAbsolute(s) ? s : path.join(this.workdir, s);
  }

  _safe(p) {
    const full = resolveReal(this._abs(p));
    if (!this.allowOutside) {
      const rel = path.relative(this.workdir, full);
      if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) {
        throw new WorkflowError(`'${p}' is outside the working folder. Move it inside, or allow it explicitly.`);
      }
    }
    return full;
  }

  // ---- step implementations -----------------------------------------------------
  async _do_ask(a) {
    return { text: await this.client.ask(a.prompt, { system: a.system, model: a.model, web: Boolean(a.web), maxTokens: a.max_tokens }) };
  }

  async _do_search(a) {
    const r = await this.client.search(a.query, { maxResults: Number(a.max_results ?? 5) });
    return { results: [...r], text: r.context() };
  }

  async _do_image(a) {
    const imgs = await this.client.images.generate(a.prompt, { n: Number(a.n ?? 1), size: a.size, aspect: a.aspect, style: a.style });
    const d = this._safe(a.dir ?? "images");
    fs.mkdirSync(d, { recursive: true });
    const paths = [];
    for (const i of imgs) paths.push(String(await i.save(d)));
    return { paths, path: paths[0] || "" };
  }

  async _do_speech(a) {
    const sp = await this.client.audio.speech(a.text, { voice: a.voice ?? "autumn", lang: a.lang ?? "en" });
    const p = this._safe(a.path);
    if (fs.existsSync(p) && !this.overwrite) throw new WorkflowError(`${a.path} already exists (run with overwrite to replace it)`);
    return { path: String(await sp.save(p)) };
  }

  async _do_transcribe(a) {
    return { text: (await this.client.audio.transcribe(this._safe(a.file), { language: a.language })).text };
  }

  async _do_read(a) {
    return { text: readTextFile(this._safe(a.path)), path: this._safe(a.path) };
  }

  async _do_write(a) {
    const p = this._safe(a.path);
    if (fs.existsSync(p) && !(a.append || a.overwrite || this.overwrite)) {
      throw new WorkflowError(`${a.path} already exists. Add "overwrite": true to replace it or "append": true to add to it.`);
    }
    fs.mkdirSync(path.dirname(p), { recursive: true });
    (a.append ? fs.appendFileSync : fs.writeFileSync)(p, asText(a.content), "utf8");
    return { path: p };
  }

  async _do_extract(a) { return { data: await this.client.recipes.extract(asText(a.text), a.fields) }; }

  async _do_summarize(a) {
    return { text: await this.client.recipes.summarize(asText(a.text), { length: a.length ?? "short", bullets: Boolean(a.bullets), language: a.language }) };
  }

  async _do_translate(a) { return { text: await this.client.recipes.translate(asText(a.text), a.to, { source: a.source }) }; }

  async _do_classify(a) { return { label: await this.client.recipes.classify(asText(a.text), a.labels) }; }

  async _do_set(a) {
    if (!isPlain(a.values)) throw new WorkflowError("'values' must be an object");
    return { ...a.values };
  }
}

function pyRepr(v) { return typeof v === "string" ? `'${v}'` : String(v); }

export class Workflows {
  constructor(client) { this._c = client; }

  /** A path to a .json file, or an object. */
  load(source, kw = {}) {
    if (source && typeof source === "object") return new Workflow(this._c, source, kw);
    const p = String(source);
    if (fs.statSync(p).size > 1_000_000) throw new WorkflowError("The workflow file is larger than 1 MB");
    let spec;
    try { spec = JSON.parse(fs.readFileSync(p, "utf8").replace(/^﻿/, "")); } catch (e) {
      throw new WorkflowError(`${path.basename(p)} is not valid JSON: ${e.message}`);
    }
    return new Workflow(this._c, spec, { workdir: path.dirname(path.resolve(p)), ...kw });
  }

  async run(source, inputs, { dryRun = false, ...kw } = {}) { return this.load(source, kw).run(inputs, { dryRun }); }
}

