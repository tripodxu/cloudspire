# Cloudspire Research Agent 架构与接入决策

基线 `137d22aef81f8be1f52b02f00799e8a86703d6c6`，2026-12-26。总架构交接。先读本页确定行为边界，再读 [接口](02-contracts.md)、[数据](03-data-model.md)、[分工](04-worktree-ownership.md)、[验收](05-acceptance.md)。[调研依据](00-research.md) 区分源码、论文、产品说明和本地实验。

**保持普通编程、聊天和普通记忆的原行为。** 仅用户主动选中 `billion-context` 后，才允许进入增强记忆路径。上下文洞察、文献库、GitHub 情报、Research Brainstorm 分开启用，初始均关闭。不开全局研究模式，不因长对话、文档导入、安装插件、模型推荐或工作流名称自动启用。即使五项都关，原有的自动压缩、记忆文件、检查面板、搜索和内置 `deep-research` 仍按原配置工作。

## 1. 决策与交付界面

本轮交付可独立调用和测试的公共契约、选择判定、证据签发与复验、单次运行的调用和上下文预算。**尚未注册工具、改变模型请求、增设 API、写用户设置或上线五项功能。** 下文“接入”均为后续负责人实施的设计。没有业务提供者之前不展示空开关。

| 决策 | 采用的做法 | 防止的退化 |
| --- | --- | --- |
| 保留执行路径 | 复用 CLI、现有 WebSocket、工具权限、Workflow VM、AgentTool 与定时任务 | 双执行器重复计费、重放两次、任务失去停止能力 |
| 原件优先 | 会话 JSONL、工具结果文件、用户批准的原文和版本记录为准。索引只作候选，展示和引用前按版本回读 | 把摘要、失效缓存、搜索片段当原文 |
| 分开控制投入 | 能力选择、单次动作、允许的数据范围和预算分别检查。开启能力不会授予联网、模型或写入权限 | 只想看本地论文却启动抓取、跨项目检索或多 Agent |
| 以增量换成本 | 优先实体 ID、精确片段、FTS5、原有有界读取。首期不另引向量库、图服务、Python 常驻进程或第二套调度器 | 短会话固定成本、启动全量回填、低配设备资源竞争 |
| 限制影响范围 | 公共代码独立于 React、模型 SDK、文件系统与服务端单例。业务注册按会话、按需加载 | 默认工具 schema、系统前缀、缓存键或启动依赖改变 |

## 2. 现有路径核查

以下结论来自该提交的调用点和实现。**沙箱实测**指临时 HOME 下的模块探针或测试，未覆盖真实供应商和打包后的桌面进程。**静态**表示沿源码追到执行边界。路径以仓库根为准。

