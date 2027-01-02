"""Read a declared, already aligned CF grid at the compute site.

Loaded only for *.grid.json by research_compute.py. No network loaders, arbitrary
recipes, file discovery, regridding, unit conversions of the measured variable,
or model execution. The scheduler can inspect dependencies without xarray.
"""

import hashlib
import math
import os
import re
import stat
from contextlib import ExitStack
from datetime import datetime
from decimal import Decimal, ROUND_HALF_EVEN, localcontext
from pathlib import Path

BLOCK_CELLS = 32768
MEASURED = ("reference", "baseline", "candidate")
NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_.-]{0,79}")
TEMPERATURE = re.compile(
    r"(?:(delta|change_in)_)?"
    r"(?:(?:air|soil|water|sea_surface|surface|surface_air|dew_point|wet_bulb|potential)_)?temperature"
    r"(?:_(anomaly|difference|bias|change|error|increment|range|standard_deviation))?"
)
KELVIN = ("K", "Kelvin", "kelvin")
CELSIUS = ("°C", "℃", "degC", "Celsius", "degree_Celsius", "degrees_Celsius")
FAHRENHEIT = ("°F", "degF", "Fahrenheit", "degree_Fahrenheit", "degrees_Fahrenheit")
DELTA_UNITS = ("delta_K", "delta_degC", "delta_degF", "ΔK", "Δ°C", "Δ°F")


class InvalidGrid(ValueError):
    pass


def require(ok, reason):
    if not ok:
        raise InvalidGrid(reason)


def temperature_floor(arrays):
    """Check native scale semantics before reducing a single cell, including during replay."""
    field = arrays["reference"]
    variable, unit = field.attrs["standard_name"], field.attrs["units"]
    match = TEMPERATURE.fullmatch(variable.lower().replace("-", "_"))
    # CF 3.1.2. A positive value in K can still represent a difference.
    # Older inputs can omit the attribute. An explicit conflict or an
    # unresolved declaration may not silently inherit the reference scale.
    for role, data in arrays.items():
        if "units_metadata" in data.attrs:
            value = data.attrs["units_metadata"]
            require(role in MEASURED and match and isinstance(value, str), "temperature-metadata")
            kind = "difference" if any(match.groups()) else "on_scale"
            require(re.fullmatch(r"temperature:\s*" + kind, value.strip()), "temperature-metadata")
    if not match:
        # An opaque label, even "bias" alone, cannot establish a signed Kelvin difference.
        return 0 if unit in KELVIN else None
    prefix, suffix = match.groups()
    if prefix or suffix:
        require(unit in KELVIN + CELSIUS + FAHRENHEIT + DELTA_UNITS, "variable-unit")
        return 0 if not prefix and suffix in ("range", "standard_deviation") else None
    require(unit in KELVIN + CELSIUS + FAHRENHEIT, "variable-unit")
    return 0 if unit in KELVIN else -273.15 if unit in CELSIUS else -459.67


