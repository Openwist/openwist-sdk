import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import * as O from "../src/node.js";
import { main, stringStdin } from "../src/cli.js";
import { startServer, tmpdir, wavBytes } from "./helpers.js";

let srv, ow; const home = process.cwd();
before(async () => { srv = await startServer(); });
after(async () => { process.chdir(home); await srv.stop(); });
beforeEach(async () => { process.chdir(home); await srv.reset(); ow = srv.client(); });

const sink = () => { let s = ""; return { write: (x) => { s += x; return true; }, get text() { return s; } }; };
async function run(argv, { stdin, client = ow } = {}) {
  const out = sink(), err = sink();
  const code = await main(argv, { stdin: stdin ?? stringStdin("", { tty: true }), stdout: out, stderr: err, client });
  return [code, out.text, err.text];
}
const pipe = (t) => stringStdin(t);
const chats = async () => (await srv.requests()).filter((r) => r.path === "/chat/completions");
const lastMsgs = async () => (await chats()).at(-1).body.messages;
const lastUser = async () => (await lastMsgs()).at(-1).content;

test("ask streams, reads the pipe, passes flags", async () => {
  assert.deepEqual((await run(["ask", "hello", "there"])).slice(0, 2), [0, "echo: hello there\n"]);
  assert.equal((await run(["ask", "review this", "-"], { stdin: pipe("diff body") }))[1], "echo: review this\n\ndiff body\n");
  assert.equal((await run(["ask"], { stdin: pipe("only the pipe") }))[1], "echo: only the pipe\n");
  const never = { isTTY: false, async readAll() { throw new Error("stdin was read"); }, async readLine() { throw new Error("stdin was read"); }, close() {} };
  assert.deepEqual((await run(["ask", "no pipe wanted"], { stdin: never })).slice(0, 2), [0, "echo: no pipe wanted\n"]); // a question never waits on stdin
  assert.equal((await run(["ask", "--no-stream", "-m", "swift", "-s", "terse", "x"]))[1], "echo: x\n");
  const b = (await chats()).at(-1).body; assert.equal(b.model, "exa-swift"); assert.deepEqual(b.messages[0], { role: "system", content: "terse" });
  const [code, , err] = await run(["ask"]); assert.equal(code, 1); assert.match(err, /Give a question/);
});
test("ask --json and --web", async () => {
  const j = JSON.parse((await run(["ask", "--json", "--web", "q"]))[1]);
  assert.match(j.text, /^echo:/); assert.equal(j.sources[0].url, "https://example.org/1"); assert.equal(j.usage.total_tokens ?? j.usage.totalTokens, 15);
  await run(["ask", "--web", "q2"]); assert.match(await lastUser(), /<search_results>/);
});
test("errors become messages and exit codes, never stack traces", async () => {
  await srv.credit(false); let [code, , err] = await run(["ask", "x"]); assert.equal(code, 1); assert.match(err, /out of credit/); assert.doesNotMatch(err, /at .*\.js:\d+/);
  await srv.credit(true); await srv.script(["status", 429, "rate_limit_tokens", "Per-minute token limit reached.", { "Retry-After": "5" }]);
  [code, , err] = await run(["ask", "x"], { client: srv.client({ maxRetries: 0 }) }); assert.equal(code, 1); assert.match(err, /Try again in 5 s/);
  [code, , err] = await run(["ask", "x"], { client: srv.client({ apiKey: "exa_sk_nope000000000000" }) }); assert.equal(code, 1); assert.match(err, /refused the key/);
  assert.equal((await run([]))[0], 2); assert.equal((await run(["frobnicate"]))[0], 2); assert.equal((await run(["ask", "--nope"]))[0], 2);
});
test("a missing key points to login", async () => {
  const saved = { ...process.env }; delete process.env.OPENWIST_API_KEY; process.env.OPENWIST_CONFIG_DIR = tmpdir(); process.env.OPENWIST_BASE_URL = srv.base;
  try { const out = sink(), err = sink(); assert.equal(await main(["ask", "x"], { stdin: stringStdin("", { tty: true }), stdout: out, stderr: err }), 1); assert.match(err.text, /openwist login/); }
  finally { process.env = saved; }
});
test("chat session commands", async () => {
  process.chdir(tmpdir());
  const script = ["hello", "/model apex", "/web on", "/search nairobi", "what now?", "/web off", '"""', "line one", "line two", '"""', "/undo", "/retry", "/speak", "/image a lion",
    "/save mychat.json", "/usage", "//not a command", "/bogus", "/clear", "/exit"].join("\n") + "\n";
  const [code, out, err] = await run(["chat", "-s", "Be brief.", "--save", "auto.json"], { stdin: pipe(script) });
  assert.equal(code, 0);
  for (const re of [/exa> echo: hello/, /model: exa-apex/, /web search: on/, /\[1\] Result for nairobi/, /saved openwist-audio/, /saved openwist-images/]) assert.match(out, re);
  assert.match(err, /Sources: \[1\] https:\/\/example\.org\/1/); assert.match(err, /Unknown command \/bogus/);
  assert.ok(fs.existsSync("mychat.json") && fs.existsSync("auto.json") && fs.readdirSync("openwist-images").some((f) => f.endsWith(".png")));
  const sent = (await chats()).map((r) => r.body.messages.at(-1).content);
  assert.ok(sent.includes("line one\nline two")); assert.ok(sent.includes("/not a command")); assert.ok(!sent.includes("/bogus"));
  assert.equal((await chats())[1].body.model, "exa-apex");
});
test("chat survives errors and loads a saved chat", async () => {
  const d = tmpdir(); const c = ow.conversation(); await c.say("remember 7"); await c.save(path.join(d, "s.json")); await srv.reset();
  await srv.script(["status", 400, "invalid_request", "nope"]);
  const [code, out, err] = await run(["chat", "--load", path.join(d, "s.json")], { stdin: pipe("fails\nworks\n") });
  assert.equal(code, 0); assert.match(err, /! nope/); assert.match(out, /exa> echo: works/);
  const m = await lastMsgs(); assert.equal(m[0].content, "remember 7"); assert.equal(m.at(-1).content, "works"); assert.equal(m.length, 3);
});
test("chat out of credit is friendly", async () => {
  await srv.credit(false); const [code, , err] = await run(["chat"], { stdin: pipe("hi\n/exit\n") }); assert.equal(code, 0); assert.match(err, /out of credit/);
});
test("image, speak, transcribe, search", async () => {
  process.chdir(tmpdir());
  let [code, out] = await run(["image", "a", "red", "door", "--style", "logo", "-n", "2", "--out", "pics"]); assert.equal(code, 0); assert.equal(out.trim().split(/\s+/).length, 2); assert.ok(fs.statSync("pics").isDirectory());
  [code, out] = await run(["speak", "Habari", "yako", "--voice", "diana", "-o", "hi.wav"]); assert.equal(out.trim(), "hi.wav"); assert.equal(fs.readFileSync("hi.wav").subarray(0, 4).toString(), "RIFF");
  fs.writeFileSync("t.txt", "read this aloud"); await run(["speak", "-f", "t.txt"]); assert.equal((await srv.media()).tts.at(-1)[0], "read this aloud");
  fs.writeFileSync("a.wav", wavBytes()); fs.writeFileSync("b.wav", wavBytes());
  assert.match((await run(["transcribe", "a.wav"]))[1], /^Hello from the recording/);
  await run(["transcribe", "a.wav", "b.wav", "--out", "txt"]); assert.equal(fs.readdirSync("txt").filter((f) => f.endsWith(".txt")).length, 2);
  let err; [code, , err] = await run(["transcribe", "a.wav", "missing.wav"]); assert.equal(code, 3); assert.match(err, /missing\.wav/);
  out = (await run(["search", "kenya", "tea", "--max", "2"]))[1]; assert.match(out, /\[1\] Result for kenya tea/); assert.match(out, /https:\/\/example\.org\/2/);
  assert.equal(JSON.parse((await run(["search", "x", "--json"]))[1]).results[0].title, "Result for x");
});
test("do summarize, translate, extract, classify", async () => {
  const d = tmpdir(); const doc = path.join(d, "doc.txt"); fs.writeFileSync(doc, "Rain fell in Nairobi.");
  let [code, out, err] = await run(["do", "summarize", doc, "--length", "long", "--bullets"]); assert.equal(code, 0); assert.match(out, /^echo:/);
  [code, , err] = await run(["do", "translate", doc]); assert.equal(code, 1); assert.match(err, /--to/);
  const sw = path.join(d, "sw.txt");
  [code] = await run(["do", "translate", "-", "--to", "Swahili", "-o", sw], { stdin: pipe("Hello") }); assert.equal(code, 0); assert.match(fs.readFileSync(sw, "utf8"), /^echo:/);
  [code, , err] = await run(["do", "translate", "-", "--to", "French", "-o", sw], { stdin: pipe("Hello") }); assert.equal(code, 1); assert.match(err, /already exists/);
  [code] = await run(["do", "translate", "-", "--to", "French", "-o", sw, "--force"], { stdin: pipe("Hello") }); assert.equal(code, 0);
  await srv.script(["ok", '{"city": "Nairobi", "n": 3}']); out = (await run(["do", "extract", doc, "--field", "city=where", "--field", "n"]))[1]; assert.deepEqual(JSON.parse(out), { city: "Nairobi", n: 3 });
  await srv.script(["ok", "urgent"]); assert.equal((await run(["do", "classify", doc, "--label", "urgent", "--label", "later"]))[1].trim(), "urgent");
  assert.equal((await run(["do", "classify", doc, "--label", "one"]))[0], 1);
  [code, , err] = await run(["do", "summarize", path.join(d, "nofile.txt")]); assert.equal(code, 1); assert.match(err, /Error/);
});
test("do commit, review, changelog use git without a shell", async () => {
  const d = tmpdir(); process.chdir(d);
  const g = (...a) => { const r = spawnSync("git", a, { cwd: d, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  g("init", "-q"); g("config", "user.email", "t@t.t"); g("config", "user.name", "t");
  fs.writeFileSync("f.txt", "one\n"); g("add", "f.txt"); g("commit", "-qm", "feat: first"); g("tag", "v1");
  fs.writeFileSync("f.txt", "two\n"); g("commit", "-qam", "fix: second");
  let [code, , err] = await run(["do", "commit"]); assert.equal(code, 1); assert.match(err, /empty/);
  fs.writeFileSync("f.txt", "three\n"); g("add", "f.txt");
  await srv.script(["ok", "feat: three"]); let out; [code, out] = await run(["do", "commit"]); assert.equal(out.trim(), "feat: three"); assert.match(await lastUser(), /\+three/);
  await srv.script(["ok", "feat: applied"]); assert.equal((await run(["do", "commit", "--apply"]))[0], 0); assert.equal(g("log", "-1", "--pretty=%s").trim(), "feat: applied");
  await run(["do", "changelog", "--since", "v1", "--version-name", "1.1"]); const u = await lastUser(); assert.match(u, /fix: second/); assert.doesNotMatch(u, /feat: first/);
  for (const evil of ["--output=/tmp/x", "v1; rm -rf /", "$(id)", "-p"]) { [code, , err] = await run(["do", "changelog", `--since=${evil}`]); assert.equal(code, 1); assert.match(err, /must be a tag or commit/); }
  fs.writeFileSync("f.txt", "dirty\n"); [code] = await run(["do", "review"]); assert.equal(code, 0); assert.match(await lastUser(), /\+dirty/);
});
test("do notes", async () => {
  const f = path.join(tmpdir(), "m.wav"); fs.writeFileSync(f, wavBytes()); const [code, out] = await run(["do", "notes", f]); assert.equal(code, 0); assert.match(out, /^echo:/); assert.equal((await run(["do", "notes"]))[0], 1);
});
test("batch command: resume after running out of credit, formats", async () => {
  const d = tmpdir(); const inp = path.join(d, "in.txt"), out = path.join(d, "o.jsonl"); fs.writeFileSync(inp, "a\nb\nc\n");
  await srv.script(["ok", "A"], ["status", 402, "insufficient_credit", "none"]);
  let [code, o, err] = await run(["batch", "--in", inp, "--out", out, "-c", "1", "-p", "Do {input}"]);
  assert.equal(code, 3); assert.match(err, /Stopped early: out of credit/); assert.match(err, /continue/); assert.ok(fs.existsSync(out + ".progress.jsonl"));
  await srv.reset(); [code, o] = await run(["batch", "--in", inp, "--out", out, "-c", "1", "-p", "Do {input}"]);
  assert.equal(code, 0); assert.match(o, /3 done, 0 failed/); assert.equal((await chats()).length, 2); assert.ok(!fs.existsSync(out + ".progress.jsonl"));
  assert.deepEqual(fs.readFileSync(out, "utf8").trim().split("\n").map((l) => JSON.parse(l).output), ["A", "echo: Do b", "echo: Do c"]);
  fs.writeFileSync(path.join(d, "in.csv"), "name\nAmina\n"); await run(["batch", "--in", path.join(d, "in.csv"), "--out", path.join(d, "o.csv"), "-p", "Hi {name}"]);
  assert.match(fs.readFileSync(path.join(d, "o.csv"), "utf8"), /echo: Hi Amina/);
  await run(["batch", "--in", inp, "--out", path.join(d, "o.txt"), "--fresh"]); assert.deepEqual(fs.readFileSync(path.join(d, "o.txt"), "utf8").split(/\s+/).filter(Boolean), ["echo:", "a", "echo:", "b", "echo:", "c"]);
});
test("run workflow command", async () => {
  const d = tmpdir(); const p = path.join(d, "f.json");
  fs.writeFileSync(p, JSON.stringify({ inputs: { who: { default: "Amina" } }, steps: [{ id: "a", use: "ask", prompt: "hi {{inputs.who}}" }, { id: "w", use: "write", path: "r.txt", content: "{{a.text}}" }] }));
  let [code, out, err] = await run(["run", p, "-i", "who=Juma"]); assert.equal(code, 0); assert.equal(fs.readFileSync(path.join(d, "r.txt"), "utf8"), "echo: hi Juma");
  [code, , err] = await run(["run", p]); assert.equal(code, 1); assert.match(err, /already exists/);
  assert.equal((await run(["run", p, "--overwrite"]))[0], 0);
  const n = (await chats()).length; [code, out, err] = await run(["run", p, "--dry-run"]); assert.match(out, /Dry run/); assert.equal((await chats()).length, n); assert.match(err, /would run a \(ask\)/);
  assert.equal((await run(["run", p, "-i", "novalue"]))[0], 1);
});
test("watch processes new files once, skips links and unchanged files", async () => {
  const d = tmpdir(); const src = path.join(d, "in"), out = path.join(d, "out"); fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, "a.txt"), "first"); fs.writeFileSync(path.join(src, "b.bin"), Buffer.from([0])); fs.utimesSync(path.join(src, "a.txt"), 1, 1);
  fs.symlinkSync(path.join(src, "a.txt"), path.join(src, "link.txt"));
  const w = ["watch", src, "--recipe", "summarize", "--out", out, "--once"];
  let [code, o] = await run(w); assert.equal(code, 0); assert.match(o, /a\.txt ->/); assert.doesNotMatch(o, /link\.txt/); assert.match(fs.readFileSync(path.join(out, "a.summarize.md"), "utf8"), /^echo:/);
  const n = (await chats()).length; await run(w); assert.equal((await chats()).length, n);
  fs.writeFileSync(path.join(src, "a.txt"), "edited!"); fs.utimesSync(path.join(src, "a.txt"), 5, 5); await run(w); assert.equal((await chats()).length, n + 1);
  fs.writeFileSync(path.join(src, "c.mp3"), wavBytes()); fs.utimesSync(path.join(src, "c.mp3"), 1, 1);
  [code, o] = await run(["watch", src, "--recipe", "notes", "--out", out, "--once"]); assert.match(o, /c\.mp3 ->/); assert.ok(fs.existsSync(path.join(out, "c.notes.md")));
  assert.equal((await run(["watch", path.join(d, "nope"), "--recipe", "summarize", "--out", out, "--once"]))[0], 1);
});
test("models, datasets, doctor, config", async () => {
  let [, out] = await run(["models"]); for (const w of ["exa-sage", "chelone", "aletheia"]) assert.ok(out.includes(w));
  [, out] = await run(["datasets"]); assert.ok(out.includes("theo") && out.includes("CC BY 4.0"));
  let code; [code, out] = await run(["doctor"]); assert.equal(code, 0); assert.match(out, /3 models/); assert.ok(!out.includes(srv.key)); assert.ok(out.includes("…cdef"));
  [code, out] = await run(["doctor"], { client: srv.client({ apiKey: "exa_sk_bad_bad_bad_bad_1" }) }); assert.equal(code, 1); assert.match(out, /refused the key/);
  const saved = { ...process.env }; process.env.OPENWIST_CONFIG_DIR = path.join(tmpdir(), "cfg"); delete process.env.OPENWIST_API_KEY;
  try { [, out] = await run(["config"]); assert.match(out, /saved key: not set/); } finally { process.env = saved; }
});
test("login and logout keep the key private", async () => {
  const saved = { ...process.env }; const cfgDir = path.join(tmpdir(), "cfg"); process.env.OPENWIST_CONFIG_DIR = cfgDir;
  try {
    let [code, out] = await run(["login"], { stdin: pipe(srv.key + "\n") }); const p = path.join(cfgDir, "config.json");
    assert.equal(code, 0); assert.equal(JSON.parse(fs.readFileSync(p, "utf8")).api_key, srv.key); assert.ok(!out.includes(srv.key));
    if (process.platform !== "win32") assert.equal(fs.statSync(p).mode & 0o777, 0o600);
    let err; [code, , err] = await run(["login"], { stdin: pipe("short\n") }); assert.equal(code, 1); assert.match(err, /does not look like/);
    delete process.env.OPENWIST_API_KEY; [, out] = await run(["config"]); assert.ok(!out.includes(srv.key)); assert.ok(out.includes("…cdef"));
    await run(["logout"]); assert.ok(!("api_key" in JSON.parse(fs.readFileSync(p, "utf8"))));
  } finally { process.env = saved; }
});
test("the stored key is used by the default client", async () => {
  const saved = { ...process.env }; const d = tmpdir(); delete process.env.OPENWIST_API_KEY; process.env.OPENWIST_CONFIG_DIR = d; process.env.OPENWIST_BASE_URL = srv.base;
  fs.writeFileSync(path.join(d, "config.json"), JSON.stringify({ api_key: srv.key }));
  try { const out = sink(); assert.equal(await main(["ask", "hi"], { stdin: stringStdin("", { tty: true }), stdout: out, stderr: sink() }), 0); assert.equal(out.text, "echo: hi\n");
    const v = sink(); assert.equal(await main(["--version"], { stdout: v, stderr: sink() }), 0); assert.match(v.text, /^openwist 0\.2\.0/); }
  finally { process.env = saved; }
});
