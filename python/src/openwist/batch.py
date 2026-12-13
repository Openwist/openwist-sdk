"""Run one instruction over many inputs: concurrent, resumable, and safe to re-run."""
from __future__ import annotations

import csv
import hashlib
import io
import json
import os
import re
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, Optional, Union

from . import _errors as E

MAX_ITEMS = 100_000
_FIELD = re.compile(r"\{([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*)\}")
ABORT = (E.InsufficientCreditError, E.AuthenticationError, E.PermissionDeniedError)


def render(template: str, values: Any) -> str:
    """Fill {name} and {a.b} from `values`.  Only plain lookups: no attribute access, no formatting."""
    def get(m):
        cur = values
        for part in m.group(1).split("."):
            if isinstance(cur, dict) and part in cur:
                cur = cur[part]
            elif isinstance(cur, (list, tuple)) and part.isdigit() and int(part) < len(cur):
                cur = cur[int(part)]
            else:
                raise KeyError(m.group(1))
        return cur if isinstance(cur, str) else json.dumps(cur, ensure_ascii=False)
    return _FIELD.sub(get, template)


def load_items(path: Union[str, Path], *, column: Optional[str] = None) -> List[Any]:
    """Read items from .txt (one per line), .jsonl, .json (a list) or .csv (rows become dicts)."""
    p = Path(path)
    text = p.read_text(encoding="utf-8-sig")
    ext = p.suffix.lower()
    if ext == ".csv":
        rows = list(csv.DictReader(io.StringIO(text)))
        return [r[column] for r in rows] if column else rows
    if ext == ".json":
        data = json.loads(text)
        if not isinstance(data, list):
            raise ValueError("A .json input file must hold a list")
        return data
    if ext == ".jsonl":
        return [json.loads(l) for l in text.splitlines() if l.strip()]
    return [l.strip() for l in text.splitlines() if l.strip()]


class Record(dict):
    """index, input, key, ok, output, error, usage."""
    __getattr__ = dict.get


class BatchResult:
    def __init__(self, records: List[Record], stopped: Optional[str] = None):
        self.records, self.stopped = sorted(records, key=lambda r: r["index"]), stopped

    @property
    def ok_count(self) -> int:
        return sum(1 for r in self.records if r["ok"])

    @property
    def error_count(self) -> int:
        return len(self.records) - self.ok_count

    def outputs(self) -> List[Optional[str]]:
        return [r["output"] if r["ok"] else None for r in self.records]

    def errors(self) -> List[Record]:
        return [r for r in self.records if not r["ok"]]

    def write_jsonl(self, path: Union[str, Path]) -> Path:
        p = Path(path); p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text("".join(json.dumps(dict(r), ensure_ascii=False) + "\n" for r in self.records), encoding="utf-8")
        return p

    def write_csv(self, path: Union[str, Path], *, safe: bool = True) -> Path:
        """safe=True stops spreadsheets from running model output that starts with = + - @ as a formula."""
        def cell(v):
            s = v if isinstance(v, str) else json.dumps(v, ensure_ascii=False) if v is not None else ""
            return "'" + s if safe and s[:1] in ("=", "+", "-", "@", "\t", "\r") else s
        p = Path(path); p.parent.mkdir(parents=True, exist_ok=True)
        with open(p, "w", newline="", encoding="utf-8") as f:
            w = csv.writer(f)
            w.writerow(["index", "input", "output", "error"])
            for r in self.records:
                w.writerow([r["index"], cell(r["input"]), cell(r["output"]), cell(r["error"])])
        return p


