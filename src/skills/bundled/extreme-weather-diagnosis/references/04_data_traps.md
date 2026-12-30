# 参考 04 · 数据与绘图陷阱清单（每条都曾实测导致错误结果）

先跑 `scripts/data_quicklook.py`，再逐条对照本表。探针只覆盖文件级；本表是语义级。

## A. ERA5（全部 UTC、0.25°、规则经纬网格）

| # | 陷阱 | 后果 | 正确做法 |
|---|---|---|---|
| A1 | `latitude` **降序** 90→−90 | `.sel(latitude=slice(33,43))` **静默返回空** | 一律 `slice(北, 南)` |
| A2 | `longitude` 0→359.75（非 −180→180） | 跨 0° 切片错 | 95–140°E 不用处理；其他域先验 |
| A3 | `isobaricInhPa` 也递减 1000→1 | 垂直积分厚度符号错 | 先 `sortby` 或按 `np.sort` 处理 |
| A4 | `z` 是位势 m²/s² | 高度差 9.8 倍 | `gpm = z/9.80665` |
| A5 | `tp` 是「前 1 小时」累积、单位 m；日平均文件是 24 个逐时累积的**平均** | 日总量少算 24 倍 | 逐时：`Σtp×1000`；日均：`×24×1000`；并做数值验证 |
| A6 | daily `max/tp` 是 1 小时最大强度，不是日累积 | 极值错 | 不要当累积用 |
| A7 | 1000/975/950 hPa 的 `z` 在高地形处是**地下外推** | 假地形/假暖心 | 不得当地形高度；按 `sp` 屏蔽地下层 |
| A8 | `e` 单位 m 且**负值=蒸发** | E 符号反 | `E[mm/h] = −e×1000`，实测验证 |
| A9 | `vimd`（vertically_integrated_moisture_divergence）**不可用** | 量级差 10³–10⁴、比值符号随时刻变 | 禁入收支；手算 `Q=(1/g)∫qV dp` → 球面散度 |
| A10 | 未存档涡度/散度/PV/TCWV/CAPE；metpy/windspharm/geocat 未装 | 没有现成变量 | 手写算子 + 解析校验（`selfcheck_wx_common.py`） |
| A11 | 单层逐小时文件是「按日打包的 24 时次」，维名 `valid_time` | `.sel(time=...)` 报错 | `rename({'valid_time':'time'})` |
| A12 | 单层日平均文件**无时间维**（如 SST） | 不能再 `.sel(time=...)` | 直接取场 |
| A13 | 读气压层用 `ds.latitude.sel(...)` | `KeyError: 'longitude' is not valid dim` | `ds.sel(**box)` |
| A14 | 子域 `sp` 与 `q` 不同区域/单位 | `column_integrate` 形状错误 / 静默 NaN | 同区域、`sp` 换 hPa |
| A15 | 用 `xr.DataArray(data, coords=q.latitude.coords)` 构造 | `longitude` 退化成 0..N−1 索引；`.sel(110,122)` 静默空 | 显式 `coords={'latitude':..., 'longitude':...}` |
| A16 | 垂直积分到 300 hPa 的截断 | 精度损失 | 实测截断量（如 0.47%–0.80% PW）并报告 |
| A17 | 散度域不放大一圈 | 边界一阶差分污染箱体平均 | 求散度域比目标箱体大 1° 以上 |
| A18 | 低层 `z`/`t`/`q` 在地下仍存在（外推值） | 环带平均被污染 | 每层按 `sp` 掩膜，并报"有效率" |
| A19 | 平滑时不填「有限性掩膜」 | 掩膜边界被平滑器带进 NaN | 数值与 validity 一起填、一起滑 |
| A20 | 网格面积步长硬编码 0.25° | 换 1° 网格面积错 16 倍 | 由坐标推断步长 |
| A21 | `np.gradient` 的坐标轴与 `cos(lat)` 分母 | 静默 3 维数组/量纲错 | 用 `wx_common.spherical_gradient` |

## B. 最佳路径（IBTrACS）

| # | 陷阱 | 正确做法 |
|---|---|---|
| B1 | 第 2 行是单位行 | `pd.read_csv(..., skiprows=[1])` |
| B2 | 多数数值列被读成 str；空值是 `''` | `pd.to_numeric(errors='coerce')` |
| B3 | 各机构风速平均时间不同：CMA 2-min / JMA 10-min / JTWC 1-min | 只用单源比较；跨源比较先换算或声明 |
| B4 | 报告下限：如 CMA_WIND 残涡期连续 16 点恒 19 kt | 该段风速倾向无物理意义；自动检测并 WARNING |
| B5 | 最佳路径可能**早于过程结束**（如止于 07-31 00Z，暴雨至 08-01/02） | 之后不得报「残涡中心」；改用固定分区诊断 |
| B6 | `NATURE` 字段编码（TS/MX/DS/ET） | 可判变性：全程无 ET，但 MX 提示斜压贡献 |
| B7 | 3 h 序列 `Series.diff(24)` 是 24 行 = 72 h | 由实测步长算 `n12`、`n24` |
| B8 | 登录强度插值 vs 官方值 | 正文以官方为主，插值仅对照并解释差异 |
| B9 | 方位角算术平均跨 0/360 | `circ_mean` |

