# 验收标准与 01 验证记录

**先验收普通路径，再验收用户选择的增强路径。** 本文第 1～3 节为 02～07 的目标与复现方法，第 4～6 节为 01 的可核验证据。未运行的指标不计入通过数。当前没有可以打开的研究产品开关，五个业务模块的质量、模型成本、桌面性能和节省比例仍待各对话实测。

## 1. 可比实验

- 对照组为同一提交 `137d22aef81f8be1f52b02f00799e8a86703d6c6`，实验组为对应模块的关闭、单开、组合和运行中撤销。使用相同 OS、Bun、CPU/内存、窗口、项目、模拟模型脚本、时钟、seed、授权与限额。记录构建方式、前端版本、配置摘要和数据规模。真实用户 HOME 和网络令牌不得进入测试。
- 先跑一次冷启动，热态预热 10 次，每个组合至少 50 次，交替运行基线和实验，汇报中位数、p95、最大值和样本量，注明单位。吞吐、整轮延迟、TTFT、索引可用等待时间和批次均摊成本分开。性能阈值是首轮工程目标，超出就报告输入规模、瓶颈和回退路径，不能改测试把失败变绿。
- 使用现有真实 CLI/Server 和本地模拟上游捕获**最后发送**的 system、messages、tools、缓存断点与请求数。固定时间或只消除先列明的临时 ID，不随意清洗差异。主轮、压缩、标题、辅助查询、重试、嵌入和子 Agent 分列。按 provider 实报和本地估算分别计数。无缓存实报时仅比较可复用前缀字节，禁止推断真实命中率或费用。
- 恢复用同一份初始夹具复制到不同临时目录。断言可见消息、parent 链、调用/结果配对、用户原文、权限、摘要来源与预算一致。统计 CPU 时间、峰值 RSS、私有磁盘增量、索引大小和增量读写量。浏览器与桌面走仓库指定的真实 UI 冒烟，不只渲染组件快照。

## 2. 跨模块硬性条件

| 路径 | 最小样本与验收目标 |
| --- | --- |
| 默认与兼容 | 缺字段、旧版本、损坏、未来版本、普通记忆本身已关、bare、临时会话、聊天、编程、图片、工具、恢复、重试。对照的 system / tools / 消息、启用工具集合和缓存断点相同。研究新增提示字节、模型调用、token、外部请求、后台任务、索引和用户文件写入均为 0。关闭态热路径 p95 回归不超过 `max(2 ms, 基线的 3%)` |
| 开关与冲突 | 5 项共 32 种组合、每项开→关→再开、重连、在途撤权和项目切换。16 种普通记忆组合均不能加载增强引擎或读其来源。只选 M2 不调用 M1，不因 M3、M4、M5 开启而改普通聊天。不可用状态有明确原因和退出动作 |
| 证据与授权 | 每类至少 100 个可核验片段，另有跨项目、同名旧版、切换账号、删除、截断、代理对、过期、错页、混合授权、未授权工具与无引用反例。有效夹具精确回读 100%，无权正文泄漏 0，旧引用误判有效 0。事实须有能打开的原件，未验证推断有显式标签 |
| 模型与资源 | 0 限额派发 0 次。超过次数、输入输出预留或上下文任一上限不得启动下一步。重试、流失败、并发、取消、超额、无 usage 与恢复各覆盖。未知用量全额占用，结算只一次。无隐式联网、模型回退或私有材料上传 |
| 迁移和恢复 | 空库、旧夹具、未知字段、未来版本、两次迁移、损坏索引、断电中止、磁盘满、删除中崩溃及重建。规范数据丢失、原文被摘要覆盖、已删内容复现均为 0。未授权不得代为修复受保护数据 |

## 3. 模块验收矩阵

