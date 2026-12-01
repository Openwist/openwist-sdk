"""The Openwist client: the Exa API, the open-weight catalogue, datasets and tools behind one object."""
from __future__ import annotations

import json
import os
import re
from typing import Any, Dict, Iterator, List, Optional, Union
from urllib.parse import urlparse

from . import __version__
from ._http import Transport, _Obj, _wrap
from .errors import BadRequestError

DEFAULT_BASE_URL = "https://api.openwist.com/v1"
DEFAULT_MODEL = "exa-sage"
_CATALOG: Optional[Dict[str, Any]] = None


def _catalog() -> Dict[str, Any]:
    global _CATALOG
    if _CATALOG is None:
        from importlib import resources
        with resources.files("openwist").joinpath("catalog.json").open("r", encoding="utf-8") as f:
            _CATALOG = json.load(f)
    return _CATALOG


def _check_base(url: str) -> str:
    p = urlparse(url)
    local = p.hostname in ("localhost", "127.0.0.1", "::1")
    if p.scheme != "https" and not (p.scheme == "http" and local):
        raise ValueError("base_url must use https (http is allowed only for localhost), so your key is never sent in the clear.")
    if not p.hostname:
        raise ValueError("base_url is not a valid address.")
    return url.rstrip("/")


class Completions:
    def __init__(self, t: Transport) -> None:
        self._t = t

    def create(self, *, model: str = DEFAULT_MODEL, messages: List[Dict[str, Any]], stream: bool = False, **params: Any) -> Union[_Obj, Iterator[_Obj]]:
        """POST /chat/completions. With ``stream=True`` returns an iterator of chunks."""
        if not messages:
            raise BadRequestError("messages must contain at least one message.")
        body = dict(params, model=model, messages=messages)
        if stream:
            body["stream"] = True
            return (_Obj(c) for c in self._t.stream("/chat/completions", body))
        return _wrap(self._t.json("POST", "/chat/completions", body))


class Chat:
    def __init__(self, t: Transport) -> None:
        self.completions = Completions(t)


class ModelInfo(_Obj):
    """A hosted model (``id``) or an open-weight model from the catalogue (``slug``, ``hf_url`` ...)."""

    def ollama_run(self) -> str:
        cmds = self._d.get("ollama") or []
        if not cmds:
            raise ValueError(f"{self._d.get('name', 'This model')} has no Ollama command in the catalogue.")
        return cmds[-1]

    def download(self, path: str, *, gguf: bool = False, **kw: Any) -> str:
        """Downloads the weights from Hugging Face (needs ``pip install "openwist[hub]"``)."""
        try:
            from huggingface_hub import snapshot_download
        except ImportError as e:
            raise ImportError('Downloading needs the hub extra: pip install "openwist[hub]"') from e
        repo = self._d.get("gguf" if gguf else "repo")
        if not repo:
            raise ValueError("This model has no " + ("GGUF" if gguf else "weights") + " repository in the catalogue.")
        return snapshot_download(repo_id=repo, local_dir=path, **kw)


class Models:
    def __init__(self, t: Transport) -> None:
        self._t = t

    def list(self) -> List[_Obj]:
        """The hosted Exa models your key can use, live from the API."""
        r = self._t.json("GET", "/models")
        return [_Obj(m) for m in (r.get("data") if isinstance(r, dict) else r) or []]

    def open(self) -> List[ModelInfo]:
        """The open-weight catalogue. No key and no network needed."""
        return [ModelInfo(m) for m in _catalog()["models"]]

    def get(self, name: str) -> ModelInfo:
        """One open-weight model by slug or name ('chelone', 'Chelone 1.0')."""
        k = re.sub(r"[^a-z0-9]+", "", name.lower())
        for m in _catalog()["models"]:
            if k in (re.sub(r"[^a-z0-9]+", "", m["slug"]), re.sub(r"[^a-z0-9]+", "", m["name"].lower())):
                return ModelInfo(m)
        raise KeyError(f"Unknown open model {name!r}. Available: " + ", ".join(m["slug"] for m in _catalog()["models"]))


