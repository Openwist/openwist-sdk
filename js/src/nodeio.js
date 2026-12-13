/** File access for the Node entry point. Nothing here is imported by the browser-safe core. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as E from "./errors.js";

export const nodeIO = {
  exists: (p) => fs.existsSync(p),
  isDir: (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } },
  size: (p) => fs.statSync(p).size,
  readBytes: (p) => new Uint8Array(fs.readFileSync(p)),
  readText: (p) => fs.readFileSync(p, "utf8").replace(/^﻿/, ""),
  mkdirp: (p) => { fs.mkdirSync(p, { recursive: true }); return p; },

  writeBytes(p, bytes, { existOk = true } = {}) {
    fs.mkdirSync(path.dirname(path.resolve(p)), { recursive: true });
    fs.writeFileSync(p, bytes, { flag: existOk ? "w" : "wx" });
    return p;
  },

  writeText(p, text) {
    fs.mkdirSync(path.dirname(path.resolve(p)), { recursive: true });
    fs.writeFileSync(p, text, "utf8");
    return p;
  },

  uniquePath(dir, stem, ext) {
    fs.mkdirSync(dir, { recursive: true });
    stem = String(stem).replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-._]+|[-._]+$/g, "").slice(0, 48) || "file";
    let p = path.join(dir, stem + ext), n = 1;
    while (fs.existsSync(p)) { n++; p = path.join(dir, `${stem}-${n}${ext}`); }
    return p;
  },

  /** Append-only writer: created readable by you only, each line flushed to disk. */
  openAppend(p) {
    fs.mkdirSync(path.dirname(path.resolve(p)), { recursive: true });
    const fd = fs.openSync(p, "a", 0o600);
    return {
      write(line) { fs.writeSync(fd, line); fs.fsyncSync(fd); },
      close() { fs.closeSync(fd); },
    };
  },

  /** Atomic write of JSON to a file only you can read (chats and keys can be private). */
  saveJsonPrivate(p, obj) {
    p = String(p);
    fs.mkdirSync(path.dirname(path.resolve(p)), { recursive: true });
    const tmp = p + ".tmp";
    const fd = fs.openSync(tmp, "w", 0o600);
    try { fs.writeSync(fd, JSON.stringify(obj, null, 1)); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, p);
    return p;
  },
};

/** Read a UTF-8 text file (up to `limit` bytes). */
export function readTextFile(src, limit = 5_000_000) {
  const st = fs.statSync(src);
  if (st.size > limit) throw new E.RequestTooLargeError(`${path.basename(src)} is larger than ${Math.floor(limit / 1_000_000)} MB`);
  const data = fs.readFileSync(src);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(data).replace(/^﻿/, ""); } catch {
    throw new RangeError(`${path.basename(src)} is not a UTF-8 text file`);
  }
}

/** Minimal RFC 4180 reader: quotes, doubled quotes, newlines inside quotes. Returns rows of strings. */
export function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c;
    } else if (c === '"' && cell === "") q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = ""; rows.push(row); row = [];
    } else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => !(r.length === 1 && r[0] === ""));
}

/** Read items from .txt (one per line), .jsonl, .json (a list) or .csv (rows become objects). */
export function loadItems(file, { column } = {}) {
  const text = nodeIO.readText(file);
  const ext = path.extname(file).toLowerCase();
  if (ext === ".csv") {
    const [head = [], ...body] = parseCsv(text);
    const rows = body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
    if (!column) return rows;
    return rows.map((r) => { if (!Object.prototype.hasOwnProperty.call(r, column)) throw new RangeError(`The CSV has no column '${column}'`); return r[column]; });
  }
  if (ext === ".json") {
    const data = JSON.parse(text);
    if (!Array.isArray(data)) throw new RangeError("A .json input file must hold a list");
    return data;
  }
  if (ext === ".jsonl") return text.split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l));
  return text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

export const homedir = os.homedir;
