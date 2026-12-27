# 07 上下文与会话洞察联调

2026-12-27，`research-07-integration`，基线 `137d22aef81f8be1f52b02f00799e8a86703d6c6`，Bun 1.5.0。上下文单次取消和跨模块撤权回归已通过。**本树未做十次原生压缩的长测，无法确认自动召回达到 95%**。下列数据区分 07 本次实测与来源树旧记录。

## 使用和退出

- 在已保存、允许持久化的本地普通会话中，读取统一的 `GET /api/research/selection/:sessionId`。默认沿用原记忆配置，关闭自动记忆、bare、lean 等不支持的会话不因勾选其他能力而获得授权。仅操作洞察时不发上下文控制命令。
- 启用或退出只改一项。向同一地址 PATCH 时发送 `{module,value,requestId,expectedRevision}`，这里使用全局 `revision`。洞察使用 `insights=true|false`，上下文使用 `memory=billion-context|standard`。在会话尚未通过 SDK 握手时，`pending=true`，状态读取为 503。关闭后，统一入口拒绝未授权的模块请求，HTTP 403。修订冲突 HTTP 409 后先刷新选择。
- 洞察的 `events` 和 `stats` 使用 `moduleRevisions.insights`。开启记忆及授权不会刷新洞察游标。用户另行授予下一轮读取许可时，POST `/api/research/context/:sessionId/authorize` 使用 `moduleRevisions.memory` 与新请求 ID。授权响应返回记忆模块自身的修订。准备再改选择时先读全局快照。下一次用户消息同步领取，队列中放弃、斜杠命令或过期不顺延。许可最长 300 秒，换模型、换项目、换进程或撤销时失效。
- 上下文管理使用 `state` 的账本修订，预览、读取预览明细、应用、恢复依次操作。不可将授权版本当作账本修订。关闭单次读取只结束该请求，切回普通记忆会撤回这一代的未完成读取和授权。最后一个本地连接断开后，旧记忆授权和洞察分页不再可用。重新选择也不能续用旧游标。已保存引用依赖原件、可见链与项目复验，重启后需要重新选择和授权。

## 修复及边界

| 位置 | 07 处理 |
| --- | --- |
| `src/server/services/research/context/host.ts`、`host.test.ts` | 原 `dispatch` 将调用方的 AbortSignal 和会话失效合并判断，取消一次 GET 同时撤销活动会话。现先独立判断当前进程、权限和代际。请求中止保留仍有效的会话，撤权仍使并发读取中止。异步查作用域和握手后复核原会话与代际，旧读取不能进入新一代。补充 `revokeAll`。 |
| `src/server/services/research/context/desktop.ts`、`src/server/api/research/context.ts` | 将宿主单例置于服务层，按需加载。生产选择由统一路由处理，旧模块分支只供独立测试调用。未开启时不创建控制包。 |
| `src/server/services/research/insights/access.ts`、`src/server/api/research/insights.ts` 和 `insights.test.ts` | 删除并行选择入口，使用本地渲染器检查和洞察独立修订。撤权主动中止读取并清空服务端续页表。 |
| `src/server/api/research/contextInsights.test.ts` | 真实回环 HTTP、统一路由、SDK 控制器、合成 JSONL 和账本，替换进程间传输以精确控制取消与迟到响应。36 轮分为 32 和 4 组，覆盖用量、翻页、预览、未读禁止应用、重放、并发恢复一成功一 409、重绕至两组、原日志不改写、权限互不影响及断开重连。 |
| `src/services/research/context/admission.test.ts` | 独立 Bun 子进程检查真实 headless SDK 模块缓存。缺字段、错误版本和 16 个普通组合都未加载 `control.ts` 或 `engine.ts`，最后启用增强的正例确实加载两者。已有 `control.test.ts` 逐一核验全部 32 个组合下的控制器状态与回执。 |
| `scripts/quality-gate/mock-llm/researchContext.ts` | 使用统一选择与记忆修订，补本地来源，复用合成 provider 注册。双 Shell 环境优先由 PowerShell 读取合成日志，不改生产工具池。 |
| `scripts/quality-gate/mock-llm/server.ts`、`researchContextPressure.ts`、`researchContextPressure.test.ts` | 可选 token 估计器覆盖流式、非流式和计数请求。默认仍固定输入 12、输出 8。独立脚本不纳入默认门禁。 |

## 07 本树证据

