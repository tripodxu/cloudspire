"""The fake scheduler exercises submission and accounting without accessing any cluster."""

import io
import json
import os
import runpy
import shlex
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

import research_slurm as slurm


EXAMPLES = Path(__file__).resolve().parent / "examples"


class SlurmTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.plan = Path(folder.name, "plan.json")
        self.sample = Path(folder.name, "station 'A' $data.csv")
        self.result = Path(folder.name, "run 1.json")
        self.sample.write_bytes((EXAMPLES / "ocean.csv").read_bytes())
        plan = json.loads((EXAMPLES / "plan.json").read_bytes())
        plan["site"] = "cluster"
        plan["resources"].update(cpu=4, gpu=1, seconds=90061)
        self.plan.write_bytes(json.dumps(plan).encode())
        self.calls = []
        self.submit_reply, self.accounting = "42;lab\n", ""
        fake = patch.object(slurm, "scheduler", self.scheduler)
        fake.start()
        self.addCleanup(fake.stop)
        programs = patch.object(slurm.shutil, "which", return_value="/mock/slurm")
        programs.start()
        self.addCleanup(programs.stop)

    def scheduler(self, command, script=None):
        self.calls.append(command)
        if command[0] == "sbatch":
            self.name = next(a.split("=", 1)[1] for a in command if a.startswith("--job-name="))
            self.script = script
            if not self.submit_reply:
                raise TimeoutError
            return self.submit_reply
        self.assertEqual(command[0], "sacct")
        self.assertIn("--jobs=42", command)
        return self.accounting.replace("NAME", self.name)

    def invoke(self, *args, status):
        output = io.StringIO()
        with redirect_stdout(output):
            code = slurm.main([str(self.plan), str(self.sample), str(self.result), *args])
        obj = json.loads(output.getvalue())
        self.assertEqual(obj.get("status"), status, obj)
        self.assertEqual(code, int(status in {"unknown", "failed", "cancelled"}))
        return obj

    def test_preview_does_not_launch_or_reserve_and_escapes_paths(self):
        before = set(self.plan.parent.iterdir())
        data = self.invoke(status="preview")
        self.assertEqual(set(self.plan.parent.iterdir()), before)
        self.assertEqual(self.calls, [])
        self.assertIn("--time=1-01:01:01", data["command"])
        self.assertIn("--cpus-per-task=4", data["command"])
        self.assertIn("--gpus=1", data["command"])
        args = shlex.split(data["script"].splitlines()[-1])
        self.assertEqual(args[-4:], ["run", str(self.plan), str(self.sample), str(self.result)])

    def test_repeated_terminal_status_does_not_replay_or_certify_a_receipt(self):
        self.invoke("--submit", status="submitted")
        self.accounting = "42|NAME|COMPLETED|0:0|23"
        # A login-node query must neither open the receipt nor start a worker,
        # even after the result file appears or another caller requests polling.
        with patch.object(slurm.compute, "execute", side_effect=AssertionError("unexpected replay")), \
                patch("time.sleep") as sleep:
            for content in (None, b'{"outputDigest":"invented"}'):
                if content:
                    self.result.write_bytes(content)
                report = self.invoke("--status", "--checks", "3", status="unknown")
                self.assertEqual(report, dict(status="unknown", reason="verification-required",
                                              state="COMPLETED", jobId="42", exitCode=0, signal=0,
                                              actualSeconds=23, receiptVerified=False))
            sleep.assert_not_called()
        self.assertEqual([row[0] for row in self.calls], ["sbatch", "sacct", "sacct"])

    def test_cli_workers_limit_numeric_threads_before_reading_inputs_without_changing_importers(self):
        self.invoke("--submit", status="submitted")
        worker = slurm.compute.__file__
        scheduled = shlex.split(self.script.splitlines()[-1])
        paths = [str(self.plan), str(self.sample), str(self.result)]
        threads = ("OMP_NUM_THREADS", "OMP_THREAD_LIMIT", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS",
                   "NUMEXPR_NUM_THREADS", "NUMEXPR_MAX_THREADS", "VECLIB_MAXIMUM_THREADS", "BLIS_NUM_THREADS")
        inherited = dict.fromkeys(threads, "8")
        inherited["MKL_NUM_THREADS"] = "1"
        inherited["SLURM_JOB_ID"] = "42"
        with patch.dict(os.environ, inherited):
            for path in (worker, slurm.__file__, str(Path(worker).with_name("research_grid.py"))):
                runpy.run_path(path)
                self.assertEqual({k: os.environ[k] for k in inherited}, inherited)

        original_open = os.open
        observed = []

        def observe(path, *args, **kwargs):
            if path == str(self.sample):
                observed.append([os.environ.get(k) for k in threads])
            return original_open(path, *args, **kwargs)

        export = self.result.with_name("return.json")
        terminal = subprocess.CompletedProcess([], 0, stdout=f"42|{self.name}|COMPLETED|0:0|5")
        for argv in (scheduled[4:], [worker, "verify", *paths, "--job-id", "42"],
                     [slurm.__file__, *paths, "--status", "--verify"],
                     [slurm.__file__, *paths, "--status", "--handoff", str(export)]):
            with patch.dict(os.environ, inherited), patch.object(sys, "argv", argv), \
                    patch("subprocess.run", return_value=terminal), patch("os.open", observe), \
                    redirect_stdout(io.StringIO()), self.assertRaises(SystemExit) as stop:
                runpy.run_path(argv[0], run_name="__main__")
            self.assertEqual(stop.exception.code, 0)
        self.assertEqual(observed, [["1"] * len(threads)] * 4)
        self.assertEqual(json.loads(export.read_bytes())["receipt"], json.loads(self.result.read_bytes()))

    def test_replay_options_reject_incompatible_commands_before_submission(self):
        paths = [str(self.plan), str(self.sample), str(self.result)]
        before = set(self.plan.parent.iterdir())
        for flags in (["--verify"], ["--submit", "--verify"], ["--submit", "--handoff", "out.json"],
                      ["--status", "--handoff", ""], ["--status", "--handoff", "out.csv"],
                      ["--submit", "--checks", "1"], ["--submit", "--interval", "15"],
                      ["--status", "--verify", "--checks", "9"], ["--status", "--handoff", "out.json", "--interval", "0"]):
            with self.subTest(flags=flags), redirect_stderr(io.StringIO()), redirect_stdout(io.StringIO()):
                with self.assertRaises(SystemExit) as fail:
                    slurm.main([*paths, *flags])
                self.assertEqual(fail.exception.code, 2)
        self.assertFalse(self.calls)
        self.assertEqual(set(self.plan.parent.iterdir()), before)

    def test_bounded_status_handoff_preserves_the_receipt_and_matches_its_job(self):
        self.invoke("--submit", status="submitted")
        with redirect_stdout(io.StringIO()):
            self.assertEqual(slurm.compute.main([*shlex.split(self.script.splitlines()[-1])[5:], "--job-id", "42"]), 0)
        export = self.result.with_name("review.json")
        self.accounting = "42|NAME|RUNNING|0:0|1"

        def finish(seconds):
            self.assertGreaterEqual(seconds, 5)
            self.accounting = "42|NAME|COMPLETED|0:0|29"

        with patch("time.sleep", side_effect=finish) as sleep, \
                patch.object(slurm.compute, "execute", wraps=slurm.compute.execute) as execute:
            report = self.invoke("--status", "--checks", "3", "--handoff", str(export), status="finished")
            sleep.assert_called_once()
            execute.assert_called_once()
        self.assertEqual([row[0] for row in self.calls], ["sbatch", "sacct", "sacct"])
        self.assertTrue(report["receiptVerified"])
        saved = json.loads(export.read_bytes())
        self.assertEqual(saved["format"], "cloudspire-slurm-v1")
        self.assertEqual(saved["receipt"], json.loads(self.result.read_bytes()))
        accounting = saved["accounting"]
        checksum = accounting.pop("checksum")
        self.assertEqual(slurm.hashlib.sha256(slurm.compute.canonical(accounting)).hexdigest(), checksum)
        self.assertEqual(accounting, dict(jobId="42", actualSeconds=29, exitCode=0, signal=0, state="COMPLETED",
                                          outputDigest=report["outputDigest"]))
        self.assertNotIn(str(self.sample), export.read_text(encoding="utf-8"))
        with patch.object(slurm.compute, "execute", side_effect=AssertionError("duplicate handoff replay")):
            self.invoke("--status", "--handoff", str(export), status="unknown")
        self.assertEqual(checksum, json.loads(export.read_bytes())["accounting"]["checksum"])

    def test_unknown_state_stops_polling_and_never_creates_a_handoff_or_resubmits(self):
        self.invoke("--submit", status="submitted")
        export = self.result.with_name("review.json")
        args = ("--status", "--checks", "2", "--handoff", str(export))
        with patch("time.sleep") as sleep:
            self.invoke(*args, status="unknown")
            sleep.assert_not_called()
            self.accounting = "42|NAME|RUNNING|0:0|5"
            self.invoke(*args, status="submitted")
            sleep.assert_called_once()
            self.accounting = "42|NAME|COMPLETED|0:0|6"
            self.invoke(*args, status="unknown")
            sleep.assert_called_once()
        self.assertFalse(export.exists())
        self.assertEqual([row[0] for row in self.calls].count("sbatch"), 1)

    def test_missing_cli_leaves_no_false_submission(self):
        before = set(self.plan.parent.iterdir())
        with patch.object(slurm.shutil, "which", return_value=None):
            self.assertEqual(self.invoke("--submit", status="unknown")["reason"], "slurm-unavailable")
        self.assertEqual(set(self.plan.parent.iterdir()), before)
        self.invoke("--submit", status="submitted")
        self.assertEqual(len(self.calls), 1)

    def test_submit_once_and_require_matching_terminal_receipt(self):
        self.assertEqual(self.invoke("--submit", status="submitted")["jobId"], "42")
        self.invoke("--submit", status="submitted")
        self.assertEqual(len(self.calls), 1)
        for line in ("", "42.batch|NAME|COMPLETED|0:0|1", "41|NAME|COMPLETED|0:0|1",
                     "42|wrong|COMPLETED|0:0|1", "42|NAME|COMPLETED|0:0|1\n42|NAME|PENDING|0:0|0"):
            self.accounting = line
            self.invoke("--status", status="unknown")
        self.assertIn("--clusters=lab", self.calls[-1])
        self.accounting = "42|NAME|RUNNING|0:0|5"
        self.invoke("--status", status="submitted")
        self.accounting = "42|NAME|COMPLETED|0:0|11"
        self.assertEqual(self.invoke("--status", "--verify", status="unknown")["reason"], "unverified-receipt")
        with patch.dict(os.environ, {"SLURM_JOB_ID": "42"}, clear=True):
            with redirect_stdout(io.StringIO()):
                self.assertEqual(slurm.compute.main(shlex.split(self.script.splitlines()[-1])[5:]), 0)
        report = self.invoke("--status", "--verify", status="finished")
        self.assertTrue(report["receiptVerified"])
        self.assertEqual((report["actualSeconds"], report["exitCode"], report["outcome"]), (11, 0, "complete"))
        tampered = json.loads(self.result.read_bytes())
        tampered["summary"] += " Extra conclusion."
        self.result.write_text(json.dumps(tampered), encoding="utf-8")
        export = self.result.with_name("tampered.json")
        for flags in (["--verify"], ["--handoff", str(export)]):
            failed = self.invoke("--status", *flags, status="unknown")
            self.assertEqual(failed["reason"], "unverified-receipt")
            self.assertFalse(failed["receiptVerified"])
            self.assertNotIn("outputDigest", failed)
        self.assertFalse(export.exists())

    def test_connection_loss_never_retries_and_can_bind_confirmed_job(self):
        self.submit_reply = ""
        self.invoke("--submit", status="unknown")
        self.invoke("--submit", status="unknown")
        self.invoke("--status", status="unknown")
        self.assertEqual(len(self.calls), 1)
        self.accounting = "42|unrelated|COMPLETED|0:0|10"
        self.invoke("--status", "--job-id", "42", status="unknown")
        self.accounting = "42|NAME|RUNNING|0:0|1"
        self.invoke("--status", "--job-id", "42", status="submitted")
        self.invoke("--status", "--job-id", "43", status="unknown")
        self.accounting = "42|NAME|FAILED|2:0|10"
        self.assertEqual(self.invoke("--status", status="failed")["exitCode"], 2)
        self.accounting = "42|NAME|CANCELLED by 123|0:15|10"
        self.invoke("--status", status="cancelled")

    def test_equal_size_and_restored_mtime_do_not_hide_an_input_replacement(self):
        self.invoke("--submit", status="submitted")
        before = self.sample.stat()
        replacement = self.sample.with_suffix(".replacement")
        data = self.sample.read_bytes()
        replacement.write_bytes(data.replace(b"1", b"2", 1))
        self.assertNotEqual(replacement.read_bytes(), data)
        os.utime(replacement, ns=(before.st_atime_ns, before.st_mtime_ns))
        os.replace(replacement, self.sample)
        self.assertEqual(self.sample.stat().st_mtime_ns, before.st_mtime_ns)
        self.assertEqual(self.sample.stat().st_size, before.st_size)
        self.assert_stale_submission()

    def assert_stale_submission(self):
        with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()) as error:
            self.assertEqual(slurm.compute.main(shlex.split(self.script.splitlines()[-1])[5:]), 1)
        self.assertIn("ticket-changed", error.getvalue())
        self.assertFalse(self.result.exists())
        self.assertEqual(self.invoke("--submit", status="unknown")["reason"], "ticket-changed")
        self.assertEqual(self.invoke("--status", status="unknown")["reason"], "ticket-changed")
        self.assertEqual(len(self.calls), 1)

    def test_a_changed_worker_or_site_user_requires_a_new_reservation(self):
        worker = self.plan.parent / "research_compute.py"
        worker.write_bytes(Path(slurm.compute.__file__).read_bytes())
        (self.plan.parent / "research_slurm.py").write_bytes(Path(slurm.__file__).read_bytes())
        with patch.object(slurm.compute, "__file__", str(worker)):
            self.invoke("--submit", status="submitted")
            with patch.object(os, "geteuid", create=True, return_value=999999):
                self.assert_stale_submission()
            worker.write_bytes(worker.read_bytes() + b"\n# revised worker\n")
            self.assert_stale_submission()

    def test_pre_upgrade_job_markers_support_accounting_but_not_submission_or_verification(self):
        plan = json.loads(self.plan.read_bytes())
        paths = [str(self.plan), str(self.sample), str(self.result)]
        info = self.sample.stat()
        key = slurm.hashlib.sha256(slurm.compute.canonical([plan["treeId"], plan["ticketId"]])).hexdigest()
        legacy = slurm.hashlib.sha256(slurm.compute.canonical([plan, paths, info.st_size, info.st_mtime_ns])).hexdigest()
        self.name = "cs-" + legacy[:24]
        self.plan.with_name(".cloudspire-" + key + ".request").write_text(legacy, encoding="ascii")
        self.plan.with_name(".cloudspire-" + key + ".job").write_text("42;lab", encoding="ascii")
        self.accounting = "42|NAME|RUNNING|0:0|5"
        self.assertEqual(self.invoke("--status", status="submitted")["jobId"], "42")
        self.invoke("--submit", status="unknown")
        self.accounting = "42|NAME|COMPLETED|0:0|15"
        with patch.object(slurm.compute, "execute", side_effect=AssertionError("unexpected replay")):
            self.assertEqual(self.invoke("--status", "--verify", status="unknown")["reason"], "legacy-binding")
        self.assertTrue(all(command[0] == "sacct" for command in self.calls))

    def test_changed_ticket_cannot_reuse_submission(self):
        self.invoke("--submit", status="submitted")
        data = json.loads(self.plan.read_bytes())
        data["resources"]["seconds"] += 1
        self.plan.write_bytes(json.dumps(data).encode())
        with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
            self.assertEqual(slurm.compute.main(shlex.split(self.script.splitlines()[-1])[5:]), 1)
        self.assertFalse(self.result.exists())
        self.invoke("--submit", status="unknown")
        self.invoke("--status", status="unknown")
        self.assertEqual(len(self.calls), 1)


