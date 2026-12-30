# 07 复验入口与结果

后续主线增加了 [Linux 连续科研会话与静置观测](../16-endurance.md)。使用 `bun --no-env-file scripts/quality-gate/research/run.ts --smoke soak` 检查接线，正式 120 轮加 10 分钟静置须显式运行 `--full soak`。

本页保留 07 当时使用的环境和结果。后续 Windows 打包、两种 Bun 版本及完整验证见 [09 验收报告](09-windows-verification.md)。

在仓库根目录使用本机已有 Bun、Node、Git、tar 和冻结锁依赖。实测环境为 Windows x64、Bun 1.5.0 和 Node 22.21.0，仓库指定的 Bun 1.4.3 本机不可用，未用联网安装代替。所有模型、GitHub 和其他提供方均使用合成夹具或回环端点。未使用真实账户、通知、付费额度或真实用户目录。

## 可重复的短检查

[run.ts](../../../scripts/quality-gate/research/run.ts) 不带参数只显示帮助。每条命令在独立临时 HOME 中运行，沿用仓库测试环境与清理函数。新建 `artifacts/research-check-*/results.json`，分别记录 `complete` 和 `passed`。完成全部子任务不等于每项通过。直接运行测量脚本应分配新的证据目录，避免复用同名文件。已验证 CLI 拒绝旧报告路径，保留原内容。

```powershell
$run = 'scripts/quality-gate/research/run.ts'
bun --no-env-file $run --list
bun --no-env-file $run --smoke matrix
bun --no-env-file $run --smoke admission
bun --no-env-file $run --smoke sources
bun --no-env-file $run --smoke tools
bun --no-env-file $run --smoke insights
bun --no-env-file $run --smoke cli
bun --no-env-file $run --smoke server
bun --no-env-file $run --smoke server-tool
bun --no-env-file $run --smoke server-retry
bun --no-env-file $run exec bun --no-env-file test --max-concurrency=1 ./scripts/quality-gate/research/cliRuntime.test.ts ./scripts/quality-gate/research/cliReport.test.ts ./scripts/quality-gate/research/meter.test.ts ./scripts/quality-gate/research/inventory.test.ts ./scripts/quality-gate/research/run.test.ts
```

每次挑一条。默认 CLI 短测是 500 流式重试。其余 CLI 场景用 `bun --no-env-file $run exec bun --no-env-file scripts/quality-gate/research/cli.ts --smoke ordinary`，最后一个参数可改为 `temporary`、`bare`、`tool`、`fallback`。入口和[采样口径](07-cli-benchmark.md)已固定。早期日志所说的 `artifacts/07/run.ts` 是本次生成的临时包装器，现用 `bun --no-env-file $run exec` 替换整个原包装命令前缀。桌面命令在 `exec` 后加 `--desktop`，其余 `bun` 或 `node` 参数照旧。`artifacts/07/perf.py` 仅用于读取来源并筛选补丁，不是运行依赖。

## 对照清单与验收口径

合入前在独立 07 使用 `bun --no-env-file $run exec bun --no-env-file scripts/quality-gate/research/inventory.ts --sources`，检查候选及七个来源树的工作区状态与原始 SHA-256。清理后用下列命令校验 Git 对象，忽略与本次提交无关的本地改动。HEAD 已前进时，给 `--committed` 追加 40 位集成提交 ID，读取该提交自带的清单。自引用的清单文件仅检查存在性及状态，不能在自身中证明自己的哈希。

