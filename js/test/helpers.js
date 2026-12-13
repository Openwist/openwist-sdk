import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import { Openwist } from "../src/node.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVE = path.resolve(HERE, "../../python/tests/serve.py");

/** Start the live Python test server (scripted chat + the real /v1 media gateway module). */
export async function startServer() {
  const child = spawn("python3", [SERVE], { stdio: ["pipe", "pipe", "inherit"] });
  const info = await new Promise((resolve, reject) => {
    let buf = "";
    child.stdout.on("data", (d) => { buf += d; const i = buf.indexOf("\n"); if (i !== -1) { try { resolve(JSON.parse(buf.slice(0, i))); } catch (e) { reject(e); } } });
    child.on("exit", (c) => reject(new Error("test server exited " + c)));
    setTimeout(() => reject(new Error("test server did not start")), 20000);
  });
  const root = `http://127.0.0.1:${info.port}`;
  const post = async (p, body) => (await fetch(root + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) })).json();
  const get = async (p) => (await fetch(root + p)).json();
  const srv = {
    base: root + "/v1", key: info.key,
    reset: () => post("/control/reset"),
    script: (...steps) => post("/control/script", steps),
    credit: (left) => post("/control/credit", { left }),
    failMedia: (media) => post("/control/fail", { media }),
    requests: () => get("/control/requests"),
    lastChat: async () => { const r = (await get("/control/requests")).filter((x) => x.path === "/chat/completions"); return r[r.length - 1]; },
    media: () => get("/control/media"),
    stop: () => new Promise((resolve) => { child.on("exit", resolve); child.stdin.end(); setTimeout(() => child.kill(), 5000); }),
  };
  /** A client wired to the server. `sleeps` collects the waits (ms) the SDK would have slept. */
  srv.client = (opts = {}) => {
    const sleeps = [];
    const ow = new Openwist({ apiKey: srv.key, baseUrl: srv.base, sleep: async (ms) => { sleeps.push(ms); }, rand: () => 0, ...opts });
    return Object.assign(ow, { sleeps });
  };
  return srv;
}

export function tmpdir(prefix = "ow-") { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }

/** A tiny valid mono 16-bit WAV with `frames` frames. */
export function wavBytes(frames = 100) {
  const data = new Uint8Array(frames * 2).fill(1);
  const out = new Uint8Array(44 + data.length);
  const dv = new DataView(out.buffer);
  const put = (o, s) => { for (let i = 0; i < 4; i++) out[o + i] = s.charCodeAt(i); };
  put(0, "RIFF"); dv.setUint32(4, 36 + data.length, true); put(8, "WAVE"); put(12, "fmt "); dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, 8000, true); dv.setUint32(28, 16000, true);
  dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); put(36, "data"); dv.setUint32(40, data.length, true); out.set(data, 44);
  return out;
}

export const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==", "base64");

/** A local port nothing is listening on (fetch refuses a few well-known ports such as 1). */
export function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer(); s.once("error", reject);
    s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}
