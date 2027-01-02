# 从立项到 v1.021 的工程核验

早期五项功能都能在主线找到从入口到执行或读取的路径。仍值得补的是普通请求的实际成本、整组留出后的结论稳定性，以及对真实原件和独立评审的验证。旧分支不能按文件数量判断是否已吸收。

核验起点为 `a3aab719`，包含之后明确列出的修复。范围是 00–19 的 18 份计划与记录、`handoff/` 的 30 份交接与清单、`prompts/` 的 6 份要求和两棵独立树。编号 10 有两份。17 是本地只读规划，仅用章节号定位。验收材料、私人目录、外部账号和未跟踪文件不随本表提交。

| 判定 | 本文含义 |
| --- | --- |
| 已接入 | 找到产品调用和相应测试，必要的实测另列。单测存在不能证明线上结果 |
| 本轮补齐 | 从旧提案中定位的工程缺口，已有改动和回归结果 |
| 已替代 | 同一目标由新路径承担，旧做法不再扩展 |
| 淘汰 | 具体实现与目标冲突，或没有足够收益支持引入长期依赖 |
| 待验证 | 有价值且有验收条件，当前材料或运行范围不足。不能计为通过 |

以下源码路径以仓库根为起点。为便于复查，`API` 指 [src/server/api/research](../../src/server/api/research)，`服务` 指 [src/server/services/research](../../src/server/services/research)，`核心` 指 [src/services/research](../../src/services/research)，`工具` 指 [src/tools](../../src/tools)，`研究页` 指 [desktop/src/pages/research](../../desktop/src/pages/research)，`组件` 指 [desktop/src/components](../../desktop/src/components)，`验收` 指 [scripts/quality-gate/research](../../scripts/quality-gate/research)。除明确写出本次实跑的项目，文件和用例是静态证据。

## 01 的共用契约与 07 的装配

