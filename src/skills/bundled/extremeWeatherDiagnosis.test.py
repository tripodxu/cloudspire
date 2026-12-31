"""Offline kit checks. Run with python -I -B -X utf8 and one BLAS thread."""
from contextlib import redirect_stdout, redirect_stderr
from importlib.util import find_spec
from io import StringIO
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np

scripts = Path(__file__).resolve().parent / 'extreme-weather-diagnosis' / 'scripts'
sys.path.insert(0, str(scripts))
import audit_notes
import check_report
import data_quicklook
import wx_common as wx


def invoke(tool, *args):
    output = StringIO()
    with patch.object(sys, 'argv', [tool.__file__, *map(str, args)]), redirect_stdout(output), redirect_stderr(output):
        try:
            status = tool.main()
        except SystemExit as exc:
            status = exc.code
    return status, output.getvalue()


class WeatherKit(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(self.root)

    def test_unknown_parameters_are_not_overridden(self):
        for reader in (wx.read_pl, wx.read_sl):
            with self.assertRaisesRegex(ValueError, 'template'):
                reader('t', ['2014-01-01'])
            for dates in ([], [None], ['NaT']):
                with self.assertRaisesRegex(ValueError, 'time'):
                    reader('t', dates, template=str(self.root / '{date}.nc'))
        self.assertNotEqual(invoke(data_quicklook)[0], 0)
        code, summary = invoke(data_quicklook, '--root', self.root)
        self.assertEqual(code, 0)
        self.assertIn('year=未知', summary)
        self.assertIn('area=未知', summary)
        self.assertNotIn('最佳路径文件未提供', summary)
        self.assertFalse(list(self.root.iterdir()))

    def test_file_dates_use_only_the_requested_interval(self):
        template = str(self.root / '{var}' / '{year}' / '{stamp}.nc')
        paths = wx.source_paths(template, 'air', ['2014-01-01T03:00+08:00', '2016-01-01T00:00Z'])
        self.assertEqual(paths, [self.root / 'air/2013/2013-12-31T19.nc',
                                 self.root / 'air/2016/2016-01-01T00.nc'])
        with self.assertRaises(ValueError):
            wx.source_paths(template, 'air', ['2014-01-01T03:30+08:00'])
        with self.assertRaises(ValueError):
            wx.source_paths(template, 'air', ['2014-01-01T03:00'])
        self.assertEqual(wx.source_paths('{date}.nc', 't', ['2014-01-01'], daily=True), [Path('2014-01-01.nc')])
        with self.assertRaises(ValueError):
            wx.source_paths('{date}.nc', 'air', ['2014-01-01T01:00Z', '2014-01-01T02:00Z'])

    def test_two_hemispheres_and_wrapped_longitudes(self):
        lat, lon = [-45, 0, 45], [0, 90, 180, 270]
        field = np.array([[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, np.nan]])
        self.assertEqual(wx.box_mean(field, lat, lon, -48, -42, -95, -85), 4)
        self.assertEqual(wx.box_mean(field[::-1], lat[::-1], lon, 42, 48, -95, 5), 9)
        self.assertAlmostEqual(wx.box_mean(field, lat, lon, -48, -42, 170, -170), 3)
        with self.assertRaises(ValueError):
            wx.box_mean(field, lat, lon, 20, 30, -90, 90)
        with self.assertRaises(ValueError):
            wx.box_mean(field, lat, lon, 42, 48, -95, -85)
        self.assertNotEqual(invoke(data_quicklook, '--root', self.root, '--area', 95, 96, 0, 1)[0], 0)

    @unittest.skipUnless(find_spec('xarray'), 'NetCDF I/O requires xarray')
    def test_netcdf_probe_and_pressure_reader_use_actual_coordinates(self):
        import xarray as xr

        engines = xr.backends.list_engines()
        engine = next((key for key in ('netcdf4', 'h5netcdf', 'scipy') if key in engines), None)
        if engine is None:
            self.skipTest('NetCDF I/O requires netCDF4, h5netcdf or scipy')

        # Descending latitude and pressure, with the sought columns at opposite ends of the file.
        values = np.arange(32, dtype='float32').reshape(1, 2, 4, 4)
        values[0, 1, 1, 3] = np.nan
        dims = ('valid_time', 'isobaricInhPa', 'latitude', 'longitude')
        grid = xr.Dataset(
            {'t': (dims, values, {'units': 'K', 'standard_name': 'air_temperature', 'cell_methods': 'time: point'})},
            coords={
                'valid_time': ('valid_time', [0.], {
                    'units': 'hours since 2018-01-02 08:00:00 +08:00', 'calendar': 'standard',
                }),
                'isobaricInhPa': ('isobaricInhPa', [925, 700], {'units': 'hPa'}),
                'latitude': ('latitude', [40., 20., -20., -40.], {'units': 'degrees_north'}),
                'longitude': ('longitude', [-177., -135., 135., 177.], {'units': 'degrees_east'}),
            },
        )
        path = self.root / '2018-01-02T00.nc'
        grid.to_netcdf(path, engine=engine, encoding={'t': {'_FillValue': -9999.}})
        before = path.read_bytes()
        area = (-30, 30, 170, -170)
        code, summary = invoke(data_quicklook, '--root', self.root, '--area', *area)
        self.assertEqual(code, 0)
        for detail in ('latitude 降序', 'isobaricInhPa 降序', 'units=hPa', 'calendar=standard',
                       'units=K', 'standard_name=air_temperature', 'cell_methods=time: point',
                       '[OK] 样本与区域有交集', "'latitude': 2", "'longitude': 2"):
            self.assertIn(detail, summary)
        self.assertNotIn('[WARN]', summary)
        _, outside = invoke(data_quicklook, '--root', self.root, '--area', -89, -80, 170, -170)
        self.assertIn('区域与数据网格没有交集', outside)
        self.assertNotIn('[OK] 样本', outside)

        with wx.read_pl('t', ['2018-01-02T08:00+08:00'], box=area, levels=[925, 700],
                        sort_levels=True, template=str(self.root / '{stamp}.nc')) as ds:
            self.assertEqual(ds.time.values[0], np.datetime64('2018-01-02T00:00'))
            np.testing.assert_array_equal(ds.latitude.values, [20., -20.])
            np.testing.assert_array_equal(ds.longitude.values, [177., 183.])
            np.testing.assert_array_equal(ds.isobaricInhPa.values, [700, 925])
            np.testing.assert_allclose(ds['t'].values, values[:, ::-1, 1:3, :][..., [3, 0]], equal_nan=True)
        self.assertEqual(path.read_bytes(), before)

    def test_ambiguous_direction_and_invalid_coordinates_do_not_produce_diagnostics(self):
        self.assertTrue(np.isnan(wx.circ_mean([0, 180])))
        self.assertTrue(np.isnan(wx.circ_mean_weighted([60, 120], [0, 0])))
        with self.assertRaises(ValueError):
            wx.circ_mean_weighted([60, 120], [1, -1])
        with self.assertRaises(ValueError):
            wx.spherical_gradient(np.ones((2, 2)), [-90, -89], [0, 1])
        with self.assertRaises(ValueError):
            wx.pressure_thickness([1000, 900, 900], 980)

    def test_track_selection_is_optional_exact_and_unit_aware(self):
        track = self.root / 'track.csv'
        header = 'NAME,SEASON,ISO_TIME,CMA_WIND\n'
        data = ('A,2011,2011-04-01 00:00,10\n'
                'AB,2011,2011-04-01 02:00,15\n'
                'A,2012,2012-04-01 00:00,10\n')
        for units in ('', ',,UTC,kt\n'):
            track.write_text(header + units + data, encoding='utf-8')
            args = ['--root', self.root, '--track', track, '--name', 'A']
            code, summary = invoke(data_quicklook, *args, '--year', 2011, '--area', -30, -20, 170, -170)
            self.assertEqual(code, 0)
            self.assertIn('track A 2011: 1 rows', summary)
            self.assertNotIn('报告下限', summary)
            self.assertIn('year=未知', invoke(data_quicklook, *args)[1])
            missing = invoke(data_quicklook, *args, '--year', 2013)[1]
            self.assertIn('[MISSING] track A 2013', missing)
            self.assertNotIn('[OK] track', missing)

    def test_audit_preserves_station_identifiers_and_rejects_partial_markers(self):
        (self.root / 'obs.csv').write_text('station,total\n001,1\n1,2\n', encoding='utf-8')
        notes = self.root / 'notes.md'
        marker = '<!-- AUDIT: file=obs.csv | where=station=001 | field=total | value=1 -->'
        for i, (line, passed) in enumerate([(marker, True), (marker + '\n<!-- AUDIT: file=obs.csv', False)]):
            notes.write_text(line, encoding='utf-8')
            code, _ = invoke(audit_notes, '--notes', notes, '--results', self.root, '--out', f'check-{i}.md')
            self.assertEqual(code == 0, passed)

    def test_audit_needs_one_finite_value_and_honors_zero_tolerance(self):
        table = self.root / 'table.csv'
        notes = self.root / 'notes.md'
        table.write_text('stage,rate\nx,4\nx,5\ny,0\n', encoding='utf-8')
        for i, (where, value, passed) in enumerate([
            ('row=0', '4', True), ('stage=x', '4', False), ('row=0', '4.0000001', False),
            ('row=-1', '0', False), ('stage=y', 'nan', False), ('', '', False),
        ]):
            audit = self.root / f'audit-{i}.md'
            line = f'<!-- AUDIT: file=table.csv | where={where} | field=rate | value={value} | tol=0 -->'
            notes.write_text(line if value else '', encoding='utf-8')
            code, _ = invoke(audit_notes, '--notes', notes, '--results', self.root, '--out', audit)
            self.assertEqual(code == 0, passed, where)
            self.assertNotIn('2023', audit.read_text(encoding='utf-8'))

    def test_report_blocks_incomplete_delivery(self):
        (self.root / 'main.log').write_text('compiled', encoding='utf-8')
        (self.root / 'main.tex').write_text('% \\input{old}\n\\input{section}', encoding='utf-8')
        child = self.root / 'section.tex'
        child.write_text('data', encoding='utf-8')
        self.assertNotEqual(invoke(check_report, self.root)[0], 0)
        (self.root / 'main.pdf').write_bytes(b'%PDF-1.4\n%%EOF')
        self.assertEqual(invoke(check_report, self.root)[0], 0)
        child.write_text('\\includegraphics{lost.png}', encoding='utf-8')
        self.assertNotEqual(invoke(check_report, self.root)[0], 0)


if __name__ == '__main__':
    unittest.main()
