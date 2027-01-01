# 25q · 一次回读、一个候选复核名额下的离线比较

2027-01-01 UTC · [验收设计](24-research-ecosystem.md) · [摘要](25j-context.md) · [重排](25h-branch-selection.md) · [反证检验](25l-experiment.md)

**固定 5 个输入，4 个可算，1 个在评分前受阻。** 四次回读的页面合计从 7,924 降到 6,392 字节，少 1,532 字节（19.3%）。含已标注反例的 3 题中，唯一送入本地复核包的候选直接引用该反例的次数从 0 增至 3，复核包正文合计多 42 字节。无争议对照保留原顺序。风速样本的候选平均绝对误差略低，删去任一站重算有两次排名反转，因而不能把全样本优势推广到所有站点组合。

## 固定了什么

[夹具](../../scripts/quality-gate/research/studyComponents.test.ts)按原顺序还原本地交付目录 [桌面交付包](25o-delivery.md)中的 `demo` 下 `wind`、`temperature` 各自的观测、候选、基线三张表，逐一核对 6 份 CSV 的 SHA-256。复跑无需保留交付目录。用同样格式另造两个匿名算例。第 5 题只改风速候选的到报时间，从 01:15:15 UTC 改到 06:00:01 UTC，比共同决策时刻晚 1 秒。[时次检查](../../src/tools/ResearchStudyTool/measurementKeys.ts)拒绝评分。这一题保留在总数中，无回读或候选复核机会。

同题各档共用三表、单位、时间、问题、两条摘录、两个假设及引文角色。问题是候选能否持续降低站点误差。第一个假设要求至少一站改善，第二个要求每站都改善。两者都按绝对误差、同一零阈值和同一预估耗时比较。夹具把两站原值各写成一句话，标注同一样本来源，第二条用作反例或对照。在线权限关闭，模型调用和 token 额度均为零。每题每档只看一页，两个候选中至多一个入包，第四档只增加同一批原行上的 MAE 删一检验。没有发送请求。

## 逐项变化

| 输入及输入摘要前 12 位 | ① 完整回读 → ② 摘要，字节 | ② 展示顺序 → ③ 重排，入包候选 | 复核包正文，字节 | ④ 复核提示，字节 |
| --- | ---: | --- | ---: | ---: |
| 7 站风速 `380aee702002` | 2,059 → 1,639 | 1 → 2 | 823 → 837 | 335 |
| 5 站气温 `e238d61737f6` | 1,941 → 1,577 | 1 → 2 | 835 → 849 | 301 |
| 3 行排名相反 `4550e8aac40b` | 1,918 → 1,574 | 1 → 2 | 819 → 833 | 313 |
| 3 行无争议 `4d275cc6ae3c` | 2,006 → 1,602 | 1 → 1 | 820 → 820 | 176 |
| 迟到 1 秒 | 受阻 | 无 | 无 | 无 |

1. [三表连接](../../src/tools/ResearchStudyTool/forecastTables.ts)之后用原有评分和 MSE 技巧复核。按[投影函数](../../src/tools/ResearchStudyTool/inspection.ts)序列化同一内存计算。摘要只省略 `diagnostics` 和 `ordering`。测试逐项比较其余字段，包含来源摘要、原行映射、有效时次、截止时刻距有效时次的 6 小时、有效数、缺测、误差及原有复核结果。若需要诊断分布或成对排序，仍需展开。
2. 两档顺序都从同一份已通过 [applyResponse](../../src/server/services/research/brainstorm/inference.ts) 的提议开始。先按展示顺序取首项，再改用 [reviewOrder](../../src/server/services/research/brainstorm/analysis.ts) 取首项，均用 `limitReview` 限为一项。两条摘录、别名和内容始终相同。风速 PHNL、气温 PHMK、匿名 A 的不利记录原本就可见。变化在于被核验的主张直接带上了反驳它的 `E2` 引文。未入包的假设没有获得复核结论。
3. 第四档保留摘要和重排，另看 [checkRawScores](../../src/tools/ResearchStudyTool/pairReview.ts) 实际提供给 `analyze.next` 的提示。为核对提示，验收脚本另外调用同文件的 `reviewBaseline(..., true)` 取出完整 MAE 删一计数。各档原有的 MSE 删一检查不计入新增结果。重复计算没有增加样本。

