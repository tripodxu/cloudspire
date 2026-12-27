"""Check one Cloudspire local-trial export using only Python's standard library."""

import hashlib
import json
import os
import re
import stat
import sys
from datetime import datetime, timedelta, timezone
from decimal import Decimal


HELP = """Usage: python3 -I -B replay_local_trial.py SAMPLE local-trial.md

Read two explicit regular UTF-8 files. No discovery, uploads, models or writes.
SAMPLE must match the submitted bytes (including BOM, tabs and line endings).
Limits: 4096 UTF-16 units / 12 KiB for SAMPLE, 16 KiB for the Markdown export.
Checks the unique JSON block, v1 parameters, SHA-256, complete UTC time grid,
row counts, unit, scores and inclusive threshold. The surrounding prose is ignored.
  rain-24h    24 hourly increments in mm ending at endTime
  paired-mae  2-48 matching observations at one lead, baseline and candidate
              MAE and RMSE, and baseline MAE minus candidate MAE
Paired scores allow 2e-15 relative roundoff. Thresholds and rain totals are exact.
Only complete results are eligible. A matching file hash cannot authenticate a report.
Exit 0 verified (including not-met), 1 rejected, 2 usage error.
"""
HOUR = timedelta(hours=1)
TIME = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2})?"
                  r"(?:Z|[+-](?:(?:0[0-9]|1[0-3]):[0-5][0-9]|14:00))")
VALUE = re.compile(r"[+-]?[0-9]{1,6}(?:\.[0-9]{1,3})?")


def require(value):
    if not value:
        raise ValueError


def read_file(path, limit):
    require(path != "-" and "://" not in path and not path.replace("\\", "/").startswith("//"))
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
    # Python strips extra control characters that JS trim() rejects, but not BOM.
    require(not re.search(r'["\r\x1c-\x1f\x85]', text))
    header = "issue_time,valid_time,unit,obs,baseline,candidate" if paired else "end_time,amount_mm"
    first, *lines = text.split("\n")
    separator = "," if first == header else "\t"
    require(first == header.replace(",", separator))
    rows, outside, lead = {}, 0, None
    for line in lines:
        cells = [cell.replace("\ufeff", " ").strip() for cell in line.split(separator)]
        require(len(cells) == (6 if paired else 2))
        valid = instant(cells[1 if paired else 0])
        if paired:
            row_lead, remainder = divmod(valid - instant(cells[0]), HOUR)
            require(not remainder and 0 <= row_lead <= 720 and cells[2] == unit)
        raw = cells[3:] if paired else cells[1:]
        require(all(VALUE.fullmatch(v) for v in raw))
        values = tuple(map(Decimal, raw))
        require(all(abs(v) <= 100000 for v in values))
        if unit in ("K", "mm", "hPa"):
            require(min(values) >= 0)
        # The window excludes its left edge. Validate every row before filtering.
        delta = end - valid
        if not timedelta() <= delta < count * step:
            outside += 1
            continue
        require(not delta % step and valid not in rows)
        if paired:
            require(lead is None or row_lead == lead)
            lead = row_lead
        rows[valid] = values

    require(len(rows) == count)
    return rows.values(), outside, lead


def verify(sample, report):
    require(report["sourceDigest"] == hashlib.sha256(sample).hexdigest())
    spec = report["spec"]
    require(spec["method"] in ("rain-24h", "paired-mae"))
    paired = spec["method"] == "paired-mae"
    fields(report, "spec sourceDigest status validRows expectedRows outsideRows issues " + ("paired" if paired else "rain"))
    fields(spec, "version method endTime threshold" + (" count stepHours unit" if paired else ""))
    require(type(spec["version"]) is int and spec["version"] == 1 and report["issues"] == [])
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

    rows, outside, lead = read_window(sample, paired, end, count, step, unit)
    for key, expected in (("expectedRows", count), ("validRows", count), ("outsideRows", outside)):
        require(type(report[key]) is int and report[key] == expected)
    if not paired:
        fields(report["rain"], "totalMm")
        total = sum(row[0] for row in rows)
        require(number(report["rain"]["totalMm"]) == total)
        met = total >= threshold
    else:
        scores = report["paired"]
        fields(scores, "leadHours baselineMae candidateMae reduction baselineRmse candidateRmse")
        require(type(scores["leadHours"]) is int and scores["leadHours"] == lead)
        totals = []
        expected = {}
        for i, name in ((1, "baseline"), (2, "candidate")):
            errors = [abs(row[i] - row[0]) for row in rows]
            totals.append(sum(errors))
            expected[name + "Mae"] = totals[-1] / count
            expected[name + "Rmse"] = (sum(v * v for v in errors) / count).sqrt()
        reduction = totals[0] - totals[1]
        expected["reduction"] = reduction / count
        met = reduction >= threshold * count
        # Only the reported binary floating-point scores need rounding tolerance.
        for name, value in expected.items():
            actual = number(scores[name])
            require(actual == value or (value and abs(actual - value) <= abs(value) * Decimal("2e-15")))
    require(report["status"] == ("met" if met else "not-met"))


def main(args):
    if args in (["-h"], ["--help"]):
        print(HELP, end="")
        return 0
    if len(args) != 2:
        print("usage error", file=sys.stderr)
        return 2
    try:
        sample = read_file(args[0], 12 * 1024)
        report = receipt(read_file(args[1], 16 * 1024).decode("utf-8"))
        verify(sample, report)
    except (OSError, ValueError, TypeError, KeyError, ArithmeticError, RecursionError):
        print("rejected", file=sys.stderr)
        return 1
    print("verified")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
