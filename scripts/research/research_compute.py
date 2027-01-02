"""Compute or replay an explicit Cloudspire project ticket where its data lives."""

import argparse
import csv
import hashlib
import importlib.util
import itertools
import json
import math
import operator
import os
import re
import sqlite3
import stat
import sys
import time
from collections import Counter
from contextlib import closing, contextmanager
from datetime import datetime, timezone
from decimal import Decimal, localcontext
from functools import lru_cache
from pathlib import Path


ENGINE = "cloudspire-compute-v1"
METHODS = ("regional-errors", "classification", "integer-program", "counterexample")
OPS = {"<=": operator.le, ">=": operator.ge, "=": operator.eq}
MAX_BYTES = 512 * 1024
SAFE_INT = 2**53 - 1
MAX_GROUPS = 1024
WORKER_ERRORS = (OSError, ValueError, TypeError, KeyError, ArithmeticError, RecursionError,
                 sqlite3.Error, csv.Error)


class Rejected(ValueError):
    pass


def limit_worker_threads():
    # These reducers are serial. Configure the CLI process before a backend
    # imports NumPy, without changing the environment of library callers.
    for key in ("OMP_NUM_THREADS", "OMP_THREAD_LIMIT", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS",
                "NUMEXPR_NUM_THREADS", "NUMEXPR_MAX_THREADS", "VECLIB_MAXIMUM_THREADS", "BLIS_NUM_THREADS"):
        if os.environ.get(key) != "1":
            os.environ[key] = "1"


def check(ok, reason):
    if not ok:
        raise Rejected(reason)


def canonical(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, allow_nan=False,
                      separators=(",", ":")).encode("utf-8")


def fields(obj, required, optional=""):
    check(type(obj) is dict and set(required.split()) <= obj.keys() <= set((required + " " + optional).split()),
          "fields")


def pairs(items):
    obj = dict(items)
    check(len(obj) == len(items), "duplicate-key")
    return obj


def integer(value, low=-1_000_000, high=1_000_000):
    check(type(value) is int and low <= value <= high, "integer")
    return value


