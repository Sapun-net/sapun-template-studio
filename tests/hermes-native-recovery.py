"""Real Hermes: a lost Studio client can be recovered by receipt and stopped by the same session (PR #14 P1 recovery path)."""
import atexit
import http.server
import json
import os
import queue
import signal
import socket
import subprocess
import tempfile
import threading
import time
from pathlib import Path

source = Path(os.environ.get("STUDIO_HERMES_CHECKOUT", Path.home() / ".hermes/hermes-agent")).resolve()
python = Path(os.environ.get("STUDIO_HERMES_PYTHON", source / ".venv/bin/python"))
bridge = Path(__file__).resolve().parents[1] / "src/hermes-control.py"
if not python.is_file():
    raise SystemExit("Set STUDIO_HERMES_CHECKOUT and STUDIO_HERMES_PYTHON to the installed Hermes checkout.")

sandbox = tempfile.TemporaryDirectory(prefix="studio-native-recovery-")
root = Path(sandbox.name)
profile = root / "profile"
worktree = root / "checkout"
profile.mkdir()
worktree.mkdir()
prompt = root / "prompt.txt"
prompt.write_text("STUDIO_NATIVE_ONLY. Start the test terminal process and wait.")
model_calls = []


class Provider(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def send_json(self, value):
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(value).encode())

    def do_GET(self):
        self.send_json({"object": "list", "data": [{"id": "deepseek-flash", "object": "model"}]})

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))))
        main = any(item.get("role") == "user" and str(item.get("content")).startswith("STUDIO_NATIVE_ONLY")
                   for item in request.get("messages", []))
        if request.get("stream") and main:
            model_calls.append(self.path)
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            try:
                self.stream_turn(len(model_calls))
            except (BrokenPipeError, ConnectionResetError):
                pass
            return
        self.send_json({"id": "fixture", "object": "chat.completion", "created": 0,
                        "model": "deepseek-flash", "choices": [{"index": 0, "finish_reason": "stop",
                        "message": {"role": "assistant", "content": "Fixture answer."}}],
                        "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}})

    def stream_turn(self, turn):
        if turn == 1:
            tool = {"index": 0, "id": "call_fixture", "type": "function",
                    "function": {"name": "terminal", "arguments": json.dumps({"command": "sleep 45", "background": True})}}
            frames = [({"role": "assistant", "tool_calls": [tool]}, "tool_calls")]
        else:
            if turn == 2:
                for _ in range(240):
                    self.wfile.write(b": waiting\n\n")
                    self.wfile.flush()
                    time.sleep(0.3)
            frames = [({"role": "assistant", "content": "Fixture answer."}, None), ({}, "stop")]
        for delta, reason in frames:
            frame = {"id": "fixture", "object": "chat.completion.chunk", "created": 0, "model": "deepseek-flash",
                     "choices": [{"index": 0, "delta": delta, "finish_reason": reason}]}
            self.wfile.write(("data: " + json.dumps(frame) + "\n\n").encode())
        self.wfile.write(b"data: [DONE]\n\n")
        self.wfile.flush()


provider = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Provider)
threading.Thread(target=provider.serve_forever, daemon=True).start()
base = f"http://127.0.0.1:{provider.server_port}/v1"
profile.joinpath(".env").write_text("DEEPSEEK_API_KEY=sk-studio-test-placeholder\n")
profile.joinpath("config.yaml").write_text(f"model:\n  default: deepseek-flash\n  provider: deepseek\n  base_url: {base}\n")
isolated_env = {"HOME": str(root), "HERMES_HOME": str(profile), "PATH": os.environ["PATH"],
                "USER": os.environ.get("USER", ""), "TMPDIR": str(root), "PYTHONDONTWRITEBYTECODE": "1",
                "HERMES_DISABLE_LAZY_INSTALLS": "1"}

with socket.socket() as listener:
    listener.bind(("127.0.0.1", 0))
    port = listener.getsockname()[1]

gateway_log = root / "gateway.log"
with gateway_log.open("w") as log:
    gateway = subprocess.Popen(
        [str(python), "-B", "-c", f"import sys; sys.path.insert(0, {str(source)!r}); "
         f"from hermes_cli.web_server import start_server; start_server(port={port}, open_browser=False, headless=True)"],
        stdout=log, stderr=log, env=isolated_env, cwd=worktree,
    )


def stop_gateway():
    if gateway.poll() is None:
        gateway.terminate()
        try:
            gateway.wait(timeout=8)
        except subprocess.TimeoutExpired:
            gateway.kill()
            gateway.wait()


atexit.register(stop_gateway)
for _ in range(100):
    if gateway.poll() is not None:
        raise RuntimeError(gateway_log.read_text())
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.15):
            break
    except OSError:
        time.sleep(0.15)
