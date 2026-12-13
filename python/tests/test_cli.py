import io, json, os, stat
from pathlib import Path
import pytest
import openwist as O
from openwist.cli import main
from conftest import S, KEY, wav_bytes

class TTY(io.StringIO):
    def isatty(self): return True

def run(ow, argv, stdin=None):
    out, err = io.StringIO(), io.StringIO()
    code = main(argv, stdin=stdin if stdin is not None else TTY(), stdout=out, stderr=err, client=ow)
    return code, out.getvalue(), err.getvalue()

def pipe(text): return io.StringIO(text)

class NeverRead:
    """A stdin that is not a terminal and must not be read."""
    def isatty(self): return False
    def read(self, *a): raise AssertionError("stdin was read")
    readline = read

def test_ask_streams_and_reads_pipe(ow):
    code, out, _ = run(ow, ["ask", "hello", "there"]); assert (code, out) == (0, "echo: hello there\n")
    code, out, _ = run(ow, ["ask", "review this", "-"], pipe("diff body")); assert out == "echo: review this\n\ndiff body\n"
    code, out, _ = run(ow, ["ask"], pipe("only the pipe")); assert out == "echo: only the pipe\n"
    code, out, _ = run(ow, ["ask", "no pipe wanted"], NeverRead()); assert (code, out) == (0, "echo: no pipe wanted\n")   # a question never waits on stdin
    code, out, _ = run(ow, ["ask", "--no-stream", "-m", "swift", "-s", "terse", "x"]); assert out == "echo: x\n"
    assert S.requests[-1][3]["model"] == "exa-swift" and S.requests[-1][3]["messages"][0] == {"role": "system", "content": "terse"}
    code, out, err = run(ow, ["ask"]); assert code == 1 and "Give a question" in err

def test_ask_json_and_web(ow):
    code, out, _ = run(ow, ["ask", "--json", "--web", "q"]); j = json.loads(out)
    assert j["text"].startswith("echo:") and j["sources"][0]["url"] == "https://example.org/1" and j["usage"]["total_tokens"] == 15
    code, out, _ = run(ow, ["ask", "--web", "q2"]); assert "<search_results>" in S.requests[-1][3]["messages"][-1]["content"]

def test_errors_become_messages_and_exit_codes(ow, base_url):
    S.credit_left = False
    code, _, err = run(ow, ["ask", "x"]); assert code == 1 and "out of credit" in err and "Traceback" not in err
    S.credit_left = True; S.script.append(("status", 429, "rate_limit_tokens", "Per-minute token limit reached.", {"Retry-After": "5"}))
    ow2 = O.Openwist(api_key=KEY, base_url=base_url, max_retries=0)
    code, _, err = run(ow2, ["ask", "x"]); assert code == 1 and "Try again in 5 s" in err
    code, _, err = run(O.Openwist(api_key="exa_sk_nope" + "0" * 12, base_url=base_url), ["ask", "x"]); assert code == 1 and "refused the key" in err
    code, _, err = run(ow, []); assert code == 2

def test_missing_key_message(monkeypatch, base_url, tmp_path):
    monkeypatch.delenv("OPENWIST_API_KEY", raising=False); monkeypatch.setenv("OPENWIST_CONFIG_DIR", str(tmp_path))
    out, err = io.StringIO(), io.StringIO(); monkeypatch.setenv("OPENWIST_BASE_URL", base_url)
    assert main(["ask", "x"], stdin=TTY(), stdout=out, stderr=err) == 1 and "openwist login" in err.getvalue()