| 对话 | 固定数据和操作 | 首轮量化标准 |
| --- | --- | --- |
| 02 长上下文 | 1、3、10、100、1,000、10,000 轮历史。32k/128k/200k 窗口，各埋 100 个事实，含相似干扰、后续更正、10 次压缩、重绕、重启和模型切换。1/10/100 MiB 工具结果，重复读 10 次 | 普通和增强无命中短对话自动注入 0 字节，不固定追加工具说明。有权限事实 Recall@5 ≥95%，必须保留的约束 100%，工具配对破坏 0。热检索 p95 ≤100 ms，超时返回原路径。报告压缩前后 token、全部中间消耗、复读、缓存、峰值和磁盘，禁止承诺倍数 |
| 03 洞察 | 10,000 请求、100 个会话、父子与重试、多时区、乱序、缺 usage。手算金样、打开和滚动、切会话、预览后修改、撤销 | 已报告计数与金样一致率 100%，重复记账 0，未知显示为 0 的次数为 0。摘要热读 p95 ≤150 ms，首屏本地可交互 p95 ≤500 ms，每页 ≤100 事件。过期预览应用成功 0，未开启引擎写入 0，额外模型调用 0 |
| 04 文献 | 至少 100 个合成或开放许可样本，含中文、双栏、重复、预印本、扫描、损坏和缺页。1,000 项书目和 10,000 可搜索单元，100 条标注查询 | 固定 ID 去重误合并 0，页码及摘录金样回读 100%，有文本样本 Recall@10 ≥90%，未解析页假装成功 0，热检索 p95 ≤200 ms。默认外传 0。导出再导入受支持字段一致率 100%，报告解析吞吐和峰值内存 |
| 05 GitHub | 10,000 事件、跨页同时间戳、乱序 20%、重复 10%、304、403、429、GraphQL 部分失败、强推、崩溃重放和两次重启。虚拟时钟覆盖静默和时区 | 模拟源完整区间唯一事件漏记/重复入库 0，缺页水位错误推进 0，304 正文解析和禁发期请求 0。每项变化可定位来源，普通同步额外模型调用 0。测试通知发件箱去重，外部渠道无法确认时标记未确认，不承诺跨服务恰好一次 |
| 06 Brainstorm | 30 个固定研究问题，含已知答案、同源转载、互相冲突、无证据和预算不足。以真实 Workflow VM 和模拟 Agent 跑取消、并发与续跑 | 可核实事实引用覆盖率 100%，抽检引文实际支持率 ≥95%，伪造标识 0，缺证据或平票误报已证实 0。反例保留 100%，强制上限后新派发 0。分列方案差异、可检验性与人工盲评，模拟投票不能证明科研新颖性 |
| 07 集成 | 独立工作树的交付内容、所有开关组合、02→03、04/05→06、断线、降级、权限和旧任务。真实桌面到 API/CLI/工具的用户路径 | 逐项满足硬性条件，五语言完整、无孤立组件。共享注册唯一，无第二套运行器/调度器，变更选中检查和必要 UI 冒烟全部通过才能宣称可发布 |

Recall@k 按有权限、有金样的查询中前 k 条覆盖的目标数除以可见目标数，按查询宏平均。另报无答案误命中和缺失率。引文支持率需要独立阅读原文判定，引用摘要值或票数不能替代。成本比较包含前置说明、工具 schema、检索片段、失败调用及子任务，注明计量范围。

## 4. 01 已完成的定向检查

Windows，Intel i7-12700H，20 个逻辑处理器，16 GB 内存。Bun 1.5.0，Node 22.21.0，TypeScript 5.9.3。另使用仓库指定的 Bun 1.4.3 复核关键用例。验证使用 [测试环境隔离器](../../scripts/pr/test-environment.ts) 和临时文件。没有使用在线模型、用户凭据或真实研究数据。

| 命令或探针 | 观测结果 |
| --- | --- |
| `bun --no-env-file test ./src/shared/research.test.ts ./src/services/research/`，再加 `--coverage --coverage-reporter=text --coverage-reporter=lcov` | 18 通过、0 失败，192 个断言。3 个生产文件各自函数与行覆盖率 100%。不表示分支、产品调用链或全仓门禁通过 |
| `node desktop/node_modules/typescript/bin/tsc --noEmit --strict --target ESNext --module ESNext --moduleResolution bundler --skipLibCheck --typeRoots desktop/node_modules/@types --types node src/shared/research.ts src/services/research/evidence.ts src/services/research/run.ts` | 退出 0。仅三份生产代码的严格检查 |
| `bun --no-env-file test --max-concurrency=1 ./src/services/compact/autoCompact.test.ts ./src/server/services/localIndex/searchContentIndex.test.ts ./src/utils/workflows/meta.test.ts` | 50 通过、0 失败，165 个断言，6.30 s。既有合成搜索基准 1,000 来源、10,000 文档，稀有词一次约 0.4 ms，不外推到新资料库 |
| 本地能力探针，按项目测试配置启用 `TRANSCRIPT_CLASSIFIER` 和 `POWERSHELL_AUTO_MODE`，调用 `enableConfigs` 后读取运行时能力 | `CONTEXT_COLLAPSE/HISTORY_SNIP/CACHED_MICROCOMPACT/REACTIVE_COMPACT` 均 false。时间微压缩关闭，空消息微压缩原样返回。普通自动压缩、auto-memory、Workflow 与 LocalIndex 可用。SessionMemory 及其压缩、相关预取、自动提取、聚合结果替换未启用。Agent/WebSearch/Workflow 可用，独立 CLI 的 ReadSession 未启用。`persistToolResult` 在临时目录回读 4,600 字符，预览 2,000，hasMore 为真。具体边界见 [01](01-architecture.md) |
| [04](04-worktree-ownership.md) 的启动脚本 | PowerShell 语法、已有 01 的目录/基线/共同 Git 目录、忽略路径检查通过。临时目标首次同步 6 份文件、再次无动作和内容冲突拒绝覆盖均通过。本轮没有为后续对话创建工作树，没有创建分支 |

