#!/usr/bin/env python3
"""
data_quicklook.py — 数据可用性探针：在任何分析之前把「有什么 / 缺什么 / 陷阱在哪」写成日志。

为什么需要：参考个例里 80% 的返工来自数据口径（tp 是前 1 小时累积、纬度降序、
CMAWIND 残涡段是报告下限、vimd 不可用……）。把探针在前 10 分钟跑完，
比在诊断脚本里踩到静默错误便宜得多。探针结果写进 data_explore/<case>/README.md。

用法：
  python data_quicklook.py --root /data --track /data/IBTrACS/ibtracs.WP.list.v04r01.csv \
      --name DOKSURI --year 2023 --area 15 55 95 140 --out quicklook.log

只读；只写日志。不依赖 xarray（缺 xarray 时退化为文件级检查）。
输出每项前有 [OK]/[MISSING]/[TRAP] 标记，可直接粘进 inventory README。
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

# ERA5 目录名习惯（按需改）
ERA5_PL_VARS = ['geopotential', 'temperature', 'u_component_of_wind',
                'v_component_of_wind', 'specific_humidity', 'relative_humidity',
                'vertical_velocity']
ERA5_SL_VARS = ['mean_sea_level_pressure', 'total_precipitation',
                'surface_pressure', 'land_sea_mask', 'sea_surface_temperature',
                'evaporation', '2m_temperature', '10m_u_component_of_wind',
                '10m_v_component_of_wind']


def log(fh, msg):
    print(msg)
    if fh:
        fh.write(msg + '\n')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--root', default='/data')
    ap.add_argument('--track', default='')
    ap.add_argument('--name', default='')
    ap.add_argument('--year', type=int, default=0)
    ap.add_argument('--area', nargs=4, type=float, metavar=('S', 'N', 'W', 'E'),
                    default=[15, 55, 95, 140], help='诊断区域，用于探测子域能否切片')
    ap.add_argument('--out', default='quicklook.log')
    a = ap.parse_args()

    root = Path(a.root)
    fh = open(a.out, 'w', encoding='utf-8')
    log(fh, f'# data_quicklook  root={root}  name={a.name}  year={a.year}')

    # ---- 1. ERA5 气压层 ----
    pl = root / 'ERA5_pressure_level_hourly'
    if not pl.exists():
        log(fh, '[MISSING] ERA5_pressure_level_hourly/ 不存在')
    else:
        for v in ERA5_PL_VARS:
            d = pl / v
            if not d.exists():
                log(fh, f'[MISSING] PL {v}')
                continue
            files = sorted(d.rglob('*.nc'))
            log(fh, f'[OK] PL {v}: {len(files)} files' +
                (f'  例: {files[0].name}' if files else ''))
        try:
            import xarray as xr
            import numpy as np
            v = 'geopotential'
            files = sorted((pl / v).rglob('*.nc'))
            if files:
                ds = xr.open_dataset(files[0])
                log(fh, f'[INFO] PL dims={dict(ds.sizes)}')
                for c in ds.coords:
                    arr = np.asarray(ds[c].values)
                    if arr.ndim == 1 and arr.size > 1:
                        log(fh, f'[INFO] coord {c}: first={arr[0]} last={arr[-1]} '
                                f'step={float(arr[1] - arr[0]):.4g}')
                if 'latitude' in ds.coords and float(ds.latitude[0]) > float(ds.latitude[-1]):
                    log(fh, '[TRAP] latitude 降序（90→−90）：slice 必须写 (北, 南)')
                if 'longitude' in ds.coords and float(ds.longitude.max()) > 180:
                    log(fh, '[TRAP] longitude 为 0→359.75 而非 −180→180')
                if 'isobaricInhPa' in ds.coords and float(ds.isobaricInhPa[0]) > float(ds.isobaricInhPa[-1]):
                    log(fh, '[TRAP] isobaricInhPa 降序（1000→1）：垂直积分前先排序')
                if 'z' in ds or 'geopotential' in ds:
                    log(fh, '[TRAP] z 是位势 m²/s²，不是 gpm：gpm = z/9.80665')
                log(fh, '[TRAP] 未存档涡度/散度/PV —— 必须由 u,v,t 手写球面算子并做解析场校验')
                # 子域能否切片
                s, n, w, e = a.area
                sub = ds.sel(latitude=slice(n, s), longitude=slice(w, e))
                if sub.sizes.get('latitude', 0) == 0 or sub.sizes.get('longitude', 0) == 0:
                    log(fh, '[TRAP] 子域切片为空：检查 slice 方向')
                else:
                    log(fh, f'[OK] 子域 {a.area} 切片得 {sub.sizes} ')
                ds.close()
        except ImportError:
            log(fh, '[INFO] xarray 未安装：跳过维度/坐标检查（只做了文件级检查）')

    # ---- 2. ERA5 单层 ----
    sl = root / 'ERA5_single_level_hourly'
    if not sl.exists():
        log(fh, '[MISSING] ERA5_single_level_hourly/ 不存在')
    else:
        for v in ERA5_SL_VARS:
            d = sl / v
            files = sorted(d.rglob('*.nc')) if d.exists() else []
            log(fh, (f'[OK] SL {v}: {len(files)} files' if files
                     else f'[MISSING] SL {v}'))
        log(fh, '[TRAP] tp 单位 m，是「前 1 小时」累积：日总量 = 24 个逐时累积求和；'
                 '日均文件是 24 个累积的平均，必须 ×24')
        log(fh, '[TRAP] e（蒸发）负值表示向上蒸发：E[mm/h] = −e×1000；符号需实测验证')
        log(fh, '[TRAP] 单层逐小时文件的维名常为 valid_time（24 时次），需 rename 成 time')
        log(fh, '[TRAP] 未存档 TCWV、CAPE：TCWV 需 q 垂直积分')

    # ---- 3. 降水观测/验证 ----
    for name, pat in [('GPCP', 'GPCP*'), ('IMERG', '*IMERG*'), ('CMORPH', '*CMORPH*'),
                      ('站点降水', '*station*precip*'), ('雷达', '*radar*'),
                      ('DEM', '*dem*'), ('GLORYS', 'GLORYS*')]:
        hits = list(root.rglob(pat))[:3]
        log(fh, f'[{"OK" if hits else "MISSING"}] {name}: ' +
            (', '.join(str(h) for h in hits) if hits else '未找到'))

    # ---- 4. 最佳路径 ----
    if a.track and Path(a.track).exists():
        try:
            import pandas as pd
            raw = Path(a.track)
            # IBTrACS 第 2 行是单位行
            df_bad = pd.read_csv(raw, nrows=3)
            if any('kt' in str(x).lower() or 'mb' in str(x).lower()
                   for x in df_bad.iloc[0].astype(str).values):
                log(fh, '[TRAP] 最佳路径第 2 行是单位行：pd.read_csv(..., skiprows=[1])')
            log(fh, '[TRAP] 多数数值列会被读成 str：必须 pd.to_numeric(errors="coerce")，'
                     '空值是 "" 不是 NaN')
            df = pd.read_csv(raw, skiprows=[1], low_memory=False)
            col = 'NAME' if 'NAME' in df.columns else None
            if col and a.name:
                sub = df[df[col].astype(str).str.upper().str.contains(a.name.upper())]
                if a.year:
                    sub = sub[sub['SEASON'].astype(str) == str(a.year)]
                log(fh, f'[OK] track {a.name} {a.year}: {len(sub)} rows; '
                        f'time range {sub["ISO_TIME"].iloc[0]} → {sub["ISO_TIME"].iloc[-1]}')
                for wc, pc in (('CMA_WIND', 'CMA_PRES'), ('USA_WIND', 'USA_PRES')):
                    if wc in sub.columns:
                        n = pd.to_numeric(sub[wc], errors='coerce').notna().sum()
                        log(fh, f'[INFO] {wc} 非空 {n}/{len(sub)}')
                        vals = pd.to_numeric(sub[wc], errors='coerce')
                        const_tail = vals.tail(16).nunique(dropna=False)
                        if const_tail == 1:
                            log(fh, f'[TRAP] {wc} 末段可能为报告下限（恒定值）：'
                                    '该段风速倾向无物理意义')
                log(fh, '[TRAP] 最佳路径可能早于过程结束（残涡阶段）：'
                        '之后不得声称「残涡中心」位置')
            else:
                log(fh, f'[INFO] track 行数 {len(df)}')
        except Exception as e:  # noqa: BLE001
            log(fh, f'[WARN] 读最佳路径失败: {e}')
    else:
        log(fh, '[MISSING] 最佳路径文件未提供')

    # ---- 5. 依赖 ----
    for m in ('numpy', 'pandas', 'xarray', 'netCDF4', 'matplotlib', 'cartopy',
              'scipy', 'cfgrib', 'dask', 'metpy', 'windspharm', 'geocat'):
        try:
            mod = __import__(m)
            log(fh, f'[OK] pkg {m} {getattr(mod, "__version__", "")}'.rstrip())
        except Exception:  # noqa: BLE001
            log(fh, f'[MISSING] pkg {m}')
    log(fh, '[TRAP] cartopy 无离线 Natural Earth 时 ax.coastlines() 会触发下载：'
             '改用陆海掩膜等值线做海岸线')

    fh.close()
    return 0


if __name__ == '__main__':
    sys.exit(main())
