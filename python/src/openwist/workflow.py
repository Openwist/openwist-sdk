"""JSON workflows: describe a chain of steps once, run it whenever.

    {"name": "meeting-notes",
     "inputs": {"audio": {"required": true}},
     "steps": [
        {"id": "t", "use": "transcribe", "file": "{{inputs.audio}}"},
        {"id": "n", "use": "ask", "prompt": "Summarise:\\n{{t.text}}"},
        {"id": "w", "use": "write", "path": "notes.md", "content": "{{n.text}}"}]}

Workflows cannot run programs.  They read and write files only inside the working
folder unless allow_outside=True, and they cannot see environment variables or keys.
"""
from __future__ import annotations

import glob as _glob
import json
import re
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Union

from . import _errors as E
from ._obj import Obj
from .recipes import json_from, read_text

MAX_MAP_ITEMS = 1000
MAX_STEPS = 200
MAX_DEPTH = 3
_PLACEHOLDER = re.compile(r"\{\{\s*([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*)\s*\}\}")
_ID = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
STEP_FIELDS = {
    "ask": {"prompt", "system", "model", "max_tokens", "web"},
    "search": {"query", "max_results"},
    "image": {"prompt", "style", "size", "aspect", "n", "dir"},
    "speech": {"text", "voice", "lang", "path"},
    "transcribe": {"file", "language"},
    "read": {"path"},
    "write": {"path", "content", "append", "overwrite"},
    "extract": {"text", "fields"},
    "summarize": {"text", "length", "bullets", "language"},
    "translate": {"text", "to", "source"},
    "classify": {"text", "labels"},
    "set": {"values"},
    "map": {"over", "as", "steps"},
}
REQUIRED = {"ask": ["prompt"], "search": ["query"], "image": ["prompt"], "speech": ["text", "path"], "transcribe": ["file"],
            "read": ["path"], "write": ["path", "content"], "extract": ["text", "fields"], "summarize": ["text"],
            "translate": ["text", "to"], "classify": ["text", "labels"], "set": ["values"], "map": ["over", "steps"]}


class WorkflowError(E.OpenwistError):
    pass


class _Dry(dict):
    """Stands in for a step's output during a dry run."""
    def __init__(self, name): super().__init__(); self._n = name
    def __contains__(self, k): return True
    def __getitem__(self, k): return f"<{self._n}.{k}>"


def _lookup(scope: dict, dotted: str) -> Any:
    cur: Any = scope
    for part in dotted.split("."):
        if isinstance(cur, _Dry):
            return cur[part]
        if isinstance(cur, dict) and part in cur:
            cur = cur[part]
        elif isinstance(cur, (list, tuple)) and part.isdigit() and int(part) < len(cur):
            cur = cur[int(part)]
        else:
            raise WorkflowError(f"'{{{{{dotted}}}}}' is not available at this point")
    return cur


def fill(value: Any, scope: dict) -> Any:
    """Replace {{a.b}} in strings (recursively).  A string that is only one placeholder keeps the value's type."""
    if isinstance(value, str):
        m = _PLACEHOLDER.fullmatch(value.strip())
        if m:
            return _lookup(scope, m.group(1))
        return _PLACEHOLDER.sub(lambda mm: _text(_lookup(scope, mm.group(1))), value)
    if isinstance(value, list):
        return [fill(v, scope) for v in value]
    if isinstance(value, dict):
        return {k: fill(v, scope) for k, v in value.items()}
    return value


def _text(v: Any) -> str:
    return v if isinstance(v, str) else json.dumps(v, ensure_ascii=False, default=str)