覆盖重点包括全部 32 种选择、非法与继承字段回退、当前运行不可被外部对象改变、跨作用域、复验失败不泄露路径、成对命令形状、模拟跨来源检索和读取、过量页、取消后迟到结果、零额度、共享并发预留、异常计量与重复结算。源文件及测试见 [工作树清单](04-worktree-ownership.md)。未改用户持久化结构，未运行专门的升级检查。无 UI 或正式 Runtime 接入，未进行桌面视觉冒烟和付费模型验证。

## 5. 可复现的公共层微基准

在工作树根目录用 `bun --no-env-file -e` 执行以下完整脚本，使用临时 HOME。100 个内存单元各 4,096 个 UTF-16 码元，摘录 256 个码元。10 批预热后 50 批，按每批耗时除以次数，报告 50 个均摊值的最近秩 p50、p95。Windows 后台另在跑仓库检查，尾部波动明显。JIT 可能优化缺省快照分支，这一行仅用于排查公共方法是否发生意外工作。

| 操作 | 每批次数 | p50（µs/次） | p95（µs/次） |
| --- | ---: | ---: | ---: |
| 缺省快照及普通模式判定 | 10,000 | 0.0093 | 0.0104 |
| 构造并核对引用 | 100 | 2.287 | 21.180 |
| 从内存异步回读并复验 | 100 | 3.883 | 35.569 |

首个引用序列化为 198 字节，模型次数、使用、预留和注入均为 0。没有文件 I/O、PDF 解析、网络、模型推理或桌面渲染，不能据此承诺实际对话时延或长期召回效果。

~~~js
import { resolveResearchSelection, isResearchEnabled } from "./src/shared/research.ts"
import { createEvidenceRef } from "./src/services/research/evidence.ts"
import { createResearchRun } from "./src/services/research/run.ts"

const units = Array.from({ length: 100 }, (_, i) => ({
  scopeId: "bench", kind: "paper", sourceId: "fixture", revision: "v1",
  unitId: "page." + i, text: "原文".repeat(2048),
}))
const signal = new AbortController().signal
const run = createResearchRun({
  scopeId: "bench", signal, selection: { version: 1, papers: true },
  sources: { paper: { readUnit: async key => units[Number(key.unitId.slice(5))] } },
})
const refs = units.map(u => createEvidenceRef(u, 10, 266))
const results = {}
for (const name of ["default", "create", "resolve"]) {
  const times = []
  const count = name === "default" ? 10000 : 100
  for (let batch = -10; batch < 50; batch++) {
    const start = performance.now()
    for (let i = 0; i < count; i++) {
      if (name === "default") {
        if (isResearchEnabled(resolveResearchSelection(undefined), "memory")) throw Error("enabled")
      } else if (name === "create") {
        if (createEvidenceRef(units[i], 10, 266).digest !== refs[i].digest) throw Error("digest")
      } else {
        const got = await run.resolve("papers", refs[i])
        if (got.status !== "verified" || got.quote.length !== 256) throw Error("quote")
      }
    }
    if (batch >= 0) times.push((performance.now() - start) * 1000 / count)
  }
  times.sort((a, b) => a - b)
  results[name] = { count, p50us: times[24], p95us: times[47] }
}
console.log(JSON.stringify({ bun: Bun.version, results, refBytes: Buffer.byteLength(JSON.stringify(refs[0])), usage: run.usage() }))
~~~

### 同一提交的真实请求对照

