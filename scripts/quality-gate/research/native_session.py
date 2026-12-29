"""Isolated public-data CLI trial. Run under a limited, exclusive Linux scope.

The authenticated provider stays on the initiating computer. One synchronous
HTTP request at a time is relayed as bounded frames over SSH stdio. No TCP
listeners, proxy headers, arbitrary endpoints or command strings.
"""
import base64
import hashlib
import http.server
import json
import os
from pathlib import Path
import re
import secrets
import signal
import socketserver
import subprocess
import sys
import tempfile
import threading

if __name__ == "__main__" and sys.flags.isolated:
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from native_policy import OUTPUT, Policy

COMMAND = "python -I -B /work/input/analysis.py"
TOOLS = ["ResearchStudy", "Read", "Write", "Bash"]
NAME = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,110}\.(?:md|txt|csv|tsv|json|py)")
DATA = re.compile(r"(?:[a-zA-Z0-9][a-zA-Z0-9_-]*/){0,3}[a-zA-Z0-9][a-zA-Z0-9_.-]*\.(?:npz|nc|csv|tsv)")
LIMIT = 2 * 1024 * 1024


def receive(stream, limit=LIMIT):
    line = stream.readline(limit + 1)
    if len(line) > limit or not line.endswith(b"\n"):
        raise ValueError("Invalid frame")
    row = json.loads(line)
    if not isinstance(row, dict):
        raise ValueError("Frame must be an object")
    return row


def send(row, stream=None):
    dest = stream if stream is not None else sys.stdout.buffer
    dest.write(json.dumps(row, separators=(",", ":")).encode() + b"\n")
    dest.flush()


def encode(data):
    return base64.b64encode(data).decode("ascii")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def prepare(root, work, spec):
    files, data = spec["files"], spec["data"]
    if not 1 <= len(files) <= 24 or "analysis.py" not in files or len(data) > 12:
        raise ValueError("Missing approved program or invalid inventory")
    for part in ("input", "data", "out", "channel"):
        (work / part).mkdir(mode=0o700)
    reads = set()
    for name, item in files.items():
        if not NAME.fullmatch(name) or name.endswith(".py") and name != "analysis.py":
            raise ValueError("Invalid public file")
        raw = base64.b64decode(item["body"], validate=True)
        if not 0 < len(raw) <= 131072 or "\0" in raw.decode() or digest(raw) != item["sha256"]:
            raise ValueError("Public file mismatch")
        (work / "input" / name).write_bytes(raw)
        reads.add("/work/input/" + name)
    # Data never crosses the relay. Mount only immutable snapshots of the
    # approved local files. Never let a model-provided path select an input.
    base = root / "bench" / "public" / "data"
    remaining = 128 * 1024 * 1024
    for name, expected in data.items():
        src = base / name
        if (not DATA.fullmatch(name) or src.resolve() != src or not src.is_file()
                or not 0 < src.stat().st_size <= remaining):
            raise ValueError("Invalid public dataset")
        raw = src.read_bytes()
        remaining -= len(raw)
        if remaining < 0 or digest(raw) != expected:
            raise ValueError("Public data mismatch")
        dest = work / "data" / name
        dest.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        dest.write_bytes(raw)
    return Policy(reads, COMMAND)


def outputs(work, count):
    res = {}
    for f in (work / "out").iterdir():
        if (len(res) >= min(6, count) or not OUTPUT.fullmatch("/work/out/" + f.name)
                or f.is_symlink() or not f.is_file() or f.stat().st_nlink != 1 or f.stat().st_size > 131072):
            raise ValueError("Unexpected output")
        raw = f.read_bytes()
        if not raw or "\0" in raw.decode():
            raise ValueError("Unexpected file contents")
        res[f.name] = {"body": encode(raw), "sha256": digest(raw)}
    if len(res) != count:
        raise ValueError("Missing output")
    return res