else:
    raise RuntimeError("The isolated gateway did not bind.")

command = [str(python), "-B", str(bridge), str(source), "--query-file", str(prompt),
           "--provider", "deepseek", "--model", "deepseek-flash", "--reasoning", "low",
           "--toolsets", "terminal,file", "--in", str(worktree), "--base-url", base]
events = queue.Queue()
first_log = root / "bridge.log"
with first_log.open("w") as log:
    first = subprocess.Popen(command, env=isolated_env, cwd=worktree, stdout=subprocess.PIPE, stderr=log, text=True)


def read_first():
    for line in first.stdout:
        try:
            events.put(json.loads(line))
        except json.JSONDecodeError:
            continue


threading.Thread(target=read_first, daemon=True).start()
session = admission = background_pid = None


def ledger(session_id):
    import sqlite3
    path = profile / "state.db"
    if not path.exists():
        return "no-ledger"
    with sqlite3.connect(path.as_uri() + "?mode=ro", uri=True) as db:
        row = db.execute("SELECT ended_at FROM sessions WHERE id = ?", (session_id,)).fetchone()
    return "missing" if row is None else ("open" if row[0] is None else "ended")


def inspect(*extra):
    done = subprocess.run([str(python), "-B", str(bridge), str(source), "--inspect-session", session,
                           "--admission", admission, *extra], env=isolated_env, cwd=worktree,
                          capture_output=True, text=True, timeout=40)
    return done.returncode, [json.loads(line) for line in done.stdout.splitlines() if line.startswith("{")]


try:
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline and not (len(model_calls) == 2 and background_pid and admission):
        try:
            event = events.get(timeout=0.3)
        except queue.Empty:
            assert first.poll() is None, first_log.read_text()
            continue
        if event.get("type") == "session":
            session = event["session_id"]
        elif event.get("type") == "admission":
            admission = event["admission_id"]
        elif event.get("type") == "tool_result" and event.get("name") == "terminal":
            background_pid = json.loads(event["output"]).get("pid")
    assert session and admission and background_pid, (session, admission, background_pid)
    # The Studio client is lost while the model turn is still running at the gateway.
    first.kill()
    first.wait(timeout=5)
    state = ledger(session)
    assert state in {"open", "missing", "no-ledger"}, f"a running session must not look ended: {state}"
    # P1: a legacy run whose Hermes session is still open must not pass the Studio quiescence check.
    root_dir = Path(__file__).resolve().parents[1]
    gate = subprocess.run(["node", "-e", "import(process.argv[1]).then((m)=>console.log(JSON.stringify(m.hermesSessionsEnded([process.argv[2]], process.argv[3]))))",
                           str(root_dir / "src/agent-quiescence.js"), session, str(profile)],
                          capture_output=True, text=True, timeout=20)
    verdict = json.loads(gate.stdout)
    assert verdict["ok"] is False, verdict
    code, found = inspect()
    assert code == 1, (code, found)
    assert not any(item.get("type") == "settled" and item.get("confirmed") for item in found), found
    os.kill(background_pid, 0)  # nothing was stopped by merely looking
    assert len(model_calls) == 2, model_calls
    # Recovery by receipt, then a scoped stop of exactly this session.
    code, found = inspect("--stop")
    settled = [item for item in found if item.get("type") == "settled"]
    assert code == 0 and settled and settled[-1]["confirmed"] and settled[-1]["outcome"] == "cancelled", (code, found)
    time.sleep(1)
    try:
        os.kill(background_pid, 0)
    except ProcessLookupError:
        pass
    else:
        raise AssertionError("The registered background process survived the confirmed stop.")
    time.sleep(2)
    assert len(model_calls) == 2, model_calls
    print(f"Hermes recovery: lost client, receipt inspection (unconfirmed while running), scoped stop, process exit and provider silence verified; ledger while running={state}, after stop={ledger(session)}.")
finally:
    if first.poll() is None:
        first.kill()
    stop_gateway()
    provider.shutdown()
