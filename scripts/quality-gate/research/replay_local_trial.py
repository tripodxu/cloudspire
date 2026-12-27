"""Calculate or check a Cloudspire local trial with Python's standard library."""

import hashlib
import json
import os
import re
import stat
import sys
from datetime import datetime, timedelta, timezone
from decimal import Decimal


HELP = """Usage:
  python3 -I -B replay_local_trial.py SAMPLE local-trial.md
  python3 -I -B replay_local_trial.py --diagnose PLAN.json SAMPLE
  python3 -I -B replay_local_trial.py --calculate PLAN.json SAMPLE NEW.md

By default, read two explicit regular UTF-8 files and verify an export without writes.
Use --diagnose for the same input checks as --calculate, without scoring or writing.
It reports one JSON line: ready on stdout, or rejected on stderr with the first
issue code and a 1-based line only when identifiable (header is line 1).
Codes: plan, sample, header, row, missing, timestamp, lead, unit, number, negative,
step, duplicate, coverage. Correct the issue and rerun to check for others.
Use --calculate with the desktop parameter file to run where SAMPLE is stored.
This creates a new Markdown file with parameters, counts, input digest and scores.
Keep it in the data environment. No sample rows, names, paths, uploads or model calls.
SAMPLE must match the submitted bytes (including BOM, tabs and line endings).
Limits: 4096 UTF-16 units / 12 KiB for SAMPLE, 4 KiB for PLAN, 16 KiB for Markdown.
Checks the unique JSON block, v1 parameters, SHA-256, complete UTC time grid,
row counts, unit, scores and inclusive threshold. The surrounding prose is ignored.
  rain-24h    24 hourly increments in mm ending at endTime
  paired-mae  2-48 matching observations at one lead, baseline and candidate
              MAE and RMSE, and baseline MAE minus candidate MAE
Only RMSE allows 2e-15 relative roundoff. MAE and its reduction must match the
exported double exactly. Thresholds and rain totals are checked as decimals.
Only complete results are eligible. A matching file hash cannot authenticate a report.
Exit 0 ready, calculated or verified (including not-met), 1 rejected, 2 usage error.
"""
HOUR = timedelta(hours=1)
TIME = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2})?"
                  r"(?:Z|[+-](?:(?:0[0-9]|1[0-3]):[0-5][0-9]|14:00))")
VALUE = re.compile(r"[+-]?[0-9]{1,6}(?:\.[0-9]{1,3})?")


class TrialIssue(ValueError):
    def __init__(self, code, line=None):
        super().__init__(code)
        self.code = code
        self.line = line


def require(value, code=None, line=None):
    if not value:
        if code:
            raise TrialIssue(code, line)
        raise ValueError


def local_path(path):
    require(path != "-" and "://" not in path and not path.replace("\\", "/").startswith("//"))
    if os.name == "nt":
        require(":" not in os.path.splitdrive(path)[1])


def read_file(path, limit):
    local_path(path)
    info = os.stat(path, follow_symlinks=False)
    require(stat.S_ISREG(info.st_mode) and 0 < info.st_size <= limit)
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    with os.fdopen(os.open(path, flags | getattr(os, "O_BINARY", 0)), "rb") as stream:
        opened = os.fstat(stream.fileno())
        require(stat.S_ISREG(opened.st_mode) and os.path.samestat(info, opened))
        data = stream.read(limit + 1)
        require(len(data) == info.st_size)
        return data


def unique_object(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs))
    return result


def receipt(markdown):
    require(markdown.count("```") == 2 and "~~~" not in markdown)
    lines = markdown.replace("\r\n", "\n").split("\n")
    start = lines.index("```json") + 1
    stop = lines.index("```", start)
    require(not any(lines[stop + 1:]))
    return json.loads("\n".join(lines[start:stop]), parse_float=Decimal, object_pairs_hook=unique_object)


def instant(text):
    require(TIME.fullmatch(text))
    return datetime.fromisoformat(text.replace("Z", "+00:00")).astimezone(timezone.utc)


