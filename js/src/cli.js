/** The `openwist` command line: chat, ask, images, voice, search, recipes, batches, workflows. */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { parseArgs } from "node:util";
import { spawnSync } from "node:child_process";
import * as E from "./errors.js";
import { Openwist, VERSION } from "./node.js";
import { nodeIO, loadItems, readTextFile } from "./nodeio.js";
import { modelName } from "./shared.js";
import { sleep } from "./util.js";
import * as cfg from "./config.js";

export const EXIT_OK = 0, EXIT_ERROR = 1, EXIT_USAGE = 2, EXIT_PARTIAL = 3;

const HELP_CHAT = `Commands:
  /help            this list            /exit            leave (Ctrl-D works too)
  /model [name]    show or switch (swift, sage, apex)    /system [text]  show or set the instructions
  /web [on|off]    ground answers in a web search        /search QUERY   search and show the results
  /image PROMPT    make an image (saved in ./openwist-images)
  /speak [text]    read the last answer aloud to a file  /save [file]    save this chat   /load FILE  open a saved chat
  /undo            forget the last exchange              /retry          answer the last question again
  /clear           start over                            /usage          tokens used this session
Start a line with """ to write several lines; finish with """ on its own line.`;

class UsageError extends Error {}

// ── option tables ─────────────────────────────────────────────────────────
const S = "string", B = "boolean";
const MODEL = { model: { type: S, short: "m" } };
const SYSTEM = { system: { type: S, short: "s" } };
const STYLES = ["realistic", "animated", "illustration", "logo", "draft"];
const SIZES = ["1024x1024", "1792x1024", "1024x1792", "1024x768", "768x1024"];
const ASPECTS = ["1:1", "16:9", "9:16", "4:3", "3:4"];
const LENGTHS = ["short", "medium", "long"];
const RECIPES = ["summarize", "translate", "extract", "classify", "commit", "review", "changelog", "rewrite", "notes"];
const AUDIO_EXT = ".mp3,.wav,.m4a,.ogg,.flac,.webm,.mp4,.mpeg,.mpga,.opus";
const WATCH_STATE = ".openwist-watch.json";

const SPECS = {
  chat: { help: "talk with Exa in the terminal", opts: { ...MODEL, ...SYSTEM, web: { type: B }, load: { type: S }, save: { type: S } }, pos: [0, 0] },
  ask: { help: "one question, one answer (add - to include piped text)", opts: { ...MODEL, ...SYSTEM, web: { type: B }, "no-stream": { type: B }, "max-tokens": { type: S, int: true }, json: { type: B } }, pos: [0, Infinity] },
  image: { help: "create an image", opts: { style: { type: S, choices: STYLES }, size: { type: S, choices: SIZES }, aspect: { type: S, choices: ASPECTS }, n: { type: S, short: "n", int: true }, out: { type: S } }, pos: [1, Infinity] },
  speak: { help: "turn text into speech", opts: { file: { type: S, short: "f" }, voice: { type: S }, lang: { type: S }, out: { type: S, short: "o" } }, pos: [0, Infinity] },
  transcribe: { help: "turn recordings into text", opts: { language: { type: S, short: "l" }, out: { type: S } }, pos: [1, Infinity] },
  search: { help: "search the web", opts: { max: { type: S, int: true }, json: { type: B } }, pos: [1, Infinity] },
  do: {
    help: "ready-made jobs: " + RECIPES.join(", "),
    opts: { ...MODEL, length: { type: S, choices: LENGTHS }, bullets: { type: B }, to: { type: S }, from: { type: S }, lang: { type: S }, tone: { type: S },
      field: { type: S, multiple: true }, label: { type: S, multiple: true }, since: { type: S }, "version-name": { type: S }, apply: { type: B },
      out: { type: S, short: "o" }, force: { type: B } },
    pos: [1, 2],
  },
  batch: { help: "run one prompt over every line, row or record of a file", opts: { in: { type: S }, prompt: { type: S, short: "p" }, out: { type: S }, column: { type: S }, ...MODEL, ...SYSTEM, concurrency: { type: S, short: "c", int: true }, web: { type: B }, fresh: { type: B } }, pos: [0, 0], required: ["in", "out"] },
  run: { help: "run a JSON workflow", opts: { input: { type: S, short: "i", multiple: true }, "dry-run": { type: B }, overwrite: { type: B }, "allow-outside": { type: B } }, pos: [1, 1] },
  watch: { help: "process new files in a folder as they appear", opts: { recipe: { type: S, choices: ["summarize", "translate", "rewrite", "notes"] }, out: { type: S }, to: { type: S }, length: { type: S }, ext: { type: S }, interval: { type: S, float: true }, once: { type: B } }, pos: [1, 1], required: ["recipe", "out"] },
  models: { help: "hosted and open-weight models", opts: {}, pos: [0, 0] },
  datasets: { help: "open datasets", opts: {}, pos: [0, 0] },
  doctor: { help: "check your key and connection", opts: {}, pos: [0, 0] },
  login: { help: "save your API key for the CLI", opts: {}, pos: [0, 0] },
  logout: { help: "forget the saved key", opts: {}, pos: [0, 0] },
  config: { help: "show where settings live", opts: {}, pos: [0, 0] },
};