下表实测使用 07 临时入口，复验时从仓库根目录在后缀前加上 `bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file`。该工作树本地包装器用 `scripts/pr/test-environment.ts` 创建和清理临时 HOME、配置、缓存及凭据环境，未把生成物加入代码。Server 与 CLI 模拟复用 `scripts/quality-gate/sandbox.ts`、临时项目和合成回环提供方。下表中的后续复测和子集有重叠，不相加。

| 实际命令后缀 | 结果 |
| --- | --- |
| `test --max-concurrency=1 ./src/server/services/research/context/host.test.ts -t 'cancelling a single\|a stale context read'` | 修复前 3 项失败。取消状态与预览请求均令并发读取返回 503，另一项旧读向新选择多发一条 state。 |
| `test --max-concurrency=1 ./src/server/services/research/context/host.test.ts` | 修复后 32 项、477 断言通过。 |
| `test --max-concurrency=1 ./src/server/services/research/context/ ./src/services/research/context/ ./src/tools/ResearchContextTool/ ./src/server/services/research/insights/ ./src/server/api/research/context.test.ts ./src/server/api/research/contextInsights.test.ts ./src/server/api/research/insights.test.ts` | 当时 16 文件、236 项、3405 断言通过，Bun 9.35 秒。包含本地十次预览与应用，32k、128k、200k 轮换，第五次重开，六类固定阶段每次均能回读，模型调用为零。 |
| `test --max-concurrency=1 ./src/services/research/context/admission.test.ts` | 后加的隔离进程加载检查 1 项通过，2.38 秒。 |
| `test --max-concurrency=1 ./src/server/api/research/contextInsights.test.ts ./src/server/api/research/insights.test.ts` | 最终增加断开和旧游标验证后 20 项、366 断言通过，4.08 秒。初测统一入口的关闭态 403 与旧分支预期 503 不同，已对齐。100 会话 × 100 条已计量请求的合成统计样本另有 100 条缺少 usage，合计 260000 token，保留不完整标记。 |
| `run scripts/quality-gate/mock-llm/index.ts --only mock-research-context` | 实际 Server、CLI、WebSocket、控制回执和模拟上游通过。首轮 Git Bash 子进程退出 66，12.480 秒。改为优先使用可用的 PowerShell 后通过，外层 36.384 秒。验证冷会话、权限拒绝和同意、普通 404 兼容回退、增强 404/500 各只发一次、工具外置结果、重启、媒体 10 图、切模型。流中撤权上游报告 cancelled，该次约 18.2 ms，不能外推为分位。 |
| `test --max-concurrency=1 ./scripts/quality-gate/mock-llm/researchContextPressure.test.ts` | 2 项、15 断言通过。核对两类 token 口径、模拟摘要丢失、自动查询与额外工具续答的区别。 |
| `scripts/quality-gate/mock-llm/researchContextPressure.ts --smoke tool` | 7.51 秒，仅 2 批、5 主请求、2 次 search 续答、2 辅助、0 原生压缩。唯一读数在首请求即已可见，6/6 阶段也在原窗口。累计估计输入 324291、输出 12683，其中额外续答 101957 和 20；两次工具请求到续答间隔合计约 138.1 ms。仅证实脚本接通。 |

## 原生压缩长样本

依照用户要求，**未运行**以下长测。脚本自身隔离临时环境，只使用回环模拟上游。在 07 根运行时，省略模式会依次跑 `ordinary`、`selected`、`auto`、`tool` 四组。末尾可加任一模式名单独跑一组。显式指定 `--smoke tool` 则只做短接线检查。

```powershell
bun --no-env-file scripts/quality-gate/mock-llm/researchContextPressure.ts --full
```

