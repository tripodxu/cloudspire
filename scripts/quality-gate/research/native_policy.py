"""Single-run gate for the native CLI SDK stream, with no I/O.

The host must isolate the process, pin the read-only inputs and interpreter,
start with an empty private output directory, and force Read/Write/Bash to ask.
Stop the child on any protocol error. Never persist incoming frames.
"""

import hashlib
import json
import re
from collections import Counter
from dataclasses import dataclass


TOOLS = ("Read", "Write", "Bash", "ResearchStudy")
STATUSES = {
    "inspect": ("idle", "working"),
    "plan": ("planned", "revise"),
    "compare": ("compatible", "conditional", "incompatible", "incomplete", "revise"),
    "series": ("computed", "revise"),
    "analyze": ("computed", "revise"),
    "review": ("reviewed", "partial", "revise"),
    "stage": ("staged", "revise"),
}
VERDICTS = ("supported", "refuted", "inconclusive", "blocked")
OUTPUT = re.compile(r"/work/out/[^\W_][\w .()+-]{0,115}\.(?:md|txt|csv|tsv|py)")
NUMBERED = re.compile(r"^ *(\d+)[→\t](.*)$")


def _id(value):
    if not isinstance(value, str) or not value or len(value) > 512:
        raise ValueError("Malformed SDK identifier")
    return value


def _digest(text):
    return hashlib.sha256(text.encode()).digest()


def _trial_key(fields):
    if not isinstance(fields, dict):
        return None
    objective, source, step, parent = (fields.get(k) for k in ("objective", "source", "step", "parent"))
    if (not isinstance(objective, str) or not re.fullmatch("[a-zA-Z0-9_-]{1,24}", objective)
            or not isinstance(source, str) or not re.fullmatch("[a-f0-9]{24}", source)
            or step not in ("control", "repair", "sensitivity", "replication")):
        return None
    if step == "control":
        if "parent" in fields:
            return None
    elif not isinstance(parent, str) or not re.fullmatch("[a-f0-9]{24}", parent):
        return None
    return _digest(json.dumps([objective, source, step, parent]))


def _text(block):
    value = block.get("content")
    if isinstance(value, list) and len(value) == 1 and isinstance(value[0], dict) and value[0].get("type") == "text":
        value = value[0].get("text")
    return value if isinstance(value, str) else ""


@dataclass
class _Call:
    tool: str
    action: str
    event: dict
    announced: bool = False
    approved: bool | None = None
    success: bool | None = None
    path: str = ""
    digest: bytes | None = None
    offset: int = 1
    limit: int | None = None
    program_read: bool = False
    program_hash: str | None = None
    commands: int = 0
    trial_key: bytes | None = None


def _observe_trial(call, data):
    # ResearchStudy can return directly through the SDK. Never add trial to
    # STATUSES: that mapping also decides explicit permission requests.
    status = data.get("status")
    if status in ("revise", "incomplete", "unavailable") and "trial" not in data:
        call.event.update(operation="trial", status=status)
        return
    entry = data.get("trial")
    if status != "recorded" or _trial_key(entry) != call.trial_key:
        return
    step, state, repairs = entry["step"], entry.get("state"), entry.get("repairs")
    # The pinned command has no input argument or alternate invocation.
    # It cannot attest numerical reproduction or an independent replication.
    if (step == "replication" or state not in ("observed", "failed")
            or "verification" in entry or "reason" in entry
            or state == "observed" and "reproduce" in entry
            or type(repairs) is not int or repairs not in ((1, 2) if step == "repair" else (0,))):
        return
    call.event.update(operation="trial", status=status,
                      trial={"step": step, "state": state, "repairs": repairs})


def _whole_read(call, details, visible):
    # Mirror the two FileReadTool line formats. Metadata alone does not show
    # that a complete, untruncated program was visible to the model.
    file = details.get("file")
    if (details.get("type") != "text" or not isinstance(file, dict) or file.get("filePath") != call.path
            or details.get("truncated") or details.get("truncatedByBytes")
            or file.get("truncated") or file.get("truncatedByBytes")):
        return None
    start, n, total = (file.get(key) for key in ("startLine", "numLines", "totalLines"))
    if (any(type(value) is not int for value in (start, n, total)) or start != call.offset or start not in (0, 1)
            or n != total or n <= 0 or (call.limit is not None and n > call.limit)):
        return None
    lines = []
    for line in visible.replace("\r\n", "\n").split("\n"):
        match = NUMBERED.fullmatch(line)
        if match:
            if match[1] != str(start + len(lines)):
                return None
            lines.append(match[2])
    body = "\n".join(lines)
    if len(lines) == total and body.strip() and body == file.get("content"):
        return _digest(body)
    return None


