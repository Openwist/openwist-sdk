"""The `openwist` command line: chat, ask, images, voice, search, recipes, batches, workflows."""
from __future__ import annotations

import argparse
import getpass
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path
from typing import Callable, List, Optional

from . import __version__
from . import _config as cfg
from . import _errors as E
from ._media import unique_path
from .batch import load_items
from .client import Openwist
from .recipes import read_text

EXIT_OK, EXIT_ERROR, EXIT_USAGE, EXIT_PARTIAL = 0, 1, 2, 3
HELP_CHAT = """Commands:
  /help            this list            /exit            leave (Ctrl-D works too)
  /model [name]    show or switch (swift, sage, apex)    /system [text]  show or set the instructions
  /web [on|off]    ground answers in a web search        /search QUERY   search and show the results
  /image PROMPT    make an image (saved in ./openwist-images)
  /speak [text]    read the last answer aloud to a file  /save [file]    save this chat   /load FILE  open a saved chat
  /undo            forget the last exchange              /retry          answer the last question again
  /clear           start over                            /usage          tokens used this session
Start a line with \"\"\" to write several lines; finish with \"\"\" on its own line."""


class Console:
    def __init__(self, out, err):
        self.out, self.err = out, err

    def p(self, *a, end="\n"):
        print(*a, end=end, file=self.out, flush=True)

    def e(self, *a):
        print(*a, file=self.err, flush=True)


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="openwist", description="Chat, images, voice, search and automation from your terminal.")
    p.add_argument("--version", action="version", version=f"openwist {__version__}")
    sub = p.add_subparsers(dest="cmd")

    def common(sp, model=True, system=True):
        if model:
            sp.add_argument("--model", "-m", help="swift, sage (default) or apex")
        if system:
            sp.add_argument("--system", "-s", help="instructions for the model")

    s = sub.add_parser("chat", help="talk with Exa in the terminal"); common(s)
    s.add_argument("--web", action="store_true", help="ground answers in a web search")
    s.add_argument("--load", metavar="FILE"); s.add_argument("--save", metavar="FILE", help="save the chat here when you leave")

    s = sub.add_parser("ask", help="one question, one answer (add - to include piped text)"); common(s)
    s.add_argument("prompt", nargs="*"); s.add_argument("--web", action="store_true")
    s.add_argument("--no-stream", action="store_true"); s.add_argument("--max-tokens", type=int)
    s.add_argument("--json", action="store_true", help="print the answer, sources and usage as JSON")

    s = sub.add_parser("image", help="create an image"); s.add_argument("prompt", nargs="+")
    s.add_argument("--style", choices=["realistic", "animated", "illustration", "logo", "draft"])
    s.add_argument("--size", choices=["1024x1024", "1792x1024", "1024x1792", "1024x768", "768x1024"])
    s.add_argument("--aspect", choices=["1:1", "16:9", "9:16", "4:3", "3:4"])
    s.add_argument("-n", type=int, default=1); s.add_argument("--out", default="openwist-images", help="folder (default openwist-images)")

    s = sub.add_parser("speak", help="turn text into speech"); s.add_argument("text", nargs="*")
    s.add_argument("--file", "-f", help="read the text from a file"); s.add_argument("--voice", default="autumn")
    s.add_argument("--lang", default="en"); s.add_argument("--out", "-o", help="file or folder (default openwist-audio)")

    s = sub.add_parser("transcribe", help="turn recordings into text"); s.add_argument("files", nargs="+")
    s.add_argument("--language", "-l"); s.add_argument("--out", help="write each transcript next to this folder")

    s = sub.add_parser("search", help="search the web"); s.add_argument("query", nargs="+")
    s.add_argument("--max", type=int, default=5); s.add_argument("--json", action="store_true")

    s = sub.add_parser("do", help="ready-made jobs: summarize, translate, extract, classify, commit, review, changelog, rewrite, notes")
    s.add_argument("recipe", choices=["summarize", "translate", "extract", "classify", "commit", "review", "changelog", "rewrite", "notes"])
    s.add_argument("input", nargs="?", help="a file, or - for the pipe; commit/changelog/review read git when omitted")
    common(s, system=False)
    s.add_argument("--length", choices=["short", "medium", "long"], default="short"); s.add_argument("--bullets", action="store_true")
    s.add_argument("--to", help="translate: target language"); s.add_argument("--from", dest="source")
    s.add_argument("--lang", help="summarize/notes: language"); s.add_argument("--tone", default="clear and professional")
    s.add_argument("--field", action="append", default=[], help="extract: name or name=description (repeatable)")
    s.add_argument("--label", action="append", default=[], help="classify: a label (repeatable)")
    s.add_argument("--since", help="changelog: git tag or commit to start from"); s.add_argument("--version-name", dest="vname")
    s.add_argument("--apply", action="store_true", help="commit: make the commit with the message")
    s.add_argument("--out", "-o"); s.add_argument("--force", action="store_true", help="replace --out if it exists")

    s = sub.add_parser("batch", help="run one prompt over every line, row or record of a file")
    s.add_argument("--in", dest="infile", required=True); s.add_argument("--prompt", "-p", default="{input}", help="template with {input} or {column}")
    s.add_argument("--out", required=True, help=".jsonl, .csv or .txt"); s.add_argument("--column"); common(s)
    s.add_argument("--concurrency", "-c", type=int, default=4); s.add_argument("--web", action="store_true")
    s.add_argument("--fresh", action="store_true", help="ignore saved progress and start over")

    s = sub.add_parser("run", help="run a JSON workflow"); s.add_argument("workflow")
    s.add_argument("--input", "-i", action="append", default=[], metavar="NAME=VALUE")
    s.add_argument("--dry-run", action="store_true"); s.add_argument("--overwrite", action="store_true")
    s.add_argument("--allow-outside", action="store_true", help="let the workflow touch files outside its folder")

    s = sub.add_parser("watch", help="process new files in a folder as they appear")
    s.add_argument("folder"); s.add_argument("--recipe", choices=["summarize", "translate", "rewrite", "notes"], required=True)
    s.add_argument("--out", required=True); s.add_argument("--to"); s.add_argument("--length", default="short")
    s.add_argument("--ext", default=".txt,.md", help="comma list (notes defaults to audio types)")
    s.add_argument("--interval", type=float, default=5.0); s.add_argument("--once", action="store_true")

    sub.add_parser("models", help="hosted and open-weight models"); sub.add_parser("datasets", help="open datasets")
    sub.add_parser("doctor", help="check your key and connection")
    sub.add_parser("login", help="save your API key for the CLI"); sub.add_parser("logout", help="forget the saved key")
    sub.add_parser("config", help="show where settings live")
    return p


