import json
from pathlib import Path
import pytest
import openwist as O
from openwist.workflow import fill, WorkflowError
from conftest import S, wav_bytes

def wf(ow, steps, tmp_path, inputs=None, **kw):
    spec = {"name": "t", "inputs": inputs or {}, "steps": steps}
    return ow.workflows.load(spec, workdir=tmp_path, **kw)

def test_meeting_notes_end_to_end(ow, tmp_path):
    (tmp_path / "call.wav").write_bytes(wav_bytes())
    w = wf(ow, [{"id": "t", "use": "transcribe", "file": "{{inputs.audio}}"},
                {"id": "n", "use": "ask", "prompt": "Summarise:\n{{t.text}}", "system": "Be brief."},
                {"id": "w", "use": "write", "path": "out/notes.md", "content": "# Notes\n{{n.text}}"}],
           tmp_path, {"audio": {"required": True}})
    res = w.run({"audio": "call.wav"})
    assert (tmp_path / "out" / "notes.md").read_text().startswith("# Notes\necho: Summarise:\nHello from the recording")
    assert res.w.path == str((tmp_path / "out" / "notes.md").resolve()) and res.n.text.startswith("echo:")

def test_fill_keeps_types_for_whole_placeholders_and_stringifies_embedded():
    scope = {"a": {"list": [1, 2], "s": "x"}, "n": 5}
    assert fill("{{a.list}}", scope) == [1, 2] and fill("{{ n }}", scope) == 5 and fill("v={{n}} {{a.list}}", scope) == "v=5 [1, 2]"
    assert fill({"k": ["{{a.s}}"]}, scope) == {"k": ["x"]}
    with pytest.raises(WorkflowError, match="not available"): fill("{{nope.x}}", scope)

def test_templates_cannot_reach_environment_or_python(ow, tmp_path, monkeypatch):
    monkeypatch.setenv("SECRET_TOKEN", "hunter2")
    for expr in ["{{env.SECRET_TOKEN}}", "{{inputs.__class__}}", "{{os.environ}}"]:
        with pytest.raises(WorkflowError): wf(ow, [{"id": "a", "use": "set", "values": {"v": expr}}], tmp_path).run()

def test_validation_lists_every_problem(ow, tmp_path):
    with pytest.raises(WorkflowError) as e:
        wf(ow, [{"use": "shell", "cmd": "rm -rf /"}, {"id": "a", "use": "ask"}, {"id": "a", "use": "ask", "prompt": "x", "bogus": 1},
                {"id": "inputs", "use": "set", "values": {}}], tmp_path)
    m = str(e.value); assert "unknown 'use' 'shell'" in m and "'prompt' is required" in m and "duplicate id" in m and "unknown field 'bogus'" in m and "'id' must be" in m
    for bad in [{}, {"steps": []}, {"steps": "x"}]:
        with pytest.raises(WorkflowError): ow.workflows.load(bad)

def test_no_step_can_run_programs(ow):
    from openwist.workflow import STEP_FIELDS
    assert not {"shell", "run", "exec", "python", "http", "fetch"} & set(STEP_FIELDS)

def test_inputs_required_default_and_unknown(ow, tmp_path):
    w = wf(ow, [{"id": "a", "use": "set", "values": {"v": "{{inputs.who}}"}}], tmp_path, {"who": {"default": "world"}, "req": {"required": True}})
    with pytest.raises(WorkflowError, match="'req' is required"): w.run()
    assert w.run({"req": 1}).a.v == "world"
    with pytest.raises(WorkflowError, match="Unknown input: zzz"): w.run({"req": 1, "zzz": 2})

def test_files_are_confined_to_the_working_folder(ow, tmp_path):
    outside = tmp_path.parent / "outside.txt"; outside.write_text("secret")
    work = tmp_path / "work"; work.mkdir()
    for step in [{"id": "r", "use": "read", "path": "../outside.txt"}, {"id": "r", "use": "read", "path": str(outside)},
                 {"id": "w", "use": "write", "path": "../pwn.txt", "content": "x"}, {"id": "w", "use": "write", "path": "/tmp/pwn.txt", "content": "x"}]:
        with pytest.raises(WorkflowError, match="outside the working folder"): wf(ow, [step], work).run()
    (work / "link").symlink_to(outside)
    with pytest.raises(WorkflowError, match="outside"): wf(ow, [{"id": "r", "use": "read", "path": "link"}], work).run()
    assert not (tmp_path.parent / "pwn.txt").exists()
    assert wf(ow, [{"id": "r", "use": "read", "path": str(outside)}], work, allow_outside=True).run().r.text == "secret"