def _linked_inspection(data, program_hash, commands):
    # The native tool emits newest first. Match a command to the older,
    # complete input receipt by its opaque id and the visible source digest.
    cards = data.get("receipts")
    if (not program_hash or data.get("status") not in ("idle", "working")
            or data.get("truncated") is not False or not isinstance(cards, list) or len(cards) > 32):
        return False
    ids = set()
    count, expected = 0, None
    linked = False
    for card in cards:
        uid = card.get("id") if isinstance(card, dict) else None
        if not isinstance(uid, str) or not re.fullmatch("[a-f0-9]{24}", uid) or uid in ids:
            return False
        ids.add(uid)
        if card.get("tool") == "Bash":
            count += 1
        if card.get("state") != "ok" or card.get("usable") is not True:
            continue
        if count == 1 and card.get("tool") == "Bash" and card.get("kind") == "command":
            expected = card.get("programRead")
        if (uid == expected and card.get("tool") == "Read" and card.get("kind") == "read"
                and card.get("complete") is True and card.get("generated") is False
                and card.get("sourceHash") == program_hash):
            linked = True
    # A page from before a rerun can contain the very same source hash.
    return linked and count == commands


class Policy:
    def __init__(self, reads: set[str], command: str, max_runs: int = 2):
        match = re.fullmatch(r"python -I -B (/work/input/[a-zA-Z0-9_][a-zA-Z0-9_.-]*\.py)", command)
        if not match or match[1] not in reads or type(max_runs) is not int or max_runs < 0:
            raise ValueError("Expected one selected program and a nonnegative execution limit")
        for path in reads:
            if (not path.startswith("/") or path.startswith("/work/out/") or "\\" in path
                    or any(c in path for c in "\r\n\0") or set(path[1:].split("/")) & {"", ".", ".."}):
                raise ValueError("Expected literal absolute input paths")
        self._reads = frozenset(reads)
        self._program, self._command, self._limit = match[1], command, max_runs
        self._calls: dict[str, _Call] = {}
        self._sequence = 0
        self._requests: set[str] = set()
        self._reserved: set[str] = set()
        self._saved: dict[str, bytes] = {}
        self._read_back: set[str] = set()
        self._approvals = []
        self._program_seen = self._linked = self._done = False
        self._read_hash = self._run_hash = None
        self._executions = self._runs = 0
        self._review = "missing"
        self._session = None
        self.answer = ""

    def _call(self, uid, name, args):
        name = name if name in TOOLS else "unknown"
        action = args.get("action") if name == "ResearchStudy" and isinstance(args, dict) else None
        action = action if isinstance(action, str) and action in STATUSES else ""
        call = self._calls.get(_id(uid))
        if call is None:
            # Either the permission request or announcement can arrive first.
            # Use one clock for starts and receipts, including overlapping calls.
            self._sequence += 1
            operation = action or ("unknown" if name == "ResearchStudy" else name.lower())
            call = self._calls[uid] = _Call(name, action, {
                "started": self._sequence, "tool": name, "operation": operation, "status": "pending"})
        if call.tool != name or call.action != action or call.success is not None:
            raise ValueError("Conflicting SDK tool use")
        return call

    def _allow(self, call, args):
        if call.tool == "ResearchStudy":
            return bool(call.action)
        if call.tool == "Bash":
            if (not self._program_seen or self._runs >= self._limit or args.get("command") != self._command
                    or set(args) - {"command", "description", "timeout", "run_in_background", "dangerouslyDisableSandbox"}
                    or args.get("run_in_background", False) is not False
                    or args.get("dangerouslyDisableSandbox", False) is not False
                    or not isinstance(args.get("description", ""), str)
                    or type(args.get("timeout", 1)) is not int or args.get("timeout", 1) < 1):
                return False
            self._runs += 1  # Reserve before replying, including parallel or failed calls.
            call.event["run"] = self._runs
            self._run_hash, self._linked = None, False
            return True
        path = args.get("file_path")
        if not isinstance(path, str):
            return False
        if call.tool == "Read":
            offset, limit = args.get("offset", 1), args.get("limit")
            if (path not in self._reads and path not in self._saved
                    or set(args) - {"file_path", "offset", "limit"}
                    or type(offset) is not int or offset < 0
                    or "limit" in args and (type(limit) is not int or limit < 1)):
                return False
            call.path, call.offset, call.limit = path, offset, limit
            if path == self._program:
                call.event["operation"] = "readProgram"
            elif path in self._saved:
                call.event["operation"] = "readback"
            return True
        if call.tool == "Write":
            text = args.get("content")
            if (set(args) != {"file_path", "content"} or not OUTPUT.fullmatch(path)
                    or len(self._reserved) >= 6 or path in self._reserved or not isinstance(text, str)
                    or not text.strip() or "\0" in text):
                return False
            try:
                if len(text.encode()) > 128 * 1024 or len(path.split("/")[-1].encode()) > 255:
                    return False
            except UnicodeEncodeError:
                return False
            self._reserved.add(path)
            call.path, call.digest = path, _digest(text)
            return True
        return False

    def _control(self, row):
        req = row.get("request")
        rid = _id(row.get("request_id"))
        if (rid in self._requests or not isinstance(req, dict) or req.get("subtype") != "can_use_tool"
                or not isinstance(req.get("input"), dict)):
            raise ValueError("Unexpected SDK control request")
        self._requests.add(rid)
        call = self._call(req.get("tool_use_id"), req.get("tool_name"), req["input"])
        if call.approved is not None:
            raise ValueError("Repeated SDK permission request")
        call.approved = (req.get("agent_id") is None and row.get("parent_tool_use_id") is None
                         and self._allow(call, req["input"]))
        self._approvals.append({"tool": call.tool, "allowed": call.approved})
        # The SDK interprets {} as the original validated input. Never return
        # a modified input, grant a persistent rule, or echo model arguments.
        verdict = ({"behavior": "allow", "updatedInput": {}} if call.approved else
                   {"behavior": "deny", "message": "Outside the approved operation for this run."})
        return {"type": "control_response", "response": {
            "subtype": "success", "request_id": rid, "response": verdict}}

    def _study(self, call, text, details):
        if call.action == "review":
            self._review = "invalid" if call.success else "error"
        if not call.success:
            return
        try:
            data = json.loads(text)
        except ValueError:
            return
        if call.trial_key is not None:
            if (call.approved is None and isinstance(data, dict) and data.get("action") == "trial"
                    and data == details):
                _observe_trial(call, data)
            return
        if not isinstance(data, dict) or data.get("action") != call.action:
            return
        status = data.get("status")
        if not call.action or (status != "unavailable" and status not in STATUSES[call.action]) or data != details:
            return
        call.event["status"] = status
        if isinstance(data.get("issues"), list):
            call.event["issueCount"] = len(data["issues"])
            if call.announced and call.action == "review" and status == "revise":
                conflicts = sum(isinstance(issue, dict) and issue.get("code") == "conflict" for issue in data["issues"])
                if conflicts:
                    call.event["conflictCount"] = conflicts
        if call.action == "review":
            for key in ("blocked", "readBack"):
                if type(data.get(key)) is int and 0 <= data[key] <= 256:
                    call.event[key] = data[key]
            rows = data.get("assessments")
            if isinstance(rows, list) and rows and all(isinstance(r, dict) and r.get("verdict") in VERDICTS for r in rows):
                call.event["verdicts"] = dict(Counter(r["verdict"] for r in rows))
        if call.action == "plan" and status == "planned":
            self._review = "missing"
        if call.action == "review" and status in ("reviewed", "partial", "revise"):
            self._review = status
        if call.action == "inspect":
            linked = (call.event.get("run") == self._runs
                      and _linked_inspection(data, call.program_hash, call.commands))
            call.event["programRead"] = linked
            self._linked |= linked

    def _result(self, block, details):
        call = self._calls.get(_id(block.get("tool_use_id")))
        if call is None or call.success is not None:
            raise ValueError("Unmatched SDK result")
        self._sequence += 1
        call.event.update(finished=self._sequence, status="invalid")
        call.success = block.get("is_error", False) is False and details.get("isError", False) is False
        if call.success and (call.approved is False or call.approved is None and call.tool != "ResearchStudy"):
            raise ValueError("Native tool ran without approval")
        # Inspection cards follow completion order. If an older attempt
        # finishes last, its card cannot stand for the newest approved run.
        if call.tool == "Bash" and call.approved:
            self._run_hash = None
        text = _text(block)
        if call.tool == "ResearchStudy":
            self._study(call, text, details)
        elif call.success and call.tool == "Read":
            digest = _whole_read(call, details, text)
            call.event["status"] = "partial" if digest is None else "complete"
            if digest is not None:
                if call.path == self._program:
                    self._program_seen = True
                    if call.program_read:
                        self._read_hash = digest.hex()[:12]
                if call.path in self._saved:
                    call.event["status"] = "mismatch"
                    if digest == self._saved[call.path]:
                        self._read_back.add(call.path)
                        call.event["status"] = "verified"
        elif call.success and call.tool == "Write":
            if (details.get("type") != "create" or details.get("originalFile") is not None
                    or details.get("filePath") != call.path or not isinstance(details.get("content"), str)
                    or _digest(details["content"]) != call.digest):
                raise ValueError("No matching native creation receipt")
            # readFileInRange strips one BOM and one CR at each line end.
            visible = re.sub(r"\r(?=\n|\Z)", "", details["content"].removeprefix("\ufeff"))
            self._saved[call.path] = _digest(visible)
            call.event["status"] = "created"
        elif call.success and call.tool == "Bash":
            if details.get("backgroundTaskId") or details.get("dangerouslyDisableSandbox"):
                raise ValueError("Unexpected execution mode")
            code = details.get("exitCode", 0)  # Foreground Bash normally omits the exit code.
            call.success = (details.get("interrupted") is False and type(code) is int and code == 0
                            and not details.get("returnCodeInterpretation") and isinstance(details.get("stdout"), str))
            if call.success:
                self._executions += 1
                call.event["status"] = "completed"
                # Physical completion alone does not make an empty, persisted
                # or preview-only output available for ResearchStudy.
                if (call.event["run"] == self._runs and call.program_hash
                        and text.strip() and text.strip() == details["stdout"].strip()
                        and not details.get("persistedOutputPath") and not details.get("isImage")):
                    self._run_hash = call.program_hash
        if not call.success:
            # Only protocol envelopes and explicit gate decisions are labels.
            failure = "unknown"
            if call.approved is False:
                failure = "denied"
            elif text.startswith("<tool_use_error>InputValidationError: ") and text.endswith("</tool_use_error>"):
                failure = "schema"
            elif call.tool == "Bash" and call.approved:
                failure = "execution"
            call.event.update(status="error", failure=failure)

    def accept(self, row: dict) -> dict | None:
        kind = row.get("type")
        if row.get("session_id") is not None:
            session = _id(row["session_id"])
            if self._session is not None and self._session != session:
                raise ValueError("Unexpected SDK session")
            self._session = session
        if kind == "control_request" and not self._done:
            return self._control(row)
        if not isinstance(kind, str) or kind.startswith("control_"):
            raise ValueError("Unsupported SDK control")
        if row.get("parent_tool_use_id") is not None or row.get("isReplay") or row.get("isSynthetic"):
            return None
        if kind == "result":
            if self._done:
                raise ValueError("Repeated SDK completion")
            self._done = True
            if row.get("subtype") == "success" and row.get("is_error") is False and isinstance(row.get("result"), str):
                self.answer = row["result"]
        if kind not in ("assistant", "user"):
            return None
        blocks = row.get("message", {}).get("content")
        if not isinstance(blocks, list):
            return None
        if kind == "user" and sum(b.get("type") == "tool_result" for b in blocks) > 1:
            raise ValueError("Ambiguous native result metadata")
        for block in blocks:
            if kind == "assistant" and block.get("type") == "tool_use":
                args = block.get("input")
                call = self._call(block.get("id"), block.get("name"), args)
                if call.announced:
                    raise ValueError("Repeated SDK tool announcement")
                call.announced = True
                if call.tool == "ResearchStudy" and isinstance(args, dict) and args.get("action") == "trial":
                    call.trial_key = _trial_key(args)
                # Freeze the prerequisites at announcement, not when a late
                # result arrives after other calls in the same batch.
                if call.tool == "Read" and isinstance(args, dict):
                    call.program_read = args.get("file_path") == self._program
                if call.tool == "Bash" and isinstance(args, dict) and args.get("command") == self._command:
                    call.program_hash = self._read_hash
                if call.action == "inspect" and args.get("offset", 0) == 0 and self._run_hash:
                    call.program_hash = self._run_hash
                    call.event["run"] = self._runs
                    call.commands = sum(c.tool == "Bash" and c.announced and c.success is not None
                                        for c in self._calls.values())
            elif kind == "user" and block.get("type") == "tool_result":
                details = row.get("tool_use_result")
                self._result(block, details if isinstance(details, dict) else {})
        return None

    def summary(self) -> dict:
        calls = list(self._calls.values())
        return {
            "tools": dict(Counter(c.tool for c in calls)),
            "successes": dict(Counter(c.tool for c in calls if c.success)),
            "operations": [dict(c.event) for c in calls[-256:]],
            **({"operationsTruncated": True} if len(calls) > 256 else {}),
            "failed": sum(c.success is False for c in calls),
            "pending": sum(c.success is None for c in calls),
            "approvals": list(self._approvals),
            "reviewStatus": self._review, "programRead": self._linked,
            "programReadComplete": self._program_seen, "successfulRuns": self._executions,
            "filesCreated": len(self._saved), "filesReadBack": len(self._read_back),
            "completed": bool(self.answer),
        }