# ── plumbing ──────────────────────────────────────────────────────────
def make_client(console: Console) -> Openwist:
    key = os.environ.get("OPENWIST_API_KEY") or cfg.read_config().get("api_key")
    return Openwist(api_key=key)


def read_stdin(stdin) -> str:
    return stdin.read() if stdin is not None and not stdin.isatty() else ""


def save_text(path: str, text: str, force: bool) -> Path:
    p = Path(path)
    if p.exists() and not force:
        raise FileExistsError(f"{path} already exists. Use --force to replace it.")
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(text if text.endswith("\n") else text + "\n", encoding="utf-8")
    return p


def git(args: List[str]) -> str:
    try:
        r = subprocess.run(["git", *args], capture_output=True, text=True, timeout=30)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise RuntimeError(f"Could not run git: {e}") from None
    if r.returncode != 0:
        raise RuntimeError("git said: " + (r.stderr.strip() or "it failed"))
    return r.stdout


# ── commands ──────────────────────────────────────────────────────────
def cmd_ask(ow, a, con, stdin):
    # Piped input is read only when asked for (a lone "-") or when there is no question on the command line,
    # so a script or CI job that gives a question never waits on a pipe that does not close.
    words = list(a.prompt)
    prompt = " ".join(w for w in words if w != "-").strip()
    piped = read_stdin(stdin) if ("-" in words or not prompt) else ""
    prompt = f"{prompt}\n\n{piped}".strip() if prompt and piped else (prompt or piped.strip())
    if not prompt:
        raise ValueError("Give a question, or pipe text in.")
    if a.json:
        ans = ow.answer(prompt, system=a.system, model=a.model, max_tokens=a.max_tokens) if a.web else None
        text = ans.text if ans else ow.ask(prompt, system=a.system, model=a.model, max_tokens=a.max_tokens)
        con.p(json.dumps({"text": text, "sources": ans.sources if ans else [], "usage": ow.usage.to_dict()}, ensure_ascii=False))
        return EXIT_OK
    if a.no_stream:
        con.p(ow.ask(prompt, system=a.system, model=a.model, web=a.web, max_tokens=a.max_tokens)); return EXIT_OK
    wrote = False
    for piece in ow.stream(prompt, system=a.system, model=a.model, web=a.web, max_tokens=a.max_tokens):
        con.p(piece, end=""); wrote = True
    con.p("" if wrote else "(no answer)")
    return EXIT_OK