class Workflow:
    def __init__(self, client, spec: Dict[str, Any], *, workdir: Union[str, Path] = ".", allow_outside: bool = False,
                 overwrite: bool = False, log: Optional[Callable[[str], None]] = None):
        self.client, self.spec = client, spec
        self.workdir = Path(workdir).resolve()
        self.allow_outside, self.overwrite, self.log = allow_outside, overwrite, log or (lambda s: None)
        self.problems = self.validate()
        if self.problems:
            raise WorkflowError("The workflow is not valid:\n- " + "\n- ".join(self.problems))

    @property
    def name(self) -> str:
        return str(self.spec.get("name") or "workflow")

    # ---- validation ---------------------------------------------------
    def validate(self) -> List[str]:
        out: List[str] = []
        spec = self.spec
        if not isinstance(spec, dict) or not isinstance(spec.get("steps"), list) or not spec["steps"]:
            return ["'steps' must be a non-empty list"]
        if not isinstance(spec.get("inputs", {}), dict):
            out.append("'inputs' must be an object")
        seen: set = set()
        count = [0]

        def walk(steps: list, depth: int, path: str) -> None:
            if depth > MAX_DEPTH:
                out.append(f"{path}: map steps are nested too deeply"); return
            for i, st in enumerate(steps):
                where = f"{path}step {i + 1}"
                count[0] += 1
                if not isinstance(st, dict):
                    out.append(f"{where}: must be an object"); continue
                kind, sid = st.get("use"), st.get("id")
                if kind not in STEP_FIELDS:
                    out.append(f"{where}: unknown 'use' {kind!r}. Known: {', '.join(sorted(STEP_FIELDS))}"); continue
                if sid is not None:
                    if not isinstance(sid, str) or not _ID.match(sid) or sid in ("inputs", "item"):
                        out.append(f"{where}: 'id' must be letters, digits and _ and not 'inputs'")
                    elif sid in seen and depth == 0:
                        out.append(f"{where}: duplicate id '{sid}'")
                    seen.add(sid)
                for k in st:
                    if k not in STEP_FIELDS[kind] | {"use", "id"}:
                        out.append(f"{where} ({kind}): unknown field '{k}'")
                for k in REQUIRED[kind]:
                    if k not in st:
                        out.append(f"{where} ({kind}): '{k}' is required")
                if kind == "map" and isinstance(st.get("steps"), list):
                    walk(st["steps"], depth + 1, where + " > ")
        walk(spec["steps"], 0, "")
        if count[0] > MAX_STEPS:
            out.append(f"a workflow holds at most {MAX_STEPS} steps")
        return out

    # ---- running ------------------------------------------------------
    def run(self, inputs: Optional[Dict[str, Any]] = None, *, dry_run: bool = False) -> Obj:
        inputs = dict(inputs or {})
        declared = self.spec.get("inputs", {})
        for name, rule in declared.items():
            if isinstance(rule, dict) and rule.get("required") and name not in inputs and "default" not in rule:
                raise WorkflowError(f"Input '{name}' is required")
            if name not in inputs and isinstance(rule, dict) and "default" in rule:
                inputs[name] = rule["default"]
        extra = set(inputs) - set(declared)
        if extra:
            raise WorkflowError("Unknown input: " + ", ".join(sorted(extra)))
        scope: Dict[str, Any] = {"inputs": inputs}
        self.dry = dry_run
        self._steps(self.spec["steps"], scope, 0)
        return Obj({k: v for k, v in scope.items() if k != "inputs"})

    def _steps(self, steps: list, scope: dict, depth: int) -> None:
        for i, st in enumerate(steps):
            kind, sid = st["use"], st.get("id") or f"step{i + 1}"
            label = f"{sid} ({kind})"
            try:
                if kind == "map":
                    out = self._map(st, scope, depth)
                else:
                    args = {k: fill(v, scope) for k, v in st.items() if k not in ("use", "id")}
                    self.log(("would run " if self.dry else "running ") + label)
                    out = _Dry(sid) if self.dry else getattr(self, "_do_" + kind)(args)
                    if self.dry and kind == "write":
                        self._safe(args["path"])      # still check the path
            except WorkflowError:
                raise
            except E.OpenwistError as e:
                raise WorkflowError(f"{label} failed: {e}", status=e.status, code=e.code) from e
            except (OSError, ValueError, KeyError) as e:
                raise WorkflowError(f"{label} failed: {e}") from e
            scope[sid] = out

    def _map(self, st: dict, scope: dict, depth: int) -> Obj:
        over = st["over"]
        if isinstance(over, dict) and "glob" in over:
            pattern = fill(over["glob"], scope)
            items = sorted(str(self._safe(p, check_only=True)) for p in _glob.glob(str(self._abs(pattern)), recursive=True)
                           if Path(p).is_file())
        else:
            items = fill(over, scope)
            if isinstance(items, str) and not items.startswith("<"):
                items = [l for l in items.splitlines() if l.strip()]
        if not isinstance(items, list):
            items = [] if self.dry else items
        if not isinstance(items, list):
            raise WorkflowError("'over' must be a list or {\"glob\": pattern}")
        if len(items) > MAX_MAP_ITEMS:
            raise WorkflowError(f"map can handle at most {MAX_MAP_ITEMS} items")
        var = st.get("as", "item")
        if not isinstance(var, str) or not _ID.match(var):
            raise WorkflowError("'as' must be a plain name")
        results = []
        for item in (items[:1] if self.dry else items):
            inner = dict(scope); inner[var] = item
            self._steps(st["steps"], inner, depth + 1)
            results.append(Obj({k: v for k, v in inner.items() if k not in scope or k == var and False}))
        return Obj({"items": results, "count": len(items)})

    # ---- files --------------------------------------------------------
    def _abs(self, p: Any) -> Path:
        p = Path(str(p)).expanduser() if self.allow_outside else Path(str(p))
        return p if p.is_absolute() else self.workdir / p

    def _safe(self, p: Any, check_only: bool = False) -> Path:
        full = self._abs(p).resolve()
        if not self.allow_outside:
            try:
                full.relative_to(self.workdir)
            except ValueError:
                raise WorkflowError(f"'{p}' is outside the working folder. Move it inside, or allow it explicitly.") from None
        return full

    # ---- step implementations -----------------------------------------
    def _do_ask(self, a):
        text = self.client.ask(a["prompt"], system=a.get("system"), model=a.get("model"), web=bool(a.get("web")),
                               max_tokens=a.get("max_tokens"))
        return Obj({"text": text})

    def _do_search(self, a):
        r = self.client.search(a["query"], max_results=int(a.get("max_results", 5)))
        return Obj({"results": list(r), "text": r.context()})

    def _do_image(self, a):
        imgs = self.client.images.generate(a["prompt"], n=int(a.get("n", 1)), size=a.get("size"), aspect=a.get("aspect"),
                                           style=a.get("style"))
        d = self._safe(a.get("dir", "images")); d.mkdir(parents=True, exist_ok=True)
        paths = [str(i.save(d)) for i in imgs]
        return Obj({"paths": paths, "path": paths[0] if paths else ""})

    def _do_speech(self, a):
        sp = self.client.audio.speech(a["text"], voice=a.get("voice", "autumn"), lang=a.get("lang", "en"))
        p = self._safe(a["path"])
        if p.exists() and not self.overwrite:
            raise WorkflowError(f"{a['path']} already exists (run with overwrite to replace it)")
        return Obj({"path": str(sp.save(p))})

    def _do_transcribe(self, a):
        return Obj({"text": self.client.audio.transcribe(self._safe(a["file"]), language=a.get("language")).text})

    def _do_read(self, a):
        return Obj({"text": read_text(self._safe(a["path"])), "path": str(self._safe(a["path"]))})

    def _do_write(self, a):
        p = self._safe(a["path"])
        if p.exists() and not (a.get("append") or a.get("overwrite") or self.overwrite):
            raise WorkflowError(f"{a['path']} already exists. Add \"overwrite\": true to replace it or \"append\": true to add to it.")
        p.parent.mkdir(parents=True, exist_ok=True)
        with open(p, "a" if a.get("append") else "w", encoding="utf-8") as f:
            f.write(_text(a["content"]))
        return Obj({"path": str(p)})

    def _do_extract(self, a):
        return Obj({"data": self.client.recipes.extract(_text(a["text"]), a["fields"])})

    def _do_summarize(self, a):
        return Obj({"text": self.client.recipes.summarize(_text(a["text"]), length=a.get("length", "short"),
                                                          bullets=bool(a.get("bullets")), language=a.get("language"))})

    def _do_translate(self, a):
        return Obj({"text": self.client.recipes.translate(_text(a["text"]), a["to"], source=a.get("source"))})

    def _do_classify(self, a):
        return Obj({"label": self.client.recipes.classify(_text(a["text"]), a["labels"])})

    def _do_set(self, a):
        if not isinstance(a["values"], dict):
            raise WorkflowError("'values' must be an object")
        return Obj(a["values"])


class Workflows:
    def __init__(self, client):
        self._c = client

    def load(self, source: Union[str, Path, dict], **kw) -> Workflow:
        """A path to a .json file, or a dict."""
        if isinstance(source, dict):
            return Workflow(self._c, source, **kw)
        p = Path(source)
        if p.stat().st_size > 1_000_000:
            raise WorkflowError("The workflow file is larger than 1 MB")
        try:
            spec = json.loads(p.read_text(encoding="utf-8-sig"))
        except ValueError as e:
            raise WorkflowError(f"{p.name} is not valid JSON: {e}") from None
        kw.setdefault("workdir", p.parent)
        return Workflow(self._c, spec, **kw)

    def run(self, source, inputs=None, *, dry_run: bool = False, **kw) -> Obj:
        return self.load(source, **kw).run(inputs, dry_run=dry_run)
