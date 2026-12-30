# 参考 05 · 报告蓝图（XeLaTeX 长篇中文技术报告）

目标：一份能让读者逐句追溯证据、并知道自己的结论边界在哪的报告。
参考成品 107 页、70 条参考文献、58 张图、70+ 编号公式/表；下面的结构按「结构比篇幅重要」来设计——
篇幅由内容量自然决定，不要为了凑页数注水。

## 文件结构

```
report/<case>/
├── main.tex          # 导言区 + 标题页 + 报告性质 + 摘要 + 目录 + \input 各章
├── ch0-summary.tex   # 摘要与要点速览（条目化结论 + 与传统个例的不同 + 可信度汇总表）
├── ch1-overview.tex  # 过程概况
├── ch2-environment.tex
├── ch3-rainfall.tex
├── ch4-dynamics.tex
├── ch5-terminology.tex
├── ch6-data-method.tex
├── ch7-conclusion.tex
├── refs.tex
├── appendix.tex      # A 可复现性、B 图件清单、C 关键数据表
├── figures/          # 复制来的图；文件名下划线改连字符
├── main.log          # 最后一次成功编译的日志
└── README.md         # 编译方式、依赖、文件清单、图件来源、数据来源、口径、一致性核对
```

## main.tex 骨架（要点）

```latex
% !TEX program = xelatex
\documentclass[11pt,a4paper]{ctexart}
\usepackage{geometry,graphicx,float,booktabs,longtable,array,tabularx}
\usepackage{amsmath,amssymb,xcolor,caption,enumitem,fancyhdr}
\usepackage[hidelinks]{hyperref}
\setCJKmainfont{Noto Serif CJK SC}
\setCJKsansfont{Noto Sans CJK SC}
\setCJKmonofont{Noto Sans Mono CJK SC}
\ctexset{ section/name={第,章}, section/number=\arabic{section}, ... }
\captionsetup{font=small,labelfont=bf,skip=4pt}
\setlength{\headheight}{13.6pt}          % 否则 fancyhdr 警告（曾导致警告）
\pagestyle{fancy} \fancyhf{} \fancyhead[L]{...} \fancyhead[R]{\small\leftmark} \fancyfoot[C]{\small\thepage}
% 常用记号
\newcommand{\degC}{\,$^{\circ}$C}
\newcommand{\pvunit}{\,\mathrm{PVU}}
\newcommand{\note}[1]{\textcolor{gray}{\footnotesize #1}}
\begin{document}
\maketitle
% 「报告性质说明」minipage：观测诊断 / 无模拟 / 未下载数据 / 五级标注说明
\begin{abstract} ... 8 条主要结论 + 术语争议一句 + 关键词 ... \end{abstract}
\tableofcontents
\input{ch0-summary} ... \input{refs} \input{appendix}
\end{document}
```

- 编译：`xelatex main.tex` **连续 3 次**（目录、交叉引用、长表）。
- 用 `scripts/check_report.py` 扫 `main.log` 与 `figures/`：0 错误、0 未定义引用、0 缺字、图都在。
- 中文标题里别放 `$...$`（hyperref 报 Token not allowed，只影响书签，但能避则避）；`#` 要转义 `\#`；
  圈码 `①②` 在 Noto CJK 缺字形 → 用（1）（2）；`\verb` 内不放中文。

## 第 0 章：摘要与要点速览（必须有）

- `\subsection*{一、个例最关键科学特征（条目化结论）}`：10–14 条，每条 **一句结论 + `[算得]/[推断]` 标注 + 数字**。
- `\subsection*{二、本个例与传统个例的不同}`：3–6 条（如"编号停止早于灾害主体时段""无 ET 标记但有斜压作用"）。
- `\subsection*{三、关键结论—证据来源—可靠度汇总表}`：每行 结论 / 证据来源（脚本→结果文件）/ 等级 / 限制。
  **可靠度分级**：A 本地算得且经独立校验或多法互证；B 本地算得但受口径/分辨率限制；C 推断性；D 本数据无法判定。
  这个表是审稿人最先看的，必须与正文一致。

