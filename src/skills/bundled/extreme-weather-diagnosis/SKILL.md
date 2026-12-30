---
name: extreme-weather-diagnosis
description: 对台风残涡暴雨、登陆台风远距离暴雨、极端降水等天气个例做「可复现的观测诊断研究」并交付可编译的长篇中文技术报告。当用户要求深入分析某个台风/暴雨/极端天气过程（如"分析2023年第5号台风杜苏芮""杜苏芮残涡华北暴雨""23·7暴雨机理""登陆台风残涡维持""远距离暴雨/Predecessor Rain Event"），或要求"按课题/论文标准"整理个例、做数据诊断、出图、出报告、写机理分析时使用。适用于有本地再分析/最佳路径资料（ERA5、IBTrACS、GPCP 等）的环境；也适用于仅需文献+报告的快速场景。产出包括：deep_research 文献事实核查、data_explore 数据探针、4 组可复现实验脚本与图件、数值审计、XeLaTeX 长篇报告。
compatibility: 需要 Python 3（numpy/pandas；数据任务另需 xarray、netCDF4、matplotlib；建议 scipy）；报告需 XeLaTeX + ctex + Noto CJK 字体。若某依赖缺失，按 SKILL.md「环境降级」处理。
---

# 极端天气个例 · 观测诊断研究工作流

目标：把一条「请深入分析××台风/暴雨」的提示词，做成一份**证据可追溯、数字可复算、结论含负结果、可以顶住审稿**的观测诊断报告——而不是一篇凭记忆写的综述。

参考标杆（已交付实例，107 页）：杜苏芮（2305）残涡北上引发华北极端暴雨观测诊断。本 skill 把它的做法固化为流程 + 脚本 + 模板。**做到"超过参考"不靠篇幅，靠下面 7 条质量闸门。**

## 质量闸门（贯穿全程，缺一不可）

1. **数字可追溯**：每个定量陈述带来源（脚本 → 结果文件 → 图/表），正文用 `[算得]/[推断]/[限制]/[官方]/[文献]` 五级标注。
2. **口径先于结论**：先写 `CONVENTIONS.md`（区域/时间/单位/数据陷阱），跨任务只引用这一份。
3. **算子先校验**：手写涡度/散度/梯度必须先过解析场检验（`scripts/selfcheck_wx_common.py`），否则图再漂亮也可能是错的。
4. **负结果照报**：不支持的已发表说法、追不上的中心、检测不到的信号，都要明确写出来并给判据。
5. **术语显式化**：用户提示词里的概念（如"远距离暴雨"）先核官方口径与文献判据，不符就纠正并说明。
6. **局限与缺口显式**：哪些数据没有、哪些结论只在某种分辨率下成立，单独成章。
7. **独立审计**：`scripts/audit_notes.py` 把笔记数字与结果文件逐项比对，订正留痕。

## 工作目录约定

```
<workspace>/
├── deep_research/<case>/          # 事实核查 + 机理综述 + 方法参考 + 文献 + 开放问题
├── data_explore/<case>/           # 数据清单、陷阱、缺口、适用性（只读探针）
├── experiments/
│   ├── 00_common/                 # CONVENTIONS.md + wx_common.py
│   ├── 01_track_synoptic/         # 路径/强度/副高/引导气流
│   ├── 02_environment/            # 海温/切变/水汽通道/水汽收支
│   ├── 03_rainfall/               # 降水分布/时间演变/非对称/列车/地形
│   └── 04_dynamics/               # 暖心/涡度/垂直运动/PV/西风带作用
└── report/<case>/                 # main.tex + ch*.tex + refs.tex + appendix.tex + figures/ + main.pdf
```

每个实验任务内统一 `figures/ results/ logs/ README.md notes_results.md`；脚本名 `NN_*.py` 按执行顺序。

## 流程（按阶段推进，允许并行）