def test_chat_session_commands(ow, tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    script = "\n".join(["hello", "/model apex", "/web on", "/search nairobi", "what now?", "/web off", '"""', "line one", "line two", '"""',
                        "/undo", "/retry", "/speak", "/image a lion", "/save mychat.json", "/usage", "//not a command", "/bogus", "/clear", "/exit"]) + "\n"
    code, out, err = run(ow, ["chat", "-s", "Be brief.", "--save", "auto.json"], pipe(script))
    assert code == 0
    assert "exa> echo: hello" in out and "model: exa-apex" in out and "web search: on" in out and "[1] Result for nairobi" in out
    assert "saved openwist-audio" in out and "saved openwist-images" in out and "Sources: [1] https://example.org/1" in err and "Unknown command /bogus" in err
    assert (tmp_path / "mychat.json").exists() and (tmp_path / "auto.json").exists() and list((tmp_path / "openwist-images").glob("*.png"))
    sent = [r[3]["messages"][-1]["content"] for r in S.requests]
    assert "line one\nline two" in sent and "/not a command" in sent and not any(s == "/bogus" for s in sent)
    assert S.requests[1][3]["model"] == "exa-apex"            # /model took effect on the next message

def test_chat_survives_errors_and_loads_saved_chat(ow, tmp_path):
    c = ow.conversation(); c.say("remember 7"); c.save(tmp_path / "s.json")
    S.script.append(("status", 400, "invalid_request", "nope"))
    code, out, err = run(ow, ["chat", "--load", str(tmp_path / "s.json")], pipe("fails\nworks\n"))
    assert code == 0 and "! nope" in err and "exa> echo: works" in out
    assert S.requests[-1][3]["messages"][0]["content"] == "remember 7"          # old history was sent; the failed turn was not kept
    assert [m["content"] for m in S.requests[-1][3]["messages"]][-1] == "works" and len(S.requests[-1][3]["messages"]) == 3

def test_chat_out_of_credit_is_friendly(ow):
    S.credit_left = False
    code, out, err = run(ow, ["chat"], pipe("hi\n/exit\n")); assert code == 0 and "out of credit" in err

def test_image_speak_transcribe_search_commands(ow, tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    code, out, _ = run(ow, ["image", "a", "red", "door", "--style", "logo", "-n", "2", "--out", "pics"]); assert code == 0 and len(out.split()) == 2 and (tmp_path / "pics").is_dir()
    code, out, _ = run(ow, ["speak", "Habari", "yako", "--voice", "diana", "-o", "hi.wav"]); assert out.strip() == "hi.wav" and (tmp_path / "hi.wav").read_bytes()[:4] == b"RIFF"
    (tmp_path / "t.txt").write_text("read this aloud"); code, out, _ = run(ow, ["speak", "-f", "t.txt"]); assert S.media["tts"][-1][0] == "read this aloud"
    (tmp_path / "a.wav").write_bytes(wav_bytes()); (tmp_path / "b.wav").write_bytes(wav_bytes())
    code, out, _ = run(ow, ["transcribe", "a.wav"]); assert out.startswith("Hello from the recording")
    code, out, _ = run(ow, ["transcribe", "a.wav", "b.wav", "--out", "txt"]); assert len(list((tmp_path / "txt").glob("*.txt"))) == 2
    code, out, err = run(ow, ["transcribe", "a.wav", "missing.wav"]); assert code == 3 and "missing.wav" in err
    code, out, _ = run(ow, ["search", "kenya", "tea", "--max", "2"]); assert "[1] Result for kenya tea" in out and "https://example.org/2" in out
    code, out, _ = run(ow, ["search", "x", "--json"]); assert json.loads(out)["results"][0]["title"] == "Result for x"

def test_do_summarize_translate_extract_classify_to_file(ow, tmp_path):
    (tmp_path / "doc.txt").write_text("Rain fell in Nairobi.")
    code, out, _ = run(ow, ["do", "summarize", str(tmp_path / "doc.txt"), "--length", "long", "--bullets"]); assert code == 0 and out.startswith("echo:")
    code, _, err = run(ow, ["do", "translate", str(tmp_path / "doc.txt")]); assert code == 1 and "--to" in err
    code, out, _ = run(ow, ["do", "translate", "-", "--to", "Swahili", "-o", str(tmp_path / "sw.txt")], pipe("Hello")); assert code == 0 and (tmp_path / "sw.txt").read_text().startswith("echo:")
    code, _, err = run(ow, ["do", "translate", "-", "--to", "French", "-o", str(tmp_path / "sw.txt")], pipe("Hello")); assert code == 1 and "already exists" in err
    code, _, _ = run(ow, ["do", "translate", "-", "--to", "French", "-o", str(tmp_path / "sw.txt"), "--force"], pipe("Hello")); assert code == 0
    S.script.append(("ok", '{"city": "Nairobi", "n": 3}')); code, out, _ = run(ow, ["do", "extract", str(tmp_path / "doc.txt"), "--field", "city=where", "--field", "n"])
    assert json.loads(out) == {"city": "Nairobi", "n": 3}
    S.script.append(("ok", "urgent")); code, out, _ = run(ow, ["do", "classify", str(tmp_path / "doc.txt"), "--label", "urgent", "--label", "later"]); assert out.strip() == "urgent"
    code, _, err = run(ow, ["do", "classify", str(tmp_path / "doc.txt"), "--label", "one"]); assert code == 1
    code, _, err = run(ow, ["do", "summarize", str(tmp_path / "nofile.txt")]); assert code == 1 and "Error" in err

def test_do_commit_review_changelog_use_git_safely(ow, tmp_path, monkeypatch):
    import subprocess
    monkeypatch.chdir(tmp_path)
    g = lambda *a: subprocess.run(["git", *a], cwd=tmp_path, check=True, capture_output=True)
    g("init", "-q"); g("config", "user.email", "t@t.t"); g("config", "user.name", "t")
    (tmp_path / "f.txt").write_text("one\n"); g("add", "f.txt"); g("commit", "-qm", "feat: first"); g("tag", "v1")
    (tmp_path / "f.txt").write_text("two\n"); g("commit", "-qam", "fix: second")
    code, _, err = run(ow, ["do", "commit"]); assert code == 1 and "empty" in err
    (tmp_path / "f.txt").write_text("three\n"); g("add", "f.txt")
    S.script.append(("ok", "feat: three")); code, out, _ = run(ow, ["do", "commit"]); assert out.strip() == "feat: three" and "+three" in S.requests[-1][3]["messages"][-1]["content"]
    S.script.append(("ok", "feat: applied")); assert run(ow, ["do", "commit", "--apply"])[0] == 0
    assert subprocess.run(["git", "log", "-1", "--pretty=%s"], cwd=tmp_path, capture_output=True, text=True).stdout.strip() == "feat: applied"
    code, out, _ = run(ow, ["do", "changelog", "--since", "v1", "--version-name", "1.1"]); assert "fix: second" in S.requests[-1][3]["messages"][-1]["content"] and "feat: first" not in S.requests[-1][3]["messages"][-1]["content"]
    for evil in ["--output=/tmp/x", "v1; rm -rf /", "$(id)", "-p"]:
        code, _, err = run(ow, ["do", "changelog", f"--since={evil}"]); assert code == 1 and "must be a tag or commit" in err
    (tmp_path / "f.txt").write_text("dirty\n"); code, out, _ = run(ow, ["do", "review"]); assert code == 0 and "+dirty" in S.requests[-1][3]["messages"][-1]["content"]

def test_do_notes(ow, tmp_path):
    (tmp_path / "m.wav").write_bytes(wav_bytes()); code, out, _ = run(ow, ["do", "notes", str(tmp_path / "m.wav")]); assert code == 0 and out.startswith("echo:")
    assert run(ow, ["do", "notes"])[0] == 1

def test_batch_command_resume_and_formats(ow, tmp_path):
    (tmp_path / "in.txt").write_text("a\nb\nc\n"); out = tmp_path / "o.jsonl"
    S.script += [("ok", "A"), ("status", 402, "insufficient_credit", "none")]
    code, o, err = run(ow, ["batch", "--in", str(tmp_path / "in.txt"), "--out", str(out), "-c", "1", "-p", "Do {input}"])
    assert code == 3 and "Stopped early: out of credit" in err and "continue" in err and (tmp_path / "o.jsonl.progress.jsonl").exists()
    S.requests.clear(); code, o, _ = run(ow, ["batch", "--in", str(tmp_path / "in.txt"), "--out", str(out), "-c", "1", "-p", "Do {input}"])
    assert code == 0 and "3 done, 0 failed" in o and len(S.requests) == 2 and not (tmp_path / "o.jsonl.progress.jsonl").exists()
    assert [json.loads(l)["output"] for l in out.read_text().splitlines()] == ["A", "echo: Do b", "echo: Do c"]
    (tmp_path / "in.csv").write_text("name\nAmina\n"); run(ow, ["batch", "--in", str(tmp_path / "in.csv"), "--out", str(tmp_path / "o.csv"), "-p", "Hi {name}"])
    assert "echo: Hi Amina" in (tmp_path / "o.csv").read_text()
    run(ow, ["batch", "--in", str(tmp_path / "in.txt"), "--out", str(tmp_path / "o.txt"), "--fresh"]); assert (tmp_path / "o.txt").read_text().split() == ["echo:", "a", "echo:", "b", "echo:", "c"]

def test_run_workflow_command(ow, tmp_path):
    p = tmp_path / "f.json"; p.write_text(json.dumps({"inputs": {"who": {"default": "Amina"}}, "steps": [{"id": "a", "use": "ask", "prompt": "hi {{inputs.who}}"}, {"id": "w", "use": "write", "path": "r.txt", "content": "{{a.text}}"}]}))
    code, out, _ = run(ow, ["run", str(p), "-i", "who=Juma"]); assert code == 0 and (tmp_path / "r.txt").read_text() == "echo: hi Juma"
    code, _, err = run(ow, ["run", str(p)]); assert code == 1 and "already exists" in err
    code, _, _ = run(ow, ["run", str(p), "--overwrite"]); assert code == 0
    n = len(S.requests); code, out, err = run(ow, ["run", str(p), "--dry-run"]); assert "Dry run" in out and len(S.requests) == n and "would run a (ask)" in err
    assert run(ow, ["run", str(p), "-i", "novalue"])[0] == 1

def test_watch_processes_new_files_once(ow, tmp_path):
    src, out = tmp_path / "in", tmp_path / "out"; src.mkdir()
    (src / "a.txt").write_text("first"); (src / "b.bin").write_bytes(b"\0"); os.utime(src / "a.txt", (1, 1))
    (src / "link.txt").symlink_to(src / "a.txt")
    code, o, _ = run(ow, ["watch", str(src), "--recipe", "summarize", "--out", str(out), "--once"]); assert code == 0 and "a.txt ->" in o and "link.txt" not in o
    assert (out / "a.summarize.md").read_text().startswith("echo:")
    n = len(S.requests); run(ow, ["watch", str(src), "--recipe", "summarize", "--out", str(out), "--once"]); assert len(S.requests) == n      # unchanged: skipped
    (src / "a.txt").write_text("edited!"); os.utime(src / "a.txt", (5, 5)); run(ow, ["watch", str(src), "--recipe", "summarize", "--out", str(out), "--once"]); assert len(S.requests) == n + 1
    (src / "c.mp3").write_bytes(wav_bytes()); os.utime(src / "c.mp3", (1, 1))
    code, o, _ = run(ow, ["watch", str(src), "--recipe", "notes", "--out", str(out), "--once"]); assert "c.mp3 ->" in o and (out / "c.notes.md").exists()
    assert run(ow, ["watch", str(tmp_path / "nope"), "--recipe", "summarize", "--out", str(out), "--once"])[0] == 1

def test_models_datasets_doctor_config(ow, tmp_path, monkeypatch, base_url):
    code, out, _ = run(ow, ["models"]); assert "exa-sage" in out and "chelone" in out and "aletheia" in out
    code, out, _ = run(ow, ["datasets"]); assert "theo" in out and "CC BY 4.0" in out
    code, out, _ = run(ow, ["doctor"]); assert code == 0 and "3 models" in out and KEY not in out and "…cdef" in out
    code, out, _ = run(O.Openwist(api_key="exa_sk_bad_bad_bad_bad_1", base_url=base_url), ["doctor"]); assert code == 1 and "refused the key" in out
    monkeypatch.setenv("OPENWIST_CONFIG_DIR", str(tmp_path / "cfg")); monkeypatch.delenv("OPENWIST_API_KEY", raising=False)
    code, out, _ = run(ow, ["config"]); assert "saved key: not set" in out

def test_login_logout_store_key_privately(ow, tmp_path, monkeypatch):
    monkeypatch.setenv("OPENWIST_CONFIG_DIR", str(tmp_path / "cfg"))
    code, out, _ = run(ow, ["login"], pipe(KEY + "\n")); p = tmp_path / "cfg" / "config.json"
    assert code == 0 and json.loads(p.read_text())["api_key"] == KEY and KEY not in out
    if os.name == "posix": assert stat.S_IMODE(p.stat().st_mode) == 0o600
    code, _, err = run(ow, ["login"], pipe("short\n")); assert code == 1 and "does not look like" in err
    code, out, _ = run(ow, ["config"]); assert KEY not in out and "…cdef" in out
    run(ow, ["logout"]); assert "api_key" not in json.loads(p.read_text())

def test_stored_key_is_used_by_default_client(monkeypatch, base_url, tmp_path):
    monkeypatch.delenv("OPENWIST_API_KEY", raising=False); monkeypatch.setenv("OPENWIST_CONFIG_DIR", str(tmp_path)); monkeypatch.setenv("OPENWIST_BASE_URL", base_url)
    (tmp_path / "config.json").write_text(json.dumps({"api_key": KEY}))
    out = io.StringIO(); assert main(["ask", "hi"], stdin=TTY(), stdout=out, stderr=io.StringIO()) == 0 and out.getvalue() == "echo: hi\n"
    assert main(["--version"], stdout=out, stderr=io.StringIO()) == 0