def identifier(value, limit=160):
    check(type(value) is str and len(value) <= limit and
          re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", value), "identifier")
    return value


def parse_plan(plan):
    fields(plan, "version treeId nodeId ticketId method site resources")
    integer(plan["version"], 1, 1)
    for key in ("treeId", "nodeId", "ticketId"):
        identifier(plan[key])
    identifier(plan["site"], 80)
    check(plan["method"] in METHODS, "method")
    limits = plan["resources"]
    fields(limits, "cpu gpu seconds storageBytes")
    integer(limits["cpu"], 1, 4096)
    integer(limits["gpu"], 0, 1024)
    integer(limits["seconds"], 1, 2_592_000)
    integer(limits["storageBytes"], 1, SAFE_INT)
    return plan


def local_path(path):
    check(path != "-" and "://" not in path and not path.replace("\\", "/").startswith("//"), "path")
    if os.name == "nt":
        check(":" not in os.path.splitdrive(path)[1], "path")


@lru_cache(maxsize=1)
def grid_worker():
    # The isolated interpreter ignores the working directory, including any
    # Python files next to the data. Only load our adjacent grid implementation.
    path = Path(__file__).resolve().with_name("research_grid.py")
    check(path.is_file(), "missing-grid-worker")
    spec = importlib.util.spec_from_file_location("research_grid", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def grid_result(sample, digest, deadline, replay):
    grid = grid_worker()
    def tick():
        remaining(deadline)

    try:
        recipe = document(sample, 65_536, digest)
        sources = grid.inputs(sample, recipe)
        before = grid.signature(sources)
        grid.fingerprint(recipe, sources, source, digest, tick)
        info, common, weighted, total = grid.evaluate(recipe, sources, tick, replay)
        check(before == grid.signature(sources), "changed-file")
    except grid.InvalidGrid as error:
        raise Rejected(str(error)) from error
    overall, by_area = errors(common), errors(weighted)
    by_area.update(count=overall["count"], missing=overall["missing"])
    matched = weighted[0]
    with localcontext() as ctx:
        ctx.prec = 60
        coverage = decimal(Decimal(matched) / total)
    def rank(row, name):
        return Decimal(row["baseline" + name]) - Decimal(row["candidate" + name])

    change = bool(matched) and any(rank(overall, name) * rank(by_area, name) < 0 for name in ("Mae", "Rmse"))
    check((coverage != "0" or not matched) and (coverage != "1" or matched == total), "grid-coverage-resolution")
    info.update(byArea=by_area, coverage=coverage, orderChanged=change,
                matchedWeight=str(matched), totalWeight=str(total))
    label = (info["standardName"], "grid", info["validTime"])
    result, brief = regional_report(recipe["unit"], overall, {label: overall})
    result["grid"] = info
    mode = "declared cutoff " + info["decision"]["cutoff"] if "decision" in info else "retrospective"
    brief = f"{info['standardName']} {info['validTime']}, {mode}. Equal cells: {brief}."
    brief += f" Area ({info['weighting']}), coverage {coverage}."
    if matched:
        brief += (f" MAE {by_area['baselineMae']} -> {by_area['candidateMae']} {recipe['unit']},"
                  f" RMSE {by_area['baselineRmse']} -> {by_area['candidateRmse']} {recipe['unit']}.")
    if change:
        brief += " Ranking reverses with area weighting."
    return result, brief


def site_user():
    geteuid = getattr(os, "geteuid", None)
    return int(geteuid()) if callable(geteuid) else None


def worker_digest():
    worker_path = Path(__file__).resolve()
    with source(str(worker_path)) as stream:
        digest = hashlib.sha256(stream.read())
    grid_path = worker_path.with_name("research_grid.py")
    if grid_path.is_file():
        with source(str(grid_path)) as stream:
            digest.update(stream.read())
    return digest.hexdigest()


def legacy_submission_binding(plan, paths):
    local_path(paths[1])
    info = os.stat(paths[1], follow_symlinks=False)
    check(stat.S_ISREG(info.st_mode) and 0 < info.st_size <= SAFE_INT, "sample")
    binding = [plan, paths, info.st_size, info.st_mtime_ns]
    if plan["method"] == "regional-errors" and paths[1].lower().endswith(".grid.json"):
        grid = grid_worker()
        try:
            recipe = document(paths[1], 65_536)
            binding.extend([recipe, grid.signature(grid.inputs(paths[1], recipe), legacy=True)])
        except grid.InvalidGrid as error:
            raise Rejected(str(error)) from error
    return hashlib.sha256(canonical(binding)).hexdigest()


def submission_binding(plan, paths):
    # The login node checks metadata only. Hash the input on the allocated worker.
    local_path(paths[1])
    info = os.stat(paths[1], follow_symlinks=False)
    check(stat.S_ISREG(info.st_mode) and 0 < info.st_size <= SAFE_INT, "sample")
    binding = [
        "cloudspire-binding-v2",
        plan,
        paths,
        [info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns],
        site_user(),
        worker_digest(),
    ]
    if plan["method"] == "regional-errors" and paths[1].lower().endswith(".grid.json"):
        grid = grid_worker()
        try:
            recipe = document(paths[1], 65_536)
            binding.extend([recipe, grid.signature(grid.inputs(paths[1], recipe))])
        except grid.InvalidGrid as error:
            raise Rejected(str(error)) from error
    return hashlib.sha256(canonical(binding)).hexdigest()


@contextmanager
def source(path):
    local_path(path)
    info = os.stat(path, follow_symlinks=False)
    check(stat.S_ISREG(info.st_mode) and 0 < info.st_size <= SAFE_INT, "file")
    flags = os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    with os.fdopen(os.open(path, flags), "rb") as stream:
        check(os.path.samestat(info, os.fstat(stream.fileno())), "changed-file")
        yield stream
        current = os.fstat(stream.fileno())
        check(info.st_size == stream.tell() == current.st_size and info.st_mtime_ns == current.st_mtime_ns and
              os.path.samestat(info, os.stat(path, follow_symlinks=False)), "changed-file")


def document(path, limit=MAX_BYTES, digest=None):
    with source(path) as stream:
        data = stream.read(limit + 1)
        check(len(data) <= limit, "file-too-large")
        if digest is not None:
            digest.update(data)
        return json.loads(data.decode("utf-8-sig"), object_pairs_hook=pairs)


def remaining(deadline):
    seconds = deadline - time.monotonic()
    check(seconds > 0, "deadline")
    return seconds


def rows(stream, digest, header, deadline):
    keys = header.split()
    delimiter = ","
    number = 0
    while True:
        line = stream.readline(16385)
        if not line:
            break
        check(len(line) <= 16384, "long-row")
        digest.update(line)
        if number % 1024 == 0:
            remaining(deadline)
        text = line.decode("utf-8-sig" if not number else "utf-8")
        if not number and "\t" in text:
            delimiter = "\t"
        row = next(csv.reader([text], delimiter=delimiter, strict=True))
        if not number:
            check(row == keys, "header")
        else:
            check(len(row) == len(keys), "columns")
            yield row
        number += 1
    check(number > 1, "empty-table")


def label(value):
    check(0 < len(value) <= 80 and value.isprintable() and value == value.strip(), "label")
    return value


def register(db, kind, key, split=1):
    # A disk-backed temporary index keeps row IDs and raw observations out of the report.
    digest = hashlib.sha256(canonical(key)).digest()
    outcome = db.execute(
        "INSERT INTO seen VALUES (?,?,?) ON CONFLICT(kind,id) DO UPDATE SET mask=mask|excluded.mask "
        "WHERE mask&excluded.mask=0", (kind, digest, split))
    check(kind == "block" or outcome.rowcount == 1, "duplicate-row")


def instant(value):
    check(re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))", value),
          "timestamp")
    return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(timezone.utc).isoformat()