def chat_loop(ow: Openwist, conv, con: Console, read: Callable[[str], str], save_to: Optional[str] = None) -> int:
    con.e(f"Exa ({conv.model}). /help for commands, Ctrl-D to leave.")
    last_reply = ""
    while True:
        try:
            line = read("you> ")
        except EOFError:
            break
        except KeyboardInterrupt:
            con.e(""); continue
        if line.strip() == '"""':
            buf = []
            while True:
                try:
                    l = read("... ")
                except EOFError:
                    break
                if l.strip() == '"""':
                    break
                buf.append(l)
            line = "\n".join(buf)
        text = line.strip()
        if not text:
            continue
        if text.startswith("/") and not text.startswith("//"):
            name, _, arg = text[1:].partition(" ")
            arg = arg.strip()
            try:
                done = _chat_command(ow, conv, con, name.lower(), arg, last_reply)
            except (E.OpenwistError, OSError, ValueError) as e:
                con.e(f"! {e}"); continue
            if done == "exit":
                break
            if isinstance(done, str):
                last_reply = done
            continue
        if text.startswith("//"):
            text = text[1:]
        try:
            parts = []
            con.p("exa> ", end="")
            for piece in conv.stream_say(text):
                parts.append(piece); con.p(piece, end="")
            con.p("")
            last_reply = "".join(parts)
            if conv.sources:
                con.e("Sources: " + "  ".join(f"[{i}] {s['url']}" for i, s in enumerate(conv.sources, 1)))
        except KeyboardInterrupt:
            con.p("\n(stopped)")
        except E.InsufficientCreditError:
            con.p(""); con.e("! You are out of credit. Add some in the console, then send that again.")
        except E.OpenwistError as e:
            con.p(""); con.e(f"! {e}")
    if save_to:
        con.e(f"Saved to {conv.save(save_to)}")
    return EXIT_OK