class DatasetInfo(_Obj):
    def load(self, config: Optional[str] = None, **kw: Any) -> Any:
        return Datasets._load(self._d, config, **kw)


class Datasets:
    def list(self) -> List[DatasetInfo]:
        return [DatasetInfo(d) for d in _catalog()["datasets"]]

    def get(self, name: str) -> DatasetInfo:
        k = name.lower()
        for d in _catalog()["datasets"]:
            if k in (d["slug"], d["name"].lower()):
                return DatasetInfo(d)
        raise KeyError(f"Unknown dataset {name!r}. Available: " + ", ".join(d["slug"] for d in _catalog()["datasets"]))

    @staticmethod
    def _load(d: Dict[str, Any], config: Optional[str], **kw: Any) -> Any:
        if config is not None and config not in d["configs"]:
            raise ValueError(f"{d['name']} has no subset {config!r}. Subsets: " + ", ".join(d["configs"]))
        try:
            from datasets import load_dataset
        except ImportError as e:
            raise ImportError('Loading datasets needs the data extra: pip install "openwist[data]"') from e
        return load_dataset(d["repo"], config, **kw) if config else load_dataset(d["repo"], **kw)

    def load(self, name: str, config: Optional[str] = None, **kw: Any) -> Any:
        """Loads a dataset with the Hugging Face datasets library, e.g. ``load('theo', 'ev', split='train')``."""
        return self._load(self.get(name).to_dict(), config, **kw)


class Tools:
    """Modelfile Lint, owistscribe and Nia. Each is imported only when you use it."""

    @staticmethod
    def _need(module: str, pkg: str) -> Any:
        import importlib
        try:
            return importlib.import_module(module)
        except ImportError as e:
            raise ImportError(f'{pkg} is not installed. Run: pip install {pkg}  (or pip install "openwist[tools]")') from e

    def lint(self, path: str) -> Any:
        return self._need("owist_modelfile_lint", "owist-modelfile-lint").lint(path)

    def scribe(self, path: str) -> Any:
        return self._need("owistscribe", "owistscribe").read(path)

    @property
    def nia(self) -> Any:
        return self._need("nia_safety", "nia-safety")


class Openwist:
    def __init__(self, api_key: Optional[str] = None, *, base_url: Optional[str] = None, timeout: float = 60.0, max_retries: int = 3, _sleep: Any = None) -> None:
        key = api_key or os.environ.get("OPENWIST_API_KEY") or None
        if key is not None and not re.fullmatch(r"[\x21-\x7e]{8,200}", key):
            raise ValueError("api_key does not look like an Openwist key.")
        kw = {"sleep": _sleep} if _sleep else {}
        self._t = Transport(key, _check_base(base_url or os.environ.get("OPENWIST_BASE_URL") or DEFAULT_BASE_URL), float(timeout), int(max_retries), user_agent=f"openwist-python/{__version__}", **kw)
        self.chat = Chat(self._t)
        self.models = Models(self._t)
        self.datasets = Datasets()
        self.tools = Tools()

    def __repr__(self) -> str:
        return f"Openwist(base_url={self._t.base_url!r}, api_key={'set' if self._t._key else 'missing'})"

    @staticmethod
    def _messages(prompt: str, system: Optional[str]) -> List[Dict[str, str]]:
        m = [{"role": "system", "content": system}] if system else []
        return m + [{"role": "user", "content": prompt}]

    def ask(self, prompt: str, *, system: Optional[str] = None, model: str = DEFAULT_MODEL, **params: Any) -> str:
        """One question, one answer as text."""
        r = self.chat.completions.create(model=model, messages=self._messages(prompt, system), **params)
        return r.choices[0].message.content or ""

    def stream(self, prompt: str, *, system: Optional[str] = None, model: str = DEFAULT_MODEL, **params: Any) -> Iterator[str]:
        """The answer piece by piece."""
        for c in self.chat.completions.create(model=model, messages=self._messages(prompt, system), stream=True, **params):
            ch = c.get("choices") or []
            if ch:
                d = ch[0].get("delta")
                if d and d.get("content"):
                    yield d.content