def measurement(value, unit):
    check(re.fullmatch(r"[+-]?[0-9]{1,12}(?:\.[0-9]{1,6})?", value), "measurement")
    number = Decimal(value)
    check(unit != "K" or number >= 0, "unit")
    return number


def decimal(value):
    rounded = value.quantize(Decimal("1e-12"))
    return format(rounded, "f").rstrip("0").rstrip(".") if rounded else "0"


def errors(totals):
    count, missing, base, base_sq, candidate, candidate_sq = totals
    scores = dict(count=count, missing=missing)
    if count:
        with localcontext() as context:
            context.prec = 60
            for name, absolute, squared in (("baseline", base, base_sq), ("candidate", candidate, candidate_sq)):
                scores[name + "Mae"] = decimal(Decimal(absolute) / count / 1_000_000)
                scores[name + "Rmse"] = decimal((Decimal(squared) / count).sqrt() / 1_000_000)
            scores["maeReduction"] = decimal(Decimal(base - candidate) / count / 1_000_000)
    return scores


def observations(table, db):
    unit = None
    for region, station, season, moment, symbol, obs, baseline, candidate in table:
        key = label(region), label(station), label(season)
        unit = unit or label(symbol)
        check(symbol == unit, "unit")
        register(db, "time", [region, station, instant(moment)])
        yield key, unit, tuple(measurement(v, unit) if v else None for v in (obs, baseline, candidate))


def regional(table, db):
    groups = {}
    for key, unit, values in observations(table, db):
        totals = groups.setdefault(key, [0] * 6)
        check(len(groups) <= MAX_GROUPS, "groups")
        if None in values:
            totals[1] += 1
            continue
        obs, baseline, candidate = (int(value * 1_000_000) for value in values)
        a, b = abs(baseline - obs), abs(candidate - obs)
        totals[0] += 1
        totals[2] += a
        totals[3] += a * a
        totals[4] += b
        totals[5] += b * b
    overall = errors([sum(items) for items in zip(*groups.values())])
    return regional_report(unit, overall, {k: errors(v) for k, v in groups.items()})