def timestamp(value):
    require(isinstance(value, str) and re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", value), "grid-time")
    datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ")
    return value


def inputs(sample, spec):
    """Resolve only named regular files under the recipe directory, before any I/O by a backend."""
    required = {"version", "standardName", "unit", "validTime", *MEASURED}
    require(isinstance(spec, dict) and required <= spec.keys() <= required | {"decision", "area", "weighting"} and
            type(spec["version"]) is int and spec["version"] == 1, "grid-recipe")
    require(NAME.fullmatch(spec["standardName"]) and
            (re.fullmatch(r"[a-zA-Z0-9%°/+.^* _-]{1,64}", spec["unit"]) or spec["unit"] in ("℃", *DELTA_UNITS)) and
            spec["unit"].strip() == spec["unit"], "variable-unit")
    timestamp(spec["validTime"])
    if "decision" in spec:
        decision = spec["decision"]
        require(isinstance(decision, dict) and decision.keys() == {"cutoff", "baselineAvailable", "candidateAvailable"},
                "availability")
        for value in decision.values():
            timestamp(value)
    require(("area" in spec and "weighting" not in spec) or
            ("area" not in spec and spec.get("weighting") == "weatherbenchX"), "weighting")
    root = Path(sample).resolve(strict=True).parent
    sources = {}
    for role in (*MEASURED, "area") if "area" in spec else MEASURED:
        item = spec[role]
        require(isinstance(item, dict) and {"path", "variable"} <= item.keys() <= {"path", "variable", "select"}
                and NAME.fullmatch(item["variable"]), "grid-field")
        select = item.get("select", {})
        require(isinstance(select, dict) and len(select) <= 8 and
                all(NAME.fullmatch(key) and type(i) is int and 0 <= i < 2**31 for key, i in select.items()), "selection")
        name = item["path"]
        require(isinstance(name, str) and len(name) <= 1024 and not any(char in name for char in "\\:\x00") and
                all(part not in ("", ".", "..") and part.rstrip(" .") == part for part in name.split("/")) and
                name.lower().endswith((".nc", ".nc4", ".cdf")), "grid-path")
        path = root / name
        # Reject links before resolving them. This also excludes Windows junctions that change the target.
        parent = root
        for part in name.split("/"):
            parent = parent / part
            require(not parent.is_symlink(), "grid-path")
        require(path.resolve(strict=True) == path and stat.S_ISREG(path.lstat().st_mode), "grid-path")
        sources[role] = path
    return sources


def signature(sources, *, legacy=False):
    rows = []
    for path in dict.fromkeys(sources.values()):
        info = path.lstat()
        require(stat.S_ISREG(info.st_mode) and 0 < info.st_size < 2**53, "grid-file")
        if legacy:
            rows.append((info.st_size, info.st_mtime_ns))
        else:
            rows.append((info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns))
    return rows


def fingerprint(spec, sources, source, digest, tick):
    hashes = {}
    for path in dict.fromkeys(sources.values()):
        current = hashlib.sha256()
        with source(str(path)) as stream:
            while chunk := stream.read(1024 * 1024):
                tick()
                current.update(chunk)
        digest.update(current.digest())
        hashes[path] = current.digest()
    identities = {(hashes[sources[role]], spec[role]["variable"], tuple(sorted(spec[role].get("select", {}).items())))
                  for role in MEASURED}
    require(len(identities) == len(MEASURED), "same-grid-field")


def declared_bounds(ds, name, select, field_dims, reason):
    """Keep the original coordinate dimensions until its CF bounds have been indexed."""
    coord = ds[name]
    key = coord.attrs.get("bounds")
    if key is None:
        # A common but unlinked companion leaves the support uncertain. Do
        # not infer its association just because its variable name matches.
        for suffix in ("_bnds", "_bounds"):
            orphan = ds.variables.get(name + suffix)
            require(orphan is None or orphan.dims[:-1] != coord.dims or orphan.shape[-1:] != (2,), reason)
        return None
    require(isinstance(key, str) and key in ds.variables, reason)
    bounds = ds[key]
    require(bounds.ndim == coord.ndim + 1 and bounds.dims[:-1] == coord.dims and
            bounds.dims[-1] not in field_dims and bounds.shape[-1] == 2, reason)
    for attr in ("units", "calendar", "standard_name", "positive"):
        if attr in bounds.attrs:
            require(bounds.attrs[attr] == coord.attrs.get(attr), reason)
    return bounds.isel({dim: select[dim] for dim in coord.dims if dim in select})


def spatial_support(centers, bounds, kind, inferred, np, tick):
    """Compare actual one-dimensional cells, not just their index labels."""
    require(bounds.dtype.kind in "fiu", "grid-bounds")
    north = kind == "latitude"
    growing = centers[-1] >= centers[0]
    first, previous = None, -math.inf
    signature = hashlib.sha256()
    for start in range(0, centers.size, BLOCK_CELLS):
        tick()
        end = min(centers.size, start + BLOCK_CELLS)
        points = centers[start:end]
        values = bounds.isel({bounds.dims[0]: slice(start, end)}).values.astype("float64")
        require(np.isfinite(values).all(), "grid-bounds")
        if north:
            require(np.all(np.abs(values) <= 90), "grid-bounds")
        else:
            # Unwrap endpoints around each corresponding center, never roll
            # or reorder the grid. Treat 355..5 and -5..5 around 0 alike.
            offsets = values - points[:, None]
            require(np.all(np.abs(offsets) <= 360), "grid-bounds")
            values[offsets > 180] -= 360
            values[offsets < -180] += 360
        low, high = np.minimum(values[:, 0], values[:, 1]), np.maximum(values[:, 0], values[:, 1])
        require(np.all((low <= points) & (points <= high) & (low < high)), "grid-bounds")
        # Gaps are possible for a subset. Overlaps double-count area, even
        # between successive chunks or across the longitude seam.
        left, right = (low, high) if growing else (-high, -low)
        require(previous <= left[0] and np.all(right[:-1] <= left[1:]), "grid-bounds")
        if first is None:
            first = left[0]
        previous = right[-1]
        if not north:
            require(previous - first <= 360, "grid-bounds")
        if inferred:
            # The benchmark derives latitude edges from midpoints and clips
            # the poles. Its longitude weights assume a regular equal width.
            require(centers.size >= 2, "weighting-grid")
            a = centers[start - 1] if start else 2 * points[0] - centers[1]
            b = centers[end] if end < centers.size else 2 * points[-1] - centers[-2]
            edges = np.r_[a, points, b]
            edges = (edges[:-1] + edges[1:]) / 2
            if north:
                edges = np.clip(edges, -90, 90)
            if not growing:
                edges = -edges
            require(np.allclose(left, edges[:-1], rtol=0, atol=1e-10) and
                    np.allclose(right, edges[1:], rtol=0, atol=1e-10), "weighting-bounds")
        normalized = np.column_stack((low, high))
        normalized[normalized == 0] = 0  # collapse signed zero for byte-wise comparison
        signature.update(normalized.tobytes())
    return signature.digest()


def axes(ds, field, select, inferred, np, tick):
    require(len(field.dims) == 2 and field.dtype.kind in "fiu", "grid-dimension")
    names, support = {}, {}
    for dim in field.dims:
        require(dim in field.coords and field[dim].dims == (dim,), "coordinates")
        axis = field[dim]
        kind = axis.attrs.get("standard_name", {"lat": "latitude", "lon": "longitude"}.get(dim, dim))
        require(kind in ("latitude", "longitude") and kind not in names, "coordinates")
        names[kind] = dim
        degrees = "north" if kind == "latitude" else "east"
        require(axis.attrs.get("units") in ("degrees_" + degrees, "degree_" + degrees), "coordinate-units")
        require(1 <= axis.size <= 4_000_000 and axis.dtype.kind in "fiu", "coordinates")
        values = axis.values.astype("float64")
        step = np.diff(values)
        require(np.isfinite(values).all() and (np.all(step > 0) or np.all(step < 0)), "coordinates")
        if kind == "latitude":
            require(np.all(np.abs(values) <= 90), "latitude")
        else:
            require(values.min() >= -180 and values.max() <= 360 and
                    (values.min() >= 0 or values.max() <= 180) and np.ptp(values) < 360, "longitude")
        bounds = declared_bounds(ds, dim, select, ds[field.name].dims, "grid-bounds")
        if bounds is not None:
            support[kind] = spatial_support(values, bounds, kind, inferred, np, tick)
    return field.rename({v: k for k, v in names.items() if k != v}), support


def scalar_time(coord, np):
    require(coord.ndim == 0 and coord.dtype.kind == "M" and not np.isnat(coord.values), "grid-time")
    stamp = coord.values[()]
    require(stamp == stamp.astype("datetime64[s]"), "grid-time")
    return timestamp(np.datetime_as_string(stamp, unit="s") + "Z")


MEMBERS = ("realization", "member", "ensemble", "number")
PRESSURE_SCALE = {"Pa": 1, "hPa": 100, "mbar": 100, "millibar": 100, "kPa": 1000}
GRIB_LEVELS = {
    "isobaricInPa": ("air_pressure", "Pa"), "isobaricInhPa": ("air_pressure", "hPa"),
    "heightAboveGround": ("height", "m"), "heightAboveSea": ("altitude", "m"),
    "surface": ("surface", "1"), "meanSea": ("meanSea", "1"),
}


def vertical_position(kind, value, unit, positive=None, bounds=None):
    """Compare both pressure centers and cell edges in Pa, never the measured variable."""
    if kind in GRIB_LEVELS:
        kind, declared = GRIB_LEVELS[kind]
        require(unit == declared, "level")
    if kind == "air_pressure" or (kind in ("plev", "level", "pressure") and unit in PRESSURE_SCALE):
        require(unit in PRESSURE_SCALE and value > 0, "level")
        scale = PRESSURE_SCALE[unit]
        if bounds is not None:
            require(bounds[0] >= 0, "level-bounds")
            bounds = tuple(Decimal(str(edge)) * scale for edge in bounds)
        require(positive in (None, "up", "down"), "level")
        return "air_pressure", (Decimal(str(value)) * scale, "Pa", positive or "down", bounds)
    return kind, (value, unit, positive, bounds)


def check_grib_levels(ds, field, level, np):
    """Converted files may retain vertical information only as GRIB attributes."""
    declarations = []
    for attrs in (ds.attrs, field.attrs):
        types = [attrs[key] for key in ("GRIB_typeOfLevel", "typeOfLevel") if key in attrs]
        require(all(isinstance(name, str) and name in GRIB_LEVELS for name in types), "grib-level")
        declarations.append((types, attrs))
    kinds = {name for types, _ in declarations for name in types}
    if not kinds:
        require(all("GRIB_level" not in attrs for _, attrs in declarations), "grib-level")
        return

    for types, attrs in declarations:
        values = [attrs[key] for key in ("GRIB_level", "level") if key in attrs]
        # Scope a bare level by the type on the file or variable only if unambiguous.
        if values and not types:
            require(len(kinds) == 1, "grib-level")
        for name in types or kinds:
            kind, unit = GRIB_LEVELS[name]
            surface = name in ("surface", "meanSea")
            for value in values or ([0] if surface else []):
                scalar = np.asarray(value)
                require(scalar.shape == () and scalar.dtype.kind in "iuf" and np.isfinite(value) and
                        (not surface or value == 0), "grib-level")
                key, position = vertical_position(kind, value, unit)
                if level:
                    require(key in level and level[key][:2] == position[:2], "grib-level")
                else:
                    level[key] = position
    # A type without a value needs a matching, selected coordinate.
    require(all(GRIB_LEVELS[name][0] in level for name in kinds), "grib-level")


def scalar_support(ds, name, coord, select, field_dims, np, *, point=False):
    temporal = coord.dtype.kind in "Mm"
    reason = "time-bounds" if temporal else "level-bounds"
    require("climatology" not in coord.attrs, reason)
    bounds = declared_bounds(ds, name, select, field_dims, reason)
    if bounds is None:
        return None
    require(bounds.shape == (2,), reason)
    lo, hi = bounds.values
    value = coord.values[()]
    if temporal:
        require(bounds.dtype.kind == coord.dtype.kind and lo <= value <= hi and (point or lo == hi), reason)
    else:
        require(bounds.dtype.kind in "fiu" and np.isfinite([lo, hi]).all() and
                min(lo, hi) <= value <= max(lo, hi) and lo != hi, reason)
        return min(lo, hi), max(lo, hi)


def selected_member(original, coord, np, tick):
    require(coord.ndim == 0 and original.ndim <= 1 and "bounds" not in coord.attrs, "ensemble-member")
    label = coord.values.item()
    require((coord.dtype.kind in "iuf" and np.isfinite(label)) or
            (isinstance(label, (str, bytes)) and label.strip()), "ensemble-member")
    if original.ndim:
        count = 0
        for start in range(0, original.size, BLOCK_CELLS):
            tick()
            chunk = original.isel({original.dims[0]: slice(start, start + BLOCK_CELLS)})
            count += np.count_nonzero(chunk.values == label)
        require(count == 1, "ensemble-member")


def clocks(ds, field, select, expected, point, np, tick):
    """Handle CF valid time or an explicit initial time plus a decoded forecast period."""
    field_dims = ds[field.name].dims
    clocks_found = {}
    has_member = False
    level = {}
    for name, coord in field.coords.items():
        if name in ("latitude", "longitude"):
            continue
        kind = coord.attrs.get("standard_name", name)
        if name in ("valid_time", "lead_time", "init_time"):
            kind = name
        if kind in ("forecast_period", "lead_time"):
            require(coord.ndim == 0 and coord.dtype.kind == "m" and not np.isnat(coord.values), "forecast-lead")
            lead = coord.values[()]
            require(lead >= np.timedelta64(0, "s") and lead == lead.astype("timedelta64[s]") and
                    "lead" not in clocks_found, "forecast-lead")
            scalar_support(ds, name, coord, select, field_dims, np)
            clocks_found["lead"] = lead
        elif kind in ("forecast_reference_time", "init_time", "time", "valid_time"):
            key = "init" if kind in ("forecast_reference_time", "init_time") else kind
            require(key not in clocks_found, "grid-time")
            clocks_found[key] = scalar_time(coord, np)
            scalar_support(ds, name, coord, select, field_dims, np,
                           point=point and key != "init" and clocks_found[key] == expected)
        elif kind in MEMBERS:
            require(not has_member, "ensemble-member")
            selected_member(ds[name], coord, np, tick)
            has_member = True
        else:
            unit = coord.attrs.get("units")
            require(coord.ndim == 0 and coord.dtype.kind in "iuf" and np.isfinite(coord.values) and
                    kind not in level and isinstance(unit, str) and unit.strip() and
                    "formula_terms" not in coord.attrs, "level")
            bounds = scalar_support(ds, name, coord, select, field_dims, np)
            key, position = vertical_position(kind, coord.values[()], unit, coord.attrs.get("positive"), bounds)
            require(key not in level, "level")
            level[key] = position
    check_grib_levels(ds, field, level, np)
    valid, init = clocks_found.get("valid_time"), clocks_found.get("init")
    time, lead = clocks_found.get("time"), clocks_found.get("lead")
    if lead is not None:
        init = init or time
        require(init and np.datetime64(init[:-1]) + lead == np.datetime64(expected[:-1]), "forecast-lead")
        require(time in (None, init, expected), "valid-time")
    else:
        require((valid or time) and time in (None, expected), "valid-time")
    require(valid in (None, expected) and (not init or init <= expected), "valid-time")
    return init, level


def check_area_source(ds, field, path, sources, spec):
    """An explicit CF area cannot be superseded by a recipe or inferred weights."""
    measures = field.attrs.get("cell_measures", "")
    require(isinstance(measures, str), "cell-measure")
    names = re.findall(r"(?:^|\s)area\s*:\s*(\S*)", measures)
    if not names:
        return
    require(len(names) == 1 and "area" in sources and spec["area"]["variable"] == names[0], "cell-measure")
    if names[0] in ds.variables:
        require(sources["area"] == path, "cell-measure")
    else:
        # Only a declared external variable can be resolved in another
        # already-authorized input. Never look for files named by metadata.
        external = ds.attrs.get("external_variables", "")
        require(isinstance(external, str) and names[0] in external.split(), "cell-measure")


def valid_mask(variable, np):
    """Compare declared NetCDF limits in storage units, before scale and offset."""
    attrs = variable.attrs
    if not any(key in attrs for key in ("valid_range", "valid_min", "valid_max")):
        return None
    require("valid_range" not in attrs or not ("valid_min" in attrs or "valid_max" in attrs), "valid-range")
    dtype = variable.dtype
    require(dtype.kind in "fiu", "valid-range")
    if "_Unsigned" in attrs:
        unsigned = attrs["_Unsigned"]
        require(dtype.kind in "iu" and isinstance(unsigned, str) and unsigned in ("true", "false"), "valid-range")
        dtype = np.dtype(("u" if unsigned == "true" else "i") + str(dtype.itemsize))

    def read(key, shape):
        value = np.asarray(attrs[key])
        require(value.shape == shape and value.dtype.kind in "fiu" and np.isfinite(value).all(), "valid-range")
        if dtype.kind in "iu":
            # Mirror xarray's reinterpretation of signed storage. Wider
            # integer attributes must already fit the intended domain.
            if value.dtype.kind == variable.dtype.kind and value.itemsize == dtype.itemsize:
                value = value.astype(dtype, copy=False)
            bounds = np.iinfo(dtype)
            require(all(bounds.min <= x <= bounds.max and int(x) == x for x in value.ravel().tolist()), "valid-range")
            value = value.astype(dtype, copy=False)
        return value

    if "valid_range" in attrs:
        low, high = read("valid_range", (2,))
    else:
        low = read("valid_min", ())[()] if "valid_min" in attrs else None
        high = read("valid_max", ())[()] if "valid_max" in attrs else None
    require(low is None or high is None or low <= high, "valid-range")

    def within(values):
        raw = values.astype(dtype, copy=False)
        if low is None:
            return raw <= high
        if high is None:
            return raw >= low
        return (low <= raw) & (raw <= high)
    return within


def check_coordinate_limits(packed, selected, select, np, tick):
    # axes() and clocks() have checked the selected scalar / 1-D support
    # and its bounds. Never scan unselected lead times, members or layers.
    names = set(selected.coords)
    names.update(coord.attrs["bounds"] for coord in selected.coords.values() if "bounds" in coord.attrs)
    for name in sorted(names):
        raw = packed.variables[name]
        within = valid_mask(raw, np)
        if within is None:
            continue
        raw = raw.isel({dim: select[dim] for dim in raw.dims if dim in select})
        if raw.ndim == 0:
            require(within(raw.values), "coordinate-valid-range")
        else:
            for start in range(0, raw.shape[0], BLOCK_CELLS):
                tick()
                require(within(raw[start:start + BLOCK_CELLS].values).all(), "coordinate-valid-range")


def select_fields(stack, sources, spec, xr, np, tick):
    datasets, arrays, levels, origins, support, limits = {}, {}, {}, {}, {}, {}
    unbound = False
    for role, path in sources.items():
        if path not in datasets:
            with path.open("rb") as stream:
                magic = stream.read(8)
            require(magic[:4] in (b"CDF\x01", b"CDF\x02", b"CDF\x05") or magic == b"\x89HDF\r\n\x1a\n", "netcdf")
            engine = "scipy" if magic[:4] in (b"CDF\x01", b"CDF\x02") else "netcdf4"
            # One file handle, two lazy views. xarray handles missing_value
            # and _FillValue, but does not mask valid_range. The decoded
            # value alone cannot distinguish adjacent packed codes.
            packed = stack.enter_context(xr.open_dataset(path, engine=engine, cache=False, decode_cf=False))
            datasets[path] = packed, xr.decode_cf(packed, mask_and_scale=True, decode_times=True, decode_timedelta=True)
        packed, ds = datasets[path]
        item = spec[role]
        variable = item["variable"]
        require(variable in ds.data_vars, "grid-variable")
        field = ds[variable]
        raw = packed.variables[variable]
        # decode_cf can silently discard a missing auxiliary coordinate or
        # one on unrelated dimensions. Do this before selecting or renaming.
        if "coordinates" in raw.attrs:
            links = raw.attrs["coordinates"]
            require(isinstance(links, str) and links.strip(), "coordinate-reference")
            if any(name not in field.coords for name in links.split()):
                unbound = True
        select = item.get("select", {})
        require(all(k in field.dims and i < field.sizes[k] for k, i in select.items()), "selection")
        # isel drops anonymous dimensions. Never let an index erase an
        # unidentified time, vertical layer or ensemble dimension.
        for key in select:
            require(any(key in c.dims and (key not in MEMBERS or c.attrs.get("standard_name", name) in MEMBERS)
                        for name, c in field.coords.items()), "selection-coordinate")
        selected = field.isel(select)
        field, support[role] = axes(ds, selected, select, "area" not in sources, np, tick)
        method = field.attrs.get("cell_methods")
        if method is not None:
            require(isinstance(method, str) and re.fullmatch(r"time:\s*point", method.strip(), re.IGNORECASE),
                    "cell-method")
        # A converted GRIB can retain only the ecCodes step type. Neither
        # a CF point label nor a second alias may overrule an interval.
        for attrs in (ds.attrs, field.attrs):
            for key in ("GRIB_stepType", "stepType"):
                if key in attrs:
                    step = attrs[key]
                    require(isinstance(step, str) and step.strip().lower() == "instant", "cell-method")
        require("grid_mapping" not in field.attrs, "projected-grid")
        if role == "area":
            require(field.attrs.get("standard_name") == "cell_area" and field.attrs.get("units") in
                    ("m2", "m^2", "km2", "km^2") and set(field.coords) == {"latitude", "longitude"}, "cell-area")
        else:
            require(field.attrs.get("units") == spec["unit"] and
                    field.attrs.get("standard_name") == spec["standardName"], "variable-unit")
            check_area_source(ds, field, path, sources, spec)
            origins[role], levels[role] = clocks(ds, field, select, spec["validTime"], method is not None, np, tick)
        check_coordinate_limits(packed, selected, select, np, tick)
        within = valid_mask(raw, np)
        if within is not None:
            limits[role] = raw.isel(select), within
        arrays[role] = field
    require(all(value == support["reference"] for value in support.values()), "grid-bounds")
    require(levels["reference"] == levels["baseline"] == levels["candidate"], "level")
    # An observation needs no initialization. An analysis may carry its
    # valid instant as an origin, but a positive lead identifies a forecast.
    require(origins["reference"] in (None, spec["validTime"]), "reference-forecast")
    origin = origins["baseline"]
    require(origin is not None and origin == origins["candidate"], "forecast-origin")
    # Keep the more specific missing-clock and layer diagnostics above.
    require(not unbound, "coordinate-reference")
    if "decision" in spec:
        d = spec["decision"]
        require(origin <= min(d["baselineAvailable"], d["candidateAvailable"]) and
                max(d["baselineAvailable"], d["candidateAvailable"]) <= d["cutoff"] < spec["validTime"], "availability")
    try:
        xr.align(*arrays.values(), join="exact", copy=False)
    except ValueError as error:
        raise InvalidGrid("coordinates") from error
    return arrays, origin, limits


def benchmark_weights(field, np, info):
    try:
        from weatherbenchX import weighting
    except ImportError as error:
        raise InvalidGrid("weatherbenchX-unavailable") from error
    lat = field.latitude.values.astype("float64")
    lon = field.longitude.values.astype("float64")
    require(len(lat) >= 2 and len(lon) >= 2 and
            np.ptp(lon) + abs(lon[1] - lon[0]) <= 360 + 1e-8 and
            np.allclose(np.diff(lon), lon[1] - lon[0], rtol=1e-8, atol=1e-10), "weighting-grid")
    info["weightingSource"] = hashlib.sha256(Path(weighting.__file__).read_bytes()).hexdigest()
    weights = weighting.GridAreaWeighting().weights(field.assign_coords(latitude=lat))
    require(weights.dims == ("latitude",) and weights.shape == lat.shape and
            np.isfinite(weights.values).all() and np.all(weights.values > 0), "weighting-grid")
    return weights.values


def blocks(arrays, limits, tick, np, info):
    field = arrays["reference"]
    # All three standard names and units have already been matched exactly.
    minimum = temperature_floor(arrays)
    ny, nx = field.sizes["latitude"], field.sizes["longitude"]
    area = arrays.get("area")
    if area is None:
        weights = benchmark_weights(field, np, info)
    width = min(nx, BLOCK_CELLS)
    height = max(1, BLOCK_CELLS // width)
    for y in range(0, ny, height):
        for x in range(0, nx, width):
            tick()
            yi, xi = slice(y, y + height), slice(x, x + width)
            chunks = {}
            for key, data in arrays.items():
                # Read slices in storage order, including the raw checks.
                # Transpose only the bounded in-memory block.
                indices = (yi, xi) if data.dims[0] == "latitude" else (xi, yi)
                valid = None
                if key in limits:
                    raw, within = limits[key]
                    valid = within(raw[indices].values)
                    if key == "area":
                        require(valid.all(), "area-valid-range")
                values = data.variable[indices].values
                if valid is not None and key != "area":
                    values = np.where(valid, values, np.nan)
                chunks[key] = values if data.dims[0] == "latitude" else values.T
            if area is None:
                chunks["area"] = np.broadcast_to(weights[yi, None], chunks["reference"].shape)
            require(np.isfinite(chunks["area"]).all() and (chunks["area"] > 0).all(), "cell-area")
            for role in MEASURED:
                values = chunks[role]
                require(not np.isinf(values).any() and np.all(np.isnan(values) | (np.abs(values.astype("float64", copy=False)) < 1e12)), "measurement")
                if minimum is not None:
                    require(not np.any(values < minimum), "variable-unit")
                chunks[role] = values.ravel()
            yield zip(*(chunks[key] for key in MEASURED), chunks["area"].ravel())


def add(totals, a, b, weight):
    totals[0] += weight
    totals[2] += a * weight
    totals[3] += a * a * weight
    totals[4] += b * weight
    totals[5] += b * b * weight


def accumulate(arrays, limits, tick, np, replay, info):
    area = arrays.get("area")
    factor = 10**15 if area is None else (10**12 if area.attrs["units"].startswith("km") else 10**6)
    total_area = 0
    equal, weighted = [0] * 6, [0] * 6
    quantum = Decimal("0.000001")
    for block in blocks(arrays, limits, tick, np, info):
        for ref, base, cand, size in block:
            weight = int((Decimal(str(size)) * factor).to_integral_value(ROUND_HALF_EVEN))
            require(0 < weight <= 10**23, "cell-area")
            total_area += weight
            if any(math.isnan(v) for v in (ref, base, cand)):
                equal[1] += 1
                continue
            ref, base, cand = (Decimal(str(x)).quantize(quantum, rounding=ROUND_HALF_EVEN) for x in (ref, base, cand))
            if replay:
                # Independent reduction in native units, with no intermediate micro-unit conversion.
                for totals, scale in ((equal, 1), (weighted, weight)):
                    totals[0] += scale
                    for i, forecast in ((2, base), (4, cand)):
                        residual = forecast - ref
                        totals[i] += abs(residual) * scale
                        totals[i + 1] += residual ** 2 * scale
            else:
                obs, baseline, candidate = (int(x * 10**6) for x in (ref, base, cand))
                a, b = abs(baseline - obs), abs(candidate - obs)
                add(equal, a, b, 1)
                add(weighted, a, b, weight)
    if replay:
        for totals in (equal, weighted):
            for i in range(2, 6):
                totals[i] = int(totals[i] * (10**6 if i % 2 == 0 else 10**12))
    return equal, weighted, total_area


def evaluate(spec, sources, tick, replay):
    try:
        import numpy as np
        import xarray as xr
    except ImportError as error:
        raise InvalidGrid("xarray-unavailable") from error
    try:
        with ExitStack() as stack, localcontext() as ctx:
            ctx.prec = 90
            tick()
            arrays, origin, limits = select_fields(stack, sources, spec, xr, np, tick)
            info = dict(standardName=spec["standardName"], validTime=spec["validTime"], forecastReferenceTime=origin,
                        weighting=spec.get("weighting", "cell_area"), xarray=xr.__version__)
            if "decision" in spec:
                info["decision"] = spec["decision"]
            return info, *accumulate(arrays, limits, tick, np, replay, info)
    except ImportError as error:
        raise InvalidGrid("netcdf-backend-unavailable") from error
    except (IndexError, RuntimeError, AssertionError, AttributeError) as error:
        raise InvalidGrid("grid-read") from error
