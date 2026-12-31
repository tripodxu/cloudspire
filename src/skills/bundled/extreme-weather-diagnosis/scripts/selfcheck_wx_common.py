#!/usr/bin/env python3
"""
selfcheck_wx_common.py — 对 wx_common 的物理算子与工具做解析场校验。

为什么需要：手写的涡度/散度/梯度算子在 0.25° 网格上量级恰好同阶，
写错时图上完全看不出来（例如沿气压层求导、纬度降序导致丢边、纬度符号错）。
在跑任何诊断之前先跑本脚本；任何一项 FAIL 都不应继续。

容差说明：中心差分对 0.25° 网格的截断误差约 Δx²/6·f''' ≈ 1e-3 倍场量级，
且 np.gradient 最外圈是一阶（O(Δ)）——因此容差按“场量级 × 1e-2”设定，
不是 float64 机器精度；若要更严，用收敛阶（1/2/4 倍网格看误差是否按 4 倍降）。

用法：python selfcheck_wx_common.py [wx_common.py 所在目录]
退出码：0 全过；1 有失败。依赖：numpy、pandas。
"""
from __future__ import annotations

import sys
from pathlib import Path
import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE if len(sys.argv) < 2 else Path(sys.argv[1]).resolve()))
import wx_common as dc  # noqa: E402

R = dc.R_EARTH
# 仅用于解析场自检的对称网格，覆盖南北半球。实际诊断必须读取源网格。
LAT = np.linspace(20, -20, 161)
LON = np.linspace(-20, 20, 161)
N = 0


def _report(name, err, scale, rel_tol=1e-2, extra=''):
    """err: 误差场；scale: 该量的典型量级。判据 max|err| <= rel_tol*scale。"""
    global N
    N += 1
    err = np.asarray(err, dtype=float)
    ok = np.all(np.isfinite(err)) and np.max(np.abs(err)) <= rel_tol * scale
    print(f"[{'PASS' if ok else 'FAIL'}] {name}: max|err|={np.max(np.abs(err)):.3e}"
          f" (tol {rel_tol * scale:.1e}, scale {scale:.1e}) {extra}")
    return ok