## C. 其他资料

| # | 资料 | 陷阱 | 正确做法 |
|---|---|---|---|
| C1 | GPCP | 坐标值是格子**左下角**不是中心 | `+0.5°` 后用半开区间 `[y−0.5,y+0.5)`；校验 16 个 0.25° 格/GPCP 格 |
| C2 | GPCP | 纬度**升序**（与 ERA5 相反） | 切片方向相反 |
| C3 | GPCP | 1° 日降水平滑极值 | 只做落区/相关验证 |
| C4 | GLORYS 1° | 纬度**递增**、经度 −180→180 | 切片方向与 ERA5 相反 |
| C5 | GLORYS vs ERA5 | 气候态基准不同（1993–2022 vs 1991–2020） | 差值绝对值不可过度解读 |
| C6 | 站点/雷达/IMERG | 本地常**不存在**（已核实） | 写成"已核实不存在"，不要写"未找到" |
| C7 | 地形 | 本地无 DEM | 用 ERA5 `sp` 反演地形代理；标明"非 DEM、绝对高度偏低、坡度偏小" |
| C8 | 地形代理 | 与 ERA5 不独立，无法算真 RMSE | 只报误差下界（开阔洋面偏差 +35 m、RMSE 50 m） |

## D. 绘图（matplotlib / cartopy）

| # | 陷阱 | 正确做法 |
|---|---|---|
| D1 | cartopy 无离线 Natural Earth，`ax.coastlines()` 触发下载 → 禁 | 用 `land_sea_mask` 0.5 等值线；地名文字标注 |
| D2 | quiver 默认 `scale_units='width'` 对 10²–10³ 的 IVT 画成爆炸箭头 | `scale_units='xy', angles='xy'`；IVT scale≈80，风场 scale≈4 |
| D3 | 共享 colorbar + `tight_layout()` 错位 | `layout='constrained'` 且不再调 `tight_layout` |
| D4 | `contourf(X,Y,Z)` 要求 `Z.shape==(len(Y),len(X))` | 纬度-时间剖面先转置 |
| D5 | 0.25° SST 的 26.5 ℃ 等值线碎成百段，`clabel` 满图麻点 | 不 clabel，改用 colorbar 标签说明线型 |
| D6 | `stamp_ax()` 设 `aspect='equal'` | 不能用于 Hovmöller / 高度-时间图 |
| D7 | matplotlib ≥3.10 `ax.contour()` 返回单个 ContourSet（不可迭代） | `cs = ax.contour(...)`；`ax.clabel(cs)` |
| D8 | 深色矢量叠满色顺序标 → 箭头消失 | `seq_cmap(stop=...)` 截断浅半段 |
| D9 | 变量名遮蔽（循环 `v` 覆盖风速 `v`） | 换名 |
| D10 | `r.corr` 是 DataFrame 方法不是列 | 列别叫 corr |
| D11 | 「湿地」掩膜从逐时场算得 3 维 | 掩膜从事件累计场算 |
| D12 | 山前线经度窗口太宽会拾到山东丘陵 | 收窄窗口（如 112.0–116.75°E） |
| D13 | 配色：彩虹色标、双轴 | 禁用；单色相顺序色 + 分类色固定序；≥2 序列要图例 |
| D14 | `dc.stamp_ax` 等自定义样式的 `aspect` 影响 | 跨面板共享 x 轴时手工排版 |
| D15 | numpy 2.x `np.trapz` 已移除；`float()` 不能作用于 (1,1) 数组 | `np.trapezoid`；`.item()` |
| D16 | 中文字体缺失 → 豆腐块 | 字体栈回退（Noto Sans CJK SC → … → DejaVu Sans）；matplotlib≥3.6 |

## E. 逻辑/口径类（最贵）

| # | 陷阱 | 例 |
|---|---|---|
| E1 | 「全搜索框最大」被另一系统占据 | 07-29 后全框 max|ζ| 在菲律宾以东另一系统 → 必须用「中心 300 km 内最大」 |
| E2 | 环带几何近似（cos(lat0) vs cos(lat)） | 做敏感性，报告 mean/max|diff|，说明是否影响结论 |
| E3 | 圆盘有效率掉→Hart B1 假巨大非对称 | 有效率 <0.95 不引用 B1 |
| E4 | 残涡定位不自洽（4 方法差 140–269 km） | 不报中心，改固定分区 |
| E5 | 时区混用（文献 UTC vs 官方 BJT） | 统一 UTC，正文括注 BJT；不把时区差当事实冲突 |
| E6 | 极值数字四要素不齐（站名/站类/起止/机构） | 记全，缺一不可 |
| E7 | 用「窗口小时数」当「小时样本数」 | 07-29 00Z–08-01 23Z 是 96 h；半开区间写法要一致 |
| E8 | 两套口径同名（沿路径切变 vs 箱体平均切变） | 不混用；在正文说明差别 |
| E9 | 「台风停止编号」≠「危险结束」 | 编号停止早于灾害主体时段，报告必须指出 |
