"""In-memory native CLI frames. No host files, commands or model calls."""

import json
import unittest

from native_policy import Policy


SCRIPT = "/work/input/analysis.py"
COMMAND = "python -I -B " + SCRIPT
OUTPUT = "/work/out/report.md"
TEXT = "unpublished line\nsecond line"


def request(tool, uid, **args):
    return {"type": "control_request", "request_id": "ask-" + uid, "request": {
        "subtype": "can_use_tool", "tool_name": tool, "tool_use_id": uid, "input": args}}


def call(tool, uid, **args):
    return {"type": "assistant", "parent_tool_use_id": None, "message": {"content": [
        {"type": "tool_use", "id": uid, "name": tool, "input": args}]}}


def result(uid, details, text, failed=False):
    return {"type": "user", "parent_tool_use_id": None, "tool_use_result": details, "message": {
        "content": [{"type": "tool_result", "tool_use_id": uid, "content": text, "is_error": failed}]}}


def read_result(uid, path=SCRIPT):
    return result(uid, {"type": "text", "file": {
        "filePath": path, "content": TEXT, "startLine": 1, "numLines": 2, "totalLines": 2}},
        "     1→unpublished line\n     2→second line\n\n<system-reminder>data</system-reminder>")


class TestNativePolicy(unittest.TestCase):
    def setUp(self):
        self.p = Policy({SCRIPT, "/work/input/a b.csv"}, COMMAND)

    def decide(self, allow, tool, uid, **args):
        row = request(tool, uid, **args)
        response = self.p.accept(row)
        self.assertEqual(response["type"], "control_response")
        packet = response["response"]
        self.assertEqual(packet["request_id"], row["request_id"])
        self.assertEqual(packet["subtype"], "success")
        verdict = packet["response"]
        self.assertEqual(verdict["behavior"], "allow" if allow else "deny")
        self.assertNotIn("updatedPermissions", verdict)
        if allow:
            self.assertIn(verdict["updatedInput"], ({}, args))

    def test_complete_program_read_before_foreground_run_and_no_budget_refund(self):
        self.decide(False, "Bash", "early", command=COMMAND)
        self.p.accept(call("Read", "program", file_path=SCRIPT))
        self.decide(True, "Read", "program", file_path=SCRIPT)
        self.decide(False, "Bash", "parallel", command=COMMAND)
        self.p.accept(read_result("program"))
        for n, args in enumerate([
            {"command": COMMAND + " extra"}, {"command": COMMAND + "\n"},
            {"command": "python -I -B /work/out/analysis.py"},
            {"command": COMMAND, "run_in_background": True},
            {"command": COMMAND, "dangerouslyDisableSandbox": True},
            {"command": COMMAND, "cwd": "/other"}, {"command": COMMAND, "run_in_background": 0},
        ]):
            self.decide(False, "Bash", f"denied-{n}", **args)
        self.decide(True, "Bash", "run", command=COMMAND, description="private", timeout=30000,
                    run_in_background=False, dangerouslyDisableSandbox=False)
        self.p.accept(result("run", {"interrupted": False, "stdout": "count=1", "stderr": ""}, "count=1"))
        self.decide(True, "Bash", "second", command=COMMAND)
        self.p.accept(result("second", {}, "failed", True))
        self.decide(False, "Bash", "third", command=COMMAND)
        self.assertEqual(self.p.summary()["successfulRuns"], 1)

    def test_partial_wrong_receipt_and_replayed_content_never_open_execution(self):
        for i, delta in enumerate([{"totalLines": 3}, {"startLine": 2}, {"numLines": 1},
                                   {"truncatedByBytes": True}, {"content": "other"}, {"filePath": OUTPUT},
                                   {"numLines": True}, {"startLine": 0}]):
            uid = str(i)
            self.decide(True, "Read", uid, file_path=SCRIPT)
            frame = read_result(uid)
            frame["tool_use_result"]["file"].update(delta)
            self.p.accept(frame)
        for i, flag in enumerate([{"isReplay": True}, {"isSynthetic": True}, {"parent_tool_use_id": "child"}]):
            uid = "ignored-" + str(i)
            self.decide(True, "Read", uid, file_path=SCRIPT)
            self.p.accept({**read_result(uid), **flag})
        self.decide(True, "Read", "error", file_path=SCRIPT)
        frame = read_result("error")
        frame["message"]["content"][0]["is_error"] = True
        self.p.accept(frame)
        self.decide(False, "Bash", "still-denied", command=COMMAND)

    def test_only_literal_selected_inputs_and_acknowledged_outputs(self):
        self.decide(True, "Read", "ok", file_path="/work/input/a b.csv", offset=0, limit=2)
        for n, path in enumerate(["analysis.py", "/work/input//analysis.py", SCRIPT + "/../analysis.py",
                                  SCRIPT + "\0", OUTPUT, "/proc/self/environ"]):
            self.decide(False, "Read", f"read-{n}", file_path=path)
        self.decide(False, "Read", "extra", file_path=SCRIPT, offset=True)
        for n, path in enumerate(["/work/out/../x.md", "/work/out/n/x.csv", "/work/out/..\\x.py",
                                  "/work/out/.x.md", "/work/out/x.sh", "/work/out//x.py", SCRIPT]):
            self.decide(False, "Write", f"write-{n}", file_path=path, content=TEXT)
        for n, text in enumerate([" ", "bad\0text", "broken\ud800", "文" * 43691]):
            self.decide(False, "Write", f"invalid-{n}", file_path=OUTPUT, content=text)
        self.decide(True, "Write", "save", file_path=OUTPUT, content=TEXT)
        self.decide(False, "Read", "pending", file_path=OUTPUT)
        self.decide(False, "Write", "race", file_path=OUTPUT, content=TEXT)
        self.p.accept(result("save", {"type": "create", "filePath": OUTPUT, "content": TEXT,
                                      "originalFile": None}, "File created successfully at: " + OUTPUT))
        self.decide(True, "Read", "readback", file_path=OUTPUT)
        self.p.accept(read_result("readback", OUTPUT))
        self.decide(False, "Write", "overwrite", file_path=OUTPUT, content=TEXT)
        for i, suffix in enumerate(["py", "csv", "tsv", "txt", "md"]):
            self.decide(True, "Write", f"new-{i}", file_path=f"/work/out/sample {i}.{suffix}", content="a" * 131072)
        self.decide(False, "Write", "excess", file_path="/work/out/extra.md", content="x")
        self.assertEqual(self.p.summary()["filesReadBack"], 1)
        self.decide(False, "Bash", "wrong-program", command=COMMAND)

    def test_failed_write_does_not_allow_read_and_controls_fail_closed(self):
        self.decide(True, "Write", "w", file_path=OUTPUT, content=TEXT)
        self.p.accept(result("w", {}, "failed", True))
        self.decide(False, "Read", "r", file_path=OUTPUT)
        self.decide(False, "SandboxNetwork", "network", host="private")
        self.decide(False, "Edit", "edit", file_path=SCRIPT)
        for frame in [{"type": "control_request", "request_id": "other", "request": {"subtype": "other"}},
                      request("Read", "r", file_path=SCRIPT), read_result("no-approval")]:
            with self.assertRaises(ValueError):
                self.p.accept(frame)

    def test_one_native_result_cannot_authorize_two_calls_or_cross_sessions(self):
        self.decide(True, "Read", "one", file_path=SCRIPT)
        self.decide(True, "Read", "two", file_path=SCRIPT)
        frame = read_result("one")
        frame["message"]["content"].extend(read_result("two")["message"]["content"])
        with self.assertRaises(ValueError):
            self.p.accept(frame)
        other = Policy({SCRIPT}, COMMAND)
        other.accept({**call("Read", "one", file_path=SCRIPT), "session_id": "first"})
        other.accept(request("Read", "one", file_path=SCRIPT))
        with self.assertRaises(ValueError):
            other.accept({**read_result("one"), "session_id": "second"})

    def test_failed_metadata_and_compact_line_numbers(self):
        self.decide(True, "Read", "bad", file_path=SCRIPT)
        frame = read_result("bad")
        frame["tool_use_result"]["isError"] = True
        self.p.accept(frame)
        self.decide(False, "Bash", "early", command=COMMAND)
        self.decide(True, "Read", "ok", file_path=SCRIPT, offset=0)
        frame = read_result("ok")
        frame["tool_use_result"]["file"]["startLine"] = 0
        frame["message"]["content"][0]["content"] = "0\tunpublished line\n1\tsecond line"
        self.p.accept(frame)
        self.decide(True, "Bash", "run", command=COMMAND)
        self.p.accept(result("run", {"interrupted": False, "exitCode": 1, "stdout": "incomplete"}, "incomplete"))
        self.assertEqual(self.p.summary()["successfulRuns"], 0)

    def test_creation_is_exact_but_readback_accounts_for_native_bom_and_crlf(self):
        raw = "\ufeffunpublished line\r\nsecond line"
        self.decide(True, "Write", "new", file_path=OUTPUT, content=raw)
        self.p.accept(result("new", {"type": "create", "filePath": OUTPUT, "content": raw,
                                     "originalFile": None}, "File created successfully at: " + OUTPUT))
        self.decide(True, "Read", "again", file_path=OUTPUT)
        self.p.accept(read_result("again", OUTPUT))
        self.assertEqual(self.p.summary()["filesReadBack"], 1)
        self.p.accept({"type": "result", "subtype": "error_max_turns", "is_error": True, "result": "ignored"})
        self.assertEqual(self.p.answer, "")
        with self.assertRaises(ValueError):
            self.p.accept(request("Read", "late", file_path=SCRIPT))

    def test_real_study_actions_and_summary_never_retain_payload(self):
        self.decide(True, "ResearchStudy", "init", action="inspect")
        self.p.accept(call("ResearchStudy", "init", action="inspect"))
        for uid, action, data in [
            ("init", "inspect", {"status": "working", "receipts": [{"programRead": "a" * 24}]}),
            ("review-id", "review", {"status": "partial", "claim": TEXT}),
        ]:
            if uid != "init":
                self.p.accept(call("ResearchStudy", uid, action=action))
            data["action"] = action
            self.p.accept(result(uid, data, json.dumps(data)))
        self.decide(False, "private-tool", "secret-id", file_path=SCRIPT)
        self.p.accept({"type": "result", "subtype": "success", "is_error": False, "result": "private answer"})
        self.assertEqual(self.p.answer, "private answer")
        summary = self.p.summary()
        self.assertEqual(summary["reviewStatus"], "partial")
        self.assertIs(summary["programRead"], True)
        for hidden in [SCRIPT, "secret-id", "private", "review-id", "unpublished", "a" * 24]:
            self.assertNotIn(hidden, json.dumps(summary))


if __name__ == "__main__":
    unittest.main()