def test_write_never_overwrites_by_default(ow, tmp_path):
    (tmp_path / "a.txt").write_text("keep")
    with pytest.raises(WorkflowError, match="already exists"): wf(ow, [{"id": "w", "use": "write", "path": "a.txt", "content": "new"}], tmp_path).run()
    assert (tmp_path / "a.txt").read_text() == "keep"
    wf(ow, [{"id": "w", "use": "write", "path": "a.txt", "content": "+more", "append": True}], tmp_path).run()
    assert (tmp_path / "a.txt").read_text() == "keep+more"
    wf(ow, [{"id": "w", "use": "write", "path": "a.txt", "content": "new", "overwrite": True}], tmp_path).run()
    wf(ow, [{"id": "w", "use": "write", "path": "a.txt", "content": "g"}], tmp_path, overwrite=True).run()
    assert (tmp_path / "a.txt").read_text() == "g"

def test_map_over_glob_runs_each_file(ow, tmp_path):
    for n in "abc": (tmp_path / f"{n}.txt").write_text(f"text {n}")
    (tmp_path / "skip.md").write_text("no")
    w = wf(ow, [{"id": "each", "use": "map", "over": {"glob": "*.txt"}, "as": "f", "steps": [
        {"id": "r", "use": "read", "path": "{{f}}"}, {"id": "s", "use": "summarize", "text": "{{r.text}}"},
        {"id": "w", "use": "write", "path": "sum/out.md", "content": "{{s.text}}", "append": True}]}], tmp_path)
    res = w.run(); assert res.each.count == 3 and len(res.each["items"]) == 3
    assert (tmp_path / "sum" / "out.md").read_text().count("echo:") == 3

def test_map_over_list_input_and_limits(ow, tmp_path):
    w = wf(ow, [{"id": "m", "use": "map", "over": "{{inputs.names}}", "steps": [{"id": "a", "use": "ask", "prompt": "hi {{item}}"}]}], tmp_path, {"names": {}})
    r = w.run({"names": ["Amina", "Juma"]}); assert [i.a.text for i in r.m["items"]] == ["echo: hi Amina", "echo: hi Juma"]
    with pytest.raises(WorkflowError, match="at most 1000"): w.run({"names": ["x"] * 1001})
    with pytest.raises(WorkflowError): wf(ow, [{"id": "m", "use": "map", "over": ["x"], "as": "bad name", "steps": [{"use": "set", "values": {}}]}], tmp_path).run()

def test_map_nesting_depth_limit(ow, tmp_path):
    inner = {"use": "set", "values": {"a": 1}}
    for _ in range(4): inner = {"use": "map", "over": ["x"], "steps": [inner]}
    with pytest.raises(WorkflowError, match="too deeply"): wf(ow, [inner], tmp_path)

def test_dry_run_calls_nothing_writes_nothing_but_still_checks_paths(ow, tmp_path):
    steps = [{"id": "a", "use": "ask", "prompt": "x"}, {"id": "w", "use": "write", "path": "o.txt", "content": "{{a.text}}"}]
    logs = []; w = wf(ow, steps, tmp_path, log=logs.append); w.run(dry_run=True)
    assert S.requests == [] and not (tmp_path / "o.txt").exists() and logs == ["would run a (ask)", "would run w (write)"]
    with pytest.raises(WorkflowError, match="outside"): wf(ow, [{"id": "w", "use": "write", "path": "../x", "content": "c"}], tmp_path).run(dry_run=True)

def test_step_failure_names_the_step_and_keeps_status(ow, tmp_path):
    S.script.append(("status", 402, "insufficient_credit", "No credit left."))
    with pytest.raises(WorkflowError) as e: wf(ow, [{"id": "q", "use": "ask", "prompt": "x"}], tmp_path).run()
    assert "q (ask) failed" in str(e.value) and e.value.status == 402

def test_search_image_speech_extract_classify_translate_steps(ow, tmp_path):
    res = wf(ow, [{"id": "s", "use": "search", "query": "kenya", "max_results": 2}, {"id": "i", "use": "image", "prompt": "a lion", "dir": "pics"},
                  {"id": "v", "use": "speech", "text": "Habari", "path": "talk.wav", "voice": "diana", "lang": "sw"}], tmp_path).run()
    assert len(res.s.results) == 2 and (tmp_path / "pics" / "a-lion.png").exists() and (tmp_path / "talk.wav").read_bytes()[:4] == b"RIFF"
    S.script += [("ok", '{"x": 1}')]
    r2 = wf(ow, [{"id": "e", "use": "extract", "text": "t", "fields": {"x": "number"}}], tmp_path).run(); assert r2.e.data.x == 1
    S.script += [("ok", "b")]
    assert wf(ow, [{"id": "c", "use": "classify", "text": "t", "labels": ["a", "b"]}], tmp_path).run().c.label == "b"

def test_load_from_file_uses_its_folder_and_rejects_bad_json(ow, tmp_path):
    p = tmp_path / "flow.json"; p.write_text(json.dumps({"steps": [{"id": "w", "use": "write", "path": "made.txt", "content": "hi"}]}))
    ow.workflows.run(p); assert (tmp_path / "made.txt").read_text() == "hi"
    p.write_text("{oops"); 
    with pytest.raises(WorkflowError, match="not valid JSON"): ow.workflows.load(p)
