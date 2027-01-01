# 25p · 从桌面输入框复核预报和引文

在项目对话中开启一次**科研创新**。把下一段的目录换成授权检查的实际目录，再发送一条消息。路径可单独占一行，也可以拖入一个目录。下面的句子说明意图，软件中没有内置这个路径、具体个例或答案。

> 比较候选与基线在共同站点上的预报误差，核对文献索引和原文，保留反例。仅本机。
> ./verification

### 这次会做什么

1. [输入分流](../../desktop/src/pages/research/assistant/intent.ts)识别明确的比较和核引要求。已有本地限定会在[查询前](../../src/shared/researchLocal.ts)生效。只要求清单、表头、设计或局部样本时，这条完整分表复核路径不会运行。只比较数据时不读书目。
2. [主进程](../../desktop/electron/services/researchFiles.ts)列举用户指定的目录。读取时再核对目录、相对文件名和版本，拒绝链接替身、非原版本及截断的表。旧主机无法提供版本证明时不会无条件按路径读全文。
3. [本机核查](../../desktop/src/pages/research/assistant/folderReview.ts)分别处理[书目](../../desktop/src/pages/research/assistant/folderCitations.ts)和[分表](../../desktop/src/pages/research/assistant/forecastFiles.ts)。发现错引不会中断可独立完成的误差计算。风速不能用同目录的温度表代答。[问题里的约束](../../desktop/src/pages/research/assistant/forecastQuestion.ts)还要与数据匹配。要看强降水，只有普通雨率表不够。预报时效从起报算，统计窗口从窗口起点算，决策截止只用来检查可得性。
4. 在交付前重新核对文件列表。观测换了、新增数据集或目录不完整时，原来的评分不能继续使用。只改原文时独立的数值核算仍可保留。软件不会在后台打开替换后的文件。重新指定同一目录并发送问题后，读取有变化的那组资料。在本轮和上轮都能确认版本、权限和范围的条件下，才复用同一会话中另一组资料的核验结果。重新检查问题限定，切换对话、关闭功能或授权失效后丢弃本地记录。
5. [界面](../../desktop/src/pages/research/assistant/FolderReviewResult.tsx)显示时次、共同样本、误差、逐项剔除是否改变结论和文献身份差异。展开原表行号，可按观测顺序对应每个文件的数据行。首行数据是第 1 行，表头不计。展开首次改变结论的样本，可见三份文件中对应的行号和原值，以及去掉它后按其余共同样本等权复算的 MAE、RMSE。一个指标最多展开一个样本，不能把首个变化理解成唯一变化。身份相符只说明本地字段吻合，不能用来证明已发表或正文支持某一句话。

### 哪些资料可以直接用

| 输入 | 需要的信息 |
| --- | --- |
| 一次检验的三份数据 | UTF-8 CSV 或 TSV，每份不超过 12 KiB。文件名或测量列要能区分观测、候选和基线。例如 `observations.csv`、`candidate.csv`、`baseline.csv`。可以有一份与比较无关的小表。目录过大、包含待解析的其他数据集或存在多个候选时，请缩小到一个检验窗口。更大的格点场使用[域内工作器](25e-weather-compute.md) |
| 三表的公共信息 | 站号或共同格点键、物理量及原始单位 `unit`、含时区的 `valid_time`。例如测量列 `wind_speed` 配 `m/s`。通用值列需另有 `variable`。建议写明 `level` 和 `statistic`。累计量要标注 `accumulation` 和 `window_start`。不能自行假定缺少的质量规则 |
| 两份预报 | 分别保留 `init_time`、`available_at`、`decision_time`。用实际记录判断当时可用性。没有到报记录时不可拿起报时间冒充。观测可在事后用于检验。格点还需要共同网格、明确面积及相应覆盖 |
| 文献索引 | 例如 `references.json`、`bibliography.json`、`文献索引.json`。每份至多 32 个记录，字段限 `title`、`doi`、`arxiv`、`file`。保留真实标识符，`file` 是相对索引所在目录的文本原件位置。缺失原文时宁可留空。普通目录搜索不读任意 JSON |
| 原文核对 | 入选的 TXT 或 Markdown 原文，保留原题名和 DOI 或 arXiv 版本。单份文本上限 32 KiB。预览截断、版本不明或身份冲突不能通过。PDF 的页、图和正文请用[文献库阅读](25i-figures.md) |