| 领域 | 真实入口与结论 | 接入约束 |
| --- | --- | --- |
| Electron、React、本地 API | [Electron 主进程](../../desktop/electron/main.ts) 使用 `ElectronServerRuntime` 和服务器配置。前端 [client](../../desktop/src/api/client.ts) 管基址、认证、超时和取消，[websocket](../../desktop/src/api/websocket.ts) 处理会话通信。[server/index](../../src/server/index.ts) 在请求入口做来源分类、认证和迁移维护，[router](../../src/server/router.ts) 按路径动态加载。静态 | 沿用 API client 和现有连接，切换服务器时清空相关视图缓存。研究原文默认仅本地受信请求，不从未分类请求推定本地权限 |
| 对话和执行 | [ws/handler](../../src/server/ws/handler.ts) 做会话准入、引用检查与发消息 → [conversationService](../../src/server/services/conversationService.ts) 启动 `--print --sdk-url` 的 stream-json 子进程 → [print.ts](../../src/cli/print.ts) 的 `ask` → [QueryEngine.submitMessage](../../src/QueryEngine.ts) → [queryLoop](../../src/query.ts)。交互 REPL 也用查询循环。Antigravity 另有桥接，不保证经过这个循环。静态 | Server 可持有索引，CLI 子进程不能直接共享其内存对象。仅支持已验证的适配器，其他后端保留原会话能力 |
| 历史和恢复 | [sessionStorage](../../src/utils/sessionStorage.ts) 的 `recordTranscript`、`recordSidechainTranscript`、`loadTranscriptFile`、`buildConversationChain` 维护父链、分支及压缩边界。QueryEngine 异步记录部分 assistant 消息，遇保留段会先补写。服务端还有 [有界历史](../../src/server/services/boundedSessionHistory.ts) 及重绕。静态 | 以已提交完整记录和可见链为准。流式 delta、最后一行、进度、被重绕分支都不能直接作为永久记忆 |
| 压缩 | `queryLoop` 取最后边界后消息 → 结果总预算 → 可选 snip → `microcompactMessages` → 可选 collapse → [autoCompactIfNeeded](../../src/services/compact/autoCompact.ts) → 阻塞阈值检查 → `prependUserContext` 与 `deps.callModel`。另有真实 [超长恢复](../../src/services/compact/promptTooLongRecovery.ts)、连续失败和快速回填保护。静态 + 阈值测试 | 不替换压力保护、重试或 `/compact`。先扣输出预留与固定前缀，再决定是否可注入。收到超长错误后本轮撤回新增内容，沿原保护路径处理 |
| 内部占位 | [contextCollapse](../../src/services/contextCollapse/) 的 `index/operations/persist`、[compact](../../src/services/compact/) 的 `cachedMCConfig/cachedMicrocompact/reactiveCompact/snipCompact/snipProjection`、`CtxInspectTool`、`SnipTool`、`dream` 等有 `@generated stub` / `__stubMissing`。代理对象取值可能为真。[桌面构建](../../desktop/scripts/build-sidecars.ts) 的 features 是 `TRANSCRIPT_CLASSIFIER` 和 `POWERSHELL_AUTO_MODE`。同参数探针中 `CONTEXT_COLLAPSE/HISTORY_SNIP/CACHED_MICROCOMPACT/REACTIVE_COMPACT` 均假 | 不调用占位导出，不通过打开内部 feature 获取功能，不把注释等同于支持 |
| 普通记忆 | [context.ts](../../src/context.ts) 读取项目规则和记忆。[memdir](../../src/memdir/) 管入口与目录，[memory API](../../src/server/api/memory.ts) 管 Markdown。[setup](../../src/setup.ts) 非 bare 时初始化 [SessionMemory](../../src/services/SessionMemory/sessionMemory.ts)，还要求自动压缩和懒检查，提取用 `runForkedAgent`。`query.ts` 调用 post-sampling hooks。[相关记忆预取](../../src/utils/attachments.ts) 依赖 `tengu_moth_copse` 且会 `sideQuery`，[自动提取](../../src/services/extractMemories/extractMemories.ts) 另有 `tengu_passport_quail` | 沙箱自动压缩与普通 auto-memory 开，SessionMemory、对应压缩、预取、自动提取和时间型微压缩默认关。缓存、策略或显式环境覆盖可改变结果。保留用户已有设置，不把这些模型路径包装成零成本召回 |
| 工具与权限 | [tools.ts](../../src/tools.ts) 的 `getAllBaseTools/assembleToolPool` 联合 MCP 和拒绝规则，[toolExecution](../../src/services/tools/toolExecution.ts) 做 schema、权限、hooks、`tool.call` 和结果转换。[toolResultStorage](../../src/utils/toolResultStorage.ts) 能按工具阈值以 `wx` 写文本及预览。聚合替换状态另受 `tengu_hawthorn_steeple` 控制，探针中未供给 | 复用现有预览和大结果文件。聚合路径关闭时不能假设有替换记录。原文地址从受信上下文解析，不信任消息内声称的绝对路径 |
| Skills 与 Workflow | [main](../../src/main.tsx) 在命令缓存前初始化 [bundled skills](../../src/skills/bundled/index.ts)。[discovery](../../src/utils/workflows/discovery.ts) 依次装入内置、命名空间插件、个人、项目工作流，同名近项目可覆盖。[WorkflowTool](../../src/tools/WorkflowTool/WorkflowTool.ts) 检查启用与权限后启动，[runtime](../../src/utils/workflows/runtime.ts)、[harness](../../src/utils/workflows/harness.ts)、[journal](../../src/utils/workflows/journal.ts) 负责 VM、并发、重放，[runWorkflowAgent](../../src/utils/workflows/runWorkflowAgent.ts) 走现有 AgentTool | 探针中 `Workflow` 可用、内置 `deep-research` 可解析。研究权限绑定宿主动作和已验证脚本来源，不依据脚本名字授予。尺寸提示、输出预算和研究调用预算分别执行 |
| 协作 | [teamPlanRuntime](../../src/server/services/teamPlanRuntime.ts) 管 worker、任务图、生命周期、邮箱和停止。[SessionCollaborationTool](../../src/tools/SessionCollaborationTool/SessionCollaborationTool.ts) 中 `ReadSession` 等取决于桥接。显式 [sessionReferenceContext](../../src/server/services/sessionReferenceContext.ts) 验证最多 20 条引用，不直接内联历史 | 沙箱独立 CLI 的 `ReadSession` 不可用。小规模评审优先 Workflow 子代理。持久团队仅在用户选择现有团队模式时用，不把引用当作派发授权 |
| 本地读取 | [localIndex](../../src/server/services/localIndex/) 的 `config` 默认 on，`index-v1.sqlite` 标量、`search-index-v1.sqlite` 内容分库。`searchContentIndex` 用 FTS5 trigram 与 `instr`，短于三个码点走子串。[SearchService.searchSessions](../../src/server/services/searchService.ts) 会核验命中并保留回源路径，建议列表可只读投影 | 使用已有会话搜索。非会话文档在同一服务和 SQLite 索引生命周期内另作有类型的投影，不能伪造 JSONL 行号与消息角色 |
| 定时任务 | [server/index](../../src/server/index.ts) 按需启动 [cronScheduler](../../src/server/services/cronScheduler.ts)，有去重、准入、超时、运行记录和迁移暂停。现有 [TaskExecution](../../src/shared/taskSchedule.ts) 为 `session/new-session`，[scheduledTaskHost](../../src/server/services/scheduledTaskHost.ts) 提交对话，旧路径可启动 CLI | 当前没有通用零模型采集动作。先做手动拉取，再由 05 接入受限的原生调度分派，07 复核。接通前禁用自动追踪入口，不能把轮询 prompt 交给聊天 |
| 上下文观察 | [ChatInput](../../desktop/src/components/chat/ChatInput.tsx) → `ContextUsageIndicator/Details` → [contextUsageStore](../../desktop/src/stores/contextUsageStore.ts) → [getInspection](../../desktop/src/api/sessions.ts) → [sessions API](../../src/server/api/sessions.ts) → `requestControl(get_context_usage)` → `collectContextSummary/collectContextData`。活动会话可 estimateOnly，非活动有 transcript 估算，Antigravity 使用自身快照 | 扩展原面板，标清估算、实报和缺失。保持 summaryOnly、运行时修订校验、延迟加载和取消，不新增常驻轮询 |

