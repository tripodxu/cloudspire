# 25m · 一次输入核对错引、比较预报并局部重算

2027-01-01 UTC · [第 24 号计划的完整流程](24-research-ecosystem.md) · [原件回放](25j-context.md) · [同样本反证](25l-experiment.md)

**实测通过一次本地 CLI 会话。** 只给一个目录和一段中文要求。Cloudspire 发现索引与原文不符，在不引用该论文的情况下，按站号和有效时间联结两份预报与观测。交付前重新读取观测后，系统标出了唯一需要复核的目标。原来的技巧排名被撤回，另一个独立的仪器检定结果保留。

这次使用受控回归数据和本机回环模拟模型。[脚本](../../scripts/quality-gate/mock-llm/studyMixed.ts)负责安排工具调用和在两次读取之间替换一个观测值。真实 CLI 执行目录盘点、原件读取、文献身份检查、联结、评分和复核。脚本从工具返回中取编号及数值，不替产品完成联表。此项检查没有验证真实模型能否自行规划同样的步骤，也不代表真实预报成绩。

## 一个问题怎样被核验

> 仅在 verification 目录核对索引文献，比较两份 10 米风速预报的共同站点技巧，并计算仪器检定误差。预报起报、业务截止和有效时刻分别为 00、06 和 12 UTC。交付前复读观测，若有更正，仅复核受影响的结果。不要联网或修改文件。

[隔离环境](../../scripts/quality-gate/mock-llm/studyCli.ts)只提供 `Glob`、`Read`、`ResearchStudy`。一次用户输入、11 次主模型请求、17 次工具调用。检查每个实际读取路径、每次可用工具、目录外哨兵内容和用户状态。没有向模型开放写入、Shell 或搜索工具。目录外未读取不等于本场景单独证明了任意路径的权限隔离。

| 目标 | 首次复核 | 更正后 |
| --- | --- | --- |
| 索引及正文 | 错误标识与题名触发 `identity`，剔除该引文后标为 `blocked` | 无有效原文，仍无引用 |
| 两份预报和观测 | 共同 3 站，候选与基线平方误差和分别为 5、12，MSE 技巧为 7/12 | 首站观测从 10 改为 14 m/s 后，平方误差和变为 21、12，技巧为 −0.75，排名反转 |
| 独立仪器检定 | MAE 为 0.5 | 保留同一已核验计算编号和数值，没有再次计算 |

站号按文本匹配，候选原数据行按观测顺序为 3、1、2，基线为 2、3、1。预报文件使用带偏移量的时间，换算后与观测有效时刻相同。两次复核都为 `partial`。只有一个预报时次，尚不能把样本内的胜负推广到其他时段。

## 产品现在接受哪些原件

- [原有 analyze](../../src/tools/ResearchStudyTool/study.ts)继续支持单表。分文件时，Agent 把观测读取编号填入 `source`，两份预报的读取编号分别填入 `forecastSources.estimate` 和 `forecastSources.baseline`。三列的原始名称可以相同。只接受同一研究轮次内有完整回执、未经生成或替换的三份不同原件。
- [三表联结](../../src/tools/ResearchStudyTool/forecastJoin.ts)接受无引号的 CSV 或 TSV。用共同的 `columns.keys` 指明站号、格点号或网格经纬度。每张表都要有 `unit`、`valid_time` 和对应测量列，区间值还需 `window_start`。两份预报原表各自给出 `init_time`、`available_at` 和 `decision_time`。可用资料输入时间 `inputs_available_at` 和版本时间 `revised_at` 也会参与核查。隐含的单位变换、空间插值、站名猜配和任意日历聚合不在此路径里执行。
- [时窗校核](../../src/tools/ResearchStudyTool/measurementKeys.ts)要求相同的有效窗、起报与截止时刻。迟到预报、冲突单位、重复标识、缺站和额外站都不会被悄悄删掉。缺测沿用共同样本和覆盖校验，部分网格仍只能作有限诊断。源文件所写时间并不能独立证明数据发布和版本历史。
- 首行数据编号为 1。`joined` 保留原件编号、文件短摘要、列名和两组逐行映射。完整映射受工具回执容量限制，超过 12,000 个序列化字符时明确停止。核对后可通过原计算编号重新展开。只有实际重读等可见记录改变后，系统才知道资料更新。无需监控目录，也不会自行改写文件。
- [复核](../../src/tools/ResearchStudyTool/review.ts)和[实验复现](../../src/tools/ResearchStudyTool/experiments.ts)追踪三份原件的依赖。共享预报的计算不能互作独立复现，程序只传入观测表无法核对三表结果。重新读取任何一份更新过的输入后，旧计算无法再次引用，无关结果仍可用。

## 离线复现

在仓库根目录使用 Windows Bun 1.5.0 运行单场景。输出在 `artifacts/agent-e2e/study-mixed/cli.log`，临时项目随验证结束清理。

```powershell
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file scripts/quality-gate/mock-llm/index.ts --only mock-study-mixed
```

[同区回归](../../src/tools/ResearchStudyTool/study.test.ts)还逐一替换了三份输入，检查站号前导零、乱序、重复坐标、滞后修订、虚假行映射、共同区间、事件评分、面积权重与程序入参。[脚本回归](../../scripts/quality-gate/mock-llm/studyMixed.test.ts)检查原件变动、摘要歧义和索引越界。没有运行真实模型、远程任务或长测。