@unittest.skipUnless(os.name == "posix", "A Slurm batch script requires /bin/sh")
class LocalQueueTest(unittest.TestCase):
    def test_real_worker_with_stub_commands_only(self):
        with tempfile.TemporaryDirectory() as location:
            folder = Path(location)
            plan, sample, result = folder / "plan.json", folder / "A 'B' $data.csv", folder / "out.json"
            plan.write_bytes((EXAMPLES / "plan.json").read_bytes())
            sample.write_bytes((EXAMPLES / "ocean.csv").read_bytes())
            submit = folder / "sbatch"
            submit.write_text("""#!/bin/sh
set -eu
for arg; do
    case "$arg" in --job-name=*) printf '%s\\n' "$arg" > job;; esac
done
SLURM_JOB_ID=123 /bin/sh >/dev/null
printf '123\\n'
""", encoding="ascii")
            accounting = folder / "sacct"
            accounting.write_text("""#!/bin/sh
set -eu
IFS= read -r job < job
printf '123|%s|COMPLETED|0:0|2\\n' "${job#--job-name=}"
""", encoding="ascii")
            submit.chmod(0o700)
            accounting.chmod(0o700)
            for flags, expected in ((["--submit"], "submitted"), (["--status", "--verify"], "finished")):
                command = [sys.executable, "-I", "-B", slurm.__file__, plan, sample, result, *flags]
                completed = subprocess.run(command, capture_output=True, cwd=folder, env={"PATH": location},
                                           timeout=15, text=True)
                self.assertEqual(completed.returncode, 0, completed.stderr + completed.stdout)
                self.assertEqual(json.loads(completed.stdout)["status"], expected)
            self.assertEqual(json.loads(result.read_bytes())["environment"]["jobId"], "123")


if __name__ == "__main__":
    unittest.main()