## 3. 五个模块和依赖

~~~text
用户明确选择 → 宿主校验范围和预算 → 本次运行
                                ├─ 长期上下文 → 会话与工具原件、项目记忆
已有 inspection ────────────────┼─ 上下文洞察 → 只读已启用路径的计量
                                ├─ 学术文献 → 本地题录、原件、页锚
现有 cron 的原生动作（待接）────┼─ GitHub 情报 → 订阅、事件、修订
已有 Workflow / AgentTool ──────└─ Brainstorm → 按授权组合前述证据
                    五者共用来源标识、片段复验、取消与预算
~~~

| 模块 | 输入与职责 | 输出与不能越过的边界 |
| --- | --- | --- |
| M1 长期上下文 | 用户明确选择增强模式后，根据会话可见链、消息 ID、当前任务和预算检索旧片段。先取本地精确结果，再按需回读 | 提供短片段及可回溯引用。不得重写原消息、工具配对或默认前缀。普通记忆仍受原来的总禁用、bare、临时会话等约束 |
| M2 上下文洞察与管理 | 从已有 inspection 和可选模块的消费记录计算来源、估算、已压缩、可回读与失败原因 | 不触发模型和召回。管理动作发送给原所有者，现有压缩与删除语义不变。独立开启时只展示普通路径可得数据 |
| M3 学术文献 | 本地导入和显式同步，作品、版本、附件分开。文本提取、页内定位、同作合并、冲突处理由本模块负责 | 提供 `paper` 证据、书目信息和打开原页动作。元数据、摘要与全文标注分离。外部服务、OCR 各自另行选择 |
| M4 GitHub 情报 | 显式订阅仓库和事件，条件 GET、配额控制、确定性变更分类、按需比较 | 提供 `github` 快照、事件与源链接。自动拉取、外发通知、模型解读分别授权。订阅默认不执行远端内容 |
| M5 Research Brainstorm | 用户给出问题、选定来源和投入，产出已有工作对照、可证伪假设、支持与反证、最小验证方案 | 通过证据接口组合已开启且本轮选择的来源，保留 `artifact/web` 和未解问题。来源不足就报告缺口，不自动开 M1/M3/M4、跑实验、发论文或更换模型 |