export function helpText() {
  const rows = Object.entries(SPECS).map(([k, v]) => `  ${k.padEnd(11)} ${v.help}`).join("\n");
  return `usage: openwist [--version] <command> [options]\n\nChat, images, voice, search and automation from your terminal.\n\ncommands:\n${rows}\n\nRun \`openwist <command> --help\` for a command's options.\n`;
}

function parseCommand(name, argv) {
  const spec = SPECS[name];
  const options = {};
  for (const [k, o] of Object.entries(spec.opts)) options[k] = { type: o.type === B ? "boolean" : "string", ...(o.short ? { short: o.short } : {}), ...(o.multiple ? { multiple: true } : {}) };
  options.help = { type: "boolean", short: "h" };
  let r;
  try { r = parseArgs({ args: argv, options, allowPositionals: true, strict: true }); } catch (e) { throw new UsageError(e.message.replace(/\. To specify.*$/, "")); }
  const v = {};
  if (r.values.help) return { help: true };
  for (const [k, o] of Object.entries(spec.opts)) {
    let val = r.values[k];
    if (val === undefined) continue;
    if (o.choices && !o.choices.includes(val)) throw new UsageError(`argument --${k}: invalid choice: '${val}' (choose from ${o.choices.join(", ")})`);
    if (o.int) { if (!/^-?\d+$/.test(val)) throw new UsageError(`argument --${k}: invalid int value: '${val}'`); val = Number(val); }
    if (o.float) { if (!Number.isFinite(Number(val))) throw new UsageError(`argument --${k}: invalid float value: '${val}'`); val = Number(val); }
    v[k.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = val;
  }
  for (const k of spec.required || []) if (r.values[k] === undefined) throw new UsageError(`the following arguments are required: --${k}`);
  const [min, max] = spec.pos;
  if (r.positionals.length < min) throw new UsageError("the following arguments are required: " + (name === "do" ? "recipe" : name === "run" ? "workflow" : name === "watch" ? "folder" : "text"));
  if (r.positionals.length > max) throw new UsageError("unrecognized arguments: " + r.positionals.slice(max).join(" "));
  if (name === "do" && !RECIPES.includes(r.positionals[0])) throw new UsageError(`argument recipe: invalid choice: '${r.positionals[0]}' (choose from ${RECIPES.join(", ")})`);
  return { values: v, positionals: r.positionals };
}

// ── plumbing ──────────────────────────────────────────────────────────────
class Console {
  constructor(out, err) { this.out = out; this.err = err; }
  p(s = "", end = "\n") { this.out.write(String(s) + end); }
  e(s = "") { this.err.write(String(s) + "\n"); }
}

/** A reader over process.stdin (or any stream). */
export function streamStdin(stream = process.stdin) {
  let rl = null, it = null;
  const self = {
    isTTY: Boolean(stream.isTTY),
    onInterrupt: null,
    async readAll() {
      const chunks = [];
      for await (const c of stream) chunks.push(typeof c === "string" ? Buffer.from(c) : c);
      return Buffer.concat(chunks).toString("utf8");
    },
    /** One line, or null at the end of input. `INTERRUPT` if Ctrl-C was pressed while waiting. */
    async readLine(prompt = "") {
      if (!rl) {
        rl = readline.createInterface({ input: stream, output: stream.isTTY ? process.stderr : undefined, terminal: Boolean(stream.isTTY) });
        if (!stream.isTTY) it = rl[Symbol.asyncIterator]();
        rl.on("SIGINT", () => { if (self.onInterrupt) self.onInterrupt(); });
      }
      if (!stream.isTTY) { const n = await it.next(); return n.done ? null : n.value; }
      return new Promise((resolve) => {
        const prevInterrupt = self.onInterrupt;
        const cleanup = () => { self.onInterrupt = prevInterrupt; rl.off("close", onClose); };
        const onClose = () => { cleanup(); resolve(null); };
        self.onInterrupt = () => { cleanup(); rl.write(null, { ctrl: true, name: "u" }); resolve(INTERRUPT); };
        rl.once("close", onClose);
        rl.question(prompt, (a) => { cleanup(); resolve(a); });
      });
    },
    close() { rl?.close(); },
  };
  return self;
}

/** A reader over a string (tests and scripts). */
export function stringStdin(text, { tty = false } = {}) {
  const lines = text.split("\n");
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  let i = 0;
  return {
    isTTY: tty, onInterrupt: null,
    async readAll() { return text; },
    async readLine() { return i < lines.length ? lines[i++].replace(/\r$/, "") : null; },
    close() {},
  };
}

const INTERRUPT = Symbol("interrupt");

async function pipedText(stdin) { return stdin && !stdin.isTTY ? stdin.readAll() : ""; }

function saveText(p, text, force) {
  if (fs.existsSync(p) && !force) throw new Error(`${p} already exists. Use --force to replace it.`);
  nodeIO.writeText(p, text.endsWith("\n") ? text : text + "\n");
  return p;
}

function git(args, input) {
  const r = spawnSync("git", args, { encoding: "utf8", timeout: input === undefined ? 30000 : 60000, input });
  if (r.error) throw new Error(`Could not run git: ${r.error.message}`);
  if (r.status !== 0) throw new Error("git said: " + ((r.stderr || "").trim() || "it failed"));
  return r.stdout;
}

const dirOf = (name) => { fs.mkdirSync(name, { recursive: true }); return name; };

// ── commands ──────────────────────────────────────────────────────────────
async function cmdAsk(ow, a, pos, con, stdin) {
  // Piped input is read only when asked for (a lone "-") or when there is no question on the command line,
  // so a script or CI job that gives a question never waits on a pipe that does not close.
  let prompt = pos.filter((w) => w !== "-").join(" ").trim();
  const piped = pos.includes("-") || !prompt ? await pipedText(stdin) : "";
  prompt = prompt && piped ? `${prompt}\n\n${piped}`.trim() : (prompt || piped.trim());
  if (!prompt) throw new Error("Give a question, or pipe text in.");
  const o = { system: a.system, model: a.model, maxTokens: a.maxTokens };
  if (a.json) {
    const ans = a.web ? await ow.answer(prompt, o) : null;
    const text = ans ? ans.text : await ow.ask(prompt, o);
    con.p(JSON.stringify({ text, sources: ans ? ans.sources : [], usage: ow.usage.toDict() }));
    return EXIT_OK;
  }
  if (a.noStream) { con.p(await ow.ask(prompt, { ...o, web: Boolean(a.web) })); return EXIT_OK; }
  let wrote = false;
  for await (const piece of ow.stream(prompt, { ...o, web: Boolean(a.web) })) { con.p(piece, ""); wrote = true; }
  con.p(wrote ? "" : "(no answer)");
  return EXIT_OK;
}

async function chatCommand(ow, conv, con, name, arg, lastReply) {
  if (["exit", "quit", "q"].includes(name)) return "exit";
  if (name === "help") con.p(HELP_CHAT);
  else if (name === "model") { if (arg) conv.model = modelName(arg); con.p(`model: ${conv.model}`); }
  else if (name === "system") { if (arg) conv.system = arg; con.p(`system: ${conv.system || "(none)"}`); }
  else if (name === "web") {
    if (arg) { if (!["on", "off"].includes(arg.toLowerCase())) throw new RangeError("Use /web on or /web off"); conv.web = arg.toLowerCase() === "on"; }
    con.p(`web search: ${conv.web ? "on" : "off"}`);
  } else if (name === "search") {
    if (!arg) throw new RangeError("Usage: /search QUERY");
    let i = 0;
    for (const r of await ow.search(arg)) { i++; con.p(`[${i}] ${r.title ?? ""}\n    ${r.url ?? ""}\n    ${r.snippet ?? ""}`); }
  } else if (name === "image") {
    if (!arg) throw new RangeError("Usage: /image PROMPT");
    for (const p of await (await ow.images.generate(arg)).save("openwist-images")) con.p(`saved ${p}`);
  } else if (name === "speak") {
    const text = arg || lastReply;
    if (!text) throw new RangeError("Nothing to read yet");
    con.p(`saved ${await (await ow.audio.speech(text)).save(dirOf("openwist-audio"))}`);
  } else if (name === "save") con.p(`saved ${await conv.save(arg || "openwist-chat.json")}`);
  else if (name === "load") {
    if (!arg) throw new RangeError("Usage: /load FILE");
    await conv.load(arg); con.p(`loaded ${conv.history.length} messages`);
  } else if (name === "undo") con.p("forgot: " + (conv.undo() || "(nothing)").slice(0, 60));
  else if (name === "retry") { const reply = await conv.retry(); con.p("exa> " + reply); return reply; }
  else if (name === "clear") { conv.reset(); con.p("started over"); }
  else if (name === "usage") con.p(JSON.stringify(ow.usage.toDict()));
  else throw new RangeError(`Unknown command /${name}. Type /help. (To send a message that starts with / begin it with //.)`);
  return null;
}

export async function chatLoop(ow, conv, con, stdin, saveTo) {
  con.e(`Exa (${conv.model}). /help for commands, Ctrl-D to leave.`);
  let lastReply = "";
  for (;;) {
    let line = await stdin.readLine("you> ");
    if (line === null) break;
    if (line === INTERRUPT) { con.e(""); continue; }
    if (line.trim() === '"""') {
      const buf = [];
      for (;;) {
        const l = await stdin.readLine("... ");
        if (l === null || l === INTERRUPT || l.trim() === '"""') break;
        buf.push(l);
      }
      line = buf.join("\n");
    }
    let text = line.trim();
    if (!text) continue;
    if (text.startsWith("/") && !text.startsWith("//")) {
      const sp = text.indexOf(" ");
      const name = (sp === -1 ? text.slice(1) : text.slice(1, sp)).toLowerCase();
      const arg = sp === -1 ? "" : text.slice(sp + 1).trim();
      let done;
      try { done = await chatCommand(ow, conv, con, name, arg, lastReply); } catch (e) {
        if (e instanceof Error) { con.e(`! ${e instanceof E.OpenwistError ? e.toString() : e.message}`); continue; }
        throw e;
      }
      if (done === "exit") break;
      if (typeof done === "string") lastReply = done;
      continue;
    }
    if (text.startsWith("//")) text = text.slice(1);
    const ctl = new AbortController();
    const prevInterrupt = stdin.onInterrupt;
    stdin.onInterrupt = () => ctl.abort();
    try {
      const parts = [];
      con.p("exa> ", "");
      for await (const piece of conv.streamSay(text, { signal: ctl.signal })) { parts.push(piece); con.p(piece, ""); }
      con.p("");
      lastReply = parts.join("");
      if (conv.sources.length) con.e("Sources: " + conv.sources.map((s, i) => `[${i + 1}] ${s.url}`).join("  "));
    } catch (e) {
      if (ctl.signal.aborted) con.p("\n(stopped)");
      else if (e instanceof E.InsufficientCreditError) { con.p(""); con.e("! You are out of credit. Add some in the console, then send that again."); }
      else if (e instanceof E.OpenwistError) { con.p(""); con.e(`! ${e.toString()}`); }
      else throw e;
    } finally { stdin.onInterrupt = prevInterrupt; }
  }
  if (saveTo) con.e(`Saved to ${await conv.save(saveTo)}`);
  return EXIT_OK;
}

async function cmdChat(ow, a, pos, con, stdin) {
  const conv = ow.conversation({ system: a.system, model: a.model, web: Boolean(a.web) });
  if (a.load) await conv.load(a.load);
  try { return await chatLoop(ow, conv, con, stdin, a.save); } finally { stdin.close?.(); }
}

async function cmdImage(ow, a, pos, con) {
  const imgs = await ow.images.generate(pos.join(" "), { n: a.n ?? 1, size: a.size, aspect: a.aspect, style: a.style });
  for (const p of await imgs.save(a.out ?? "openwist-images")) con.p(String(p));
  return EXIT_OK;
}

async function cmdSpeak(ow, a, pos, con, stdin) {
  const text = a.file ? readTextFile(a.file) : (pos.join(" ") || await pipedText(stdin));
  const sp = await ow.audio.speech(text, { voice: a.voice ?? "autumn", lang: a.lang ?? "en" });
  con.p(String(await sp.save(a.out ?? dirOf("openwist-audio"))));
  return EXIT_OK;
}

async function cmdTranscribe(ow, a, pos, con) {
  let code = EXIT_OK;
  for (const f of pos) {
    let t;
    try { t = await ow.audio.transcribe(f, { language: a.language }); } catch (e) {
      if (e instanceof E.OpenwistError) con.e(`${f}: ${e.toString()}`); else if (e instanceof Error) con.e(`${f}: ${e.message}`); else throw e;
      code = EXIT_PARTIAL; continue;
    }
    if (a.out) con.p(saveText(nodeIO.uniquePath(a.out, path.parse(f).name, ".txt"), t.text, true));
    else con.p(pos.length === 1 ? t.text : `== ${f}\n${t.text}`);
  }
  return code;
}

async function cmdSearch(ow, a, pos, con) {
  const r = await ow.search(pos.join(" "), { maxResults: a.max ?? 5 });
  if (a.json) { con.p(JSON.stringify({ object: r.object, query: r.query, results: r.results })); return EXIT_OK; }
  if (!r.length) { con.p("No results."); return EXIT_OK; }
  let i = 0;
  for (const x of r) { i++; con.p(`[${i}] ${x.title ?? ""}\n    ${x.url ?? ""}\n    ${x.snippet ?? ""}`); }
  return EXIT_OK;
}

async function textIn(input, stdin) {
  if (input && input !== "-") return readTextFile(input);
  const t = await pipedText(stdin);
  if (!t.trim()) throw new Error("Give a file, or pipe the text in (use - for the pipe).");
  return t;
}

async function cmdDo(ow, a, pos, con, stdin) {
  const [name, input] = pos;
  const r = ow.recipes;
  let out;
  if (name === "summarize") out = await r.summarize(await textIn(input, stdin), { length: a.length ?? "short", bullets: Boolean(a.bullets), language: a.lang, model: a.model });
  else if (name === "translate") {
    if (!a.to) throw new Error("translate needs --to LANGUAGE");
    out = await r.translate(await textIn(input, stdin), a.to, { source: a.from, model: a.model });
  } else if (name === "rewrite") out = await r.rewrite(await textIn(input, stdin), { tone: a.tone ?? "clear and professional", model: a.model });
  else if (name === "extract") {
    if (!a.field?.length) throw new Error("extract needs at least one --field");
    const fields = Object.fromEntries(a.field.map((f) => { const i = f.indexOf("="); return i === -1 ? [f.trim(), ""] : [f.slice(0, i).trim(), f.slice(i + 1).trim()]; }));
    out = JSON.stringify(await r.extract(await textIn(input, stdin), fields, { model: a.model }), null, 2);
  } else if (name === "classify") {
    if ((a.label?.length ?? 0) < 2) throw new Error("classify needs at least two --label");
    out = await r.classify(await textIn(input, stdin), a.label, { model: a.model });
  } else if (name === "commit") {
    const diff = input ? await textIn(input, stdin) : git(["diff", "--staged"]);
    out = await r.commitMessage(diff, { model: a.model });
    if (a.apply) { git(["commit", "-F", "-"], out); return EXIT_OK; }
  } else if (name === "review") {
    const src = input ? await textIn(input, stdin) : git(["diff"]);
    out = await r.review(src, { model: a.model });
  } else if (name === "changelog") {
    if (a.since && !/^[A-Za-z0-9][\w./-]{0,99}$/.test(a.since)) throw new RangeError("--since must be a tag or commit name");
    const log = !input ? git(["log", "--pretty=%s", a.since ? `${a.since}..HEAD` : "-200", "--"]) : await textIn(input, stdin);
    out = await r.changelog(log, { version: a.versionName, model: a.model });
  } else {  // notes
    if (!input || input === "-") throw new Error("notes needs an audio file");
    out = (await r.notes(input, { language: a.lang, model: a.model })).notes;
  }
  if (a.out) con.p(saveText(a.out, out, Boolean(a.force)));
  else con.p(out);
  return EXIT_OK;
}

async function cmdBatch(ow, a, pos, con) {
  const items = loadItems(a.in, { column: a.column });
  const out = a.out;
  const cp = out + ".progress.jsonl";
  if (a.fresh && fs.existsSync(cp)) fs.unlinkSync(cp);
  const progress = (n, total, rec) => con.e(`${n}/${total}${rec.ok ? "" : `  item ${rec.index + 1}: ${String(rec.error).slice(0, 70)}`}`);
  const res = await ow.batch.run(items, { prompt: a.prompt ?? "{input}", system: a.system, model: a.model, web: Boolean(a.web), concurrency: a.concurrency ?? 4, checkpoint: cp, progress });
  const ext = path.extname(out).toLowerCase();
  if (ext === ".csv") await res.writeCsv(out);
  else if (ext === ".jsonl") await res.writeJsonl(out);
  else nodeIO.writeText(out, res.outputs().map((o) => o || "").join("\n") + "\n");
  con.p(`${res.okCount} done, ${res.errorCount} failed -> ${out}`);
  if (res.stopped) { con.e(`Stopped early: ${res.stopped}. Run the same command again to continue where it stopped.`); return EXIT_PARTIAL; }
  if (!res.errorCount && fs.existsSync(cp)) fs.unlinkSync(cp);
  return res.errorCount ? EXIT_PARTIAL : EXIT_OK;
}

async function cmdRun(ow, a, pos, con) {
  const inputs = {};
  for (const kv of a.input || []) {
    const i = kv.indexOf("=");
    if (i < 1) throw new RangeError(`--input must look like NAME=VALUE, not '${kv}'`);
    inputs[kv.slice(0, i)] = kv.slice(i + 1);
  }
  const wf = ow.workflows.load(pos[0], { allowOutside: Boolean(a.allowOutside), overwrite: Boolean(a.overwrite), log: (s) => con.e(s) });
  const res = await wf.run(inputs, { dryRun: Boolean(a.dryRun) });
  if (a.dryRun) con.p("Dry run: nothing was sent or written.");
  else for (const [sid, v] of Object.entries(res)) for (const key of ["path", "paths"]) if (v && typeof v === "object" && v[key] && v[key].length) con.p(`${sid}: ${Array.isArray(v[key]) ? v[key].join(", ") : v[key]}`);
  return EXIT_OK;
}

async function cmdWatch(ow, a, pos, con) {
  const src = pos[0], out = a.out;
  if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) throw new RangeError(`${src} is not a folder`);
  const extArg = a.recipe === "notes" && a.ext === undefined ? AUDIO_EXT : (a.ext ?? ".txt,.md");
  const exts = extArg.split(",").map((e) => e.trim().toLowerCase()).filter(Boolean).map((e) => (e.startsWith(".") ? e : "." + e));
  const statePath = path.join(out, WATCH_STATE);
  for (;;) {
    fs.mkdirSync(out, { recursive: true });
    let state = {};
    try { state = JSON.parse(fs.readFileSync(statePath, "utf8")); } catch { /* first run */ }
    for (const name of fs.readdirSync(src).sort()) {
      const f = path.join(src, name);
      const lst = fs.lstatSync(f);
      if (lst.isSymbolicLink() || !lst.isFile() || !exts.includes(path.extname(name).toLowerCase())) continue;
      const sig = [lst.size, Math.floor(lst.mtimeMs / 1000)];
      if (JSON.stringify(state[name]) === JSON.stringify(sig) || Date.now() / 1000 - lst.mtimeMs / 1000 < 1) continue;    // done, or still being written
      try {
        let text;
        if (a.recipe === "notes") text = (await ow.recipes.notes(f)).notes;
        else {
          const body = readTextFile(f);
          if (a.recipe === "summarize") text = await ow.recipes.summarize(body, { length: a.length ?? "short" });
          else if (a.recipe === "translate") { if (!a.to) throw new RangeError("translate needs --to LANGUAGE"); text = await ow.recipes.translate(body, a.to); }
          else text = await ow.recipes.rewrite(body);
        }
        const target = path.join(out, `${path.parse(name).name}.${a.recipe}.md`);
        fs.writeFileSync(target, text + "\n", "utf8");
        state[name] = sig;
        fs.writeFileSync(statePath, JSON.stringify(state), "utf8");
        con.p(`${name} -> ${target}`);
      } catch (e) {
        if (e instanceof E.InsufficientCreditError) { con.e("! Out of credit. Add some in the console; watching stops."); return EXIT_ERROR; }
        if (e instanceof Error && !(e instanceof TypeError)) con.e(`! ${name}: ${e instanceof E.OpenwistError ? e.toString() : e.message}`); else throw e;
      }
    }
    if (a.once) return EXIT_OK;
    await sleep(Math.max(1, a.interval ?? 5) * 1000);
  }
}

