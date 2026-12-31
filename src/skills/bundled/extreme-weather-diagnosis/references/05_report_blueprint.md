# 报告与交付模板

按用户要求选择短答、Markdown 或中文技术报告。先给当前证据能支持的答案，再说明不确定性和复核路径。没有实算的任务应标明资料范围，省去没有结果的章节。

## 目录与引用

```text
report/<case>/
  README.md
  main.tex
  ch0-summary.tex
  ch1-overview.tex
  ch2-environment.tex
  ch3-extremes.tex
  ch4-dynamics.tex
  ch5-terminology.tex
  ch6-data-method.tex
  ch7-conclusion.tex
  refs.tex
  appendix.tex
  figures/
```

只引用实际存在的章节和图件。报告中的所有相对路径以编译目录为起点。直接写出文件名和扩展名，避免动态拼接路径使检查遗漏。`README.md` 列出实际交付物、输入来源、可复现路径、版本、依赖、编译命令、图表出处和未完成项。

## 章节选取

| 章节 | 应回答的问题 |
|---|---|
| 摘要与速览 | 用户问了什么，已核实哪些事实，哪些解释仍待验证，最重要的限制是什么 |
| 过程概况 | 对象、时间与范围如何确定，哪些阶段有可靠观测，何处出现资料断点 |
| 环境与收支 | 有哪些可比较的背景场、对照与收支项，残差与缺项如何影响判断 |
| 极值与分布 | 指标、阈值、持续、传播、空间差异和独立资料对照各支持什么 |
| 动热力过程 | 哪些诊断能区分候选机制，观测中是否出现预期信号或反例 |
| 术语界定 | 各定义有何差别，按原始判据能否进行相应分类 |
| 数据、方法与不确定性 | 资料版本、坐标、日历、换算、掩膜、分辨率、样本与误差如何处理 |
| 结论与下一步 | 逐一回答问题，列出未解项和最可能改变结论的追加检验 |

摘要可附汇总表。按 `references/06_writing_and_evidence.md` 评定证据和适用范围，不按预设篇幅填充结论。

| 主张 | 证据类型 | 原始来源或脚本与结果 | 反证及限制 | 可信度 |
|---|---|---|---|---|
| <经核实的表述> | <标记> | <可定位记录> | <适用边界> | <级别与理由> |

文献表只纳入实际引用且可核查的条目。附录 A 映射脚本、输入、输出、命令和章节。附录 B 列图件及对应源表与生成脚本。附录 C 列关键数据表、单位、口径、审计和订正记录。导出前移除未替换的占位符、无授权的原始数据与无关任务记录。

## XeLaTeX 主文件骨架

```latex
% !TEX program = xelatex
\documentclass[11pt,a4paper]{ctexart}
\usepackage{geometry,graphicx,float,booktabs,longtable,array,tabularx}
\usepackage{amsmath,amssymb,xcolor,caption,enumitem,fancyhdr}
\usepackage[hidelinks]{hyperref}
\captionsetup{font=small,labelfont=bf,skip=4pt}
\setlength{\headheight}{14pt}
\pagestyle{fancy}
\fancyhf{}
\fancyhead[R]{\small\leftmark}
\fancyfoot[C]{\thepage}
\title{<研究题目>}
\author{<署名>}
\date{<报告日期>}
\begin{document}
\maketitle
\input{ch0-summary}
\tableofcontents
\input{ch1-overview}
\input{ch2-environment}
\input{ch3-extremes}
\input{ch4-dynamics}
\input{ch5-terminology}
\input{ch6-data-method}
\input{ch7-conclusion}
\input{refs}
\appendix
\input{appendix}
\end{document}
```

在本地选择可用的中文字体。转义文件名、单位和特殊字符，避免在书签中放裸公式。标题、署名与报告日期按实际情况填写。缺少署名时省略，不自动填入软件作者。

从报告目录运行 `xelatex -halt-on-error main.tex`，重复到目录、长表和交叉引用稳定。保留本次退出状态、`main.log` 与 `main.pdf`，运行 `python -I -B "<技能目录>/scripts/check_report.py" "<报告目录>"`。检查引用、缺字、源码与图件，再目视确认分页、坐标、图注和数字。若失败，说明受影响内容并交付可核实的源文件或 Markdown。