对 `137d22a` 执行 `git archive` 导出受控临时副本，不含 01 新文件。基线执行 `bun --no-env-file run scripts/quality-gate/mock-llm/index.ts --only mock-lean-profile`，工作树执行完整 `check:agent-e2e` 中的同一 [leanProfile 场景](../../scripts/quality-gate/mock-llm/leanProfile.ts#L118)。两边均使用 Bun 1.4.3、可用的 Git Bash、临时 HOME、相同夹具和回环模拟上游。比较的是 CLI 真实组装的请求，不包含供应商调用费用。

| 首轮请求 | system JSON 字节（基线 → 01） | tools JSON 字节 | 工具数 | messages JSON 字节 |
| --- | ---: | ---: | ---: | ---: |
| 标准 | 27,380 → 27,380 | 86,233 → 86,233 | 24 → 24 | 1,478 → 1,478 |
| 精简 | 3,386 → 3,386 | 25,552 → 25,552 | 18 → 18 | 926 → 926 |

两份 `lean-profile-requests.json` 均为 12 条包含 Read 的请求。按序比较 12 对，所有工具表原始序列化值一致。系统和消息中仅将两个临时目录后缀（`cloudspire-research-check-`、`cloudspire-qa-lean-profile-` 后各六位）和[动态请求标记](../../src/constants/system.ts#L65)的五位 cch 值归一。不比较含临时设备身份的 metadata。其余 `model / system / tools / messages / max_tokens / stream` 逐项均一致。样本包括工具错误恢复、resume 和显式 Skill。该结论只覆盖这组现有 CLI 请求。07 接上真实开关后必须重新对照。

### 版本复核

按项目指定版本，取 [Bun 1.4.3](https://github.com/oven-sh/bun/releases/tag/bun-v1.4.3) 的官方 Windows npm 包和 [jq 1.8.2](https://jqlang.org/download/) 到临时目录，分别按包完整性与[官方摘要](https://raw.githubusercontent.com/jqlang/jq/master/sig/v1.8.2/sha256sum.txt)核对，只对验证进程设置 PATH。Bun 1.4.3 下同一公共套件 18/18 通过，192 个断言，用时 164 ms。上表微基准为 Bun 1.5.0。Bun 1.4.3 复测的 p50 / p95（µs/次）依次为 0.0075 / 0.0088、2.455 / 19.773、3.992 / 32.395。单次批量实验不用于比较两版运行时优劣。

## 6. 仓库级检查

以下结果基于独立工作树的未提交文件。新文件不出现在普通 `git diff` 中，单独核查清单和聚焦覆盖。全仓门禁中出现的既有文件失败也保留记录，不能用定向通过替代。

- `bun run check:impact` 在仅保留测试环境变量的子进程内曾返回 0 个文件。按 `git ls-files --others --exclude-standard` 获取完整清单后执行 `bun run check:impact --files <逗号分隔的16个路径>`，命中 16 项，未阻止，选择 policy、server、agent-e2e 和 coverage 四项。依赖图显示原有文件没有导入本次新文件。

- `bun run check:policy` 首轮在 Windows 沙箱中 586 通过、22 失败、1 跳过。Git Bash 建管道失败，改用可运行的 Git Bash 后复测受影响的 4 个文件，118 通过、3 失败、1 跳过。剩余为环境缺少 jq 和两项 LCOV 夹具差异（预期 5/6，实得 5/7）。 核对发行文件后用 Bun 1.4.3、jq 1.8.2 和 Git Bash 再跑，四文件 121 通过、1 跳过，完整门禁 **608 通过、1 跳过、0 失败**，6,692 个断言，398.75 s。
- `bun run check:server` 首轮 949 个文件，11,008 通过、69 个失败用例，36 个文件失败或缺有效执行证据。自带重跑判定 34 个失败、2 个不稳定。新增三个测试文件均通过。 用可工作 Git Bash 和 Bun 1.5.0 分文件复测上述 36 个文件，11 个通过、7 个在 Windows 全部跳过、18 个仍失败。合计 1,031 通过、35 失败、21 跳过。常见失败包括符号链接 EPERM、Windows 文件名与执行位、临时目录权限和文件占用。
- `bun run check:agent-e2e` 首轮主要模拟组 33 通过、2 失败，模拟上游 221 次请求。`mock-openrouter-required-thinking` 与 `mock-deepseek-web-search` 在写入临时 settings 时收到 500。以 `bun run scripts/quality-gate/mock-llm/index.ts --only mock-openrouter-required-thinking,mock-deepseek-web-search` 独立复测 2/2 通过。因前步失败而没自动执行的 `bun run scripts/quality-gate/replay/index.ts` 单独跑 21/21 通过。190 项录制差异中 99 条为工具列表，91 条为 max_tokens。未重新录制，不能视为请求完全相等。

- **最终 `bun run check:agent-e2e` 通过**。Bun 1.4.3、临时 HOME 与 Git Bash 下，14 个独立模拟场景、主要模拟组 35/35（221 次本地上游请求）、离线回放 21/21，整条命令退出 0。录制差异仍为上述两类，检查未请求重新录制或真实供应商。先前的两个 500 没有在完整复跑中重现，未确定具体原因。

- `bun run check:coverage` 在 Bun 1.5.0 下 **3 个范围通过、2 个失败**。server-api、agent-tools、agent-utils 行覆盖率依次 89.16%、54.17%、48.57%。该门禁使用完整 LCOV，根套件仍有 37 个失败断言用例，正确性以独立 server 门禁另判。adapters 1,091 通过、2 失败，均为 Telegram 权限投递场景。desktop 12,822 通过、23 失败、8 跳过，涉及 `scripts/build-macos-arm64.test.ts`、`scripts/install-macos-unsigned.test.ts`、`src/main.production.test.ts`（30 秒超时）、`src/theme/contrast.test.ts`。未对这两组做独立基线归因，未改动这些模块。新增代码的覆盖率以第 4 节的定向结果为准。

### 服务器失败项的原提交对照

在 **Bun 1.4.3** + Git Bash 下，对上面仍失败的 18 个文件逐个做基线与 01 对照。两侧各 **739 通过、32 失败、1 跳过**。按用例名去掉耗时后，18 个文件的通过、失败、跳过计数及失败用例集合均一致。Workflow 基线副本第一次缺 desktop 的 zustand，补齐同版本本地依赖后重测为 17 通过、1 项创建符号链接时 EPERM，与工作树相同。下表各行的两个样本数值相同。仅能说明复测集合未观察到新增失败，全仓 server 门禁仍失败。

| 现有测试路径 | 每侧通过 | 每侧失败 | 每侧跳过 |
| --- | ---: | ---: | ---: |
| `src/server/__tests__/agents-api.test.ts` | 30 | 1 | 0 |
| `src/server/__tests__/antigravity-acp.test.ts` | 57 | 0 | 0 |
| `src/server/__tests__/sessions.test.ts` | 342 | 2 | 0 |
| `src/server/__tests__/workflows-api.test.ts` | 17 | 1 | 0 |
| `src/server/__tests__/workspace-service.test.ts` | 64 | 3 | 1 |
| `src/server/api/__tests__/previewFs.test.ts` | 24 | 1 | 0 |
| `src/server/services/market/catalog/catalogSnapshot.test.ts` | 12 | 1 | 0 |
| `src/server/services/reviewService.test.ts` | 63 | 8 | 0 |
| `src/server/services/voice/download/downloader.test.ts` | 26 | 0 | 0 |
| `src/server/services/voice/sherpa/install.test.ts` | 4 | 0 | 0 |
| `src/tools/PowerShellTool/powershellPermissions.test.ts` | 19 | 4 | 0 |
| `src/utils/computerUse/cuHelperDaemon.test.ts` | 35 | 1 | 0 |
| `src/utils/computerUse/cuHelperPeerAttestation.test.ts` | 3 | 1 | 0 |
| `src/utils/fileHistory.security.test.ts` | 22 | 4 | 0 |
| `src/utils/git/projectRoot.test.ts` | 1 | 1 | 0 |
| `src/utils/plugins/pluginLoader.portable.test.ts` | 3 | 1 | 0 |
| `src/utils/task/diskOutput.test.ts` | 12 | 2 | 0 |
| `src/utils/workflows/save.test.ts` | 5 | 1 | 0 |

### 面向 07 的复现范围

- 02/03 的真实管理桥和 04/05 读取器需要在各自工作树实现。01 的测试模拟了宿主和有界来源，未在产品注册任何业务能力。不得把 01 的通过项当作各模块实现已验收。
- 工作树内共新增 16 项。6 份主文档、4 份提示词和 [04 所列](04-worktree-ownership.md)的 6 个源码及同区测试均未暂存。主目录的原改动保持。`git diff --check` 与 `git diff` 对已跟踪文件无差异。新增文件单独核对了尾空格、相对链接、代码围栏、启动信息和六个文件摘要。
- 纯代码基线对照在临时目录执行，命令为 `git archive --format=tar --output=<临时归档> HEAD`，解到独立样本目录。测试继承相同的项目依赖与脚本，使用 `createSandboxedTestEnvironment` 为每个文件、每一侧单独创建 HOME。固定 `bun --no-env-file test --max-concurrency=1 --timeout=20000 ./<file>`，记录退出码、通过、跳过和失败名称。原始日志和临时工具仅用于这轮诊断，不在交付清单内。
