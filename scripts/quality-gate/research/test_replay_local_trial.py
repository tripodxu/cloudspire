"""Offline fixtures only. Run with python3 -I -B -m unittest discover -s scripts/quality-gate/research."""

import hashlib
import io
import json
import os
import tempfile
import unittest
import xml.etree.ElementTree as ET
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

from replay_local_trial import main


END = "2024-07-02T00:00Z"
RAIN = "\n".join(["end_time,amount_mm"] + [
    f"2024-07-01T{i:02d}:00Z,1" for i in range(1, 24)
] + [END + ",7"])
PAIR = """issue_time,valid_time,unit,obs,baseline,candidate
2024-06-30T18:00Z,2024-07-01T06:00Z,K,280,282,281
2024-07-01T00:00Z,2024-07-01T12:00Z,K,281,283,282
2024-07-01T06:00Z,2024-07-01T18:00Z,K,282,284,283
2024-07-01T12:00Z,2024-07-02T00:00Z,K,283,285,284"""
TOTAL = dict(spec=dict(version=1, method="rain-24h", endTime=END, threshold=30),
             status="met", validRows=24, expectedRows=24, outsideRows=0, issues=[], rain=dict(totalMm=30))
SCORES = dict(spec=dict(version=1, method="paired-mae", endTime=END, threshold=1, count=4, stepHours=6, unit="K"),
              status="met", validRows=4, expectedRows=4, outsideRows=0, issues=[],
              paired=dict(leadHours=12, baselineMae=2, candidateMae=1, reduction=1, baselineRmse=2, candidateRmse=1))


def record(sample, result):
    payload = dict(sourceDigest=hashlib.sha256(sample.encode()).hexdigest(), **result)
    return "# Private title\n\n```json\n" + json.dumps(payload, indent=2) + "\n```\n"


class ReplayTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.sample = Path(folder.name, "private-sample.tsv")
        self.report = Path(folder.name, "local-trial.md")
        self.plan = Path(folder.name, "private-plan.json")

    def invoke(self, expected):
        out, err = io.StringIO(), io.StringIO()
        with redirect_stderr(err), redirect_stdout(out):
            status = main([str(self.sample), str(self.report)])
        self.assertEqual((status, out.getvalue(), err.getvalue()),
                         (0, "verified\n", "") if expected else (1, "", "rejected\n"))

    def check(self, sample, report, expected=False):
        self.sample.write_bytes(sample.encode())
        self.report.write_bytes((record(sample, report) if isinstance(report, dict) else report).encode())
        self.invoke(expected)

    def calculate(self, sample, plan, expected, destination=None):
        self.sample.write_bytes(sample.encode())
        self.plan.write_bytes((json.dumps(plan) if isinstance(plan, dict) else plan).encode())
        out, err = io.StringIO(), io.StringIO()
        with redirect_stderr(err), redirect_stdout(out):
            code = main(["--calculate", str(self.plan), str(self.sample), str(destination or self.report)])
        self.assertEqual((code, out.getvalue(), err.getvalue()),
                         (0, "calculated\n", "") if expected else (1, "", "rejected\n"))

    def diagnose(self, issue=None, line=None):
        def snapshot():
            return {p.name: p.read_bytes() for p in self.plan.parent.iterdir()}

        before = snapshot()
        out, err = io.StringIO(), io.StringIO()
        with redirect_stderr(err), redirect_stdout(out):
            code = main(["--diagnose", str(self.plan), str(self.sample)])
        expected = {"status": "rejected", "code": issue} if issue else {"status": "ready"}
        if line is not None:
            expected["line"] = line
        message = json.dumps(expected, separators=(",", ":")) + "\n"
        self.assertEqual((code, out.getvalue(), err.getvalue()),
                         (1, "", message) if issue else (0, message, ""))
        self.assertEqual(snapshot(), before)

    def figure(self, path, success=True):
        out, err = io.StringIO(), io.StringIO()
        with redirect_stderr(err), redirect_stdout(out):
            code = main(["--figure", str(self.sample), str(self.report), str(path)])
        self.assertEqual((code, out.getvalue(), err.getvalue()),
                         (0, "plotted\n", "") if success else (1, "", "rejected\n"))
        if not success:
            return
        drawing = ET.parse(path).getroot()
        self.assertEqual(drawing.tag, "{http://www.w3.org/2000/svg}svg")
        self.assertEqual(drawing.get("role"), "img")
        for key in drawing.get("aria-labelledby").split():
            self.assertTrue(drawing.find(f".//*[@id='{key}']").text)
        content = path.read_text(encoding="utf-8")
        for literal in ("<script", "href=", "foreignObject", "Private title", self.sample.name,
                        self.report.name, "end_time,amount_mm", "issue_time,valid_time"):
            self.assertNotIn(literal, content)
        for source in (self.sample, self.report):
            self.assertIn(hashlib.sha256(source.read_bytes()).hexdigest(), content)
        return drawing

    def test_figure_sorts_utc_increments_and_skips_valid_outside_rows(self):
        header, *rows = RAIN.splitlines()
        # Excluded left edge is intentionally larger than the 24-hour total.
        sample = "\ufeff" + "\r\n".join([header, *reversed(rows), "2024-07-01T00:00Z,90000"])
        self.check(sample, dict(TOTAL, outsideRows=1), True)
        path = self.sample.with_suffix(".svg")
        plot = self.figure(path)
        points = plot.findall(".//*[@id='cumulative']/{*}circle")
        self.assertEqual(len(points), 24)
        for i, point in enumerate(points):
            self.assertIn(f"{i + 1 if i < 23 else 30} mm", point.find("{*}title").text)
        self.assertIn("2024-07-01T01:00Z", points[0].find("{*}title").text)
        self.assertIn("2024-07-02T00:00Z", points[-1].find("{*}title").text)
        line = plot.find(".//*[@id='threshold']")
        self.assertAlmostEqual(float(points[-1].get("cy")), float(line.get("y1")), places=2)
        self.assertLess(float(points[0].get("cx")), float(points[-1].get("cx")))
        self.assertGreater(float(points[0].get("cy")), float(points[-1].get("cy")))
        other = path.with_name("same.svg")
        self.figure(other)
        self.assertEqual(other.read_bytes(), path.read_bytes())

    def test_figure_plots_absolute_errors_on_one_scale_and_keeps_a_missed_cutoff(self):
        sample = PAIR.replace("283,285,284", "283,281,280.25")
        plan = dict(SCORES["spec"], endTime="2024-07-02T08:00+08:00")
        self.calculate(sample, plan, True)
        path = self.sample.with_suffix(".svg")
        plot = self.figure(path)
        text = " ".join(plot.itertext())
        for expected in ("not-met", "0.5625 K", "1.4375", "1.625", "12 h", "2024-07-02T00:00Z"):
            self.assertIn(expected, text)
        self.assertIsNone(plot.find(".//*[@id='threshold']"))  # reduction is not an error limit
        baseline = plot.findall(".//*[@id='baseline']/{*}rect")
        candidate = plot.findall(".//*[@id='candidate']/{*}rect")
        self.assertEqual((len(baseline), len(candidate)), (4, 4))
        scale = float(baseline[0].get("height")) / 2
        for block, value in zip(baseline + candidate, [2] * 4 + [1, 1, 1, 2.75]):
            self.assertAlmostEqual(float(block.get("height")), scale * value, delta=0.05)
            self.assertAlmostEqual(float(block.get("y")) + float(block.get("height")),
                                   float(baseline[0].get("y")) + 2 * scale, delta=0.05)

    def test_figure_rejects_missing_or_altered_evidence_and_never_replaces_an_output(self):
        path = self.sample.with_suffix(".svg")
        self.check(RAIN, TOTAL, True)
        self.figure(self.sample.with_suffix(".html"), False)
        self.assertFalse(self.sample.with_suffix(".html").exists())
        for sample, report in [
            (RAIN + "\n", record(RAIN, TOTAL)),
            (RAIN, dict(TOTAL, rain=dict(totalMm=31))),
            (RAIN, dict(TOTAL, status="not-met")),
            (RAIN, dict(TOTAL, validRows=23)),
            (RAIN.rsplit("\n", 1)[0], TOTAL),
        ]:
            self.check(sample, report)
            self.figure(path, False)
            self.assertFalse(path.exists())
        self.check(RAIN, TOTAL, True)
        path.write_bytes(b"existing")
        self.figure(path, False)
        self.assertEqual(path.read_bytes(), b"existing")

    def test_figure_handles_zero_errors_and_dimensionless_pairs(self):
        sample = "\n".join([PAIR.splitlines()[0]] + [
            f"2024-07-01T0{i}:00Z,2024-07-01T0{i}:00Z,1,0,0,0" for i in (1, 2)
        ])
        plan = dict(SCORES["spec"], unit="1", count=2, stepHours=1,
                    endTime="2024-07-01T02:00Z", threshold=0.001)
        self.calculate(sample, plan, True)
        plot = self.figure(self.sample.with_suffix(".svg"))
        self.assertIn("unitless", " ".join(plot.itertext()))
        for group in ("baseline", "candidate"):
            self.assertEqual([float(el.get("height")) for el in plot.findall(f".//*[@id='{group}']/{{*}}rect")], [0, 0])

    def test_diagnose_accepts_both_methods_without_scores_or_writes(self):
        for sample, plan in [(RAIN, TOTAL["spec"]), (PAIR, SCORES["spec"])]:
            self.plan.write_bytes(json.dumps(plan).encode("utf-8-sig"))
            self.sample.write_bytes(sample.replace(",", "\t").replace("\n", "\r\n").encode("utf-8-sig"))
            self.diagnose()

    def test_diagnose_matches_calculation_rejections_and_uses_physical_line_numbers(self):
        header, first, second, *tail = PAIR.splitlines()
        changed = second.replace("T00:00Z,", "T01:00Z,")
        for text, issue, line in [
            (PAIR.replace("obs", "observed"), "header", 1),
            (PAIR.replace("281,283", '"281",283'), "row", 3),
            (PAIR.replace("281,283", "N/A,283"), "missing", 3),
            (PAIR.replace("2024-07-01T12:00Z,K", "2024-02-30T12:00Z,K"), "timestamp", 3),
            (PAIR.replace("T00:00Z,2024", "T00:30Z,2024"), "lead", 3),
            (PAIR.replace("K,281", "private-unit,281"), "unit", 3),
            (PAIR.replace("281,283", "281,100001"), "number", 3),
            (PAIR.replace("281,283", "-1,283"), "negative", 3),
            (PAIR + "\n" + second.replace("T12:00Z", "T20:00+08:00"), "duplicate", 6),
            (PAIR.replace(second, second.replace("T00:", "T01:").replace("T12:", "T13:")), "step", 3),
            (PAIR.replace(second, changed), "lead", 3),
            ("\n".join([header, changed, *tail, first]), "lead", 2),
            (PAIR.rsplit("\n", 1)[0], "coverage", None),
            (PAIR + "\n2024-07-02T00:00Z,2024-07-02T12:00Z,K,1,NA,2", "missing", 6),
        ]:
            with self.subTest(issue=issue, line=line):
                self.calculate(text, SCORES["spec"], False)
                self.diagnose(issue, line)

    def test_diagnose_separates_plan_and_sample_failures_without_echoing_files(self):
        self.diagnose("plan")
        self.sample.write_bytes(RAIN.encode())
        for plan in ('{"method":"private-test"}', '{"version":1,"version":1}', 'not json',
                     json.dumps(dict(TOTAL["spec"], threshold=False))):
            self.plan.write_bytes(plan.encode())
            self.diagnose("plan")
        self.plan.write_bytes(json.dumps(TOTAL["spec"]).encode())
        self.sample.unlink()
        self.diagnose("sample")
        for data in (b"", b"\xff", b"x" * 4097, b"x" * 13000):
            self.sample.write_bytes(data)
            self.diagnose("sample")

    def test_diagnose_requires_exactly_a_plan_and_sample(self):
        for args in ([], ["plan.json"], ["plan.json", "sample", "new.md"]):
            out, err = io.StringIO(), io.StringIO()
            with redirect_stderr(err), redirect_stdout(out):
                code = main(["--diagnose", *args])
            self.assertEqual((code, out.getvalue(), err.getvalue()), (2, "", "usage error\n"))

    def test_calculate_private_samples_without_model_or_desktop(self):
        changed = PAIR.removesuffix(",284") + ",285.75"
        pairs = "\ufeff" + changed.replace(",", "\t").replace("\n", "\r\n") + "\r\n"
        below = dict(SCORES, status="not-met", paired=dict(
            SCORES["paired"], candidateMae=1.4375, candidateRmse=1.625, reduction=0.5625))
        for sample, result in [(RAIN, TOTAL), (PAIR, SCORES), (pairs, below)]:
            with self.subTest(status=result["status"], method=result["spec"]["method"]):
                self.calculate(sample, result["spec"], True)
                payload = self.report.read_text(encoding="utf-8")
                self.assertNotIn("private-", payload)
                self.assertNotIn(sample.splitlines()[0], payload)
                self.assertNotIn(sample.splitlines()[1], payload)
                actual = json.loads(payload.split("```json")[1].split("```")[0])
                self.assertEqual(actual, dict(result, sourceDigest=hashlib.sha256(sample.encode()).hexdigest()))
                self.invoke(True)
                if os.name == "posix":
                    self.assertEqual(self.report.stat().st_mode & 0o077, 0)
                self.report.unlink()

    def test_calculate_rejects_incomplete_inputs_or_extra_instructions_before_writing(self):
        spec = TOTAL["spec"]
        for sample, plan in [
            (RAIN.replace(",7", ",NaN"), spec), (RAIN.split("\n", 1)[1], spec),
            (RAIN[:-1] + " ", spec), (RAIN, {**spec, "command": "private-test"}),
            (RAIN, {**spec, "threshold": True}), (RAIN, {**spec, "method": "other"}),
            (RAIN, '{"version":1,' + json.dumps(spec)[1:]), (RAIN, " " * 4096 + json.dumps(spec)),
            (PAIR, {**SCORES["spec"], "unit": "mm"}), (RAIN, SCORES["spec"]),
        ]:
            self.calculate(sample, plan, False)
            self.assertFalse(self.report.exists())

    def test_calculate_never_clobbers_existing_files_or_writes_to_standard_output(self):
        spec = TOTAL["spec"]
        self.report.write_text("keep this", encoding="utf-8")
        for target in (self.plan, self.sample, self.report, "-", self.report.parent):
            self.calculate(RAIN, spec, False, target)
            self.assertEqual(self.sample.read_bytes(), RAIN.encode())
            self.assertEqual(self.report.read_text(encoding="utf-8"), "keep this")
            self.assertEqual(json.loads(self.plan.read_bytes()), spec)

    def test_desktop_samples_and_exact_window(self):
        self.check(RAIN, TOTAL, True)
        self.check(PAIR, SCORES, True)
        text = "\ufeff" + RAIN.replace(",", "\t").replace("\n", "\r\n")
        text += "\r\n2024-07-01T00:00Z\t500\r\n2024-07-02T01:00Z\t200\r\n"
        self.check(text, dict(TOTAL, outsideRows=2), True)
        self.check(text.replace("\r\n", "\n"), record(text, dict(TOTAL, outsideRows=2)))
        self.check(text[1:], record(text, dict(TOTAL, outsideRows=2)))

    def test_signed_errors_and_inclusive_decimal_threshold(self):
        sample = PAIR.replace("K,", "degC,").replace("280,282,281", "-2,-5,-1")
        spec = dict(SCORES["spec"], unit="degC", threshold=1.25, endTime="2024-07-02T05:30+05:30")
        metrics = dict(SCORES["paired"], baselineMae=2.25, baselineRmse=2.29128784747792, reduction=1.25)
        self.check(sample, dict(SCORES, spec=spec, paired=metrics), True)
        self.check(sample, dict(SCORES, spec=dict(spec, threshold=1.251), paired=metrics, status="not-met"), True)
        self.check(sample, dict(SCORES, spec=dict(spec, threshold=1.251), paired=metrics))

    def test_rejects_rounded_across_threshold_or_modified_mae(self):
        # A discrepancy inside RMSE tolerance must never reverse the verdict.
        for name, value in (("reduction", 0.9999999999999999),
                            ("candidateMae", 1.0000000000000002), ("baselineMae", 1.9999999999999998)):
            with self.subTest(name=name):
                self.check(PAIR, dict(SCORES, paired={**SCORES["paired"], name: value}))
        # An edit to the decimal string may even round back to 1 as a double.
        raw = record(PAIR, SCORES).replace('"reduction": 1,', '"reduction": 0.99999999999999999,')
        self.check(PAIR, raw)
        self.check(PAIR, dict(SCORES, paired={**SCORES["paired"], "baselineRmse": 2.0000000000000004}), True)

    def test_exact_rain_sum_and_worsening_candidate_with_repeating_decimal(self):
        sample = "\n".join(line.rsplit(",", 1)[0] + ",1.001" if i else line
                           for i, line in enumerate(RAIN.splitlines()))
        self.check(sample, dict(TOTAL, spec=dict(TOTAL["spec"], threshold=24.024), rain=dict(totalMm=24.024)), True)
        header, _, *rows = PAIR.splitlines()
        samples = [row.rsplit(",", 3)[0] + ",0,0.001,0.002" for row in rows]
        samples[-1] = samples[-1][:-1] + "3"
        metrics = dict(leadHours=12, baselineMae=0.001, candidateMae=0.0023333333333333335,
                       reduction=-0.0013333333333333333, baselineRmse=0.001, candidateRmse=0.0023804761428476168)
        result = dict(SCORES, spec=dict(SCORES["spec"], count=3), validRows=3, expectedRows=3,
                      paired=metrics, status="not-met")
        self.check("\n".join([header, *reversed(samples)]), result, True)

    def test_rejects_each_corrupted_measurement_or_invalid_plan(self):
        for key in SCORES["paired"]:
            with self.subTest(key=key):
                metrics = dict(SCORES["paired"])
                metrics[key] += 1
                self.check(PAIR, dict(SCORES, paired=metrics))
        for patch in (dict(version=2), dict(version=True), dict(unit="C"), dict(stepHours=2), dict(count=1),
                      dict(count=49), dict(threshold=0), dict(threshold=0.0001), dict(method="run"),
                      dict(endTime="2024-07-02T00:00"), dict(endTime="2024-07-02T00:30Z"), dict(command="run")):
            self.check(PAIR, dict(SCORES, spec=dict(SCORES["spec"], **patch)))
        for patch in (dict(status="insufficient"), dict(status="not-met"), dict(validRows=23),
                      dict(expectedRows=25), dict(outsideRows=False), dict(outsideRows=1), dict(issues=[{}]),
                      dict(rain={"totalMm": 31}), dict(rain={}), dict(paired={}), dict(extra="Private title")):
            self.check(RAIN, dict(TOTAL, **patch))

    def test_rejects_malformed_rows_even_when_digest_is_correct(self):
        for value in ("", "NA", "1e0", "0.0001", "-1", "1,1", '"1"', "100001", "=private", "\x1c1", "\x851"):
            self.check(RAIN.replace(",1\n", "," + value + "\n", 1), TOTAL)
        self.check(RAIN.replace(",1\n", ",\ufeff1\n", 1), TOTAL, True)
        for sample in (RAIN.replace("amount_mm", "rate_mm_h"), RAIN.rsplit("\n", 1)[0],
                       RAIN + "\n2024-07-02T08:00+08:00,7", RAIN + "\n2024-07-02T00:30+01:00,1",
                       RAIN.replace(END, "2023-02-29T00:00Z"), RAIN.replace(END, "2024-07-02T00:00+15:00"),
                       RAIN.replace(END, "2024-07-02T00:00:00.0001Z"), RAIN + "\n\n"):
            self.check(sample, TOTAL)
        for sample in (PAIR.replace(",K,", ",degC,", 1), PAIR.replace("280", "-1"),
                       PAIR.replace("06-30T18", "06-30T17"), PAIR.replace("06-30T18:00", "06-30T17:30")):
            self.check(sample, SCORES)

    def test_document_boundaries_and_nonregular_inputs(self):
        md = record(RAIN, TOTAL)
        for altered in (md + md, md + "```json\n{}\n```", md.replace("json", "text"),
                        md.replace('"version": 1', '"version": 1, "version": 1'),
                        md.replace('"totalMm": 30', '"totalMm": NaN'), "x" * 17000 + md):
            self.check(RAIN, altered)
        # Padding inside a cell leaves an otherwise valid input at both limits.
        for size in (4096, 4097, 13000):
            padded = RAIN.replace(",1\n", "," + " " * (size - len(RAIN)) + "1\n", 1)
            self.check(padded, TOTAL, size == 4096)
        original_digest = hashlib.sha256(RAIN.encode()).hexdigest()
        self.report.write_bytes(md.replace(original_digest, hashlib.sha256(b"\xff").hexdigest()).encode())
        self.sample.write_bytes(b"\xff")
        self.invoke(False)
        self.sample.unlink()
        self.invoke(False)
        if os.name == "posix":
            original = self.sample.with_name("original.csv")
            original.write_bytes(RAIN.encode())
            self.report.write_bytes(md.encode())
            self.sample.symlink_to(original)
            self.invoke(False)
            self.sample.unlink()
            os.mkfifo(self.sample)
            self.invoke(False)
        self.sample = self.sample.parent
        self.invoke(False)


if __name__ == "__main__":
    unittest.main()