### 阶段 0 · 定题与交付清单（先做，5 分钟）
- 把用户提示词拆成 4–6 个**可回答的问题**（如：过程概况 / 大尺度环境 / 风雨分布 / 动热力机理）。后续章节与实验任务一一对应。
- 写下**交付清单**：报告 PDF（含摘要、术语、数据方法、结论）、实验目录、图件、文献分级清单、审计表。
- **把用户提示词里的断言当假设而非事实**（例："残涡造成远距离暴雨"→待验证的术语问题；"登陆后快速减弱停止编号"→核对官方时刻与时区）。
- 判定可用资料：读 `data_quicklook.py` 结果；若本地无数据，降级为"文献+官方事实"报告（仍保留证据标注）。

### 阶段 1 · 文献与事实深研 → `deep_research/<case>/`
写 5 个文件（详见 `references/01_research_protocol.md`）：
- `01_official_case_facts.md`：生成/路径/登陆/停止编号/雨量极值/破纪录/官方定性，每条带机构与日期；用最佳路径做交叉核对。
- `02_mechanisms_published.md`：已发表机理（维持、水汽、非对称、暖心/变性、动力框架），逐条标 `[评议]` 与 DOI。
- `03_methods_reference.md`：方法学清单（水汽收支、涡度/PV、暖心判据、资料适用性）。
- `04_bibliography.md`：分级 A 官方 / B 数据 / C 同行评议 / D 概念方法，每条带 DOI/URL，标"引用前须核对原文"。
- `05_open_questions.md`：**争议、口径冲突、不支持的出处、研究空白**。这是报告第 5、6 章的原料。
- 硬要求：极值数字记全四要素（站点名 / 站类 / 统计起止 / 发布机构）；时区混用是最大伪冲突来源。

### 阶段 2 · 数据探针 → `data_explore/<case>/`
- 跑 `python scripts/data_quicklook.py --root <数据根> --track <最佳路径> --name <NAME> --year <YYYY> --out <case>/quicklook.log`。
- 写出 `README.md`：数据总览、覆盖/分辨率、**数值验证过的单位陷阱**、明确缺口、对四条分析线的适用性（充分支持/部分/需自算/不支持）、复现片段。
- 未挂载的数据要写成"已核实不存在"，不要写"未找到"。

### 阶段 3 · 建 00_common
- 复制 `scripts/wx_common.py` 到 `experiments/00_common/`，改区域/时间/路径三块。
- 写 `CONVENTIONS.md`：区域定义（**纬度降序，slice 写 (北,南)**）、时间一律 UTC（关键节点常量）、单位与语义陷阱、配色规范、强度分级。
- **先跑 `python scripts/selfcheck_wx_common.py experiments/00_common`（16 项解析校验），全 PASS 才继续。**

### 阶段 4 · 四个实验任务
按 `references/02_experiment_tasks.md` 的交付物清单逐任务实现。每个任务必须产出：
- `figures/figNN_*.png`（自解释文件名，中文标注，**禁止彩虹色标/双轴/在线底图**）
- `results/*.csv` 或 `*.nc`
- `logs/*.log`（脚本自带 logging，`mode='w'`，收尾 `DONE`）
- `notes_results.md`（逐条 `[算得]/[推断]/[限制]`，末节"订正记录"）
- `README.md`（运行方式、输入、输出清单、**复现坑点**、限制）

关键提醒：
- 任务 01 先定"数据边界"：最佳路径可能**早于过程结束**；残涡期追踪失败要如实写"不推荐使用"。
- 任务 02 水汽收支必须手算（`q,u,v` 垂直积分 → 球面散度），单层 `vimd` 变量**不可用**（在探针阶段实测验证）。
- 任务 03 先定"三分法/分阶段"口径（本体期/过渡期/残涡期），所有统计共用。
- 任务 04 动力诊断必须先验证再出图；`results` 里每个"最大值"要说明**搜索框**与**是否中心 300 km 内**（差之毫厘会得出相反结论）。