async function cmdModels(ow, a, pos, con) {
  con.p("Hosted (Exa API):");
  try { for (const m of await ow.models.list()) con.p(`  ${m.id}`); } catch (e) {
    if (e instanceof E.OpenwistError) con.p(`  (not available: ${e.toString()})`); else throw e;
  }
  con.p("Open-weight:");
  for (const m of ow.models.open()) con.p(`  ${m.slug.padEnd(10)} ${m.tagline || (m.summary || "").slice(0, 60)}`);
  return EXIT_OK;
}

async function cmdDatasets(ow, a, pos, con) {
  for (const d of ow.datasets.list()) con.p(`${d.slug.padEnd(8)} ${d.license || ""}  ${d.tagline || ""}`);
  return EXIT_OK;
}

async function cmdDoctor(ow, a, pos, con) {
  let ok = true;
  const line = (good, text) => { ok = ok && good; con.p((good ? "ok   " : "FAIL ") + text); };
  const [maj] = process.versions.node.split(".").map(Number);
  line(maj >= 18, `Node ${process.versions.node} (18 or newer needed)`);
  const key = ow._key;
  line(Boolean(key), `API key ${cfg.mask(key)}` + (key ? "" : "  (set OPENWIST_API_KEY or run: openwist login)"));
  con.p(`     base address ${ow.baseUrl}`);
  if (key) {
    const t0 = Date.now();
    try { const n = (await ow.models.list()).length; line(true, `the API answered in ${Date.now() - t0} ms (${n} models)`); } catch (e) {
      if (e instanceof E.AuthenticationError) line(false, "the API refused the key (mistyped or revoked)");
      else if (e instanceof E.InsufficientCreditError) line(false, "the key works but the organisation has no credit left");
      else if (e instanceof E.OpenwistError) line(false, `could not reach the API: ${e.toString()}`);
      else throw e;
    }
  }
  return ok ? EXIT_OK : EXIT_ERROR;
}

