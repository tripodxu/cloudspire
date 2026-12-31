"""跨任务的物理常量、绘图、读取和诊断算子。

研究区域、时间、事件锚点、文件路径要从当前问题与获准资料中核实。
缺参数时先盘点。模板不保存个例配置，运行参数由工作区调用方显式传入。
依赖 numpy 和 pandas。读取另需 xarray，绘图另需 matplotlib。
"""
from __future__ import annotations

from datetime import date
from pathlib import Path
import re

import numpy as np
import pandas as pd

# 仅用于按 ERA5 长名分目录的文件模板。变量身份和单位须另查元数据。
PL_VARS = dict(z='geopotential', t='temperature', u='u_component_of_wind',
               v='v_component_of_wind', q='specific_humidity',
               r='relative_humidity', w='vertical_velocity')
SL_VARS = dict(msl='mean_sea_level_pressure', tp='total_precipitation',
               sp='surface_pressure', lsm='land_sea_mask',
               sst='sea_surface_temperature', e='evaporation',
               u10='10m_u_component_of_wind', v10='10m_v_component_of_wind',
               t2m='2m_temperature', d2m='2m_dewpoint_temperature')

G0 = 9.80665
R_EARTH = 6371000.0
OMEGA = 7.2921e-5
CP = 1004.0
LV = 2.501e6
RD = 287.05

# ===========================================================================
# 绘图规范（色盲安全；禁止彩虹色标、禁止双轴）
# ===========================================================================
SEQ_BLUE = ['#cde2fb', '#b7d3f6', '#9ec5f4', '#86b6ef', '#6da7ec', '#5598e7',
            '#3987e5', '#2a78d6', '#256abf', '#1c5cab', '#184f95', '#104281',
            '#0d366b']
CAT = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300',
       '#4a3aa7', '#e34948']
DIVERGING = ['#0d366b', '#1c5cab', '#2a78d6', '#5598e7', '#9ec5f4', '#f0efec',
             '#f4a9a8', '#e34948', '#c02f2e', '#8f1f1e']
INK, INK2, MUTED, GRID, AXIS, SURFACE = ('#0b0b0b', '#52514e', '#898781',
                                         '#e1e0d9', '#c3c2b7', '#fcfcfb')


def seq_cmap(name='wx_blue', stop=None):
    """单色顺序色标。stop 截断到浅半段：深色矢量箭头叠在填色上时必须用。"""
    from matplotlib.colors import LinearSegmentedColormap
    return LinearSegmentedColormap.from_list(name, SEQ_BLUE[:stop])


def div_cmap(name='wx_div'):
    from matplotlib.colors import LinearSegmentedColormap
    return LinearSegmentedColormap.from_list(name, DIVERGING)


def apply_style():
    """浅底、隐性网格、CJK 字体栈（matplotlib>=3.6 支持逐字回退）。"""
    import matplotlib as mpl
    from matplotlib import font_manager as fm
    have = {f.name for f in fm.fontManager.ttflist}
    stack = [n for n in ('Noto Sans CJK SC', 'Noto Sans SC', 'Microsoft YaHei',
                         'WenQuanYi Zen Hei') if n in have]
    stack.append('DejaVu Sans')
    mpl.rcParams.update({
        'figure.facecolor': SURFACE, 'axes.facecolor': SURFACE,
        'savefig.facecolor': SURFACE,
        'font.family': 'sans-serif', 'font.sans-serif': stack,
        'axes.unicode_minus': False,
        'axes.edgecolor': AXIS, 'axes.labelcolor': INK2, 'axes.titlecolor': INK,
        'axes.grid': True, 'grid.color': GRID, 'grid.linewidth': 0.5,
        'xtick.color': INK2, 'ytick.color': INK2,
        'axes.titlesize': 11, 'axes.labelsize': 9.5,
        'savefig.dpi': 150, 'figure.dpi': 110,
    })