## 第 1 章 过程概况
1. 生成、海上增强与巅峰；2. 登陆（官方 vs 最佳路径 vs 插值，口径差异解释）；3. 陆上减弱、残涡北上与消亡；
4. 强度演变的定量描述（阶段速率表、滑动极值、报告下限警告）；5. **数据边界**（最佳路径终止早于暴雨结束）；
6. 本个例最突出的科学特征（条目化）。

## 第 2 章 大尺度环境场与残涡维持条件
（按用户提示词：副高、水汽输送通道、海温、环境垂直风切变；重点解释残涡为何能长时间维持并北上）
1. 副高脊线北抬与"高压坝"；2. 引导气流与实际移动；3. 水汽通道与低空急流；
4. 水汽收支（方程、各项、残差、手算 vs `vimd` 否证）；5. 海温与上层海洋；
6. 环境垂直风切变；**7. 重点回答块**：按"热力(潜热/暖心)/动力(鞍型场+槽前辐散)/水汽/地形/下垫面"分条给证据，
   并写明哪些文献说法"不支持"（如潜热只剩一成）。

## 第 3 章 风雨分布特征
1. 术语与三分法口径；2. 事件累计空间分布与主要雨区；3. 与官方极值对比及 ERA5 低估；
4. GPCP 交叉验证；5. 时间演变与阶段划分；6. 降水非对称及登陆前后反转；
7. 列车效应：**负结果与正结果都写**（格点尺度无可检测传播 + 沿山轴 10–13 km/h 漂移）；
8. 地形作用（上坡风相关、迎风背风比、高度负相关解释）。

## 第 4 章 动‑热力机理
1. 球面算子校验（会静默出错的两处）；2. 暖心（振幅/高度/衰减/半径-高度/波数分解/Hart 型/潜热量级）；
3. 涡度与垂直运动（搜索框陷阱、倾斜、分区剖面、定位适用范围）；4. 位涡（量级、半圆盘检验、等熵面、MPV、PV 平流）；
5. 与中纬度西风带相互作用（急流、槽、PV 平流、冷空气是否侵入）；6. **已发表说法逐条判定**（支持/不支持/无法判定）；
7. 机制链条综合。

## 第 5 章 术语与科学界定的说明
官方口径 → 学术三种归类 → 概念判据逐条对照 → 本报告采用界定（三条理由）→ 行文规则。**先于第 6 章，因为影响全部表述。**

## 第 6 章 数据、方法与不确定性
数据源与覆盖、明确缺口（已核实不是未找到）、统一约定与单位陷阱、公共代码与派生数据、方法清单、
系统性局限（残差、截断、非 DEM、报告下限、双台风归因是欧拉剥离…）、**与已发表结论的逐条对照（含不支持项）**。

## 第 7 章 结论与展望
主要结论（编号、每条带证据等级）、未能解决的问题、可检验的后续工作（如 PV 反演、Hart 相空间、地形敏感性、归因）。

## 参考文献 refs.tex
A 官方（17 条量级）/ B 官方数据 / C 同行评议 / D 概念方法学 / 末节 E 引用陷阱。
每条：`\texttt{[官]/[评]}` + 一句话 + 作者/机构/年 + DOI/URL；未确认 DOI 明写"未确认"。

## 附录
- A 可复现性：脚本 → 输出文件 → 报告章节 的长表（每任务一张 `longtable`）。
- B 图件清单：每图 文件名 / 数据来源 / 时段 / 变量 / 单位（逐图对照）。
- C 关键数据表：路径节点、副高指数、水汽收支、雨区统计、暖心与涡度、变性判定与说法对照。

## 写作规则要点（详见 06）
- 正文每个数字后跟来源；无来源的数字删掉。
- 推断与事实分开句；"不支持"与"无法判定"必须单列，不只列支持证据。
- 数值都带单位；相关给 n 与显著性；趋势给时段。
- 负结果写进摘要（如"检测不到规则传播"），不藏。