async function readSecret(prompt, stdin) {
  if (!stdin.isTTY) return (await stdin.readLine(prompt)) ?? "";
  return new Promise((resolve) => {
    process.stderr.write(prompt);
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr, terminal: true });
    rl._writeToOutput = () => {};          // do not echo the key
    rl.question("", (a) => { rl.close(); process.stderr.write("\n"); resolve(a); });
  });
}

async function cmdLogin(ow, a, pos, con, stdin) {
  const key = ((await readSecret("Paste your API key (it will not show): ", stdin)) || "").trim();
  if (!/^[A-Za-z0-9_\-.]{16,200}$/.test(key)) throw new RangeError("That does not look like an API key. Create one in the console.");
  con.p(`Saved to ${cfg.writeConfig({ ...cfg.readConfig(), api_key: key })} (readable by you only)`);
  return EXIT_OK;
}

async function cmdLogout(ow, a, pos, con) {
  const c = cfg.readConfig(); delete c.api_key; cfg.writeConfig(c);
  con.p("Forgot the saved key. OPENWIST_API_KEY, if set, still applies.");
  return EXIT_OK;
}

async function cmdConfig(ow, a, pos, con) {
  con.p(`settings file: ${cfg.configPath()}\nsaved key: ${cfg.mask(cfg.readConfig().api_key)}\nenvironment key: ${cfg.mask(process.env.OPENWIST_API_KEY)}`);
  return EXIT_OK;
}

