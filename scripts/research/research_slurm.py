"""Run on the compute site. Default to a preview, never submit on a status check."""

import argparse
import hashlib
import importlib.util
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import time
from pathlib import Path

# -I does not put the script directory on sys.path. Load just the adjacent worker.
worker = Path(__file__).resolve().with_name("research_compute.py")
spec = importlib.util.spec_from_file_location("research_compute", worker)
compute = importlib.util.module_from_spec(spec)
spec.loader.exec_module(compute)


def scheduler(command, script=None):
    response = subprocess.run(command, input=script, capture_output=True, encoding="utf-8",
                              timeout=20, check=True)
    return response.stdout


def marker(path, content):
    # Reserve before sbatch. Even a timed-out submission may already have been accepted.
    flags = os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_BINARY", 0)
    with os.fdopen(os.open(path, flags, 0o600), "wb") as stream:
        stream.write(content.encode("ascii"))
        stream.flush()
        os.fsync(stream.fileno())
    if os.name == "posix":
        directory = os.open(path.parent, os.O_RDONLY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)


def read_marker(path):
    with compute.source(str(path)) as stream:
        return stream.read(256).decode("ascii")


def job_number(text):
    match = re.fullmatch(r"([1-9][0-9]{0,18})(?:;([a-zA-Z0-9][a-zA-Z0-9._-]{0,79}))?", text)
    compute.check(match, "job-id")
    return match.groups()


def prepare(plan, name, paths, binding):
    limits = plan["resources"]
    days, seconds = divmod(limits["seconds"], 86400)
    hours, seconds = divmod(seconds, 3600)
    minutes, seconds = divmod(seconds, 60)
    command = ["sbatch", "--parsable", "--nodes=1", "--ntasks=1", "--job-name=" + name,
               f"--time={days}-{hours:02}:{minutes:02}:{seconds:02}", f"--cpus-per-task={limits['cpu']}"]
    if limits["gpu"]:
        command.append(f"--gpus={limits['gpu']}")
    argv = [sys.executable, "-I", "-B", str(worker), "--binding", binding, "run", *paths]
    compute.check(all(value.isprintable() for value in argv), "path")
    return command, "#!/bin/sh\nset -eu\nexec " + shlex.join(argv) + "\n"


def accounting(number, cluster, name):
    command = ["sacct", "--allocations", "--noheader", "--parsable2", "--jobs=" + number,
               "--format=JobIDRaw,JobName%64,State%64,ExitCode,ElapsedRaw"]
    if cluster:
        command.append("--clusters=" + cluster)
    rows = [r.split("|") for r in scheduler(command).splitlines() if r.startswith(number + "|")]
    compute.check(len(rows) == 1 and len(rows[0]) == 5 and rows[0][1] == name, "unconfirmed-job")
    _, _, state, exit_pair, elapsed = rows[0]
    if state in ("PENDING", "CONFIGURING", "RUNNING", "SUSPENDED", "COMPLETING", "REQUEUED"):
        return dict(status="submitted", jobId=number, state=state)
    compute.check(re.fullmatch(r"[0-9]{1,3}:[0-9]{1,3}", exit_pair) and
                  re.fullmatch(r"[0-9]{1,9}", elapsed), "unknown-exit")
    code, signal = map(int, exit_pair.split(":"))
    status = "unknown"
    if state == "COMPLETED" and not code and not signal:
        status = "finished"
    elif state in ("FAILED", "TIMEOUT", "OUT_OF_MEMORY", "BOOT_FAIL", "NODE_FAIL") and (code or signal):
        status = "failed"
    elif re.fullmatch(r"CANCELLED(?: by [0-9]+)?", state):
        status = "cancelled"
        state = "CANCELLED"
    compute.check(status != "unknown", "unknown-state")
    return dict(status=status, jobId=number, state=state, exitCode=code or (128 + signal if signal else 0),
                signal=signal, actualSeconds=int(elapsed))


