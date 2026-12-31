#!/usr/bin/env python3
"""在获准目录内只读盘点文件，抽查 NetCDF，按需核对最佳路径 CSV。

python -I -B data_quicklook.py --root <目录> [--area <南> <北> <西> <东>]
  [--track <路径表> --name <名称> --year <季年>] [--out <新日志>]
省略参数时不推定区域、事件或年份。抽查仅反映样本，不能证明全域覆盖。
"""
from __future__ import annotations

import argparse
from collections import Counter, deque
import csv
from datetime import datetime
from importlib.util import find_spec
import math
import os
from pathlib import Path
import sys

# 目录和文件名只作检索线索。确认变量要读表头或文件元数据。
ERA5_PL_VARS = ('geopotential', 'temperature', 'u_component_of_wind',
                'v_component_of_wind', 'specific_humidity', 'relative_humidity',
                'vertical_velocity')
ERA5_SL_VARS = ('mean_sea_level_pressure', 'total_precipitation', 'surface_pressure',
                'land_sea_mask', 'sea_surface_temperature', 'evaporation',
                '2m_temperature', '2m_dewpoint_temperature',
                '10m_u_component_of_wind', '10m_v_component_of_wind')


def inventory(root, limit, log):
    groups = {'ERA5_pressure_level_hourly': ERA5_PL_VARS,
              'ERA5_single_level_hourly': ERA5_SL_VARS}
    count, examples = Counter(), {}
    hints = ('gpcp', 'imerg', 'cmorph', 'station', 'radar', 'dem', 'glorys')
    candidates = {}
    scanned = 0
    for folder, dirs, files in os.walk(root, onerror=lambda exc: log(f'[WARN] {exc}')):
        dirs[:] = sorted(d for d in dirs if not (Path(folder) / d).is_symlink())
        for name in sorted(files):
            if scanned >= limit:
                break
            path = Path(folder) / name
            scanned += 1
            if path.is_symlink():
                continue
            relative = path.relative_to(root)
            for hint in hints:
                if hint in str(relative).lower():
                    candidates.setdefault(hint, relative)
            suffix = path.suffix.lower()
            if suffix in ('.nc', '.nc4', '.cdf'):
                group = relative.parts[0]
                key = f'{group}/{relative.parts[1]}' if group in groups and len(relative.parts) >= 3 else 'NetCDF'
                count[key] += 1
                examples.setdefault(group if group in groups else 'NetCDF', path)
            elif suffix:
                count[suffix] += 1
        if scanned >= limit:
            log(f'[INFO] 达到抽查上限 {limit}，未检查部分未知')
            break
    log(f'[INFO] 已枚举 {scanned} 个文件名，以下均为抽样记录')
    for key, n in sorted(count.items()):
        log(f'[INFO] {key}: {n}')
    for group, fields in groups.items():
        if group in examples:
            unseen = [field for field in fields if not count[f'{group}/{field}']]
            if unseen:
                log(f'[INFO] {group} 样本未见这些目录，须核实命名与存档范围 {unseen}')
    for hint, path in candidates.items():
        log(f'[INFO] {hint} 候选 {path}，待核对内容')
    return examples.values()


def inspect_grid(path, area, log):
    log(f'[INFO] 抽查 {path}')
    if find_spec('xarray') is None:
        log('[MISSING] xarray，仅读取文件名，坐标和变量未知')
        return
    try:
        import xarray as xr
        with xr.open_dataset(path) as ds:
            log(f'[INFO] dims={dict(ds.sizes)}')
            for key, coord in ds.coords.items():
                if coord.ndim == 1 and coord.size:
                    first, last = coord.values[0], coord.values[-1]
                    log(f'[INFO] {key} first={first} last={last} '
                        f'calendar={coord.encoding.get("calendar", coord.attrs.get("calendar", "未知"))} '
                        f'units={coord.encoding.get("units", coord.attrs.get("units", "未知"))} '
                        f'bounds={coord.attrs.get("bounds", "未知")}')
                    if key in ('latitude', 'lat', 'isobaricInhPa', 'level') and first > last:
                        log(f'[TRAP] {key} 降序，核对切片方向和积分顺序')
                    if key in ('longitude', 'lon') and max(first, last) > 180:
                        log('[TRAP] 发现超过 180° 的经度，先统一经度制')
            for key, field in ds.data_vars.items():
                attrs = field.attrs
                log(f'[INFO] {key} dims={field.dims} units={attrs.get("units", "未知")} '
                    f'standard_name={attrs.get("standard_name", "未知")} '
                    f'cell_methods={attrs.get("cell_methods", "未知")}')
                if key in ('tp', 'e', 'z', 'geopotential'):
                    log(f'[TRAP] {key} 须按元数据核对量纲、正方向和累计区间，不能只凭短名换算')
            if area:
                # Python -I 不会自动加载脚本所在目录。
                sys.path.insert(0, str(Path(__file__).resolve().parent))
                try:
                    from wx_common import subset_area
                finally:
                    sys.path.pop(0)
                aliases = {k: v for k, v in [('lat', 'latitude'), ('lon', 'longitude')]
                           if k in ds.dims and v not in ds.coords}
                subset = subset_area(ds.rename(aliases), area)
                log(f'[OK] 样本与区域有交集 {dict(subset.sizes)}，覆盖完整性待核对')
    except Exception as exc:
        log(f'[WARN] 样本网格未完整核验 {exc}')


