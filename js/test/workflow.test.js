import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as O from "../src/node.js";
import { startServer, tmpdir, wavBytes } from "./helpers.js";

let srv, ow;
before(async () => { srv = await startServer(); });
after(async () => { await srv.stop(); });
beforeEach(async () => { await srv.reset(); ow = srv.client(); });
const nChat = async () => (await srv.requests()).filter((r) => r.path === "/chat/completions").length;
const wf = (steps, workdir, inputs = {}, kw = {}) => ow.workflows.load({ name: "t", inputs, steps }, { workdir, ...kw });
const wfErr = (fn, re) => assert.rejects(Promise.resolve().then(fn), (e) => { assert.ok(e instanceof O.WorkflowError, `${e?.constructor?.name}: ${e?.message}`); if (re) assert.match(e.message, re); return true; });

test("meeting notes end to end", async () => {
  const d = tmpdir(); fs.writeFileSync(path.join(d, "call.wav"), wavBytes());
  const w = wf([{ id: "t", use: "transcribe", file: "{{inputs.audio}}" }, { id: "n", use: "ask", prompt: "Summarise:\n{{t.text}}", system: "Be brief." },
    { id: "w", use: "write", path: "out/notes.md", content: "# Notes\n{{n.text}}" }], d, { audio: { required: true } });
  const res = await w.run({ audio: "call.wav" });
  assert.match(fs.readFileSync(path.join(d, "out", "notes.md"), "utf8"), /^# Notes\necho: Summarise:\nHello from the recording/);
  assert.equal(res.w.path, fs.realpathSync(path.join(d, "out", "notes.md"))); assert.match(res.n.text, /^echo:/);
});
test("fill keeps types for whole placeholders and stringifies embedded ones", () => {
  const scope = { a: { list: [1, 2], s: "x" }, n: 5 };
  assert.deepEqual(O.fill("{{a.list}}", scope), [1, 2]); assert.equal(O.fill("{{ n }}", scope), 5); assert.equal(O.fill("v={{n}} {{a.list}}", scope), "v=5 [1, 2]");
  assert.deepEqual(O.fill({ k: ["{{a.s}}"] }, scope), { k: ["x"] }); assert.throws(() => O.fill("{{nope.x}}", scope), /not available/);
});
test("templates cannot reach the environment, prototypes or code", async () => {
  process.env.SECRET_TOKEN = "hunter2";
  for (const expr of ["{{env.SECRET_TOKEN}}", "{{inputs.__proto__}}", "{{inputs.constructor}}", "{{process.env}}", "{{a.__proto__.x}}"]) {
    await wfErr(() => wf([{ id: "a", use: "set", values: { v: expr } }], tmpdir()).run());
  }
  delete process.env.SECRET_TOKEN;
});
test("validation lists every problem", async () => {
  await wfErr(() => wf([{ use: "shell", cmd: "rm -rf /" }, { id: "a", use: "ask" }, { id: "a", use: "ask", prompt: "x", bogus: 1 }, { id: "inputs", use: "set", values: {} }], tmpdir()),
    /unknown 'use' 'shell'[\s\S]*'prompt' is required[\s\S]*duplicate id[\s\S]*unknown field 'bogus'[\s\S]*'id' must be/);
  for (const bad of [{}, { steps: [] }, { steps: "x" }]) assert.throws(() => ow.workflows.load(bad), O.WorkflowError);
});
test("no step can run programs", () => {
  for (const k of ["shell", "run", "exec", "python", "http", "fetch"]) assert.ok(!(k in O.STEP_FIELDS));
});
test("inputs: required, default, unknown", async () => {
  const w = wf([{ id: "a", use: "set", values: { v: "{{inputs.who}}" } }], tmpdir(), { who: { default: "world" }, req: { required: true } });
  await assert.rejects(w.run(), /'req' is required/); assert.equal((await w.run({ req: 1 })).a.v, "world"); await assert.rejects(w.run({ req: 1, zzz: 2 }), /Unknown input: zzz/);
});
test("files are confined to the working folder (paths, absolute paths, symlinks)", async () => {
  const root = tmpdir(); const outside = path.join(root, "outside.txt"); fs.writeFileSync(outside, "secret");
  const work = path.join(root, "work"); fs.mkdirSync(work);
  for (const step of [{ id: "r", use: "read", path: "../outside.txt" }, { id: "r", use: "read", path: outside },
    { id: "w", use: "write", path: "../pwn.txt", content: "x" }, { id: "w", use: "write", path: path.join(os_tmp(), "pwn.txt"), content: "x" }]) {
    await assert.rejects(wf([step], work).run(), /outside the working folder/);
  }
  fs.symlinkSync(outside, path.join(work, "link"));
  await assert.rejects(wf([{ id: "r", use: "read", path: "link" }], work).run(), /outside/);
  assert.ok(!fs.existsSync(path.join(root, "pwn.txt")));
  assert.equal((await wf([{ id: "r", use: "read", path: outside }], work, {}, { allowOutside: true }).run()).r.text, "secret");
});
function os_tmp() { return path.join(tmpdir(), "elsewhere"); }
test("write never overwrites unless told to", async () => {
  const d = tmpdir(); fs.writeFileSync(path.join(d, "a.txt"), "keep");
  await assert.rejects(wf([{ id: "w", use: "write", path: "a.txt", content: "new" }], d).run(), /already exists/); assert.equal(fs.readFileSync(path.join(d, "a.txt"), "utf8"), "keep");
  await wf([{ id: "w", use: "write", path: "a.txt", content: "+more", append: true }], d).run(); assert.equal(fs.readFileSync(path.join(d, "a.txt"), "utf8"), "keep+more");
  await wf([{ id: "w", use: "write", path: "a.txt", content: "new", overwrite: true }], d).run();
  await wf([{ id: "w", use: "write", path: "a.txt", content: "g" }], d, {}, { overwrite: true }).run(); assert.equal(fs.readFileSync(path.join(d, "a.txt"), "utf8"), "g");
});
test("map over a glob runs every file", async () => {
  const d = tmpdir(); for (const n of "abc") fs.writeFileSync(path.join(d, `${n}.txt`), `text ${n}`); fs.writeFileSync(path.join(d, "skip.md"), "no");
  const w = wf([{ id: "each", use: "map", over: { glob: "*.txt" }, as: "f", steps: [{ id: "r", use: "read", path: "{{f}}" }, { id: "s", use: "summarize", text: "{{r.text}}" },
    { id: "w", use: "write", path: "sum/out.md", content: "{{s.text}}\n", append: true }] }], d);
  const res = await w.run(); assert.equal(res.each.count, 3); assert.equal(res.each.items.length, 3);
  assert.equal((fs.readFileSync(path.join(d, "sum", "out.md"), "utf8").match(/echo:/g) || []).length, 3);
});
test("map over an input list, limits, bad variable names", async () => {
  const d = tmpdir(); const w = wf([{ id: "m", use: "map", over: "{{inputs.names}}", steps: [{ id: "a", use: "ask", prompt: "hi {{item}}" }] }], d, { names: {} });
  const r = await w.run({ names: ["Amina", "Juma"] }); assert.deepEqual(r.m.items.map((i) => i.a.text), ["echo: hi Amina", "echo: hi Juma"]);
  await assert.rejects(w.run({ names: Array(1001).fill("x") }), /at most 1000/);
  await assert.rejects(wf([{ id: "m", use: "map", over: ["x"], as: "bad name", steps: [{ use: "set", values: {} }] }], d).run());
});
test("map nesting depth is limited", () => {
  let inner = { use: "set", values: { a: 1 } }; for (let i = 0; i < 4; i++) inner = { use: "map", over: ["x"], steps: [inner] };
  assert.throws(() => wf([inner], tmpdir()), /too deeply/);
});
test("dry run calls nothing, writes nothing, still checks paths", async () => {
  const d = tmpdir(); const logs = [];
  await wf([{ id: "a", use: "ask", prompt: "x" }, { id: "w", use: "write", path: "o.txt", content: "{{a.text}}" }], d, {}, { log: (s) => logs.push(s) }).run({}, { dryRun: true });
  assert.equal(await nChat(), 0); assert.ok(!fs.existsSync(path.join(d, "o.txt"))); assert.deepEqual(logs, ["would run a (ask)", "would run w (write)"]);
  await assert.rejects(wf([{ id: "w", use: "write", path: "../x", content: "c" }], d).run({}, { dryRun: true }), /outside/);
});
test("a failing step names itself and keeps the status", async () => {
  await srv.script(["status", 402, "insufficient_credit", "No credit left."]);
  await assert.rejects(wf([{ id: "q", use: "ask", prompt: "x" }], tmpdir()).run(), (e) => e instanceof O.WorkflowError && /q \(ask\) failed/.test(e.message) && e.status === 402);
});
test("search, image, speech, extract and classify steps", async () => {
  const d = tmpdir();
  const res = await wf([{ id: "s", use: "search", query: "kenya", max_results: 2 }, { id: "i", use: "image", prompt: "a lion", dir: "pics" },
    { id: "v", use: "speech", text: "Habari", path: "talk.wav", voice: "diana", lang: "sw" }], d).run();
  assert.equal(res.s.results.length, 2); assert.ok(fs.existsSync(path.join(d, "pics", "a-lion.png"))); assert.equal(fs.readFileSync(path.join(d, "talk.wav")).subarray(0, 4).toString(), "RIFF");
  await srv.script(["ok", '{"x": 1}']); assert.equal((await wf([{ id: "e", use: "extract", text: "t", fields: { x: "number" } }], d).run()).e.data.x, 1);
  await srv.script(["ok", "b"]); assert.equal((await wf([{ id: "c", use: "classify", text: "t", labels: ["a", "b"] }], d).run()).c.label, "b");
});
test("load from a file uses its folder; bad JSON is reported", async () => {
  const d = tmpdir(); const p = path.join(d, "flow.json"); fs.writeFileSync(p, JSON.stringify({ steps: [{ id: "w", use: "write", path: "made.txt", content: "hi" }] }));
  await ow.workflows.run(p); assert.equal(fs.readFileSync(path.join(d, "made.txt"), "utf8"), "hi");
  fs.writeFileSync(p, "{oops"); assert.throws(() => ow.workflows.load(p), /not valid JSON/);
});
