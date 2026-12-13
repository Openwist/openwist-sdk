"""Images, speech and transcription result types and helpers."""
from __future__ import annotations

import base64
import io
import os
import re
import uuid
import wave
from pathlib import Path
from typing import Iterator, List, Optional, Union

from ._obj import Obj

_EXT = {"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif",
        "audio/wav": ".wav", "audio/x-wav": ".wav", "audio/wave": ".wav", "audio/mpeg": ".mp3",
        "audio/mp3": ".mp3", "audio/ogg": ".ogg", "audio/flac": ".flac", "audio/webm": ".webm"}


def ext_for(mime: str, default: str = ".bin") -> str:
    return _EXT.get((mime or "").split(";")[0].strip().lower(), default)


def unique_path(directory: Union[str, Path], stem: str, ext: str) -> Path:
    d = Path(directory)
    d.mkdir(parents=True, exist_ok=True)
    stem = re.sub(r"[^A-Za-z0-9._-]+", "-", stem).strip("-._")[:48] or "file"
    p, n = d / (stem + ext), 1
    while p.exists():
        n += 1
        p = d / f"{stem}-{n}{ext}"
    return p


def write_bytes(path: Union[str, Path], data: bytes, *, exist_ok: bool = True) -> Path:
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    with open(p, "wb" if exist_ok else "xb") as f:
        f.write(data)
    return p


class Image:
    def __init__(self, b64_json: str, mime_type: str = "image/png", prompt: str = ""):
        self.b64_json, self.mime_type, self.prompt = b64_json, mime_type, prompt

    @property
    def bytes(self) -> bytes:
        return base64.b64decode(self.b64_json)

    def save(self, path: Union[str, Path], *, exist_ok: bool = True) -> Path:
        """Write the image.  If `path` is a directory the file gets a unique name there."""
        p = Path(path)
        if p.is_dir() or str(path).endswith(("/", os.sep)):
            p = unique_path(p, self.prompt[:40] or "image", ext_for(self.mime_type, ".png"))
        return write_bytes(p, self.bytes, exist_ok=exist_ok)

    def __repr__(self) -> str:
        return f"Image({self.mime_type}, {len(self.b64_json) * 3 // 4} bytes)"


class ImageSet(list):
    """The images of one generate() call."""
    def save(self, directory: Union[str, Path] = ".") -> List[Path]:
        d = Path(directory)
        d.mkdir(parents=True, exist_ok=True)
        return [im.save(d) for im in self]


class Speech:
    def __init__(self, audio: bytes, mime_type: str = "audio/wav", voice: str = ""):
        self.audio, self.mime_type, self.voice = audio, mime_type, voice

    def save(self, path: Union[str, Path]) -> Path:
        p = Path(path)
        if p.is_dir():
            p = unique_path(p, "speech", ext_for(self.mime_type, ".wav"))
        return write_bytes(p, self.audio)

    def __len__(self) -> int:
        return len(self.audio)

    def __repr__(self) -> str:
        return f"Speech({self.mime_type}, {len(self.audio)} bytes)"


class Transcription(Obj):
    """`.text` holds the transcript; str(t) is the transcript too."""
    def __str__(self) -> str:
        return self.get("text", "")


def split_text(text: str, limit: int) -> List[str]:
    """Split on paragraph then sentence then word boundaries so no piece exceeds `limit`."""
    text = text.strip()
    if len(text) <= limit:
        return [text] if text else []
    out: List[str] = []
    buf = ""
    pieces = re.split(r"(?<=[.!?。])\s+|\n{2,}", text)
    for piece in pieces:
        while len(piece) > limit:                 # a single run-on sentence
            cut = piece.rfind(" ", 0, limit)
            cut = cut if cut > limit // 2 else limit
            if buf:
                out.append(buf); buf = ""
            out.append(piece[:cut].strip()); piece = piece[cut:].strip()
        if buf and len(buf) + 1 + len(piece) > limit:
            out.append(buf); buf = piece
        else:
            buf = (buf + " " + piece).strip() if buf else piece
    if buf:
        out.append(buf)
    return [p for p in out if p]


def join_audio(parts: List[bytes], mime: str) -> bytes:
    """Concatenate clips.  WAV clips are merged into one valid WAV; others are appended."""
    if len(parts) == 1:
        return parts[0]
    if "wav" in mime or "wave" in mime:
        out = io.BytesIO()
        w = None
        for p in parts:
            with wave.open(io.BytesIO(p), "rb") as r:
                if w is None:
                    w = wave.open(out, "wb")
                    w.setparams(r.getparams())
                w.writeframes(r.readframes(r.getnframes()))
        if w:
            w.close()
        return out.getvalue()
    return b"".join(parts)


def multipart(fields: dict, file_field: str, filename: str, data: bytes, content_type: str = "application/octet-stream"):
    boundary = "openwist-" + uuid.uuid4().hex
    safe = re.sub(r'[^A-Za-z0-9._-]', "_", filename)
    out = bytearray()
    for k, v in fields.items():
        out += f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode()
    out += (f'--{boundary}\r\nContent-Disposition: form-data; name="{file_field}"; filename="{safe}"\r\n'
            f'Content-Type: {content_type}\r\n\r\n').encode() + data + f"\r\n--{boundary}--\r\n".encode()
    return bytes(out), f"multipart/form-data; boundary={boundary}"
