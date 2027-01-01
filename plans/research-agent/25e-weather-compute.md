# 25e · 格点误差复核与作业回执

对应[第 24 份报告](24-research-ecosystem.md)的 P0.2 和 P2。用户仍可在同一条消息里说明问题、可用资料及计算范围。小表走行级复算，已对齐的 CF 格点场走域内工作器。先确认数据能回答什么，再决定是否需要计算资源。

## 从五个项目的实现到具体决策

| 读到的调用关系 | 在 Cloudspire 中落实的约束 |
| --- | --- |
| [WeatherBench 2 的分块与空间平均](https://github.com/google-research/weatherbench2/blob/87a0abd2c86cf54471757d9b23e1a53a282f2861/weatherbench2/metrics.py#L86-L165)把块内统计和后续聚合分开。块大小、缺测和空间权重都会影响平均 | [分块与累加](../../scripts/research/research_grid.py#L611)保留共同有效样本上的分母、绝对误差和平方误差之和，汇总后一次开方。禁止把各块 RMSE 再平均。另一路按同一输入重新累加作复验 |
| [WeatherBench-X 的权重](https://github.com/google-research/weatherbenchX/blob/fd857ec5eaa16d9f8563d52867505c095096662b/weatherbenchX/weighting.py#L62-L130)由相邻纬度中心推断边界，处理降序、两极和归一化。无纬度维时接口可返回标量。[聚合状态](https://github.com/google-research/weatherbenchX/blob/fd857ec5eaa16d9f8563d52867505c095096662b/weatherbenchX/aggregation.py#L67-L125)分开合并权重与统计量 | [实际调用权重函数](../../scripts/research/research_grid.py#L545)前检查经纬度、经度步长、单元边界与格点重复。结果必须为逐纬度正权重。记录实际加载文件的散列。真实面积可用时优先读面积。依赖缺失、网格不符均停止该路径 |
| [Earth2Studio 的场映射](https://github.com/NVIDIA/earth2studio/blob/cc0ef89931d71ed56a834cf9d16080379a53b8f4/earth2studio/run/_fields.py#L37-L84)和[分析时次、时效处理](https://github.com/NVIDIA/earth2studio/blob/cc0ef89931d71ed56a834cf9d16080379a53b8f4/earth2studio/run/_fields.py#L203-L237)分别处理值和坐标 | [时间检查](../../scripts/research/research_grid.py#L334)要求起报与有效时间或时效自洽。回顾性比较与有实际到报证据的业务检验分开。支持核验已有输出。没有为做一次对比重跑推理或下载模型权重 |
| [ESMValCore 的任务关系](https://github.com/ESMValGroup/ESMValCore/blob/b06a1107498be0a97bc4603f952dfcd0d3c5011f/esmvalcore/_task.py#L268-L314)和[诊断输出溯源](https://github.com/ESMValGroup/ESMValCore/blob/b06a1107498be0a97bc4603f952dfcd0d3c5011f/esmvalcore/_task.py#L684)分别处理上游和结果 | [输入指纹](../../scripts/research/research_grid.py#L122)覆盖清单和所有引用文件，回执再绑定研究节点、工单与资源。可以接收 ESMValTool 预处理后的合规场。未执行其上游 recipe 的环节保持未验证 |
| [xarray 的坐标对齐](https://docs.xarray.dev/en/stable/generated/xarray.align.html)允许多种 join 语义。[CF 约定](https://cfconventions.org/Data/cf-conventions/cf-conventions-1.12/cf-conventions.html)另有边界、单元统计与面积变量 | [选场](../../scripts/research/research_grid.py#L464)要求精确对齐，另查三场的层次、每个所选成员的标签、边界、单位及面积指向。禁止靠取交集或转置后丢掉坐标来取得分数 |

[格点取值校验](../../scripts/research/research_grid.py#L402)依据 [Unidata 的属性约定](https://docs.unidata.ucar.edu/netcdf-c/current/attribute_conventions.html)先在存储值上比较显式的 `valid_range` 或 `valid_min`、`valid_max`。严格保留端点，合并填充值和解码后的缺测。任意一场越界，该格点从三场的共同样本剔除并报告覆盖率。范围声明冲突、坐标、边界或面积越界时停止评分。表格路径在筛选前按[格点标识与坐标](../../src/tools/ResearchStudyTool/spatialRows.ts)去重，0° 与 360° 不得重复计面积。

[ecCodes 的时间键](https://codes.ecmwf.int/grib/format/edition-independent/2/)用 `stepType` 区分瞬时、平均、累计和极值等统计类型。[cfgrib 读取该键](https://github.com/ecmwf/cfgrib/blob/master/cfgrib/dataset.py#L37-L47)后[添加 `GRIB_` 前缀](https://github.com/ecmwf/cfgrib/blob/master/cfgrib/dataset.py#L271-L284)，转换后的文件可能仅保留这一线索。[选场时](../../scripts/research/research_grid.py#L504-L511)逐项检查文件和当前变量的 `GRIB_stepType`、`stepType`。只接受明确的 `instant`。任一声明为累计、未知或与 `time: point` 冲突，均在评分前停止。若时间边界有非零时长，单凭 `instant` 也不能替代 CF 的 `time: point`。

[温标检查](../../scripts/research/research_grid.py#L41)区分绝对温度和有符号温差。以 K 表示的气温距平可以为负，绝对温度、温度范围和标准差须满足各自的物理下限。三场原始单位和物理量仍需一致。程序在筛选共同样本之前逐场核验，另一场的缺测不能掩盖无效值。

[CF 1.13 §3.1.2](https://cfconventions.org/Data/cf-conventions/cf-conventions-1.13/cf-conventions.html)区分温标读数与温差。若提供 `units_metadata`，三个物理场分别核对 `temperature: on_scale` 或 `temperature: difference`。单位相同、数值全为正也不能消除语义冲突。旧文件缺这个属性时依据受支持的物理量名称判断，已有声明不明确或与名称矛盾时停止。

[辅助坐标](../../scripts/research/research_grid.py#L483-L490)即使在解码时被丢弃，原始声明仍需核对。声明的坐标须存在且确实属于待检变量。两份文件都漏连气压层时不能把两个空的坐标表算作一致。[垂直位置检查](../../scripts/research/research_grid.py#L253-L299)允许层中心和层边界使用等价的 Pa、hPa、kPa、mbar 或 millibar。850 hPa 可与 85,000 Pa 配对，不能与 500 hPa 配对。所测物理量的单位没有放宽。文件、变量和选中坐标的层类型或层值冲突时停止，地面与海平面分开处理。

同一有效时刻不足以确定同一预报时效。两份预报都必须有可核对的起报信息且彼此一致。参考场允许不带起报信息的观测或起报与有效时刻相同的分析。明确带有正预报时效的场不能当作实况。无起报信息本身也不能证明某个字段来自观测，仍需核对来源。

普通 CF 文件可不含上述 GRIB 属性。时间坐标没有边界、也缺少统计说明时，程序能检查有效时刻，无法独立证明原始产品为瞬时值。需再核对产品定义并记录依据，无法确认时不采用该评分。同样，成员标签通过各自文件内的唯一性检查，不代表两个模式的同号成员对应同一扰动。

Windows 单线程运行[格点检查](../../scripts/research/test_research_grid.py)，50 项通过，包括实际加载 WeatherBench-X 的 3 项。使用写出再打开的 NetCDF 覆盖错误辅助坐标、气压换算和层冲突，复算也受相同限制。远程轻量环境没有这些依赖，50 项标记为跳过，其余 29 项通过。

## 一次真实的反例

从 [NOAA ARL 再分析归档](https://www.ready.noaa.gov/gbl_reanalysis.php) 的 [2023 年 8 月资料](https://www.ready.noaa.gov/data/archives/reanalysis/RP202308.gbl)提取 8 月 3 日 06、12、18 UTC 的 500 hPa 气温。来源属于 [NCEP/NCAR 再分析](https://psl.noaa.gov/data/reanalysis/reanalysis.shtml)。这项检验的参照是分析场，无法替代独立站点观测。

- 固定北纬 15–45 度、东经 105–155 度、间隔 2.5 度。13 × 21 个格点在三个时次均有效且在地表以上。输入切片 `pressure.npz` 的 SHA-256 为 `e7a3b598fe45cc6558cae30a9a9cb141bd9b9ef088e4ce927a791d10e0cda0f4`。
- 用 12 时值持久性作对照。候选用 12 时值加上 06 至 12 时的变化量，验证 18 时。两种简单预报均由上述场现场构造。没有起报到报日志，结论只用于事后检验。
- 将三场写成 CF NetCDF，分别用半径 6371 km 球面单元面积和固定版本的 WeatherBench-X 权重。用 [compute](../../scripts/research/research_compute.py) 实际执行并复验两份回执，另用双精度原值与 xarray 按纬度余弦独立计算。

| 273 个共同格点，覆盖率 100% | 持久性 MAE / K | 线性外推 MAE / K | 持久性 RMSE / K | 线性外推 RMSE / K |
| --- | ---: | ---: | ---: | ---: |
| 格点等权 | 0.467720 | 0.831003 | 0.608550 | 1.039665 |
| 显式球面面积 | 0.471969 | 0.839585 | 0.614251 | 1.046073 |
| WeatherBench-X | 0.471969 | 0.839585 | 0.614251 | 1.046073 |

**线性外推在该时次更差。** 两种面积口径在这个规则网格上应当一致。与独立复算的最大差小于 0.0000001 K，工作器将各场先取到小数点后六位。不能由这次检验认定线性外推在所有过程上都会失败。两份回执的输出摘要分别为 `ca1fdf2c1d5fcfcc3d2c8e19383467b9f86a68221bf9f71de8572a2cbfd2375c` 和 `f6dbbc46d903d849b69346f495bb507e889b4acc890b9a531ea50c7f2fabf72c`。Bun 导入核对接受对应工单，互换工单被拒绝。

### 不装专业框架也可以复算

[Windows 交付目录](25o-delivery.md)另附 `Cloudspire-v1.05-grid.zip`。解压后在 `grid` 内运行 `python -I -B check.py` 即可独立核对上表。脚本只用标准库，先读原始 [ARL 格式](https://www.ready.noaa.gov/hysplitusersguide/S141.htm)资料，随后逐格核对 4 个 NetCDF 文件与两份回执。它只检查这组文件，通用资料的解析和对齐仍由域内工作器完成。重新核算两份工单的命令见压缩包内的手册。

原件取自上述月归档的字节范围 `7942624-11913935`，两端包含在内。整天的原始切片为 3,971,312 字节，SHA-256 为 `8be40def3f007763ecffed7600d7b2a79433f0d306cffcde6c40a63a7fbc0a6d`。先验证 4 个时间索引与 372 条记录的校验和，再取 06、12、18 UTC 计算。另用临时副本分别改变归档字节、外推温度、格点面积和回执分数，四次均触发拒绝。

## 凭什么把远程结果记入研究树

1. 从当前研究节点导出已批准的计算工单。按[随包说明](../../src/skills/bundled/extreme-weather-diagnosis/references/07_grid_verification.md)生成清单。已有小表无需 Python 或 GPU。格点工作器需要计算环境提供 Python、NumPy、xarray 和适配文件的 NetCDF 后端。WeatherBench-X 仅在选用其权重时需要。
2. [Slurm 入口](../../scripts/research/research_slurm.py)默认只预览。给定同一个共享账本和工单才允许跟踪。提交失联、工单变动或状态不明时保留占位。按原作业号查询 [sacct](https://slurm.schedmd.com/sacct.html)，不从“没有输出”推断“没有提交”。
3. 完成时核对作业身份、终态、退出码、消耗及复算结果。通过后生成可带回的合并回执。研究树仅接受当前有效工单的结果。[导入核对](../../src/server/services/research/brainstorm/resources.ts#L22-L51)能发现回执和工单错配，不能证明调度器身份。作业结束后，科研证据仍待复核。用户只授权域内计算时，不自动带出原始场或结果。

本地和队列中的命令行工作器都会在加载数值库前把常见的 OpenMP、BLAS、MKL 和 NumExpr 线程上限设置为 1。此限制只在工作进程内生效，直接导入 Python 模块不会更改调用者的环境。计算节点的总 CPU、内存与时长仍受工单和站点配额约束。

在仓库根目录先预览。后两条只针对已提交的原工单。第二条只检查调度记录。遇到 `COMPLETED` 和 `verification-required` 即停止轮询，结果仍待核验。第三条会在执行命令的节点读原件并重算，先核实该节点的权限和预算。若只核验回执，可将 `--handoff RETURN.json` 换为 `--verify`。

```powershell
python -I -B scripts/research/research_slurm.py PLAN.json FIELD.grid.json RESULT.json --ledger LEDGER
python -I -B scripts/research/research_slurm.py PLAN.json FIELD.grid.json RESULT.json --ledger LEDGER --status --checks 3 --interval 15
python -I -B scripts/research/research_slurm.py PLAN.json FIELD.grid.json RESULT.json --ledger LEDGER --status --handoff RETURN.json
```

[工作器测试](../../scripts/research/test_research_grid.py)覆盖格点错位、缺测、面积与时次等边界。[调度测试](../../scripts/research/test_research_slurm.py)包含真实工作器与替身队列的隔离往返、回执串单、提交丢失和轮询上限。此次 SSH 登录环境没有提供 `sbatch`、`sacct`、`squeue` 或 `qsub`。未向生产队列投递作业，未做集群吞吐、GPU 或长期稳定性验证。