def _chat_command(ow, conv, con, name, arg, last_reply):
    if name in ("exit", "quit", "q"):
        return "exit"
    if name == "help":
        con.p(HELP_CHAT)
    elif name == "model":
        if arg:
            from .client import model_name
            conv.model = model_name(arg)
        con.p(f"model: {conv.model}")
    elif name == "system":
        if arg:
            conv.system = arg
        con.p(f"system: {conv.system or '(none)'}")
    elif name == "web":
        if arg:
            if arg.lower() not in ("on", "off"):
                raise ValueError("Use /web on or /web off")
            conv.web = arg.lower() == "on"
        con.p(f"web search: {'on' if conv.web else 'off'}")
    elif name == "search":
        if not arg:
            raise ValueError("Usage: /search QUERY")
        for i, r in enumerate(ow.search(arg), 1):
            con.p(f"[{i}] {r.get('title', '')}\n    {r.get('url', '')}\n    {r.get('snippet', '')}")
    elif name == "image":
        if not arg:
            raise ValueError("Usage: /image PROMPT")
        for p in ow.images.generate(arg).save("openwist-images"):
            con.p(f"saved {p}")
    elif name == "speak":
        text = arg or last_reply
        if not text:
            raise ValueError("Nothing to read yet")
        con.p(f"saved {ow.audio.speech(text).save(_dir('openwist-audio'))}")
    elif name == "save":
        con.p(f"saved {conv.save(arg or 'openwist-chat.json')}")
    elif name == "load":
        if not arg:
            raise ValueError("Usage: /load FILE")
        conv.load(arg); con.p(f"loaded {len(conv.history)} messages")
    elif name == "undo":
        con.p("forgot: " + (conv.undo() or "(nothing)")[:60])
    elif name == "retry":
        reply = conv.retry(); con.p("exa> " + reply); return reply
    elif name == "clear":
        conv.reset(); con.p("started over")
    elif name == "usage":
        con.p(json.dumps(ow.usage.to_dict()))
    else:
        raise ValueError(f"Unknown command /{name}. Type /help. (To send a message that starts with / begin it with //.)")
    return None


def _dir(name: str) -> Path:
    d = Path(name); d.mkdir(parents=True, exist_ok=True); return d


def cmd_chat(ow, a, con, stdin):
    conv = ow.conversation(system=a.system, model=a.model, web=a.web)
    if a.load:
        conv.load(a.load)
    if stdin is not None and not stdin.isatty():
        read = lambda prompt: _readline(stdin)
    else:
        read = input
    return chat_loop(ow, conv, con, read, a.save)


def _readline(stream) -> str:
    line = stream.readline()
    if line == "":
        raise EOFError
    return line.rstrip("\r\n")


def cmd_image(ow, a, con, stdin):
    for p in ow.images.generate(" ".join(a.prompt), n=a.n, size=a.size, aspect=a.aspect, style=a.style).save(a.out):
        con.p(str(p))
    return EXIT_OK


def cmd_speak(ow, a, con, stdin):
    text = read_text(a.file) if a.file else (" ".join(a.text) or read_stdin(stdin))
    sp = ow.audio.speech(text, voice=a.voice, lang=a.lang)
    target = Path(a.out) if a.out else _dir("openwist-audio")
    con.p(str(sp.save(target)))
    return EXIT_OK


def cmd_transcribe(ow, a, con, stdin):
    code = EXIT_OK
    for f in a.files:
        try:
            t = ow.audio.transcribe(f, language=a.language)
        except (E.OpenwistError, OSError) as e:
            con.e(f"{f}: {e}"); code = EXIT_PARTIAL; continue
        if a.out:
            con.p(str(save_text(str(unique_path(a.out, Path(f).stem, ".txt")), t.text, True)))
        else:
            con.p(t.text if len(a.files) == 1 else f"== {f}\n{t.text}")
    return code


def cmd_search(ow, a, con, stdin):
    r = ow.search(" ".join(a.query), max_results=a.max)
    if a.json:
        con.p(json.dumps(r.to_dict(), ensure_ascii=False)); return EXIT_OK
    if not len(r):
        con.p("No results."); return EXIT_OK
    for i, x in enumerate(r, 1):
        con.p(f"[{i}] {x.get('title', '')}\n    {x.get('url', '')}\n    {x.get('snippet', '')}")
    return EXIT_OK


