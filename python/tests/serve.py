"""Stand-alone test server for other languages' SDK tests (the JavaScript suite spawns this).

    python3 serve.py [--port N]       prints {"port": N, "key": "..."} once it is ready

It is the same app the Python tests use (scripted chat + models, and the real v1_media gateway module),
plus a control API under /control:
    POST /control/reset                   forget everything
    POST /control/script   [step, ...]    queue chat responses; a step is ["ok", text], ["ok", text, "midstream-error"],
                                          or ["status", code, error_code, message, {headers}]
    POST /control/credit   {"left": bool} switch the "no credit left" state
    POST /control/fail     {"media": "image"|null}
    GET  /control/requests                every chat request seen: [{"headers":..., "body":...}]
    GET  /control/media                   recorded tts / stt / search / image calls
"""
import argparse, json, socket, sys, threading, time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import uvicorn
from starlette.responses import JSONResponse
from starlette.routing import Route
import conftest as C

S = C.S


async def reset(request): S.reset(); return JSONResponse({"ok": True})
async def script(request): S.script.extend(await request.json()); return JSONResponse({"ok": True})
async def credit(request): S.credit_left = bool((await request.json())["left"]); return JSONResponse({"ok": True})
async def fail(request): S.fail_media = (await request.json()).get("media"); return JSONResponse({"ok": True})
async def requests_(request): return JSONResponse([{"headers": h, "body": b, "path": p} for (_m, p, h, b) in S.requests])
async def media(request): return JSONResponse({k: [list(x) if isinstance(x, tuple) else x for x in v] for k, v in S.media.items()})


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--port", type=int, default=0); a = ap.parse_args()
    app = C.make_app([Route("/control/reset", reset, methods=["POST"]), Route("/control/script", script, methods=["POST"]),
                      Route("/control/credit", credit, methods=["POST"]), Route("/control/fail", fail, methods=["POST"]),
                      Route("/control/requests", requests_), Route("/control/media", media)])
    port = a.port
    if not port:
        s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error"))
    t = threading.Thread(target=server.run, daemon=True); t.start()
    for _ in range(200):
        try: socket.create_connection(("127.0.0.1", port), 0.1).close(); break
        except OSError: time.sleep(0.05)
    print(json.dumps({"port": port, "key": C.KEY}), flush=True)
    try:
        sys.stdin.read()            # run until the parent closes our stdin
    except KeyboardInterrupt:
        pass
    server.should_exit = True; t.join(5)


if __name__ == "__main__":
    main()