| 原始要求 | 判定和取舍 | 可复核位置 |
| --- | --- | --- |
| [00](00-research.md#L5) 的五个目标，[01](01-architecture.md#L7) 的单一执行路径、原件优先、分开授权、增量读取 | 已接入。沿用工具权限、Workflow、现有宿主与定时器。淘汰在产品旁常驻第二个 Agent、镜像原会话或自动在普通记忆写科研结论的做法 | `src/server/router.ts` 的唯一研究分发，`API/selection.ts`，`src/tools.ts`，`src/utils/workflows/bundled/index.ts` |
| [02](02-contracts.md#L5) 选择、版本、开启、断线和撤销，[07 总接力](prompts/07-integration.md#L24) | 已接入。旧文所说未注册仅对 01 当时成立。按身份、会话和项目核对模块修订，幂等单项请求，断链撤销相应读取资格。一次命令取消与撤销全会话分开 | `服务/selection.ts`，`API/selection.test.ts` 第 118、164、181 行，`API/contextInsights.test.ts`。历史 [组合表](handoff/07-matrix.tsv) 包含 32 个不同组合，普通和增强记忆各 16 个 |
| [02](02-contracts.md#L24) 证据、定位、读端口、桥接、预算和 API | 已接入。用源版本和 UTF-16 区间签发证据，重取原单元后校验。两类资料保留各自范围。单次请求只在有效身份下取得回调，分页空结果、原件不可用和未授权分开。旧的模拟读取器只留作测试 | `核心/evidence.ts` 的 `createEvidenceRef`、`resolveEvidence`，`核心/run.test.ts`，`服务/{library,github}/source.ts`，`服务/brainstorm/{desktopSources,siblingSources}.test.ts` |
| [03](03-data-model.md#L19) 规范记录、版本替代、可恢复投影和回退，[07 数据](handoff/07-data.md#L7) | 已替代。保留会话原件、上下文账本、只读洞察、独立文献库与订阅库、创新回执及项目树。淘汰把论文和仓库伪装成会话或共用同一代次。关闭、删除、重建、回退分别验证。外链原件与受管副本分别处理 | `核心/context/ledger.ts`，`服务/library/{storage,backup,archive}.ts`，`服务/github/database.ts`，`服务/brainstorm/{receipts,tree}.ts` 及相邻迁移用例。各库独立事务，不能以一个库成功推断全部可回退 |
| [04](04-worktree-ownership.md#L91) 的分工和集成方式，[07 文件](handoff/07-files.tsv)，[07 集成](handoff/07-integration.md#L39)，[07 桌面](handoff/07-desktop.md#L21) | 无提交接力已替代。保留单一注册、共享文件人工合并与差异追溯。旧表共 444 个路径，其中 23 个手动共享入口，服务/工具等 9 个，桌面 14 个。不能把旧哈希当作新版目标 | `验收/inventory.ts`，`src/server/{router,index}.ts`，`src/server/ws/handler.ts`，`src/server/services/conversationService.ts`，`desktop/src/api/client.ts`，`组件/layout/ContentRouter.tsx` |
| [05](05-acceptance.md#L12) 的默认行为、32 组合、证据、预算、迁移和 UI，[07 复验](handoff/07-verification.md#L30) | 已有分层门禁，旧失败和中止保留。单元、回环、真实渠道、真实科学结论分列。历史普通路径成本仍未达标，见下文。01 单独的性能样本不足以替代合入后的检查 | `验收/{run,inventory,meter,desktop,server}.ts` 及 `scripts/pr/change-policy.ts`。容量、授权、召回、独立支持率都各有分母 |

## 五个模块的需求和调研去向

### 02 长期上下文

范围见 [00 第 15–77 行](00-research.md#L15)、[开发要求](prompts/02-long-context.md#L20)、[独立交接](handoff/02-context.md#L5)、[集成后回放](handoff/07-context.md#L12)。

| 方案 | 判定和取舍 | 实现与反例 |
| --- | --- | --- |
| Billion Context、Lossless Claw、LCM 的外部历史和展开 | 已接入。显式选择、进程回执与下一轮授权分离，只有原会话、模型、分支和消息相符时才可回读。切页无须重新开启，空闲与撤销后的单轮许可不能复活。淘汰流量代理、整库复制、把可检索历史计成模型窗口 | `核心/context/{control,turn,protocol}.ts`，`服务/context/host.test.ts` 第 65、85、99 行，`组件/research/context/{SessionMemoryDialog,ContextManager}.test.tsx`，`验收/desktopMemory.ts` |
| Claude Code、Codex、OpenCode 的工作集、压缩和恢复 | 已接入。保留目标、近期消息、未闭合工具对与约束，按安全区间折叠。重绕、模型切换、压缩截断、多模态和预算不足走保守路径。无额外摘要模型预算，自动后台摘要淘汰 | `核心/context/{projection,transcript,engine}.ts`，对应 `engine.test.ts` 与 `transcript.test.ts`，`API/context.test.ts` |
| MemGPT/Letta、Mem0、Zep/Graphiti、OpenViking、Hindsight 的分层检索、更正和证据分离 | 已接入可回读的原文、修订和受限检索。保存事实、状态、置顶、归档、恢复、预览与应用经现有工具和修订校验。未引入与普通聊天绑定的嵌入服务、图数据库、共享 Git 同步或第二运行时 | `工具/ResearchContextTool`，`核心/context/{history,amendments,ledger}.ts`，`history.test.ts` 第 83、99、176 行，`API/contextInsights.test.ts` |
| 日志、网页、文件与命令外置结果，重复写入、精读和失效 | 已接入。校验原始结果和权限，任意消息中的路径没有读取资格。支持重复片段、分页、变更、缺失与中断 | `核心/context/toolOutput.test.ts` 第 101、177 行，`核心/context/__tests__/{context,toolOutput}.bench.ts` |
| LoCoMo、LongMemEval 系列、各窗口和十次压缩后的精确召回 | 待验证新版表现。旧 02 自动可见 27/30，另用读取工具得到 30/30。后续 [16](16-endurance.md#L59) 两组授权回放各 30/30。不能以多轮工具调用代替自动命中，不能据此声称普通请求 p95 已过 | `验收/run.ts` 的 `context` 组和 `scripts/quality-gate/mock-llm/researchContextPressure.ts`。本轮不启动长测 |

### 03 上下文洞察

范围见 [00 第 24 行](00-research.md#L24)、[开发要求](prompts/03-context-insights.md#L20)、[独立交接](handoff/03-insights.md#L9)、[07 指标](handoff/07-insights-benchmark.md#L15) 与 [18 的插件对照](18-v1.021.md#L24)。

| 方案 | 判定和取舍 | 实现与反例 |
| --- | --- | --- |
| dsh-context 的窗口、组成和成本 | 已接入。窗口、累计、缓存、估算与未知分别展示。系统、消息、工具、技能、MCP 与文件按可用记录展开。淘汰移植插件事件格式、固定价格表和按字数统一判账 | `组件/chat/ContextUsageIndicator.tsx`，`组件/chat/insights/{WindowBreakdown,Metrics}.test.tsx`，`服务/insights/accounting.test.ts` 第 17、35、108 行 |
| 逐请求时间线、原件定位、复用与异常 | 已接入。检索已载入事件，按需定位请求和原件，旧游标不能跨视图。服务端默认 50、最多 100 条。数据缺失不补零 | `API/insights.ts` 第 16–17、51–59 行，`服务/insights/{timeline,trace}.test.ts`，`组件/chat/insights/Timeline.test.tsx` |
| 管理与统计隔离、撤销、预览和恢复 | 已接入。洞察独立开启只读，写动作经 02 的命令与预览，过期版本不可应用。取消一次读取不撤销其他请求 | `组件/chat/insights/Management.test.tsx`，`API/contextInsights.test.ts`，`服务/context/host.ts` |
| Dashboard、Fleet、多 Agent 费用和窄屏 | 已接入。跨会话按时间和项目归集，结构化父子关系与重试去重。没有可证依赖时不连线。采用有界分页与按需展开，未把全部历史常驻渲染作为目标 | `服务/insights/{agents,stats}.ts`，`组件/chat/insights/{Dashboard,Agents,ContextInsights}.test.tsx`，`验收/{insightsFixture,insightsProbe,insightsScreen}.ts`。100 会话、10,000 次请求与 150/500 ms 门槛须在同一验收版本重测 |

### 04 文献库

范围见 [00 第 87–134 行](00-research.md#L87)、[开发要求](prompts/04-library.md#L20)、[独立交接](handoff/04-library.md#L17)、[工作区](handoff/07-ui-library.md#L3) 与 [联合基准](handoff/07-source-benchmarks.md#L17)。

| 方案 | 判定和取舍 | 实现与反例 |
| --- | --- | --- |
| Zotero、JabRef、Paperlib 的版本、题录和交换 | 已接入。PDF 批次、DOI、arXiv 版次、URL、BibTeX、RIS 和 CSL JSON 分开解析。版本、作品和附件有独立身份。弱同名、标识冲突与清除过的标识不会被强制合并。Zotero 增量拉取保留冲突和撤回，不能承诺双向写回 | `API/papers.ts`，`服务/library/{ingest,bibliography,bibliographyFormats,zoteroSync}.ts`，`bibliography.test.ts` 第 39、51 行，`zoteroSync.test.ts` 第 48、72 行 |
| Paperless 的文件归属与分类 | 已接入。集合、标签、阅读状态、星标、作者、年份、笔记与筛选独立于原 PDF。原件与受管副本各走自己的删除、归档、重建、备份和迁移路径。选集缩小后不能凭历史引用读原件 | `服务/library/{operations,storage,backup,archive}.ts`，`storage.test.ts` 第 46、63 行，`研究页/library/{ResearchLibrary,LibraryWorkspace}.test.tsx` |
| Docling、GROBID、MinerU 的版面和定位 | 已替代为受限本地读取。保留页、文字区间、坐标、图表与读数来源。双栏、页码遮蔽的扫描、OCR、损坏和缺页单列。无授权不识别，不保证复杂公式的语义还原。淘汰默传原件与强制外部解析服务 | `服务/library/{pdf,pdfLayout,pdfOcr,figures,figureTables,tableComparison}.ts`，`pdf.test.ts` 第 9、36 行，`pdfOcr.test.ts` 第 16、34 行，`figureTables.test.ts` |
| Crossref、OpenAlex、Semantic Scholar、arXiv、Unpaywall 的发现和补全 | 已接入公开查询、稳定标识及候选复查。按允许的查询内容限制外发，拒绝私密路径与不可辨输入。实际渠道以发现和补全适配器为准。其余目录只作方法参考，淘汰把第三方题录或可访问 URL 直接当全文依据的做法 | `服务/library/{discover,discoveryIdentity,enrichment}.ts`，`discover.test.ts` 第 19、33 行，`enrichment.test.ts` 第 29、42 行，`工具/ResearchLibraryTool` |
| LightRAG、GraphRAG、PaperQA2 的文献关联、召回、比较与引用核验 | 已接入查找、原文重读、多篇相互核对、关系与引用导出。检索的 Jaccard 或可选 1,024 维词项哈希只用于排序，存在碰撞，不能证明结论或语义等价。淘汰无上限建图、在普通会话装载全文和未经定位自动补写引文 | `服务/library/{source,textMatch,relationships,noteCitations}.ts`，`relationships.ts` 第 27–54、162 行，`source.test.ts` 第 42 行，`工具/ResearchStudyTool/{publications,libraryPublications}.ts`，`研究页/library/pairedChat.test.tsx` |
| 批量、离线、弱匹配和性能 | 已有夹具，待验证当前版本。1,000 条题录、10,000 单元、两种投影各测目录及选集，Recall@10 ≥90%，热检索 p95 ≤200 ms，100 页段原文一致。历史测试和当前源码分开 | `服务/library/libraryBenchmark.test.ts` 第 321、340 行及 [复现命令](handoff/07-source-benchmarks.md#L19) |

### 05 GitHub 追踪

范围见 [00 第 136–168 行](00-research.md#L136)、[开发要求](prompts/05-github.md#L20)、[独立交接](handoff/05-github.md#L5)、[联合基准](handoff/07-source-benchmarks.md#L23) 与 [v1.021](18-v1.021.md)。

| 方案 | 判定和取舍 | 实现与反例 |
| --- | --- | --- |
| 官方 REST、GraphQL、gh、MCP 的查询和授权 | 已接入 REST 与已有身份解析。13 类关注项覆盖仓库、组织、开发者、主题、关键词、发布、议题、PR、分支、文件、目录、依赖和研究项目。按主机、账号、项目与可见范围隔离。淘汰新增常驻第三方连接、公开请求默认借用私有凭据 | `API/github.ts`，`服务/github/{types,scope,session,transport,store}.ts`，`scope.test.ts` 第 11 行，`store.test.ts` 第 26、35 行 |
| 事件追踪、断点恢复与限流 | 已接入重叠窗口、分页、稳定标识、缓存校验和重试指示。区分权限拒绝、限流和无结果。首页 304 继续复查后页，页面变更时撤销水位。历史仓库更名和名称复用单独处理。待验证实际账号限额下的持续表现 | `服务/github/{sync,normalize,operations}.ts`，`sync.test.ts` 第 43、93 行，`replay.test.ts` 第 75、234 行，`研究页/github/Controls.test.tsx` |
| Trending、RSSHub、Argus、Renovate、Miniflux、git-cliff 的筛选与简报 | 已接入活动、维护、变更分类、依赖、推荐和按周比较，明确覆盖期与证据。复用调度器的本地采集和日周简报，按静默时间与周期去重。淘汰抓非稳定榜单网页、自动改依赖、每次刷新启动会话。进程中断后通知有无到达仍依赖宿主 | `服务/github/{discover,insights,digest,reports}.ts`，`reports.test.ts` 第 33、54 行，`src/server/services/cronScheduler.ts`，`研究页/github/{Activity,Panels}.test.tsx` |
| 提交图、固定版本与研究论断 | 已接入提交父边、分叉、范围缺口、特定修订的文件与论文对照。允许模型解读时再次核对订阅和预算。图中无法获取的上游、目录摘要与 README 都不能证明实现已复现 | `服务/github/{history,trace,traceEvidence,model,agent}.ts`，`history.test.ts` 第 21、36 行，`trace.test.ts` 第 31、73 行，`工具/GitHubIntelligenceTool`，`研究页/github/{CommitHistory,commitGraph}.test.*` |
| 万事件离线回放 | 待验证新版。110 页同时间戳与 10,000 个事件，预热后 50 次，网络与新增记录分开计量。保留高负载脚本，本轮未启动 | `服务/github/replay.test.ts` 与 [复现入口](handoff/07-source-benchmarks.md#L25) |

### 06 科研创新

范围见 [00 第 169 行起](00-research.md#L169)、[开发要求](prompts/06-brainstorm.md#L22)、[独立交接](handoff/06-brainstorm.md#L34)、[联调](handoff/07-sources.md#L13)、[结果页](handoff/07-ui-brainstorm.md#L3) 与 [测量](handoff/07-source-benchmarks.md#L33)。

| 方案 | 判定和取舍 | 实现与反例 |
| --- | --- | --- |
| STORM、Co-STORM、ResearchAgent 的多视角证据整理 | 已接入限定选集、双源借阅、独立出处与分页。文献与 GitHub 的授权分开。交叉核对原文，零预算仍可本地整理。保留反例、同文异锚与缺页。新入口已取代用户手填两套范围和搜索语句 | `服务/brainstorm/{sources,analysis,artifacts}.ts`，`desktopSources.test.ts` 第 199、277、355、538、584 行，`siblingSources.test.ts`，`研究页/brainstorm/ScopeForm.test.tsx` |
| AI co-scientist、Sakana、autoresearch 的候选、反证与实验 | 已接入可推翻的预测、竞争假设、对照与停止条件、修改记录与结果导出。独立来源和一致口径先于投票。淘汰用自评分证明新颖、将同一数据重复跑当独立支持、无约束自改代码和资源扩张 | `工具/ResearchBrainstormTool`，`服务/brainstorm/{inference,exploration,comparison.test,localTrial}.ts`，`研究页/brainstorm/{ReportView,LocalTrialReport}.test.tsx` |
| OpenAI、MiroThinker、LangChain、Hugging Face 与 DeerFlow 的长任务控制 | 已接入现有 Workflow、202 回执、请求幂等、暂停/恢复、失败分类、撤销与发送前预算。保留保守计费、使用量缺失、重启及授权变更。淘汰按固定 3 次、24,000 token、并发 2 给全部用户自动授权 | `API/brainstorm.ts`，`服务/brainstorm/{host,workflow,budget,receipts,provider}.ts`，`workflow.test.ts` 第 48、63 行，`receipts.test.ts` 第 34、66 行 |
| 30 个问题的原流程、批量与争议复查 | 旧记录中反例召回从 12/20 到 20/20，受控样本的事实引用 45/45。待验证独立盲评 ≥95% 与真实问题的增益。只拥有引用不代表支持命题 | [16 历史测量](16-endurance.md#L79)，`服务/brainstorm/comparison.test.ts`，`验收/{blind,blindProtocol,blindScore}.ts`。不将模拟 Agent 或自评记为独立评审 |

## 07 到 09 的工程改进

| 原始要求 | 判定和取舍 | 实现与复验 |
| --- | --- | --- |
| [07 初始基线](handoff/07-baseline.md#L7)、[请求表](handoff/07-requests.tsv)、[CLI](handoff/07-cli-benchmark.md#L43) | 已接入。保留 CLI 六个场景、Server 三个场景的请求、输出和失败分类。旧表的 14 行请求中 CLI 占 9 行、Server 占 5 行，重试和回退逐次保留。普通开销仍待解决，见成本表 | `验收/{baseline,cli,cliRuntime,cliReport,server,serverProbe}.ts`。短测仅看冷启动与请求，不推断长测分位数 |
| [性能清单](handoff/07-perf-selection.tsv)、[CLI 三项](handoff/07-perf-cli.md#L5) | 已接入 8 个直接采用和 25 个调整后采用的路径。保留可变流看门狗状态、仅复用不可变字符串估算、按本次工具顺序查历史调用。淘汰全局复用授权、请求体或动态对象估算 | `src/services/api/streamWatchdog.ts`、`src/services/tokenEstimation.ts`、`src/utils/messages.toolLookup.test.ts` |
| [桌面性能](handoff/07-perf-desktop.md#L5) | 已接入增量 Markdown、侧栏会话时间和分组、任务索引、精准订阅及活动会话首段直出。保留后续批处理、重放与后台会话隔离 | `desktop/src/lib/streamingMarkdownSegments.ts`、`desktop/src/stores/{sessionStore,taskStore,chatStore.openingDelta.test}.ts`、`desktop/src/pages/ActiveSession.tsx` |
| [历史与本地索引](handoff/07-perf-history.md#L5) | 已接入项目分批、同源查询复用读取句柄、保序回退和账目去重。淘汰只凭文件时间和大小命中旧内容、跨会话持有原始命令和把私有论文放入普通索引 | `src/server/services/{projectSessionHistory,searchService,localIndex/activityIndex}.ts` 与相应用例 |
| 上述性能清单其余 240 个路径 | 原始整树覆盖方式已替代。独立 IM 5、宿主与构建 32、其他桌面 55、共享同名 7、资源 15、性能树自身计划 17、CLI 51、后端缓存与路由 49、保留设置计费 9。各项当时未选入，不能统称已完成或无用。保留 `perf-next-wave`，按行为和独立收益核验 | [逐路径决定](handoff/07-perf-selection.tsv)。此处只统计 07 的历史选取，后续主线变化不回填此表 |
| [使用指南](handoff/07-usage.md#L5)、[桌面复验](handoff/07-ui-smoke.md#L34)、[09](handoff/09-windows-verification.md#L7) | 侧栏和多步手填已替代为会话入口与主输入框。保留键盘、五语、主题、窗口宽度、断线和跨会话检查。旧版界面 1.01、安装包 1.0.1 的差异不沿用。Windows 旧验收使用 Bun 1.5.0，CI 工具版本按当次锁定 | `验收/{desktopShell,desktopSelection,desktopMemory,desktopAssistant}.ts`。旧版 Windows 成品与当前源码门禁分开 |
| [08 的六个起点和七个方向](08-agent-optimization.md#L13)、[对应提交](handoff/08-agent.md#L19) | 已接入符号、阈值与否定保留，限定复核范围，优先保留长提问末尾的产品与版本，区分自然语句量值、层次和时段。反对证据不被长文挤掉，平票保留争议，永久错误不重试 | `服务/brainstorm/{analysis,artifacts,inference,provider,workflow}.test.ts`、`src/utils/workflows/bundled/deepResearch.ts` |
| 08 跨轮、域内计算、写作与成本 | 已接入修订与撤权、后台作业与退出码分离、本地试算、限量回查及报告。客户端退出或收到提交编号不视为作业结束，旧结论不能在新选集下悄然复活 | `核心/context/amendments.ts`、`src/utils/{ShellCommand,shellJobGuidance}.ts`、`src/tasks/LocalShellTask`、`服务/brainstorm/localTrial.test.ts`、`研究页/brainstorm/LocalTrialReport.test.tsx` |

## 10 到 15 的科研闭环与两棵独立树

`助手` 指 [研究页下的 assistant](../../desktop/src/pages/research/assistant)，`研究工具` 指 [ResearchStudyTool](../../src/tools/ResearchStudyTool)。独立树的计数依据 [13 的合并边界](13-integration.md#L15) 和本次只读复查。

| 目录 | 基点 | 本次变更路径 | 主线有对应路径 | 统一换行后内容一致 |
| --- | --- | ---: | ---: | ---: |
| `literature-depth` | `e66b189d` | 25 项修改 + 5 项新增 | 30/30 | 1/30 |
| `research-tree` | `7b043fd9` | 37 项修改 + 41 项新增 | 78/78 | 18/78 |

两个基点均已在主线历史中。对照共同祖先、工作目录新增行、主线同名文件和下表迁移去向后，未发现只需覆盖回来的完整独有模块。内容不同包含后续修复、拆文件和约束变更。不能由此推出所有实验结论等价。未提交的原树与独立性能树均保留。

| 原始要求 | 判定和取舍 | 实现与复验 |
| --- | --- | --- |
| [10 引文身份、定位和支持三层](10-reference-integrity.md#L13)、[11 网页](11-literature-synthesis.md#L44) | 已接入按问题规划、查询实录、版本和出处、候选与已读分开、独立支持和反例。区分拟定查询与代理自报。淘汰由摘要、二手转述或公开网页片段自动进入确证结论 | `src/utils/workflows/bundled/deepResearch.ts`、`研究工具/{discovery,review,publications,paperScope}.ts`，`paperHeader.test.ts`、`reviewProse.test.ts` |
| [11 论文综合](11-literature-synthesis.md#L7) 的 PaperQA2、STORM、OpenScholar、Ai2/Asta、AutoSurvey、Open Deep Research | 已接入多角度检索、按命中次序融合、检索分歧、补查、无证据时暂不定论和复核后组织正文。借鉴可观察流程，淘汰仿建训练语料、直接把组织稿中的新增判断认作证据 | `研究工具/{discovery,authors,reviewLocations,study}.ts`，`src/query/studyDelivery.test.ts`，`助手/{ResearchDiscovery,studySource}.test.*` |
| [11 主会话](11-literature-synthesis.md#L55) 与 [选集](11-literature-synthesis.md#L67) | 已接入检索调用验证、按作品族去重、正文原位读回与共享样本归组。单主张最多 8 条、单次复核最多 32 条。保留题录、正向与反向引文、片段定位和共用数据。未读全文只作为线索 | 文献树的主要落点为 `研究工具/{studySchemas,discovery,libraryPublications,publications,sources}.ts`、`服务/library/{relationships,references}.ts`、`研究工具/{sourceIdentity,readVersions,libraryPublications}.test.ts` |
| [10 研究树项目、协作与申请](10-research-tree.md#L26)、[实际边界](handoff/10-research-tree.md#L22) | 已接入项目和前提、优先级、角色并发、探索与复核、暂停恢复、搜索与导出。保留旧请求读取，当前入口按项目和意图路由。一次角色任务结束不能自动确认有效，撤回前提时关联分支失效 | 研究树的入口、证据和调度落点为 `src/shared/researchRequest.ts`、`服务/brainstorm/{tree,treeHost,exploration,explorationEvidence,treeTranslation}.ts`、`研究页/tree/{TreePage,NodeDetails,PathMap,ResearchTree.test}.tsx` |
| [10 资源、计算、整数规划和科学数据](10-research-tree.md#L61)、[合成实验](handoff/10-research-tree.md#L32) | 已接入资源申请、实际授权与预留、原位清单、分组误差、分类、有限域多项式与整数约束求解及独立复算。历史 2,008 次脚本角色调用、6,276 节点与 2 TB 逻辑清单不能证明真实集群吞吐、实体空间或无限规模最优。淘汰重复开发独立调度器 | `src/shared/researchResources.ts`，`服务/brainstorm/resources.test.ts`，`研究页/tree/ProjectResources.test.tsx`，`scripts/research/{research_compute,test_research_compute,research_slurm,test_research_slurm}.py` |
| [12 指标、试验与对照](12-weather-experiments.md#L19)、[11 气象实施](handoff/11-weather-agent.md#L19) | 已接入先约定阈值、CSI/ETS 与对照，再检查单位、方向、时区、时间窗、重复键、质控、缺测、零分母与共同样本。运行需原程序和输入回读、命令回执与结果定位，区分修复、敏感性、独立复现及漏掉旧对照 | `研究工具/{experiments,weather,measurements,timeAxis,forecastTables,seriesReplication}.ts`，`{experiments,weather,forecastTiming,gridSkill,series}.test.ts` 与 `验收/{nativeSession,studyReadback}.ts` |
| [14 整合和真实修订](14-remaining.md#L24) | 已接入针对单项的修订票、保留旁证和失败轮、重算输入关联、部分答复与文件交付分开。历史 #24 双论文截断和旧气温、移速题按原标准仍待验证。工具回执不能代替正式正文 | `研究工具/{progress,reviewBrief,receipts,reportNotes}.ts`，`研究工具/{reviewRecovery,progress}.test.ts`，`src/query/studyDelivery.test.ts` |
| [14 的三个断点](14-remaining.md#L38)、[15 实施](15-research-p1.md#L7) | 已接入表格报告和 Markdown、三列同样本误差与逐行敏感性、论文和数据目录先盘点后检验。文献句段与表头同时出现只表示相关线索。文件更换、角色歧义、仅盘点、取消和切会话分别处理 | `助手/{intent,folderInventory,folderReview,forecastFiles,tableReportContent,folderCitations}.ts`，`助手/{folderReview,forecastFiles,localGuard,TableReport}.test.*`，`验收/{desktopTableReport,desktopFolder}.ts` |
| [15 平局误判](15-research-p1.md#L30)、[14 文献与实验质量](14-remaining.md#L50) | 已接入受限数值处理、量值范围和出处核对，平局、排序变化和独立比较分别报告。改进整组留出见下文。旧海温重叠窗口只能证明这一批算术 | `研究工具/{columns,forecastResiduals,reviewLocations}.ts`、`助手/{localTable,tableTriple}.test.ts`、`验收/test_replay_local_trial.py` |

## 16 和 17 提出的剩余工作

[16 长期测量](16-endurance.md#L5) 是历史 Linux 记录。当时两轮 `verify` 各有 12 项通过、2 项按范围跳过。服务运行 130 分 02 秒，覆盖 120 会话与 10 分钟空闲。620 个回归用例共运行 6,200 次。真实月海温表检查了 240 个重叠窗口、1,440 个量与 28,800 次删月方向。这些数字不计作本版实跑或泛化证据。以下按 17 的章节核对。

| 提案 | 判定和取舍 | 实现与下一步验收 |
| --- | --- | --- |
| 第 1–3 节 一句话入口、反例与方法选择 | 已接入按意图盘点、检验、设计或继续。创新开关决定是否主动拓展竞争解释，关闭仍保留反例。借鉴 ARIS 的可否定预测和复审、PhysScope 的适用范围和依赖、PhysAlign 的读数与物理归属拆分。淘汰把上游榜单分数外推为气象能力 | `助手/{intent,run,studyBranches,ResearchPlan,ResearchResponse}.*`，`研究工具/{analysisScope,paperScope,reviewBrief}.ts`，`验收/{blindProtocol,blindScore}.ts` |
| 第 4A 节 截断与交付 | 已接入有效复核生成摘要、修订与过期记录隔离、文件写入与回读核对。保留原终态，拒绝以思考块、进度或工具成功代替正式交付。待验证旧题同条件的救回率和全文通过率 | `研究工具/{reviewBrief,reportNotes,progress,reviewLocations,fileStep}.ts`，`src/query/{studyDisplay,studyDelivery}.test.ts`，`助手/StudyEvidence.tsx` |
| 第 4B 节 证据范围与改判 | 已接入来源版本、单位、层级、时段、样本、适用范围、原图与表格定位。更换对照和修正前提分开，已登记的关联项可失效。待验证漏登记依赖、跨文件衍生图与既有导出的一致性，不能承诺收回用户已另存的文件 | `研究工具/{measurementKeys,seriesDimension,paperScope,analysisScope}.ts`、`助手/{PaperFigures,paperFigureEvidence,studyTrace}.*`、`服务/brainstorm/{tree,treeHost}.test.ts` |
| 第 4C 节 内置技能的案例隔离 | 已接入参数由问题与原件提供，缺失保留未知。旧台风、日期、范围只是测试中的反例。技能发现、实际请求、首次按需解包、脚本和说明分别检查。需要以当前成品再验运行文件 | `src/skills/bundled/{extremeWeatherInfo,extremeWeatherDiagnosis}.ts`、`extremeWeatherDiagnosis.test.ts`、`extremeWeatherDiagnosis.test.py` |
| 第 5D 节 盘点、检索、分歧、对照、复审、继续 | 已接入目标与分支、预注册指标、资源票据和按证据结果调整。复算与新观测分开，保留否定结论、模型评议与未知。共享定义限制每目标最多 8 次试验、连续修复最多 2 次，分支不能重置预算。待验证同题同预算的净增益 | `src/shared/researchLaunch.ts`、`研究工具/{studySchemas,experiments,progress}.ts`、`服务/brainstorm/{exploration,resources}.test.ts`、`助手/{studySubmission,watchStudy}.test.ts` |
| 第 5E 节 CSV、NetCDF、网格、同口径与域内作业 | 已接入列识别、时标、预报提前量、共同掩膜、坐标边界、垂向、面积、分块复算与 Slurm 提交后查询。权限和环境缺失时不宣称计算成功。独立生产队列、非标准历法和全部产品约定仍需逐项证据 | `研究工具/{timeAxis,measurements,forecastTables,weather}.ts`，`scripts/research/{research_grid,test_research_grid,research_slurm,test_research_slurm}.py`、`验收/desktopCompute.ts` |
| 第 5E 节 第 3 项，整组留出与配对重采样 | 本轮补齐。此前逐行删样不能回答整次天气过程移除后会否翻转。新增基于共同样本的整组删样与区间，保留有效数、原始行、方向和停算原因。没有观测支持的组别或空间范围不会被默认为全网 | `123aa94a`、`3a44a160`、`2f32143e`，详见下文 |
| 第 6 节 普通路径 | 本轮补齐固定对照、请求分解、工具延迟加载及提示压缩。严格的历史请求一致性仍失败。保留工具可发现性与原门槛，不以删掉入口换通过 | 见下方成本表 |
| 第 7–8 节 独立验收和交付 | 盲评工具已接入，真实样本、同条件 API 与新发布成品须单列证据。提案里的样本数、日程和版本号不等于已有结果 | [15 旧题记录](15-research-p1.md#L19)、[14 对标预案](14-remaining.md#L58)，`验收/{blind,blindScore,studySession,nativeSession}.ts` |

### 一句提问怎样复验整组稳定性

在有授权的目录准备一份未加权配对数据表，以实际列名说明观测、基线和候选。分组列可用 `event_id`、`time_block`、`station_id` 或 `region_id`。例如请求“按天气过程整组留出，以 obs 为参考，比较 baseline 和 candidate 的 MAE 和 RMSE”。核对原表的有效与排除行数、每组首行、删组后的优劣方向及报告。指定三份表格时，先校验全表的站号、区域、时间与单位，再按明确站号筛选。选中 001 不能连带选中 1。二元事件标记、未定义区域、未知掩膜和坐标框均不能推成已知分组。

- `研究工具/{forecastResiduals,forecastGroups}.ts` 沿用配对误差的十进制精确运算。以基线损失减候选损失计差值，正值表示候选损失较低。展示删组后是否翻转或持平，范围为既有样本稳定性，不训练或拟合新模型。
- 至少 10 个有已知时刻、互不重叠的有效天气过程或时间块时，使用 xorshift32 的固定种子 1。每轮有放回抽取原组数个整组，所有指标共用相同配对，组内原样保留、逐行等权。1,000 轮排序后取第 25 和 975 项作 MAE、MSE 差的描述区间。平稳、独立和统计显著性均未由此证明。
- 站点或区域只给删组敏感性。少组、时间不清、时间重叠、缺标签、超预算与不支持的面积权重分别限制。上限为 5,000 行、128 组和 1,048,576 个字符串代码单元。该预算避免每组再次全表读写，原始组名不进入报告。
- `助手/{forecastQuestion,forecastFiles,tableTriple,localTable}.ts`、`助手/{FolderReviewResult,ForecastGroups}.tsx` 与五语文本让同一结果进入主回复和 Markdown。当前批次通过 4 个核心测试文件的 63 项和 8 个桌面测试文件的 374 项。定向组件测试和实机操作分开记。

### 普通调用的开销与回归

旧版 [16 成本表](16-endurance.md#L98) 用 `137d22ae` 对照九个场景，各有 1 对冷启动、10 对预热和 50 对交替热轮。仅 bare 请求完全相同，27 项 p95 有 7 项超过 `max(2 ms, 基线 × 3%)`。完整命令和复验口径见 [16 复现入口](16-endurance.md#L118)。本轮按要求不重启长测。

本轮 Windows、Bun 1.5.0、一次性用户目录和本地回环各做一对普通 CLI 冷请求。下表按实际发送的 UTF-8 字节计量，字段各自序列化，不能直接加总为整包。

| 路径 | 请求体 | system | messages | tools | 其中 ResearchStudy |
| --- | ---: | ---: | ---: | ---: | ---: |
| 历史 `137d22ae` | 116,004 | 27,226 | 972 | 87,533 | 无 |
| 增量基线 `1cbf360d` | 120,755 | 27,781 | 1,192 | 91,509 | 4,105 |
| 精简前的候选 | 122,408 | 27,781 | 1,242 | 93,112 | 5,708 |
| `b8448b6d` | 121,881 | 27,781 | 1,242 | 92,585 | 5,181 |

- `8246b019` 加入固定增量对照与各工具字节计量。运行 `bun --no-env-file --no-install scripts/quality-gate/research/cli.ts --smoke ordinary`，追加 `--against=1cbf360d` 查看增量。历史基线检查原承诺，增量基线定位后来增加的开销。
- `a06aed3a` 分离注册和执行，普通启动的科研探针命中模块从 48 个降到 43 个。`b8448b6d` 将开场说明从 1,986 降到 1,459 字节，单请求少 527 字节，同时恢复中文计划提示。`dde6a7c6` 直接验证三种工具视图均有 1–8 目标和三项必填文字各 2–600 字符的限制。
- 增量对照注册工具名相同，消息仍多 50 字节，研究工具仍多 1,076 字节。比较命令返回 1。冷轮不能推断 p95 或整机加速比。保留研究能力、失败项及原判定，不能宣称达到千倍性能。

## 18 和 19 的交互与验收

| 原始要求 | 判定和取舍 | 实现与证据 |
| --- | --- | --- |
| [18 P0.1、P0.2](18-v1.021.md#L13) 同一会话开启和自动路径 | 已接入当前会话工具和右上入口，计划与状态由实际回执产生。保留失败、切页、换项目、取消、关闭后回到普通对话。旧侧栏步骤与第二个树开关淘汰 | `组件/research/{ResearchHeader,researchSession}.*`，`助手/{useResearchComposer,studySubmission,ResearchPlan}.test.*`、`验收/{desktopQuestion,desktopSelection,desktopTree}.ts` |
| [18 P0.3、P0.4](18-v1.021.md#L15) 记忆与关注 | 已接入选择、等待连接、真实生效分层。仓库 URL、明确名称、离线关注、暂停、同步不全和权限差异分开。授权撤回不能凭保存状态复用 | `验收/{desktopMemory,assistantGithub}.ts`，`组件/research/context/ContextManager.test.tsx`、`助手/repositoryReading.test.ts` |
| [18 P1.1–P1.3](18-v1.021.md#L17) 文献、DSH Context 插件和提交历史 | 已接入阅读与筛选、并排或完整视图、草稿恢复、用量时间线和 Fleet。提交图按父提交绘制，缺口和截断不连假边。旧版公开仓库一次 14 请求、接收 582、写入 581，退出码 2 为部分覆盖 | [19 真实仓库](19-v1.021-validation.md#L22)，`研究页/library/LibraryWorkspace.test.tsx`、`组件/chat/insights/ContextInsights.test.tsx`、`研究页/github/CommitHistory.test.tsx` |
| [18 P2](18-v1.021.md#L20) 实机与可靠性 | 待验证新版的全链路。旧版两篇公开论文 9 个位置、两种 24 小时累积、五语两主题两宽度、备份恢复和 7 次树内调用均为有范围的历史证据。部分为离线无模型或回环，不能据此判定线上创新 | [19 公开气象资料](19-v1.021-validation.md#L15)、[隔离验收](19-v1.021-validation.md#L35)、[复现入口](19-v1.021-validation.md#L59) |

## 尚需独立证据的验收项

1. **真实 API 旧题。** 双论文旧三轮均未过，气温 5/6，移速四项对照虽对，却多了无判据的异常排除。保留原 5、6、4 项与额外断言，区分短报告与全文，不以新评分回填旧失败。
2. **未见气象问题。** 17 提议降水、风、温度、海气各 3 道，8 道可答、4 道关键证据缺失，每题 4 个位置。按天气过程和资料家族隔离，同权限、同预算、盲化对照。读数、对象、二者同时正确、整题和单项成本分别统计。7/8 与 4/4 是提议目标。保持独立引文支持率 ≥95%，没有有效分母不能记满分。
3. **诸葛三个案例。** 最后有据的记录仍为 [0/3](15-research-p1.md#L57)。先核实路径、分层大气、逐时近地面、月度参考场、独立降水与海洋原始资料的版本和覆盖。先封存候选，再核对参考结果。共同要求无退步、有新增的可复核价值且通过迁移，才能进入后两题。参考结果包不可作输入。
4. **独立运行环境。** 单列当前 Windows 成品、生产 Slurm 队列终态、真实外部文献库同步和公开 API 配额下的恢复。重放、合成、Linux 脚本、真实作业与独立评审各自保留分母。不得从旧版通过记录推导新版通过。
