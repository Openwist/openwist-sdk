"""A chat that remembers, trims itself to the API limits, and saves to disk."""
from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Iterator, List, Optional, Union

from . import _errors as E
from .client import MAX_CHARS, MAX_MESSAGES, grounded_prompt, model_name

FILE_VERSION = 1


def _chars(m: dict) -> int:
    c = m.get("content", "")
    return len(c) if isinstance(c, str) else sum(len(p.get("text", "")) for p in c if isinstance(p, dict))


class Conversation:
    def __init__(self, client, *, system: Optional[str] = None, model: Optional[str] = None, web: bool = False,
                 max_chars: int = MAX_CHARS - 60_000, max_messages: int = MAX_MESSAGES - 2):
        self.client, self.system, self.model, self.web = client, system, model_name(model), web
        self.max_chars, self.max_messages = max_chars, max_messages
        self.history: List[dict] = []
        self.trimmed = 0           # messages dropped from the front to stay inside the limits
        self.sources: List[dict] = []   # sources of the latest web-grounded answer

    # ---- state --------------------------------------------------------
    @property
    def messages(self) -> List[dict]:
        head = [{"role": "system", "content": self.system}] if self.system else []
        return head + [dict(m) for m in self.history]

    def reset(self) -> None:
        self.history.clear(); self.sources = []; self.trimmed = 0

    def fork(self) -> "Conversation":
        c = Conversation(self.client, system=self.system, model=self.model, web=self.web,
                         max_chars=self.max_chars, max_messages=self.max_messages)
        c.history = [dict(m) for m in self.history]
        return c

    def undo(self) -> Optional[str]:
        """Remove the last question and answer.  Returns the removed question."""
        if not self.history:
            return None
        while self.history and self.history[-1]["role"] == "assistant":
            self.history.pop()
        return self.history.pop()["content"] if self.history else None

    def _trim(self) -> None:
        def over() -> bool:
            return (len(self.history) + (1 if self.system else 0) > self.max_messages
                    or sum(_chars(m) for m in self.history) + len(self.system or "") > self.max_chars)
        while over() and len(self.history) > 1:
            self.history.pop(0); self.trimmed += 1
            while len(self.history) > 1 and self.history[0]["role"] != "user":   # keep turns whole
                self.history.pop(0); self.trimmed += 1

    # ---- talking ------------------------------------------------------
    def _prepare(self, text: str, web: Optional[bool], search_results=None) -> str:
        if not isinstance(text, str) or not text.strip():
            raise E.BadRequestError("Say something first", code="invalid_request")
        use_web = self.web if web is None else web
        self.sources = []
        if use_web:
            found = search_results or self.client.search(text)
            self.sources = [{"title": s.get("title", ""), "url": s.get("url", "")} for s in found]
            return grounded_prompt(text, found)
        return text

    def say(self, text: str, *, web: Optional[bool] = None, max_tokens: Optional[int] = None) -> str:
        sent = self._prepare(text, web)
        self.history.append({"role": "user", "content": sent})
        self._trim()
        try:
            r = self.client.chat.completions.create(messages=self.messages, model=self.model, max_tokens=max_tokens)
            reply = r["choices"][0]["message"]["content"] or ""
        except BaseException:
            self.history.pop()
            raise
        self._finish(text, reply)
        return reply

    def stream_say(self, text: str, *, web: Optional[bool] = None, max_tokens: Optional[int] = None) -> Iterator[str]:
        sent = self._prepare(text, web)
        self.history.append({"role": "user", "content": sent})
        self._trim()
        parts: List[str] = []
        done = False
        try:
            for ev in self.client.chat.completions.create(messages=self.messages, model=self.model, stream=True,
                                                           max_tokens=max_tokens):
                for ch in ev.get("choices") or []:
                    piece = (ch.get("delta") or {}).get("content")
                    if piece:
                        parts.append(piece)
                        yield piece
            done = True
        finally:
            if done:
                self._finish(text, "".join(parts))
            else:
                self.history.pop()      # interrupted or failed: leave history as it was

    def _finish(self, original: str, reply: str) -> None:
        # Store the user's own words, not the search-augmented prompt, so old turns stay small.
        self.history[-1] = {"role": "user", "content": original}
        self.history.append({"role": "assistant", "content": reply})

    def retry(self, **kw) -> str:
        q = self.undo()
        if q is None:
            raise E.BadRequestError("Nothing to retry yet", code="invalid_request")
        return self.say(q, **kw)

    # ---- persistence --------------------------------------------------
    def to_dict(self) -> dict:
        return {"version": FILE_VERSION, "system": self.system, "model": self.model, "web": self.web, "messages": self.history}

    def save(self, path: Union[str, Path]) -> Path:
        p = Path(path)
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_name(p.name + ".tmp")
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)      # chats can be private
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(self.to_dict(), f, ensure_ascii=False, indent=1)
        os.replace(tmp, p)
        return p

    def load(self, path: Union[str, Path]) -> "Conversation":
        try:
            data = json.loads(Path(path).read_text(encoding="utf-8"))
        except (OSError, ValueError) as e:
            raise E.OpenwistError(f"Could not read the conversation file: {e}") from None
        msgs = data.get("messages") if isinstance(data, dict) else None
        if not isinstance(msgs, list) or data.get("version") != FILE_VERSION:
            raise E.OpenwistError("That file is not an Openwist conversation.")
        clean = []
        for m in msgs:
            if not (isinstance(m, dict) and m.get("role") in ("user", "assistant") and isinstance(m.get("content"), str)):
                raise E.OpenwistError("The conversation file has an invalid message.")
            clean.append({"role": m["role"], "content": m["content"]})
        self.history = clean
        sys_ = data.get("system")
        self.system = sys_ if isinstance(sys_, str) and sys_ else self.system
        self.model = model_name(data.get("model")) if isinstance(data.get("model"), str) else self.model
        self.web = bool(data.get("web", self.web))
        return self
