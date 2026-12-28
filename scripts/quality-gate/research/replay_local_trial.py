"""Calculate or check a Cloudspire local trial with Python's standard library."""

import hashlib
import json
import os
import re
import stat
import sys
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from itertools import accumulate


HELP = """Usage:
  python3 -I -B replay_local_trial.py SAMPLE local-trial.md
  python3 -I -B replay_local_trial.py --diagnose PLAN.json SAMPLE
  python3 -I -B replay_local_trial.py --calculate PLAN.json SAMPLE NEW.md
  python3 -I -B replay_local_trial.py --figure SAMPLE local-trial.md NEW.svg

By default, read two explicit regular UTF-8 files and verify an export without writes.
Use --diagnose for the same input checks as --calculate, without scoring or writing.
It reports one JSON line: ready on stdout, or rejected on stderr with the first
issue code and a 1-based line only when identifiable (header is line 1).
Codes: plan, sample, header, row, missing, timestamp, lead, unit, number, negative,
step, duplicate, coverage. Correct the issue and rerun to check for others.
Use --calculate with the desktop parameter file to run where SAMPLE is stored.
This creates a new Markdown file with parameters, counts, input digest and scores.
Keep it in the data environment. No sample rows, names, paths, uploads or model calls.
Use --figure to verify the sample and record before plotting into a NEW local SVG.
The figure contains per-time derived values and the SHA-256 of both input files.
Treat the figure as sensitive data. Do not publish it without separate review.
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
Exit 0 ready, calculated, verified or plotted (including not-met), 1 rejected, 2 usage error.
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
    window = read_window(sample, *window_parameters(spec))
    expected = calculate(sample, spec, window)
    require(report.keys() == expected.keys())
    for key in ("sourceDigest", "status", "issues"):
        require(report[key] == expected[key])
    for key in ("expectedRows", "validRows", "outsideRows"):
        require(type(report[key]) is int and report[key] == expected[key])
    if "rain" in expected:
        fields(report["rain"], "totalMm")
        require(number(report["rain"]["totalMm"]) == expected["rain"]["totalMm"])
    else:
        verify_scores(report["paired"], expected["paired"])
    return expected, window[0]


def verify_scores(scores, expected):
    fields(scores, "leadHours baselineMae candidateMae reduction baselineRmse candidateRmse")
    for name, value in expected.items():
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


def decimal_label(value):
    # Geometry is approximate. The decision is made using the original decimal
    # amounts, never by comparing rounded labels or positions.
    return format(Decimal(value).quantize(Decimal("0.000001")), "f").rstrip("0").rstrip(".")


def figure(result, rows, report_digest):
    """Draw only recalculated fields and values on the verified UTC grid."""
    spec = result["spec"]
    paired, end, count, step, unit = window_parameters(spec)
    unit = {"1": "unitless", "degC": "°C"}.get(unit, unit)
    times = [end - step * (count - i - 1) for i in range(count)]
    dates = [t.isoformat(timespec="minutes").replace("+00:00", "Z") for t in times]
    threshold = number(spec["threshold"])
    if paired:
        scores = result["paired"]
        values = [[abs(row[k] - row[0]) for row in rows] for k in (1, 2)]
        title = "Absolute error at each valid time"
        detail = f"{count} pairs   /   {scores['leadHours']} h lead   /   {step // HOUR} h interval"
        metric, value = "MAE reduction", scores["reduction"]
        maximum = max(max(v) for v in values)
    else:
        cumulative = list(accumulate(row[0] for row in rows))
        title = "Cumulative rainfall"
        detail = "24 hourly increments   /   values at the end of each hour"
        metric, value = "24-hour total", result["rain"]["totalMm"]
        maximum = max(threshold, value)
    summary = f"{metric}   {decimal_label(value)} {unit}"
    rule = f"Target ≥ {decimal_label(threshold)} {unit}"
    status = result["status"]
    ink, muted, teal, slate, clay = "#153143", "#465f70", "#08766e", "#51698b", "#a24718"
    svg = ET.Element("svg", xmlns="http://www.w3.org/2000/svg", width="1040", height="632",
                     viewBox="0 0 1040 632", role="img", **{"aria-labelledby": "title details",
                     "font-family": "Arial, Helvetica, sans-serif"})
    ET.SubElement(svg, "title", id="title").text = title
    ET.SubElement(svg, "desc", id="details").text = (
        f"{detail}. {dates[0]} to {dates[-1]}. {summary}. {rule}. {status}. "
        "Scores displayed to at most six decimals. Only this sample was tested.")
    ET.SubElement(svg, "rect", width="1040", height="632", fill="white")

    def label(x, y, text, size=15, color=muted, weight="400", anchor="start", mono=False):
        attr = {"font-size": str(size), "font-weight": weight, "text-anchor": anchor}
        if mono:
            attr["font-family"] = "Consolas, monospace"
        ET.SubElement(svg, "text", x=str(x), y=str(y), fill=color, **attr).text = text

    label(48, 39, "CLOUDSPIRE    /    LOCAL TRIAL     •     V1", 13, teal, "700")
    label(992, 39, f"{dates[0]}   —   {dates[-1]}", 14, muted, anchor="end", mono=True)
    label(48, 87, title, 30, ink, "700")
    label(48, 114, detail, 16)
    label(48, 164, summary, 23, ink, "700")
    label(992, 164, rule + "    /    " + status, 18, teal if status == "met" else clay, "700", "end")

    left, right, base, height = 113, 969, 448, 210
    interval = (right - left) / count
    # Four equal divisions with a zero baseline. Both forecasts share one scale.
    quarter = (maximum or Decimal(1)) / 4
    scale = Decimal(10) ** quarter.adjusted()
    tick = next(scale * n for n in (1, 2, Decimal("2.5"), 5, 10) if scale * n >= quarter)

    def y(v):
        return base - height * float(v / (4 * tick))

    label(48, 212, unit, 14, ink, "700")
    for i in range(5):
        pos = y(i * tick)
        label(left - 16, pos + 5, decimal_label(i * tick), 14, muted, anchor="end")
        ET.SubElement(svg, "line", x1=str(left), x2=str(right), y1=str(pos), y2=str(pos),
                      stroke="#cfdce0" if i else slate)
    if paired:
        width = min(54, interval * 0.35)
        for k, (key, name, color) in enumerate((("baseline", "Baseline", slate), ("candidate", "Candidate", teal))):
            group = ET.SubElement(svg, "g", id=key, fill=color)
            legend = 148 + k * 425
            ET.SubElement(svg, "rect", x=str(legend), y="200", width="12", height="12", fill=color)
            label(legend + 20, 212, f"{name}    MAE {decimal_label(scores[key + 'Mae'])}    "
                  f"RMSE {decimal_label(scores[key + 'Rmse'])}", 15, color, "700")
            for i, error in enumerate(values[k]):
                x = left + interval * (i + 0.5) + (1 if k else -width - 1)
                pos = y(error)
                bar = ET.SubElement(group, "rect", x=f"{x:.2f}", y=f"{pos:.2f}",
                                    width=f"{width:.2f}", height=f"{base - pos:.2f}")
                ET.SubElement(bar, "title").text = f"{dates[i]} · {name} · {decimal_label(error)} {unit}"
    else:
        label(148, 212, "Running total", 15, teal, "700")
        label(992, 212, "Dashed line  /  target", 15, clay, "700", "end")
        group = ET.SubElement(svg, "g", id="cumulative", fill=teal)
        line = ET.SubElement(group, "path", fill="none", stroke=teal, **{"stroke-width": "3"})
        steps = [f"M{left} {base}"]
        for i, total in enumerate(cumulative):
            x, pos = left + interval * (i + 1), y(total)
            steps.append(f"H{x:.2f} V{pos:.2f}")
            dot = ET.SubElement(group, "circle", cx=f"{x:.2f}", cy=f"{pos:.2f}", r="4")
            ET.SubElement(dot, "title").text = f"{dates[i]} · {decimal_label(total)} mm"
        line.set("d", " ".join(steps))
        pos = f"{y(threshold):.2f}"
        ET.SubElement(svg, "line", id="threshold", x1=str(left), x2=str(right), y1=pos, y2=pos,
                      stroke=clay, **{"stroke-dasharray": "6 5", "stroke-width": "2"})

    # Always include both ends, with no more than six labels even for 48 pairs.
    gaps = min(count - 1, 5)
    for j in range(gaps + 1):
        i = round(j * (count - 1) / gaps)
        x = left + interval * (i + (0.5 if paired else 1))
        label(round(x, 2), 476, times[i].strftime("%m-%d %H") + "Z", 14, muted, anchor="middle", mono=True)
    label(48, 517, "UTC   /   Sample only. Scores rounded to at most 6 decimals. Keep this figure in the data environment.", 14)
    label(992, 517, f"{result['outsideRows']} rows outside window", 14, muted, anchor="end")
    ET.SubElement(svg, "line", x1="48", x2="992", y1="540", y2="540", stroke="#cfdce0")
    for i, (key, digest) in enumerate((("SAMPLE", result["sourceDigest"]), ("RECORD", report_digest))):
        label(48, 571 + i * 26, key + "   SHA-256", 13, ink, "700")
        label(226, 571 + i * 26, digest, 14, muted, mono=True)
    return ET.tostring(svg, encoding="utf-8", xml_declaration=True)


def save_result(path, result):
    # Convert decimals only after deciding the inclusive threshold. All keys
    # and string fields were checked against the v1 parameter contract.
    block = json.dumps(result, indent=2, allow_nan=False, default=float)
    data = ("# Cloudspire local trial\n\n```json\n" + block + "\n```\n").encode("utf-8")
    save_new(path, ".md", data)


def save_new(path, suffix, data):
    local_path(path)
    require(path.lower().endswith(suffix))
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
    plotting = args[:1] == ["--figure"]
    if len(args) != (4 if computing or plotting else 3 if diagnosing else 2):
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
            inputs = args[1:] if plotting else args
            sample = read_file(inputs[0], 12 * 1024)
            record = read_file(inputs[1], 16 * 1024)
            result, rows = verify(sample, receipt(record.decode("utf-8")))
            if plotting:
                save_new(inputs[2], ".svg", figure(result, rows, hashlib.sha256(record).hexdigest()))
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
    print("calculated" if computing else "plotted" if plotting else "verified")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