def main():
    global N
    all_ok = True
    latr = np.deg2rad(LAT)[:, None]
    lonr = np.deg2rad(LON)[None, :]
    k = 3

    # ---- T1 梯度：f = sin(lat) -> df/dy = cos(lat)/R，df/dx = 0 ----
    f1 = np.sin(latr) + 0 * lonr
    gx, gy = dc.spherical_gradient(f1, LAT, LON)
    all_ok &= _report('T1a gradient df/dy of sin(lat)', gy - np.cos(latr) / R, 1.0 / R)
    all_ok &= _report('T1b gradient df/dx of sin(lat)', gx, 1.0 / R)

    # ---- T2 梯度：f = cos(lat)·sin(k·lon) -> df/dx = k·cos(k·lon)/R（无 cos(lat)）----
    f2 = np.cos(latr) * np.sin(k * lonr)
    gx2, gy2 = dc.spherical_gradient(f2, LAT, LON)
    exp_dx = k * np.cos(k * lonr) / R
    all_ok &= _report('T2 gradient zonal wavenumber', gx2 - exp_dx, k / R)

    # ---- T3 涡度：刚体旋转 u = ΩR·cos(lat), v = 0 -> ζ = 2Ω·sin(lat) ----
    om = 1e-6
    u3 = om * R * np.cos(latr) * np.ones_like(lonr)
    v3 = np.zeros_like(u3)
    z3 = dc.spherical_vorticity(u3, v3, LAT, LON)
    all_ok &= _report('T3 vorticity solid-body', z3 - 2 * om * np.sin(latr), 2 * om)

    # ---- T4 散度：u = A·sin(k·lon)·cos(lat), v = 0 -> div = A·k·cos(k·lon)/R ----
    A = 1.0
    u4 = A * np.sin(k * lonr) * np.cos(latr)
    v4 = np.zeros_like(u4)
    d4 = dc.spherical_divergence(u4, v4, LAT, LON)
    all_ok &= _report('T4 divergence pure-zonal', d4 - A * k * np.cos(k * lonr) / R, A * k / R)

    # ---- T5 涡度：u = 0，v = A·sin(k·lon)·cos(lat) -> ζ = A·k·cos(k·lon)/R ----
    v5 = A * np.sin(k * lonr) * np.cos(latr)
    u5 = np.zeros_like(v5)
    z5 = dc.spherical_vorticity(u5, v5, LAT, LON)
    all_ok &= _report('T5 vorticity pure-meridional', z5 - A * k * np.cos(k * lonr) / R, A * k / R)

    # ---- T5b 散度：v = A·sin(k·lon)·cos(lat), u = 0 -> div = dv/dy − v·tanφ/R
    #      dv/dy = −A·sin(k·lon)·sin(lat)/R；−v·tanφ/R = −A·sin(k·lon)·sin(lat)/R
    #      => div = −2A·sin(k·lon)·sin(lat)/R ----
    d5 = dc.spherical_divergence(u5, v5, LAT, LON)
    all_ok &= _report('T5b divergence pure-meridional',
                      d5 + 2 * A * np.sin(k * lonr) * np.sin(latr) / R, A / R)

    # ---- T6 三维（level, lat, lon）捆包与逐层二维结果一致 ----
    u6 = np.stack([u3, u3 * 1.5, u3 * 2.0]) + 1e-7
    v6 = np.stack([v3, v3, v3]) + 1e-7
    z6 = dc.spherical_vorticity(u6, v6, LAT, LON)
    z2 = np.stack([dc.spherical_vorticity(u6[i], v6[i], LAT, LON) for i in range(3)])
    all_ok &= _report('T6a 3D vorticity == stacked 2D', z6 - z2, 0.0 + 1e-30)
    d6 = dc.spherical_divergence(u6, v6, LAT, LON)
    d2 = np.stack([dc.spherical_divergence(u6[i], v6[i], LAT, LON) for i in range(3)])
    all_ok &= _report('T6b 3D divergence == stacked 2D', d6 - d2, 0.0 + 1e-30)

    # ---- T7 纬度升序也必须正确（方向无关） ----
    z7 = dc.spherical_vorticity(u3[::-1], v3[::-1], LAT[::-1], LON)
    all_ok &= _report('T7 vorticity lat-ascending', z7 - 2 * om * np.sin(latr)[::-1], 2 * om)

    # ---- T8 pressure_thickness：Σ = min(ps, p0) − ptop；地下层为 0 ----
    p = np.array([1000., 925., 850., 700., 500., 300.])
    ps = np.array([1010., 900., 700., 0.0])
    th = dc.pressure_thickness(p, ps)
    total = th.sum(axis=0)
    exp = np.array([min(1010, 1000) - 300, 900 - 300, 700 - 300, 0.0])
    all_ok &= _report('T8a pressure thickness total', total - exp, 1.0, rel_tol=1e-12)
    all_ok &= _report('T8b thickness nonneg', np.minimum(th, 0), 1.0, rel_tol=0.0)
    all_ok &= _report('T8c below-ground zero', th[0, 2:], 1.0, rel_tol=0.0,
                      extra='(925hPa at ps=700 -> 0)')

    # ---- T9 圆平均 ----
    cm = dc.circ_mean(np.array([350., 10.]), axis=0)
    ok9 = abs(((cm - 0 + 180) % 360) - 180) < 1e-9
    N += 1
    print(f"[{'PASS' if ok9 else 'FAIL'}] T9 circ_mean(350,10)={cm:.6f} (expect ~0)")
    all_ok &= ok9

    # ---- T10 距离：1° 纬距 ≈ 111.19 km ----
    d = dc.haversine_km(0.0, 0.0, 1.0, 0.0)
    ok10 = abs(d - 111.19) < 0.5
    N += 1
    print(f"[{'PASS' if ok10 else 'FAIL'}] T10 haversine 1deg lat = {d:.3f} km (expect ~111.19)")
    all_ok &= ok10

    # ---- T11 区域平均：常数场原样返回 ----
    f11 = np.full((LAT.size, LON.size), 3.7)
    m = dc.box_mean(f11, LAT, LON, LAT[-2], LAT[1], LON[1], LON[-2])
    ok11 = abs(m - 3.7) < 1e-12
    N += 1
    print(f"[{'PASS' if ok11 else 'FAIL'}] T11 box_mean constant = {m:.6f}")
    all_ok &= ok11

    print(f'\nRESULT: {"ALL PASS" if all_ok else "FAILURES PRESENT"}  ({N} checks)')
    return 0 if all_ok else 1


if __name__ == '__main__':
    raise SystemExit(main())
