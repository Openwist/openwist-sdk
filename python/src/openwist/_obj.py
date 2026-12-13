"""Responses are plain dicts with attribute access: r.choices[0].message.content."""
from __future__ import annotations
from typing import Any


class Obj(dict):
    """A dict that also answers attribute access.  Nested dicts and lists are wrapped on creation."""
    __slots__ = ()

    def __init__(self, data=None, **kw):
        super().__init__()
        for k, v in dict(data or {}, **kw).items():
            super().__setitem__(k, _wrap(v))

    def __getattr__(self, name: str) -> Any:
        try:
            return self[name]
        except KeyError:
            raise AttributeError(name) from None

    def to_dict(self) -> dict:
        return {k: _plain(v) for k, v in self.items()}

    def __repr__(self) -> str:
        return "Obj(" + dict.__repr__(self) + ")"


def _wrap(v):
    if isinstance(v, Obj):
        return v
    if isinstance(v, dict):
        return Obj(v)
    if isinstance(v, list):
        return [_wrap(i) for i in v]
    return v


def _plain(v):
    if isinstance(v, dict):
        return {k: _plain(i) for k, i in v.items()}
    if isinstance(v, list):
        return [_plain(i) for i in v]
    return v
