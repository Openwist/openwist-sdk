"""Command line: openwist ask | models | datasets | doctor."""
from __future__ import annotations

import argparse
import os
import sys
from typing import List, Optional

from . import __version__
from .client import DEFAULT_BASE_URL, DEFAULT_MODEL, Openwist
from .errors import OpenwistError


def _print_models(ow: Openwist, out) -> int:
    print("Open-weight (no key needed)", file=out)
    for m in ow.models.open():
        print(f"  {m.slug:<10} {m.name:<14} {m.tagline}\n             {m.hf_url}", file=out)
    print("\nHosted (Exa API)", file=out)
    try:
        for m in ow.models.list():
            print("  " + m.id, file=out)
    except OpenwistError as e:
        print(f"  not listed: {e}", file=out)
    return 0


def main(argv: Optional[List[str]] = None, out=None, err=None) -> int:
    out, err = out or sys.stdout, err or sys.stderr
    p = argparse.ArgumentParser(prog="openwist", description="Openwist command line.")
    p.add_argument("--version", action="version", version="openwist " + __version__)
    sub = p.add_subparsers(dest="cmd")
    a = sub.add_parser("ask", help="ask the Exa API one question")
    a.add_argument("prompt", nargs="+")
    a.add_argument("--model", default=DEFAULT_MODEL)
    a.add_argument("--system")
    a.add_argument("--no-stream", action="store_true")
    sub.add_parser("models", help="list hosted and open-weight models")
    sub.add_parser("datasets", help="list datasets")
    sub.add_parser("doctor", help="check your key and connection")
    ns = p.parse_args(argv)
    if not ns.cmd:
        p.print_help(out)
        return 0
    try:
        ow = Openwist()
        if ns.cmd == "ask":
            text = " ".join(ns.prompt)
            if ns.no_stream:
                print(ow.ask(text, system=ns.system, model=ns.model), file=out)
            else:
                for piece in ow.stream(text, system=ns.system, model=ns.model):
                    out.write(piece); out.flush()
                out.write("\n")
            return 0
        if ns.cmd == "models":
            return _print_models(ow, out)
        if ns.cmd == "datasets":
            for d in ow.datasets.list():
                print(f"{d.slug}  {d.name}  {d.total:,} records  {d.license}\n  subsets: {', '.join(d.configs)}\n  {d.url}", file=out)
            return 0
        if ns.cmd == "doctor":
            ok = True
            key = os.environ.get("OPENWIST_API_KEY")
            print(("ok    " if key else "FAIL  ") + ("OPENWIST_API_KEY is set" if key else "OPENWIST_API_KEY is not set (create one at https://platform.openwist.com/console/keys)"), file=out)
            if key:
                try:
                    n = len(ow.models.list())
                    print(f"ok    connected to {os.environ.get('OPENWIST_BASE_URL') or DEFAULT_BASE_URL}; the key can use {n} model(s)", file=out)
                except OpenwistError as e:
                    ok = False
                    print(f"FAIL  {e}", file=out)
            else:
                ok = False
            return 0 if ok else 1
    except OpenwistError as e:
        print("openwist: " + str(e), file=err)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