def dispatch(args):
    paths = [os.path.abspath(p) for p in (args.plan, args.input, args.receipt)]
    path, sample, dest = paths
    plan = compute.parse_plan(compute.document(path, 8192))
    compute.local_path(dest)
    compute.check(dest.lower().endswith(".json"), "destination")
    directory = Path(args.ledger).resolve(strict=True) if args.ledger else Path(path).parent
    # A ticket is unique within its tree. Different limits or paths do not create a new reservation.
    key = hashlib.sha256(compute.canonical([plan["treeId"], plan["ticketId"]])).hexdigest()
    pending = directory / f".cloudspire-{key}.request"
    saved = directory / f".cloudspire-{key}.job"
    binding = compute.submission_binding(plan, paths)
    name = "cs-" + binding[:24]
    command, script = prepare(plan, name, paths, binding)
    if not (args.submit or args.status):
        return dict(status="preview", site=plan["site"], command=command, script=script)

    if not os.path.lexists(pending):
        compute.check(args.submit, "no-submission")
        compute.check(not os.path.lexists(saved) and not os.path.lexists(dest), "existing-output")
        compute.check(Path(dest).parent.is_dir(), "destination")
        compute.check(shutil.which("sbatch") and shutil.which("sacct"), "slurm-unavailable")
        marker(pending, binding)
        response = scheduler(command, script).strip()
        number, _ = job_number(response)
        marker(saved, response)
        return dict(status="submitted", jobId=number)

    recorded = read_marker(pending)
    is_legacy = False
    if recorded != binding:
        if args.status and recorded == compute.legacy_submission_binding(plan, paths):
            is_legacy = True
            name = "cs-" + recorded[:24]
        else:
            compute.check(False, "ticket-changed")
    bound = os.path.lexists(saved)
    previous = read_marker(saved) if bound else args.job_id
    compute.check(previous, "submission-unconfirmed")
    number, cluster = job_number(previous)
    compute.check(args.job_id is None or args.job_id in (number, previous), "job-changed")
    if args.submit:
        return dict(status="submitted", jobId=number, reused=True)
    try:
        result = accounting(number, cluster, name)
    except (OSError, ValueError, subprocess.SubprocessError):
        return dict(status="unknown", reason="unconfirmed-job", **({"jobId": number} if bound else {}))
    if not bound:
        # Explicit reconciliation after a lost sbatch response. Require the ticket-specific job name.
        marker(saved, previous)
    if result["status"] == "finished":
        # Queries may run on a login node. Successful accounting alone cannot
        # certify the scientific result or authorize a local replay.
        if not args.verify and args.handoff is None:
            return dict(result, status="unknown", reason="verification-required", receiptVerified=False)
        if is_legacy:
            return dict(result, status="unknown", reason="legacy-binding", receiptVerified=False)
        if args.handoff is not None:
            compute.local_path(args.handoff)
            compute.check(not os.path.lexists(args.handoff), "existing-handoff")
            compute.check(Path(args.handoff).parent.is_dir(), "handoff-path")
            compute.check(result["actualSeconds"] <= 2_592_000, "usage-range")
        try:
            record = compute.execute(plan, sample, dest, replay=True, job=number)
        except compute.WORKER_ERRORS:
            return dict(result, status="unknown", reason="unverified-receipt", receiptVerified=False)
        result.update(outputDigest=record["outputDigest"], outcome=record["result"]["status"], receiptVerified=True)
        if args.handoff is not None:
            # The receipt binds the scientific inputs. The checksum binds
            # this terminal accounting snapshot to exactly that receipt.
            accounting_row = {key: result[key] for key in
                              ("jobId", "state", "actualSeconds", "exitCode", "signal", "outputDigest")}
            accounting_row["checksum"] = hashlib.sha256(compute.canonical(accounting_row)).hexdigest()
            bundle = compute.canonical(dict(format="cloudspire-slurm-v1", receipt=record, accounting=accounting_row))
            flags = os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_BINARY", 0)
            with os.fdopen(os.open(args.handoff, flags, 0o600), "wb") as stream:
                stream.write(bundle + b"\n")
    return result


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("plan", metavar="PLAN.json")
    parser.add_argument("input", metavar="INPUT")
    parser.add_argument("receipt", metavar="RECEIPT.json")
    parser.add_argument("--ledger", help="Existing shared marker directory. Defaults to the plan's directory.")
    parser.add_argument("--job-id", help="Reconcile a lost response with this exact accounting record.")
    parser.add_argument("--verify", action="store_true", help="Replay the receipt locally after successful accounting.")
    parser.add_argument("--handoff", help="Implies --verify. Write a new importable accounting and receipt JSON file.")
    parser.add_argument("--checks", type=int, help="Accounting checks on the same active job (1-8, default 1).")
    parser.add_argument("--interval", type=int, help="Seconds between accounting queries (5-120, default 15).")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--submit", action="store_true")
    group.add_argument("--status", action="store_true", help="Check accounting only unless --verify or --handoff is set.")
    args = parser.parse_args(argv)
    status_options = (args.job_id, args.handoff, args.checks, args.interval)
    if not args.status and (args.verify or any(value is not None for value in status_options)):
        parser.error("--job-id, --verify, --handoff and polling require --status")
    if args.handoff is not None and not args.handoff.lower().endswith(".json"):
        parser.error("--handoff requires a new .json file")
    checks = 1 if args.checks is None else args.checks
    interval = 15 if args.interval is None else args.interval
    if not 1 <= checks <= 8 or not 5 <= interval <= 120:
        parser.error("Use 1-8 checks with an interval of 5-120 seconds")
    try:
        result = dispatch(args)
        for _ in range(checks - 1):
            if result["status"] != "submitted":
                break
            time.sleep(interval)
            result = dispatch(args)
    except compute.WORKER_ERRORS + (subprocess.SubprocessError,) as error:
        reason = str(error) if isinstance(error, compute.Rejected) else "io-or-scheduler"
        result = dict(status="unknown", reason=reason)
    print(json.dumps(result, ensure_ascii=True))
    return int(result["status"] in ("unknown", "failed", "cancelled"))


if __name__ == "__main__":
    # --verify and --handoff replay in this process, outside the batch worker.
    compute.limit_worker_threads()
    sys.exit(main(sys.argv[1:]))
