# 03 · 上下文洞察与管理

> 当前交接以「2026-12-27 复核和聚焦交接」为准。当前 03 聚焦 586 项通过，01 公共套件 18 项另计。独立树管理只读，02 单读取消和 07 最终装配仍待处理。整仓检查未全部通过。

## 可用路径和边界

工作树 `E:/mimo/cloudspire/.superpowers/worktrees/research-03-insights`，detached HEAD `137d22aef81f8be1f52b02f00799e8a86703d6c6`。变更留在本树，没有创建或切换分支、提交、推送、合并、发布。开工时复用中断初始化的同名树，先用临时索引核对已检出的文件，保留原空锁及零字节文件的副本，仅补缺后验证基线干净。主树、01 和兄弟树只读。01 的六份公共源码与测试副本单列。

从**本地桌面**打开有记录的会话，在输入框原 Context Usage 入口查看普通用量。点击“上下文洞察”，再明确开启“为本会话开启洞察”。首次进入控制页只查选择。普通悬停、打开普通弹层、其他服务器或 H5 都没有研究接口请求。登录态来自现有本地桌面宿主。未选 memory 时按普通模式工作。

- **当前窗口**复用原仪表、阈值和检查结果。展开消息、工具、Skills、MCP、文件等明细。构成各页 50 个条目，整类合计不随翻页改变。最近一次读数、当前进程或会话累计、记录中的主子 Agent 用量分列。窗口估计与明细各自有口径。活动会话共用原用量轮询，空闲后停，手动刷新先复核选择。
- **请求时间线**按记录位置翻页，搜索已载入数据，选择事件查看计量、轮次变化、重试、异常、工具和压缩。点“查看原文”才用 trajectory 定位器读正文。主会话有准确 UUID 或已加载的工具目标才提供聊天跳转。另选 trace 才读现有文件，禁用或缺失会说明，无自动启用、无生成。跨页未加载的记录不参与推算。
- **多 Agent**只连有结构化证据的边，可下钻子记录。**跨会话看板**明确读取本机最近会话的有界样本，按浏览器时区展示今日、近 7 天、近 30 天、可切换的 7/30/90 日趋势、热力、模型、项目与费用排名。没有可用的 LocalIndex 时显示未就绪。不会为了看板创建或修复索引。
- **片段管理**在 03 独立树中明确只读。07 合入 02 且用户另选 `memory: 'billion-context'`、已生效并可用后，才能搜索、按交流组选择 1～32 个引用、置顶、取消、归档、恢复、生成并查看局部压缩预览、应用原预览。一个交流组内有多条固定证据时，先确认取消影响的实际条数。可核对计划、最近交付和召回，缺失证据保留未知。03 从不改 transcript、不拆配对、不自行生成摘要。
- 关闭开关立即卸载增强视图并取消工作。Esc 或关闭弹层只退出本次查看。切会话、换服务器或凭证、断线会中止并清空当前视图。单树选择留在当前服务进程，按会话及授权范围隔离，重启恢复关闭。普通窗口始终可用。未改 Runtime、模型请求、记忆设置、项目配置、数据库、工具或 Skill/Workflow 注册。没有新增自动任务、常驻扫描、上传或模型费用。

## 调研依据与取舍

以 01 的 `00-research.md` 至 `05-acceptance.md` 及 `prompts/03-context-insights.md` 为入口。以下用于核对机制和边界，无复制代码、下载数据集、部署外部服务或引入依赖。

