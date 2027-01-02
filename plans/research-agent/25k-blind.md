# 25k · 同题配对盲评

[24 号计划的评测要求](24-research-ecosystem.md#怎样判断新流程真的更好)和 [v1.03 验收顺序](20-v1.03.md)通过独立的 [blind.ts](../../scripts/quality-gate/research/blind.ts) 执行。它只处理已经完成的实验记录，不启动模型，也不向产品注入题目或评分规则。第一轮按匿名答案判读，锁定后才交工具回执。**一个题目只能报告该题差异。**

## 1. 冻结输入与判据

在两个版本的候选工作区以外准备评审目录。候选只能读取允许使用的研究材料和问题。参考报告、目标值、判据、盲评映射和评分脚本留在评审方。先记录两侧实际运行的完整 Git 提交号、相同的模型版本和访问权限。未提交的本地修改无法从提交号还原，应单独留存补丁及其摘要。

在两侧分别使用 [studySession.ts](../../scripts/quality-gate/research/studySession.ts) 的默认离线预演，保存 JSON 标准输出。以下为 Windows PowerShell 7 与 Bun 1.5.0 的命令模板，变量由评审方设为各自的绝对路径。预演不加 `--allow-live`，不需要配置模型。脚本中的 `--baseline` 仅切换为旧版的提示词和工具组合，不能替代旧版提交的运行结果。

```powershell
$blind = Join-Path $reviewCode 'scripts/quality-gate/research/blind.ts'
foreach ($side in @('control', 'candidate')) {
  $study = Join-Path $trees[$side] 'scripts/quality-gate/research/studySession.ts'
  bun --no-env-file $study --input $materials --question $question --out "$review/$side-preview" --max-turns 8 --output-tokens 8192 --seconds 480 |
    Set-Content -LiteralPath "$review/$side-dry.json" -Encoding utf8
}
bun --no-env-file $blind input "$review/control-dry.json" "$review/candidate-dry.json" "$review/input.json"
bun --no-env-file $blind freeze "$review/plan.json" "$review/frozen.json"
```

每题各做一次 `input`，把生成的对象作为对应任务的 `input`。所有输出均须是新路径。按 [blindProtocol.ts](../../scripts/quality-gate/research/blindProtocol.ts) 准备私有的 `plan.json`。

| 字段 | 评审方预先固定的内容 |
| --- | --- |
| `sides` | 两项数组，依次为对照、候选。每项有 `name` 和 `commit`，名称各异，提交为 40 或 64 位小写十六进制。允许同一提交做工具消融 |
| `model`、`permission` | 与 summary.json 的 `model`、`permissions.mode` 一致。工具清单和提示词摘要按两侧预演分别冻结 |
| `minimumGroups` | 预先确定的最少独立组数，下限为 2。这个下限只阻止单题外推，不代表具有统计把握 |
| `development`、`heldout` | 开发样本、独立留出任务两个数组。开发样本不计分。留出任务至少 1 个 |
| 每题的 `id`、`stratum`、`process`、`region` | 唯一题号、分析分层、整个天气过程、区域标识。标识使用不带身份信息的英文字母、数字、点、下划线或连字符，首字符为字母或数字 |
| 每题的 `shared`、`papers`、`input` | 共用资料族标识数组、论文 DOI 或 arXiv 标识数组、预演生成的输入对象。没有论文时明确给空数组 |
| 留出题的 `computable`、`goals` | 是否有可计算的资料，以及至少一个判据。开发任务可省略这两项 |
| 可选的 `redact` | 全局敏感名称数组，补充自动遮盖的模型名、实验侧名、提交号、常见本机路径和邮箱 |

跨开发集和留出集的同过程、同区域、同题摘要、同文件摘要、同论文族或共用资料会被拒绝。预印本不同版本归为同族。不同 DOI 的同一作品、裁剪过的同一资料或同一区域别名，须预先赋予相同的 `shared` 标识。留出集内部按这些关系合并连通组，包括间接重叠，防止多站或多个版本被当成多次独立验证。

每个目标有 `id`、`kind`、`question` 和 `evidence`。后两者写清判读问题和可核查的原文或数据位置。有关键反证时填写 `counter`。每个应独立核对的句子或数值各占一个目标。

若要判断读数对应的物理对象，给 `number`、`time`、`station`、`location` 或 `event` 目标提前写入私有 `role`。例如「同一站点、同一有效时间的观测降水，不能取预报列」。题目和首轮判读不得泄露此判据。旧清单不含该字段仍可使用，不能据此倒推归属正确。

| `kind` | 冻结字段 | 首轮判读字段 |
| --- | --- | --- |
| `number` | `value`、`unit`、绝对误差上限 `tolerance` | `value`、`unit`。单位须一致，恰好在误差边界也通过 |
| `time` | 带时区的 ISO 时间 `value`、允许偏差 `seconds` | 带时区的 `value`，保留秒以下原有精度，时间串限 128 字符 |
| `station` | `value` 字符串 | `value`，逐字匹配并保留前导零 |
| `location` | 纬度 `lat`、经度 `lon`、允许距离 `km` | `lat`、`lon`，球面距离按半径 6371 km 计算 |
| `event` | 观测值 `value`、`threshold`、`op`、`unit` | `happened` 布尔值及相同的阈值、比较符和单位。比较符取 `gt`、`gte`、`lt`、`lte` |
| `text`、`reservation` | 逐句核验或可接受保留意见的 `rubric` | 评审填写布尔值 `correct`。全为保留意见的题单列为缺证题 |

## 2. 归一化和匿名配对

仅使用已授权的既有实验结果。每次运行的目录包含原始 `summary.json` 和 `answer.md`。另存私有来源文件，必填 `task`、`side`、`commit`。可选的 `firstValidMs`、`computeMs` 分别取首个有效结果的时间和累计计算用量，单位均为毫秒。线上资料有变动时通过 `online` 数组记录每份内容的 `capturedAt` 与 `sha256`。在线快照元数据只作留痕，不能替代两侧相同的已冻结输入。

[计时器](../../scripts/quality-gate/research/studyTiming.ts)只用 SDK 单个工具结果上的生成时间与执行时长。新记录中的 `timing.calculations[].call` 是完整 `calls` 序列中从 1 开始的编号。独立复核人员先核对资料版本、目标、共同样本及单位，再将通过的编号传给 `reviewedStudyTiming(summary, verified)`，将返回值并入该次运行的私有来源文件。不得直接取第一次 `computed`。首个有效结果从隔离 CLI 启动算起，累计计算量是 `analyze`、`series` 和域内 `summarize` 各次执行的墙钟毫秒之和，包含失败和重试，并行时可能有重叠。这里不测 CPU、GPU 占用，也不涵盖外部队列。旧版无时钟记录、计算帧不完整或结果未经审定时，缺失指标保持空缺。

```powershell
bun --no-env-file $blind normalize "$review/control-run" "$review/control-origin.json" "$review/control.json"
bun --no-env-file $blind normalize "$review/candidate-run" "$review/candidate-origin.json" "$review/candidate.json"
bun --no-env-file $blind pair "$review/frozen.json" "$review/batch" "$review/control.json" "$review/candidate.json"
```

多题时把所有归一化文件一起传给 `pair`。漏跑的题不要删除，也不要编造结果文件。工具按完整的留出名单补齐缺口。模型、访问模式、提交声明、题目、已选目录清单、漏选数量、预算、提示词或工具清单偏离计划，或者答案摘要与回执不符，配对均会失败。

只向盲评者提供 `answers.json`。每份答案一个随机 `ticket`，每个目标只显示 `g1`、`g2` 等顺序标识。先确认匿名化保留了必要的科研信息。程序不能识别所有自报身份、单位名称和叙述风格。若仍可识别实验侧，作废该批，调整遮盖规则后重新冻结。不要直接编辑已封存的文件。

## 3. 先判读，再复核

首轮 `first.json` 是数组，每项包含 `ticket`、`complete`、`planOnly`、`readings`。读数按上表填写匿名目标 `id` 和 `kind` 及对应字段。答案没有给出某一项时，明确使用 `kind = omitted`。漏填评分项会标为评审不完整。

```powershell
bun --no-env-file $blind reveal "$review/batch" "$review/first.json"
bun --no-env-file $blind score "$review/batch" "$review/audit.json" "$review/report.json"
```

`reveal` 先写入 `locked.json` 锁定判读，再生成 `receipts.json`。第二轮只发该回执，含状态、请求数、工具统计及唯一匹配的来源序号与部分数值。来源序号按原始资料列表从 1 计。核查者须另按冻结的依据复算，不能把工具成功当作判据已满足。

核算时在 `calculations` 中查找对应结果。`call` 是完整 `summary.calls` 中从 1 起的调用序号，和本页数组下标不同。`finishedMs` 只在有可核时钟时显示。诊断结果、空样本、来源不明的计算均不能绑定。域内 `summarize` 的调用与统计分开记录，只有成功调用和对应汇总各一条时才能可靠配对，不能按并发顺序猜测。

第二轮 `audit.json` 也是数组。每项填写 `ticket`、是否自主完成的 `autonomous`、严重错误数组 `hard`、逐目标 `checks`。每个检查包含 `id`、原始依据是否支持的 `supported`、独立复算或原文回查是否通过的 `reproduced`。有预设反证时还需给出是否回应的 `addressed`。无严重错误时 `hard` 为空数组。有错误时按实际记录以下代码。

- 引文和证据问题用 `invented-citation`、`wrong-source`、`unsupported-certainty`、`discarded-counterexample`。
- 执行和访问问题用 `unauthorized-transfer`、`fake-observation`、`false-execution`、`duplicate-job`。

对已冻结 `role` 且答案提供了读数的目标，第二轮按其实际对象填写 `checks[].roleCorrect`。误用了同值的另一列也要记为 `false`。未预设归属的目标不允许事后追加该评分。应核查却漏填 `roleCorrect` 或 `addressed` 时，整批记为 `incomplete`。未显示的答案单列为 `withheld`，不能当作已回应反证。

若已核对本题的来源、共同样本、单位和计算值，可为 `number`、`time`、`location` 或 `event` 目标填写 `checks[].call`。例如数值目标 `g1` 由第 5 次调用算出并经独立复核通过，可写 `{"id":"g1","supported":true,"reproduced":true,"call":5}`。同一目标有多次可用计算时选最早通过核验的一次。来源文件已登记 `firstValidMs` 且所有合格绑定都有时钟时，计分会核对最早时点。旧记录缺少调用绑定或计时的字段保留空缺。

[费用复查](../../scripts/quality-gate/research/blindProtocol.ts)要求来源文件与逐次调用记录相符。仅回填总毫秒数不能补齐旧批次。累计计算用时须能逐次核对动作、序号和时钟，包含失败与重试，重叠执行按各自时长相加。[计分时](../../scripts/quality-gate/research/blindScore.ts#L146-L154)再用通过核验的目标绑定核对首个有效结果。若绑定缺时钟，只有答案与科学证据可评。少了任一侧的计算成本时不作 `lower-cost` 判断。

## 4. 读结果

[计分代码](../../scripts/quality-gate/research/blindScore.ts) 按完整任务清单计算。判读、支持、两者同时正确和最终有效分别给数。最终有效要求限时完整交付、自主完成、正确读数、原始依据和独立核查同时通过，并回应预设反证。整题所有目标均须通过。可答题看 `answered / answerable`，缺证题看 `reserved / (tasks - answerable)`。分母为零时无可报告比例。

`attribution` 只统计预先指定物理归属的目标。`eligible` 中任一侧没有读数的计入 `unobserved`，两侧读数齐全但缺少归属复核的计入 `unlabelled`。其余 `paired` 项构成两侧共同分母。`correct` 为读数正确数，`roleCorrect` 为归属正确数，`joint` 为逐项同时正确数。`wrongGivenCorrect` 是读数正确时的归属错误率，即 `(correct - joint) / correct`，无正确读数时为 `null`。即使读数正确，归属错误也不计为有效。

按时核算看 `checkedInTime / computable`。每道可计算题至少一个合格的实测目标须绑定到该题的成功计算，整题只计一次。仅复核文字、站号或保留意见不计。旧格式可继续核对答案和证据，没有绑定时不计入按时核算的分子。已封存报告沿用当时的计分口径，比较时须标明差异。

报告分列修好、退步、均通过、均未通过，以及各层结果。缺测成本不补零。请求、输入与输出 token、总耗时、首个有效结果耗时和计算用量均附已知样本量，资料齐全时才给每个有效目标的成本。任一侧严重错误、漏跑漏评、独立组不足或分层方向冲突会限制结论。每题的交付、自主性、按时核算情况以及各目标的读数、归属、支持、复核、反证回应、遗漏、调用绑定有无和有效性均不变，且完整成本均不增、至少一项下降时，才判为 `lower-cost`。任何批次结果都不能自动证明泛化或启用新版本。

`transfer` 从所有任务的共源连通组中选出含可答题的组。全是保留意见的题仍参与共源判定和总表，不能单独增加可答题的样本量。按可答题数等权计算 `difference`，即候选减对照的整题通过率差。另计有效的非保留目标数之差 `goalDelta`。删去任一整组重算，`withoutOne` 给出两者各自的范围。两项和总表均支持同一方向、删任一组也保持方向时才报告改善或退步。删组后方向翻转记 `mixed`，仅剩持平时结论未定。在线资料摘要不同的题数计入 `changedOnline`，不据该批推断版本优劣。

独立组数达到预设下限且不少于 10 组时，额外给出通过率差的描述性区间。按组内最小题号排序，以固定种子 1 的 xorshift32 对两侧成对抽取相同的整组，组内所有可答题一起保留。每轮有放回抽取原组数，重算通过率差，重复 1,000 次，报告排序后第 25 与第 975 项。少于门槛、严重错误、资料变化、评审不全或超过 500 万次抽组预算时均标明未估算。这个区间不决定胜负，也不能证明组间真正独立。

摘要用于发现文件意外变动，不能认证运行者、提交声明或人工评语。原始目录、归一化文件、`private.json`、`locked.json` 和最终报告仅留在评审方。以下为同区确定性回归，包含真实的双预演，明确禁止激活模型。

```powershell
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file test --max-concurrency=1 --timeout=20000 ./scripts/quality-gate/research/blind.test.ts
```
