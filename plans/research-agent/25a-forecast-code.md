# 25a · 预报当时能不能用，必须查原表

2026-12-31 UTC · Cloudspire 基线 `eeac495f` · [上一轮方法和许可核对](24a-weather-workflows.md)

**预报准确与预报及时要分开验证。** 同一份表中，候选在决策前发布，基线在决策后才到，仍能算出一个误差差值。这个差值回答不了当时能否换用候选。现在 Agent 会在打分前核对已读取的预报时刻和截止记录，在复核时再检查两个案例给决策者留下的时间是否一致。用户无需另填表单。

下面六个仓库沿用前次固定提交。外部实现与测试只读核查，未执行第三方代码。Cloudspire 的失败复现和验证见末节。

## 1　EarthLink · `ccd18fba`

[规划入口](https://github.com/OpenEarthLab/EarthLink/blob/ccd18fba919d174648b77580658039ab4e95145b/src/agent/plan.py#L183-L245)将候选计划交给检查代理，再把 `experiment_plan` 送入资料可用性检查。若未通过，原因会带回下一轮。[这一版配置](https://github.com/OpenEarthLab/EarthLink/blob/ccd18fba919d174648b77580658039ab4e95145b/src/config/limit.py#L25-L41)默认生成一个计划，规划纠错上限三轮。用异步任务组织流程并不意味着存在多个独立假设。

[资料检查](https://github.com/OpenEarthLab/EarthLink/blob/ccd18fba919d174648b77580658039ab4e95145b/src/agent/data_check.py#L85-L116)解析模型返回的 JSON，要求有 `pass`，失败时还须有原因。这里没有严格检查布尔类型。按 Python 条件语义推演，字符串 `"false"` 是非空值，可能被当成通过。这是静态反例，未声称线上出现。Cloudspire 应从已读原表重建时次关系，不能接受一句“数据可用”作为证明。

[诊断调度](https://github.com/OpenEarthLab/EarthLink/blob/ccd18fba919d174648b77580658039ab4e95145b/src/agent/diag.py#L210-L267)会把上游失败传播给依赖任务，并写出 `diag_run_state.json` 和 `all_success`。但[图像汇总](https://github.com/OpenEarthLab/EarthLink/blob/ccd18fba919d174648b77580658039ab4e95145b/src/agent/img_analyze.py#L104-L126)会跳过没有分析文件的任务，两处状态不能互替。对 Cloudspire 而言，失败的验证窗口必须保留为缺口，其他窗口产出的图不能替它补证。

## 2　ESMValTool · `4397cc87`

沿[气候影响配方说明](https://docs.esmvaltool.org/en/latest/recipes/recipe_impact.html)追到 [`bias_and_change.py`](https://github.com/ESMValGroup/ESMValTool/blob/4397cc872fcdacb32b62c3adc42fd32122106e66/esmvaltool/diag_scripts/impact/bias_and_change.py#L214-L258)。入口按变量组和模型、参照标签取输入，末尾生成图、表、HTML 和 CSV。遇到未知变量组时该分支只记警告。[加载函数](https://github.com/ESMValGroup/ESMValTool/blob/4397cc872fcdacb32b62c3adc42fd32122106e66/esmvaltool/diag_scripts/impact/bias_and_change.py#L38-L88)为合并不同日历的年资料，把时间统一映射到每年 7 月 1 日。该坐标只代表年份，不能作为真实观测或预报到报时间。

最易被 Agent 误读的是 `bias`。这里[先合并多个参照，再对差值平方做纬度加权的时空平均并开方](https://github.com/ESMValGroup/ESMValTool/blob/4397cc872fcdacb32b62c3adc42fd32122106e66/esmvaltool/diag_scripts/impact/bias_and_change.py#L91-L113)，结果是 RMSD，无法说明整体偏高还是偏低。[CSV 导出](https://github.com/ESMValGroup/ESMValTool/blob/4397cc872fcdacb32b62c3adc42fd32122106e66/esmvaltool/diag_scripts/impact/bias_and_change.py#L187-L209)还将两列降水量率乘以 86400。回归清单[列入了这份配方](https://github.com/ESMValGroup/ESMValTool/blob/4397cc872fcdacb32b62c3adc42fd32122106e66/esmvaltool/utils/testing/regression/recipes.rc#L37-L44)，只凭该清单不能证明某次运行或单位解释正确。下一项小验收可用等权误差 −2、+2，要求 [Cloudspire 打分](../../src/tools/ResearchStudyTool/columns.ts)区分有符号平均偏差 0 和 RMSE 2。

## 3　ESMValCore · `b06a1107`

[诊断接口](https://docs.esmvaltool.org/projects/ESMValCore/en/latest/interfaces.html)要求按产物登记上游文件。[实际执行器](https://github.com/ESMValGroup/ESMValCore/blob/b06a1107498be0a97bc4603f952dfcd0d3c5011f/esmvalcore/_task.py#L673-L699)遇到非零退出码会抛异常，零退出码但没有溯源文件时仅记警告。[单测](https://github.com/ESMValGroup/ESMValCore/blob/b06a1107498be0a97bc4603f952dfcd0d3c5011f/tests/unit/task/test_diagnostic_task.py#L268-L295)把溯源文件缺失与祖先列表缺失分别断言为警告。进程成功与证据完整是两项判断。

[`ResumeTask`](https://github.com/ESMValGroup/ESMValCore/blob/b06a1107498be0a97bc4603f952dfcd0d3c5011f/esmvalcore/_task.py#L340-L381)从旧 `metadata.yml` 重建产物描述并重写路径，[恢复测试](https://github.com/ESMValGroup/ESMValCore/blob/b06a1107498be0a97bc4603f952dfcd0d3c5011f/tests/unit/task/test_resume_task.py#L15-L53)验证文件迁移后的路径和属性。换路径不代表重新执行，也不增加一次独立试验。Cloudspire 在 [`restore`](../../src/tools/ResearchStudyTool/study.ts) 中重算原始输入和统计量，本次也在重算时恢复决策提前量，避免信任之前回复中的文字。

## 4　Earth2Studio · `cc0ef899`

[确定性流程](https://nvidia.github.io/earth2studio/main/examples/01_getting_started/01_deterministic_workflow/)在[入口检查](https://github.com/NVIDIA/earth2studio/blob/cc0ef89931d71ed56a834cf9d16080379a53b8f4/earth2studio/run/_fields.py#L191-L216)中拒绝需要额外强迫场或输入止于分析时刻之前的模型，提示改用具备这些能力的运行器。[取数层](https://github.com/NVIDIA/earth2studio/blob/cc0ef89931d71ed56a834cf9d16080379a53b8f4/earth2studio/data/utils.py#L218-L244)对预报源分别选择起报和时效，对普通数据源先换算有效时刻，再组织成带时效的数组。最终维度一致，资料在当时是否可用仍要另查。

[时间统计模块](https://github.com/NVIDIA/earth2studio/blob/cc0ef89931d71ed56a834cf9d16080379a53b8f4/earth2studio/utils/time_statistics.py#L158-L169)按左开右闭区间选择离散时间戳，要求窗口可被步长整除。[定位函数](https://github.com/NVIDIA/earth2studio/blob/cc0ef89931d71ed56a834cf9d16080379a53b8f4/earth2studio/utils/time_statistics.py#L233-L251)拒绝重复或缺失的必需时刻。[上游测试](https://github.com/NVIDIA/earth2studio/blob/cc0ef89931d71ed56a834cf9d16080379a53b8f4/test/utils/test_time_statistics.py#L50-L76)显示，结束于预报第 6 小时的 24 小时均值，若每 6 小时采样，需要 −12、−6、0、+6 小时四个时次。负时效可能代表所需历史场。不可把整个窗口都称为起报之后的预报。接入 [Cloudspire 日历汇总](../../src/tools/ResearchStudyTool/timeAxis.ts#L71-L119)时应先识别标签表示瞬时、区间起点还是终点，再对齐覆盖边界。

## 5　WeatherBench 2 · `87a0abd2`

[评测入口](https://github.com/google-research/weatherbench2/blob/87a0abd2c86cf54471757d9b23e1a53a282f2861/weatherbench2/evaluation.py#L323-L356)根据 `by_init` 决定按起报还是有效时间裁剪，按起报评测时先保留更完整的参照序列。[分析场分支](https://github.com/google-research/weatherbench2/blob/87a0abd2c86cf54471757d9b23e1a53a282f2861/weatherbench2/evaluation.py#L258-L292)使用零时效场，要求起报等间隔、起报间隔为预报步长的整数倍，且分析场延伸到最后一个有效时刻，随后按相应步长抽取预报。若每 12 小时起报、每 3 小时输出，则该分支每四个时效取一个。此时不能把分数外推到被跳过的时效。

[回归测试](https://github.com/google-research/weatherbench2/blob/87a0abd2c86cf54471757d9b23e1a53a282f2861/weatherbench2/evaluation_test.py#L75-L128)用相同配置分别在内存和本地 Beam 运行，重新打开 NetCDF 逐结果比对。该测试中的配置均关闭分析场对照。要测试时间选择，还需单独拿掉最后一个参照时次，验证失败而非自动缩短期间。Cloudspire 的对应检查是[按有效时间核对样本范围](../../src/tools/ResearchStudyTool/measurementKeys.ts)，不能仅凭行数相同通过。

## 6　WeatherBench-X · `fd857ec5`

[官方延迟示例](https://weatherbench-x.readthedocs.io/en/latest/how_to/forecast_latency.html)区分文件起报时刻、实际可用时刻、用户请求时刻。[单源加载器](https://github.com/google-research/weatherbenchX/blob/fd857ec5eaa16d9f8563d52867505c095096662b/weatherbenchX/data_loaders/latency_wrappers.py#L94-L175)按假设的固定延迟选择已发布的最近一轮，增加读取时效以保持有效时刻不变，返回时再把坐标换回查询口径。只保留查询坐标就无法还原原始起报。

[多源选择](https://github.com/google-research/weatherbenchX/blob/fd857ec5eaa16d9f8563d52867505c095096662b/weatherbenchX/data_loaders/latency_wrappers.py#L278-L310)会跳过尚无可用起报的源。候选起报相同时，优先选假设延迟较大的源。这个规则在[并列测试](https://github.com/google-research/weatherbenchX/blob/fd857ec5eaa16d9f8563d52867505c095096662b/weatherbenchX/data_loaders/latency_wrappers_test.py#L208-L233)中有明确预期，[全部迟到时则报错](https://github.com/google-research/weatherbenchX/blob/fd857ec5eaa16d9f8563d52867505c095096662b/weatherbenchX/data_loaders/latency_wrappers_test.py#L302-L325)。延迟更长不必然意味着观测信息更多。Cloudspire 不据此推算到报时刻，也不自动换掉用户选定的基线。

## 7　Cloudspire 本轮实际改动

[`calculate`](../../src/tools/ResearchStudyTool/study.ts)取得完整原表和对齐描述后，调用 [`forecastTableTiming`](../../src/tools/ResearchStudyTool/measurementKeys.ts#L141)。以下是 Agent 能辨认的原表结构，不要求用户手填，也不允许为取得通过而补造列。

| 原表提供的证据 | 判定与处置 |
| --- | --- |
| 只有起报声明，没有决策截止 | 仅能回算。若有明确的 `valid_time` 和所选列绑定的起报、有效时刻、时效或窗口边界，仍须相符。多时次逐行核对时效 |
| 同一窗口含 `decision_time`、`forecast_cutoff` 或“业务截止时间”之一 | 核对统一的决策时刻以及有效时间。所选预报和基线分别需有以实际列名为前缀的 `_init_time`、`_available_at`，非瞬时产品还须有 `_window_start`。时间带明确 UTC 偏移 |
| 另有 `_inputs_available_at` 或 `_revised_at` | 检查输入能否用于该版本，拒绝晚于截止的预报或修订。实况观测供事后评分时允许迟到。缺少可选记录不能断言整个输入链已验证 |
| 两个案例进入正式复核 | [普通计算](../../src/tools/ResearchStudyTool/measurements.ts#L136-L151)和[事件检验](../../src/tools/ResearchStudyTool/weather.ts#L186-L231)都比较有效时刻减决策时刻。仅回算和已核对截止的结果不可相互印证。沿用[现有试验分支](../../src/tools/ResearchStudyTool/experiments.ts#L152-L166) |

[参照时次](../../src/tools/ResearchStudyTool/measurementKeys.ts#L131-L139)与[三表合并](../../src/tools/ResearchStudyTool/forecastTables.ts#L74)先检查参照本身。实况可以迟到，但标注为实况的行不能带有预报起报时刻。分析或再分析若标明起报，必须恰好等于有效时刻。参照若给出时效，仅接受明确的零。非零时效或无法解析的时效不能借用“观测”列名参与普通评分和事件评分。

读表阶段遇到冲突返回 `revise` 和 `coverage`，不产出本轮可引用分数。复核阶段遇到不同决策提前量则要求重新对齐。该检查只针对已声明预报口径的配对分析。它不能认证数据供应商、补齐未知修订史、代替用户确认真实业务截止，也不支持把多个决策窗口混成一次实时评测。字段名称不同且无法绑定时，不可把缺失的证据推断为按时到达。

### 验证记录

[本仓测试](../../src/tools/ResearchStudyTool/forecastTiming.test.ts)以隔离的原始读取回执调用 `runStudyAction`，数据为构造样例，日期与分数不代表业务表现。

- 原逻辑把晚于截止一小时的基线算进统计，返回 `computed`。现在要求更正。按时到达的基线与事后到达的实况仍可计算。
- 同站相同起报用两种时区书写，旧事件流程可按附加时刻键重复计数。现在[站格键排除产品时刻](../../src/tools/ResearchStudyTool/weather.ts#L23-L25)，站号仍按原文处理。
- 两轮预报名义时效都是 6 小时，实际决策提前量分别为 4 小时和 3 小时。旧复核返回 `reviewed`，现在返回 `revise`。提前量一致的两个独立样例仍可通过。

首轮本机 Bun 1.5.0 隔离单并发短测，五个文件共 158 项通过，含新增的 9 项预报时刻检查。未调用实网模型、未执行长测。可在仓库根目录复跑。

```powershell
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file test --max-concurrency=1 ./src/tools/ResearchStudyTool/forecastTiming.test.ts ./src/tools/ResearchStudyTool/weather.test.ts ./src/tools/ResearchStudyTool/measurements.test.ts ./src/tools/ResearchStudyTool/experiments.test.ts ./src/tools/ResearchStudyTool/study.test.ts
```