| 资料和版本 | 本次借鉴与限制 |
| --- | --- |
| [dsh-context 0.100.1 · timeline](https://github.com/bowenliang123/dsh-context/blob/3c1704ffbc7bef77ae575cdf4262256cf9f0ceaa/src/host/timeline.ts)、[backfill](https://github.com/bowenliang123/dsh-context/blob/3c1704ffbc7bef77ae575cdf4262256cf9f0ceaa/src/host/backfill.ts)、[fleet](https://github.com/bowenliang123/dsh-context/blob/3c1704ffbc7bef77ae575cdf4262256cf9f0ceaa/src/host/fleet.ts)、[foldMetering](https://github.com/bowenliang123/dsh-context/blob/3c1704ffbc7bef77ae575cdf4262256cf9f0ceaa/src/host/foldMetering.ts)，Apache-2.0 | 按请求、分桶计量、回填水位与显式委派。其 seq 不能作为本仓消息版本。[#339](https://github.com/bowenliang123/dsh-context/issues/339) 的约 1.6 万事件、35 MB 与数秒日志间隔说明全量回填风险，日志间隔不能当渲染 CPU 耗时。这里有界读取，原文另取。 |
| [dsh-context-manager v0.2.2 · manager](https://github.com/SkanderBog/dsh-context-manager/blob/v0.2.2/src/manager.mjs)、[inspection](https://github.com/SkanderBog/dsh-context-manager/blob/v0.2.2/src/inspection.mjs)、[兼容问题 #11](https://github.com/SkanderBog/dsh-context-manager/issues/11)，MIT | 参考分组、输入指纹、TTL 和有限预览缓存。外部内部钩子存在版本耦合，可选摘要需要模型预算。Cloudspire 由 02 负责引用、窗口校验和一次性应用，03 不猜分组、不启用模型。 |
| [Phoenix traces](https://github.com/Arize-ai/phoenix/blob/main/src/phoenix/server/api/routers/v1/traces.py)，查阅时发布版 arize-phoenix-v23.3.0，Elastic License 2.0 | 参考 parent_id、游标、独立详情。仅在本地已有链路中追溯，不接外部收集器。 |
| [Langfuse 计价](https://langfuse.com/docs/observability/features/token-and-cost-tracking)、[#10592](https://github.com/langfuse/langfuse/issues/10592)、[#12306](https://github.com/langfuse/langfuse/issues/12306)，v4.105.0，主体 MIT/Expat，EE、第三方例外 | 输入内嵌缓存与独立计量混用会重复收费。先辨别字段含义，缺分项不补齐，估计价保留版本，真实外部账单不作推断。 |
| [OpenTelemetry semconv 1.46.0 GenAI](https://opentelemetry.io/docs/specs/semconv/registry/attributes/gen-ai/)，Apache-2.0，相关属性已迁移。[AgentTrace v2](https://arxiv.org/abs/2603.14688) | 输入可能已含缓存。依赖需要结构化证据。只取语义和论文方法，不打包或执行上游采集器。 |

### 本仓真实路径

`src/server/api/sessions.ts` 的 `get_context_usage` 控制请求走 `src/cli/print.ts` → `src/commands/context/context-noninteractive.ts` → `src/utils/analyzeContext.ts`。保持 `estimateOnly`，首取 `/api/sessions/:id/inspection?includeContext=1&contextOnly=1&summaryOnly=1`。仅有摘要时 Messages 是占位，不能据它填分类。完整检查的公开构建可能只给系统提示和工具大项，逐项明细依赖采集，绝不解锁内部开关。`src/utils/tokens.ts` 以最后读数和尾部估计计算窗口。压缩检查点不作供应商实报。按 `query.ts`、feature gate 和生成 stub 核对过 collapse、snip 及缓存微压缩，未启用这些路径或假定它们能执行。

SessionService、activity、LocalIndex 部分聚合已经把缺字段补零，无法反推原始分母。沿用 LocalIndex 发现会话、现有有界历史读取器、trajectory 投影、会话原文 API、使用计价函数和图表，只有需要保留缺测或按本地时区重算时才折叠有界记录。trace 文件由现有服务定位，不构建额外投影。没有额外长流程或工具调用，故不再另建 Agent、Skill、Workflow、权限策略和存储。

## 传输、计量和资源上限

| 接口或字段 | 03 行为 |
| --- | --- |
| `GET /api/research/selection/:sessionId` | 本树只提供 insights，返回 v1、sessionId、revision、available 和 01 规范化选择。内存最多 128 项，换授权或源文件、淘汰、服务重启会失效。 |
| 同路径 PATCH | 仅 `{module:'insights', value:boolean, expectedRevision, requestId}`，JSON 最多 2,048 字节，拒绝额外字段。最近一次相同意图重试返回原选择，同 ID 异参或旧 revision 冲突。关闭同时撤销旧 signal、分页游标。 |
| `GET /api/research/insights/:sessionId/events` | 必需 revision。view 取 timeline、trace、agents、snapshot，默认 timeline。limit 默认 50、最大 100，agentId 仅用于子时间线和对应快照。64 个随机续页键绑定授权、view、agentId、limit，变化返回 409。agents 是有界树快照。timeline 的 sourceRevision 取会话、选择修订、Agent 和既有文件版本的组合摘要。拼页版本不同则拒绝，按需读原文时在现有 trajectory 行接口调用前后分别取 snapshot 复验。文件版本由设备、文件号、大小、纳秒修改时间和纳秒状态变更时间决定，普通追加也会要求刷新，未对全文做哈希。子时间线另含主记录和沿显式 owner 链取得的至多 3 个祖先的身份、版本及链缺失状态。快照仅复核父链元数据和版本，不为原文前后检查反复解析父记录。 |
| `GET /api/research/insights/stats` | `scope=recent&sessionId=…&revision=…&timeZone=…`。通过 isSessionScopeReady 检查，再从 LocalIndex 取至多 100 个会话，排除归档。按指定日历生成最多 366 天和 1/7/30 自然日合计，30 天会话、项目、模型按费用或量排序。最多复用 2 个授权下的日和模型分项小计，30 s 惰性过期。每次重新验证可见范围、文件版本、读取权限与子记录目录。历史归档标记或索引可用性变化拒绝返回。 |
| 授权 | 沿用本地认证，额外要求 local-trusted、非 remoteBrowser、已授权本地访问和渲染器请求模式 cors。Fetch 元数据仅为补充。路径经 SessionService 定位，校验配置根、项目映射修订、真实路径、文件身份及会话范围，读取前后重验。响应 no-store，私有查询不进 URL。错误不带文件名和原始数据。旧接口、凭证失效、断线不回落到联网服务。 |
| 02 状态 | `GET /api/research/context/:sessionId/state?limit=100&after=0`，事件最多 4 页。管理的 recent 和 plan 独立从新往旧按 32 组翻页，保留本页搜索词，带回 groupOffset，校验 nextGroupOffset 步长、上界 250,000 和同一 revision。老服务无偏移仅显示第一页。选中、操作中或待重试时不翻页。按会话内 sequence 排序和去重，缺页、重传冲突或 revision 漂移，先取普通 inspection 再重读。明确轮转的起点仍标不完整。兼容 recent、plan、lastRequest 扩展。候选最多 128，取 02 给出的有版本 EvidenceRef，不从聊天文本或相邻时间合成。核对 scopeId、sourceId、groupRef、plan.memory.kind、anchorCount 和版本，同组保留原始证据，冲突时停用操作。 |
| 02 写和读预览 | `POST …/commands` 走冻结严格联合。新动作先重验 selection 及 state，带 sessionId、expectedRevision、requestId，非应用动作带 refs。仅在结果不确定时允许人工原样重试同一命令，应用动作只带 previewId 及公共字段。先 `GET …/previews/:previewId` 取得完整预览，校验修订、所选集合覆盖、嵌套引用范围、过期时间和回执修订推进。改选、断线、冲突、过期后不沿用。预算、可见链、工具配对、一次性消费由 02 权威校验。 |
| 计划与实际 | 展示下轮 plan 与上次 lastRequest 的窗口、召回、预留、实际总输入及差异。lastRequest.input 已包含缓存。关联要求同一主请求 ID 与 recall/offload/fallback 事件，找不到时明确未证实。时间线只对唯一标识关联。已写入时间线的用量、独立 proxy trace 和 02 记录不能相加。 |

- 请求键沿用 `usageRecordKey`，加入 attempt 并在缺标识时回退 UUID 或作用域与字节位置。按记录重放合并分片，拒绝 synthetic、fork 继承与父链重复。trace 用自身 ID，保留完整终态，缺尾包时不猜最终输出与价格。工具计 UTF-8 字节，重复工具 ID、批量返回或不唯一的子目标不会凭时间补边。工具块到达扫描上限后即使遇到重复 ID 也标部分。仅当所载时间线和聊天中工具定位均唯一时提供跳转，冲突时仍可回读原文。
- 缓存命中率为已知读量之和除以同一批可计输入的 `uncached + read + write` 之和，不含输出。规范化 transcript 已在 `src/server/proxy/transform/usage.ts` 扣除嵌套缓存。原始兼容接口的输入含缓存时先扣后分桶，cache_creation 总值与子 TTL 不叠加。四项齐全才计总 token 和明细，只有输入三项也可计命中率。空对象、全零占位和不可能的分项保留为未知，真实显式零按证据显示。成本沿用 `modelCost.ts` 与 `usageAccounting.ts @ 137d22a` 估价，标 USD、版本和覆盖率，未知模型保留缺价。压缩只用窗口证据或可核验的 microcompact 节省，不把摘要调用消耗当压后窗口。 读 `usage.iterations` 只增加有独立用量的 advisor_message，按主请求及序号去重，最多 32 个。单列模型并进入会话与看板，不增加主窗口。主 message 不重复算。
- 时间线每页读取预算 1 MiB、500 行，响应至多 100 个事件，每事件最多 32 个工具、64 个定位范围、256 个预览字符。保留到 1,000 个事件时换页，虚拟列表，按需正文最多显示 65,536 个码元，截断有提示。每个会话或子记录统计扫描尾部至多 2 MiB，每次整体 32 MiB、50,000 行、64 个子记录，每个会话最多 32 个子记录。每文件工具表 2,048 条、计数键 8,192 个，目录最多遍历 512 项。被截断或缺测会标记部分，聚合无后台预热。

## 文件清单与共享差异

03 交付 57 个文件（23 M、34 A），含本说明。M 为基线文件差异，A 为未跟踪新增文件。请 07 按所有者文档逐处合并共享注册，保持现有功能。生成物不属于交付。

~~~text
M desktop/src/api/client.test.ts
M desktop/src/api/client.ts
M desktop/src/components/chat/ChatInput.test.tsx
M desktop/src/components/chat/ChatInput.tsx
M desktop/src/components/chat/ContextUsageDetails.tsx
M desktop/src/components/chat/ContextUsageIndicator.tsx
M desktop/src/dev/ComponentGallery.tsx
M desktop/src/features/tokenUsage/TokenHeatmap.test.tsx
M desktop/src/features/tokenUsage/TokenHeatmap.tsx
M desktop/src/features/tokenUsage/TokenStreamChart.test.tsx
M desktop/src/features/tokenUsage/TokenStreamChart.tsx
M desktop/src/features/tokenUsage/heatmapModel.ts
M desktop/src/features/tokenUsage/usageModel.ts
M desktop/src/i18n/locales/en.ts
M desktop/src/i18n/locales/jp.ts
M desktop/src/i18n/locales/kr.ts
M desktop/src/i18n/locales/zh-TW.ts
M desktop/src/i18n/locales/zh.ts
M desktop/src/pages/ActiveSession.test.tsx
M desktop/src/pages/ActiveSession.tsx
M desktop/src/stores/contextUsageStore.test.ts
M desktop/src/stores/contextUsageStore.ts
M src/server/router.ts
A desktop/src/api/connectionScope.ts
A desktop/src/api/insights.ts
A desktop/src/components/chat/insights/Agents.test.tsx
A desktop/src/components/chat/insights/Agents.tsx
A desktop/src/components/chat/insights/ContextInsights.test.tsx
A desktop/src/components/chat/insights/ContextInsights.tsx
A desktop/src/components/chat/insights/Dashboard.test.tsx
A desktop/src/components/chat/insights/Dashboard.tsx
A desktop/src/components/chat/insights/Management.test.tsx
A desktop/src/components/chat/insights/Management.tsx
A desktop/src/components/chat/insights/Metrics.test.tsx
A desktop/src/components/chat/insights/Metrics.tsx
A desktop/src/components/chat/insights/Timeline.test.tsx
A desktop/src/components/chat/insights/Timeline.tsx
A desktop/src/components/chat/insights/WindowBreakdown.test.tsx
A desktop/src/components/chat/insights/WindowBreakdown.tsx
A desktop/src/components/chat/insights/contextActions.ts
A desktop/src/components/chat/insights/useResource.ts
A desktop/src/components/chat/insights/viewModel.ts
A plans/research-agent/handoff/03-insights.md
A src/server/api/research/insights.test.ts
A src/server/api/research/insights.ts
A src/server/services/research/insights/access.ts
A src/server/services/research/insights/accounting.test.ts
A src/server/services/research/insights/accounting.ts
A src/server/services/research/insights/agents.test.ts
A src/server/services/research/insights/agents.ts
A src/server/services/research/insights/sample.ts
A src/server/services/research/insights/stats.ts
A src/server/services/research/insights/timeline.test.ts
A src/server/services/research/insights/timeline.ts
A src/server/services/research/insights/trace.test.ts
A src/server/services/research/insights/trace.ts
A src/server/services/research/insights/wire.ts
~~~

### 共享差异逐项核对

| 路径、符号或位置 | 作用和关闭行为 | 复核入口 |
| --- | --- | --- |
| `src/server/router.ts` · routeApiRequest | 添加单个 research 分派，insights 和本树 selection 动态加载，其他子路由 404。普通路径不加载读取器。07 合并唯一 research 分支与选择宿主。 | insights.test.ts、check:chat-contract |
| `desktop/src/api/client.ts` · setBaseUrl、replaceBaseUrl、setAuthToken、recoverDesktopServerUrl、api.patch | 仅值发生变化时轮换 connectionScope 的取消信号。接口或凭证切换后，旧 GET 不跨目标重发，旧端口答复不改变新地址。只合并同一目标的并发恢复，同一桌面宿主的 sidecar 重启允许普通 GET 恢复。PATCH 可传现有请求选项，原签名仍可用。无新请求、无凭证副本。 | client.test.ts、ContextInsights.test.tsx |
| `desktop/src/stores/contextUsageStore.ts` · resetConnection、refresh、release | 连接代数与清缓存、可选 signal、仅取消调用方自己发起的请求。沿用已有 inspection 单飞、摘要和明细序列。按 pickUsedContextCategory 排除预留项，晚到明细沿用最近实时读数。仅对当前请求明确返回 401、403 时清空该会话的读数并中止并发读，延迟答复不能恢复失效内容。 | contextUsageStore.test.ts、ContextUsageIndicator.test.tsx |
| `desktop/src/components/chat/ContextUsageIndicator.tsx` · scope、用量 effect、details、footer、lazy | 本地入口、会话/服务/运行配置隔离、共享用量和恢复焦点。拒绝访问时丢弃统计，已清空的会话停止边界重试，显示不可用，可手动重试。切换服务器后旧组件的点击与 `open()` 均失效。空闲时不新增轮询，紧凑增强面板保留模型名。普通弹窗按原节奏，增强无新后台轮询。开启后用一套明细替换弹层中重复的实时分类，估算仍沿用原条形图。 | ContextUsageIndicator.test.tsx、ContextInsights.test.tsx、Electron |
| 同目录 `ContextUsageDetails.tsx` · footer、ContextCategoryBar | 可选入口槽和拆出的原分类条渲染器，普通视图不渲染洞察主体。 | WindowBreakdown.test.tsx、ContextUsageIndicator.test.tsx |
| 同目录 `ChatInput.tsx` · ContextUsageIndicator 挂载，`desktop/src/pages/ActiveSession.tsx` · ChatInput.visible | 只在可见的输入栏挂载用量组件。工作台占满窗口时与消息区共用可见条件，切到其他标签或轨迹时卸载原 body 弹层，保留输入框与草稿。 | ChatInput.test.tsx、ActiveSession.test.tsx、Electron |
| `desktop/src/features/tokenUsage/heatmapModel.ts`、`TokenHeatmap.tsx` · HeatmapData、cellDetail、提示层和焦点 | 收窄到实际输入字段。可选缺测文案，空白日期不占用洞察 Tab 序列，普通 activity 无须传新参数。 | TokenHeatmap.test.tsx |
| 同目录 `usageModel.ts`、`TokenStreamChart.tsx` · ChartModel、DailyTokens、topModelSeries、rankModels、日期辅助与 Esc | 分离共有排序配色和序列构建。保留原 activity 计量。洞察缺测槽位不读作零，可选 ariaLabel 支持不同日期范围，弹窗内先关图表提示。 | TokenStreamChart.test.tsx、Dashboard.test.tsx |
| `desktop/src/dev/ComponentGallery.tsx` · Context insights | 仅开发画廊复用 Metrics 验证缺测和实测零的主题差异，产品入口无夹具。 | 桌面 ESLint、tsc、构建 |
| `desktop/src/i18n/locales/{en,zh,zh-TW,jp,kr}.ts` · research.insights.* | 五套各 133 个等键本地化条目，共用现有翻译类型。07 按前缀合并，保留其他对话的键。 | 桌面 tsc、五语言窄窗冒烟 |

新增 `wire.ts` 只含纯 Zod DTO 与算术，本地服务器和 renderer 共享，不把文件系统依赖带入前端。所有写入动作使用既有 API 客户端和 01 的 `researchContextCommandSchema`。未新开 Sidebar 页面，沿用 ChatInput 原入口、Modal、SegmentedControl、Switch、键盘/焦点和主题。

### 只读的 01 副本，禁止重复交付

以下 6 个文件物理存在于本树，作为未提交的公共基线。07 仅从 01 取一次。SHA-256 如下。

~~~text
383C6B976DD5C05AAB7295D6478FE75FBD8DB002CAA719C49172E03F52F03777  src/shared/research.ts
BDB1075E3D7FA7758BFE5ACFF6E41773FA405DB802046A7A9DDA5219F69388C1  src/shared/research.test.ts
19D46E2300ED09E9A183E29C4113D01FA2E1D543825A948E0E4A4EA85E5F755B  src/services/research/evidence.ts
1356404458D570FDB6BE85115165BCED4B01E45DB85AE57F081E9DCE50B3067B  src/services/research/evidence.test.ts
FB422FDC68F81A7DED8C5C1F8668D4403882D2A688CC8026D4B94DD86E76A981  src/services/research/run.ts
A4D53E9F818353AD55E4F1A85B593B182C9E2AFF35FFE07D849A439A03BB9A94  src/services/research/run.test.ts
~~~

## 2026-12-27 复核和聚焦交接

本轮范围按用户最新要求收至交接和聚焦复测，无需编译 Windows 版。以下是本轮证据。下方 12 月 26 日的对照、整仓检查和原复现步骤供追溯，不能替代这一版的结果。独立树可以从原入口试用观察能力，正式选择宿主、SDK 联调、权限组合和平台门禁由 07 验证。没有提交或分支操作。

### 对现有能力的加强

- 继续使用现有 ChatInput、Context Usage、inspection 的摘要与详情、trajectory 原文定位、Activity 图表、LocalIndex 列表和 history 读取队列。没有增加相同用途的页面、索引或采集器。原活动汇总缺少逐项缺测标记，不能重算指定时区的日期，故看板只复用它的界面与排序模型。分析只在用户进入相应页时工作。没有新增工具、技能、调度、网络服务或模型调用。
- 实时窗口和剩余以原有效窗口为准，单独显示自动压缩阈值、供应商读数、本地估价、当前进程累计和有界历史样本。手动与自动预留不重复进已用构成，空检查清理旧累计。缺值保留未采集，无适用项单列。保留真实 0 和空字符串的 0 字节。只有所有调用的参数与结果都可测时才给出工具总体积。
- 兼容 protocolTrace v1 及旧录制。识别嵌套缓存读、独立写、TTL 和别名冲突。多段流、暂估起始输出、取消、坏帧、缺终态时不伪造最终输出和费用。trace 只旁证，不叠加到转录计量。混合文本和工具结果复用轨迹投影，保留精确原文位置，多工具不平摊未知耗时，已有重试记录与终态错误分列。
- 多 Agent 沿显式委派或唯一的工具调用及结果关联。缺 owner 且调用 ID 冲突、错误批次、合成工具块不强连。恢复后的新回合不继承旧启动状态。合成 API 错误可作为失败证据，不生成计费请求。已修复子文件不变时主文件、上级或 owner 元数据改变仍能续读旧页的情况。三种变更均先复现再验证旧页 409。
- 看板复用已有趋势、热力图和分段控件。趋势支持 7/30/90 日切换，保持 30 日排名口径，范围切换不重新查询。热力图和图表对未采样日、数值零有不同读屏说明。保留原有 Activity 默认行为。
- 会话不可见或工作台占满窗口时卸载用量入口和 body 弹层，保留草稿。切服后旧组件的点击、快捷入口和可见性事件都不能转发上下文请求，针对迟到端口回复、旧目标挂起阻塞新端恢复、401/403 后空转加载、刷新中断线分别做了回归。撤权时清除读数并停止轮询，手动重试需当前服务仍有效。缺少 02 时仅显示只读说明。
- 02 同一交流组可以含多条已固定事实。按 groupRef 合并选择，保留精确写引用，显示取消影响数。修订、页、引用、同组数量、嵌套预览和回执均有校验。确认框取消发出 0 个 POST。请求结果不确定时只允许用户以原 requestId 重试，断线重连不自动重放写入。

### 真实链路与可复现实验

环境同下方首版，使用项目 Bun 1.4.3、Node 22.21、Vitest 3.2.4、Electron 42.7.0、Windows x64。测试在本树独立依赖副本、每组临时 HOME 和 CLAUDE_CONFIG_DIR、合成记录和回环服务下运行。隐藏 Electron 通过仓库 Vite 配置挂载真实 ChatInput、store 和 API。窗口只允许本机 UI、测试 Server 和本地内联资源，禁用模型授权和真实配置。项目要求的 ego-browser 在本机不可用，采用真实 Electron 窗口，未借用日常浏览器资料。临时桥、合成数据、测速脚本、截图、日志和工具副本不交付。脚本化复现见本节及下方复现章节。

1. **运行中的普通会话**。通过 SessionSocket 发起仓库 mock-sdk-cli.ts 的一轮模拟，在普通入口检查 summaryOnly，再明确单开 insights。实测 27,000 / 200,000，剩余 173,000，系统提示 6,800，消息 2,400，Skills 3,000，MCP 类别 5,900，展开 mock_tool 为 144。类别与单项估算有差额时分别显示。模拟 CLI 未提供阈值，界面保留缺测。关闭后普通用量仍可读，跨过 3 s 轮询周期无新增研究请求。15.93 s，供应商尝试、受保护路径变化均为 0。
2. **恢复会话与大列表**。真实回环宿主加载 4 个项目、100 个主会话各 100 轮和 1 个独立子请求，摘要 13,629 / 200,000。最终布局冒烟 44.68 s，460 × 710 下五语言明暗模式、键盘 End、加载上一页、End 到 200、Home、原文前后快照、缺少 trace、热力和范围切换、会话切换、隐藏、撤权及恢复通过。第 200 行时保留 11 个列表项 DOM，模态宽度 410 / 410、页签 352 / 352。没有外连或模型尝试，受保护路径变化 0。
3. **02 实现的测试桥**。仅测试只读导入兄弟树 handleContextApi、ContextHost、ContextEngine、ContextHistory 和 ContextLedger，使用临时账本、合成选择宿主和本地计量，memory 另选 billion-context，模型 authorized=false。101 个交流组，包含同组两条固定证据和 32 组翻页。真实桌面执行取消置顶、置顶、再次取消、归档、恢复、两次预览、一次应用、恢复，7 个 applied、2 个 preview。期间改变修订，旧预览在 POST 前被阻止，应用成功 0，重新预览后才成功。原文逐字节未变，42.15 s。测试桥验证了实际 02 读写处理器及 03 界面，尚未验证 07 最终装配和下一轮 SDK 真发包。取消读取的问题见末节第 6 点。
4. **本轮没有更改模型路径**。上述本地测试的供应商尝试为 0，普通悬停和打开用量的研究请求为 0。首版四组模拟发包字节、工具 schema 和断点对照留在下方。本轮未重跑整套四组发包，不能从模拟结果外推真实供应商费用。

### 看板计量和资源

按首版金样，每组固定时钟、主记录 i=0…99，未缓存 1,000+i、输出 30、读 12,000、写 500，子记录取 i=0，34 个主会话用 Sonnet，其余 66 个用 Opus。100 个主会话和 10,001 次请求，合计 135,808,530，缓存 120,012,000 / 135,508,500，88.6%，本地估价 USD 330.284325。价格版本与覆盖数在界面可查，未使用供应商账单。

- 对齐本轮前后两个 readStats 实现，使用同一进程实际读合成文件、同一可控 LocalIndex 列表并执行 statsSchema.parse。14,803,532 B，固定 2026-03-09T19:59:59Z，每个主会话相隔 1 h，同一会话相隔 3 s，America/Los_Angeles。各跑 1 次冷读、10 次预热和 50 次热读，交替先后次序，最近秩 p50 / p95 / 最大值。除浮点相加顺序，逐字段一致。费用最大差 1.103 × 10⁻¹¹ USD，先要求差小于 10⁻⁹ USD 再按 9 位对照。费用排序用同一精度破平，展示保留原估值。
- 有效期最长 30 s 的惰性 LRU，至多 2 个独立授权，每个最多 100 个会话，仅存日、模型数值及文件版本，不存正文、标题、路径、请求 ID、工具内容。归档、配置、时区、选择、真实文件身份、可读性和子目录重新核验。仅完整稳定且无子记录、日期及模型分桶合计不超过 64 个时复用。每批 4 个由既有 metadata 队列控制，按索引顺序扣减原始行数和字节预算。撤销清除，没有后台定时任务或新持久化。

| 有界合成历史 | 冷读 ms | 热读 p50 / p95 / 最大 ms | 50 轮扫描文件 / 字节 | 采样进程 RSS 峰值 B | 累计进程 CPU s |
| --- | ---: | --- | --- | ---: | ---: |
| 本轮前 | 855.72 | 641.92 / 1,059.44 / 1,293.00 | 5,050 / 740,176,600 | 206,675,968 | 31.726 |
| 本轮优化后 | 1,105.71 | 95.39 / 215.62 / 643.79 | 199 / 22,108,844 | 205,537,280 | 11.195 |
| 每轮一个等长改写，部分还原 mtime | 768.32 | 108.91 / 229.84 / 309.63 | 150 / 14,855,600 | 164,331,520 | 11.143 |

复用样本中 1 轮到期完整重读。第三组依次把一个文件首个 1,000 改为 1,010，每 3 次有一次还原修改时间，合计与缓存分母每轮都正确增加 10。单次冷读较慢，同机高负载 10 次补充样本 p95 达 1,158.73 ms，不能据此承诺所有负载都在 500 ms 内。I/O 为正文读取器所计，不包括文件元数据和系统缓存。

- 真实桌面 1 次冷、10 次预热、50 次热，交替先点请求页或看板。从点击到下一帧出现所需字段。入口检查完数字才切页。窗口 194.2 ms 冷，热 87.6 / 183.6 / 197.7 ms。请求页 1,004.5 ms 冷，热 81.0 / 156.1 / 249.0 ms。完整看板 3,583.7 ms 冷，热 171.3 / 719.7 / 1,723.9 ms。看板对应 HTTP 热 123.0 / 666.8 / 1,704.7 ms，尾部主要在接口响应前。看板独立按需开启，完整看板 p95 仍高于 500 ms。单独读取 inspection 摘要热 6.94 / 30.29 / 52.79 ms。关闭后旧 events 和 stats 均 403。50 轮都核对手算总量、分母、费用和请求数。总耗时 75.37 s，渲染进程退出前工作集 173,780 KiB。本批在最后的旧组件隔离和父链修订补强前执行，末版重验了对应功能，不将该批数值当作最后一版重新计时。

### 本轮检查状态

| 检查 | 本轮结论 | 观察结果 |
| --- | --- | --- |
| 同区 Bun 服务与路由测试 | 通过 | 5 文件 51 项，457 断言，23.79 s。包括 7 项独立 Agent 回归和 3 项父链失效回归。 |
| 桌面同区 Vitest 和 V8 覆盖 | 通过 | 16 文件 534 项，170.74 s。含 ActiveSession、ChatInput、真实 API 客户端、入口、图表、管理和五个页签。存在既有 React act 警告。 |
| 前端入口 ESM | 单独复测通过 | 首次与覆盖测试并行超过用例内置 30 s。分开用单 worker 重跑原用例，1/1，测试 10.60 s，进程 13.62 s。仅 Vite 与 jsdom，无 Windows 打包。 |
| 01 冻结公共套件 | 通过 | 3 文件 18 项，192 断言，190 ms。六份文件最终 SHA-256 与 01 和所有权文档一致。 |
| 定向变更行覆盖 | 已测 | 仅计算 03 产品变更中 LCOV 有 DA 记录的行，服务 1,333 / 1,343（99.26%），桌面 2,052 / 2,087（98.32%）。分支、i18n、测试、开发画廊和未报告行不在此分母内。 |
| `bun run check:impact` | 通过 | 185.24 s，63 路径，desktop、server，未阻断，选中下列 9 项。 |
| `bun run check:agent-flow` | 通过 | 回环模拟 SDK 9/9，13.00 s。 |
| `bun run check:policy` | 失败 | 1,186.29 s，606 通过、1 跳过、2 个 5 s 超时。两例单独复测中 APK 附件用例通过，3,000+ 变更路径用例仍超时。 |
| `bun run check:chat-contract` | 失败 | 67.88 s，WebSocket handler 通过，会话模拟 CLI 组 4 个工作树场景超过 5 s 后 Bun 1.4.3 报 segmentation fault，后续桌面分组未执行。 |
| `bun run check:persistence-upgrade` | 失败 | 511.37 s，dataMigration 的内部目录链接超时并遇 EBUSY，teamPlanService 未按时进入 interrupted，sessionCollaborationService 旧消息修订迁移超时。03 没有持久化变更。 |
| `bun run check:desktop` | 按用户范围中止 | 全桌面 ESLint 与 tsc 已通过。进入 Vitest 后曾有一项 Windows 共享锁迁移超时，约 602 s 中止，全量测试和后续构建无完成结论。 |
| `bun run check:native` | 按用户范围中止 | 原生检查已启动，115 s 时在 Rust core 测试阶段中止。未制作 Windows 版、未签名、未发布。 |
| `bun run check:server`、`check:agent-e2e`、`check:coverage` | 本轮未跑 | 按最新范围在聚焦复测结束后收尾。首版曾执行这三项，见历史记录。未跑全量 verify，不作发布结论。 |

当前 03 模块聚焦合计 586/586，01 套件另计。上表保留提前运行的门禁与失败，不能推断所有失败都源于环境。没有以测试替身接入生产，也未用测试结果替代真实模型验证。所有本轮工作都在指定 detached 树中，用户数据、02 源码和其他树未写入。

## 首版实测样本和口径（2026-12-26）

Windows x64，i7-12700H，20 逻辑处理器、16 GB 内存，Node 22.21.0。使用仓库指定 Bun 1.4.3，初轮和部分定向检查另用 1.5.0。独立拷贝相同锁文件的已有本机依赖，Vite 8.0.10、Electron 42.7.0、Vitest 3.2.4。临时 HOME、USERPROFILE、CLAUDE_CONFIG_DIR、AppData、XDG 和 TEMP，清掉真实凭据、停用遥测、自动更新和 dotenv，固定本地工具路径，质量门使用项目沙箱。仅合成工作区、临时 Bearer、本机回环和模拟回复。上游调研、公开工具核对与产品验证分开。未调用在线模型或付费 API。

### 金样、模型增量和真实管理桥

1. 持久回归夹具在 `src/server/api/research/insights.test.ts`。100 会话各 100 个完整请求、重放、额外缺测和压缩记录。每次 12 + 6 + 5 + 3 = 26，实测 10,100 次请求、10,000 次完整计量和计价、260,000 tokens，输入/输出/读/写 120,000 / 60,000 / 50,000 / 30,000，命中 50,000 / 200,000 = 25%，节省 3,000。洛杉矶与上海日期分别 3 月 7 日和 8 日，无当日用量返回 null。另以 250 条记录回读最新 100 条，UUID、请求 ID、正文 100/100 一致。旧游标、跨视图、同 ID 等长改写、主子来源错配另测。
2. 真服务与真 CLI，SessionSocket 恢复同一 12 轮合成历史，四组分别为原始归档基线、关闭、单开、首轮后禁用。每组从普通检查开始，两次用户消息、一次项目内 Read 工具，第一轮读文件再答复，第二轮追问。模拟提供方严格绑定回环，三次 POST /v1/messages，主对话 3 次，压缩、标题、检索、重试、嵌入、子 Agent、count_tokens 各 0。启用条件下两次读前后 timeline 24/29/31 条，主请求 12/14/15，工具 0/1/1。每次 37 个工具，三次合计 system 43,650 字节、messages 35,930 字节、tools 367,530 字节、9 个 cache_control。相对基线其余各组 24 个字段中 18 个原样一致。仅统一临时目录后缀、同长三位运行目录和 cch 五位校验标记后，model/messages/system/tools/max_tokens/thinking/output_config/stream 共 24/24 一致。tools 逐字节相同，未比较设备 metadata。无新增请求、工具或提示字节。各组全过程耗时 33.26 / 33.07 / 26.61 / 34.70 s，含启动与等待，不能当 TTFT。
3. 另以 check:agent-e2e 的真实 CLI lean-profile 捕获比对基线归档。12 对实际请求每对 6 个字段，原样相同 48/72，按同一规则规范临时身份后 72/72 一致，36 个缓存断点。system/tools/messages 总字节 64,074/367,305/33,288。标准首问 27,334/86,233/1,463 与 24 工具，lean 首问 3,340/25,552/911 与 18 工具。基线捕获完成后，附加能力场景清理遇 EBUSY，不能把基线全套报绿。
4. 真 CLI 预热、临时项目 CLAUDE.md 和惰性 Skill、桌面检查。窗口 30,756 / 200,000，剩 169,244，自动压缩约 167,000。最后读数 2,500 + 47 + 28,000 + 200 = 30,747，另有 9 尾部估计。命中 28,000 / 30,700。主记录 12/12、368,964 tokens，命中 336,000 / 368,400。原检查将系统、工具、文件、Skills、消息校正为 3,192 / 27,266 / 18 / 280 / 0，消息明细估计合计 2,000，二者同时可查。无模型请求。另在项目既有约 987,192 字符夹具上观测摘要 816,404 / 1,000,000，启动首取约 5,927 ms，详情约 130 ms，只有一次回环 HEAD 探测。
5. 本机隐藏 Electron 的临时测试桥使用真实 ChatInput、store、客户端、路由和本地 server，只标记桌面环境，不模拟生产数据。覆盖普通入口、切换、翻页、End、搜索和原文、精确聊天跳转、缺 trace、多 Agent、看板、无引擎只读、深色与窄窗、五语言、撤销和切会话。试验期隔离 PATH 限制其他 CLI 探测，初轮清理出现 EBUSY，此后使用受限路径重测。网络断言只覆盖捕获的渲染器请求和模拟模型通道。
6. 另一次仅测试时从相邻 02 只读加载真实 handleContextApi、ContextHost、ContextEngine、ContextHistory 和 ContextLedger，临时宿主组合已独立授权的选择及 IPC，100 组的第一页中 30 组可预览压缩。02 状态协议初轮翻页复测 29.13 s，首页和第二页各 32 组，1 次 groupOffset=32，两页无重复，返回首页后逐项一致。Electron 点击 pin/unpin/archive/restore/preview-compact/preview-compact/apply-compact/restore，8 次命令、查看 2 次、6 条事件，变更预算后旧应用派发 0，恢复成功，原文件未改，额外模型 0。独立树的只读模式没有命令派发。该实验未覆盖最终 07 选择宿主、跨服务部署和 02 真 SDK 下一次发包。

### 桌面与真实服务对照

用同一 HEAD 的 git archive 只读副本、03 关闭、03 单开、03 开启取页后撤销四组。真实 Bun 服务器、现有 mock-sdk-cli、临时本机索引、回环模拟端点、1200 × 820 隐藏 Electron，加载实际 ChatInput。每组 1 次冷读，热态交错轮换，每组预热 10 次、采样 50 次，排序取第 25、48、50 项。主测的全程 280.64 s，时间单位 ms。此轮早于原文复验和管理翻页，两处均不在首屏和看板的调用路径内。

- 同一 UTC 起点，4 个项目，每个主会话 n=0…99 归 n % 4，含 100 轮 i=0…99，时间为起点减 n 小时再减 3 × (99 − i) 秒。UUID 递增，显式 parentUuid。每轮用户一条、助手一条，n 能被 3 整除用 claude-sonnet-4，其他用 claude-opus-4。每条助手末尾重复 30 次 `Local evidence. `，另有 n=0,i=0 的独立子请求。初始记录 15,956,590 B。
- 每次未缓存输入 1,000+i、输出 30、读 12,000、写 500。手算和实测均为 10,001 请求、10,001 完整计量和计价。分项 10,496,000 / 300,030 / 120,012,000 / 5,000,500，总量 135,808,530。读分母 135,508,500，USD 330.284325 为本地价格表估值，缺压缩证据返回 null。此处为合成实报字段，未发生供应商扣费。

| 四组同序 | 进程到健康 / 会话列表可见 / 首次摘要 | 热摘要 p50 / p95 / max | 点击原入口到剩余可见 p50 / p95 / max |
| --- | --- | --- | --- |
| 基线 | 5802 / 10161 / 7564 | 5.65 / 9.67 / 14.64 | 3.4 / 4.4 / 4.5 |
| 关闭 | 2647 / 6844 / 6233 | 5.97 / 9.94 / 12.03 | 3.4 / 4.5 / 4.6 |
| 单开 | 3338 / 15014 / 6344 | 5.62 / 10.04 / 11.45 | 3.5 / 4.6 / 4.7 |
| 撤销 | 1933 / 10500 / 4714 | 5.51 / 11.79 / 31.37 | 3.5 / 4.5 / 4.6 |

- 所有热摘要 p95 < 150。关闭比基线增 0.2771，低于 2。撤销比基线增 2.126，单列保留。撤销后旧授权返回 403，普通摘要可用。基线、关闭和已撤销组在 61 次普通打开中各有 184 次既有 inspection，新增研究请求均为 0。单开组另点洞察，既有 inspection 269 次，读取选择 61 次，事件与看板后台请求 0。所有组模拟上游收到 0 次。
- 单开后从点原入口再点洞察到增强窗口标签和可用刷新控件可见，冷 224.8，热 26.5 / 41.4 / 95.6，低于 500 目标。单开加载 Electron 页面到完成首次交互合计 1,472。独立按需读 100 个事件冷 118.95，热 16.03 / 42.20 / 57.08。全量看板冷 4093.04，热 1040.64 / 1672.94 / 3082.02。看板由用户单独打开，未把它算入窗口交互时间。读数没有覆盖安装包启动速度、实际模型端 TTFT 或供应商到账成本。
- 首次未等待异步建库稳定，基线 / 关闭 / 单开热摘要分别为 9.80 / 20.48 / 81.01、10.48 / 50.36 / 92.86、14.83 / 75.93 / 161.03。关闭回归 29.89 超标，末尾资源输出另遇 BigInt 序列化错误，退出 1。第二批三组摘要 5.43 / 10.90 / 11.43、5.27 / 9.41 / 27.64、5.60 / 22.01 / 198.82，单开交互 22.9 / 31.9 / 39.7，索引尚有写入。表内第三批增加撤销组，热读前轮询库体积连续 5 × 400 ms 不变，再对照各阶段。冷读、建库和热读不可混用。

| 资源 | 基线 | 关闭 | 单开 | 撤销 |
| --- | ---: | ---: | ---: | ---: |
| 服务进程累计 CPU 秒 | 25.05 | 24.69 | 79.91 | 24.95 |
| 服务峰值工作集 MiB | 203.13 | 201.41 | 272.16 | 204.64 |
| 渲染 Tab 峰值 KiB | 120,984 | 129,192 | 168,804 | 128,716 |
| 渲染 Tab CPU 秒 | 1.15 | 1.16 | 2.36 | 1.11 |
| 临时配置目录末值 B | 85,885,016 | 85,882,273 | 86,062,047 | 85,885,117 |
| 数据库及伴随文件 B | 69,923,504 | 69,923,504 | 70,059,464 | 69,923,504 |

单开含额外 61 次按需事件和 61 次看板。热摘要阶段基线和关闭各读 28,672 B、写 0。单开从渲染器结束到按需读取和撤权完成，进程 I/O 增 987,119,042 / 65,926 B，临时配置增 40,954 B，数据库体积不变。进程 I/O 包含管道及网络，不等同于文件字节。另做独立文件审计，初测异步建库期间索引摘要有变化。改为用只读连接观察两库，连续 4 × 2.5 s 稳定、再空闲 15 s 后做 12 次看板。两库 PRAGMA data_version 全程 [2,2]，109 文件中 101 份会话及子记录 SHA-256 前后一致，仅原有 diagnostics.jsonl 增 5,884 B、runtime-errors.log 增 5,642 B。含 11 条既有 api_request_slow（≥1,000 ms），查验没有会话 ID、选择修订或正文。03 未另建索引或写会话，开启时慢请求可触发既有诊断写入。

### 看板优化后复测

CPU 采样中有重复的时间转换、日历归组和键计算。使用单次标准 SHA-256 接口，保持键的值和格式不变。按单个主会话及其子记录复用相同时间的日历结果，每个本地日期只判一次 1/7/30 日窗口。首版没有跨请求缓存、额外持久化、预加载或省略来源复核。另以洛杉矶夏令时、跨月、跨年和未来时间测试 0/1、6/7、29/30、365/366 日边界，两个会话相同时间点各自计数。单进程同一 10,001 请求夹具，3 次预热、10 次采样，优化前后最近秩中位数 646 → 509 ms。

第四批沿用相同四组循环，分别验证 13,629 / 200,000 摘要和完整金样，用时 179.19 s。以下各列为 50 个热样本的 p50 / p95 / max，单位 ms。它在工具定位和看板优化后执行，随后补了检查拒绝处理及构成分页。

| 组别 | 摘要 | 普通入口 | CPU 秒 / 服务峰值 MiB |
| --- | --- | --- | --- |
| 基线 | 5.08 / 9.66 / 51.25 | 3.5 / 4.6 / 4.6 | 24.73 / 204.98 |
| 关闭 | 5.33 / 11.87 / 17.81 | 3.5 / 4.5 / 4.7 | 23.31 / 201.26 |
| 单开 | 5.17 / 10.79 / 13.31 | 3.5 / 4.6 / 199.2 | 57.77 / 271.15 |
| 撤销 | 5.09 / 11.08 / 28.76 | 3.5 / 4.5 / 4.7 | 25.48 / 212.22 |

本批关闭 p95 增 2.215 ms，较目标多 0.215 ms。单开增强交互冷 147.4，热 22.8 / 34.4 / 256.4。事件冷 27.04，热 11.68 / 16.74 / 20.77。看板冷 1603.45，热 481.52 / 894.26 / 1233.00。单开渲染结束后到撤权，数据库保持 69,972,968 B，进程额外读写 987,095,708 / 4,786 B。原始会话记录只读。每轮交替顺序相同，各批背景负载会变化，整机差异不能全部归因于代码。

### 首版低负载对照

全部仓库级长检查退出后，对首版代码再跑相同四组。总时长 106.26 s。普通摘要和增强交互各 10 次预热加 50 次计量。普通和已撤销点击各 184 次既有 inspection，研究请求 0，单开点击 298 次既有 inspection、61 次选择读取、事件及看板自动查询 0。每次都校验 13,629 / 200,000，窗口未用累计统计替代。

| 组别 | 首次启动 / 列表 / 摘要 ms | 热摘要 p50 / p95 / max ms | 原入口 p50 / p95 / max ms | 服务 CPU 秒 / 峰值 MiB | Tab 峰值 KiB / CPU 秒 |
| --- | --- | --- | --- | --- | --- |
| 基线 | 630 / 1753 / 1642 | 4.40 / 6.19 / 6.65 | 3.3 / 4.4 / 4.7 | 17.36 / 214.17 | 121604 / 0.77 |
| 关闭 | 443 / 1956 / 1579 | 4.41 / 6.16 / 6.82 | 3.4 / 4.4 / 4.5 | 15.64 / 217.85 | 134088 / 0.72 |
| 单开 | 426 / 1391 / 1206 | 4.62 / 5.80 / 6.91 | 3.5 / 4.4 / 4.6 | 49.09 / 258.71 | 176020 / 1.42 |
| 撤销 | 619 / 1518 / 1225 | 4.41 / 6.18 / 7.08 | 3.2 / 4.4 / 4.5 | 14.33 / 234.85 | 134860 / 0.64 |

本批关闭热读相对基线 p95 差 −0.036 ms，满足 2 ms 目标。增强交互冷 74.90 ms，热 17.8 / 23.6 / 38.1 ms。事件页冷 27.39 ms，热 13.10 / 16.10 / 16.32 ms。看板冷 640.46 ms，热 548.19 / 623.58 / 630.65 ms。完整看板仍超过 500 ms，保持单独按需和可取消。撤销后旧页 403，普通摘要 5.61 ms。各组模拟上游请求均为 0。热摘要期间基线和关闭进程各读 28,672 B、写 0。单开 61 次事件和看板加撤权阶段进程读 987,196,470 B、写 0，临时配置 86,054,232 B、库 70,096,400 B 均未增长。30 天合计、价格和分母均与金样一致。首版完整看板每次重读可见会话，因此仍需关注 I/O。不能从一组低负载的结果推定高并发下也恒定达标。

## 复现

在 03 树根目录和一个新开的临时 PowerShell 进程执行。先确认根目录、依赖及冻结副本，确保有本机离线工具 Bun 1.4.3、Node、Git Bash、jq、桌面与根依赖。下面为简化的隔离和聚焦复现，测试进程只允许回环。使用只放测试工具的 PATH，终端退出后清理打印出的新建临时目录。切勿删除正常 HOME。

~~~powershell
$expected = 'E:/mimo/cloudspire/.superpowers/worktrees/research-03-insights'
if ((git rev-parse --show-toplevel) -ne $expected) { throw 'Unexpected worktree' }
git status --short -uall
$isolated = Join-Path ([IO.Path]::GetTempPath()) ('cs03-' + [guid]::NewGuid().ToString('N'))
Write-Output $isolated
$bin = @('bun.exe','node.exe','git.exe','jq.exe','pwsh.exe') |
  ForEach-Object { Split-Path -Parent (Get-Command $_ -CommandType Application | Select-Object -First 1).Source }
$keep = 'COMSPEC','SYSTEMROOT','WINDIR','SystemDrive','ProgramFiles','ProgramFiles(x86)','ProgramW6432','PATHEXT','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS','OS','PSModulePath'
Get-ChildItem Env: | Where-Object Name -NotIn $keep | ForEach-Object {
  [Environment]::SetEnvironmentVariable($_.Name, $null, 'Process')
}
$env:HOME = $env:USERPROFILE = $env:CLOUDSPIRE_TEST_HOME = $isolated
$env:TMP = $env:TEMP = $env:TMPDIR = Join-Path $isolated 'tmp'
[void][IO.Directory]::CreateDirectory($env:TEMP)
$env:CLAUDE_CONFIG_DIR = Join-Path $isolated '.claude'
$env:CODEX_HOME = Join-Path $isolated '.codex'
$env:APPDATA = $env:XDG_CONFIG_HOME = Join-Path $isolated '.config'
$env:LOCALAPPDATA = $env:XDG_DATA_HOME = Join-Path $isolated '.local'
$env:XDG_CACHE_HOME = Join-Path $isolated '.cache'
$env:XDG_STATE_HOME = Join-Path $isolated '.state'
$env:GH_CONFIG_DIR = Join-Path $isolated 'gh'
$gitBin = 'C:\Program Files\Git\bin'
$env:PATH = (@($gitBin, "$env:SystemRoot\System32", $env:SystemRoot) + $bin) -join ';'
$env:SHELL = $env:CLAUDE_CODE_GIT_BASH_PATH = Join-Path $gitBin 'bash.exe'
$env:CI = $env:CLOUDSPIRE_DISABLE_TERMINAL_SHELL_ENV = $env:CLOUDSPIRE_SKIP_DOTENV = '1'
$env:DISABLE_AUTOUPDATER = $env:DISABLE_TELEMETRY = $env:CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1'
$env:NO_PROXY = '127.0.0.1,localhost,::1'
$env:HTTP_PROXY = $env:HTTPS_PROXY = $env:ALL_PROXY = 'http://127.0.0.1:1'
$env:BUN_OPTIONS = '--no-env-file'
$env:npm_config_offline = $env:CARGO_NET_OFFLINE = 'true'
$env:GIT_CONFIG_COUNT = '1'
$env:GIT_CONFIG_KEY_0 = 'safe.directory'
$env:GIT_CONFIG_VALUE_0 = $expected
if ((bun --version) -ne '1.4.3' -or (Get-Command agy,gemini,claude -ErrorAction SilentlyContinue)) { throw 'Check test PATH' }
bun --no-env-file test ./src/shared/research.test.ts ./src/services/research/
bun --no-env-file test --coverage --coverage-reporter=text --coverage-reporter=lcov --coverage-dir artifacts/03-next/srv-final --max-concurrency=1 --timeout=20000 ./src/server/services/research/insights/ ./src/server/api/research/insights.test.ts
Push-Location -LiteralPath 'desktop'
try {
  node ./node_modules/vitest/vitest.mjs run --maxWorkers=2 --minWorkers=1 --testTimeout=20000 src/components/chat/insights/ src/components/chat/ContextUsageIndicator.test.tsx src/stores/contextUsageStore.test.ts src/features/tokenUsage/TokenHeatmap.test.tsx src/features/tokenUsage/TokenStreamChart.test.tsx src/api/client.test.ts src/features/tokenUsage/usageModel.test.ts src/pages/ActiveSession.test.tsx src/components/chat/LocalSlashCommandPanel.test.tsx src/components/chat/ChatInput.test.tsx --coverage --coverage.reportOnFailure=true --coverage.provider=v8 --coverage.reporter=lcov --coverage.reporter=text --coverage.reportsDirectory=../artifacts/03-next/desk-final '--coverage.include=src/components/chat/insights/*.{ts,tsx}' '--coverage.include=src/components/chat/ContextUsage*.tsx' '--coverage.include=src/components/chat/ChatInput.tsx' '--coverage.include=src/api/{client,connectionScope,insights}.ts' '--coverage.include=src/stores/contextUsageStore.ts' '--coverage.include=src/features/tokenUsage/*.{ts,tsx}' '--coverage.include=src/pages/ActiveSession.tsx'
  node ./node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1 --testTimeout=20000 src/main.production.test.ts
  node ./node_modules/typescript/bin/tsc --noEmit --pretty false
} finally { Pop-Location }
bun run check:impact
~~~

- 上述 Vitest 命令包含本轮桌面覆盖范围。按 Git 零行上下文 diff 的新增行与未跟踪生产文件的 LCOV DA 相交，排除测试、i18n 词表和开发画廊。服务端来自上述五个 Bun 文件。此计算只衡量定向行命中，不能代替仓库覆盖门禁。
- UI 验证用仓库的 Vite 生产配置构建临时入口，真实 ChatInput、ContextUsageIndicator、stores 及客户端。用 Electron 隐藏窗口、独立 userData 和 preload 的测试宿主标记，拦截除本机测试前后端、data、blob 外的渲染器 URL。服务端用 `scripts/quality-gate/sandbox.ts` 创建新沙箱，seedProviders 为 false，CLOUDSPIRE_LOCAL_INDEX=on，CLOUDSPIRE_TRACE_API_CALLS=0，CLOUDSPIRE_LOCAL_ACCESS_TOKEN 为一次性合成值，CLAUDE_CLI_PATH 指向 `src/server/__tests__/fixtures/mock-sdk-cli.ts`，ANTHROPIC_BASE_URL 仅指向本机拒绝并计数的上游。两端各绑定 127.0.0.1 的空闲端口，把 UI origin 配入 CLOUDSPIRE_TRUSTED_RENDERER_ORIGIN。起 `bun --no-env-file run src/server/index.ts --host 127.0.0.1 --port <临时端口>`，等待 /health 及 100 条会话可见，验证前述 DOM、请求、数据和撤销序列。按实测样本生成文件，每会话用 UUID 和独立 projects 子目录映射。正常关闭窗口与服务，核对 detectUserStateMutations 后清理夹具。
- 发包对照另用 `scripts/quality-gate/agent-flow/execute.ts` 的启动、等待、模拟工具流程及 `scripts/quality-gate/mock-llm` 接收端，将 CLI 换为本树真实入口。第一个回复只给已有项目内 Read，第二个返回合成文本，再发一次用户追问并回复，对比回环请求 JSON。02 测试桥的 handleContextApi 通过 ContextHost 连接临时账本，只在测试中分发 select、state、command、preview，并转发 after、limit、groupOffset。独立版无需这些桥。临时脚本不进产品或交付。可长期重跑的夹具见上述同区测试，07 需在合并宿主补入联测。

## 首版质量结果（2026-12-26，含先前失败记录）

### 定向与真实入口

- 通过。01 公共测试 18 项、192 断言。Bun 1.4.3 对 03 服务和 API 3 个文件 21 项、283 断言，4.20 s。桌面 15 个文件 234 项，69.96 s。定向 LCOV 变更行命中为服务器 1,025 / 1,034（99.13%），桌面 1,779 / 1,817（97.91%）。包含未跟踪新实现，范围见复现说明。新增和受影响的桌面文件单独 ESLint、`tsc --noEmit --pretty false` 通过。项目没有要求独立服务端 tsc，全量依赖附加 strict/noEmit 探查退出 2，5,904 个诊断，03 服务、API 与 01 共享路径匹配为 0，不能声明仓库类型检查通过。
- 通过。03 客户端遍历 01 五项共 32 种组合。关闭的 16 组直接调用五种读取方法，在发送前停止。16 种普通记忆及其他未双开的组合不会发送状态、预览或命令请求。授权组合只验证本模块请求边界，未联装另外四模块。实测过缺接口、错误版本、共享读取、重放、断线、服务端和凭证替换、轮转、切会话、撤权、超时重试、过期预览、拒绝应用、重复 ID、超长工具列表、日历边界与 1,000 条虚拟列表分段。未模拟无法观测的供应商行为。
- 先失败后修复的补充用例包括第 33 个工具块重复 ID 时未标部分、重名工具指向错误的聊天目标、401/403 后旧窗口仍在或继续取详情、关闭选择下直接调用增强客户端仍会发送。普通瞬时故障保留上次读数，明确拒绝后清共享用量、取消同会话未完成读取、退回不可用状态。并行负载下 5 s 的既有热力图提示测试曾超时，单文件 3/3 通过，20 s 定向套件也通过。
- 通过。首版 Vite 临时入口构建 6.14 s，真实隐藏 Electron 回环冒烟 29.37 s，44 次捕获的本机请求。502 × 735 窄窗、主题、五语言、键盘 End 选到第 200 行、缺 trace、同 ID 等长改写在调用 trajectory 前被拒绝、刷新回读与 UUID 跳转、无 02 只读和切换退出均符合预期。首版 02 桥 21.66 s，仍为 32 + 32 不重叠、8 命令、2 次预览、旧应用 0、模型请求 0。`conversations.test.ts` 的 WebSocket 回环会话夹具使用模拟 SDK CLI，/context、inspection 和大图等 3 条相关用例单跑通过，37 断言。此前桌面完整构建 `bun run --cwd desktop build` 通过，366.71 s。仓库要求的临时 ego-browser 技能在本机目录及会话列表中均未找到，使用隔离 Electron。未将 agent-browser 用于临时脚本。

### check:impact 及选择的九项检查

`bun run check:impact` 在沙箱里有一次退出 0 但报告 0 文件，与 Git 不符，未采用。可启动 Git 子进程的临时环境复测为 56 个路径（含 01 的 6 个副本）、desktop 与 server，未阻断。以下为开发期间选中检查的实际运行，耗时含启动、清理。后续 03 修复使用同区回归、构建、隐藏 Electron 和重复选择清单复核。没有把早先的全仓结果换算成最终整套通过。

| 实际命令 | 状态 | 实测和限制 |
| --- | --- | --- |
| `bun run check:policy` | 通过 | 初次沙箱 Git 失败，指定 Bun、jq 和 Git Bash 后 608 通过、1 跳过、0 失败，6,704 断言，715.45 s。 |
| `bun run check:agent-flow` | 通过 | 回环 9/9，15.82 s。 |
| `bun run check:agent-e2e` | 通过 | 1,574.57 s。14 个独立 mock 场景、35/35 主组、回环 221 次、回放 21/21。190 个回放差异提示涉及工具列表和 max_tokens，未改基线。场景名含 live 的仍使用本机模拟上游。 |
| `bun run check:chat-contract` | 通过 | 初次沙箱两项 Git 失败，短路径隔离复跑三套通过，含 139 个会话测试、607 个桌面测试，181.42 s。 |
| `bun run check:persistence-upgrade` | 通过 | 初轮 EPERM，隔离复测全部通过，246.75 s。本模块没有持久化形状变更。 |
| `bun run check:desktop` | 失败 | 3,191.13 s。早期 lint、tsc 通过，Vitest 787 个文件中 777 通过、1 跳过、9 失败。12,855 通过、29 失败、8 跳过。1 个为当时 WindowBreakdown 断言，已修，定向通过。9 文件复测中 5 文件通过，主入口 30 s 超时在最新定向构建挂载通过。仍有 build-macos-arm64、install-macos-unsigned 共 22 个依赖 /bin/bash 的用例和 contrast.test.ts 样式选择器换行匹配失败（Windows 工作区 CRLF）。未改无关平台脚本或主题。 |
| `bun run check:server` | 失败 | Bun 1.5.0 上 print.compaction、main.agentProfileMcp 等清理 EBUSY，约 231 s 后中止。1.4.3 上 print.backgroundTaskNotification 等遇占用，105.16 s 后在 run-server-tests.ts:128 清理中止。补测见下。 |
| `bun run check:native` | 失败 | 早期 ACL 和清理问题后，离线重测 1,405.37 s。Rust 各组 1511 / 20 / 50 / 5 / 177 / 1 通过，Swift 不适用，未新增 stub，sidecars 成功，编译产物 49 通过 2 跳过，Electron 72 文件 1,261 通过 1 跳过，桌面构建通过。临时缓存缺 Electron 42.7.0 Windows ZIP，离线地址 127.0.0.1:1 拒绝下载，正式打包失败。 |
| `bun run check:coverage` | 失败 | 8,014.56 s。5 个分组均不通过，885 行未测，不能读作零覆盖或通过。根组 0/952 有效发现，三域无有效报告。适配器 1,007 通过、2 个超时失败（Feishu 日志测试及未命名项）。桌面 772 文件通过、14 失败、1 跳过，12,860 例通过、47 失败、8 跳过，2 个 worker RPC 超时。 |

覆盖率长检查执行时仍在开发。桌面失败中有 03 的 ContextInsights 9 条、Management 5 条和 contextUsageStore 1 条。日志中分别加载的是 13、18、25 条测试，部分页码及拒绝行为和旧代码一致。不能仅凭日志断定全部原因。所有改动落盘后，在同一临时环境规则下按 coverage.ts 的原始桌面参数 `bun --no-env-file run --cwd desktop test -- --run --coverage --coverage.reporter=json-summary --coverage.reporter=lcov --coverage.reportsDirectory=../artifacts/03-insights/final-desktop-report --testTimeout=20000` 加上述 15 文件选择器重跑，234/234 通过，73.45 s。交集复算与定向结果相同。连同五语词表和开发画廊计为 2,404 / 2,448（98.20%），画廊新增 6 个可执行行没有命中。这是聚焦补证，全仓结果仍为失败。

### 额外诊断与未验证项

- 在 `137d22ae` 的隔离桌面副本对照，原 ContextUsageIndicator 的三个 touch target 用例全部通过，与 03 定向覆盖运行相同，均有 9 条 React `act()` 警告。原 `contrast.test.ts` 在 Windows CRLF 副本复现 `Missing block`。仅将临时副本的 `globals.css` 换为 HEAD 的 LF 原字节（原始 Git 对象校验一致），60/60 通过，4.41 s。未改正式主题或这两份原测试。

- 服务端补测使用临时 run-server-tests.ts 副本，改本地 import、日志、并发降到 2 和 EBUSY 清理重试，未改产品或仓库脚本。7,456.21 s，退出 1。952 个文件，首轮 10,897 例通过、56 例失败，39 文件失败或缺执行证据。03 三个测试文件首轮通过。conversations.test.ts 初次及单文件复测停止推进，检查父进程、测试文件、启动时间及 I/O 后仅结束这次测试子进程，保留退出 255。原 check:coverage 在同一文件遇 afterEach 超时并停滞，核实后也单独终止该子进程。下面是补测器的隔离重试分类，Windows 全跳过也可能被标记为未完成。
- 隔离重跑通过的 12 个文件，首轮仍记不稳定。

~~~text
src/cli/print.backgroundTaskNotification.test.ts
src/cli/print.compaction.test.ts
src/server/services/antigravityFileSnapshot.test.ts
src/server/services/cronScheduler.admission.test.ts
src/server/services/localIndex/coordinator.test.ts
src/server/services/localIndex/scheduledRunReadModel.test.ts
src/server/services/projectDirectories.ioStall.test.ts
src/tools/AgentTool/runAgent.streaming.test.ts
src/utils/__tests__/sessionStorageExit.test.ts
src/utils/permissions/permissions.autoMode.test.ts
src/utils/permissions/yoloClassifier.test.ts
src/utils/sideQuestion.integration.test.ts
~~~

- 隔离重跑仍失败或未完整执行的 27 个文件。

~~~text
src/cli/print.promptSuggestion.test.ts
src/server/__tests__/agents-api.test.ts
src/server/__tests__/conversations.test.ts
src/server/__tests__/mcp.projects.identity.test.ts
src/server/__tests__/searchService.workspaceFallback.test.ts
src/server/__tests__/sessions.test.ts
src/server/__tests__/workflows-api.test.ts
src/server/__tests__/workspace-service.test.ts
src/server/api/__tests__/previewFs.test.ts
src/server/services/market/catalog/catalogSnapshot.test.ts
src/server/services/reviewService.test.ts
src/server/services/voice/sherpa/install.test.ts
src/services/api/claudeBetas.integration.test.ts
src/services/oauth/wireHeaders.test.ts
src/tools/PowerShellTool/powershellPermissions.test.ts
src/utils/authRefresh.test.ts
src/utils/bash/ShellSnapshot.test.ts
src/utils/computerUse/cuHelperDaemon.process.test.ts
src/utils/computerUse/cuHelperDaemon.test.ts
src/utils/computerUse/cuHelperPeerAttestation.test.ts
src/utils/fileHistory.security.test.ts
src/utils/git/projectRoot.test.ts
src/utils/plugins/pluginLoader.portable.test.ts
src/utils/shell/parentProcessGuard.test.ts
src/utils/shellOverride.test.ts
src/utils/task/diskOutput.test.ts
src/utils/workflows/save.test.ts
~~~

本机构建补证在 desktop 下运行 `node ./node_modules/electron-builder/out/cli/cli.js --dir --publish never --config.electronDist=node_modules/electron/dist --config.win.signAndEditExecutable=false`，用已经安装的本地 Electron 产物，104.31 s。仓库根 `bun run test:package-smoke:current` 先因 EPERM，解除沙箱子进程限制后只缺 Windows 图标资源。在未签名临时目录包内用已有 resedit 将仓库图标嵌入本次产物后，同一未修改的静态检查通过，1,168 个文件，5.65 s。未改变构建配置、跟踪的图标、源代码、依赖或发布包。这不是正式 native 整套、安装程序或签名验证。

未跑 `bun run verify`、未被选择的 `check:desktop-ui-smoke`、非 Windows 真机、发布、真实用户历史、供应商与付费模型。没有声称全仓质量门禁通过或可直接交付发布。五模块整合、完整 32 组合跨进程矩阵、最终 02 SDK 后续真实发包与物理断电/磁盘满场景仍交由 07。

## 迁移、退出与回滚

- 03 添加的是进程内选择、短期游标、内存中的分桶汇总与 React 状态。没有新增 settings、localStorage、数据库表、索引、转录或协议持久化字段，无 03 迁移步骤。既有普通检查、来源记录和价格表照常使用。02 的管理账本、恢复、撤销和重启语义属于 02。
- 本树关掉“为本会话开启洞察”即撤销此选择，退出时中止未完成读取，原用量和聊天继续可用。退出弹层只停止本次查看，重启本地服务后本树内存授权归零。03 不会发送切换长上下文的命令。若 02 读取已在执行，仍需注意下文的取消缺陷。已确认的管理变更如需恢复，走 02 的指定片段恢复和回执，关闭观察能力不会撤销已应用命令。
- 集成前代码回退按文件清单逐处撤回 03 的路由、原入口、连接取消、用量共享、图表参数、翻译和新增模块与用例。集成后仅撤回 03 片段，保留其他所有者、01 契约、02 账本、用户原文和所有现有设置。无需自动清库或修复。未执行任何 Git 回滚操作。

## 02 / 07 联调要求

1. **唯一选择宿主由 07 合并。** 03 的 `selectInsights`、`controls` 与 `/api/research/selection/:sessionId` 是独立树可运行的用户开关。与 02、04 同名入口冲突时只留一个 router 分派和一个选择源。不能让先匹配的路由吞掉其他选择，也不能把本树只含 insights 的默认对象整包覆盖其他设置。以 01 的五项独立选择和部分 PATCH 为准。保留 expectedRevision、requestId、过时返回 409 和用户可见的 pending/available。单独挂入 03 的 events / stats 时必须同时让 withInsights 读取同一授权、同一轮换信号，取消旧页并重验凭证与项目修订。
2. **权限和隔离。** 在 02 加入 localRenderer 的共享 API 上下文后统一要求本地桌面、local-trusted、非远程、非 pet/widget、有效本地授权、渲染器请求校验。服务端负责授权，不能单靠 UI 或 Fetch 元数据。保留连接切换的中止信号，校验断线重连、请求中换服务/凭证、归档删除与同名旧文件。管理请求不能转投另一台服务器。明确选择洞察不会授予外网、模型、索引维护或长上下文权限。
3. **02 保留唯一写路径。** 两侧各自持有页面和动作时，确认 02 的 v1 state、事件与交流组两个分页、EvidenceRef 范围和版本、预算与配对保护、命令幂等、预览失效与恢复。07 统一 DTO 后可复用 02 的协议校验，保留旧响应降级。未选 memory、预备中、宿主缺失、不支持的会话和权限撤销均不发送管理动作。不能从选中工具名、摘要或消息 UUID 推导写引用。
4. **真宿主复验。** 用 07 最终桌面 → Server → SDK → 02 → 下一轮最终模拟发包验证 32 种组合、开关重连、过期和撤销、预算更改、恢复和父子上下文传递。对照当前计划、lastRequest 及可验证的请求 ID 和引用，记录不匹配和缺采集。没有关联证据就显示未知。对合并后的普通路径复跑字节、工具、缓存断点、额外请求与 p95 对照，保留不稳定样本。复跑 Linux/macOS 对应正式门禁和 Windows 离线构建检查。
5. **待补采集。** 普通 inspection 的补零字段、没有版本或细项的历史、缺失 trace、没有压后窗口和无显式委派证据时，03 仅展示已知部分。现有录制数据不支持逐次精确成本或供应商账单核验。若将来补采集，由来源模块给出实报字段、明确的包含关系、计价版本、压后窗口或显式关联 ID。避免在普通请求中增加观测提示或自动开 trace。
6. **02 必修的单读取消边界。** 在兄弟树 `src/server/services/research/context/host.ts` 的 `dispatch`，调用方与宿主的取消信号合并后共同参与 valid()。在测试桥内令一个已进入 engine.state 的 GET 取消，响应 499，同时 host.read 的 memory 从 billion-context 变成 standard，修订也改变。建议 02 区分本次调用方取消与授权/宿主失效，验证仅撤销本次读取，其他有效调用和用户明确选择保持。真实权限撤销仍须失效。03 必须继续取消离页请求，不吞取消、不替用户重开 memory。07 需要另在最终网络链路断开连接验证 request.signal 是否传到这里，并检查并发状态读取及预览请求。
7. **07 复核共享 Git 状态读取。** 真实桌面先开启 s1，保留旧输入框组件，再切至另一本机测试服务。点击旧用量入口新增请求 0。触发 document 的 visibilitychange 后，03 的 inspection、research、trajectory 请求仍为 0，原有 `desktop/src/hooks/useSessionGitInfo.ts` 的 refreshOnReturn 仍请求一次旧 s1 的 git-info，在测试服务器返回 404，随后有一次 diagnostics/events。未改 Git 模块。请 07 联合服务切换所有者在完整应用中核对原标签卸载与会话 ID 绑定，避免旧会话请求落到新服务。