def inspect_track(path, name, year, log):
    if not path.is_file():
        log('[MISSING] 指定路径表不可读')
        return
    with path.open(encoding='utf-8-sig', newline='') as stream:
        reader = csv.DictReader(stream, skipinitialspace=True)
        columns = [k.strip().upper() for k in reader.fieldnames or []]
        reader.fieldnames = columns
        if not columns or len(set(columns)) != len(columns):
            log('[WARN] 路径表缺少唯一表头')
            return
        log(f'[INFO] 路径表字段 {columns}')
        if not name or not year:
            log('[INFO] 名称或季年未知，未选取事件')
            return
        missing = {'NAME', 'SEASON', 'ISO_TIME'} - set(columns)
        if missing:
            log(f'[MISSING] 路径表缺少字段 {sorted(missing)}，无法按名称与季年筛选')
            return
        winds = [key for key in columns if key.endswith('_WIND')]
        valid, times, ids = Counter(), [], set()
        tail = {key: deque(maxlen=16) for key in winds}
        n = 0
        for i, row in enumerate(reader):
            if i == 0 and ((row.get('ISO_TIME') or '').strip().upper() == 'UTC' or
                           any((row.get(k) or '').strip().lower() in ('kt', 'kts', 'm/s') for k in winds)):
                log('[TRAP] 识别到单位行，已跳过，须核对各机构单位与平均时段')
                continue
            if ((row.get('NAME') or '').strip().casefold() != name.casefold()
                    or (row.get('SEASON') or '').strip() != str(year)):
                continue
            n += 1
            if row.get('SID'):
                ids.add(row['SID'].strip())
            try:
                times.append(datetime.fromisoformat(row['ISO_TIME'].strip().replace('Z', '+00:00')))
            except (ValueError, AttributeError):
                pass
            for key in winds:
                try:
                    v = float(row[key])
                except (TypeError, ValueError):
                    v = None
                if v is not None and math.isfinite(v) and v >= 0:
                    valid[key] += 1
                else:
                    v = None
                tail[key].append(v)
        tag = f'track {name} {year}: {n} rows'
        if not n:
            log(f'[MISSING] {tag}')
        elif len(ids) > 1 or len(times) != n or len(set(times)) != n or times != sorted(times):
            log(f'[WARN] {tag}，事件标识不唯一或时间缺失、重复、乱序，未合并')
        else:
            log(f'[OK] {tag}  {times[0]} → {times[-1]}，待核对时区、连续性和终止规则')
            for key in winds:
                log(f'[INFO] {key} 有限非负值 {valid[key]}/{n}，仍需核对缺测码')
                values = tail[key]
                if len(values) == values.maxlen and None not in values and len(set(values)) == 1:
                    log(f'[TRAP] {key} 末段连续相同，核对精度与报告下限后再解释变化')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--root', required=True, type=Path, help='已授权的本地资料目录')
    ap.add_argument('--track', type=Path)
    ap.add_argument('--name')
    ap.add_argument('--year', type=int, help='路径表 SEASON 筛选值，不代表网格资料覆盖年份')
    ap.add_argument('--area', nargs=4, type=float, metavar=('S', 'N', 'W', 'E'))
    ap.add_argument('--limit', type=int, default=4096, help='最多枚举的文件数')
    ap.add_argument('--out', type=Path, help='新建日志路径，省略时只显示在终端')
    a = ap.parse_args()
    if not a.root.is_dir():
        ap.error('指定资料目录不存在或不可读')
    if a.limit < 1 or a.year is not None and not 1 <= a.year <= 9999:
        ap.error('无效的文件上限或季年')
    if a.area:
        s, n, w, e = a.area
        if not (-90 <= s < n <= 90 and -180 <= w <= 360 and -180 <= e <= 360 and 0 < abs(e-w) <= 360):
            ap.error('区域应为有效的南、北、西、东边界')
    lines = []
    log = lines.append
    log(f'# data_quicklook  root={a.root}  name={a.name or "未知"}  '
        f'year={a.year or "未知"}  area={a.area or "未知"}')
    for path in inventory(a.root, a.limit, log):
        inspect_grid(path, a.area, log)
    if a.track:
        try:
            inspect_track(a.track, a.name, a.year, log)
        except (OSError, UnicodeError, csv.Error, TypeError) as exc:
            log(f'[WARN] 路径表未完整核验 {exc}')
    for module in ('numpy', 'pandas', 'xarray', 'netCDF4', 'matplotlib', 'cartopy',
                   'scipy', 'cfgrib', 'dask', 'metpy', 'windspharm', 'geocat'):
        log(f'[{"INFO" if find_spec(module) else "MISSING"}] pkg {module}（仅查安装位置）')
    log('[INFO] 绘图先核对本地底图。离线时避免触发自动下载')
    text = '\n'.join(lines)
    print(text)
    if a.out:
        with a.out.open('x', encoding='utf-8') as stream:
            stream.write(text + '\n')
    return 0


if __name__ == '__main__':
    sys.exit(main())