const COMMANDS = { chat: cmdChat, ask: cmdAsk, image: cmdImage, speak: cmdSpeak, transcribe: cmdTranscribe, search: cmdSearch, do: cmdDo,
  batch: cmdBatch, run: cmdRun, watch: cmdWatch, models: cmdModels, datasets: cmdDatasets, doctor: cmdDoctor, login: cmdLogin, logout: cmdLogout, config: cmdConfig };

export function makeClient() {
  const key = process.env.OPENWIST_API_KEY || cfg.readConfig().api_key;
  return new Openwist({ apiKey: key });
}

/** Run the CLI. Returns the exit code. */
export async function main(argv = process.argv.slice(2), { stdin, stdout, stderr, client } = {}) {
  const con = new Console(stdout || process.stdout, stderr || process.stderr);
  const [cmd, ...rest] = argv;
  if (cmd === "--version") { con.p(`openwist ${VERSION}`); return EXIT_OK; }
  if (cmd === "-h" || cmd === "--help") { con.p(helpText(), ""); return EXIT_OK; }
  if (!cmd) { con.p(helpText(), ""); return EXIT_USAGE; }
  if (!Object.hasOwn(COMMANDS, cmd)) { con.e(`openwist: error: argument command: invalid choice: '${cmd}'`); return EXIT_USAGE; }
  let parsed;
  try { parsed = parseCommand(cmd, rest); } catch (e) {
    if (e instanceof UsageError) { con.e(`usage: openwist ${cmd} [options]\nopenwist ${cmd}: error: ${e.message}`); return EXIT_USAGE; }
    throw e;
  }
  if (parsed.help) { con.p(`usage: openwist ${cmd} [options]\n\n${SPECS[cmd].help}\noptions: ${Object.keys(SPECS[cmd].opts).map((k) => "--" + k).join(" ")}`); return EXIT_OK; }
  const input = stdin || streamStdin();
  try {
    const ow = client || makeClient();
    return await COMMANDS[cmd](ow, parsed.values, parsed.positionals, con, input);
  } catch (e) {
    if (e instanceof E.MissingApiKeyError) { con.e("No API key. Run `openwist login`, or set OPENWIST_API_KEY."); return EXIT_ERROR; }
    if (e instanceof E.AuthenticationError) { con.e("The API refused the key (mistyped or revoked). Check OPENWIST_API_KEY or run `openwist login`."); return EXIT_ERROR; }
    if (e instanceof E.InsufficientCreditError) { con.e("You are out of credit. Add some in the console and try again."); return EXIT_ERROR; }
    if (e instanceof E.RateLimitError) { con.e(`Rate limited: ${e.message}` + (e.retryAfter ? ` Try again in ${Math.trunc(e.retryAfter)} s.` : "")); return EXIT_ERROR; }
    if (e?.name === "AbortError") { con.e("Stopped."); return 130; }
    if (e instanceof Error) { con.e(`Error: ${e instanceof E.OpenwistError ? e.toString() : e.message}`); if (process.env.OPENWIST_DEBUG) con.e(e.stack); return EXIT_ERROR; }
    throw e;
  }
}

export async function run() {
  const stdin = streamStdin();
  const code = await main(process.argv.slice(2), { stdin });
  stdin.close();
  process.exitCode = code;
}
