"""Offline tests. python3 -I -B -m unittest discover -s scripts/research"""

import hashlib
import io
import json
import os
import subprocess
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

import research_compute as compute


EXAMPLES = Path(__file__).resolve().parent / "examples"
FILES = {"regional-errors": "ocean.csv", "classification": "land.csv",
         "integer-program": "mine.json", "counterexample": "polynomial.json"}


def write(path, obj):
    path.write_bytes(json.dumps(obj, ensure_ascii=False).encode())


def digest(obj):
    data = json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(data.encode()).hexdigest()


class ComputeTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.plan, self.sample, self.output = (Path(directory.name, name) for name in
                                               ("plan.json", "data", "receipt.json"))
        self.fixture("regional-errors")

    def fixture(self, method):
        plan = json.loads((EXAMPLES / "plan.json").read_bytes())
        plan["method"] = method
        write(self.plan, plan)
        self.sample.write_bytes((EXAMPLES / FILES[method]).read_bytes())
        return plan

    def invoke(self, command, *extra, ok=True):
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            code = compute.main([command, str(self.plan), str(self.sample), str(self.output), *map(str, extra)])
        self.assertEqual(code, 0 if ok else 1, out.getvalue() + err.getvalue())
        self.assertNotIn(str(self.sample), out.getvalue() + err.getvalue())

    def calculate(self):
        self.invoke("run", "--job-id", "job.42")
        self.invoke("verify", "--job-id", "job.42")
        receipt = json.loads(self.output.read_bytes())
        self.assertEqual(receipt["plan"], json.loads(self.plan.read_bytes()))
        self.assertEqual(receipt["environment"]["jobId"], "job.42")
        self.assertEqual(receipt["sourceDigest"], hashlib.sha256(self.sample.read_bytes()).hexdigest())
        checksum = receipt.pop("outputDigest")
        self.assertEqual(checksum, digest(receipt))
        return receipt["result"]

    def test_ocean_separates_station_season_and_region(self):
        result = self.calculate()
        self.assertEqual(result["status"], "complete")
        self.assertEqual(len(result["groups"]), 3)
        winter = next(g for g in result["groups"] if g["region"] == "bay" and g["season"] == "winter")
        self.assertEqual((winter["count"], winter["baselineMae"], winter["candidateMae"]), (2, "2", "1"))
        self.assertAlmostEqual(float(winter["baselineRmse"]), 5 ** 0.5)
        self.assertEqual(result["overall"]["maeReduction"], "0.75")

    def test_missing_is_visible_and_not_silently_scored(self):
        self.sample.write_bytes(self.sample.read_bytes().replace(b",22,26", b",22,"))
        result = self.calculate()
        self.assertEqual(result["status"], "incomplete")
        summer = next(g for g in result["groups"] if g["season"] == "summer")
        self.assertEqual((summer["count"], summer["missing"]), (0, 1))
        self.assertNotIn("candidateMae", summer)

    def test_negative_reduction_and_empty_pairs_replay_without_float_rounding(self):
        header = self.sample.read_bytes().splitlines()[0]
        self.sample.write_bytes(b"\n".join([header,
            b"bay,A,summer,2025-08-01T00:00Z,degC,-1.000001,-1,-1.000003",
            b"bay,A,summer,2025-08-01T00:01Z,degC,0,0,0",
            b"bay,A,summer,2025-08-01T00:02Z,degC,0,0,0",
        ]))
        result = self.calculate()["overall"]
        self.assertEqual((result["baselineMae"], result["candidateMae"]), ("0.000000333333", "0.000000666667"))
        self.assertEqual(result["maeReduction"], "-0.000000333333")
        self.output.unlink()
        self.sample.write_bytes(header + b"\nbay,A,summer,2025-08-01T00:00Z,degC,,0,1")
        self.assertEqual(self.calculate()["overall"], {"count": 0, "missing": 1})

    def test_tsv_bom_and_sub_unit_changes_survive_large_offsets(self):
        rows = ["region,station,season,time,unit,observed,baseline,candidate",
                "东海,甲,夏,2025-08-01T03:00Z,1,999999999999.999999,999999999999.999997,999999999999.999998"]
        self.sample.write_bytes("\r\n".join(rows).replace(",", "\t").encode("utf-8-sig"))
        scores = self.calculate()["overall"]
        self.assertEqual((scores["baselineRmse"], scores["maeReduction"]), ("0.000002", "0.000001"))

    def test_refuses_duplicate_instant_in_another_season_and_bad_values(self):
        original = self.sample.read_bytes()
        duplicate = b"bay,A,spring,2025-02-01T08:00+08:00,degC,8,11,9\n"
        for invalid in (original.rstrip() + b"\n" + duplicate, original.replace(b",22,26", b",NaN,26"),
                        original.replace(b"degC", b"K", 1), original.replace(b"T00:00Z", b"T00:00", 1),
                        original.replace(b"2025-08-01", b"2025-02-30"), original[:30], original + b"\xff"):
            self.sample.write_bytes(invalid)
            self.invoke("run", ok=False)
            self.assertFalse(self.output.exists())

    def test_classification_by_region_and_truth(self):
        self.fixture("classification")
        result = self.calculate()
        self.assertEqual(result["status"], "complete")
        self.assertEqual((result["train"], result["test"]), (2, 4))
        water = next(g for g in result["groups"] if g["region"] == "south" and g["label"] == "water")
        self.assertEqual((water["count"], water["baselineCorrect"], water["candidateCorrect"]), (2, 0, 2))

    def test_replay_catches_a_repeatable_error_in_the_original_scorer(self):
        # The same bug remains installed for both invocations. A simple replay
        # through that scorer would accept its own internally consistent hash.
        for method, scorer in [("regional-errors", "regional"), ("classification", "classification")]:
            with self.subTest(method=method):
                self.fixture(method)
                self.output = self.plan.with_name(method + ".json")
                original = getattr(compute, scorer)

                def transposed(*args):
                    result, summary = original(*args)
                    rows = result["groups"]
                    rows[0]["region"], rows[-1]["region"] = rows[-1]["region"], rows[0]["region"]
                    return result, summary

                with patch.object(compute, scorer, transposed):
                    self.invoke("run")
                    self.invoke("verify", ok=False)

    def test_replay_does_not_depend_on_group_sort_order_or_equal_group_sizes(self):
        lines = self.sample.read_bytes().splitlines()
        self.sample.write_bytes(b"\n".join([lines[0], *reversed(lines[1:])]))
        result = self.calculate()
        self.assertEqual([group["count"] for group in result["groups"]], [1, 2, 1])
        self.assertEqual((result["overall"]["baselineMae"], result["overall"]["candidateMae"]), ("2.25", "1.5"))

    def test_cross_split_leakage_withholds_every_score(self):
        self.fixture("classification")
        self.sample.write_bytes(self.sample.read_bytes().replace(b"N2,003", b"N1,003").replace(b"S2,004", b"S2,002"))
        result = self.calculate()
        self.assertEqual(result["status"], "leakage")
        self.assertEqual((result["leakedBlocks"], result["leakedSamples"]), (1, 1))
        self.assertNotIn("groups", result)
        self.assertNotIn("accuracy", json.dumps(result).lower())

    def test_integer_program_max_and_feasible_baseline(self):
        self.fixture("integer-program")
        result = self.calculate()
        self.assertEqual(result["status"], "complete")
        self.assertEqual(result["solution"], [1, 8, 1])
        self.assertEqual((result["objective"], result["baselineObjective"]), (27, 25))

    def test_minimize_with_negative_bounds_and_ties(self):
        self.fixture("integer-program")
        write(self.sample, dict(sense="min", variables=["x", "y"], bounds=[[-2, 4], [-4, 3]],
                                objective=[1, -1], candidate=[-2, -2],
                                constraints=[dict(coefficients=[1, -1], relation="=", rhs=0)]))
        result = self.calculate()
        self.assertEqual((result["solution"], result["objective"], result["candidateObjective"]), ([-2, -2], 0, 0))

    def test_optional_solver_compares_exact_optimum_and_shape(self):
        self.fixture("integer-program")
        binary = str(self.sample.with_name("glpsol"))

        def solve(command, **options):
            self.assertEqual(command, [binary, "--lp", "model.lp", "--write", "model.sol"])
            self.assertNotIn("shell", options)
            self.assertIn("Generals", Path(options["cwd"], "model.lp").read_text())
            Path(options["cwd"], "model.sol").write_bytes(response)
            return subprocess.CompletedProcess(command, 0)

        with patch("shutil.which", return_value=binary), patch("subprocess.run", side_effect=solve):
            for response in (b"s mip 3 3 o 26\n", b"s mip 3 3 f 27\n", b"s mip 2 3 o 27\n"):
                self.invoke("run", "--check-glpk", ok=False)
                self.assertFalse(self.output.exists())
            response = b"s mip 3 3 o 27\n"
            self.invoke("run", "--check-glpk")
            self.invoke("verify")

    def test_infeasible_and_impossible_candidate(self):
        self.fixture("integer-program")
        data = json.loads(self.sample.read_bytes())
        data["candidate"] = [1, 8, 6]
        write(self.sample, data)
        self.invoke("run", ok=False)
        del data["candidate"], data["baseline"]
        data["constraints"][1]["rhs"] = 100
        write(self.sample, data)
        result = self.calculate()
        self.assertEqual(result["status"], "infeasible")
        self.assertNotIn("solution", result)

    def test_witness_and_bounded_claim(self):
        self.fixture("counterexample")
        result = self.calculate()
        self.assertEqual((result["status"], result["witness"], result["value"]), ("counterexample", 2, "-1"))
        self.output.unlink()
        data = json.loads(self.sample.read_bytes())
        data["lower"] = 3
        write(self.sample, data)
        result = self.calculate()
        self.assertEqual(result["status"], "bounded")
        self.assertEqual(result["checked"], 8)

    def test_replay_rejects_changed_plan_bytes_job_and_rehashed_fake_score(self):
        self.calculate()
        self.invoke("verify", "--job-id", "job.41", ok=False)
        source = self.sample.read_bytes()
        self.sample.write_bytes(b"\xef\xbb\xbf" + source)
        self.invoke("verify", ok=False)
        self.sample.write_bytes(source)
        plan = json.loads(self.plan.read_bytes())
        write(self.plan, {**plan, "nodeId": "different"})
        self.invoke("verify", ok=False)
        write(self.plan, plan)
        receipt = json.loads(self.output.read_bytes())
        receipt.pop("outputDigest")
        receipt["result"]["overall"]["candidateMae"] = "5"
        write(self.output, {**receipt, "outputDigest": digest(receipt)})
        self.invoke("verify", ok=False)
        self.invoke("run", ok=False)

    def test_plan_and_resource_guards(self):
        original = self.plan.read_bytes()
        plan = json.loads(original)
        for invalid in ({"version": True}, {"ticketId": "../escape"}, {"command": "anything"},
                        {"resources": {**plan["resources"], "storageBytes": 1}},
                        {"resources": {**plan["resources"], "gpu": True}}):
            write(self.plan, {**plan, **invalid})
            self.invoke("run", ok=False)
            self.assertFalse(self.output.exists())
        self.plan.write_bytes(b'{"version":1,' + original[1:])
        self.invoke("run", ok=False)

    def test_batch_keeps_independent_success_and_picks_up_scheduler(self):
        second = self.plan.with_name("second.json")
        write(second, {**json.loads(self.plan.read_bytes()), "ticketId": "second"})
        missing = second.with_name("missing")
        with patch.dict(os.environ, {"SLURM_JOB_ID": "123"}, clear=True):
            self.invoke("run", "--also", second, missing, self.output.with_name("none.json"), ok=False)
        self.assertEqual(json.loads(self.output.read_bytes())["environment"]["jobId"], "123")

    def test_expired_plan_creates_no_output(self):
        with patch.object(compute.time, "monotonic", side_effect=[0, 70]):
            self.invoke("run", ok=False)
        self.assertFalse(self.output.exists())


if __name__ == "__main__":
    unittest.main()