# ===========================================================================
# 读取封装（函数内延迟 import xarray；陷阱见 references/04_data_traps.md）
# ===========================================================================
def source_paths(template, var, times, *, daily=False):
    """按核准的本地模板生成路径。小时须带时区，日文件还可用明确的 UTC 日历日。"""
    if not template or not str(template).strip():
        raise ValueError('缺少本地文件 template')
    if times is None or isinstance(times, (str, bytes)):
        raise ValueError('缺少 time 序列')
    paths = []
    seen = set()
    for raw in times:
        if isinstance(raw, str):
            if not re.fullmatch(r'\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2}))?', raw):
                raise ValueError('time 需完整日期和明确时区')
        elif not isinstance(raw, date):
            raise ValueError('time 必须为日期或带时区的时间')
        ts = pd.Timestamp(raw)
        if pd.isna(ts):
            raise ValueError('缺少有效 time')
        if ts.tzinfo is None:
            day_only = (isinstance(raw, str) and len(raw) == 10) or type(raw) is date
            if not (daily and day_only):
                raise ValueError('time 未标时区，不能推定为 UTC')
        else:
            ts = ts.tz_convert('UTC')
        if not daily and ts != ts.floor('h'):
            raise ValueError('time 未对齐整点，不能静默取整')
        path = Path(str(template).format(var=var, year=ts.year, stamp=ts.strftime('%Y-%m-%dT%H'),
                                         date=ts.strftime('%Y-%m-%d')))
        if path in seen:
            raise ValueError('time 重复或文件模板无法区分请求的时段')
        seen.add(path)
        paths.append(path)
    if not paths:
        raise ValueError('缺少 time 序列')
    return paths


def area_indices(lat, lon, south, north, west, east):
    """返回纬向、经向索引及从西到东的连续经度。经度允许跨换日线。"""
    lat, lon = np.asarray(lat, dtype=float), np.asarray(lon, dtype=float)
    if lat.ndim != 1 or lon.ndim != 1 or not np.isfinite(lat).all() or not np.isfinite(lon).all():
        raise ValueError('需要有限的一维经纬度坐标')
    if np.any(np.abs(lat) > 90) or not -90 <= south <= north <= 90:
        raise ValueError('纬度范围无效')
    if not (-180 <= west <= 360 and -180 <= east <= 360 and abs(east - west) <= 360):
        raise ValueError('经度范围无效')
    rows = np.flatnonzero((lat >= south) & (lat <= north))
    offset = (lon - west) % 360
    span = 360 if abs(east - west) == 360 else (east - west) % 360
    cols = np.flatnonzero(offset <= span)
    cols = cols[np.argsort(offset[cols])]
    if not rows.size or not cols.size:
        raise ValueError('区域与数据网格没有交集')
    if np.unique(lat[rows]).size != rows.size or np.unique(offset[cols]).size != cols.size:
        raise ValueError('区域内存在重复格点，请先核对网格接缝')
    return rows, cols, west + offset[cols]


def subset_area(ds, box):
    """支持 (S,N,W,E) 及原有 latitude、longitude 切片字典。仅适用一维规则经纬网。"""
    if isinstance(box, dict):
        y, x = box['latitude'], box['longitude']
        if y.step or x.step:
            raise ValueError('区域切片不支持步长')
        box = min(y.start, y.stop), max(y.start, y.stop), x.start, x.stop
    lat, lon = ds['latitude'], ds['longitude']
    rows, cols, values = area_indices(lat.values, lon.values, *box)
    selected = ds.isel(latitude=rows, longitude=cols)
    return selected.assign_coords(longitude=selected.longitude.copy(data=values))


def _read(paths, box, levels=None, sort_levels=False):
    import xarray as xr
    opened, parts = [], []

    def close():
        for item in opened:
            item.close()

    try:
        for path in paths:
            ds = xr.open_dataset(path)
            opened.append(ds)
            if 'valid_time' in ds.dims and 'time' not in ds.variables:
                ds = ds.rename({'valid_time': 'time'})
            if 'time' not in ds.coords or ds.time.ndim != 1 or 'valid_time' in ds.dims:
                raise ValueError('请先核对 time 与 valid_time 及其维度')
            if box is not None:
                ds = subset_area(ds, box)
            if levels is not None:
                ds = ds.sel(isobaricInhPa=levels)
            parts.append(ds)
        result = xr.concat(parts, 'time', join='exact').sortby('time')
        index = result.indexes['time']
        if index.empty or index.has_duplicates or index.hasnans:
            raise ValueError('time 为空、重复或缺测，请先核对时间坐标')
        if sort_levels:
            result = result.sortby('isobaricInhPa')
        result.set_close(close)
        return result
    except Exception:
        close()
        raise