def number(value):
    # JSON booleans compare equal to 0 and 1 in Python.
    require(type(value) in (int, Decimal))
    return Decimal(value)


def fields(obj, keys):
    require(type(obj) is dict and obj.keys() == set(keys.split()))


def read_window(sample, paired, end, count, step, unit):
    text = sample.decode("utf-8")
    require(len(text.encode("utf-16-le")) <= 4096 * 2)
    text = text.removeprefix("\ufeff").replace("\r\n", "\n").removesuffix("\n")
    header = "issue_time,valid_time,unit,obs,baseline,candidate" if paired else "end_time,amount_mm"
    first, *lines = text.split("\n")
    separator = "," if first == header else "\t"
    require(first == header.replace(",", separator), "header", 1)
    rows, outside = {}, 0
    for index, line in enumerate(lines, 2):
        # Python strips extra control characters that JS trim() rejects, but not BOM.
        require(not re.search(r'["\r\x1c-\x1f\x85]', line), "row", index)
        cells = [cell.replace("\ufeff", " ").strip() for cell in line.split(separator)]
        require(len(cells) == (6 if paired else 2), "row", index)
        require(all(v.lower() not in ("", "na", "nan", "null", "n/a") for v in cells), "missing", index)
        try:
            valid = instant(cells[1 if paired else 0])
            origin = instant(cells[0]) if paired else valid
        except (ValueError, OverflowError):
            raise TrialIssue("timestamp", index) from None
        row_lead, remainder = divmod(valid - origin, HOUR)
        require(not remainder and 0 <= row_lead <= 720, "lead", index)
        if paired:
            require(cells[2] == unit, "unit", index)
        raw = cells[3:] if paired else cells[1:]
        require(all(VALUE.fullmatch(v) for v in raw), "number", index)
        values = tuple(map(Decimal, raw))
        require(all(abs(v) <= 100000 for v in values), "number", index)
        if unit in ("K", "mm", "hPa"):
            require(min(values) >= 0, "negative", index)
        # The window excludes its left edge. Validate every row before filtering.
        delta = end - valid
        if not timedelta() <= delta < count * step:
            outside += 1
            continue
        require(not delta % step, "step", index)
        require(valid not in rows, "duplicate", index)
        rows[valid] = (index, row_lead, values)

    # Match the desktop's earliest valid time, even when the file is out of order.
    ordered = [rows[key] for key in sorted(rows)]
    lead = ordered[0][1] if ordered else None
    for index, row_lead, _ in ordered:
        require(row_lead == lead, "lead", index)
    require(len(ordered) == count, "coverage")
    return [values for _, _, values in ordered], outside, lead


def window_parameters(spec):
    require(spec["method"] in ("rain-24h", "paired-mae"))
    paired = spec["method"] == "paired-mae"
    fields(spec, "version method endTime threshold" + (" count stepHours unit" if paired else ""))
    require(type(spec["version"]) is int and spec["version"] == 1)
    end = instant(spec["endTime"])
    require(end.minute == end.second == 0)
    threshold = number(spec["threshold"])
    require(0 < threshold <= 100000 and threshold == threshold.quantize(Decimal("0.001")))
    count, step, unit = 24, HOUR, "mm"
    if paired:
        count, hours, unit = spec["count"], spec["stepHours"], spec["unit"]
        require(type(count) is int and 2 <= count <= 48)
        require(type(hours) is int and hours in (1, 3, 6, 12, 24))
        require(unit in ("K", "degC", "mm", "m/s", "hPa", "1"))
        step = hours * HOUR

    return paired, end, count, step, unit


