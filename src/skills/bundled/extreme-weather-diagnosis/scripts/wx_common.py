"""
wx_common.py — 天气/气候个例诊断任务的共用常量与工具（模板）。

用法：复制到 <workspace>/experiments/00_common/ 下，改「区域 / 时间 / 数据路径」
三块为你的个例，然后所有实验脚本 `import wx_common as dc`。
不要把色标、海岸线、算子、读取封装在多个任务里各写一份——物量定义一旦分散就会漂移。

依赖：numpy、pandas（读取函数另需 xarray；绘图函数另需 matplotlib，均懒加载）。
numpy>=2.0：np.trapz 已移除，用 np.trapezoid。
"""
from __future__ import annotations

import numpy as np
import pandas as pd

# ===========================================================================
# 1. 区域（ERA5 纬度是降序 90→−90，slice 必须写成 (北, 南)）
# ===========================================================================
BOX = {
    'TARGET': dict(latitude=slice(43, 33), longitude=slice(110, 122)),   # 致灾区
    'LARGE':  dict(latitude=slice(55, 15), longitude=slice(95, 140)),     # 大尺度背景
    'TRACK':  dict(latitude=slice(45, 10), longitude=slice(105, 140)),    # 路径图
}

# ===========================================================================
# 2. 时间（一律 UTC 计算与存储；BJT = UTC + 8。关键节点集中定义，禁止散落）
# ===========================================================================
T_START = pd.Timestamp('2023-07-20 00:00')
T_END = pd.Timestamp('2023-08-03 00:00')
SYNOPTIC_TIMES = [pd.Timestamp(t) for t in (
    '2023-07-26 00:00', '2023-07-28 00:00', '2023-07-29 00:00',
    '2023-07-30 00:00', '2023-07-31 00:00', '2023-08-01 00:00')]
T_LANDFALL = pd.Timestamp('2023-07-28 01:55')   # 官方锚点（UTC）
T_TD = pd.Timestamp('2023-07-29 00:00')
T_STOP = pd.Timestamp('2023-07-29 03:00')

# ===========================================================================
# 3. 数据路径（只读；不复制、不缓存、不修改源数据）
# ===========================================================================
E5P = '/data/ERA5_pressure_level_hourly/{var}/{year}/{stamp}.nc'
E5S = '/data/ERA5_single_level_hourly/{var}/{year}/{date}.nc'
TRACK_CSV = '/data/IBTrACS/ibtracs.WP.list.v04r01.csv'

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
# 4. 绘图规范（色盲安全；禁止彩虹色标、禁止双轴）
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
# 5. 读取封装（函数内延迟 import xarray；陷阱见 references/04_data_traps.md）
# ===========================================================================
def read_pl(var, stamps, box=None, levels=None, sort_levels=False):
    """逐小时等压面。var 用短名 z/t/u/v/q/w。

    - 逐文件读取后按 time 排序 concat；ERA5 isobaricInhPa（1000→1）是降序。
    - 纬度降序：box 用 BOX[...] (北,南)。
    """
    import xarray as xr
    name = PL_VARS.get(var, var)
    out = []
    for ts in pd.to_datetime(stamps):
        p = E5P.format(var=name, year=ts.year, stamp=ts.strftime('%Y-%m-%dT%H'))
        ds = xr.open_dataset(p)
        if box is not None:
            ds = ds.sel(**box)
        if levels is not None:
            ds = ds.sel(isobaricInhPa=levels)
        out.append(ds)
    ds = xr.concat(out, 'time').sortby('time')
    if sort_levels:
        ds = ds.sortby('isobaricInhPa')
    return ds


def read_sl(var, dates, box=None):
    """单层逐小时（一天一个文件，24 时次，维名 valid_time → 统一 rename 成 time）。"""
    import xarray as xr
    name = SL_VARS.get(var, var)
    out = []
    for d in pd.to_datetime(dates):
        p = E5S.format(var=name, year=d.year, date=d.strftime('%Y-%m-%d'))
        ds = xr.open_dataset(p)
        if 'valid_time' in ds.dims:
            ds = ds.rename({'valid_time': 'time'})
        if box is not None:
            ds = ds.sel(**box)
        out.append(ds)
    return xr.concat(out, 'time').sortby('time')


def geopotential_to_gpm(z):
    """ERA5 z 是位势（m²/s²），不是位势高度。"""
    return z / G0


# ===========================================================================
# 6. 球面微分算子（手写，必须先用解析场校验；见 scripts/selfcheck_wx_common.py）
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
    p = np.sort(np.asarray(p_hpa, dtype=float))[::-1]
    ps = np.asarray(ps_hpa, dtype=float)
    out = np.zeros((p.size - 1,) + ps.shape)
    for k in range(p.size - 1):
        bottom, top = p[k], p[k + 1]
        out[k] = np.clip(np.minimum(ps, bottom) - top, 0.0, bottom - top)
    return out


# ===========================================================================
# 7. 小工具
# ===========================================================================
def haversine_km(lat1, lon1, lat2, lon2):
    """球面大圆距离（km）。支持数组。"""
    l1, p1, l2, p2 = map(np.deg2rad, (lat1, lon1, lat2, lon2))
    a = np.sin((l2 - l1) / 2) ** 2 + np.cos(l1) * np.cos(l2) * np.sin((p2 - p1) / 2) ** 2
    return 2 * R_EARTH * np.arcsin(np.sqrt(a)) / 1000.0


def circ_mean(deg, axis=-1):
    """圆平均（度）。禁止对 0/360 附近的方位角用算术平均。"""
    r = np.deg2rad(np.asarray(deg, dtype=float))
    return np.rad2deg(np.arctan2(np.sin(r).mean(axis=axis),
                                 np.cos(r).mean(axis=axis))) % 360.0


def circ_mean_weighted(deg, w, axis=-1):
    """加权圆平均（度），w 非负。"""
    r = np.deg2rad(np.asarray(deg, dtype=float))
    w = np.asarray(w, dtype=float)
    return np.rad2deg(np.arctan2((w * np.sin(r)).sum(axis),
                                 (w * np.cos(r)).sum(axis))) % 360.0


def area_mean_da(da, lat_name='latitude', lon_name='longitude'):
    """xarray DataArray 的 cos(lat) 加权面积平均（对最后两维）。"""
    w = np.cos(np.deg2rad(da[lat_name]))
    return da.weighted(w).mean([lat_name, lon_name])


def box_mean(values, lat, lon, lat0, lat1, lon0, lon1):
    """numpy 场的区域 cos(lat) 平均；lat 可升可降，lon 0–360 或 −180–180 均可。"""
    v = np.asarray(values, dtype=float)
    lat = np.asarray(lat, dtype=float)
    lon = np.asarray(lon, dtype=float)
    mlat = (lat >= min(lat0, lat1)) & (lat <= max(lat0, lat1))
    mlon = (lon >= lon0) & (lon <= lon1)
    sub = v[np.ix_(mlat, mlon)]
    w = np.cos(np.deg2rad(lat[mlat]))[:, None] * np.ones((1, mlon.sum()))
    return float(np.nansum(sub * w) / np.nansum(w))