def read_pl(var, stamps, box=None, levels=None, sort_levels=False, *, template=None):
    """逐小时等压面。模板可用 {var}、{year}、{stamp}，层坐标为 isobaricInhPa。"""
    paths = source_paths(template, PL_VARS.get(var, var), stamps)
    return _read(paths, box, levels, sort_levels)


def read_sl(var, dates, box=None, *, template=None):
    """按 UTC 日分文件的单层场。模板可用 {var}、{year}、{date}。"""
    paths = source_paths(template, SL_VARS.get(var, var), dates, daily=True)
    return _read(paths, box)


def geopotential_to_gpm(z):
    """ERA5 z 是位势（m²/s²），不是位势高度。"""
    return z / G0


# ===========================================================================
# 球面微分算子（手写，必须先用解析场校验；见 scripts/selfcheck_wx_common.py）
#    约定：被求导数组的最后两维是 (lat, lon)；前导维（层次/时间/成员）原样携带。
#    纬度升序或降序都给出正确结果（np.gradient 直接用坐标差）。
# ===========================================================================
def _coslat(lat, ndim):
    latr = np.deg2rad(np.asarray(lat, dtype=float))
    return latr, np.cos(latr).reshape((1,) * (ndim - 2) + (latr.size, 1))


def spherical_gradient(f, lat, lon):
    """球面梯度 (df/dx, df/dy)，x 向东 y 向北。"""
    f = np.asarray(f, dtype=float)
    latr = np.deg2rad(np.asarray(lat, dtype=float))
    lonr = np.deg2rad(np.asarray(lon, dtype=float))
    if f.shape[-2:] != (latr.size, lonr.size) or np.any(np.abs(latr) >= np.pi / 2):
        raise ValueError('末两维必须匹配 (lat, lon)，极点不可直接使用球面差分')
    for coord in (latr, lonr):
        if coord.ndim != 1 or coord.size < 2 or not np.isfinite(coord).all():
            raise ValueError('梯度需要有限的一维坐标，每轴至少两个格点')
        delta = np.diff(coord)
        if not (np.all(delta > 0) or np.all(delta < 0)):
            raise ValueError('差分坐标必须严格单调，请先核对经度接缝和重复格点')
    if np.any(np.abs(np.diff(lonr)) > np.pi):
        raise ValueError('经度间距超过半圈，请先展开跨换日线的经度')
    _, clat = _coslat(lat, f.ndim)
    dfdx = np.gradient(f, lonr, axis=-1) / (R_EARTH * clat)
    dfdy = np.gradient(f, latr, axis=-2) / R_EARTH
    return dfdx, dfdy


def spherical_vorticity(u, v, lat, lon):
    """相对涡度 ζ = dv/dx − du/dy + (u/R)·tanφ。前导维原样携带。"""
    u = np.asarray(u, dtype=float)
    latr, _ = _coslat(lat, u.ndim)
    dvdx, _ = spherical_gradient(v, lat, lon)
    _, dudy = spherical_gradient(u, lat, lon)
    tanlat = np.tan(latr).reshape((1,) * (u.ndim - 2) + (latr.size, 1))
    return dvdx - dudy + u * tanlat / R_EARTH


def spherical_divergence(u, v, lat, lon):
    """水平散度 div = du/dx + dv/dy − (v/R)·tanφ。

    ⚠ 必须先取比目标箱体更大的域再求散度（中心差分最外圈是一阶）——
      否则箱体平均/边界通量检查会错。
    """
    v = np.asarray(v, dtype=float)
    latr, _ = _coslat(lat, v.ndim)
    dudx, _ = spherical_gradient(u, lat, lon)
    _, dvdy = spherical_gradient(v, lat, lon)
    tanlat = np.tan(latr).reshape((1,) * (v.ndim - 2) + (latr.size, 1))
    return dudx + dvdy - v * tanlat / R_EARTH