def replay_regional(table, db):
    # Recompute in native units. Aggregate the overall population directly,
    # independently of integer scaling and the sum of the per-group totals.
    with localcontext() as context:
        context.prec = 60
        stats = {None: Counter()}
        for key, unit, (obs, baseline, candidate) in observations(table, db):
            if key not in stats:
                check(len(stats) <= MAX_GROUPS, "groups")
                stats[key] = Counter()
            for row in (stats[None], stats[key]):
                if obs is None or baseline is None or candidate is None:
                    row["missing"] += 1
                    continue
                row["count"] += 1
                for side, prediction in (("baseline", baseline), ("candidate", candidate)):
                    residual = obs - prediction
                    row[side] += abs(residual)
                    row[side + "Square"] += residual * residual

        def score(row):
            n = row["count"]
            value = dict(count=n, missing=row["missing"])
            if n:
                for side in ("baseline", "candidate"):
                    value[side + "Mae"] = decimal(row[side] / n)
                    value[side + "Rmse"] = decimal((row[side + "Square"] / n).sqrt())
                value["maeReduction"] = decimal((row["baseline"] - row["candidate"]) / n)
            return value

        overall = score(stats.pop(None))
        return regional_report(unit, overall, {k: score(v) for k, v in stats.items()})


def regional_report(unit, overall, groups):
    result = dict(status="incomplete" if overall["missing"] else "complete", unit=unit, overall=overall,
                  groups=[dict(region=r, station=s, season=t, **v)
                          for (r, s, t), v in sorted(groups.items())])
    brief = f"{len(groups)} groups, {overall['count']} matched, {overall['missing']} missing"
    if overall["count"]:
        brief += (f". MAE {overall['baselineMae']} -> {overall['candidateMae']} {unit},"
                  f" RMSE {overall['baselineRmse']} -> {overall['candidateRmse']} {unit}")
    return result, brief


def predictions(table, db):
    for region, block, sample, split, observed, baseline, candidate in table:
        check(split in ("train", "test"), "split")
        mask = 1 if split == "train" else 2
        register(db, "sample", label(sample), mask)
        register(db, "block", label(block), mask)
        key = label(region), label(observed)
        if split == "train":
            check(not baseline and not candidate, "training-predictions")
            yield None
        else:
            yield key, label(baseline), label(candidate)


def classification(table, db):
    groups, train, test = {}, 0, 0
    for row in predictions(table, db):
        if row is None:
            train += 1
            continue
        key, baseline, candidate = row
        test += 1
        scores = groups.setdefault(key, [0, 0, 0])
        check(len(groups) <= MAX_GROUPS, "groups")
        scores[0] += 1
        scores[1] += baseline == key[1]
        scores[2] += candidate == key[1]
    return classification_report(db, train, test, groups)


def replay_classification(table, db):
    # Count errors instead of hits. Recover both split sizes from the unique
    # sample index so that a repeated spatial block cannot change the weight.
    totals, wrong_before, wrong_after = Counter(), Counter(), Counter()
    for row in predictions(table, db):
        if row is None:
            continue
        key, before, after = row
        totals[key] += 1
        check(len(totals) <= MAX_GROUPS, "groups")
        if before != key[1]:
            wrong_before[key] += 1
        if after != key[1]:
            wrong_after[key] += 1
    train, test = db.execute(
        "SELECT SUM(mask & 1), SUM(mask >> 1) FROM seen WHERE kind='sample'").fetchone()
    check(sum(totals.values()) == test, "split")
    groups = {k: (n, n - wrong_before[k], n - wrong_after[k]) for k, n in totals.items()}
    return classification_report(db, train, test, groups)


