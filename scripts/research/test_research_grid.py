"""Small, offline CF fixtures exercising the same worker as a site job."""

import importlib.util
import json
import os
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

    def edit(self, role, change):
        """Edit the declared NetCDF metadata, before xarray decodes clocks or applies bounds."""
        path = self.root / (role + ".nc")
        with self.xr.open_dataset(path, engine="scipy", decode_times=False, decode_timedelta=False) as source:
            original = source.load()
        edited = change(original)
        (original if edited is None else edited).to_netcdf(path, engine="scipy")

    def bounds(self, role, dim, values, *, linked=True, **attrs):
        def attach(ds):
            key = dim + "_bounds"
            if linked:
                ds[dim].attrs["bounds"] = key
            ds[key] = (ds[dim].dims + ("vertices",), values, attrs)
        self.edit(role, attach)

    def temperature_grid(self, variable, unit, first):
        self.receipt = self.root / f"{variable}-{unit}.json"
        self.spec.update(standardName=variable, unit=unit)
        self.write("reference", [[first, 0], [1, 2]], variable=variable, unit=unit)
        self.write("baseline", [[1, 2], [3, 4]], variable=variable, unit=unit)
        self.write("candidate", [[first, 0], [3, 4]], variable=variable, unit=unit)
        self.save()

    def test_units_metadata_cannot_silently_convert_an_absolute_temperature_to_a_difference(self):
        for role in ("reference", "baseline"):
            self.edit(role, lambda ds: ds.field.attrs.update(units_metadata="temperature: on_scale"))
        for i, metadata in enumerate(("temperature: difference", "temperature: unknown", "", "on_scale", 7)):
            with self.subTest(metadata=metadata):
                self.receipt = self.root / f"invalid-{i}.json"
                self.edit("candidate", lambda ds: ds.field.attrs.update(units_metadata=metadata))
                with self.assertRaisesRegex(compute.Rejected, "temperature-metadata"):
                    self.run_worker()
                self.assertFalse(self.receipt.exists())
        self.receipt = self.root / "valid.json"
        self.edit("candidate", lambda ds: ds.field.attrs.update(units_metadata="temperature: on_scale"))
        self.assertEqual(self.run_worker()["result"]["status"], "complete")
        self.run_worker(replay=True)
        self.edit("reference", lambda ds: ds.field.attrs.update(units_metadata="temperature: difference"))
        with self.assertRaisesRegex(compute.Rejected, "temperature-metadata"):
            self.run_worker(replay=True)

    def test_cf_declared_differences_require_compatible_quantities_and_do_not_override_the_floor(self):
        self.temperature_grid("air_temperature_anomaly", "K", -2)
        self.edit("reference", lambda ds: ds.field.attrs.update(units_metadata="temperature: difference"))
        self.edit("baseline", lambda ds: ds.field.attrs.update(units_metadata="temperature: on_scale"))
        with self.assertRaisesRegex(compute.Rejected, "temperature-metadata"):
            self.run_worker()
        self.edit("baseline", lambda ds: ds.field.attrs.update(units_metadata="temperature: difference"))
        self.assertEqual(self.run_worker()["result"]["status"], "complete")
        self.run_worker(replay=True)
        self.temperature_grid("temperature_range", "K", -2)
        self.edit("candidate", lambda ds: ds.field.attrs.update(units_metadata="temperature: difference"))
        with self.assertRaisesRegex(compute.Rejected, "variable-unit"):
            self.run_worker()
        self.temperature_grid("air_pressure", "Pa", 95000)
        self.edit("candidate", lambda ds: ds.field.attrs.update(units_metadata="temperature: on_scale"))
        with self.assertRaisesRegex(compute.Rejected, "temperature-metadata"):
            self.run_worker()

    def test_signed_temperature_differences_score_in_native_units_and_replay(self):
        for variable, unit in (("air_temperature_anomaly", "K"), ("temperature_bias", "K"),
                               ("change_in_air_temperature", "K"), ("sea_surface_temperature_difference", "degC"),
                               ("delta_temperature", "delta_K"), ("soil_temperature_error", "delta_degF"),
                               ("surface_air_temperature_increment", "Δ°C")):
            with self.subTest(variable=variable, unit=unit):
                self.temperature_grid(variable, unit, -2)
                receipt = self.run_worker()
                result = receipt["result"]
                self.assertEqual((result["status"], result["unit"]), ("complete", unit))
                self.assertEqual(result["grid"]["standardName"], variable)
                self.assertEqual(result["overall"]["baselineMae"], "2.25")
                self.assertEqual(result["grid"]["byArea"]["candidateMae"], "1.8")
                with patch.object(compute.grid_worker(), "BLOCK_CELLS", 1):
                    self.assertEqual(receipt, self.run_worker(True))

    def test_temperature_absolute_zero_is_inclusive_in_each_scale(self):
        for unit, zero in (("K", 0), ("degree_Celsius", -273.15), ("℃", -273.15), ("degF", -459.67)):
            with self.subTest(unit=unit):
                self.temperature_grid("air_temperature", unit, zero)
                self.assertEqual(self.run_worker()["result"]["overall"]["count"], 4)
                self.receipt.unlink()
                self.write("baseline", [[1, 2], [3, zero - 1e-7]], unit=unit)
                with self.assertRaisesRegex(compute.Rejected, "variable-unit"):
                    self.run_worker()
                self.assertFalse(self.receipt.exists())

    def test_temperature_negative_kelvin_needs_an_explicit_signed_quantity_and_valid_unit(self):
        for variable, unit, value in (
            ("air_temperature", "Kelvin", -1), ("soil_temperature", "kelvin", -1),
            ("temperature_range", "K", -1), ("air_temperature_standard_deviation", "K", -1),
            ("anomaly", "K", -1), ("temperature_bias_adjusted", "K", -1), ("pressure_bias", "K", -1),
            ("air_temperature", "delta_K", 1), ("sea_surface_temperature_anomaly", "hPa", 1),
        ):
            with self.subTest(variable=variable, unit=unit):
                self.temperature_grid(variable, unit, value)
                with self.assertRaisesRegex(compute.Rejected, "variable-unit"):
                    self.run_worker()
                self.assertFalse(self.receipt.exists())

    def test_declared_range_masks_common_rows_and_keeps_inclusive_endpoints(self):
        self.write("candidate", [[290, 291], [999, 289]])
        self.edit("candidate", lambda ds: ds.field.attrs.update(valid_range=[290., 291.]))
        receipt = self.run_worker()
        result = receipt["result"]
        self.assertEqual(result["status"], "incomplete")
        self.assertEqual(result["overall"]["count"], 2)
        self.assertEqual(result["overall"]["candidateMae"], "0.5")
        self.assertEqual(result["grid"]["byArea"]["missing"], 2)
        self.assertEqual(result["grid"]["coverage"], "0.1")
        with patch.object(compute.grid_worker(), "BLOCK_CELLS", 1):
            self.assertEqual(receipt, self.run_worker(True))

    def test_one_sided_limits_on_different_fields_share_one_mask(self):
        self.edit("reference", lambda ds: ds.field.attrs.update(valid_min=291.))
        self.write("baseline", [[292, 292], [293, 294]])
        self.edit("baseline", lambda ds: ds.field.attrs.update(valid_max=293.))
        result = self.run_worker()["result"]
        self.assertEqual(result["grid"]["coverage"], "0.45")
        self.assertEqual(result["overall"]["count"], 1)
        self.assertEqual(result["grid"]["byArea"]["baselineMae"], "2")
        self.assertEqual(result["grid"]["byArea"]["candidateMae"], "3")

    def test_selected_coordinate_limits_do_not_include_other_members(self):
        def members(ds):
            ds = ds.expand_dims(member=[1, 2])
            ds.member.attrs["valid_max"] = 1
            return ds

        self.edit("candidate", members)
        self.spec["candidate"]["select"] = {"member": 1}
        self.save()
        with self.assertRaisesRegex(compute.Rejected, "coordinate-valid-range"):
            self.run_worker()
        self.spec["candidate"]["select"] = {"member": 0}
        self.save()
        self.assertEqual(self.run_worker()["result"]["status"], "complete")

    @unittest.skipUnless(available("netCDF4"), "optional NetCDF4 backend")
    def test_netcdf4_range_mask_combines_with_existing_fill_value_on_selected_layer(self):
        # An explicit fill code can lie inside the otherwise valid range.
        np = self.np
        path = self.root / "candidate.nc"
        with self.xr.open_dataset(path, engine="scipy") as source:
            ds = source.load().expand_dims(member=[1, 2])
        ds["field"] = (("member", "lat", "lon"), np.array([[[0, 0], [0, 0]], [[0, 1], [2, 3]]], dtype=np.int16),
                       dict(standard_name="air_temperature", units="K", _FillValue=np.int16(1),
                            scale_factor=0.5, add_offset=290., valid_range=np.array([0, 2], dtype=np.int16)))
        ds.to_netcdf(path, engine="netcdf4")
        self.spec["candidate"]["select"] = {"member": 1}
        self.save()
        receipt = self.run_worker()
        self.assertEqual(receipt["result"]["grid"]["coverage"], "0.5")
        self.assertEqual(receipt["result"]["overall"]["count"], 2)
        self.assertEqual(receipt["result"]["overall"]["candidateMae"], "0")
        self.assertEqual(receipt, self.run_worker(True))

    def test_packed_unsigned_codes_and_range_endpoints_use_the_same_signedness(self):
        np = self.np

        def pack(ds):
            ds["field"] = (("lat", "lon"), np.array([[-1, -2], [0, 1]], dtype=np.int16),
                           dict(standard_name="air_temperature", units="K", _Unsigned="true",
                                scale_factor=0.0001, add_offset=290., valid_range=np.array([0, -2], dtype=np.int16)))
        self.edit("candidate", pack)
        receipt = self.run_worker()
        self.assertEqual(receipt["result"]["grid"]["coverage"], "0.95")
        self.assertEqual(receipt["result"]["overall"]["count"], 3)
        self.assertEqual(receipt, self.run_worker(True))

    def test_packed_ranges_are_checked_before_offset_even_when_decoded_values_round_together(self):
        np = self.np
        for packing in (dict(scale_factor=0.5, add_offset=290.), dict(add_offset=np.int16(290)),
                        dict(scale_factor=-0.5, add_offset=290.), dict(scale_factor=1e-16, add_offset=290.)):
            with self.subTest(packing=packing):
                def pack(ds):
                    # Reverse storage order to distinguish the first latitude
                    # band from the first longitude in block reads.
                    ds["field"] = (("lon", "lat"), np.array([[0, -1], [10, 11]], dtype=np.int16),
                                   dict(standard_name="air_temperature", units="K", **packing,
                                        valid_min=np.int16(0), valid_max=np.int16(10)))
                self.write("candidate", [[290, 290], [294, 294]])
                self.edit("candidate", pack)
                with patch.object(compute.grid_worker(), "BLOCK_CELLS", 1):
                    receipt = self.run_worker()
                grid = receipt["result"]["grid"]
                self.assertEqual(grid["coverage"], "0.1")
                self.assertEqual(grid["byArea"]["count"], 2)
                self.assertEqual(self.run_worker(True), receipt)
                self.receipt.unlink()

    def test_conflicting_or_malformed_valid_limits_cannot_change_the_sample(self):
        for attrs in (dict(valid_range=[290., 300.], valid_min=290.), dict(valid_range=[300., 290.]),
                      dict(valid_min=292., valid_max=291.), dict(valid_max=[291., 300.]),
                      dict(valid_range=[280., self.np.nan]), dict(valid_range=[280., 290., 300.]),
                      dict(valid_min="290")):
            with self.subTest(attrs=attrs):
                self.write("candidate", [[290, 290], [294, 294]])
                self.edit("candidate", lambda ds: ds.field.attrs.update(attrs))
                with self.assertRaisesRegex(compute.Rejected, "valid-range"):
                    self.run_worker()
                self.assertFalse(self.receipt.exists())

    def test_area_coordinates_and_bounds_outside_valid_range_block_the_domain(self):
        for name in ("field", "lat", "lon_bounds"):
            with self.subTest(name=name):
                self.write("area", [[1, 1], [9, 9]])
                if name == "lon_bounds":
                    for role in ("reference", "baseline", "candidate", "area"):
                        self.bounds(role, "lon", [[5, 15], [15, 25]])
                self.edit("area", lambda ds: ds[name].attrs.update(valid_max=8))
                with self.assertRaisesRegex(compute.Rejected, "valid-range"):
                    self.run_worker()
                self.assertFalse(self.receipt.exists())

    def test_equal_centers_do_not_imply_equal_cell_support(self):
        lat = [[90, 30], [30, -30]]
        self.bounds("reference", "lat", lat)
        with self.assertRaisesRegex(compute.Rejected, "grid-bounds"):
            self.run_worker()
        for role in ("candidate", "baseline", "area"):
            self.bounds(role, "lat", lat)
        self.bounds("area", "lat", [[90, 30], [30, -20]])
        with self.assertRaisesRegex(compute.Rejected, "grid-bounds"):
            self.run_worker()
        self.bounds("area", "lat", lat)
        self.bounds("candidate", "lat", [[90, 20], [20, -30]])
        with self.assertRaisesRegex(compute.Rejected, "grid-bounds"):
            self.run_worker()
        self.assertFalse(self.receipt.exists())
        self.bounds("candidate", "lat", lat)
        for role in ("reference", "baseline", "candidate", "area"):
            self.bounds(role, "lon", [[5, 15], [15, 25]])
        with patch.object(compute.grid_worker(), "BLOCK_CELLS", 1):
            result = self.run_worker()
        self.assertEqual(result["result"]["grid"]["coverage"], "1")
        self.assertEqual(result, self.run_worker(True))

    def test_equal_but_malformed_bounds_are_not_accepted(self):
        for lat, attrs in (([[90, 70], [30, -30]], {}), ([[90, 10], [30, -30]], {}),
                           ([[91, 30], [30, -30]], {}), ([[90, 30], [30, self.np.nan]], {}),
                           ([[90, 30], [30, -30]], {"units": "radians"})):
            with self.subTest(lat=lat, attrs=attrs):
                for role in ("reference", "baseline", "candidate", "area"):
                    self.bounds(role, "lat", lat, **attrs)
                with patch.object(compute.grid_worker(), "BLOCK_CELLS", 1):
                    with self.assertRaisesRegex(compute.Rejected, "grid-bounds"):
                        self.run_worker()
                self.assertFalse(self.receipt.exists())

    def test_noninstant_steps_block_scoring_even_if_cf_indicates_a_point(self):
        for index, attrs in enumerate((
            {"GRIB_stepType": "accum"},
            {"stepType": "max"},
            {"GRIB_stepType": "avg", "cell_methods": "time: point"},
            {"stepType": "instant", "GRIB_stepType": "min"},
            {"GRIB_stepType": "unknown"},
            {"stepType": 0},
            {"GRIB_stepType": "instant", "cell_methods": "time: sum"},
            {"GRIB_stepType": "instant", "cell_methods": " "},
        )):
            with self.subTest(attrs=attrs):
                self.receipt = self.root / f"test-{index}.json"
                self.write("candidate", [[290, 290], [294, 294]])
                self.edit("candidate", lambda ds: ds.field.attrs.update(attrs))
                with self.assertRaisesRegex(compute.Rejected, "cell-method"):
                    self.run_worker()
                self.assertFalse(self.receipt.exists())

    def test_step_types_must_agree_across_the_file_and_selected_field(self):
        self.edit("baseline", lambda ds: ds.field.attrs.update(stepType="instant"))
        self.edit("candidate", lambda ds: ds.field.attrs.update(GRIB_stepType="instant", cell_methods="time: point"))
        self.edit("reference", lambda ds: ds.field.attrs.update(GRIB_stepType="instant"))
        self.edit("reference", lambda ds: ds.attrs.update(stepType="accum"))
        with self.assertRaisesRegex(compute.Rejected, "cell-method"):
            self.run_worker()
        self.edit("reference", lambda ds: ds.attrs.update(stepType="instant"))
        receipt = self.run_worker()
        self.assertEqual(receipt, self.run_worker(True))

    def test_time_bounds_cannot_silently_turn_an_interval_into_an_instant(self):
        self.edit("candidate", lambda ds: ds.field.attrs.update(GRIB_stepType="instant"))
        for role in ("reference", "baseline", "candidate"):
            with self.subTest(role=role):
                self.bounds(role, "time", [-1, 0])
                with self.assertRaisesRegex(compute.Rejected, "time-bounds"):
                    self.run_worker()
                self.assertFalse(self.receipt.exists())
                self.bounds(role, "time", [0, 0])
        self.edit("candidate", lambda ds: ds.field.attrs.update(cell_methods="time: point"))
        self.bounds("candidate", "time", [1, 2])
        with self.assertRaisesRegex(compute.Rejected, "time-bounds"):
            self.run_worker()
        self.bounds("candidate", "time", [-1, 0])
        self.assertEqual(self.run_worker()["result"]["grid"]["validTime"], self.spec["validTime"])

    def test_orphaned_or_unreadable_time_support_is_rejected(self):
        self.bounds("candidate", "time", [-1, 0], linked=False)
        with self.assertRaisesRegex(compute.Rejected, "time-bounds"):
            self.run_worker()
        self.edit("candidate", lambda ds: ds.time.attrs.update(bounds="missing"))
        with self.assertRaisesRegex(compute.Rejected, "time-bounds"):
            self.run_worker()
        self.write("candidate", [[290, 290], [294, 294]], lead=True)
        self.bounds("candidate", "lead_time", [6, 12], units="hours")
        with self.assertRaisesRegex(compute.Rejected, "time-bounds"):
            self.run_worker()
        self.assertFalse(self.receipt.exists())

    def test_a_selected_dimension_needs_a_real_unambiguous_coordinate(self):
        self.spec["candidate"]["select"] = {"member": 0}
        self.save()
        for transform in (lambda ds: ds.drop_vars("member"),
                          lambda ds: self.xr.concat([ds, ds], dim="member", data_vars="minimal"),
                          lambda ds: ds.assign_coords(member=[self.np.nan])):
            with self.subTest(transform=transform):
                self.write("candidate", [[290, 290], [294, 294]], series=True)
                self.edit("candidate", transform)
                with self.assertRaisesRegex(compute.Rejected, "selection-coordinate|ensemble-member"):
                    self.run_worker()
                self.assertFalse(self.receipt.exists())

    def test_missing_clock_or_level_units_have_no_implicit_default(self):
        self.edit("reference", lambda ds: ds.drop_vars("time"))
        with self.assertRaisesRegex(compute.Rejected, "valid-time"):
            self.run_worker()
        self.write("reference", [[290, 290], [291, 291]])
        self.edit("reference", lambda ds: ds.time.attrs.clear())
        with self.assertRaisesRegex(compute.Rejected, "grid-time"):
            self.run_worker()
        for i, role in enumerate(("reference", "baseline", "candidate")):
            self.write(role, [[290 + i, 290], [291, 291]], level=2)
            self.edit(role, lambda ds: ds.height.attrs.update(units=" "))
        with self.assertRaisesRegex(compute.Rejected, "level"):
            self.run_worker()
        self.assertFalse(self.receipt.exists())
        for i, role in enumerate(("reference", "baseline", "candidate")):
            self.write(role, [[290 + i, 290], [291, 291]], level=2.0 if i else 2)
        self.assertEqual(self.run_worker()["result"]["status"], "complete")

    @unittest.skipUnless(available("weatherbenchX"), "optional WeatherBench-X")
    def test_explicit_domain_edges_must_match_weatherbenchx_midpoints(self):
        self.spec.pop("area")
        self.spec["weighting"] = "weatherbenchX"
        self.save()
        for role in ("reference", "baseline", "candidate"):
            self.bounds(role, "lat", [[90, 30], [30, -25]])
        with self.assertRaisesRegex(compute.Rejected, "weighting-bounds"):
            self.run_worker()
        for role in ("reference", "baseline", "candidate"):
            self.bounds(role, "lat", [[90, 30], [30, -30]])
        self.assertEqual(self.run_worker()["result"]["grid"]["byArea"]["candidateMae"], "2")

    @unittest.skipUnless(available("weatherbenchX"), "optional WeatherBench-X")
    def test_inferred_longitude_widths_must_not_overlap_across_the_seam(self):
        self.spec.pop("area")
        self.spec["weighting"] = "weatherbenchX"
        self.save()
        for i, role in enumerate(("reference", "baseline", "candidate")):
            self.write(role, [[290 + i, 290], [291, 291]], lon=(0, 300))
        with self.assertRaisesRegex(compute.Rejected, "weighting-grid"):
            self.run_worker()
        self.assertFalse(self.receipt.exists())

    def test_only_the_selected_time_cell_is_verified(self):
        def history(ds):
            result = ds.drop_vars("time").expand_dims(time=[-1, 0])
            result.time.attrs.update(ds.time.attrs, bounds="time_bounds")
            result["time_bounds"] = (("time", "nv"), [[-2, -1], [0, 0]])
            return result
        self.edit("reference", history)
        self.spec["reference"]["select"] = {"time": 1}
        self.save()
        self.assertEqual(self.run_worker()["result"]["status"], "complete")

    def test_declared_coordinates_must_be_bound_to_the_decoded_field(self):
        for dangling in ("missing_pressure", "unrelated_level"):
            def change(ds):
                ds.field.encoding["coordinates"] = "time forecast_reference_time " + dangling
                if dangling == "unrelated_level":
                    ds[dangling] = ("other_layer", [850], {"units": "hPa", "standard_name": "air_pressure"})

            self.write("candidate", [[290, 290], [294, 294]])
            self.edit("candidate", change)
            with self.xr.open_dataset(self.root / "candidate.nc", engine="scipy", decode_cf=False) as packed:
                self.assertIn(dangling, packed.field.attrs["coordinates"].split())
                self.assertNotIn(dangling, self.xr.decode_cf(packed).field.coords)
            with self.assertRaisesRegex(compute.Rejected, "coordinate-reference"):
                self.run_worker()
            self.assertFalse(self.receipt.exists())

    def test_grib_level_only_fields_cannot_mix_pressure_height_and_missing_layers(self):
        self.edit("reference", lambda ds: ds.attrs.update(GRIB_typeOfLevel="isobaricInhPa", GRIB_level=500))
        self.edit("baseline", lambda ds: ds.field.attrs.update(GRIB_typeOfLevel="isobaricInPa", GRIB_level=50000))
        for attrs in ({}, dict(GRIB_typeOfLevel="isobaricInhPa"), dict(GRIB_level=500),
                      dict(GRIB_typeOfLevel="isobaricInhPa", GRIB_level=850),
                      dict(GRIB_typeOfLevel="heightAboveGround", GRIB_level=500),
                      dict(GRIB_typeOfLevel="isobaricInPa", GRIB_level=self.np.nan)):
            self.write("candidate", [[290, 290], [294, 294]])
            self.edit("candidate", lambda ds: ds.field.attrs.update(attrs))
            with self.subTest(attrs=attrs), self.assertRaisesRegex(compute.Rejected, "level"):
                self.run_worker()
            self.assertFalse(self.receipt.exists())
        self.edit("candidate", lambda ds: ds.field.attrs.update(GRIB_typeOfLevel="isobaricInhPa", GRIB_level=500))
        result = self.run_worker()["result"]
        self.assertEqual(result["overall"]["count"], 4)
        self.assertEqual(self.run_worker(True)["result"], result)

    def test_equivalent_cf_pressure_coordinates_require_matching_bounds_and_grib_hints(self):
        for role in ("reference", "baseline", "candidate"):
            scale = 100 if role == "candidate" else 1
            pressure = self.xr.DataArray(500 * scale, attrs={
                "units": "Pa" if scale == 100 else "hPa", "standard_name": "air_pressure", "positive": "down",
            })
            self.edit(role, lambda ds: ds.assign_coords(plev=pressure))
            self.bounds(role, "plev", [450 * scale, 550 * scale])
        self.edit("candidate", lambda ds: ds.field.attrs.update(GRIB_typeOfLevel="isobaricInhPa", GRIB_level=500))
        self.edit("candidate", lambda ds: ds.attrs.update(GRIB_typeOfLevel="isobaricInPa", GRIB_level=85000))
        with self.assertRaisesRegex(compute.Rejected, "level"):
            self.run_worker()
        self.edit("candidate", lambda ds: ds.attrs.update(GRIB_level=50000))
        self.bounds("candidate", "plev", [45000, 54000])
        with self.assertRaisesRegex(compute.Rejected, "level"):
            self.run_worker()
        self.assertFalse(self.receipt.exists())
        self.bounds("candidate", "plev", [45000, 55000])
        self.assertEqual(self.run_worker()["result"]["status"], "complete")
        self.edit("candidate", lambda ds: ds.field.attrs.update(GRIB_level=850))
        with self.assertRaisesRegex(compute.Rejected, "level"):
            self.run_worker(True)

    def test_grib_hints_cannot_override_the_selected_cf_height(self):
        for i, role in enumerate(("reference", "baseline", "candidate")):
            self.write(role, [[290 + i, 290], [291, 291]], level=2)
        self.edit("candidate", lambda ds: ds.field.attrs.update(GRIB_typeOfLevel="heightAboveGround", GRIB_level=10))
        with self.assertRaisesRegex(compute.Rejected, "level"):
            self.run_worker()
        self.edit("candidate", lambda ds: ds.field.attrs.update(GRIB_level=2))
        self.assertEqual(self.run_worker()["result"]["status"], "complete")

    def test_split_level_hints_are_bound_to_the_correct_variable_and_site(self):
        for i, role in enumerate(("reference", "baseline", "candidate")):
            self.write(role, [[290 + i, 290], [291, 291]], level=2)
        self.edit("candidate", lambda ds: ds.attrs.update(typeOfLevel="heightAboveGround"))
        self.edit("candidate", lambda ds: ds.field.attrs.update(level=10))
        with self.assertRaisesRegex(compute.Rejected, "grib-level"):
            self.run_worker()
        self.edit("candidate", lambda ds: ds.field.attrs.update(level=2))
        self.assertEqual(self.run_worker()["result"]["status"], "complete")

    def test_surface_and_mean_sea_declarations_cannot_be_interchanged(self):
        for role in ("reference", "baseline", "candidate"):
            self.edit(role, lambda ds: ds.field.attrs.update(GRIB_typeOfLevel="surface"))
        for attrs in (dict(GRIB_typeOfLevel="meanSea"), dict(GRIB_typeOfLevel="hybrid"),
                      dict(GRIB_typeOfLevel="surface", GRIB_level=2)):
            self.edit("candidate", lambda ds: ds.field.attrs.update(attrs))
            with self.subTest(attrs=attrs), self.assertRaisesRegex(compute.Rejected, "level"):
                self.run_worker()
        self.edit("candidate", lambda ds: ds.field.attrs.update(GRIB_level=0))
        self.assertEqual(self.run_worker()["result"]["status"], "complete")

    def test_equal_level_labels_cannot_hide_different_layer_support(self):
        for i, role in enumerate(("reference", "baseline", "candidate")):
            self.write(role, [[290 + i, 290], [291, 291]], level=2)
            self.bounds(role, "height", [0, 4] if role == "candidate" else [1, 3])
        with self.assertRaisesRegex(compute.Rejected, "level"):
            self.run_worker()
        self.bounds("candidate", "height", [1, 3])
        self.assertEqual(self.run_worker()["result"]["status"], "complete")

    def test_equivalent_longitude_seam_labels_keep_the_same_cells(self):
        for i, role in enumerate(("reference", "baseline", "candidate", "area")):
            self.write(role, [[290 + i, 290], [291, 291]], lon=(0, 10))
            self.bounds(role, "lon", [[355 if i else -5, 5], [5, 15]])
        self.assertEqual(self.run_worker()["result"]["grid"]["coverage"], "1")

    def test_vertices_must_not_use_the_other_spatial_dimension(self):
        def malformed(ds):
            ds.lat.attrs["bounds"] = "lat_bounds"
            ds["lat_bounds"] = (("lat", "lon"), [[90, 30], [30, -30]])
        for role in ("reference", "baseline", "candidate", "area"):
            self.edit(role, malformed)
        with self.assertRaisesRegex(compute.Rejected, "grid-bounds"):
            self.run_worker()

    def test_declared_cell_area_requires_the_matching_named_source(self):
        def external(ds):
            ds.field.attrs["cell_measures"] = "area: measured_area"
            ds.attrs["external_variables"] = "measured_area"
        self.edit("candidate", external)
        with self.assertRaisesRegex(compute.Rejected, "cell-measure"):
            self.run_worker()
        area = self.spec.pop("area")
        self.spec["weighting"] = "weatherbenchX"
        self.save()
        with self.assertRaisesRegex(compute.Rejected, "cell-measure"):
            self.run_worker()
        self.assertFalse(self.receipt.exists())
        self.spec.pop("weighting")
        self.edit("area", lambda ds: ds.rename(field="measured_area"))
        self.spec["area"] = {**area, "variable": "measured_area"}
        self.save()
        self.assertEqual(self.run_worker()["result"]["status"], "complete")

    def test_an_embedded_area_cannot_be_replaced_by_an_unrelated_namesake(self):
        def embedded(ds):
            # Keep the area static. The two forecast clocks only describe
            # the data variable and are indexed by the time dimension.
            ds = ds.expand_dims("time")
            origin = ds.forecast_reference_time
            ds = ds.assign_coords(forecast_reference_time=("time", [origin.item()], origin.attrs))
            ds.field.attrs["cell_measures"] = "area: measured_area"
            ds["measured_area"] = (("lat", "lon"), [[1, 1], [2, 2]],
                                   {"standard_name": "cell_area", "units": "m2"})
            return ds
        self.spec["candidate"]["select"] = {"time": 0}
        self.edit("candidate", embedded)
        self.edit("area", lambda ds: ds.rename(field="measured_area"))
        self.spec["area"]["variable"] = "measured_area"
        self.save()
        with self.assertRaisesRegex(compute.Rejected, "cell-measure"):
            self.run_worker()
        self.spec["area"]["path"] = "candidate.nc"
        self.save()
        self.assertEqual(self.run_worker()["result"]["grid"]["byArea"]["candidateMae"], "2")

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

    def test_same_valid_time_does_not_establish_a_common_forecast_origin(self):
        for role in ("baseline", "candidate"):
            self.edit(role, lambda ds: ds.drop_vars("forecast_reference_time"))
            with self.subTest(also_missing=role), self.assertRaisesRegex(compute.Rejected, "forecast-origin"):
                self.run_worker()
            self.assertFalse(self.receipt.exists())

    def test_positive_lead_forecast_is_not_a_reference_but_same_time_analysis_is(self):
        def reference_origin(hour):
            init = self.np.datetime64(f"2025-06-10T{hour:02d}:00:00", "ns")
            self.edit("reference", lambda ds: ds.assign_coords(forecast_reference_time=init))

        reference_origin(6)
        with self.assertRaisesRegex(compute.Rejected, "reference-forecast"):
            self.run_worker()
        self.assertFalse(self.receipt.exists())
        reference_origin(12)
        result = self.run_worker()
        self.assertEqual(result["result"]["grid"]["forecastReferenceTime"], "2025-06-10T00:00:00Z")
        self.assertEqual(self.run_worker(replay=True), result)

    def test_reference_time_plus_forecast_period_cannot_hide_a_positive_lead(self):
        self.write("reference", [[290, 290], [291, 291]], hours=6)
        lead = self.xr.DataArray(6, attrs={"units": "hours"})
        self.edit("reference", lambda ds: ds.assign_coords(lead_time=lead))
        with self.assertRaisesRegex(compute.Rejected, "reference-forecast"):
            self.run_worker()
        self.assertFalse(self.receipt.exists())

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

    def test_queued_grid_job_notices_a_replaced_field_even_with_original_size_and_time(self):
        paths = ["plan.json", str(self.recipe), str(self.receipt)]
        before = compute.submission_binding(self.plan, paths)
        original = self.root / self.spec["candidate"]["path"]
        info = original.stat()
        replacement = self.root / "replacement.nc"
        replacement.write_bytes(original.read_bytes())
        os.utime(replacement, ns=(info.st_atime_ns, info.st_mtime_ns))
        os.replace(replacement, original)
        self.assertEqual(original.stat().st_mtime_ns, info.st_mtime_ns)
        self.assertNotEqual(before, compute.submission_binding(self.plan, paths))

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