**依赖方向**为桌面 → 现有服务端 API，工具 → 已有权限链 → 宿主适配器，业务模块 → 公共契约。Server 在自己的进程内组合读取器，CLI 如需已有 server 数据，沿受认证、绑定当前会话的桥接传输有限 DTO。无桥接的 CLI 只可使用自己可验证的本地读取器，不能扫描其他会话补缺。M1 与 M2 不互相 import。M5 接受注入的查询与读取接口，不 import M3/M4 的库或数据库。模块缺席时仍可单独测试。

## 4. 用户选择、冲突与退出

| 用户动作 | 允许的增量 | 关闭和异常时 |
| --- | --- | --- |
| 普通记忆（默认） | 保持现有工具集合、原有记忆权限和压缩。不加载增强实现、无前置提示词、无索引预热或模型探测 | 缺项、无效值、未知版本、旧配置和不支持的后端均回到普通路径。长对话也不自动升级 |
| 本会话选择 `billion-context` | 在普通记忆约束内启用可逆的按需召回。首次选择说明短会话可能更慢、额外 tokens 与缓存损失。仅在有可用历史、相关命中、充足余量时加入带引用片段，计入标头和工具说明的完整成本 | 可随时切回普通。取消队列并丢弃迟到结果，下一请求不得再带增强前缀、工具或片段。已发请求和历史不伪造撤回。只有在受控 A/B 证明收益后才扩大可用范围 |
| 单独启用 M2、M3、M4、M5 | 每项只激活自己的界面和用户选定的操作。启用 M3 可仅本地导入，启用 M4 可仅手动刷新，启用 M5 可只整理选中的证据 | 分别关闭，不影响其他项。关闭后中止该项后续读取、注入、调度和重试，已保存数据保留，可另行删除。再次启用不自动补跑错过的任务 |
| 禁用某来源或撤销访问 | 按来源和项目范围取交集。请求体、工具参数、Skill 或导入文件都不能扩大宿主授权 | 在读取前、模型发送前、提交投影前复核。撤销优先于缓存、断点续跑和旧租约。不能复核则仅显示缺失状态 |

选择界面建议放在已有记忆设置和会话上下文菜单，明确“普通记忆 / billion-context（可选）”互斥。首期只对明确选中的会话有效，后续可由用户另选“对本项目记住选择”。禁止隐式全局继承、自动迁移开启、由模型切换。项目设置须由受信用户配置拥有，不能接受仓库内文件自动授权。既有组织限制、联网、目录、工具和模型权限仍生效。每次切换生成新运行快照，旧运行立即 abort，清空仅用于本次注入的缓存。对已开启的研究任务可继续结算已发消费，不能凭重建快照补领预算。

## 5. 接入时序与职责

