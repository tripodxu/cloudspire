"""In-memory native CLI frames. No host files, commands or model calls."""

import hashlib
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


def inspection(status="idle"):
    return {"action": "inspect", "status": status, "truncated": False, "receipts": [
        {"id": "a" * 24, "tool": "Bash", "kind": "command", "state": "ok", "usable": True,
         "programRead": "b" * 24},
        {"id": "b" * 24, "tool": "Read", "kind": "read", "state": "ok", "usable": True,
         "complete": True, "generated": False, "sourceHash": hashlib.sha256(TEXT.encode()).hexdigest()[:12]},
    ]}


def trial_frames():
    fields = {"objective": "private_target", "source": "a" * 24, "step": "control"}
    entry = {**fields, "state": "observed", "repairs": 0, "programRead": "b" * 24}
    return ({"action": "trial", **fields},
            {"action": "trial", "status": "recorded", "trial": entry, "remaining": 7, "next": TEXT})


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

    def run_program(self, visible="count=1", **metadata):
        self.p.accept(call("Read", "program", file_path=SCRIPT))
        self.decide(True, "Read", "program", file_path=SCRIPT)
        self.p.accept(read_result("program"))
        self.p.accept(call("Bash", "run", command=COMMAND))
        self.decide(True, "Bash", "run", command=COMMAND)
        self.p.accept(result("run", {"interrupted": False, "stdout": "count=1\n", **metadata}, visible))

    def inspect(self, uid, data, details=None):
        self.p.accept(call("ResearchStudy", uid, action="inspect"))
        self.p.accept(result(uid, data if details is None else details, json.dumps(data)))
        return self.p.summary()["programRead"]

    def test_idle_and_planned_inspections_link_a_completed_native_run(self):
        for status in ("idle", "working"):
            with self.subTest(status=status):
                self.p = Policy({SCRIPT}, COMMAND)
                self.run_program()
                self.assertFalse(self.p.summary()["programRead"])
                self.assertTrue(self.inspect("seen", inspection(status)))
                self.assertNotIn("count=1", json.dumps(self.p.summary()))

    def test_matching_cards_cannot_substitute_for_visible_foreground_execution(self):
        self.assertFalse(self.inspect("before", inspection("working")))
        self.p.accept(call("ResearchStudy", "early", action="inspect"))
        self.run_program()
        data = inspection("working")
        self.p.accept(result("early", data, json.dumps(data)))
        self.assertFalse(self.p.summary()["programRead"])
        for extra in ({"exitCode": 1}, {"exitCode": False}, {"interrupted": True}, {"persistedOutputPath": "file"},
                      {"visible": "different"}, {"visible": "", "stdout": ""}):
            with self.subTest(extra=extra):
                self.p = Policy({SCRIPT}, COMMAND)
                self.run_program(**extra)
                self.assertFalse(self.inspect("seen", data))

    def test_program_must_be_named_and_fully_read_before_command_announcement(self):
        for path, concurrent in [(OUTPUT, False), (SCRIPT, True)]:
            with self.subTest(path=path):
                self.p = Policy({SCRIPT}, COMMAND)
                self.p.accept(call("Read", "program", file_path=path))
                self.decide(True, "Read", "program", file_path=SCRIPT)
                bash = call("Bash", "run", command=COMMAND)
                if concurrent:
                    self.p.accept(bash)
                self.p.accept(read_result("program"))
                if not concurrent:
                    self.p.accept(bash)
                self.decide(True, "Bash", "run", command=COMMAND)
                self.p.accept(result("run", {"interrupted": False, "stdout": "measured"}, "measured"))
                self.assertFalse(self.inspect("seen", inspection()))

    def test_inspection_requires_unambiguous_confirmed_program_and_command_cards(self):
        self.run_program()
        self.assertFalse(self.inspect("conflict", inspection("working"), {"action": "inspect"}))
        for n, (i, changes) in enumerate([
            (0, {"tool": "other"}), (0, {"state": "failed"}), (0, {"usable": False}),
            (0, {"programRead": "c" * 24}), (0, {"id": "b" * 24}), (1, {"complete": False}),
            (1, {"generated": True}), (1, {"sourceHash": "0" * 12}), (1, {"state": "partial"}),
        ]):
            data = inspection("working")
            data["receipts"][i].update(changes)
            self.assertFalse(self.inspect(str(n), data))
        data = inspection("working")
        data["receipts"].append(data["receipts"][1])
        self.assertFalse(self.inspect("duplicate", data))
        data = inspection()
        data["receipts"].reverse()
        self.assertFalse(self.inspect("reordered", data))
        self.assertFalse(self.inspect("truncated", {**inspection("working"), "truncated": True}))
        self.assertTrue(self.inspect("confirmed", inspection()))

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
        self.assertIs(summary["programRead"], False)
        for hidden in [SCRIPT, "secret-id", "private", "review-id", "unpublished", "a" * 24]:
            self.assertNotIn(hidden, json.dumps(summary))

    def test_rehearsal_distinguishes_review_start_readback_and_verdicts(self):
        self.decide(True, "Write", "save", file_path=OUTPUT, content=TEXT)
        self.p.accept(result("save", {"type": "create", "filePath": OUTPUT, "content": TEXT}, "created"))
        self.p.accept(call("ResearchStudy", "before", action="review"))
        self.decide(True, "Read", "check", file_path=OUTPUT)
        self.p.accept(read_result("check", OUTPUT))
        data = {"action": "review", "status": "revise", "issues": [{"advice": TEXT}], "blocked": 1}
        self.p.accept(result("before", data, json.dumps(data)))
        self.p.accept(call("ResearchStudy", "after", action="review"))
        pending = self.p.summary()["operations"][-1]
        self.assertEqual(pending["status"], "pending")
        self.assertNotIn("finished", pending)
        data = {"action": "review", "status": "partial", "readBack": 1, "blocked": 1,
                "assessments": [{"verdict": v, "claim": TEXT}
                                for v in ("supported", "blocked", "inconclusive", "inconclusive")]}
        self.p.accept(result("after", data, json.dumps(data)))
        saved, before, read, after = self.p.summary()["operations"]
        self.assertEqual([r["operation"] for r in (saved, before, read, after)],
                         ["write", "review", "readback", "review"])
        self.assertEqual([saved["status"], read["status"]], ["created", "verified"])
        self.assertLess(before["started"], read["finished"])
        self.assertGreater(before["finished"], read["finished"])
        self.assertGreater(after["started"], read["finished"])
        self.assertEqual((before["status"], before["issueCount"]), ("revise", 1))
        self.assertEqual((after["status"], after["readBack"], after["blocked"]), ("partial", 1, 1))
        self.assertEqual(after["verdicts"], {"supported": 1, "blocked": 1, "inconclusive": 2})
        self.assertEqual(pending["status"], "pending")
        self.assertNotIn(TEXT, json.dumps(self.p.summary()))

    def test_study_observations_are_redacted_and_do_not_verify_the_program(self):
        self.run_program()
        args, data = trial_frames()
        self.p.accept(call("ResearchStudy", "private-trial", **args))
        self.p.accept(result("private-trial", data, json.dumps(data)))
        self.p.accept(call("ResearchStudy", "private-review", action="review"))
        review = {"action": "review", "status": "revise", "issues": [
            {"code": "conflict", "objective": args["objective"], "advice": TEXT},
            {"code": "execution", "advice": "conflict"}]}
        self.p.accept(result("private-review", review, json.dumps(review)))
        summary = self.p.summary()
        trial, review = summary["operations"][-2:]
        self.assertEqual((trial["operation"], trial["status"]), ("trial", "recorded"))
        self.assertEqual(trial["trial"], {"step": "control", "state": "observed", "repairs": 0})
        self.assertEqual((review["issueCount"], review["conflictCount"]), (2, 1))
        self.assertEqual((summary["successfulRuns"], summary["reviewStatus"]), (1, "revise"))
        self.assertFalse(summary["programRead"])
        for secret in ("unpublished", "private", args["source"], "b" * 24, "verification", SCRIPT):
            self.assertNotIn(secret, json.dumps(summary))

    def test_failure_and_repair_remain_distinct_from_physical_runs(self):
        self.run_program(exitCode=1)
        args, data = trial_frames()
        data["trial"]["state"] = "failed"
        self.p.accept(call("ResearchStudy", "failed-control", **args))
        self.p.accept(result("failed-control", data, json.dumps(data)))
        self.p.accept(call("Bash", "second", command=COMMAND))
        self.decide(True, "Bash", "second", command=COMMAND)
        self.p.accept(result("second", {"interrupted": False, "stdout": "count=1"}, "count=1"))
        change = {"step": "repair", "source": "c" * 24, "parent": args["source"]}
        self.p.accept(call("ResearchStudy", "repair", **{**args, **change, "change": TEXT}))
        data["trial"].update(**change, state="observed", repairs=1)
        data["remaining"] = 6
        self.p.accept(result("repair", data, json.dumps(data)))
        summary = self.p.summary()
        trials = [row["trial"] for row in summary["operations"] if "trial" in row]
        self.assertEqual(trials, [{"step": "control", "state": "failed", "repairs": 0},
                                  {"step": "repair", "state": "observed", "repairs": 1}])
        self.assertEqual(summary["successfulRuns"], 1)
        self.assertNotIn("parent", json.dumps(summary))

    def test_rejected_trial_reports_status_without_a_record_or_review_conflict(self):
        args, _ = trial_frames()
        self.p.accept(call("ResearchStudy", "missing-input", **args))
        refusal = {"action": "trial", "status": "revise", "issues": [{"code": "execution", "advice": TEXT}]}
        self.p.accept(result("missing-input", refusal, json.dumps(refusal)))
        summary = self.p.summary()
        event = summary["operations"][0]
        self.assertEqual((event["operation"], event["status"]), ("trial", "revise"))
        self.assertNotIn("trial", event)
        self.assertNotIn("conflictCount", event)
        self.assertEqual((summary["successfulRuns"], summary["reviewStatus"]), (0, "missing"))

    def test_audit_does_not_grant_trial_or_conflict_permissions(self):
        args, data = trial_frames()
        self.p.accept(call("ResearchStudy", "denied", **args))
        self.decide(False, "ResearchStudy", "denied", **args)
        self.p.accept(result("denied", data, json.dumps(data), failed=True))
        self.decide(False, "ResearchStudy", "conflict", action="conflict")
        self.decide(False, "ResearchStudy", "early", **args)
        self.p.accept(call("ResearchStudy", "early", **args))
        with self.assertRaisesRegex(ValueError, "without approval"):
            self.p.accept(result("early", data, json.dumps(data)))
        log = self.p.summary()["operations"]
        self.assertEqual(log[0]["failure"], "denied")
        self.assertTrue(all(row["operation"] == "unknown" for row in log))

    def test_unmatched_invalid_and_replayed_results_produce_no_trial_or_conflict_diagnostics(self):
        self.run_program()
        args, data = trial_frames()
        with self.assertRaisesRegex(ValueError, "Unmatched"):
            self.p.accept(result("absent", data, json.dumps(data)))
        self.p.accept(call("ResearchStudy", "pending", **args))
        self.p.accept({**result("pending", data, json.dumps(data)), "isReplay": True})
        for i, changes in enumerate([{"source": "c" * 24}, {"objective": "other"}, {"step": "repair"},
                                     {"state": TEXT}, {"repairs": False}, {"verification": "matched"}]):
            uid = str(i)
            self.p.accept(call("ResearchStudy", uid, **args))
            wrong = {**data, "trial": {**data["trial"], **changes}}
            self.p.accept(result(uid, wrong, json.dumps(wrong)))
        review = {"action": "review", "status": "revise", "issues": [{"code": "conflict"}]}
        self.decide(True, "ResearchStudy", "not-announced", action="review")
        self.p.accept(result("not-announced", review, json.dumps(review)))
        for uid, request_args, details, visible in [
            ("trial-details", args, {}, data),
            ("review-details", {"action": "review"}, {}, review),
            ("wrong-action", args, review, review),
            ("wrong-status", {"action": "review"}, {**review, "status": "partial"}, {**review, "status": "partial"}),
        ]:
            self.p.accept(call("ResearchStudy", uid, **request_args))
            self.p.accept(result(uid, details, json.dumps(visible)))
        for event in self.p.summary()["operations"]:
            self.assertNotEqual(event["operation"], "trial")
            self.assertNotIn("trial", event)
            self.assertNotIn("conflictCount", event)

    def test_operation_diagnostics_never_relay_untrusted_labels_or_messages(self):
        self.p.accept(call("ResearchStudy", "bad", action="review"))
        self.p.accept(result("bad", {}, "<tool_use_error>InputValidationError: " + TEXT + "</tool_use_error>", True))
        self.decide(False, "Read", "unknown", file_path=OUTPUT)
        self.p.accept(result("unknown", {}, TEXT, True))
        self.p.accept(call("ResearchStudy", "failure", action="review"))
        self.p.accept(result("failure", {}, TEXT, True))
        for i, data in enumerate([
            {"action": TEXT, "status": TEXT},
            {"action": "compare", "status": TEXT},
            {"action": "review", "status": "partial", "blocked": True, "readBack": TEXT,
             "assessments": [{"verdict": TEXT}], "issues": TEXT},
        ]):
            self.p.accept(call("ResearchStudy", str(i), action=data["action"]))
            self.p.accept(result(str(i), data, json.dumps(data)))
        log = self.p.summary()["operations"]
        self.assertEqual([r["failure"] for r in log[:3]], ["schema", "denied", "unknown"])
        self.assertEqual([r["status"] for r in log[:3]], ["error"] * 3)
        self.assertEqual(log[3]["operation"], "unknown")
        self.assertEqual(log[4]["status"], "invalid")
        self.assertNotIn("blocked", log[-1])
        self.assertNotIn("readBack", log[-1])
        for hidden in ("unpublished", OUTPUT, "tool_use_error", "advice"):
            self.assertNotIn(hidden, json.dumps(self.p.summary()))

    def test_second_run_needs_its_own_later_inspection_of_the_latest_command(self):
        self.run_program()
        self.assertTrue(self.inspect("first", inspection()))
        self.p.accept(call("ResearchStudy", "late", action="inspect"))
        self.p.accept(call("Bash", "rerun", command=COMMAND))
        self.decide(True, "Bash", "rerun", command=COMMAND)
        self.assertFalse(self.p.summary()["programRead"])
        self.p.accept(result("rerun", {"interrupted": False, "stdout": "new"}, "new"))
        old = inspection()
        self.p.accept(result("late", old, json.dumps(old)))
        self.assertFalse(self.p.summary()["programRead"])
        self.assertFalse(self.inspect("stale-page", old))
        data = inspection()
        data["receipts"].insert(0, {**data["receipts"][0], "id": "c" * 24, "usable": False})
        self.assertFalse(self.inspect("latest-not-linked", data))
        data["receipts"][0]["usable"] = True
        self.assertTrue(self.inspect("latest-linked", data))
        log = self.p.summary()["operations"]
        self.assertEqual([r["run"] for r in log if r["tool"] == "Bash"], [1, 2])
        self.assertEqual([r["run"] for r in log if r.get("programRead")], [1, 2])

    def test_failed_rerun_does_not_keep_a_previous_inspection(self):
        self.run_program()
        self.assertTrue(self.inspect("linked", inspection()))
        self.p.accept(call("Bash", "again", command=COMMAND))
        self.decide(True, "Bash", "again", command=COMMAND)
        self.p.accept(result("again", {"interrupted": True, "stdout": TEXT}, TEXT))
        self.assertFalse(self.inspect("stale", inspection()))
        summary = self.p.summary()
        self.assertEqual(summary["successfulRuns"], 1)
        self.assertEqual(summary["operations"][-2]["failure"], "execution")

    def test_out_of_order_program_completions_cannot_relabel_an_older_command(self):
        self.p.accept(call("Read", "program", file_path=SCRIPT))
        self.decide(True, "Read", "program", file_path=SCRIPT)
        self.p.accept(read_result("program"))
        for uid in ("first", "second"):
            self.p.accept(call("Bash", uid, command=COMMAND))
            self.decide(True, "Bash", uid, command=COMMAND)
        for uid in ("second", "first"):
            self.p.accept(result(uid, {"interrupted": False, "stdout": uid}, uid))
        cards = inspection()
        cards["receipts"].insert(1, {**cards["receipts"][0], "id": "c" * 24})
        self.assertFalse(self.inspect("visible", cards))
        self.assertEqual(self.p.summary()["successfulRuns"], 2)

    def test_diagnostics_distinguish_partial_or_changed_readback_and_keep_only_bounded_history(self):
        for i in range(257):
            self.p.accept(call("ResearchStudy", str(i), action="inspect"))
        self.decide(True, "Write", "save", file_path=OUTPUT, content=TEXT)
        self.p.accept(result("save", {"type": "create", "filePath": OUTPUT, "content": TEXT}, "ok"))
        for uid in ("partial", "changed"):
            self.decide(True, "Read", uid, file_path=OUTPUT)
            frame = read_result(uid, OUTPUT)
            if uid == "partial":
                frame["tool_use_result"]["file"]["totalLines"] = 3
            else:
                frame["tool_use_result"]["file"]["content"] = TEXT.replace("line", "test")
                block = frame["message"]["content"][0]
                block["content"] = block["content"].replace("line", "test")
            self.p.accept(frame)
        summary = self.p.summary()
        self.assertTrue(summary["operationsTruncated"])
        self.assertEqual(len(summary["operations"]), 256)
        self.assertEqual(summary["filesReadBack"], 0)
        self.assertEqual([r["status"] for r in summary["operations"][-2:]], ["partial", "mismatch"])
        self.assertEqual(summary["pending"], 257)


if __name__ == "__main__":
    unittest.main()