| 输入 | MAE 候选 / 基线 | RMSE 候选 / 基线 | 每次删一行后的 MAE，候选胜 / 基线胜 / 并列 | 首次改变排名的原数据行 |
| --- | ---: | ---: | ---: | --- |
| 风速，kt | 2.7143 / 2.8571 | 3.1848 / 3.2071 | 4 / 2 / 1 | 2，PHLI |
| 气温，°F | 1.4000 / 1.4000 | 1.7321 / 1.9494 | 1 / 1 / 3 | 2，PHMK |
| 排名相反，模拟 kt | 2.0000 / 2.6667 | 3.4641 / 2.7080 | 1 / 1 / 1 | 2，B |
| 无争议，模拟 kt | 0.6667 / 3.3333 | 0.8165 / 3.5590 | 3 / 0 / 0 | 无 |

风速第 4 行 PHNL 观测 10 kt，候选 16 kt，基线 13 kt，足以反驳“每站都改善”。第 2 行 PHLI 则是首个删去后改变全样本排名的站点。两个位置回答不同的问题。气温原本 MAE 持平，删去第 2 行后候选领先，删去第 5 行后基线领先。匿名反转组的实际提示要求同时保留两种排名。

## 复核与限度

在仓库根目录运行以下命令。Bun 1.5.0 下 5 项通过，0 项失败。每个可算输入都打印完整输入摘要、字节、入包编号、反例别名、误差和删一计数。

```powershell
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file test --max-concurrency=1 ./scripts/quality-gate/research/studyComponents.test.ts
```

[验收脚本](../../scripts/quality-gate/research/studyComponents.ts)直接调用当前版本的组件。计算编号和回读元数据由内存夹具生成，未走完整会话授权和消息回放。页面按 `JSON.stringify` 后的 UTF-8 字节统计，复核包只计 `request.content`，复核提示只计原始 `note` 字符串。三者处在不同环节，不能相加推算整轮成本。实际产品在计算时就会生成这段提示，四档只用于隔离各组件的贡献。

样例和标注均已公开给测试，无法据此判断模型能否自行找到反例、采用建议或给出正确结论。这个组件试验未比较历史进程、真实模型质量和费用，不能单独据此改变默认策略。

## 同题运行两个版本的 CLI

为检查局部缩短会不会在完整流程里被抵消，在 Linux 用 Bun 1.4.4 对两份归档的真实 CLI 各运行一次。使用[相同问题](../../scripts/quality-gate/research/desktopCalculation.ts)和[计算夹具](../../scripts/quality-gate/mock-llm/studyFeasibility.ts)。运行前先核对两个提交间的夹具、问题组装、依赖与启动配置共七个文件没有差异。每个进程使用隔离目录和回环应答。录入的两个共同样本都是验收用的合成数据，不放入实机演示。

| 提交 | 主请求 | 工具调用 | 各次请求正文的 UTF-8 字节数 | 总字节 | 单次进程耗时 |
| --- | ---: | ---: | --- | ---: | ---: |
| [v1.04 · c77cd7bc](https://github.com/tripodxu/cloudspire/tree/c77cd7bcc775df1f257cac29830aedaf2a8db2be) | 7 | 5 | 27,739 / 27,363 / 55,518 / 56,222 / 53,904 / 55,856 / 25,679 | 302,281 | 1,236 ms |
| [v1.05 · 0157ce08](https://github.com/tripodxu/cloudspire/tree/0157ce081f82b3d51083d12b7bebde0219383182) | 7 | 5 | 27,353 / 26,977 / 50,993 / 51,697 / 49,379 / 51,519 / 26,119 | 284,037 | 1,173 ms |

两个版本都拦截了一次过早交付，按共同样本算得 MAE 为 2，保留推广到其他站点所需证据不足的判断。逐字检查最终消息与流式文本，均只交付一次。总量少 18,244 字节（6.04%），最后一次请求反而多 440 字节。计数使用每个已解析请求正文的 `JSON.stringify`，不含传输头、输出、压缩或缓存费用。耗时包含隔离进程启动。一次固定顺序回放无法判断时延、在线 token 节约或科研质量是否提高。

[交付目录](25o-delivery.md)供复算的 `verification/compare-revisions.ts` 固定两个提交。需本机有这两个 Git 对象和仓库依赖，建议使用 Linux 在项目根目录运行。报告归档中的 `logs/pair-ax.log` 保留上述原始计数。运行时不读取用户配置，不调用真实模型。

```bash
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file artifacts/windows-1.05-0157ce0/verification/compare-revisions.ts
```