def pressure_thickness(p_hpa, ps_hpa):
    """各层气压厚度（hPa）。按 p 从大到小排序；ps 以上（地下）层厚度按 min(ps,层底) 截断。

    返回 shape (len(p)-1,) + ps.shape；满足 Σ厚度 = min(ps, p[0]) − p[-1]（未触地形时）。
    """
    p = np.asarray(p_hpa, dtype=float)
    if p.ndim != 1 or p.size < 2 or np.unique(p).size != p.size or not np.isfinite(p).all() or np.any(p < 0):
        raise ValueError('气压层需要至少两个不同且有限的非负气压值')
    p = np.sort(p)[::-1]
    ps = np.asarray(ps_hpa, dtype=float)
    out = np.zeros((p.size - 1,) + ps.shape)
    for k in range(p.size - 1):
        bottom, top = p[k], p[k + 1]
        out[k] = np.clip(np.minimum(ps, bottom) - top, 0.0, bottom - top)
    return out


# ===========================================================================
# 小工具
# ===========================================================================
def haversine_km(lat1, lon1, lat2, lon2):
    """球面大圆距离（km）。支持数组。"""
    l1, p1, l2, p2 = map(np.deg2rad, (lat1, lon1, lat2, lon2))
    a = np.sin((l2 - l1) / 2) ** 2 + np.cos(l1) * np.cos(l2) * np.sin((p2 - p1) / 2) ** 2
    return 2 * R_EARTH * np.arcsin(np.sqrt(np.clip(a, 0.0, 1.0))) / 1000.0


def circ_mean(deg, axis=-1):
    """圆平均（度）。合向量为零时方向未定义。"""
    return circ_mean_weighted(deg, 1.0, axis)


def circ_mean_weighted(deg, w, axis=-1):
    """加权圆平均（度），权重非负。合向量抵消或无权重时返回 NaN。"""
    r = np.deg2rad(np.asarray(deg, dtype=float))
    r, w = np.broadcast_arrays(r, np.asarray(w, dtype=float))
    if np.any(w < 0) or not np.isfinite(w).all():
        raise ValueError('方向权重须为有限非负数')
    y, x = (w * np.sin(r)).sum(axis), (w * np.cos(r)).sum(axis)
    angle = np.rad2deg(np.arctan2(y, x)) % 360.0
    valid = np.hypot(x, y) > np.finfo(float).eps * w.sum(axis)
    return np.where(valid, angle % 360.0, np.nan)[()]


def area_mean_da(da, lat_name='latitude', lon_name='longitude'):
    """xarray DataArray 的 cos(lat) 加权面积平均（对最后两维）。"""
    w = np.cos(np.deg2rad(da[lat_name]))
    return da.weighted(w).mean([lat_name, lon_name])


def box_mean(values, lat, lon, lat0, lat1, lon0, lon1):
    """numpy 场的区域 cos(lat) 平均；lat 可升可降，lon 0–360 或 −180–180 均可。"""
    v = np.asarray(values, dtype=float)
    lat = np.asarray(lat, dtype=float)
    lon = np.asarray(lon, dtype=float)
    if v.shape != (lat.size, lon.size):
        raise ValueError('区域平均需要二维 (lat, lon) 场')
    rows, cols, _ = area_indices(lat, lon, min(lat0, lat1), max(lat0, lat1), lon0, lon1)
    sub = v[np.ix_(rows, cols)]
    w = np.broadcast_to(np.cos(np.deg2rad(lat[rows]))[:, None], sub.shape)
    valid = np.isfinite(sub)
    if not valid.any() or w[valid].sum() <= 0:
        raise ValueError('区域内没有可用于面积平均的观测')
    return float(np.average(sub[valid], weights=w[valid]))