```powershell
$run = 'scripts/quality-gate/research/run.ts'
bun --no-env-file $run exec bun --no-env-file scripts/quality-gate/research/inventory.ts --committed
$paths = (Import-Csv -Delimiter "`t" -Encoding UTF8 plans/research-agent/handoff/07-files.tsv).path -join ','
bun --no-env-file $run exec bun --no-env-file scripts/pr/impact-report.ts --files $paths
```

`--files` 仅固定影响分析的路径集合。`--smoke impact` 使用仓库的 `check:impact`，会同时读取当前改动。主目录已有开发者改动时，请从精确提交的干净副本重做整体验收，保留原目录。脚本把 `PR_BASE_REF` 固定到 `137d22aef81f8be1f52b02f00799e8a86703d6c6`，需要本地已有该对象。基准端以 `git archive` 导出到临时目录，双方解析当前检出的同一份锁定依赖。候选端使用当前文件，不依赖 01～07 兄弟工作树。

## 合入后的本地复核与 CLI 批准

2026-12-27 16:38 UTC，项目方在本次会话明确批准这次 CLI 核心改动。范围限于基线 `137d22a` 至功能提交 `9b2cf469d3e57c0a142b493325f2b3874323d63d` 的研究集成、会话控制、工具分发及选定性能改动。没有批准缺少测试、变更覆盖率基线或跳过其他门禁。保留最初无标签的结果，便于复核。

| 取证点 | 输入 | 结果 |
| --- | --- | --- |
| 07 合入前 | 无标签，`check:impact` | `Blocked: yes`，唯一原因是 CLI 核心变动需要批准 |
| 合入后本地复核 | 本次 444 个路径，显式 `--labels allow-cli-core-change` | `Blocked: no`，退出 0，12 个检查保持不变 |

两次覆盖 cli-core、desktop、docs、server，图中另有 3244 个文件依赖改动路径。标签参数只用于本次本地影响分析。未更改策略、全局设置或 GitHub 标签，未创建 PR。远程 PR 仍按仓库的提交者身份、标签和 CI 决定。后续无标签运行仍会按原规则报告。

```powershell
$run = 'scripts/quality-gate/research/run.ts'
$paths = (Import-Csv -Delimiter "`t" -Encoding UTF8 plans/research-agent/handoff/07-files.tsv).path -join ','
bun --no-env-file $run exec bun --no-env-file scripts/pr/impact-report.ts --files $paths --labels allow-cli-core-change
```

功能提交快进合入本地 `main` 后，按冻结锁离线补齐依赖，核验 XML、PDF、Zod 和桌面依赖从主目录解析。`inventory.ts --committed` 报 444 个路径、0 项差异。独立比对全部文件与 07 磁盘快照，314 个文件仅有换行差别。主目录 27 项已有改动的状态和内容摘要均保持原样。性能树 273 项亦保持原样。

在该主目录逐项复跑 `matrix` 7 项、`admission` 1 项、`tools` 7 项、`sources` 6 项，合计 21 项通过。桌面脚本 `--self-test` 通过，版本定向 2 项通过、15 项未选。下文与各分报告中的 07 阶段结果不重复计入这组主目录数据。本次后续记录只更新两份说明及其清单，无执行代码变化。

## 本次实际结果

下列是各阶段的通过组，前后有重叠。用例数、断言数、请求数分别统计，不把不同阶段加成总通过数。原始日志为本机临时产物。

| 范围 | 07 观察 | 证据限度 |
| --- | --- | --- |
| 01 契约与入口调度 | 20 项，215 断言。最终报告和调度脚本组 13 项，96 断言 | 包括缺字段、错误版本、跨范围拒绝、证据目录防覆盖及长测须显式选择。复现旧 CLI 向已存在的目标报告仍返回 0。修复后拒绝覆盖，独立新目录的重试短测通过，2 对 2 个请求。 |
| 选择和普通记忆 | `matrix` 7 项，574 断言。[32 行](07-matrix.tsv)均通过。`admission` 在新 SDK 进程中通过，`tools` 7 项，162 断言 | 使用真实路由和临时会话。组合顺序按格雷码每次切一项，mask 低到高依次代表记忆、洞察、文献、GitHub、科研创新。前 16 行普通记忆不发控制调用。后 16 行没有在线 CLI，pending 为真。另用 SDK 输入流验证全部普通组合不载入控制器及引擎，并用增强选择做阳性对照。未跑 32 轮模型对话。 |
| 02、03 | [同区短测](07-context.md)首轮 236 项，3405 断言。洞察撤权与游标更新 20 项，366 断言。`mock-research-context` 通过，36.384 秒 | 单请求取消、真撤权、下一轮、失败重试、重启等走不同用例。压力短样本 2 批 5 次主请求，0 次原生压缩。[洞察脚本](07-insights-benchmark.md)只跑小样本。 |
| 04 文献 | 5 文件 51 项，943 断言。握手补测所在组 47 项，1225 断言。`mock-paper-library` 末次通过，10.986 秒 | 先复现未握手访问 200，再验证为 403。另有存储 16 项，327 断言。已有表但版本 0 的库不再被接管，拒绝后逐字节相同。 |
| 05 GitHub | 15 文件 112 项，2151 断言。`mock-github-review` 首次通过，13.326 秒，末次通过，11.052 秒 | 覆盖代理、准入、预算、调度和审批。另测同步、错误和存储 43 项，274 断言，明确 304 首屏不取正文。协议回退、凭据切换均在本地夹具内。 |
| 04、05、06 交叉 | [A～H 分组](07-sources.md)中 A 有 6 项，138 断言。C 有 19 项，1600 断言。04 与 05 的数据形状复核 72 项，1260 断言 | 真实临时 PDF、回环仓库、同项目异范围、权限变更、崩溃回执、无 usage、重复结算和三类协议。30 题为固定输入的自动断言，没有独立人工评分。 |
| 性能筛选 | [CLI](07-perf-cli.md) 88 项，267 断言。[历史](07-perf-history.md) 33 项，170 断言。[桌面](07-perf-desktop.md) 213 项。流和重放 108 项，374 断言。冷加载相关 5 项，16 断言 | 均为定向回归。冷加载组有 137 项未选。端到端热性能仍待测。 |
| 桌面 | [第一阶段](07-desktop.md)按文件去重 30 个文件 456 项。后续弹窗组 36 项，文献与范围组 71 项，版本 2 项 | 曾有一条双来源测试找不到空库提示，独立复验该项通过。最终[手动桌面预览](07-ui-smoke.md)用临时宿主、真实 React、本地服务和模拟上游。通用 Write 只批准一次，验证了临时文件。上传选择器未完成，改用项目路径导入。 |
| 回环 Agent | `check:agent-flow` 优化后再跑 9/9，5.527 秒 | 包含工具失败、连接恢复、权限回放和中断。未跑整套 agent-e2e。 |
| 普通关闭态 | [9 对冷轮](07-baseline.md)，两侧各 14 个请求，[逐项摘要](07-requests.tsv)相同 | 配置读取次数未变，探针没有观察到新增研究状态、模型请求或非回环 fetch。Read 文件字节差和监测边界见原表。没有热样本。 |

### 针对性复验命令

下面按模块列出主要等效命令。来源交接的历史基准结果没有计入本表。专属模拟每次只选一个，`mock-research-context`、`mock-paper-library` 和 `mock-github-review` 分别使用同一入口。

```powershell
$run = 'scripts/quality-gate/research/run.ts'
bun --no-env-file $run exec bun --no-env-file test --max-concurrency=1 ./src/shared/research.test.ts ./src/services/research/evidence.test.ts ./src/services/research/run.test.ts ./scripts/quality-gate/research/run.test.ts
bun --no-env-file $run exec bun --no-env-file test --max-concurrency=1 ./src/tools/ResearchLibraryTool/registration.test.ts ./src/tools/ResearchLibraryTool/ResearchLibraryTool.test.ts ./src/server/api/research/papers.test.ts ./src/server/services/research/library/source.test.ts ./src/server/services/research/library/storage.test.ts
bun --no-env-file $run exec bun --no-env-file test --max-concurrency=1 ./src/server/services/research/github/ ./src/server/api/research/github.test.ts ./src/tools/GitHubIntelligenceTool/dispatch.test.ts ./src/tools/GitHubIntelligenceTool/GitHubIntelligenceTool.test.ts ./src/server/proxy/handler.github.test.ts ./src/server/services/cronScheduler.github.test.ts
bun --no-env-file $run exec bun --no-env-file test --max-concurrency=1 ./src/server/services/research/github/store.test.ts ./src/server/api/research/github.test.ts ./src/server/services/research/library/library.test.ts
bun --no-env-file $run exec bun --no-env-file test --max-concurrency=1 ./src/server/ws/resumableStreams.test.ts ./src/server/proxy/protocolTrace.test.ts ./src/server/proxy/streaming/openaiResponsesContract.test.ts ./src/server/proxy/streaming/openaiChatStreamToAnthropic.test.ts
bun --no-env-file $run exec bun --no-env-file test --max-concurrency=1 ./src/server/__tests__/researchStartup.test.ts ./src/server/__tests__/conversations.test.ts -t 'standalone configuration|idle server|retained SDK|raw frame sizes|recent SDK diagnostics'
bun --no-env-file $run exec bun --no-env-file run scripts/quality-gate/mock-llm/index.ts --only mock-github-review
bun --no-env-file $run exec bun --no-env-file run check:agent-flow
bun --no-env-file $run --smoke impact
```

### 未通过、未运行与历史情况

- **影响分析未豁免任何测试。** CLI 核心改动获批后的本地报告已解除该项阻塞，仓库完整门禁仍未运行。
- **局部静态检查。** 以桌面 TypeScript API 读取各自 tsconfig 的定向诊断，桌面 147 文件为 0。根侧 225 文件仍有 13 个诊断。与基线核对，分布在相同的 5 个文件、位置对应的代码和诊断类型上。`local-index-activity-parity.test.ts` 2 个，`conversationService.ts` 4 个，`localIndex/activityIndex.ts` 1 个，`sessionService.ts` 5 个，`tokenEstimation.ts` 1 个。未做全仓类型通过声明。基线比对仅针对对应诊断点，不要求报文逐字相同。
- **历史失败仍保留。** 05 单树的通用桌面冒烟曾失败，policy 和 chat-contract 没有整套通过，native 中止。05 的持久化和提供方检查早于其最后修改。07 通用权限手测与专用模拟不能替代这些检查。05 关闭态四组热 p95 都超标，retry 未完成。02 原生十压后自动找回 27/30，低于 95% 目标。
- **本次未运行。** 最终影响清单中的 policy、desktop、mobile、server、provider-contract、chat-contract、agent-e2e、native、persistence-upgrade、docs、coverage 完整任务均按用户要求留待后续。另未运行完整 verify、通用 desktop-ui-smoke、五语全主题浏览器矩阵、Windows 编译或打包、真实账号和模型、原生通知、真实双窗口与整机回退。未验证项不能视作通过。

## 长测和完整门禁，仅提供脚本

以下各行均需单独显式选择，本次没有执行。不要直接批量粘贴。完整 UI 组需已有本地浏览器、桌面依赖与 agent-browser，洞察浏览器组需可用的 Chromium 系浏览器。`native`、`verify` 等完整仓库任务可能启动编译，若继续限制构建，不运行这些任务。

| 从仓库根运行的命令 | 样本与通过条件 |
| --- | --- |
| `bun --no-env-file scripts/quality-gate/research/run.ts --full baseline` | [CLI 与 Server](07-baseline.md)逐场景单冷轮、10 次预热、50 对交替热轮。首请求、首字、整轮分别按最近秩比较 p95，容差 `max(2 ms, 基线 p95 × 3%)`。保留失败、重试和全部慢样本。请求字段、额外调用和关闭态探针另判。 |
| `bun --no-env-file scripts/quality-gate/research/run.ts --full context` | 本地历史检索和工具输出，另做[原生压缩](07-context.md)每组 240 批、十次压缩。30 个精确值至少命中 29 个，阶段约束 6/6，自动与追加工具分开。 |
| `bun --no-env-file scripts/quality-gate/research/run.ts --full insights` | [洞察](07-insights-benchmark.md)百会话万轮，摘要热 p95 ≤150 ms，面板展示 ≤500 ms，验证分页、主子去重和缺测。 |
| `bun --no-env-file scripts/quality-gate/research/run.ts --full papers` | [文献](07-source-benchmarks.md)三档 PDF、投影开关、1000 条题录回读。Recall@10 ≥90%，热检索 p95 ≤200 ms、100/100 个定位金样。 |
| `bun --no-env-file scripts/quality-gate/research/run.ts --full github` | 万事件、限流、断点、乱序、重复、ACK 和 50 轮热 304。无重复写入或读取 304 正文。 |
| `bun --no-env-file scripts/quality-gate/research/run.ts --full brainstorm` | 三种策略、30 题、100 个锚点、反证和预算。固定断言之外的支持度 ≥95% 需另取脱敏材料独立盲评。 |
| `bun --no-env-file scripts/quality-gate/research/run.ts --full mock` | 顺序执行三个专属模拟。单项已分别跑过，未启动整组。 |
| `bun --no-env-file scripts/quality-gate/research/run.ts --full ui` | 通用写入权限与双来源完整自动化。单独预览用 `bun --no-env-file scripts/quality-gate/research/desktop.ts --preview`，按[操作说明](07-ui-smoke.md)手动验证。 |
| `bun --no-env-file scripts/quality-gate/research/run.ts --full appearance` | 5 种语言 × 2 种主题 × 2 种视口，外加键盘与焦点检查。 |
| `bun --no-env-file scripts/quality-gate/research/run.ts --full persistence-upgrade` | 仓库旧状态夹具整套检查，另查 [04～06 存储和备份](07-data.md)。 |
| `bun --no-env-file scripts/quality-gate/research/run.ts --full verify` | 完整仓库验证，先确认允许长任务和原生编译。其余单项把 `verify` 换为 `--list` 中的对应任务名，例如 `policy`、`provider-contract`、`chat-contract` 或 `desktop-ui-smoke`。 |

测量脚本会保留原始数值或分组日志。先检查子项是否全部完成、是否有跳过、断言是否满足，再读耗时分位、RSS、CPU、磁盘与请求统计。模拟器 usage、序列化码元估计和真实账单互不替代。冷轮和合成微基准不能给出热态通过结论。