def classification_report(db, train, test, groups):
    check(train and test, "split")
    leaks = dict(db.execute("SELECT kind, count(*) FROM seen WHERE mask=3 GROUP BY kind"))
    if leaks:
        samples, blocks = leaks.get("sample", 0), leaks.get("block", 0)
        return (dict(status="leakage", train=train, test=test, leakedSamples=samples, leakedBlocks=blocks),
                f"Train/test overlap: {samples} samples, {blocks} blocks. Scores withheld.")
    _, base, proposed = (sum(items) for items in zip(*groups.values()))
    result = dict(status="complete", train=train, test=test, baselineAccuracy=decimal(Decimal(base) / test),
                  candidateAccuracy=decimal(Decimal(proposed) / test),
                  groups=[dict(region=r, label=t, count=n, baselineCorrect=a, candidateCorrect=b,
                               baselineErrors=n - a, candidateErrors=n - b)
                          for (r, t), (n, a, b) in sorted(groups.items())])
    return result, f"{train} train, {test} test. Correct classifications {base} -> {proposed}."


def tabular(path, method, digest, deadline, storage, replay):
    if method == "classification":
        process = replay_classification if replay else classification
        header = "region block sample split observed baseline candidate"
    else:
        process = replay_regional if replay else regional
        header = "region station season time unit observed baseline candidate"
    # Empty filename creates a private temporary database that is dropped on close.
    with closing(sqlite3.connect("")) as db, source(path) as stream:
        page = db.execute("PRAGMA page_size").fetchone()[0]
        check(storage >= 2 * page, "storage")
        db.execute("PRAGMA journal_mode=OFF")
        db.execute("PRAGMA max_page_count=" + str(min(2**31 - 1, storage // page)))
        db.execute("CREATE TABLE seen(kind TEXT,id BLOB,mask INTEGER,PRIMARY KEY(kind,id)) WITHOUT ROWID")
        return process(rows(stream, digest, header, deadline), db)


def vector(items, size):
    check(type(items) is list and len(items) == size, "vector")
    return [integer(item) for item in items]


def counterexample(data, deadline, replay):
    fields(data, "coefficients lower upper relation rhs")
    lo, hi = integer(data["lower"]), integer(data["upper"])
    check(0 <= hi - lo < 1_000_000, "interval")
    op, rhs = OPS[data["relation"]], integer(data["rhs"])
    c = data["coefficients"]
    check(type(c) is list and 1 <= len(c) <= 16, "polynomial")
    c = vector(c, len(c))
    for x in range(lo, hi + 1):
        if (x - lo) % 1024 == 0:
            remaining(deadline)
        if replay:
            value = sum(a * x**power for power, a in enumerate(c))
        else:
            value = 0
            for a in reversed(c):
                value = value * x + a
        if not op(value, rhs):
            return (dict(status="counterexample", checked=x - lo + 1, witness=x, value=str(value)),
                    f"Counterexample at x={x}: p(x)={value} violates p(x) {data['relation']} {rhs}.")
    return (dict(status="bounded", checked=hi - lo + 1, lower=lo, upper=hi),
            f"Only checked integers in [{lo}, {hi}]. No counterexample found in this interval.")


def dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def integer_program(data, deadline, replay, check_glpk):
    fields(data, "sense variables bounds objective constraints", "baseline candidate")
    names, bounds = data["variables"], data["bounds"]
    check(type(names) is list and 1 <= len(names) <= 16 and
          len({identifier(n) for n in names}) == len(names), "variables")
    n = len(names)
    check(type(bounds) is list and len(bounds) == n and data["sense"] in ("max", "min"), "model")
    limits = [vector(bound, 2) for bound in bounds]
    check(all(lo <= hi for lo, hi in limits), "bounds")
    rows = data["constraints"]
    check(type(rows) is list and 1 <= len(rows) <= 64, "constraints")
    space = math.prod(hi - lo + 1 for lo, hi in limits)
    check(space * n * (1 + len(rows)) <= 20_000_000 and space <= 250_000, "search-limit")
    constraints = []
    for row in rows:
        fields(row, "coefficients relation rhs")
        constraints.append((vector(row["coefficients"], n), OPS[row["relation"]], integer(row["rhs"])))
    objective = vector(data["objective"], n)
    direction = 1 if data["sense"] == "max" else -1
    domains = [range(lo, hi + 1) for lo, hi in limits]

    def feasible(x):
        return all(v in r for v, r in zip(x, domains)) and all(op(dot(a, x), b) for a, op, b in constraints)

    result = dict(variables=names, sense=data["sense"])
    for field in ("baseline", "candidate"):
        if field in data:
            supplied = vector(data[field], n)
            check(feasible(supplied), "infeasible-" + field)
            result[field + "Objective"] = dot(objective, supplied)

    # Visit vectors in lexical order. Even with ties, pruning cannot replace an earlier optimum.
    best, solution = None, None
    upper = [0] * (n + 1)
    for i in reversed(range(n)):
        upper[i] = upper[i + 1] + max(direction * objective[i] * bound for bound in limits[i])

    def search(prefix, score):
        depth = len(prefix)
        if best is not None and score + upper[depth] <= best:
            return
        if depth == n:
            yield prefix
            return
        for value in domains[depth]:
            yield from search(prefix + (value,), score + direction * objective[depth] * value)

    # Independent replay enumerates every vector without the optimization bound.
    choices = itertools.product(*domains) if replay else search((), 0)
    for index, x in enumerate(choices):
        if index % 1024 == 0:
            remaining(deadline)
        if feasible(x):
            score = direction * dot(objective, x)
            if best is None or score > best:
                best, solution = score, x
    if check_glpk:
        glpk(data, deadline, None if best is None else direction * best)
    if solution is None:
        return dict(result, status="infeasible"), f"No feasible vector among {space} bounded choices."
    check(feasible(solution) and dot(objective, solution) == direction * best, "solver")
    result.update(status="complete", objective=direction * best, solution=list(solution))
    return result, f"Bounded integer optimum ({data['sense']}): {result['objective']}."


def glpk(data, deadline, optimum):
    """Optional check against an already installed glpsol. No user-provided command or LP text."""
    import shutil
    import subprocess
    import tempfile
    from pathlib import Path

    solver = shutil.which("glpsol")
    check(solver and os.path.isabs(solver), "missing-glpsol")
    names = [f"x{i}" for i in range(len(data["bounds"]))]

    def linear(coefficients):
        return " ".join(f"{a:+d} {x}" for a, x in zip(coefficients, names))

    lines = ["Maximize" if data["sense"] == "max" else "Minimize", " obj: " + linear(data["objective"]),
             "Subject To"]
    for i, row in enumerate(data["constraints"]):
        lines.append(f" c{i}: {linear(row['coefficients'])} {row['relation']} {row['rhs']}")
    lines.extend(["Bounds", *(f" {lo} <= {x} <= {hi}" for x, (lo, hi) in zip(names, data["bounds"])),
                  "Generals", " " + " ".join(names), "End"])
    with tempfile.TemporaryDirectory(prefix="research-glpk-") as folder:
        Path(folder, "model.lp").write_text("\n".join(lines) + "\n", encoding="ascii")
        try:
            proc = subprocess.run([solver, "--lp", "model.lp", "--write", "model.sol"], cwd=folder,
                                  timeout=remaining(deadline), stdin=subprocess.DEVNULL,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except subprocess.TimeoutExpired:
            raise Rejected("deadline") from None
        check(proc.returncode == 0, "glpsol")
        with source(str(Path(folder, "model.sol"))) as stream:
            output = stream.read(65_537)
            check(len(output) <= 65_536, "glpsol-output")
        rows = [line.split() for line in output.decode("ascii").splitlines() if line.startswith("s mip ")]
        expected = ["s", "mip", str(len(data["constraints"])), str(len(names))]
        check(len(rows) == 1 and len(rows[0]) == 6 and rows[0][:4] == expected, "glpsol-status")
        kind, value = rows[0][4:]
        check(kind == "n" if optimum is None else kind == "o" and Decimal(value) == optimum, "glpsol-disagreement")


def environment(job):
    if job is None:
        job = next((os.environ[key] for key in ("SLURM_JOB_ID", "PBS_JOBID", "LSB_JOBID")
                    if os.environ.get(key)), "local")
    return dict(engine=ENGINE, python=".".join(map(str, sys.version_info[:3])),
                system=sys.platform, jobId=identifier(job, 128))


def recorded_environment(receipt, job):
    fields(receipt, "plan sourceDigest outputDigest summary result environment")
    env = receipt["environment"]
    fields(env, "engine python system jobId")
    check(env["engine"] == ENGINE, "engine")
    for key in ("python", "system", "jobId"):
        identifier(env[key], 128)
    check(job is None or job == env["jobId"], "job")
    return env


def execute(plan, sample, destination, *, replay, job, check_glpk=False):
    method, limits = plan["method"], plan["resources"]
    deadline = time.monotonic() + limits["seconds"]
    check(not check_glpk or method == "integer-program", "glpsol-method")
    if replay:
        receipt = document(destination)
        env = recorded_environment(receipt, job)
        check(canonical(receipt["plan"]) == canonical(plan), "plan-mismatch")
    else:
        local_path(destination)
        check(destination.lower().endswith(".json") and not os.path.lexists(destination), "destination")
        env = environment(job)

    digest = hashlib.sha256()
    if method == "regional-errors" and sample.lower().endswith(".grid.json"):
        result, summary = grid_result(sample, digest, deadline, replay)
    elif method in ("regional-errors", "classification"):
        result, summary = tabular(sample, method, digest, deadline, limits["storageBytes"], replay)
    else:
        data = document(sample, 65_536, digest)
        if method == "integer-program":
            result, summary = integer_program(data, deadline, replay, check_glpk)
        else:
            result, summary = counterexample(data, deadline, replay)
    record = dict(plan=plan, sourceDigest=digest.hexdigest(), summary=summary, result=result, environment=env)
    record["outputDigest"] = hashlib.sha256(canonical(record)).hexdigest()
    encoded = canonical(record)
    check(len(encoded) + 1 <= min(MAX_BYTES, limits["storageBytes"]), "receipt-size")
    remaining(deadline)
    if replay:
        check(encoded == canonical(receipt), "receipt-mismatch")
    else:
        flags = os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_BINARY", 0)
        with os.fdopen(os.open(destination, flags, 0o600), "wb") as stream:
            stream.write(encoded + b"\n")
    return record


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("action", choices=("run", "verify"))
    parser.add_argument("plan", metavar="PLAN.json")
    parser.add_argument("input", metavar="INPUT")
    parser.add_argument("receipt", metavar="RECEIPT.json")
    parser.add_argument("--job-id", help="Set the recorded job ID or check it on replay.")
    parser.add_argument("--also", nargs=3, action="append", default=[], metavar=("PLAN", "INPUT", "RECEIPT"),
                        help="Add another independent ticket, processed in order.")
    parser.add_argument("--check-glpk", action="store_true", help="Also compare integer programs with installed glpsol.")
    parser.add_argument("--binding", help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    failed, tickets = False, set()
    for index, (path, sample, target) in enumerate([(args.plan, args.input, args.receipt), *args.also], 1):
        try:
            plan = parse_plan(document(path, 8192))
            key = plan["treeId"], plan["ticketId"]
            check(key not in tickets, "duplicate-ticket")
            tickets.add(key)
            if args.binding is not None:
                check(submission_binding(plan, [path, sample, target]) == args.binding, "ticket-changed")
            execute(plan, sample, target, replay=args.action == "verify", job=args.job_id, check_glpk=args.check_glpk)
        except WORKER_ERRORS as error:
            reason = str(error) if isinstance(error, Rejected) else "invalid-input-or-io"
            print(f"{index} rejected: {reason}", file=sys.stderr)
            failed = True
        else:
            print(index, "verified" if args.action == "verify" else "calculated")
    return int(failed)


if __name__ == "__main__":
    limit_worker_threads()
    sys.exit(main(sys.argv[1:]))
