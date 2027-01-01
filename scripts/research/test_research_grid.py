"""Small, offline CF fixtures exercising the same worker as a site job."""

import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import research_compute as compute


def available(name):
    return importlib.util.find_spec(name) is not None


@unittest.skipUnless(all(map(available, ("numpy", "scipy", "xarray"))), "requires the site's grid stack")
class GridTest(unittest.TestCase):
    def setUp(self):
        import numpy as np
        import xarray as xr
        self.np = np
        self.xr = xr
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.plan = compute.document(str(Path(__file__).with_name("examples") / "plan.json"))
        self.recipe = self.root / "run.grid.json"
        self.receipt = self.root / "receipt.json"
        self.spec = dict(version=1, standardName="air_temperature", unit="K", validTime="2025-06-10T12:00:00Z")
        for name in ("reference", "baseline", "candidate", "area"):
            self.spec[name] = dict(path=name + ".nc", variable="field")
        self.write("reference", [[290, 290], [291, 291]])
        self.write("baseline", [[292, 292], [293, 293]])
        self.write("candidate", [[290, 290], [294, 294]])
        self.write("area", [[1, 1], [9, 9]])
        self.save()

    def write(self, name, values, *, unit=None, hours=12, lon=(10, 20), lat=(60, 0), level=None,
              variable="air_temperature", init=0, series=False, method=None, lead=False):
        np, xr = self.np, self.xr
        area = name == "area"
        attrs = dict(standard_name="cell_area" if area else variable, units=unit or ("m2" if area else "K"))
        if method:
            attrs["cell_methods"] = method
        data = xr.DataArray(np.array(values, dtype=float), dims=("lat", "lon"), coords={
            "lat": ("lat", list(lat), dict(standard_name="latitude", units="degrees_north")),
            "lon": ("lon", list(lon), dict(standard_name="longitude", units="degrees_east")),
        }, name="field", attrs=attrs)
        start = np.datetime64("2025-06-10T00:00:00", "ns")
        if not area:
            data = data.assign_coords(time=start + np.timedelta64(init if lead else hours, "h"))
        if name in ("baseline", "candidate"):
            if lead:
                data = data.assign_coords(lead_time=xr.DataArray(hours - init, attrs={"units": "hours"}))
            else:
                data = data.assign_coords(forecast_reference_time=start + np.timedelta64(init, "h"))
        if level is not None:
            data = data.assign_coords(height=xr.DataArray(level, attrs={"units": "m", "standard_name": "height"}))
        if series:
            data = data.expand_dims(member=[1])
        data.to_netcdf(self.root / (name + ".nc"), engine="scipy")

    def save(self):
        self.recipe.write_text(json.dumps(self.spec), encoding="utf-8")

    def run_worker(self, replay=False):
        return compute.execute(self.plan, str(self.recipe), str(self.receipt), replay=replay, job="52")

    def test_area_changes_order_and_replay_is_independent_of_chunk_size(self):
        result = self.run_worker()
        field = result["result"]
        self.assertEqual(field["status"], "complete")
        self.assertEqual(field["overall"]["maeReduction"], "0.5")
        self.assertEqual(field["grid"]["byArea"]["maeReduction"], "-0.7")
        self.assertEqual(field["grid"]["byArea"]["candidateRmse"], "2.846049894152")
        self.assertEqual(field["grid"]["coverage"], "1")
        self.assertEqual(field["grid"]["weighting"], "cell_area")
        self.assertTrue(field["grid"]["orderChanged"])
        self.assertEqual(field["grid"]["forecastReferenceTime"], "2025-06-10T00:00:00Z")
        self.assertNotIn("candidate.nc", self.receipt.read_text(encoding="utf-8"))
        with patch.object(compute.grid_worker(), "BLOCK_CELLS", 2):
            self.assertEqual(result, self.run_worker(replay=True))

    def test_validity_and_available_at_are_independent(self):
        self.spec["decision"] = dict(cutoff="2025-06-10T03:00:00Z", baselineAvailable="2025-06-10T02:00:00Z",
                                     candidateAvailable="2025-06-10T03:01:00Z")
        self.save()
        with self.assertRaisesRegex(compute.Rejected, "availability"):
            self.run_worker()
        self.spec["decision"]["candidateAvailable"] = "2025-06-10T03:00:00Z"
        self.save()
        self.write("candidate", [[290, 290], [294, 294]], lead=True)
        self.assertEqual(self.run_worker()["result"]["grid"]["decision"], self.spec["decision"])

    def test_empty_intersection_is_incomplete_without_numeric_scores(self):
        self.write("reference", [[self.np.nan] * 2] * 2)
        field = self.run_worker()["result"]
        self.assertEqual(field["grid"]["byArea"], {"count": 0, "missing": 4})
        self.assertEqual(field["grid"]["coverage"], "0")
        self.assertFalse(field["grid"]["orderChanged"])
        self.assertEqual(self.run_worker(True)["result"], field)

    def test_duplicate_variable_cannot_verify_itself(self):
        (self.root / "renamed.nc").write_bytes((self.root / "candidate.nc").read_bytes())
        self.spec["reference"] = {**self.spec["candidate"], "path": "renamed.nc"}
        self.save()
        with self.assertRaisesRegex(compute.Rejected, "same-grid-field"):
            self.run_worker()

    def test_area_units_and_rounding_do_not_change_a_replayed_population(self):
        self.write("area", [[0.000001, 0.000001], [0.000009, 0.000009]], unit="km2")
        self.write("candidate", [[290.0000005, 290.0000015], [294, 294]])
        field = self.run_worker()["result"]
        self.assertEqual(field["grid"]["totalWeight"], "20000000")
        self.assertEqual(field["overall"]["candidateMae"], "1.5000005")
        self.assertEqual(self.run_worker(True)["result"], field)

    def test_does_not_collapse_valid_times_or_ignore_extra_forecast_periods(self):
        self.write("candidate", [[290, 291], [292, 293]], hours=11, lead=True)
        with self.assertRaisesRegex(compute.Rejected, "forecast-lead"):
            self.run_worker()
        self.write("candidate", [[290, 291], [292, 293]], hours=11, lead=False)
        with self.assertRaisesRegex(compute.Rejected, "valid-time"):
            self.run_worker()

    def test_area_is_computed_on_the_intersection_and_never_filled(self):
        self.write("reference", [[290, 290], [291, self.np.nan]])
        self.write("candidate", [[self.np.nan, 290], [294, 294]])
        field = self.run_worker()["result"]
        self.assertEqual((field["status"], field["overall"]["count"]), ("incomplete", 2))
        self.assertEqual(field["grid"]["byArea"]["missing"], 2)
        self.assertEqual(field["grid"]["coverage"], "0.5")
        self.assertEqual(self.run_worker(True)["result"], field)

    def test_rejects_misalignment_and_unsupported_semantics_before_writing(self):
        for kwargs, reason in ((dict(hours=13), "valid-time"), (dict(init=1), "forecast-origin"),
                               (dict(unit="degC"), "variable-unit"), (dict(variable="soil_temperature"), "variable-unit"),
                               (dict(level=2), "level"), (dict(series=True), "dimension"),
                               (dict(lon=(20, 10)), "coordinates"), (dict(lon=(0, 360)), "longitude"),
                               (dict(method="time: mean"), "cell-method")):
            with self.subTest(kwargs=kwargs):
                self.write("candidate", [[290, 290], [294, 294]], **kwargs)
                with self.assertRaisesRegex(compute.Rejected, reason):
                    self.run_worker()
                self.assertFalse(self.receipt.exists())

    def test_rejects_nonpositive_missing_or_infinite_areas(self):
        for area in (0, -1, self.np.nan, self.np.inf):
            self.write("area", [[1, 1], [9, area]])
            with self.assertRaisesRegex(compute.Rejected, "cell-area"):
                self.run_worker()

    def test_subset_is_explicit_and_original_files_are_bound(self):
        self.write("candidate", [[290, 290], [294, 294]], series=True)
        self.spec["candidate"]["select"] = {"member": 0}
        self.save()
        paths = ["plan.json", str(self.recipe), str(self.receipt)]
        first = compute.submission_binding(self.plan, paths)
        self.run_worker()
        self.write("candidate", [[290, 290], [294, 295]], series=True)
        self.assertNotEqual(first, compute.submission_binding(self.plan, paths))
        with self.assertRaisesRegex(compute.Rejected, "receipt-mismatch"):
            self.run_worker(True)

    def test_no_remote_or_parent_paths_and_no_silent_fallback(self):
        for path in ("../candidate.nc", "https://invalid.example/ref.nc", r"\\server\file.nc", "D:/field.nc"):
            self.spec["candidate"]["path"] = path
            self.save()
            with self.assertRaisesRegex(compute.Rejected, "grid-path"):
                self.run_worker()
        self.spec["candidate"]["path"] = "candidate.nc"
        self.spec.pop("area")
        self.save()
        with self.assertRaisesRegex(compute.Rejected, "weighting"):
            self.run_worker()

    @unittest.skipUnless(available("weatherbenchX"), "optional WeatherBench-X")
    def test_real_weatherbenchx_grid_weighting(self):
        self.spec.pop("area")
        self.spec["weighting"] = "weatherbenchX"
        self.save()
        field = self.run_worker()["result"]
        self.assertEqual(field["grid"]["weighting"], "weatherbenchX")
        self.assertEqual(field["grid"]["byArea"]["candidateMae"], "2")
        self.assertEqual(self.run_worker(True)["result"], field)


if __name__ == "__main__":
    unittest.main()
