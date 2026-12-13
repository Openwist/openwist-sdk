/** Images, speech and transcription results and helpers (browser-safe: bytes are Uint8Array). */
import { concatBytes, fromBase64 } from "./util.js";
import * as E from "./errors.js";

const EXT = {
  "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif", "audio/wav": ".wav",
  "audio/x-wav": ".wav", "audio/wave": ".wav", "audio/mpeg": ".mp3", "audio/mp3": ".mp3", "audio/ogg": ".ogg",
  "audio/flac": ".flac", "audio/webm": ".webm",
};

export const extFor = (mime, dflt = ".bin") => EXT[(mime || "").split(";")[0].trim().toLowerCase()] || dflt;

export function needIO(io, what) {
  if (!io) throw new E.OpenwistError(`${what} needs file access. Import from "@openwist/sdk/node" (Node, Bun, Deno) instead of "@openwist/sdk".`);
  return io;
}

export class Image {
  constructor(b64Json, mimeType = "image/png", prompt = "", io = null) {
    this.b64Json = b64Json; this.mimeType = mimeType; this.prompt = prompt; this._io = io;
  }

  get bytes() { return fromBase64(this.b64Json); }

  blob() { return new Blob([this.bytes], { type: this.mimeType }); }

  /** Write the image (Node entry point). If `path` is a folder the file gets a unique name there. */
  async save(path, { existOk = true } = {}) {
    const io = needIO(this._io, "Saving an image");
    let p = path;
    if (io.isDir(p) || /[\\/]$/.test(p)) p = io.uniquePath(p, this.prompt.slice(0, 40) || "image", extFor(this.mimeType, ".png"));
    return io.writeBytes(p, this.bytes, { existOk });
  }
}

export class ImageSet extends Array {
  static get [Symbol.species]() { return Array; }

  async save(directory = ".") {
    const io = needIO(this[0]?._io ?? this._io, "Saving images");
    io.mkdirp(directory);
    const out = [];
    for (const im of this) out.push(await im.save(directory));
    return out;
  }
}

export class Speech {
  constructor(audio, mimeType = "audio/wav", voice = "", io = null) {
    this.audio = audio; this.mimeType = mimeType; this.voice = voice; this._io = io;
  }

  get length() { return this.audio.length; }

  blob() { return new Blob([this.audio], { type: this.mimeType }); }

  async save(path) {
    const io = needIO(this._io, "Saving speech");
    let p = path;
    if (io.isDir(p) || /[\\/]$/.test(p)) p = io.uniquePath(p, "speech", extFor(this.mimeType, ".wav"));
    return io.writeBytes(p, this.audio, { existOk: true });
  }
}

export class Transcription {
  constructor(data) { Object.assign(this, data); }
  toString() { return this.text ?? ""; }
}

/** Split on paragraph, then sentence, then word boundaries so no piece exceeds `limit` characters. */
export function splitText(text, limit) {
  text = text.trim();
  if (text.length <= limit) return text ? [text] : [];
  const out = [];
  let buf = "";
  for (let piece of text.split(/(?<=[.!?。])\s+|\n{2,}/)) {
    if (piece === undefined) continue;
    while (piece.length > limit) {
      let cut = piece.lastIndexOf(" ", limit - 1);
      cut = cut > Math.floor(limit / 2) ? cut : limit;
      if (buf) { out.push(buf); buf = ""; }
      out.push(piece.slice(0, cut).trim());
      piece = piece.slice(cut).trim();
    }
    if (buf && buf.length + 1 + piece.length > limit) { out.push(buf); buf = piece; }
    else buf = buf ? (buf + " " + piece).trim() : piece;
  }
  if (buf) out.push(buf);
  return out.filter(Boolean);
}

function parseWav(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o) => String.fromCharCode(...bytes.subarray(o, o + 4));
  if (bytes.length < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new E.OpenwistError("The service returned audio that is not a WAV file.");
  let off = 12, fmt = null, data = null;
  while (off + 8 <= bytes.length) {
    const id = tag(off), size = dv.getUint32(off + 4, true), start = off + 8;
    if (id === "fmt ") fmt = bytes.subarray(start, start + size);
    else if (id === "data") { data = bytes.subarray(start, Math.min(start + size, bytes.length)); break; }
    off = start + size + (size % 2);
  }
  if (!fmt || !data) throw new E.OpenwistError("The service returned a WAV file with no audio.");
  return { fmt, data };
}

/** Concatenate clips. WAV clips are merged into one valid WAV; others are appended. */
export function joinAudio(parts, mime) {
  if (parts.length === 1) return parts[0];
  if (/wav|wave/.test(mime)) {
    const clips = parts.map(parseWav);
    const data = concatBytes(clips.map((c) => c.data));
    const fmt = clips[0].fmt;
    const out = new Uint8Array(12 + 8 + fmt.length + (fmt.length % 2) + 8 + data.length);
    const dv = new DataView(out.buffer);
    const put = (o, s) => { for (let i = 0; i < 4; i++) out[o + i] = s.charCodeAt(i); };
    put(0, "RIFF"); dv.setUint32(4, out.length - 8, true); put(8, "WAVE");
    put(12, "fmt "); dv.setUint32(16, fmt.length, true); out.set(fmt, 20);
    const d = 20 + fmt.length + (fmt.length % 2);
    put(d, "data"); dv.setUint32(d + 4, data.length, true); out.set(data, d + 8);
    return out;
  }
  return concatBytes(parts);
}

/** Frame count and format of a WAV (used by tests and callers who want to check a clip). */
export function wavInfo(bytes) {
  const { fmt, data } = parseWav(bytes);
  const dv = new DataView(fmt.buffer, fmt.byteOffset, fmt.byteLength);
  const channels = dv.getUint16(2, true), bits = dv.getUint16(14, true);
  return { channels, sampleRate: dv.getUint32(4, true), bitsPerSample: bits, frames: data.length / (channels * (bits / 8)) };
}