### 追问换了时段或站点

不必改动文件就可以检查时次约束。在同一对话中改问另一天的预报，或点名一个站点。[时段核对](../../desktop/src/pages/research/assistant/forecastPeriod.ts)区分起报、截止、有效、累计起止。只写日历日期按原件印出的日期核对，写具体时刻需提供时区，例如 `2025-07-18 04Z` 起报与 `2025-07-18 16 UTC` 有效。若时间跨日，请带上两端的日期。瞬间相同的时区写法可以匹配。单个有效时刻无法证明整月覆盖。

[空间核对](../../desktop/src/pages/research/assistant/forecastQuestion.ts)检查站点、格点和高度。当前这条快捷路径评分范围是三张表的共同样本。识别到指定站点子集时不会用整网得分代答，也不会自行推断地名与站号的对应关系。[复用记录时](../../desktop/src/pages/research/assistant/folderReview.test.tsx)会重新核对新约束。时段或区域不符只影响本次评分，未变动的文献仍可查看。

### 有模型的对话与本地会话

这一条本地复核只调用桌面读文件接口和共享的[分表对齐](../../src/tools/ResearchStudyTool/forecastTables.ts)、[误差计算](../../src/tools/ResearchStudyTool/columns.ts)及[复核](../../src/tools/ResearchStudyTool/pairReview.ts)。无需模型代填三份文件的编号。它不会把私有资料发给模型，也不会把本地文件内容写成项目树证据。

一般研究问题仍用当前模型。新提交的计划进入当前项目树后，[同轮监听](../../desktop/src/pages/research/assistant/watchStudy.ts)继续跟踪[实际回执](../../desktop/src/pages/research/assistant/studyBranches.ts)。同一目标下保留反例、修订和重新计算，明确哪些论文共享证据。同一回执重放不增生分支，转到另一会话、关闭功能或版本竞争后停止追加。分支只是待验证的记录。追加节点本身不启动实验，也不会把模型的自述认证为事实。

[本地指令检查](../../src/shared/researchLocal.ts)由主对话、选集提问和公开检索共用。明确写“资料不出本机”“禁止上传”或“不要用外部模型”会留在本机。无获准资料时会说明缺口。切换科研开关不能取消这一轮明确写出的限制。文字识别无法列举所有表达，私有资料建议直接写“仅本机”并核实界面状态。

### 用公开资料复核

[交付目录](25o-delivery.md)中的 `demo` 含两次各自独立的夏威夷站点比较、上游报文切片、来源、复算程序和现场操作手册。风速组的实际结果见[组件对照](25q-components.md)。隔离桌面使用真实文件服务，依次检查风速观测、换入另一时次的温度观测、恢复风速观测。同一对话共列举目录 6 次，数据表每轮各读 3 份，书目文件分别读 2、0、0 份。第二次撤回评分，第三次复算出首次结果。目录核查未发送模型或 GitHub 请求。资料可得时间用服务器文件的最后修改时间作代理，仅支持回顾性比较。

随包截图取自 `226fb00d` 的隔离浏览器复测。项目界面使用英文，研究问题使用中文。展开删去 PHLI 的表格，检查列头可读为“平均绝对误差（MAE，kt）”和“均方根误差（RMSE，kt）”。删站后候选 RMSE 为 3.21455 kt，基线为 3.05505 kt。该路径直接读取真实文件，页面中的测试通道标识只说明测试环境。浏览器会话没有调用模型。

### 复核入口

Windows 使用 Bun 1.5.0。以下命令在仓库根目录运行。浏览器检查依赖本机已有的浏览器和 `agent-browser`，只连接临时项目与回环服务。

```powershell
bun --no-env-file scripts/quality-gate/research/desktop.ts --assistant-folder
```

[场景](../../scripts/quality-gate/research/desktopScenario.ts)先列目录，再读用户指定脚本的原行，随后向另一个目录发送一条混合问题。[探针](../../scripts/quality-gate/research/desktopFolder.ts)只允许主进程读取五个指定文件，核对两次目录版本，检查本地计算没有出现在普通聊天历史里。数值和错链仅用作确定性测试。浏览器使用隔离页面和实际文件服务，未执行用户安装流程。