def _text_in(a, stdin) -> str:
    if a.input and a.input != "-":
        return read_text(a.input)
    t = read_stdin(stdin)
    if not t.strip():
        raise ValueError("Give a file, or pipe the text in (use - for the pipe).")
    return t


def cmd_do(ow, a, con, stdin):
    r, name = ow.recipes, a.recipe
    if name == "summarize":
        out = r.summarize(_text_in(a, stdin), length=a.length, bullets=a.bullets, language=a.lang, model=a.model)
    elif name == "translate":
        if not a.to:
            raise ValueError("translate needs --to LANGUAGE")
        out = r.translate(_text_in(a, stdin), a.to, source=a.source, model=a.model)
    elif name == "rewrite":
        out = r.rewrite(_text_in(a, stdin), tone=a.tone, model=a.model)
    elif name == "extract":
        if not a.field:
            raise ValueError("extract needs at least one --field")
        fields = dict((f.partition("=")[0].strip(), f.partition("=")[2].strip()) for f in a.field)
        out = json.dumps(r.extract(_text_in(a, stdin), fields, model=a.model).to_dict(), ensure_ascii=False, indent=2)
    elif name == "classify":
        if len(a.label) < 2:
            raise ValueError("classify needs at least two --label")
        out = r.classify(_text_in(a, stdin), a.label, model=a.model)
    elif name == "commit":
        diff = _text_in(a, stdin) if a.input else git(["diff", "--staged"])
        out = r.commit_message(diff, model=a.model)
        if a.apply:
            subprocess.run(["git", "commit", "-F", "-"], input=out, text=True, check=True, timeout=60)
            return EXIT_OK
    elif name == "review":
        src = _text_in(a, stdin) if a.input else git(["diff"])
        out = r.review(src, model=a.model)
    elif name == "changelog":
        if a.since and not re.fullmatch(r"[A-Za-z0-9][\w./-]{0,99}", a.since):
            raise ValueError("--since must be a tag or commit name")
        log = git(["log", "--pretty=%s", (f"{a.since}..HEAD" if a.since else "-200"), "--"]) if not a.input else _text_in(a, stdin)
        out = r.changelog(log, version=a.vname, model=a.model)
    else:  # notes
        if not a.input or a.input == "-":
            raise ValueError("notes needs an audio file")
        res = r.notes(a.input, language=a.lang, model=a.model)
        out = res.notes
    if a.out:
        con.p(str(save_text(a.out, out, a.force)))
    else:
        con.p(out)
    return EXIT_OK


def cmd_batch(ow, a, con, stdin):
    items = load_items(a.infile, column=a.column)
    out = Path(a.out)
    cp = out.with_name(out.name + ".progress.jsonl")
    if a.fresh and cp.exists():
        cp.unlink()
    def progress(n, total, rec):
        note = "" if rec["ok"] else f"  item {rec['index'] + 1}: {str(rec['error'])[:70]}"
        con.e(f"{n}/{total}{note}")
    res = ow.batch.run(items, prompt=a.prompt, system=a.system, model=a.model, web=a.web, concurrency=a.concurrency,
                       checkpoint=cp, progress=progress)
    ext = out.suffix.lower()
    if ext == ".csv":
        res.write_csv(out)
    elif ext == ".jsonl":
        res.write_jsonl(out)
    else:
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text("\n".join((o or "") for o in res.outputs()) + "\n", encoding="utf-8")
    con.p(f"{res.ok_count} done, {res.error_count} failed -> {out}")
    if res.stopped:
        con.e(f"Stopped early: {res.stopped}. Run the same command again to continue where it stopped.")
        return EXIT_PARTIAL
    if not res.error_count and cp.exists():
        cp.unlink()
    return EXIT_PARTIAL if res.error_count else EXIT_OK