class Relay(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        size = int(self.headers.get("content-length", 0))
        if (not 0 < size <= LIMIT or self.path.split("?")[0] != "/v1/messages"
                or self.headers.get("x-api-key") != self.server.nonce):
            self.send_error(403)
            return
        body = self.rfile.read(size)
        if len(body) != size:
            raise ValueError("Incomplete request")
        send({"type": "request", "body": encode(body)})
        reply = receive(sys.stdin.buffer, 3 * LIMIT)
        if reply.get("type") != "response" or reply.get("status") not in (200, 400):
            raise ValueError("Invalid response")
        raw = base64.b64decode(reply["body"], validate=True)
        self.send_response(reply["status"])
        self.send_header("Content-Type", "text/event-stream" if reply.get("sse") else "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)



def invocation(spec, nonce):
    model, turns, cap = spec["model"], spec["maxTurns"], spec["outputCap"]
    if (not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._:/+-]{0,159}", model) or type(turns) is not int
            or type(cap) is not int or not 1 <= turns <= 24 or not 1 <= cap <= 16384 or turns * cap > 196608):
        raise ValueError("Invalid model or budget")
    env = {
        "NODE_ENV": "production", "CALLER_DIR": "/work/input", "CLAUDE_CODE_SUBPROCESS_ENV_SCRUB": "1",
        # TaskOutput is unavailable here. A timeout must finish the foreground
        # attempt instead of returning a background job that cannot be polled.
        "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS": "1",
        "ANTHROPIC_BASE_URL": "http://127.0.0.1", "ANTHROPIC_UNIX_SOCKET": "/channel/api.sock",
        "ANTHROPIC_API_KEY": nonce, "ENABLE_TOOL_SEARCH": "false", "CLOUDSPIRE_SKIP_DOTENV": "1",
        "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1", "CLAUDE_CODE_LOCAL_SKIP_REMOTE_PREFETCH": "1",
        "DISABLE_AUTOUPDATER": "1", "DISABLE_TELEMETRY": "1", "DISABLE_ERROR_REPORTING": "1",
        "CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS": "1", "CLAUDE_CODE_MAX_OUTPUT_TOKENS": str(cap),
        "CLAUDE_CODE_MANAGED_SETTINGS_PATH": "/tmp/managed", "BUN_CONFIG_AUTO_INSTALL": "disable",
        "BUN_RUNTIME_TRANSPILER_CACHE_PATH": "/tmp/transpiler", "GIT_CONFIG_NOSYSTEM": "1",
    }
    for key, value in spec.get("controls", {}).items():
        if (not re.fullmatch(r"ANTHROPIC_DEFAULT_(?:FABLE|OPUS|SONNET|HAIKU)_MODEL(?:_SUPPORTED_CAPABILITIES)?", key)
                or (value != model if key.endswith("_MODEL") else not re.fullmatch(r"[a-z_,]{1,256}", value))):
            raise ValueError("Invalid controls")
        env[key] = value
    settings = {"permissions": {"ask": TOOLS[1:]}, "sandbox": {"autoAllowBashIfSandboxed": False}}
    return env, [
        "/engine/bun", "--no-env-file", "--feature=TRANSCRIPT_CLASSIFIER", "--feature=POWERSHELL_AUTO_MODE",
        "--preload", "/app/preload.ts", "/app/src/entrypoints/cli.tsx", "--print", "--model", model,
        "--thinking", "disabled", "--disable-slash-commands", "--no-session-persistence", "--strict-mcp-config",
        "--tools", ",".join(TOOLS), "--allowedTools", "ResearchStudy", "--permission-mode", "default",
        "--settings", json.dumps(settings), "--max-turns", str(turns), "--permission-prompt-tool", "stdio",
        "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
    ]


def run_cli(argv, prompt, policy):
    # Do not retain transcripts, environment variables or API error bodies.
    seen = False
    runs = []
    child = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                             stderr=subprocess.DEVNULL, start_new_session=True)
    try:
        send({"type": "user", "message": {"role": "user", "content": prompt},
              "parent_tool_use_id": None, "session_id": ""}, child.stdin)
        while True:
            row = receive(child.stdout)
            if row["type"] == "system" and row.get("subtype") == "init":
                if seen or sorted(row["tools"]) != sorted(TOOLS):
                    raise ValueError("Unexpected CLI tools")
                seen = True
            response = policy.accept(row)
            if response is not None:
                send(response, child.stdin)
            if policy.summary()["successfulRuns"] > len(runs):
                output = row["tool_use_result"]["stdout"].encode()
                if len(output) > 131072:
                    raise ValueError("Excessive program output")
                runs.append({"body": encode(output), "sha256": digest(output)})
            if row["type"] == "result":
                break
        child.stdin.close()
        status = child.wait(timeout=15)
        if not seen or status != 0:
            raise ValueError("CLI incomplete")
        return runs
    finally:
        if child.poll() is None:
            child.kill()
            child.wait()
        child.stdin.close()
        child.stdout.close()


def expired(*args):
    raise TimeoutError


def main():
    from native_sandbox import make_command

    class Server(socketserver.UnixStreamServer):
        failed = False

        def handle_error(self, *args):
            self.failed = True

    os.umask(0o077)
    root = Path.cwd().resolve()
    stage = "start"
    policy = None
    signal.signal(signal.SIGALRM, expired)
    signal.alarm(30)
    try:
        spec = receive(sys.stdin.buffer)
        if (spec.get("type") != "start" or type(spec.get("seconds")) is not int or not 15 <= spec["seconds"] <= 900
                or not isinstance(spec["prompt"], str) or not 1 <= len(spec["prompt"]) <= 32768):
            raise ValueError("Invalid request")
        signal.alarm(spec["seconds"])
        nonce = secrets.token_hex(24)
        env, args = invocation(spec, nonce)
        stage = "inputs"
        with tempfile.TemporaryDirectory(dir=root / "tmp", prefix="trial-") as path:
            work = Path(path)
            policy = prepare(root, work, spec)
            stage = "sandbox"
            argv = make_command(root, work, env, args)
            with Server(str(work / "channel" / "api.sock"), Relay) as server:
                server.nonce = nonce
                threading.Thread(target=server.serve_forever, daemon=True).start()
                stage = "cli"
                try:
                    runs = run_cli(argv, spec["prompt"], policy)
                finally:
                    if server.failed:
                        stage = "relay"
                    if sys.exc_info()[0] is None:
                        server.shutdown()
                if server.failed:
                    raise ValueError("Transport error")
            stage = "output"
            summary = policy.summary()
            files = outputs(work, summary["filesCreated"])
            send({"type": "done", "summary": summary, "answer": policy.answer, "files": files, "runs": runs})
    except Exception as exc:
        send({"type": "failed", "stage": "timeout" if isinstance(exc, TimeoutError) else stage,
              "summary": policy.summary() if policy else None})
        return 1
    finally:
        signal.alarm(0)
    return 0


if __name__ == "__main__":
    sys.exit(main())