class Batch:
    def __init__(self, client):
        self._c = client

    def run(self, items: Iterable[Any], *, prompt: str = "{input}", system: Optional[str] = None,
            model: Optional[str] = None, max_tokens: Optional[int] = None, web: bool = False, concurrency: int = 4,
            checkpoint: Union[str, Path, None] = None, resume: bool = True, on_error: str = "record",
            progress: Optional[Callable[[int, int, Record], None]] = None,
            func: Optional[Callable[[Any], str]] = None) -> BatchResult:
        """Ask the model about every item.

        prompt      template; {input} is the item, or {field} for dict items
        checkpoint  a .jsonl file; finished items are saved as they complete and skipped on the next run
        on_error    "record" keeps going and records the error; "raise" stops at the first failure
        func        run your own function(item) -> text per item instead of a plain question
        Running out of credit stops the batch cleanly: finished work is kept and result.stopped says why.
        """
        items = list(items)
        if len(items) > MAX_ITEMS:
            raise ValueError(f"A batch holds at most {MAX_ITEMS} items")
        if on_error not in ("record", "raise"):
            raise ValueError('on_error must be "record" or "raise"')
        if not isinstance(concurrency, int) or not 1 <= concurrency <= 32:
            raise ValueError("concurrency must be from 1 to 32")
        total = len(items)
        done: Dict[int, Record] = {}
        pending: List[tuple] = []
        for i, item in enumerate(items):
            try:
                key_src = render(prompt, {"input": item, **(item if isinstance(item, dict) else {})}) if not func else json.dumps(item, sort_keys=True, default=str)
            except KeyError as e:
                done[i] = Record(index=i, input=item, key="", ok=False, output=None, error=f"The prompt uses {{{e.args[0]}}}, which this item does not have")
                continue
            key = hashlib.sha256((key_src + "\0" + (system or "") + "\0" + str(model)).encode()).hexdigest()[:16]
            pending.append((i, item, key_src, key))

        cache: Dict[tuple, Record] = {}
        path = Path(checkpoint) if checkpoint else None
        if path and resume and path.exists():
            for line in path.read_text(encoding="utf-8").splitlines():
                try:
                    rec = json.loads(line)
                    if rec.get("ok"):
                        cache[(rec["index"], rec["key"])] = Record(rec)
                except (ValueError, KeyError):
                    continue          # a half-written last line after a crash is simply ignored
        lock = threading.Lock()
        fh = None
        if path:
            path.parent.mkdir(parents=True, exist_ok=True)
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
            fh = os.fdopen(fd, "a", encoding="utf-8")
        stop = {"reason": None, "error": None}
        count = {"n": len(done)}

        def finish(rec: Record, save: bool = True) -> None:
            with lock:
                done[rec["index"]] = rec
                count["n"] += 1
                if fh and save:
                    fh.write(json.dumps(dict(rec), ensure_ascii=False) + "\n"); fh.flush(); os.fsync(fh.fileno())
                n = count["n"]
            if progress:
                progress(n, total, rec)

        def work(entry):
            i, item, text, key = entry
            if (i, key) in cache:
                finish(Record(cache[(i, key)], resumed=True), save=False)
                return
            if stop["reason"]:
                finish(Record(index=i, input=item, key=key, ok=False, output=None, error="skipped: " + stop["reason"]), save=False)
                return
            try:
                out = func(item) if func else self._c.ask(text, system=system, model=model, web=web, max_tokens=max_tokens)
                finish(Record(index=i, input=item, key=key, ok=True, output=out, error=None))
            except ABORT as e:
                with lock:
                    stop["reason"] = stop["reason"] or {E.InsufficientCreditError: "out of credit"}.get(type(e), "the API refused the key")
                finish(Record(index=i, input=item, key=key, ok=False, output=None, error=str(e)), save=False)
            except Exception as e:
                if on_error == "raise":
                    with lock:
                        stop["error"] = stop["error"] or e
                        stop["reason"] = stop["reason"] or "stopped after an error"
                finish(Record(index=i, input=item, key=key, ok=False, output=None, error=str(e)), save=False)

        try:
            with ThreadPoolExecutor(max_workers=concurrency) as ex:
                list(ex.map(work, pending))
        finally:
            if fh:
                fh.close()
        if stop["error"] is not None:
            raise stop["error"]
        records = [done[i] for i in sorted(done)]
        reason = stop["reason"]
        return BatchResult(records, stopped=reason)