### 阶段 5 · 审计
- 在 `notes_results.md` 中给每个要核对的数字加 `<!-- AUDIT: file=... | where=... | field=... | value=... | tol=... -->` 标记。
- 跑 `python scripts/audit_notes.py --notes notes_results.md --results results --out notes_audit.md`，直到 FAIL 清零；订正记入"订正记录"。
- 跨任务一致性：同一量在不同章节只能有一个值。

### 阶段 6 · 报告（XeLaTeX）
按 `references/05_report_blueprint.md` 写 `main.tex` + `ch0..ch7` + `refs.tex` + `appendix.tex`，图件复制到 `report/<case>/figures/` 并把下划线改连字符。
- 证据分级五标注贯穿全文；第 5 章术语界定、第 6 章数据/方法/不确定性单独成章。
- 摘要要点与"关键结论—证据来源—可靠度"汇总表（A/B/C/D 四级）必须有。
- 编译：`xelatex main.tex` 连续 3 次；用 `scripts/check_report.py` 检查 0 错误、0 未定义引用、0 缺字。

### 阶段 7 · 交付复核
- 报告目录 `README.md`：编译方式、依赖、文件清单、图件来源、数据来源与复现路径、口径、一致性核对。
- 逐条回归：正文"图/表/脚本"指向存在；附录 A 脚本→结果→章节映射齐全；附录 B 图件清单齐全；附录 C 关键数据表齐全。
- 打包 `.skill`（如环境允许）：`python <skill-creator>/scripts/package_skill.py <skill_dir>`。

## 环境降级
- 无 `/data` 或数据未挂载：跳过阶段 2–5 的数据部分，交付 `deep_research` + 基于官方与文献的报告，并显式标注"无本数据算得结论"。
- 缺 xarray/matplotlib：只做文件级探针与文献报告；不要伪造数值。
- 无 XeLaTeX：输出 Markdown 版报告（同样结构），但把编译命令与 tex 源文件保留。
- 无 cartopy 离线底图：用 ERA5 `land_sea_mask` 等值线画海岸线，不得 `ax.coastlines()`（会触发下载）。

## 参考文件（按需读取）
| 文件 | 内容 |
|---|---|
| `references/01_research_protocol.md` | 深研 5 文件模板、证据标注、事实核对、术语之争处理 |
| `references/02_experiment_tasks.md` | 4 个任务交付物、图件编号、结果表、验收标准 |
| `references/03_diagnostics_cookbook.md` | 公式与代码骨架：算子、暖心、涡度、PV、水汽收支、非对称、传播、地形 |
| `references/04_data_traps.md` | 数据陷阱清单（ERA5/IBTrACS/GPCP/GLORYS 等，每条曾被实测） |
| `references/05_report_blueprint.md` | 报告结构、章节模板、摘要/汇总表格式、附录 A/B/C |
| `references/06_writing_and_evidence.md` | 写作规则：证据等级、可信度分级、负结果、局限写法、常见错误 |

## 内置脚本
| 脚本 | 用途 |
|---|---|
| `scripts/wx_common.py` | 共用常量 + 球面算子 + 读取封装 + 绘图规范（复制到 00_common 后改） |
| `scripts/selfcheck_wx_common.py` | 16 项解析场校验（何时跑：阶段 3、每次改算子后） |
| `scripts/data_quicklook.py` | 数据探针：有/无/陷阱/依赖，写日志 |
| `scripts/audit_notes.py` | 笔记数字 vs 结果文件逐项核对，输出 notes_audit.md |
| `scripts/check_report.py` | 编译日志扫描：错误/未定义引用/缺字/图件缺失 |

## 何时不要用本 skill
- 只要一段综述/科普 → 直接回答即可。
- 数值模拟/同化试验 → 本 skill 只做观测诊断（模拟另行方法）。
- 无任何本地数据的纯理论问题 → 用文献检索类 skill。
