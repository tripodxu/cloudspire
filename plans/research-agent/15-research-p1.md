# 气象科研 Agent 的主输入框、复核与验收

2026-12-30。接续[上轮工程计划](14-remaining.md)。本轮从 Windows v1.0.2 对应的 `a95784e6` 开始。下列功能为后续主线改动，原安装包不包含它们。使用说明见[气象预报复核](../../docs/cases/weather-research.md)。

## 已连通的工作

用户在主输入框给出问题和获准使用的材料。科研创新开关决定是否探索其他解释。关掉开关仍可直接查论文、检验表格、核对结果及导出报告。

| 用户动作 | 可复核的行为 | 仍需判断的边界 |
| --- | --- | --- |
| 查选定论文 | 明确要求本机检索时，两种开关状态都可查原文。显示实际词组及页段。重查选集版本，命中为空时清除旧摘录。创新开启时只在本机继续 | 最多 4 个词组，各取前 5 段。不能由空结果推断研究空白。文献标识符的导入与本次查询分开 |
| 从想法找证据 | [研究工具](../../src/tools/ResearchStudyTool/study.ts)可把预定检索和实际调用关联起来，区分未执行、失败、空结果与命中。文献库优先核对能直接关联到选中原件的引用 | 发现线索后仍须回到正文。引文定位不能单独证明解释正确，引用关系也不保证独立 |
| 先看目录，再检验假设 | 单表与 PDF 共存时可先看文件名与表头，再按要求核对数据行、原件版本与对应段落 | 列名和指标同现只给定位线索。变量定义、单位、区域和时段须另核。多种列角色均合理时保留歧义 |
| 比较两套预报并交付 | [共同样本复核](../../src/tools/ResearchStudyTool/pairReview.ts)支持分别比较 MAE、MSE、RMSE，检查逐行删除是否改变排名。导出 Markdown 前重读原表并核对当前会话 | 同一组样本上的多个指标不能充当独立证据。单次过程的优劣不能外推到其他过程 |
| 修正研究记录 | 格式错误可按原目标与可用证据修订。保留失败试验和程序修订，核验论文行号、数值范围、引句与附着页码。[截断处理](../../src/tools/ResearchStudyTool/progress.ts)区分进度、部分复核与正式交付 | 不根据相似文字猜测证据编号。正文被截断时，进度简报不能算完整报告 |

## 实测判定

以下为本机留存的公开材料与候选运行记录。原题、预算和未通过记录均保留在 `artifacts/replay-research/`，不随源码发布。

| 检查 | 结果 |
| --- | --- |
| 真实模型，气温单时次，第 4 轮，`cf2d2540` | 目标温差 −4.19 K、反例 +2.40 K 均与原表吻合。正式复核为 `partial`，原门槛 5/6。见 `transfer/point/audit04.md` |
| 真实模型，跨变量留出题，`cf2d2540` | 独立复查 9 个时次，移速净增 28 节，期间有持平和下降。四项预定核对通过。额外的异常排除判断缺少依据，三项目标均未判定。见 `transfer/holdout-next/audit01.md` |
| 真实模型，两篇论文，`f92da3bd`、`c89b8537`、`7e9a5381` | 第 22 轮有未核引文和页码，第 23 轮未完成复核，第 24 轮完成部分复核后连续三次只产生思考块并达到长度上限，无最终正文。三轮均未通过。见 `transfer/literature/audit22.md` 至 `audit24.md` |
| 确定性桌面演练，`89fccd22` | Chromium 主输入框通过。覆盖混合目录分步授权、两篇论文定位、误差排名不同、报告导出、路径省略后的检索与无命中、关闭后回到普通聊天。运行使用隔离夹具与回环模型 |

### 如何复验

Windows 使用 Bun 1.5.0。从仓库根目录运行。浏览器演练需使用已安装相应依赖的隔离环境。以下命令不调用真实模型。

```sh
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file test --max-concurrency=1 ./scripts/quality-gate/research/desktop.test.ts
bun --no-env-file scripts/quality-gate/research/run.ts exec --desktop node ./node_modules/vitest/vitest.mjs run --no-file-parallelism --maxWorkers=1 --minWorkers=1 src/pages/research/assistant/intent.test.ts src/pages/research/assistant/channel.test.ts src/pages/research/assistant/sources.test.ts src/pages/research/assistant/LocalReading.test.tsx
bun --no-env-file scripts/quality-gate/research/desktop.ts --assistant
```

## 接下来按什么顺序验收

1. **先解决交付的稳定性。** 用[原生演练](../../scripts/quality-gate/research/NATIVE-REHEARSAL.md)回放部分复核、仅思考截断和末轮无正文。让用户能核对已完成项与尚缺条件。使用真实接口时保持题干和预算不变，验证正文交付、引文身份、时空口径、替代解释和最小对照。无答复仍算失败。
2. **补气象迁移证据。** 按[实验方案](12-weather-experiments.md)在未参与开发的材料上复验单位、时间边界、符号、矢量方向和缺测。记录每次修订是否保留反例和原有对照，区分自主复算和事后独立核查。
3. **首题先补输入可比性。** 本机 `reference/audit-20261230/readiness.md` 区分路径、分层大气、逐时近地面、月度参考场、独立降水和海洋原场。结果包可供核对，仍缺同版本原场及可比性证明。不得用低频场代替逐时场，或把同源派生产品计作独立观测。私有原场留在原计算环境。
4. **在盲测中比较。** 候选输入不能含参考报告、指标答案或评分脚本。冻结候选输出后才核对参考结果，分别报告可比项、不可比项与退步。有可复核的新增价值且迁移通过后再进入后两题。目前三例通过数为 0，第二、三例未启动。

本轮暂缓长测、生产集群作业和重新打包。最终发包前另验对应提交、持久化兼容、完整检查和 Windows 成品。旧版验证记录不能替代新代码验证。
