"""Where the CLI keeps the key you saved with `openwist login`."""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Optional


def config_dir() -> Path:
    env = os.environ.get("OPENWIST_CONFIG_DIR")
    if env:
        return Path(env)
    if sys.platform == "win32":
        return Path(os.environ.get("APPDATA") or Path.home() / "AppData" / "Roaming") / "openwist"
    return Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config") / "openwist"


def config_path() -> Path:
    return config_dir() / "config.json"


def read_config() -> dict:
    try:
        data = json.loads(config_path().read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def write_config(data: dict) -> Path:
    p = config_path()
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + ".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)     # the key is readable by you only
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=1)
    os.replace(tmp, p)
    return p


def mask(key: Optional[str]) -> str:
    return "not set" if not key else ("…" + key[-4:] if len(key) > 8 else "set")