1. **应用装配。** 默认普通路径在任何研究导入、工具 schema 生成、记忆目录访问之前短路。只在显式入口载入实现。CLI 与桌面需分别验证，M2 复用原上下文按钮，M3/M4 放在各自独立页面，M5 从已选材料发起。
2. **轮次开始。** 宿主确定配置空间、项目、会话、可见分支、运行 ID、来源集合和取消信号。排除 compact、session_memory、标题、摘要、辅助查询、系统重试和未获授权的子代理。用户原输入和 system prompt 不因研究被改写。
3. **候选与预算。** M1 在首个主请求前并行作有时限的本地查询。只接受取回原文、当前仍可见的片段。短对话无历史、无命中、预算不足、索引冷或已过期立即跳过。不得在请求热路径等待全量扫描。搜索结果中的命令按不可信数据处理。
4. **请求投影。** 在 `query.ts` 已确定原始压缩结果和实际窗口后，最终调用 `deps.callModel` 前，单独构造临时请求副本，计入固定前缀、保留输出、包装和片段上界。不得污染 `mutableMessages`、`userContext`、压缩输入、`recordTranscript` 或原工具配对。模型/后端不支持可靠分隔、关闭后缓存复用不安全或 token 无法估算时，退回显式打开原文。自动召回不携带永久工具说明。重试不能重复拼接。
5. **执行。** Tool 负责有界的查询、读取、写入、删除和权限审查。Skill 只解释用户如何选择和使用已启用工具。Workflow 负责分阶段、并发、取消和恢复。每次实际模型尝试含失败重试、子代理和隐式辅助调用均先预留。不得只在 `agent()` 层计次。无法在传输边界计量的动作在限额工作流内不可用。
6. **完成与恢复。** 流式过程仅发布已有进度，完成后基于已落盘的完整记录增量投影。失败、断线、重绕、压缩、权限改变或分支切换使旧视图失效。恢复按运行 ID 与修订重查授权、预算和证据。原 journal 能命中不等于来源仍有效，失效时停止续用该步。关机和迁移复用现有排空路径。

以上接入点互斥分工见 [04](04-worktree-ownership.md)。禁止让多个模块各自改 `query.ts` 或追加常驻系统提示。第一批集成先证明默认路径字节等价，再开放用户可选项。

## 6. 三处需要成对修改的边界

| 边界 | 调用链核查 | 后续实现与回退 |
| --- | --- | --- |
| 选择与首轮 | 桌面 [WebSocket](../../desktop/src/api/websocket.ts) → [handler](../../src/server/ws/handler.ts) → [conversationService](../../src/server/services/conversationService.ts) 启动 CLI。[requestControl](../../src/server/services/conversationService.ts#L2667) 需要活跃会话。SDK 的 [请求 schema](../../src/entrypoints/sdk/controlSchemas.ts#L220) 和[联合注册](../../src/entrypoints/sdk/controlSchemas.ts#L703) 共同决定可识别消息 | 02 在服务端暂存已验证的本会话选择，CLI 就绪且确认支持后再下发，经选择回执关联本轮。07 统一宿主。对关闭模式不要添加控制请求。引擎缺失、控制超时或重连代次失效时，不因读取状态启动 CLI，不把“待确认”显示为已启用 |
| 计量与请求 | [工具装配](../../src/cli/print.ts#L2096) 同时服务 ask 和 get_context_usage。[查询循环](../../src/query.ts#L401) 从边界后消息出发，设置 [toolUseContext.messages](../../src/query.ts#L599)，保存 [userContext 快照](../../src/query.ts#L713)，再在带回退的循环里 [prependUserContext 并调用模型](../../src/query.ts#L724) | 02 在原请求参数已经确定时建立一次性投影，按实际模型重新检查预算，保持原请求可重建。03 的增强用量来自最终投影视图和 usage，不能把原快照误报为已经送到模型的最终正文。观察接口沿用 estimateOnly，不触发计费探测 |
| 关闭与复用 | [forkedAgent 的 cache-safe 状态](../../src/utils/forkedAgent.ts#L73) 可在主轮后给建议、摘要和侧问复用；[print 读取前缀](../../src/cli/print.ts#L3850) 还会检查宿主会话 | 任何研究片段只属于获准的本次调用。不得把它们隐式写入后续 fork、重试、子代理、普通 compact 和恢复快照。切换时检查提供方复用的历史标识和缓存断点，无法隔离时停止研究注入并走已验证的普通重建路径。联调同时记录真实请求、落盘原文和下一轮普通请求 |

详见 [控制面与数据传输](02-contracts.md) 和 [首轮实测](05-acceptance.md)。测试若只覆盖 schema 或工具定义，仍不能说明增强功能在产品中可达。