def cmd_run(ow, a, con, stdin):
    inputs = {}
    for kv in a.input:
        k, sep, v = kv.partition("=")
        if not sep or not k:
            raise ValueError(f"--input must look like NAME=VALUE, not '{kv}'")
        inputs[k] = v
    wf = ow.workflows.load(a.workflow, allow_outside=a.allow_outside, overwrite=a.overwrite, log=con.e)
    res = wf.run(inputs, dry_run=a.dry_run)
    if a.dry_run:
        con.p("Dry run: nothing was sent or written.")
    else:
        for sid, v in res.items():
            for key in ("path", "paths"):
                if isinstance(v, dict) and v.get(key):
                    con.p(f"{sid}: {v[key]}")
    return EXIT_OK


WATCH_STATE = ".openwist-watch.json"
AUDIO_EXT = ".mp3,.wav,.m4a,.ogg,.flac,.webm,.mp4,.mpeg,.mpga,.opus"


def cmd_watch(ow, a, con, stdin):
    src, out = Path(a.folder), Path(a.out)
    if not src.is_dir():
        raise ValueError(f"{a.folder} is not a folder")
    exts = tuple(e.strip().lower() if e.strip().startswith(".") else "." + e.strip().lower()
                 for e in (AUDIO_EXT if a.recipe == "notes" and a.ext == ".txt,.md" else a.ext).split(",") if e.strip())
    state_path = out / WATCH_STATE
    while True:
        out.mkdir(parents=True, exist_ok=True)
        try:
            state = json.loads(state_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            state = {}
        for f in sorted(src.iterdir()):
            if f.is_symlink() or not f.is_file() or f.suffix.lower() not in exts:
                continue
            st = f.stat()
            sig = [st.st_size, int(st.st_mtime)]
            if state.get(f.name) == sig or time.time() - st.st_mtime < 1:      # skip done files and ones still being written
                continue
            try:
                if a.recipe == "notes":
                    text = ow.recipes.notes(str(f)).notes
                else:
                    body = read_text(f)
                    text = {"summarize": lambda: ow.recipes.summarize(body, length=a.length),
                            "translate": lambda: ow.recipes.translate(body, a.to or _need("--to")),
                            "rewrite": lambda: ow.recipes.rewrite(body)}[a.recipe]()
                target = out / f"{f.stem}.{a.recipe}.md"
                target.write_text(text + "\n", encoding="utf-8")
                state[f.name] = sig
                state_path.write_text(json.dumps(state), encoding="utf-8")
                con.p(f"{f.name} -> {target}")
            except E.InsufficientCreditError:
                con.e("! Out of credit. Add some in the console; watching stops."); return EXIT_ERROR
            except (E.OpenwistError, OSError, ValueError) as e:
                con.e(f"! {f.name}: {e}")
        if a.once:
            return EXIT_OK
        time.sleep(max(1.0, a.interval))


def _need(flag: str):
    raise ValueError(f"translate needs {flag} LANGUAGE")


def cmd_models(ow, a, con, stdin):
    con.p("Hosted (Exa API):")
    try:
        for m in ow.models.list():
            con.p(f"  {m.get('id')}")
    except E.OpenwistError as e:
        con.p(f"  (not available: {e})")
    con.p("Open-weight:")
    for m in ow.models.open():
        con.p(f"  {m['slug']:<10} {m.get('tagline') or m.get('summary', '')[:60]}")
    return EXIT_OK


def cmd_datasets(ow, a, con, stdin):
    for d in ow.datasets.list():
        con.p(f"{d['slug']:<8} {d.get('license', '')}  {d.get('tagline', '')}")
    return EXIT_OK


def cmd_doctor(ow, a, con, stdin):
    ok = True
    def line(good, text):
        nonlocal ok
        ok = ok and good; con.p(("ok   " if good else "FAIL ") + text)
    line(sys.version_info >= (3, 9), f"Python {sys.version.split()[0]} (3.9 or newer needed)")
    key = ow._t.api_key
    line(bool(key), f"API key {cfg.mask(key)}" + ("" if key else "  (set OPENWIST_API_KEY or run: openwist login)"))
    con.p(f"     base address {ow._t.base_url}")
    if key:
        t0 = time.time()
        try:
            n = len(ow.models.list())
            line(True, f"the API answered in {int((time.time() - t0) * 1000)} ms ({n} models)")
        except E.AuthenticationError:
            line(False, "the API refused the key (mistyped or revoked)")
        except E.InsufficientCreditError:
            line(False, "the key works but the organisation has no credit left")
        except E.OpenwistError as e:
            line(False, f"could not reach the API: {e}")
    return EXIT_OK if ok else EXIT_ERROR


def cmd_login(ow, a, con, stdin):
    key = getpass.getpass("Paste your API key (it will not show): ").strip() if sys.stdin.isatty() else (stdin.readline().strip() if stdin else "")
    if not re.fullmatch(r"[A-Za-z0-9_\-.]{16,200}", key or ""):
        raise ValueError("That does not look like an API key. Create one in the console.")
    con.p(f"Saved to {cfg.write_config({**cfg.read_config(), 'api_key': key})} (readable by you only)")
    return EXIT_OK


def cmd_logout(ow, a, con, stdin):
    c = cfg.read_config(); c.pop("api_key", None); cfg.write_config(c)
    con.p("Forgot the saved key. OPENWIST_API_KEY, if set, still applies.")
    return EXIT_OK


def cmd_config(ow, a, con, stdin):
    con.p(f"settings file: {cfg.config_path()}\nsaved key: {cfg.mask(cfg.read_config().get('api_key'))}\n"
          f"environment key: {cfg.mask(os.environ.get('OPENWIST_API_KEY'))}")
    return EXIT_OK


COMMANDS = {"chat": cmd_chat, "ask": cmd_ask, "image": cmd_image, "speak": cmd_speak, "transcribe": cmd_transcribe,
            "search": cmd_search, "do": cmd_do, "batch": cmd_batch, "run": cmd_run, "watch": cmd_watch,
            "models": cmd_models, "datasets": cmd_datasets, "doctor": cmd_doctor, "login": cmd_login,
            "logout": cmd_logout, "config": cmd_config}
OFFLINE = {"login", "logout", "config", "datasets"}


def main(argv: Optional[List[str]] = None, out=None, err=None, *, stdin=None, stdout=None, stderr=None, client=None) -> int:
    stdin = stdin if stdin is not None else sys.stdin
    con = Console(out or stdout or sys.stdout, err or stderr or sys.stderr)
    parser = build_parser()
    try:
        a = parser.parse_args(argv)
    except SystemExit as e:
        return int(e.code or 0)
    if not a.cmd:
        parser.print_help(con.out); return EXIT_USAGE
    try:
        ow = client or make_client(con)
        return COMMANDS[a.cmd](ow, a, con, stdin)
    except KeyboardInterrupt:
        con.e("Stopped."); return 130
    except E.MissingApiKeyError:
        con.e("No API key. Run `openwist login`, or set OPENWIST_API_KEY."); return EXIT_ERROR
    except E.AuthenticationError as e:
        con.e(f"The API refused the key (mistyped or revoked): {e.message} Check OPENWIST_API_KEY or run `openwist login`."); return EXIT_ERROR
    except E.InsufficientCreditError:
        con.e("You are out of credit. Add some in the console and try again."); return EXIT_ERROR
    except E.RateLimitError as e:
        con.e(f"Rate limited: {e.message}" + (f" Try again in {int(e.retry_after)} s." if e.retry_after else "")); return EXIT_ERROR
    except (E.OpenwistError, OSError, ValueError, RuntimeError, subprocess.CalledProcessError, ImportError) as e:
        con.e(f"Error: {e}"); return EXIT_ERROR


def run() -> None:        # console_scripts entry point
    sys.exit(main())


if __name__ == "__main__":
    run()