def calculate(sample, spec, window):
    rows, outside, lead = window
    count = len(rows)
    threshold = number(spec["threshold"])
    result = dict(spec=spec, sourceDigest=hashlib.sha256(sample).hexdigest(),
                  expectedRows=count, validRows=count, outsideRows=outside, issues=[])
    if spec["method"] == "rain-24h":
        total = sum(row[0] for row in rows)
        result["rain"] = {"totalMm": total}
        met = total >= threshold
    else:
        totals = []
        scores = {"leadHours": lead}
        for i, name in ((1, "baseline"), (2, "candidate")):
            errors = [abs(row[i] - row[0]) for row in rows]
            totals.append(sum(errors))
            scores[name + "Mae"] = totals[-1] / count
            scores[name + "Rmse"] = (sum(v * v for v in errors) / count).sqrt()
        reduction = totals[0] - totals[1]
        scores["reduction"] = reduction / count
        result["paired"] = scores
        met = reduction >= threshold * count
    result["status"] = "met" if met else "not-met"
    return result


def verify(sample, report):
    spec = report["spec"]
    expected = calculate(sample, spec, read_window(sample, *window_parameters(spec)))
    require(report.keys() == expected.keys())
    for key in ("sourceDigest", "status", "issues"):
        require(report[key] == expected[key])
    for key in ("expectedRows", "validRows", "outsideRows"):
        require(type(report[key]) is int and report[key] == expected[key])
    if "rain" in expected:
        fields(report["rain"], "totalMm")
        require(number(report["rain"]["totalMm"]) == expected["rain"]["totalMm"])
        return
    scores = report["paired"]
    fields(scores, "leadHours baselineMae candidateMae reduction baselineRmse candidateRmse")
    for name, value in expected["paired"].items():
        if name == "leadHours":
            require(type(scores[name]) is int and scores[name] == value)
            continue
        actual = number(scores[name])
        if name.endswith("Rmse"):
            # sqrt may differ by a few ulps between the two implementations.
            require(actual == value or (value and abs(actual - value) <= abs(value) * Decimal("2e-15")))
        else:
            # Each MAE and the reduction are a single ratio of exact counts.
            # Compare the exported decimal, even when an edit rounds to the
            # same double. A tolerance here can cross the inclusive threshold.
            require(actual == Decimal(str(float(value))))


def save_result(path, result):
    local_path(path)
    require(path.lower().endswith(".md"))
    # Convert decimals only after deciding the inclusive threshold. All keys
    # and string fields were checked against the v1 parameter contract.
    block = json.dumps(result, indent=2, allow_nan=False, default=float)
    data = ("# Cloudspire local trial\n\n```json\n" + block + "\n```\n").encode("utf-8")
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0)
    with os.fdopen(os.open(path, flags, 0o600), "wb") as stream:
        require(stat.S_ISREG(os.fstat(stream.fileno()).st_mode))
        stream.write(data)


def main(args):
    if args in (["-h"], ["--help"]):
        print(HELP, end="")
        return 0
    computing = args[:1] == ["--calculate"]
    diagnosing = args[:1] == ["--diagnose"]
    if len(args) != (4 if computing else 3 if diagnosing else 2):
        print("usage error", file=sys.stderr)
        return 2
    try:
        if computing or diagnosing:
            stage = "plan"
            plan = json.loads(read_file(args[1], 4096).decode("utf-8-sig"),
                              parse_float=Decimal, object_pairs_hook=unique_object)
            params = window_parameters(plan)
            stage = "sample"
            sample = read_file(args[2], 12 * 1024)
            window = read_window(sample, *params)
            if diagnosing:
                print('{"status":"ready"}')
                return 0
            save_result(args[3], calculate(sample, plan, window))
        else:
            sample = read_file(args[0], 12 * 1024)
            report = receipt(read_file(args[1], 16 * 1024).decode("utf-8"))
            verify(sample, report)
    except (OSError, ValueError, TypeError, KeyError, ArithmeticError, RecursionError) as error:
        if diagnosing:
            issue = {"status": "rejected", "code": stage}
            if isinstance(error, TrialIssue):
                issue["code"] = error.code
                if error.line is not None:
                    issue["line"] = error.line
            print(json.dumps(issue, separators=(",", ":")), file=sys.stderr)
        else:
            print("rejected", file=sys.stderr)
        return 1
    print("calculated" if computing else "verified")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