- 每组 240 批、30 次读数查询、1 次末尾任务查询，加首轮共 272 个主请求。第 2 批埋入正确值，摘要刻意不保留读数和初始阶段。记录原生压缩实际批次并核对共 10 次。普通组、仅选择未授权组作为对照。授权自动组不要求工具，额外精读组每次另要求 search 并核对 31 个工具回执。
- 分列首请求命中、工具续答新增命中、各次查询及末次任务六项，目标为精确值可见率至少 95%（30 次至少 29 次）、阶段 6/6。脚本遇授权失败不重放，报告实际到达数与固定分母，缺样或阈值失败退出非零。精确值在请求内可见不等于真实模型答对，也不能替代独立的检索 Recall@5。
- `artifacts/context-pressure-*/` 下有各模式 `observations.json`、`summary.json` 和对照 `comparison.json`。输入为请求 JSON、输出为回复内容 JSON，UTF-16 长度除四向上取整。主请求、工具续答、压缩和辅助分别计入，记录输出预留、授权耗时、整轮分位、额外工具请求至续答间隔、不同组累计耗时与 token 差。公共前缀仅比较连续主请求及工具续答的工具、系统、消息 JSON 的 UTF-8 字节。RSS 只采样夹具进程。没有实付金额或真实供应商缓存命中数据。
- [02 来源交接](02-context.md)的 `deep-c2` 原来为自动 27/30（90%），末次 6/6，111.98 秒，估计输入 28520406、输出 1507970。`deep-b2` 在最后一轮授权发生 503，只有 25/29 和 25 次工具续答，未达到末次任务查询。更早一次额外精读 30/30 消耗 31 次续答。上述旧结果与本树短测分开，不能将历史精读命中归入自动召回，也没有据此推断 503 已解决。
- 此页只报告所列短测。跳过完整长样本、长时间性能门禁和 Windows 构建。未调用真实模型、真实通知或公网。

### 怎么复核 27/30

`src/services/research/context/__tests__/context.bench.ts` 使用本地合成会话，每种历史规模与窗口组合都查 100 个事实。至少 100 轮时固定六个阶段，执行十次预览和应用，第五次重开账本。它可报告 Recall@5、无答案误命中、配对、投影前后估算、耗时与磁盘，无法测到真实 CLI 发包或原生压缩后模型可见的内容。上述 27/30 要用另一个入口 `scripts/quality-gate/mock-llm/researchContextPressure.ts --full`。若设置了 `CLOUDSPIRE_RESEARCH_EVIDENCE`，证据位于该目录新建的 `context-pressure-*` 子目录。路径必须为本树 `artifacts` 下的绝对目录。

| 核对项 | 查看字段与解释 |
| --- | --- |
| 自动读取 | 先看 `auto/summary.json` 的 `firstHits`、`expected`、`inPromptHits` 与 `checks`。30 次中每个首请求带原值算一次，含仍在物理窗口的原值。末条消息出现原值且请求带历史注入的次数另列。用 `ordinary`、`selected` 对照窗口里本来就存在的内容。 |
| 工具额外读取 | `tool` 对 30 个探针和最后任务各请求一次 search。工具返回须与该次 ID 配对，未报错，包含带有效摘要句柄的证据。仅当首请求无原值且该条回执的 `quote` 带原值时，`recoveredOnContinuation` 才加一。单有 `sameAs`、其他历史里有原值或普通文本出现 handle 均不算恢复。`wireHits` 保留来源中任一请求可见的宽口径。`hits` 使用更严格的首包加有效恢复。 |
| 末次约束 | `missionFirst`、`missionContinuation` 与 `missionFromTool` 分列六个字段在首包、续答及工具新增证据中的情况。要求同一包出现全部六项，不能把分散的几次请求相加。只有最后任务另作这一核对。 |
| 成本 | `comparison.json` 各行的 `deltas` 是当前模式减去 `vs` 模式。用 `auto` 减 `selected` 观察单轮授权与自动补充，用 `tool` 减 `auto` 观察额外读取。查看总调用、输入、输出、墙钟及 `byPhase` 分项。另查 `compactionCosts` 中压缩输入、摘要输出与同轮下一主请求的输入。`queryWithAuthorizationMs` 含授权，本地 `authorizationMs` 和发起搜索到续答的 `searchRoundTripMs` 是重叠分项，不累计相加。仅有一次顺序比较，不支持稳定耗时结论。 |
| 失败 | `complete` 只说明样本完整。历史 27/30 是完整但质量不达标的例子。`visibilityPassed` 只为完整模式的自动、工具两组作判断。授权 503、缺样、十压不足、回执不配对等都返回非零，已到达数字与缺失批次仍单列。缺样组不参与增量比较。模拟上游按摘要提示、工具数和工具回执识别阶段，工具池大小或摘要协议变化时应先检查分组。 |

07 后续只运行一条隔离命令 `bun --no-env-file artifacts/07/run.ts bun --no-env-file test --max-concurrency=1 ./scripts/quality-gate/mock-llm/researchContextPressure.test.ts ./scripts/quality-gate/research/cliReport.test.ts`，合计 7 项、48 断言通过，Bun 用时 118 ms。预制记录覆盖自动 27/30、工具包可见 30/30 但只新增两条有效证据、末次授权 503 缺样等边界。**这些是报表计算用的合成输入，07 未实际跑 240 批，也未以新版脚本重做两批真链路。**
