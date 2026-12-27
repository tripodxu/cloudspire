# 02 · 长期上下文与 Runtime 交接

工作树 `E:/mimo/cloudspire/.superpowers/worktrees/research-02-context`，基线 `137d22aef81f8be1f52b02f00799e8a86703d6c6`，detached HEAD。保留所有差异在树内，未建分支、切换分支、暂存、提交、推送、合并或发布。仅使用临时目录、合成项目、模拟模型和回环传输验证。公共调研位于相邻 `research-agent/plans/research-agent/`，本交接与 01 的 `02-contracts.md`、`04-worktree-ownership.md`、`05-acceptance.md` 配套。

## 最终交付摘要

2026-12-27 最终复核。默认普通记忆，用户选中增强后，无单轮读取授权的短会话不额外注入提示和工具。聚焦回归 239/239 通过。连续十次有损压缩后，授权自动召回使 27/30 个精确值和末次 6/6 项任务状态出现在请求中，精确值仍未达 95% 目标。按用户要求已停止长测。详见[本轮深度复核](#本轮深度复核)和[最后验证与未完成项](#最后验证与未完成项)。本节下方保留上一轮整体验收数据作为对照。

- 仅在用户为当前会话选择 Billion Context 并收到 CLI 确认后工作。常规记忆保持原样。主动历史回读另需一次授权，切回普通或重启即停止。复用现有原文、权限和工具结果存储，新增模型压缩预算为 0，未加入自动生成式摘要。没有更改其他四项的默认值。
- 包内普通、单轮授权、回普通三次请求的工具数为 36、37、36。最终普通 200 对请求和仅选择短会话 50 对请求均无提示或工具增量。明确授权后增加 1,261 B 工具说明，本地估计 316 token。含图请求保留原产品路径。
- 240 批长史压力测试中两侧各经历十次原生压缩。在故意遗漏精确值的模拟摘要条件下，普通 2/30、另授权并要求精读 30/30 次能看到目标原值。后者多 31 次工具续答，累计估算输入增加约 3.62%。外部历史可检索范围与物理窗口分开计量，未使用真实模型、供应商缓存或费用。
- 运行时和服务端聚焦 212 项通过，桌面同区最终 328 项通过。浏览器、五种语言的 Windows 目录包、打包 CLI 与回环收发通过。选中的十项检查有七项通过。全仓 server、desktop、coverage 未通过。默认 p95 差 +0.281 ms，撤回 50 对 +7.699 ms、独立 200 对 −0.380 ms，尾延迟目标未稳定通过。相同版本的最新数据见[最终请求对照](#最终请求对照)与[仓库检查与差异判定](#仓库检查与差异判定)。
- 03 请从[只读样例和回执](#给-03-的只读样例和回执语义)接入。07 请按[文件清单和共享入口](#给-07-的最小合并清单)逐处合并。未做五模块整机联调、真实服务商或签名安装验证。下方[环境记录](#实验环境与复现前提)包含一次诊断误清理默认浏览器自动化目录中 6 组已失效测试进程元数据的说明。

## 用户路径与权限

1. 本机桌面打开有持久化记录的普通会话。在设置的「记忆」页管理当前会话，或从侧栏目标会话的右键菜单打开「会话记忆模式」。默认普通。只浏览记忆文件、打开菜单、选择后直接退出都不会启用。改动旧记忆文件仍经过原编辑和保存流程。
2. 选择 Billion Context，阅读短任务、图片、摘要和缓存风险，点击仅为该会话启用。选择保存在宿主内存中。CLI 尚未启动时显示等待确认，首次用户消息经 SDK 握手。旧版本、格式错误、未知字段、无本地凭据、权限关闭、精简模式、临时会话、远程客户端、子 Agent、无可用窗口和不支持的后端均不启动增强工作。四个其他选项始终独立且默认 false。
3. 展开管理记录，可固定、取消固定、归档、恢复、预览和应用。预览按完整交流扩展选区，显示本地摘录与估算变化。改动只影响请求视图。原始 JSONL 和已外置工具文件保持原位。主动回读和下轮恢复是两项操作。查看下一轮计划，发送后可看最近一次增强请求的开销与实际用量。
4. 允许下一条消息是独立操作，最长五分钟，限当前模型、会话、项目、进程和一次用户 UUID 及其工具循环。获准后可发送同会话的历史片段、已保存事实和工具结果。写入经现有工具权限流程。撤销、断开 SDK、切换进程、过期、模型变动、拒绝、取消都不能挪用旧授权。本机用户消息入站即取走单次授权，排队后取消、斜杠命令或空文本也会将其作废。若没有收到撤销确认，界面显示不可用。用户再次读取时仅重试同一代的 disable，确认收到或原进程退出后才可返回普通状态。并发读取共用一次请求，不新增定时器。只要同一 CLI 仍在，远程观察、换项目或淘汰空闲宿主会话均不能绕过清除确认。自动继续、定时任务、协作投递、Skill、子 Agent 与模型没有选择入口。切回普通会立即撤销授权并通知 CLI 清理，下一轮恢复原路径。单项选择不会开启外部网络、嵌入、后台任务或额外模型。
5. `ResearchContext` 只在单轮授权且具有可用文本历史、安全输入余量时提供。`search` 按 query 返回原文 handle 与相关工具 ID，可用 cursor 继续。省略 query 时列出已保存引用，按 stage 可筛选目标、约束、进度、失败、决策、下一步或项目知识。每页 5 条，失效原件不返回正文，旧分页与跨筛选游标不能复用。`decompress` 按 handle 和消息块绝对 UTF-16 offset 或 toolUseId 和字节 offset 读取，返回下一偏移或 null。外置文本支持 `view=exact|preview|summary`。摘要仅对当前页做首段、诊断和尾部摘录，精确回读可以复用句柄。`save` 按原文引用保存事实，`update` 的 stage 为 goal、constraint、done、failed、decision、next、project。另有 pin、unpin、archive、restore、preview-compact、apply-compact。模型工具无权修改全局记忆、配置或其他会话。

## 取舍与现有组件

- 原工作集沿用 QueryEngine 和 query 的 messagesForQuery。最近两组、首组、用户原话、明确的任务阶段和指令、未闭合或歧义的工具配对、受保护的块均保留。含图片、文档或不确定的多模态结果时，本项跳过折叠和召回，既有提供商的多模态策略照常生效。自动选择只考虑窗口压力下最近 256 组内足够大的旧交流，优先工具结果，一次最多 32 组。显式固定和恢复优先。摘要最多取最后一条可见答复的 256 个 UTF-16 码元，引用原组，不把有损内容写回。
- `beforeCompact` 复用现有窗口、输出上限、token 估算、阻断线和自动压缩检查。只有投影仍留出输出及至少 1,024 token 或 5% 安全空间且能避免触线时才使用本地减量。未满足、模型切换、权限失效或额度不足时回退原检查。尊重关闭自动压缩的设置。原产品普通压缩和记忆行为保持。增强层模型调用预算为零，未提供生成式摘要开关。没有解锁未实现的 HISTORY_SNIP、CONTEXT_COLLAPSE、CACHED_MICROCOMPACT、REACTIVE_COMPACT 或 SessionMemory 实验。
- 长期原文沿用 `streamBoundedHistory`、`buildConversationChain` 与已有 JSONL。按 SDK 活动叶、项目真实目录、Git HEAD 所在分支、会话和主线程取可见链。仅跨真实 compact_boundary 跟随 logicalParentUuid 回读。原生并行工具修复额外拼回的成员按 SDK 位置和 UUID 单独校验，同长度、同叶也不能把另一条并行返回带入。排除思维、工具参数、内部消息和子线程。首次读最近 64 MiB，增量再允许 16 MiB，超过后重建有界尾部。单行复用 `HISTORY_SEMANTIC_RECORD_BYTES` 上限 8 MiB，至多 250,000 行。已选证据发送前重读对应完整记录和直接后继，跨度上限 16 MiB。较大内联图片保留父边，二进制不参与检索。更大且无法确定父链的记录会中止向上追溯并标为不完整。并发尾部追加时重读一次，替换和缩短仍失效。
- 现有 LocalIndex 的搜索覆盖其他分支，独立 CLI 不能据它推定某片段当前可见。复用现有边界读取器，在授权进程内给可见正文建可丢弃的词项表，不另建数据库、全局向量库或调度器。上限 300,000 项，每次候选最多 1,024 个、2,000,000 个码元。无词项时最多看尾部 128 组中的 128 个单元，剪裁会报告 incomplete。优先精确值、固定项、明确决策与较新更正。包含编号的中英文问句按完整编号匹配，避免把相似前缀当成同一证据。缺少可引用分片的组保持原样，不进入压缩预览。每次自动检索限制 100 ms，超时丢弃该轮增强并取消读取。可检索范围和物理窗口分开，不能由此断言模型能接收十亿 token。
- 复用 `toolResultStorage`、`getToolResultsDir`、`getTaskOutputDir` 和 `generatePreview`。只接受可见的调用与返回配对，普通外置结果从宿主 ID 推导 txt/json，Bash 与 PowerShell 从宿主结构化结果验证文件名、长度和目录。内容里的路径、链接和模型传入的路径都不授予读取权。每次检查文件身份、时间、大小、首个 4 KiB、配对版本和页摘要。普通文件还重新生成原生预览，核对包装头及显示长度，中文或其他多字节预览可能补读第二页。第一次获准回读按 256 KiB 分块计算完整内容 SHA-256，revision 为 `utf8.<文件摘要>.<配对和文件版本摘要>`。缓存最多 128 个稳定版本的指纹，不缓存正文。同一时钟精度内的新文件重新验证，ctime 或 mtime 最近值为整秒时等 2 s，否则等 100 ms 后才可复用。异步新结果在本轮下一次派发前沿 SDK 队列增量读取，不要求打开设置。每页最多 4,096 字节，拒绝无效 UTF-8、纯空白、缺失、过期、软链和不明硬链。Shell 文件自身的 64 MiB 上限沿用原实现。重复页保留独立来源，同请求重复正文只发一次。
- 主轮附加工具的上限为每次授权工具循环累计估算 16,384 token，本地投影未授权额外工具时为 4,096 token。自动摘录每请求最多 3 个片段且受 1,024 token 和剩余空间 10% 双限。临时工具说明、召回、摘要与请求净增量分计，缓存读写使用 API usage，缺失填 null。新工具返回给会话存储的是临时回执。实际请求副本在发送前再取证，不扩散到普通压缩、侧问或子 Agent。项目知识、阶段和持久事实按当前项目及可见会话的原文引用保存。已有用户 Markdown、Skills、Workflow、任务进度和权限策略由原模块管理。没有添加默认 Skill 提示、第二个 Workflow VM、常驻 Agent 或另一个聊天入口。


## 上游核对与设计依据

2026-12-26 调研，只参考行为和论文，未移植上游实现、提示词、模型、数据库或许可证文本。源码链接固定到核对的版本。Issue 是个案，项目实测另列。

- Billion Context 的 [v0.1.219](https://github.com/ranxianglei/billion-context/releases/tag/v0.1.219)（9c4e7d4b）与 [默认分支 601b1cf9](https://github.com/ranxianglei/billion-context/commit/601b1cf958caacb5a1e6426413e83bed02b23dff)（acp-kernel 0.0.246）不同。[许可证](https://github.com/ranxianglei/billion-context/blob/601b1cf958caacb5a1e6426413e83bed02b23dff/LICENSE#L23-L56) 有 MIT 条文及署名和回链要求。[注入实现](https://github.com/ranxianglei/billion-context/blob/601b1cf958caacb5a1e6426413e83bed02b23dff/src/server/inject.ts#L37-L109) 分开提供工具与提示，[旁路请求](https://github.com/ranxianglei/billion-context/blob/601b1cf958caacb5a1e6426413e83bed02b23dff/src/server/side-request.ts#L210-L233) 还要区分辅助调用。[配置中的 50K](https://github.com/ranxianglei/billion-context/blob/601b1cf958caacb5a1e6426413e83bed02b23dff/docs/configuration.md#L1790-L1826) 属于步进参数。[论文 §8.1](https://github.com/ranxianglei/billion-context/blob/601b1cf958caacb5a1e6426413e83bed02b23dff/paper/模型驱动的分层增量压缩-免训练多代上下文管理.md#L255-L299) 在其 16k、32 任务实验里报告自动摘要、BC 和滑窗约 0.39M、0.54M、0.61M，含约 2k 规则的估计。[#1897](https://github.com/ranxianglei/billion-context/issues/1897) 的额外 4,200 token 是特定 OMP 标题请求，[#2500](https://github.com/ranxianglei/billion-context/issues/2500) 的约 4k 来自特定 WebSearch 定义膨胀。均不能换算为当前 Cloudspire 的固定成本或普适分界线。短会话用单独授权和实测约束，不按长度替用户切换。
- 对照 [层级压缩](https://github.com/ranxianglei/billion-context/blob/601b1cf958caacb5a1e6426413e83bed02b23dff/kernel/src/compress.ts#L428-L488)、[锚点保留](https://github.com/ranxianglei/billion-context/blob/601b1cf958caacb5a1e6426413e83bed02b23dff/kernel/src/prune.ts#L331-L403)、[分叉继承](https://github.com/ranxianglei/billion-context/blob/601b1cf958caacb5a1e6426413e83bed02b23dff/src/fork-adoption.ts#L135-L178)、[SQLite WAL](https://github.com/ranxianglei/billion-context/blob/601b1cf958caacb5a1e6426413e83bed02b23dff/src/storage/store.ts#L1-L17)、[历史检索](https://github.com/ranxianglei/billion-context/blob/601b1cf958caacb5a1e6426413e83bed02b23dff/kernel/src/search/types.ts#L1-L53)、[逐块还原](https://github.com/ranxianglei/billion-context/blob/601b1cf958caacb5a1e6426413e83bed02b23dff/kernel/src/decompress.ts#L154-L193) 和 [丢失时的回退](https://github.com/ranxianglei/billion-context/blob/601b1cf958caacb5a1e6426413e83bed02b23dff/src/decompress-shared.ts#L148-L187)。本实现按原始交流验证可见链和配对。读不到原文，返回明确错误，禁止把摘要当原件。[长文件整读](https://github.com/ranxianglei/billion-context/pull/6782)、[孤立工具结果](https://github.com/ranxianglei/billion-context/pull/8677)、[额外模型路径](https://github.com/ranxianglei/billion-context/blob/601b1cf958caacb5a1e6426413e83bed02b23dff/docs/configuration.md#L1373-L1420)、[主动触发](https://github.com/ranxianglei/billion-context/blob/601b1cf958caacb5a1e6426413e83bed02b23dff/src/unprompted-gate.ts#L1-L25) 说明边界和预算应在调用前检查。
- [图片低估](https://github.com/ranxianglei/billion-context/issues/488)、[base64 高估](https://github.com/ranxianglei/billion-context/issues/857)、[多模态回归](https://github.com/ranxianglei/billion-context/issues/9443)、[不自动去图](https://github.com/ranxianglei/billion-context/pull/7916)、[二次冷启动](https://github.com/ranxianglei/billion-context/pull/7981)、[固定前缀变化](https://github.com/ranxianglei/billion-context/pull/3935) 结合 [缓存实现](https://github.com/ranxianglei/billion-context/blob/601b1cf958caacb5a1e6426413e83bed02b23dff/src/stream.ts#L1684-L1712) 说明风险。[Claude 图片](https://platform.claude.com/docs/en/build-with-claude/vision)、[Claude 缓存](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) 和 [OpenAI 缓存](https://developers.openai.com/api/docs/guides/prompt-caching) 计量口径依厂商而异。保留多模态原路径，仅报告相同前缀字节和模拟上游返回的字段。
- [MemGPT v2](https://arxiv.org/abs/2310.08560v2) 与 [Letta Code 0.34.123](https://github.com/letta-ai/letta-code/blob/5cc95e7b97d38497185ef6cc161f267bbf18518f/src/agent/memory-post-turn-sync.ts#L20-L51)（Apache-2.0）区分工作集和档案，后者同步等待上限 8 秒。本任务不增加轮后模型同步。[Mem0 01e71093](https://github.com/mem0ai/mem0/blob/01e71093f862b7a76d83384433f7be3a955da06e/mem0/memory/main.py#L881-L1004)（Apache-2.0）即使 infer=false 仍可能嵌入。[Graphiti 6a2a9daa](https://github.com/getzep/graphiti/blob/6a2a9daa06ea75c8e6f3aec362aba04273db78a9/graphiti_core/edges.py#L83-L103)（Apache-2.0）提供有效时间，需注意 [作用域问题](https://github.com/getzep/graphiti/issues/1676)。本地按可见链约束新旧事实，避免跨库混入。
- [OpenViking c5223ede 会话](https://github.com/volcengine/OpenViking/blob/c5223ededa274ec73caa443c0628e4b1ba3411e4/openviking/session/session.py#L2065-L2133) 与 [分层检索](https://github.com/volcengine/OpenViking/blob/c5223ededa274ec73caa443c0628e4b1ba3411e4/openviking/retrieve/hierarchical_retriever.py#L87-L227)（AGPL-3.0）区分概览、摘要和原件，并处理归档重试。复用本地文件分层读取。[Claude Code 记忆](https://code.claude.com/docs/en/memory) 与 [上下文机制](https://code.claude.com/docs/en/how-claude-code-works)（商业产品公开文档）给出启动加载上限等行为，不能把文档能力等同于本仓的生成 stub。
- [Codex 2c3aa99b](https://github.com/openai/codex/blob/2c3aa99b28a441c46d5ccff3deb0e794d7cef93b/codex-rs/core/src/compact.rs#L445-L474)（Apache-2.0）处理超长重试，[OpenCode 74949959](https://github.com/anomalyco/opencode/blob/749499592f03a9d566f94e3a5feadb7f13cef7a8/packages/core/src/session/compaction.ts#L348-L472)（MIT）跟踪保留边界。[目标丢失](https://github.com/anomalyco/opencode/issues/60663)、[压缩循环](https://github.com/anomalyco/opencode/issues/27924) 和 [lossless-claw 同 ID 换输入](https://github.com/Martian-Engineering/lossless-claw/pull/1262) 是保留目标、验证引用和限制尝试的原因。
- [RLM v3](https://arxiv.org/html/2512.24601v3) 和 [11bca9a7 实现](https://github.com/alexzhang13/rlm/blob/11bca9a755ab7ec62fde89481ca118d3046cea56/rlm/core/rlm.py#L63-L119)（MIT）展示递归调用及尾部成本。[LongMem](https://arxiv.org/abs/2306.07174) 和 [b7f3c6b8 代码](https://github.com/Victorwz/LongMem/blob/b7f3c6b8db7471eb507971451f63f67e21c49ebf/fairseq/fairseq/modules/dynamic_memory_with_chunk.py#L15-L52)（Apache-2.0）要求访问 KV、检索和侧网络。通用供应商接口不提供相同条件，故采用本地检索和显式原文工具。

## 给 03 的只读样例和回执语义

所有路径使用桌面现有本地凭证和 API 客户端。程序不能靠 header 值、会话 ID 或模型输入自行授权。响应为版本 1，成功返回 200 和 `Cache-Control: no-store`。对照 `src/server/api/research/context.test.ts` 的合成状态、严格校验和真实路由，以及 `src/services/research/context/protocol.ts` 的 `contextState`、`preview` 和 `receipt`。公共输入和事件类型来自 01 的 `src/shared/research.ts`。

| 路径 | 约定 |
| --- | --- |
| GET /api/research/selection/:sessionId | 返回 `version, sessionId, selection, revision, available` 和 `pending, authorized, authorizedUntil`。等候 CLI 确认时不能管理或授权。日期为毫秒时间戳或 null。 |
| PATCH 同一路径 | 只接受 `{module:'memory', value:'standard'或'billion-context', expectedRevision, requestId}`。其余项由 07 合并到选择宿主。不会启动 CLI。 |
| POST /api/research/context/:sessionId/authorize | 只接受 `{expectedRevision, requestId}`，使用**选择**修订号。仅在已确认、空闲、无待发消息时操作。授权已被使用或过期时，即便重放授权请求也不会补发。 |
| GET /api/research/context/:sessionId/state | 读取已启用实例，`after` 默认 0，`limit` 默认 50，范围 1 到 100。`groupOffset` 可选，必须是 32 的整倍数，上限 250,000。重复参数、负数、未知字段和不合法 ID 拒绝。 |
| POST /api/research/context/:sessionId/commands | 公共严格联合，必须用**历史**修订号和新 requestId。pin、unpin、archive、restore、preview-compact 带 1 到 32 个完整 refs。apply-compact 只带 previewId，禁止直接写替代正文。JSON 请求不超过 64 KiB。 |
| GET /api/research/context/:sessionId/previews/:previewId | 重新核验引用并标为已看。返回 `version, sessionId, revision, previewId, expiresAt, estimatedDeltaTokens, groups, incomplete`。每组列出被影响的引用与真实摘录。预览最长 5 分钟、32 组、64 KiB，进程只留最近 16 份正文。一次启用中保留最多 4,096 个已成功生成预览的请求号，正文淘汰后也不允许同一个号改成写操作。达此上限时停止新增预览，切回普通并按需重新启用可重新开始。 |

以下是只读取一页的示例。调用方为当前本地桌面，调用前已经确认当前选择启用且就绪。不要在普通模式轮询。切换会话或服务器时应 abort，清空页数据，不复用其他作用域的 cursor。

~~~ts
const route = `/api/research/context/${sessionId}/state`
const raw = await api.get<unknown>(`${route}?after=${after}&limit=25`, { signal })
const page = contextState.parse(raw)
if (page.sessionId !== sessionId || signal.aborted || server !== getBaseUrl()) return
if (page.gap) {
  // 重新取得当前 inspection 和状态，丢弃有缺口的累计值
  return
}
const next = page.nextAfter
const processed = page.events.at(-1)?.sequence ?? after
~~~

- `events` 为当前会话最多 128 条的环形记录，分页正序。消费后记录最大 `sequence`，`nextAfter=null` 代表追平，不代表下一次从零重放。重绕后看不到的旧引用会剔除。不要按 requestId 跨会话聚合。管理分页独立使用 `groupOffset, nextGroupOffset`，每页从最新往前取 32 组和最多 32 条计划。旧响应不带偏移时仅第一页有效。`incomplete` 包含有界读取、分支隔离或当前页非全量。返回 `recent, plan` 供 02 管理。已固定或保存项的可选 `anchorCount` 为完整交流内的引用数 1–32，即使它们不在同一页。取消固定按交流组执行，涉及已存事实、任务要点或多条引用时，界面要求再次确认。旧服务缺少计数时只能以当前页为依据。03 的原有详情和统计仍用 inspection。
- `plan[].ref` 仍是原引用。来源为 `tool-result` 且有可用会话正文时，另给 `groupRef`，必须为同一 scope 和会话的 `session` 引用。精读必须复核原 ref。整组取消固定或恢复时，02 UI 按 groupRef 与近期组去重，再发送可验证的组引用。文件过期不会阻止整组管理，不能借此读回失效的工具文件。老服务不发此字段时不猜测来源。请 03 的整组入口同样处理。
- 预览回执形如 `{status:'preview', revision, previewId, estimatedDeltaTokens}`，预览不推进历史修订号。应用必须先读同一份预览。不同操作用不同 ID。落盘返回 `{status:'applied', revision}`。重投同一写入返回旧成功回执，不再执行。相同 ID 换内容、旧修订、未查看或过期预览返回 409，刷新后再由用户操作。切勿自动重放按钮动作。
- `ResearchContextEvent` 含 sessionId、requestId、revision、sequence、action、deltaTokens、measurement、refs。新操作在持久写成功后发布事件。读预览不写记录。运行事件为 recall、offload、fallback。deltaTokens 是本地请求视图净变化，负数表示减少，不能用实报用量差推断收益。预览没有实报。实时 `lastRequest` 只在当前实例保留最近一次增强测量，重启后为空。tools、recall、summary 分别是序列化 schema、额外回读、摘录的估算，reservedOutput 是预留。input 是有有效 usage 时含缓存读写的输入总量，output 为上游报出的输出。cacheRead 和 cacheWrite 不再相加到 input，缺失一律 null。按 `requestId` 和原有轨迹去重，不叠加估算和实报。
- 400 参数无效，403 本地桌面凭证或来源不符，404 无此对象，409 冲突，413 请求过大，499 已取消，503 不可用或权限/版本不满足。已有错误体为 `{error,message}`，499 可能没有正文。引擎缺席保留普通记忆和原观察入口。03 不应从错误推断“零用量”或尝试启用引擎。

## 持久化、撤销与回滚

- 使用项目已有的 `getCloudspireDir()`。相对位置为 `research/v1/<fingerprint(scopeId)>/context/<fingerprint(sessionId)>.json`。scopeId 绑定配置根目录、实际 cwd、Git 目录与 HEAD、会话文件。分支引用以分支名区分，detached HEAD 区分提交。既有 JSONL、MD 记忆、索引、Bash/PowerShell 输出目录沿用原生命周期。读会话与工具文件前复用 cleanup 的过期日与归档/固定保护判断。02 的固定操作只影响当前请求计划，不延长原件的产品保留期。原件不可见时不能用旧账本恢复正文。
- 未选择时不创建存储。无存储与版本 0 空夹具在内存迁到 v1，只有成功写操作或增强请求测量才落盘。v1 含 revision、按交流组索引的 marks、receipts 和最多 128 条 events。惰性按组存引用、阶段和摘要值，不复制消息、外置日志、选择、临时授权、预览正文或模型凭据。固定同一组内多个事实保留各自的原文引用，上限 32。取消固定按交流组清除。保存的外置原文保留 `tool-result` 引用，按来源重验。会话正文另可得到 `memory` 引用，两者均不能脱离当前可见链独立读取。保存尚未结束的末组时可带 `prefixRows`，旧标记缺省不延续。仅在原有所有行的签名构成当前同一可见交流的精确前缀、组内工具配对闭合时，重验并将原位置绑定到已完成的交流。工具文件版本绑定原问题、调用和配对的返回。新增末尾答复不使原件失效，替换调用或重绕不能借此恢复旧值。
- 单个文件上限 4 MiB。第 4,097 个成功变更时将前 4,096 条幂等回执按内容摘要分段为 `<主文件>.<digest>.receipts`，主清单成为 v2，包含 active v1 与 segments 数组。只读打开时每段验一次内容摘要和重复 ID，热写只读当前清单和活动尾部。兼容的顶层、标记、清单和回执未知字段保留，不向全局 settings 或 localStorage 增字段。文件设备、inode、长度、mtime 与 ctime 组成当前账本标记。打开前后及每次使用前检查身份，替换、损坏或删除时停止增强操作。分段在打开时做完整复验。拒绝未来版本、缺段、越界或丢锁。清单超限会停止落盘，需诊断，不能以空会话重置。使用 `lockGuarded`、同目录独占临时文件、同步、再次授权与原子替换。中断后旧主文件继续有效，完整同摘要孤段可安全复用。
- 新版受信主轮的持久记录可含顶层 `contextScope: "v1.<作用域摘要>"`。这只在有新记录的批次上按需获取，不改模型输入，不增加全局设置，不修改旧行。每次比对实际 cwd、配置根、Git 根和工作树指针、HEAD、会话日志路径。Git 目录出现、指针或模型变动、分支变动会停止旧实例。游离提交用 SHA 区分。作用域读取失败标为 `unavailable`，不阻断原日志写入。旧版不读此字段。只认本会话同一主线程的实际可见祖先。旧的具名分支沿用产品记录的分支名，非仓库沿用旧格式，无法校正过去被 Git watcher 写错的分支标签。旧日志没有标记的 HEAD 行不能作为游离提交的证据。若只是中途切回普通或换分支，在同一目录、同一会话、主线程且有合法物理父指针时，只保留断点 UUID 和父 UUID，不索引该行正文、成员、逻辑父端，也不跨断点拼接工具。回到同一作用域后能接回更早的可核对引用。未知标记、不同目录、无效父端、缺失旧字段会使这一段无法接回。首次单独工作树变更指针且产品的旧 Git 缓存未更新时保持不可用，重新启动 CLI 后恢复判定。
- 只有实际发送了折叠视图的 assistant 记录可在原有写入路径附带本地顶层 `contextProjection: {version:1, fixedTokens}`。旧夹具、负值、未知版本继续采用原估算。可靠的提示仅用于恢复完整工作集时重新计算输入上界，不更改实报 usage，不重新写入旧历史。撤销后即便上一轮有折叠，下一轮也按可能恢复的完整请求检查原窗口。没有对 JSONL 进行批量迁移或覆盖。
- 只在新写的有效压缩边界上，可附加 `contextParallel: {version:1,members,digest}`，最多 256 个 SDK 已选并行成员的 ID，无原文。摘要绑定作用域、会话、分支、边界、逻辑父端和成员及父记录。沿当前父链经过该边界时复验后才重建并行组。旧边界、未知版本、损坏记录和超限组仅使用可确认的父链，缺少证明的旧并行结果可能无法再查。原逻辑父端正好是当前 SDK 末尾且为原日志写入器明确不保存的附加项时，仅在后缀连续可核对的条件下将新边界改指实际已记录的父端，不调整部分压缩用户指定的其他位置。
- 临时授权、模式与可见词表不跨宿主重启续用。恢复同一项目、分支与会话后，由用户重选才能读计划。选择修订与历史修订独立。旧预览、取消的调用与旧会话授权无权进入新一轮。新材料只允许随用户授权的现有工具循环发送。增强视图每次派发复用现有 `ApiAttemptBudget`，从外层剩余额度最多占用一次，禁止 404 非流式回退或 5xx 重试重复发送同份材料。普通请求不分配此预算。工具循环的后续响应是新的主轮请求，仍有实际成本。工具说明缓存仅清除本工具自身的键。
- 产品回滚先切回普通记忆，CLI 收到 disable 后清空授权，随后恢复旧构建即可。旧版忽略新增的可选消息字段和独立目录。保留完整清单与分段以便前向恢复，不要求删除记录、重写 JSONL 或改共享配置。改动未合并，集成时如要退回本项，只撤掉下文 02 的注册、模块与测试，保留 01 公共文件和其他对话的改动。

## 给 07 的最小合并清单

本树独立实现 02 以便端到端运行。07 合并统一选择与总路由时，保留 02 的信任判定、授权有效期、停用确认、按 UUID 入队和控制通道，移交选择状态给唯一宿主。合并其他四项时只改变本次明确选择的值，保留另外四项的实际状态，不把本树单开时的 false 当成覆盖值。不要把其他业务接口转交 02 或降低本地限制。共享文件按差异合并，行号为本树当前文件坐标。

### 已跟踪入口与原区测试（32 个）

| 文件 | 改动处 | 07 核对内容 |
| --- | --- | --- |
| `desktop/src/__tests__/memorySettings.test.tsx` | 6-7, 136-160 | 新增本机测试夹具和当前会话入口回归，保留原文件记忆测试。 |
| `desktop/src/api/client.ts` | 533 | PATCH 同 GET、POST 传递可选 ApiRequestOptions，原参数兼容。 |
| `desktop/src/components/layout/Sidebar.test.tsx` | 120, 281-282, 957-985 | 桌面环境、翻译夹具与目标会话、无后台查询回归。 |
| `desktop/src/components/layout/Sidebar.tsx` | 3, 43, 226, 2601, 2626-2636 | 引入 BookOpen 与共用 hook，挂载弹窗，在会话菜单按 sessionId 打开。 |
| `desktop/src/dev/ComponentGallery.tsx` | 5-7, 457, 525-537 | 引入模式与计量组件、局部展示状态和明暗示例。仅限开发目录。 |
| `desktop/src/i18n/locales/en.ts` | 2756-2829 | 只合入 research.context.* 五语同名键。 |
| `desktop/src/i18n/locales/jp.ts` | 2757-2830 | 只合入 research.context.* 五语同名键。 |
| `desktop/src/i18n/locales/kr.ts` | 2759-2832 | 只合入 research.context.* 五语同名键。 |
| `desktop/src/i18n/locales/zh-TW.ts` | 2756-2829 | 只合入 research.context.* 五语同名键。 |
| `desktop/src/i18n/locales/zh.ts` | 2754-2827 | 只合入 research.context.* 五语同名键。 |
| `desktop/src/pages/MemorySettings.tsx` | 7-8, 54, 247-267 | 复用 SettingsGroup、SettingsRow 和弹窗 hook，会话入口在已有记忆文件视图旁。 |
| `scripts/quality-gate/desktop-smoke/deterministic-cli.ts` | 12-17 | 新增 --research-context-only 分发，原默认桌面流程不变。 |
| `scripts/quality-gate/mock-llm/index.ts` | 32, 51, 70, 100, 105, 112-115 | 导入、场景 ID、列表、选择、未知名称检测与运行 mock-research-context。 |
| `src/cli/print.ts` | 1414, 1727, 3012-3013, 3024, 3133, 3856-3895, 5309 | 标明已有 sdkUrl，持有惰性控制对象。仅非批处理、用户发起、非排队恢复的 UUID 可取本轮值。交给 ask，finally 撤销。控制分支动态加载且不阻塞后续 disable，输入关闭即清理。控制器失活时回传控制错误，禁止宿主保留可授权状态。单条引用不可用仍保留会话。 |
| `src/entrypoints/sdk/controlSchemas.ts` | 220-231, 715 | 新增严格 research_context v1 控制消息及内部联合注册，细分 payload 在按需处理器复验。 |
| `src/query.ts` | 200, 344, 490-494, 518, 622, 720-721, 731, 735-756, 759-760, 796-797, 810-819, 847, 953-955, 981-988, 1018-1019, 1077-1083, 1087-1088, 1137, 1600, 1623 | 可选主轮参数和循环标签。本地压缩前核算减量，普通压缩后清零。每次发送前重核模型、权限、窗口和实际减量。按需换工具执行器、消息副本、signal、单次尝试预算与禁止非流式重发标志。折叠响应记本地估算提示，流式与普通工具执行都走原权限流程。增强请求仅记录流式用量字段是否存在，截断时保留真实答复的测量，发送后结算一次，异常或模型回退时丢弃旧授权并重过窗口保护，清空临时工具。仅增强发包期间监听撤回，调用既有中断和工具配对收尾，finally 解绑。 |
| `src/QueryEngine.ts` | 98, 153, 317-320, 952, 961, 1002-1004, 1616, 1652, 1686 | 可选配置、ask 参数和构造转交。仅可持久化非 bare 的 SDK 主轮附加上下文。为当次记录器传入可选的作用域查询。新增 compact_boundary 落盘前可核对可记录的尾项和并行工具可见性。 |
| `src/server/index.ts` | 1122-1123, 1284-1286 | WebSocket 与 HTTP 分别标记已有本地凭证授权的渲染器，排除宠物与挂件。HTTP 另要求浏览器 cors 请求模式。 |
| `src/server/remoteBrowserPolicy.ts` | 10 | 补可选 localRenderer 字段，无新增远程权限。 |
| `src/server/router.ts` | 122-126 | research 分支先做本地校验，再动态加载 02。07 将其拆到统一父路由中的 selection 与 context 两个子路由。 |
| `src/server/services/conversationService.ts` | 533-537, 3006, 3689 | 按需创建当前实例会话钩子表。SDK 断开或删除时撤销，控制仍用已有 requestControl。 |
| `src/server/ws/handler.ts` | 275, 1038, 1204-1209, 1228, 1687-1692, 6316-6320, 6740 | 增加可信本地连接标志。本机用户消息到达时同步取走一次授权。排队拒绝、斜杠或取消均不能留给后续消息。等 CLI 就绪后核对会话、实例与消息 UUID 并握手。校验队列空闲，远程客户端加入即撤销。 |
| `src/services/api/claude.ts` | 801-802, 3139, 3410 | 可选 disableNonStreamingFallback，用于阻止增强内容在流式失败或 404 创建错误时走非流式重发。原有普通调用、普通压缩即使已有预算也不设置该选项。 |
| `src/services/api/claudeRequestHistory.test.ts` | 103-104, 114, 132-145 | 复用 404 回环 HTTP，覆盖有剩余额度时的原有回退、禁止重放和零额度拦截。 |
| `src/services/tools/toolExecution.ts` | 368-370 | 标准工具池未命中时，仅主轮按名称匹配请求私有工具，再走既有执行链。 |
| `src/Tool.ts` | 165-166 | ToolUseContext 增可选 researchContextTool，避免进入子线程共用工具池。 |
| `src/utils/__tests__/sessionStorageConcurrency.test.ts` | 61-89 | 同一项目原生记录器依次写普通、增强、撤销和读作用域失败的合成消息，再回到普通。核对相同 UUID 不重复写、取消不写标记、原消息未变。 |
| `src/utils/__tests__/tokens.test.ts` | 113-129 | 旧记录、损坏提示、未来版本、完整工作集恢复与真实 usage 不变。 |
| `src/utils/cleanup.sessionArchive.test.ts` | 5, 45-53 | 验证保留期以及已有会话归档和固定保护。 |
| `src/utils/cleanup.ts` | 172-178 | 导出纯读取函数 isSessionFileRetained，沿用已有截止时间和受保护会话逻辑。 |
| `src/utils/sessionStorage.ts` | 1273, 1307-1310, 1356, 1716, 1751 | recordTranscript 和 insertMessageChain 的末尾可选 readContextScope。仅在当前获选的主轮、新写入批次和持久化开启时求值，分支标签不能区分游离提交时使用。失败只把这批记录标记为本项不可用，不影响旧写入者。 |
| `src/utils/tokens.ts` | 312, 344, 346-353 | 有可信格式的折叠标志时按还原视图估算上界，实报计数和其他会话计算不变。 |

### 本项新增（35 个，含本交接）

- `desktop/src/api/researchContext.test.ts`
- `desktop/src/api/researchContext.ts`
- `desktop/src/api/researchContextManagement.test.ts`
- `desktop/src/api/researchContextManagement.ts`
- `desktop/src/components/research/context/ContextManager.test.tsx`
- `desktop/src/components/research/context/ContextManager.tsx`
- `desktop/src/components/research/context/SessionMemoryDialog.test.tsx`
- `desktop/src/components/research/context/SessionMemoryDialog.tsx`
- `plans/research-agent/handoff/02-context.md`
- `scripts/quality-gate/desktop-smoke/research-context.ts`
- `scripts/quality-gate/mock-llm/researchContext.ts`
- `src/server/api/research/context.test.ts`
- `src/server/api/research/context.ts`
- `src/server/services/research/context/host.test.ts`
- `src/server/services/research/context/host.ts`
- `src/services/research/context/__tests__/context.bench.ts`
- `src/services/research/context/control.test.ts`
- `src/services/research/context/control.ts`
- `src/services/research/context/engine.test.ts`
- `src/services/research/context/engine.ts`
- `src/services/research/context/history.test.ts`
- `src/services/research/context/history.ts`
- `src/services/research/context/ledger.test.ts`
- `src/services/research/context/ledger.ts`
- `src/services/research/context/projection.ts`
- `src/services/research/context/protocol.ts`
- `src/services/research/context/__tests__/toolOutput.bench.ts`
- `src/services/research/context/toolOutput.test.ts`
- `src/services/research/context/toolOutput.ts`
- `src/services/research/context/transcript.test.ts`
- `src/services/research/context/transcript.ts`
- `src/services/research/context/turn.test.ts`
- `src/services/research/context/turn.ts`
- `src/tools/ResearchContextTool/ResearchContextTool.test.ts`
- `src/tools/ResearchContextTool/ResearchContextTool.ts`

### 01 原样副本（只读，不重复交付）

以下文件从 01 未提交树同步，SHA-256 与绝对路径来源一致，由 07 仅纳入一次。

| 路径 | SHA-256 |
| --- | --- |
| `src/shared/research.ts` | `383c6b976dd5c05aab7295d6478fe75fbd8db002caa719c49172e03f52f03777` |
| `src/shared/research.test.ts` | `bdb1075e3d7fa7758bfe5acff6e41773fa405db802046a7a9dda5219f69388c1` |
| `src/services/research/run.ts` | `fb422fdc68f81a7ded8c5c1f8668d4403882d2a688cc8026d4b94dd86e76a981` |
| `src/services/research/run.test.ts` | `a4d53e9f818353ad55e4f1a85b593b182c9e2aff35ffe07d849a439a03bb9a94` |
| `src/services/research/evidence.ts` | `19d46e2300ed09e9a183e29c4113d01fa2e1d543825a948e0e4a4ea85e5f755b` |
| `src/services/research/evidence.test.ts` | `1356404458d570fdb6be85115165bced4b01e45db85ae57f081e9dce50b3067b` |

## 实验环境与复现前提

- Windows x64，i7-12700H，20 逻辑处理器，16 GiB，Node 22.21.0，仓库目标 Bun 1.4.3，兼容复测 Bun 1.5.0。时间按各命令墙钟独立记录，包含重试或并行的项目不得相加推断单机总工期。多棵独立树共用 CPU、磁盘和防病毒软件，拥塞下的超时保留在记录中。
- 先核对主树 status、worktree list、各级 AGENTS、01 的六份文档、提示和已有交接。02 工作树初始处于 locked initializing，已检出 10,218/10,443，索引不完整且有空锁。用同一基线临时索引核对现有文件，只补 225 份缺项，保留锁的备份，恢复此树独立 Git 索引并解除初始化锁。确认干净、基线不变后复用 04 首段脚本、dialog=02，同步上表 6 个公共副本。主树、01 及兄弟树的代码和文档只读。基线对照使用同一提交的独立临时导出，按 Windows 检出换行，复用同版本依赖。
- 离线安装缓存不完整。基于相同锁文件在本树内复用已安装的依赖副本，排除凭据、环境文件、运行缓存和目录链接。测试命令均以本树为 cwd，使用一次性 HOME、USERPROFILE、CLAUDE_CONFIG_DIR、XDG、APPDATA、CODEX_HOME、GH_CONFIG_DIR、Git 全局配置、npm 和 Bun 缓存、TEMP。先过滤继承的环境变量，再按需设置本地二进制路径和 `--no-env-file`。服务端分文件与基准子进程复用 `scripts/pr/test-environment.ts`。模型交互全部是合成数据和回环模拟，未使用真实模型、线上账户或计费调用。上游资料与公开、锁版的构建工具仅在测试外获取。
- **隔离异常**。一次浏览器诊断 `agent-browser doctor --offline --quick`（Windows 0.27.0）在设置临时 HOME、USERPROFILE 后仍经系统已知文件夹定位到默认 `.agent-browser`，自动清掉了 6 组已失效测试会话的 socket/PID 等元数据，分别是 cloudspire-s5 两组、cloudspire-s6 三组和 quality-gate-ui 一组。已告知用户并停用该诊断。未读取会话正文、浏览器历史、凭据或用户模型配置。后续显式固定 AGENT_BROWSER_SOCKET_DIR、AGENT_BROWSER_CONFIG 和临时 Chrome profile，仅连接回环测试应用。
- 在另一棵 03 树只读核对了 `03-insights.md`。其中记录了测试时载入 02 实现并通过其管理桥的 8 次命令和 2 次预览。03 又在隐藏 Electron 中用 100 组数据验证第一页和第二页各取 32 组，翻页未重复，切换预算后旧预览未派发。此为 03 自测证据。02 本树的记忆管理入口只消费本模块服务，不注册 03 统计或重写 inspection。07 需把统一选择宿主、两处用户入口、同一 SDK 回路和权限一起验证，在 03 找不到 02 时维持只读显示。

## 服务端完整发现和同提交对照

- `bun --no-env-file run check:server` 在 Windows、Bun 1.5.0 下失败。首次未分片运行 1,087.3 s 后因临时文件夹 EBUSY 中止。按仓库的 `--shard=1/8` 到 `--shard=8/8` 重跑，八片耗时依次为 69.7、697.9、417.2、317.4、233.7、206.2、188.7、169.7 秒。第 1 和 7 片清理临时目录时再次 EBUSY，其他六片有失败或全跳过。
- 在忽略目录中复用 `scripts/pr/run-server-tests.ts` 的发现、过滤、参数、隔离和判定，只选日志中尚未完成的文件，沿用仓库 `removeTestSandbox` 清理。单工作进程补测 107 个及最后 8 个文件，分别 537.8 s 与 529.4 s。首批 1,232 个用例通过，两文件全跳过。第二批 448 通过、2 失败。去重后 959 个文件有记录，926 个首次成功，33 个首次失败或证据不完整。补测没有改变原门禁结论。此期间 02 有增补，最终本模块证据看聚焦命令。未将不同轮次或不同版本合并成一次全绿结果。
- 将 33 个文件逐个置于原始基线和本树，两侧各自使用临时 HOME，Bun 1.5.0 执行 `bun --no-env-file test --max-concurrency=1 --timeout=20000 ./<文件>`。表内依次是**通过/失败/跳过的用例数**。原始基线 1,013/40/21，本树 1,017/36/21。两侧子进程耗时合计分别 664.31、628.33 秒，非整轮延迟。28 个文件计数及失败名称相同，其中 16 个仍失败、7 个全跳过、5 个复跑通过。

| 文件 | 基线 | 02 |
| --- | ---: | ---: |
| `src/cli/print.compaction.test.ts` | 2/1/0 | 3/0/0 |
| `src/main.agentProfileMcp.test.ts` | 4/0/0 | 4/0/0 |
| `src/server/__tests__/agents-api.test.ts` | 30/1/0 | 30/1/0 |
| `src/server/__tests__/antigravity-acp.test.ts` | 55/2/0 | 57/0/0 |
| `src/server/__tests__/mcp.projects.identity.test.ts` | 0/0/2 | 0/0/2 |
| `src/server/__tests__/providers.test.ts` | 239/0/0 | 238/1/0 |
| `src/server/__tests__/searchService.workspaceFallback.test.ts` | 0/0/1 | 0/0/1 |
| `src/server/__tests__/sessions.test.ts` | 342/2/0 | 342/2/0 |
| `src/server/__tests__/team-plan-api.test.ts` | 3/0/0 | 3/0/0 |
| `src/server/__tests__/workflows-api.test.ts` | 17/1/0 | 17/1/0 |
| `src/server/__tests__/workspace-service.test.ts` | 64/3/1 | 64/3/1 |
| `src/server/api/__tests__/previewFs.test.ts` | 24/1/0 | 24/1/0 |
| `src/server/services/autoQuestionDecisionService.test.ts` | 12/1/0 | 13/0/0 |
| `src/server/services/market/catalog/catalogSnapshot.test.ts` | 12/1/0 | 12/1/0 |
| `src/server/services/reviewService.test.ts` | 63/8/0 | 63/8/0 |
| `src/server/services/voice/download/downloader.test.ts` | 24/2/0 | 25/1/0 |
| `src/server/services/voice/sherpa/install.test.ts` | 4/0/0 | 4/0/0 |
| `src/services/api/claudeBetas.integration.test.ts` | 5/2/0 | 5/2/0 |
| `src/services/mcp/useManageMCPConnections.lifecycle.test.tsx` | 11/0/0 | 11/0/0 |
| `src/tools/PowerShellTool/powershellPermissions.test.ts` | 19/4/0 | 19/4/0 |
| `src/utils/authRefresh.test.ts` | 0/0/4 | 0/0/4 |
| `src/utils/bash/ShellSnapshot.test.ts` | 0/0/1 | 0/0/1 |
| `src/utils/computerUse/cuHelperDaemon.process.test.ts` | 0/0/1 | 0/0/1 |
| `src/utils/computerUse/cuHelperDaemon.test.ts` | 35/1/0 | 35/1/0 |
| `src/utils/computerUse/cuHelperPeerAttestation.test.ts` | 3/1/0 | 3/1/0 |
| `src/utils/fileHistory.security.test.ts` | 22/4/0 | 22/4/0 |
| `src/utils/git/projectRoot.test.ts` | 1/1/0 | 1/1/0 |
| `src/utils/plugins/pluginLoader.portable.test.ts` | 3/1/0 | 3/1/0 |
| `src/utils/processUserInput/processSlashCommand.leanAttachments.test.ts` | 2/0/0 | 2/0/0 |
| `src/utils/shell/parentProcessGuard.test.ts` | 0/0/10 | 0/0/10 |
| `src/utils/shellOverride.test.ts` | 0/0/1 | 0/0/1 |
| `src/utils/task/diskOutput.test.ts` | 12/2/0 | 12/2/0 |
| `src/utils/workflows/save.test.ts` | 5/1/0 | 5/1/0 |

- print.compaction、autoQuestionDecisionService 在基线有 Windows EBUSY，02 复测通过。Antigravity 两项在基线出现等待超时或附件能力错误，02 复测通过。无证据把这些差异计为产品改进。
- providers 两轮分别在网关请求头或 Gemini 测试清理临时夹具时收到 EBUSY，基线两轮均通过。指定 Bun 1.4.3 的完整 provider-contract 中该文件 239/239，通过了这些请求断言。claudeBetas 的 1M 窗口集成测试最初两侧各两次临时目录 EBUSY，单独复跑两侧均 7/7。
- voice downloader 的回环模拟会在 HTTP 失败切换或重试切换时出现请求数差异。第二轮两侧均 25/1/0，失败用例名称不同。未改语音实现。其他共同失败主要涉及符号链接、Windows 权限、执行位、路径和临时文件占用。sessions 的重绕安全路径和 frozen review 两项在两侧均失败，保留为仓库风险，不能用 02 可见链测试替代。

## 默认与切换的真实请求对照

正式实验在本树临时目录 `artifacts/02-comparison/`，执行 `powershell.exe -NoProfile -NonInteractive -File artifacts/02-comparison/replay.ps1`。首轮结果 `ab-20261226-153812`。Bun 1.5.0，A 为同提交本地导出，B 为覆盖当时 51 份源码快照的同提交导出，A/A 为两套独立基线。每批每侧一个冷轮，10 次预热，50 个热轮。两侧逐轮轮换顺序，批次轮换首发。合并热样本后计算最近秩，未平均各批分位数。以下时间为毫秒，三项依次为 p50 / p95 / 最大值，差值为 B 减 A。进程启动、冷轮和显式授权耗时单列。

- 每侧每批独立 Server、CLI、配置目录、会话与项目。主轮输入 `Acknowledge fixture sequence NNN.`，真实 WebSocket 发送至完成帧、至首个内容帧和至回环上游三处计时。模型 mock-model，物理 200,000，输出预留 8,000。仅选择组不另授权。已撤回组冷轮确认选中后切回普通，管理状态返回 503。逐轮授权组在冷轮之后逐轮重新授权，测试模型不主动调工具。
- 收到 POST 后逐对比较完整请求。只将临时文件夹随机六位、动态 cch 五位、metadata.user_id 归一到等长，工具数组按原序列化逐字比较。前缀按相邻两次 tools、system、messages 的同序封装取逐字节公共长度。UTF-16 码元数除以四，每次向上取整再累加，包含所有重复前缀。HTTP Content-Length 与重序列化正文逐条核对。未用真实提供商缓存、tokenizer 或计价。
- 另跑 `mock-lean-profile`，含文件读取、工具错误、恢复和 Skill。12 对请求归一后字段全部相同，工具表完全相同。标准首条 system / tools / messages 为 27,332 / 86,233 / 1,462 B，24 个工具。精简首条为 3,338 / 25,552 / 910 B，18 个工具。均 3 个缓存断点。
- 首轮 11 批，每侧每批 61 主轮、2 标题、1 预热 HEAD。每侧 671 主轮、22 标题和 11 HEAD，693 对主轮与标题。没有新压缩、重试、嵌入、子 Agent 或其他辅助请求。每次模拟输入 12、输出 8、缓存读写 0，每侧每批共 756 / 504。四批共 3,024 / 2,016。标准首轮正文 151,309 B，其中 system / tools / messages 是 27,181 / 122,409 / 1,381 B，末轮 messages 为 14,689 B，缓存断点 3。默认、仅选择、撤回均额外 0 B，36 个工具，未发现新增研究文件。用户逐轮授权有 60 次每次只增加工具表 1,261 B，共 75,660 B，工具 37 个。首末回执单轮估算工具 316、召回 0、摘要 0。单独授权 GET 和 POST 的热样本 50 组为 7.225 / 9.897 / 11.146 ms。首次授权切换的相邻前缀 150,961 → 122,417 B，此后表稳定。不同提供商序列化、缓存实现和实际 token 未测，不能把约 4,000 token 或 50k 分界作为本实现的固定参数。

| 组别 | 热对数 | A 整轮 | B 整轮 | p95 差 | A 首字 | B 首字 |
| --- | --- | --- | --- | --- | --- | --- |
| A/A | 200 | 30.883/65.757/250.156 | 31.850/67.541/407.189 | 1.784 | 25.932/59.774/249.625 | 26.908/63.085/403.075 |
| 普通 | 200 | 28.486/40.310/107.031 | 27.916/41.130/82.394 | 0.820 | 23.571/35.258/101.524 | 23.833/35.098/77.659 |
| 仅选择 | 50 | 30.246/50.324/96.773 | 43.496/59.663/153.627 | 9.339 | 25.731/44.860/92.472 | 37.339/53.119/144.660 |
| 已撤回 | 50 | 30.735/50.332/140.927 | 29.474/68.206/99.389 | 17.874 | 25.277/44.443/136.446 | 25.099/62.980/95.641 |
| 逐轮授权 | 50 | 31.365/49.014/263.371 | 79.941/174.128/240.667 | 125.114 | 26.770/40.977/259.227 | 47.804/113.286/131.980 |

| 组别 | 批数 | 进程启动 | 首轮 | 首轮首字 | 热轮到达上游 | 轮/秒 | 热前缀 p50/p95/max B | 全部正文 B | 累计本地估算 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A/A A | 4 | 2411.402/3298.463/3298.463 | 3489.028/4137.571/4137.571 | 3408.037/4064.360/4064.360 | 19.845/50.988/137.337 | 27.982 | 158283/163220/163554 | 38495956 | 9586492 |
| A/A B | 4 | 2234.196/3346.548/3346.548 | 4149.643/4429.847/4429.847 | 4065.185/4353.069/4353.069 | 20.506/55.734/397.801 | 26.517 | 158283/163220/163554 | 38495956 | 9586492 |
| 普通 A | 4 | 2061.466/3099.335/3099.335 | 3785.087/3958.986/3958.986 | 3714.186/3891.245/3891.245 | 18.240/27.855/93.517 | 32.827 | 158283/163220/163554 | 38495956 | 9586492 |
| 普通 B | 4 | 2174.414/3188.776/3188.776 | 3056.874/3808.033/3808.033 | 2972.196/3600.410/3600.410 | 18.228/28.635/71.844 | 33.670 | 158283/163220/163554 | 38495956 | 9586492 |
| 仅选择 A | 1 | 2265.623/2265.623/2265.623 | 3501.905/3501.905/3501.905 | 3435.259/3435.259/3435.259 | 20.486/35.199/86.871 | 30.523 | 158283/163220/163554 | 9623989 | 2396623 |
| 仅选择 B | 1 | 2489.858/2489.858/2489.858 | 3240.804/3240.804/3240.804 | 3186.703/3186.703/3186.703 | 31.842/46.325/139.758 | 21.419 | 158283/163220/163554 | 9623989 | 2396623 |
| 已撤回 A | 1 | 3441.030/3441.030/3441.030 | 4442.762/4442.762/4442.762 | 4318.818/4318.818/4318.818 | 19.363/38.037/131.215 | 28.724 | 158283/163220/163554 | 9623989 | 2396623 |
| 已撤回 B | 1 | 3540.205/3540.205/3540.205 | 3903.406/3903.406/3903.406 | 3842.250/3842.250/3842.250 | 18.854/46.359/91.047 | 28.712 | 158283/163220/163554 | 9623989 | 2396623 |
| 逐轮授权 A | 1 | 2742.435/2742.435/2742.435 | 3206.010/3206.010/3206.010 | 3135.144/3135.144/3135.144 | 20.545/33.154/254.155 | 25.272 | 158283/163220/163554 | 9623989 | 2396623 |
| 逐轮授权 B | 1 | 2559.420/2559.420/2559.420 | 3460.569/3460.569/3460.569 | 3377.291/3377.291/3377.291 | 40.482/106.933/119.531 | 11.204 | 159544/164481/164815 | 9699649 | 2415538 |

下表进程数据分别为服务端和 CLI。CPU 是含启动的累计毫秒。峰值工作集取各批最大值，其他资源取各批 p50。I/O 为 Win32_Process 累计读写，含管道等操作。两进程峰值不保证同一时刻。文件与数据库为临时配置目录增量，数据库、会话已含在总量中。

| 组别 | CPU ms | 峰值 MiB | 读 B | 写 B | 新增文件 | 配置总增 B | 其中数据库 B | 其中会话 B |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A/A A | 9937.500/14031.250 | 195.691/290.953 | 35707162/143350916 | 21391243/47196685 | 10 | 27985793 | 5331352 | 290847 |
| A/A B | 10015.625/14421.875 | 191.145/285.516 | 34873382/143344817 | 21022901/47196685 | 10 | 28047593 | 5393152 | 290847 |
| 普通 A | 9203.125/12437.500 | 196.125/293.203 | 35554274/143350916 | 21433105/47196684 | 10 | 27998151 | 5343712 | 290847 |
| 普通 B | 9796.875/12484.375 | 195.094/295.035 | 35111897/143377407 | 21185077/47205422 | 10 | 28014656 | 5360216 | 290847 |
| 仅选择 A | 8984.375/12125.000 | 182.004/273.715 | 36032469/143350916 | 21218486/47196684 | 10 | 27981671 | 5327232 | 290847 |
| 仅选择 B | 9015.625/13687.500 | 201.336/296.852 | 40030486/145117781 | 21298048/47350184 | 10 | 28067326 | 5397272 | 290847 |
| 已撤回 A | 9656.250/13125.000 | 186.969/284.301 | 35061818/143350916 | 21009889/47196686 | 10 | 28006393 | 5351952 | 290847 |
| 已撤回 B | 10078.125/14234.375 | 193.230/275.000 | 35417906/143515138 | 20949415/47335551 | 10 | 27990821 | 5335400 | 290847 |
| 逐轮授权 A | 10562.500/12953.125 | 187.113/271.746 | 41055873/143350916 | 23810628/47196685 | 10 | 27862120 | 5207680 | 290847 |
| 逐轮授权 B | 10515.625/15531.250 | 196.969/270.609 | 43939579/148248105 | 22183279/48188099 | 11 | 28147134 | 5117160 | 414780 |

首轮普通热 p95 增 0.820 ms，通过 max(2 ms, A × 3%)。撤回增 17.874 ms，超标。撤回的三个慢样本主要差在上游收请求之前，首段、到首字、到完成三个分段的独立 p95 分别增 8.322、6.760、1.866 ms，分位数不可相加。A/A 四批也有明显尾部波动，不能将其作为撤回超标的确定原因。选中后管理桥与复核有耗时，逐轮授权整轮 p95 增 125.114 ms。零提示增量不等于零延迟。此前版本试跑每组 50 对，普通 A 36.733/43.765/47.991，B 32.219/50.249/59.362，撤回 A 36.130/46.568/86.248，B 33.094/53.551/88.867，两者均超 2 ms。试跑与正式实验分开保留。

### 独立扩大撤回复测

单次 `replay.ps1 -ToggleStudy`，结果 `ab-20261226-155056`。51 份快照与首轮相同，未在运行中修改。撤回和 A/A 各增加 4 批，逐场景每侧 244 主请求、8 标题、4 HEAD。每轮撤回均确认普通、authorized=false、state=503。两组额外正文、工具、模型请求与研究文件均为零。

**撤回仍超标**。整轮 p95 差 2.399 ms，高于门槛 0.399 ms。上游前 36.366 → 36.047，至首字 10.167 → 12.020，至完成 8.075 → 9.157。四批整轮 p95 分别变化 +30.513、−9.957、+7.553、−4.245。A/A 各批 +10.255、−23.381、−23.305、−80.939。撤回 B 的 11 个尾部样本中 10 个以上游前耗时增幅最大，3 个在 A 侧同时入尾，A/A 同时入尾 8/11。代码核对，撤回会移除宿主 per-session handler，清除最后一个已选会话的 map，CLI 释放控制器并中断进行中的读取。未据 A/A 波动抵销失败，也未声称已定位系统调度或其他外因。

| 组别 | 热对数 | A 整轮 | B 整轮 | p95 差 | A 首字 | B 首字 |
| --- | --- | --- | --- | --- | --- | --- |
| 复测A/A | 200 | 37.602/103.659/333.365 | 37.902/86.827/217.899 | -16.832 | 31.630/98.720/332.783 | 32.084/80.823/217.325 |
| 复测已撤回 | 200 | 34.345/53.628/178.099 | 35.266/56.027/308.396 | 2.399 | 28.909/43.792/168.843 | 29.941/45.819/300.667 |

| 组别 | 批数 | 进程启动 | 首轮 | 首轮首字 | 热轮到达上游 | 轮/秒 | 热前缀 p50/p95/max B | 全部正文 B | 累计本地估算 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 复测A/A A | 4 | 2718.833/3434.562/3434.562 | 2985.358/3642.495/3642.495 | 2904.797/3590.749/3590.749 | 24.333/86.354/177.581 | 22.220 | 158283/163220/163554 | 38495956 | 9586492 |
| 复测A/A B | 4 | 2675.086/3444.051/3444.051 | 3271.912/3819.384/3819.384 | 3055.324/3732.805/3732.805 | 24.461/73.866/176.904 | 23.602 | 158283/163220/163554 | 38495956 | 9586492 |
| 复测已撤回 A | 4 | 2205.280/2912.727/2912.727 | 2857.081/3254.672/3254.672 | 2722.722/3166.342/3166.342 | 22.579/36.366/163.328 | 26.823 | 158283/163220/163554 | 38495956 | 9586492 |
| 复测已撤回 B | 4 | 2200.729/3012.788/3012.788 | 2876.054/4392.727/4392.727 | 2815.073/4322.545/4322.545 | 23.101/36.047/287.873 | 25.832 | 158283/163220/163554 | 38495956 | 9586492 |

下表进程数据分别为服务端和 CLI。CPU 是含启动的累计毫秒。峰值工作集取各批最大值，其他资源取各批 p50。I/O 为 Win32_Process 累计读写，含管道等操作。两进程峰值不保证同一时刻。文件与数据库为临时配置目录增量，数据库、会话已含在总量中。

| 组别 | CPU ms | 峰值 MiB | 读 B | 写 B | 新增文件 | 配置总增 B | 其中数据库 B | 其中会话 B |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 复测A/A A | 9578.125/12703.125 | 202.043/293.137 | 36946525/143350916 | 21861561/47196684 | 10 | 27952831 | 5298392 | 290847 |
| 复测A/A B | 9468.750/11656.250 | 202.418/299.477 | 36251183/143350916 | 21362231/47196684 | 10 | 27961071 | 5306632 | 290847 |
| 复测已撤回 A | 9421.875/9734.375 | 204.289/297.582 | 35273697/143350916 | 21308542/47196683 | 10 | 27981670 | 5327232 | 290847 |
| 复测已撤回 B | 9484.375/10984.375 | 201.672/299.469 | 34639039/143515137 | 20812077/47335544 | 10 | 27974406 | 5318992 | 290847 |

## 长历史、修订值与可逆归档

在隔离目录执行 `bun --no-env-file src/services/research/context/__tests__/context.bench.ts`，Bun 1.4.3。每档历史独立进程，测试内复用临时环境助手，事实编号为 SENSOR_000…099，按 (i × 37 mod 100) 分布，含 100 个旧值、100 个最终值、600 个相似键和每 7 轮一对 Read。原始文本按块分开。每个窗口读同一 JSONL，先单次查询，再 10 次预热，每轮交替原索引和 02 先后顺序。热态 100 个编号、100 个缺失编号，另跑 100 个中英文带编号问句和 100 个缺失问句。按对应更正文本逐字核对。用固定语料验证相似键和后续更正，不外推到无编号自然语言、多跳推理或模型答案正确率。

- 原搜索走已有 SQLite、`createSearchContentProjector`、`createSearchContentIndex.query`，限制这一份合成会话和每次 5 个命中，检查 body 是否包含更正值。该搜索面向历史浏览，匹配的正文与可直接发给模型的短证据语义不同。02 走 `VisibleTranscript` 增量、`ResearchRun.search` 和 `resolve`，最多取 5 个原文引用，逐个核对到首次命中。实际 SDK 握手、Git 分支复查和 UI 往返属于另列的端到端测试。单独的内存索引随会话释放，无新数据库文件。
- 第一张表为每个进程的历史读取、追加、索引、CPU 和资源。最近 64 MiB 上限未在该组合触发。SQLite 读的是追加后的相同文件。初读 RSS 是采样差值，峰值包含构造、SQLite 和三档窗口的混合负载。后续所有三项时间字段为毫秒 p50/p95/max，首查列依次是现有索引、02 检索、02 检索含复核的单次值。命中与误报每项分母 100。
- 物理窗口按最近完整交流装入，预留 4,096 输出加 2,048 测试余量。每轮数 ≥100 的窗口固定六阶段并做 10 个独立预览、取预览、应用、同 requestId 重放，第 5 个先取消再应用，然后重新打开 JSONL 和账本。每次核对原目标、约束、完成项、失败、决策、下一步。记录每窗口这 10 次的分位，未将不同窗口合并为热样本。1/3/10 轮不强行折叠。所有窗口重绕均无法读取被移除叶。配对列是投影仍在的调用数，逐个比对结果 ID 集。估算输入只含物理消息，沿用产品消息估算器。摘要列已包含在后值，长流程中间为本地提取，没有额外模型输入、输出、缓存实报或模型请求。前缀只量原始消息 JSON 到投影、投影到同输入重放的连续相同字节数，未包含固定 system/tools。长历史三档窗口和复原均单独重建测试，活跃模型切换由独立运行时测试覆盖。
- 初次带并发负载探针 154.4 s，18 组前五均命中，最高检索 p95 30.592 ms，1,000 轮 32k 计入复核时 199.912 ms 超标。自动召回 100 ms 到期会中止读取并回退。首次增加中英文问句和账本复查后 54.6 s，前五全中，首条各 1,779/1,800。固定阶段给同组中已过时的编号加了权重，100 轮首条 94 个，1,000 轮 99 个。新增大小写、固定旧组回归，精确编号改为匹配优先、同分按最新排序，广义搜索仍利用固定项。另复现三条无关固定项挤掉问题答案、4,096 码元旧证据导致整组召回超额，现按问题优先、附交流顺序、逐条预算，未发送的不计入回执。对照修复后同一脚本耗时 41.2 s，见下表。

本轮 18 个组合，精确编号 Recall@5 为 1,800/1,800，首条命中 1,800/1,800。中英问句首条核验 1,800/1,800。缺失编号与缺失问句返回候选 0/3,600。编号与问句检索 p95 的最大值分别 2.318 和 1.776 ms。包含原文复核的对应值为 8.719 和 8.305 ms。成功应用 90 次，中途取消 9 次且重试幂等，阶段原文核对 540/540，用户原话保留断言全部通过，配对差集 0。

| 轮数 | JSONL B | SQLite 建索引 ms | SQLite DB/WAL B | 02 首读 ms | 追加 B/ms | 02 首读 RSS Δ MiB | 采样峰值 MiB | CPU 用户/内核 ms | 整批 s |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 45780 | 107.563 | 4096/527392 | 9.502 | 157/2.099 | 2.762 | 207.523 | 1156.000/1250.000 | 2.267 |
| 3 | 48632 | 84.056 | 4096/535632 | 9.099 | 157/2.193 | 2.355 | 194.363 | 1250.000/1562.000 | 2.471 |
| 10 | 59138 | 84.266 | 4096/531512 | 10.879 | 158/2.658 | 3.301 | 193.625 | 1234.000/1500.000 | 2.450 |
| 100 | 123651 | 99.289 | 4096/679832 | 15.159 | 159/2.499 | 6.742 | 218.809 | 2359.000/2532.000 | 4.451 |
| 1000 | 643734 | 171.180 | 4096/1800472 | 40.859 | 160/1.840 | 20.418 | 274.887 | 2812.000/2563.000 | 4.608 |
| 10000 | 5910989 | 2311.945 | 12161024/12277632 | 249.222 | 161/3.155 | 100.754 | 496.262 | 7016.000/4984.000 | 12.113 |

| 轮 / 窗口 | 首查 SQLite/02/含复核 | SQLite 首/前五/误报 | 02 首/前五/误报/截断 | 问句首/误报 | SQLite 编号 | 02 编号 | 02 含复核 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 / 32k | 1.576/3.240/5.960 | 0/100/0 | 100/100/0/0 | 100/0 | 0.708/0.877/1.077 | 0.476/0.704/2.085 | 1.933/3.006/6.529 |
| 1 / 128k | 0.733/0.842/3.124 | 0/100/0 | 100/100/0/0 | 100/0 | 0.694/0.757/0.870 | 0.473/0.683/1.602 | 1.893/2.530/6.899 |
| 1 / 200k | 0.717/0.501/1.966 | 0/100/0 | 100/100/0/0 | 100/0 | 0.701/0.791/0.865 | 0.441/0.595/1.898 | 1.884/2.937/3.468 |
| 3 / 32k | 1.507/3.277/5.764 | 0/67/0 | 100/100/0/0 | 100/0 | 0.848/1.255/1.413 | 0.701/1.139/1.354 | 2.717/4.575/6.554 |
| 3 / 128k | 0.837/0.728/2.819 | 0/67/0 | 100/100/0/0 | 100/0 | 0.784/0.865/1.051 | 0.521/0.765/1.989 | 1.945/3.300/4.426 |
| 3 / 200k | 0.733/0.791/2.143 | 0/67/0 | 100/100/0/0 | 100/0 | 0.753/0.865/0.884 | 0.416/0.594/1.182 | 1.615/2.513/3.547 |
| 10 / 32k | 1.340/2.581/5.487 | 0/40/0 | 100/100/0/0 | 100/0 | 0.757/0.875/4.507 | 0.453/0.724/1.712 | 1.699/2.356/5.155 |
| 10 / 128k | 0.862/0.716/2.879 | 0/40/0 | 100/100/0/0 | 100/0 | 0.808/0.944/1.135 | 0.540/0.968/1.287 | 1.942/3.104/7.446 |
| 10 / 200k | 1.065/0.653/2.338 | 0/40/0 | 100/100/0/0 | 100/0 | 0.862/1.225/1.466 | 0.582/1.194/2.274 | 2.501/4.011/4.978 |
| 100 / 32k | 1.665/1.797/3.479 | 0/61/0 | 100/100/0/0 | 100/0 | 0.891/0.992/1.439 | 0.680/1.085/3.271 | 2.176/3.590/5.251 |
| 100 / 128k | 0.958/0.993/2.678 | 0/61/0 | 100/100/0/0 | 100/0 | 0.898/1.015/1.281 | 0.775/1.350/2.462 | 2.405/4.061/5.378 |
| 100 / 200k | 0.965/1.829/4.728 | 0/61/0 | 100/100/0/0 | 100/0 | 0.964/1.455/1.690 | 0.844/1.631/2.846 | 2.796/4.981/5.558 |
| 1000 / 32k | 1.607/2.020/3.786 | 0/97/0 | 100/100/0/0 | 100/0 | 0.700/0.815/1.003 | 0.696/1.276/2.220 | 2.108/3.554/5.164 |
| 1000 / 128k | 0.722/1.018/2.511 | 0/97/0 | 100/100/0/0 | 100/0 | 0.733/0.885/1.248 | 0.775/1.244/2.193 | 2.468/4.007/5.561 |
| 1000 / 200k | 0.806/0.859/2.419 | 0/97/0 | 100/100/0/0 | 100/0 | 0.705/0.789/0.972 | 0.685/1.183/3.900 | 2.103/3.753/7.936 |
| 10000 / 32k | 1.782/1.886/3.546 | 0/100/0 | 100/100/0/0 | 100/0 | 0.874/1.019/1.045 | 0.748/2.318/4.090 | 2.294/4.182/6.240 |
| 10000 / 128k | 0.996/1.435/3.125 | 0/100/0 | 100/100/0/0 | 100/0 | 0.823/1.244/1.426 | 0.918/1.987/8.717 | 3.000/8.271/12.102 |
| 10000 / 200k | 1.310/1.662/5.437 | 0/100/0 | 100/100/0/0 | 100/0 | 1.138/1.227/1.347 | 1.563/1.832/7.318 | 5.185/8.719/10.933 |

| 轮 / 窗口 | SQLite 未命中 | 02 未命中 | 02 问句 | 问句含复核 | 应用含预览及重放 | 重启 ms | 账本 B |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 / 32k | 0.411/0.493/0.671 | 0.453/0.672/0.897 | 0.474/0.694/1.558 | 1.908/3.008/4.432 | — | — | 0 |
| 1 / 128k | 0.410/0.468/0.504 | 0.460/0.615/0.745 | 0.479/0.735/2.308 | 1.943/3.011/4.966 | — | — | 0 |
| 1 / 200k | 0.413/0.492/0.547 | 0.451/0.594/1.295 | 0.461/0.763/1.534 | 1.942/2.933/3.579 | — | — | 0 |
| 3 / 32k | 0.462/0.669/0.775 | 0.684/1.243/3.793 | 0.734/1.169/1.336 | 2.798/4.465/6.577 | — | — | 0 |
| 3 / 128k | 0.407/0.501/0.616 | 0.482/0.714/0.838 | 0.539/0.777/4.254 | 1.963/3.412/6.606 | — | — | 0 |
| 3 / 200k | 0.426/0.492/0.636 | 0.411/0.583/1.244 | 0.438/0.704/1.863 | 1.664/2.585/4.111 | — | — | 0 |
| 10 / 32k | 0.430/0.500/0.564 | 0.481/0.832/1.526 | 0.482/0.643/1.562 | 1.772/2.453/5.466 | — | — | 0 |
| 10 / 128k | 0.446/0.527/0.667 | 0.544/0.794/2.003 | 0.570/0.923/2.732 | 2.077/3.214/4.961 | — | — | 0 |
| 10 / 200k | 0.470/0.666/0.804 | 0.633/1.135/1.768 | 0.626/1.147/3.096 | 2.354/4.008/5.881 | — | — | 0 |
| 100 / 32k | 0.452/0.526/0.731 | 0.896/1.308/5.720 | 0.717/1.450/6.033 | 2.223/3.704/7.637 | 17.144/21.129/21.129 | 14.415 | 16718 |
| 100 / 128k | 0.449/0.516/0.599 | 0.977/1.684/2.019 | 0.788/1.445/2.669 | 2.420/4.679/5.355 | 17.385/19.616/19.616 | 8.263 | 16718 |
| 100 / 200k | 0.475/0.640/0.814 | 1.096/1.955/2.367 | 0.839/1.733/4.611 | 2.730/4.412/8.002 | 21.531/27.660/27.660 | 9.248 | 16718 |
| 1000 / 32k | 0.393/0.465/0.532 | 1.123/1.563/2.810 | 0.747/1.504/3.278 | 2.200/3.635/6.313 | 21.073/22.928/22.928 | 36.940 | 16738 |
| 1000 / 128k | 0.406/0.474/0.611 | 1.280/1.904/2.759 | 0.822/1.504/2.480 | 2.546/3.938/4.959 | 16.000/21.351/21.351 | 27.706 | 16738 |
| 1000 / 200k | 0.394/0.464/0.680 | 1.176/1.824/2.594 | 0.706/1.482/8.337 | 2.117/4.505/10.546 | 18.200/38.946/38.946 | 25.025 | 16738 |
| 10000 / 32k | 0.437/0.522/0.668 | 1.252/1.636/3.612 | 0.708/1.077/5.458 | 2.238/3.447/6.842 | 22.110/59.044/59.044 | 272.731 | 16758 |
| 10000 / 128k | 0.440/0.696/0.748 | 1.457/2.854/3.376 | 0.861/1.776/4.786 | 2.826/5.925/13.175 | 21.418/42.918/42.918 | 252.346 | 16758 |
| 10000 / 200k | 0.606/0.679/0.805 | 2.460/2.813/8.827 | 1.559/1.689/6.036 | 5.153/8.305/11.297 | 38.558/68.915/68.915 | 444.821 | 16758 |

| 轮 / 窗口 | 消息行 | 保留配对 | 阶段复核 | 物理事实数 前/后 | 估算输入 前/后 | 其中摘录 | 原始至折叠前缀 B | 重复投影前缀 B |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 / 32k | 5 | 1 | 0 | 100/100 | 6342/6342 | 0 | 45938 | 45938 |
| 1 / 128k | 5 | 1 | 0 | 100/100 | 6342/6342 | 0 | 45938 | 45938 |
| 1 / 200k | 5 | 1 | 0 | 100/100 | 6342/6342 | 0 | 45938 | 45938 |
| 3 / 32k | 9 | 1 | 0 | 100/100 | 6898/6898 | 0 | 48790 | 48790 |
| 3 / 128k | 9 | 1 | 0 | 100/100 | 6898/6898 | 0 | 48790 | 48790 |
| 3 / 200k | 9 | 1 | 0 | 100/100 | 6898/6898 | 0 | 48790 | 48790 |
| 10 / 32k | 25 | 2 | 0 | 100/100 | 8859/8859 | 0 | 59297 | 59297 |
| 10 / 128k | 25 | 2 | 0 | 100/100 | 8859/8859 | 0 | 59297 | 59297 |
| 10 / 200k | 25 | 2 | 0 | 100/100 | 8859/8859 | 0 | 59297 | 59297 |
| 100 / 32k | 231 | 14 | 60 | 100/90 | 16383/13788 | 770 | 101011 | 111254 |
| 100 / 128k | 231 | 14 | 60 | 100/90 | 16383/13788 | 770 | 101011 | 111254 |
| 100 / 200k | 231 | 14 | 60 | 100/90 | 16383/13788 | 770 | 101011 | 111254 |
| 1000 / 32k | 873 | 53 | 60 | 38/37 | 25812/23705 | 770 | 240522 | 249589 |
| 1000 / 128k | 2287 | 142 | 60 | 100/99 | 59179/57072 | 770 | 625764 | 634831 |
| 1000 / 200k | 2287 | 142 | 60 | 100/99 | 59179/57072 | 770 | 625764 | 634831 |
| 10000 / 32k | 963 | 58 | 60 | 4/4 | 25840/23738 | 770 | 252795 | 261810 |
| 10000 / 128k | 5523 | 343 | 60 | 24/24 | 121839/119737 | 770 | 1431669 | 1440684 |
| 10000 / 200k | 8943 | 557 | 60 | 39/39 | 193834/191732 | 770 | 2315842 | 2324857 |

10,000 轮中 100 个目标事实在 32k/128k/200k 物理消息内仅 4/24/39 个。这次 10 次投影均保留了已有目标值，输入估算分别 25,840 → 23,738，121,839 → 119,737，193,834 → 191,732。外部原文可以查询到 100 个值，不能把它们当作已同时放入窗口。

### 运行中会话和检索修复后的请求对照

重跑同一 `replay.ps1`，结果 `ab-20261226-160453`。51 份中 7 份变化，分别是 API 及其回归、宿主、历史检索及其回归、单轮装配及其回归。运行中的已选会话不再在每次追加后请求完整 launch 元数据。使用现有 `findSessionFile`、当前 CLI 工作目录和已确认的进程，切换目录、分支或实例立即失效。原 CLI 启动信息仅在尚未确认时需要。对照脚本、归一规则、样本量和主轮输入不变，12 对 lean/标准请求再次相同。下表复用前述口径。

普通模式 200 对热轮增加 0.868 ms，低于门槛。仅选择增加 13.689 ms，已撤回 50 对增加 6.610 ms，后者超标。逐轮授权整轮 p95 增 64.608 ms，授权本身 5.356/9.202/12.848 ms。每侧 671 主轮、22 标题、11 HEAD。A/A、普通、仅选择、撤回没有请求差异或研究文件。逐轮授权仍仅 tools 发生 60 次各 1,261 B 的变化，首次前缀仍是 150,961 → 122,417 B。额外标题、辅助查询、嵌入、压缩、子 Agent 和重试均为零。本次与前次负载环境不同，不将时延变化归因于单一改动。

| 组别 | 热对数 | A 整轮 | B 整轮 | p95 差 | A 首字 | B 首字 |
| --- | --- | --- | --- | --- | --- | --- |
| 本版A/A | 200 | 33.973/45.029/100.016 | 33.912/43.876/114.780 | -1.153 | 29.036/39.750/94.384 | 28.740/37.294/110.992 |
| 本版普通 | 200 | 35.796/44.739/134.477 | 35.238/45.607/133.300 | 0.868 | 30.340/37.849/125.933 | 29.957/38.905/126.800 |
| 本版仅选择 | 50 | 34.045/51.107/141.672 | 54.029/64.796/65.999 | 13.689 | 28.857/45.447/121.849 | 48.283/58.761/60.213 |
| 本版已撤回 | 50 | 31.901/39.496/44.696 | 39.003/46.106/47.097 | 6.610 | 26.903/34.076/39.098 | 32.883/39.667/40.310 |
| 本版逐轮授权 | 50 | 34.749/39.596/271.009 | 90.739/104.204/118.248 | 64.608 | 29.246/33.912/266.849 | 54.265/60.247/67.898 |

| 组别 | 批数 | 进程启动 | 首轮 | 首轮首字 | 热轮到达上游 | 轮/秒 | 热前缀 p50/p95/max B | 全部正文 B | 累计本地估算 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 本版A/A A | 4 | 2072.436/2720.580/2720.580 | 2728.207/3018.038/3018.038 | 2674.958/2956.227/2956.227 | 22.574/31.610/87.468 | 28.680 | 158283/163220/163554 | 38495956 | 9586492 |
| 本版A/A B | 4 | 2118.962/2746.460/2746.460 | 3078.978/3179.407/3179.407 | 3014.854/3111.725/3111.725 | 22.376/29.696/106.411 | 28.663 | 158283/163220/163554 | 38495956 | 9586492 |
| 本版普通 A | 4 | 2143.834/2428.524/2428.524 | 2511.888/3114.305/3114.305 | 2459.652/3045.393/3045.393 | 23.150/30.044/119.290 | 27.743 | 158283/163220/163554 | 38495956 | 9586492 |
| 本版普通 B | 4 | 2145.049/2422.558/2422.558 | 2881.182/3270.544/3270.544 | 2824.593/3115.903/3115.903 | 23.453/31.351/121.470 | 27.281 | 158283/163220/163554 | 38495956 | 9586492 |
| 本版仅选择 A | 1 | 2180.281/2180.281/2180.281 | 3177.508/3177.508/3177.508 | 3092.863/3092.863/3092.863 | 22.290/38.418/116.653 | 26.553 | 158283/163220/163554 | 9623989 | 2396623 |
| 本版仅选择 B | 1 | 2396.640/2396.640/2396.640 | 2955.160/2955.160/2955.160 | 2903.211/2903.211/2903.211 | 41.562/51.899/53.305 | 18.424 | 158283/163220/163554 | 9623989 | 2396623 |
| 本版已撤回 A | 1 | 1975.917/1975.917/1975.917 | 3256.309/3256.309/3256.309 | 3191.841/3191.841/3191.841 | 21.368/27.593/31.935 | 30.089 | 158283/163220/163554 | 9623989 | 2396623 |
| 本版已撤回 B | 1 | 2165.679/2165.679/2165.679 | 3528.956/3528.956/3528.956 | 3478.573/3478.573/3478.573 | 25.391/30.753/32.785 | 25.212 | 158283/163220/163554 | 9623989 | 2396623 |
| 本版逐轮授权 A | 1 | 2175.194/2175.194/2175.194 | 3113.099/3113.099/3113.099 | 3039.399/3039.399/3039.399 | 22.713/28.450/261.715 | 25.879 | 158283/163220/163554 | 9623989 | 2396623 |
| 本版逐轮授权 B | 1 | 2186.256/2186.256/2186.256 | 3127.932/3127.932/3127.932 | 3053.791/3053.791/3053.791 | 45.920/52.931/61.260 | 11.069 | 159544/164481/164815 | 9699649 | 2415538 |

下表进程数据分别为服务端和 CLI。CPU 是含启动的累计毫秒。峰值工作集取各批最大值，其他资源取各批 p50。I/O 为 Win32_Process 累计读写，含管道等操作。两进程峰值不保证同一时刻。文件与数据库为临时配置目录增量，数据库、会话已含在总量中。

| 组别 | CPU ms | 峰值 MiB | 读 B | 写 B | 新增文件 | 配置总增 B | 其中数据库 B | 其中会话 B |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 本版A/A A | 8781.250/10437.500 | 200.500/298.996 | 33674399/143350916 | 20405483/47196683 | 10 | 27993959 | 5339520 | 290847 |
| 本版A/A B | 9359.375/11750.000 | 205.359/296.813 | 34990261/143350916 | 20692364/47196683 | 10 | 27973431 | 5318992 | 290847 |
| 本版普通 A | 8937.500/10375.000 | 206.180/285.094 | 34842439/143350916 | 21001006/47196683 | 10 | 27985790 | 5331352 | 290847 |
| 本版普通 B | 9265.625/11140.625 | 205.898/305.430 | 34832667/143377407 | 20803203/47205422 | 10 | 28006320 | 5351880 | 290847 |
| 本版仅选择 A | 8906.250/12593.750 | 197.027/293.168 | 36590356/143350916 | 21605890/47196686 | 10 | 27903321 | 5248880 | 290847 |
| 本版仅选择 B | 9234.375/13203.125 | 198.605/292.996 | 37141955/145118647 | 22087119/47350853 | 10 | 27943655 | 5273600 | 290847 |
| 本版已撤回 A | 9515.625/10640.625 | 203.672/284.441 | 35707160/143350916 | 21559755/47196684 | 10 | 27961071 | 5306632 | 290847 |
| 本版已撤回 B | 8953.125/12640.625 | 201.281/295.910 | 35352170/143516004 | 21256456/47336214 | 10 | 27986768 | 5331352 | 290847 |
| 本版逐轮授权 A | 9171.875/12046.875 | 196.523/269.945 | 39056720/143350916 | 22867776/47196684 | 10 | 27862191 | 5207752 | 290847 |
| 本版逐轮授权 B | 9328.125/15625.000 | 206.555/297.387 | 37187538/148252275 | 21246804/48194969 | 11 | 28282999 | 5253024 | 414780 |

## Windows 编译、打包与设置入口

- `bun --no-env-file run check:native`，临时 Cargo 与 Rustup，Rust 1.99.0、offline、locked、3 jobs。Git Bash、jq 1.8.2 和 Bun 1.4.3 在隔离 PATH，编译端指定同版 Windows x64 baseline，SHA-256 `095db4abae203d42f29fdec26da4a882fcde6333cdd84e40c0c7828c0cf543f6`。使用已核对的 cloudflared 2026.10.6、Electron 42.7.0 和 winCodeSign 2.6.0 本地缓存。构建禁外网，EXPO_OFFLINE、npm_config_offline、CI，关闭自动签名发现，electron-builder 26.8.1 使用 `--dir --publish never`。
- 首次 311.1 s，Rust 通过，编译 CLI 搬移测试失败。隔离诊断捕获 stdout 提示 VCR 夹具不存在，模拟上游收到 0 次请求。外层测试环境的 NODE_ENV=test 被构建内联，移除该构建变量后完整重跑 287.2 s 通过。未录制或添加模型夹具。Swift 不适用。编译 sidecar 3 个文件 49 通过、2 跳过，包含搬移后 help、流式回环和配对 Read。Electron TypeScript 通过，72 个文件 1,261 通过、1 跳过。该轮构建发生在后续的同轮精读和计量修正前。Vite、桌面 tsc -b、移动 H5 和 Electron bundle 成功。静态包检查 PASS，清单 1,166 项。未构建安装程序，未做更新、签名或发布验证。
- 生成的 preview-agent.js 已按开工时和构建前均核对的实际字节恢复，SHA-256 `20940a9cecaca29da7931f02220207c91fc7622f10a230290b1ba7614804e7cf`。扫描后没有新增 stub。主树同名已有改动未触碰。
- 首次隐藏 Electron 42.7.0 实测 8,573 ms（外层 10.5 s），真实编译 `dist/index.html` 与 `electron-dist/preload.cjs`，测试主进程仅提供本地 URL 和合成凭证 IPC，其他桌面窗口等 IPC 无处理器的诊断保留在 app.log。全新 user-data-dir，contextIsolation 和 sandbox 开启，阻断非回环请求，仅放行应用文件。真实服务与 CLI 完成一次普通请求后，从设置进入记忆管理。浏览设置零研究调用。选择增强尚未 PATCH，确认触发第一次 PATCH，展开历史 GET state，切回普通第二次 PATCH。选择读回为 standard、authorized=false，未请求授权，主请求仍为 1 次。实测请求均带本机测试凭证和 cors 模式。该测试不替代完整用户桌面或安装后启动验证。

## 最新独立撤回样本

`ab-20261226-161111` 为新版一次 `-ToggleStudy`。与新版全量的 51 项源码快照一致，snapshot.json SHA-256 `802b39f31857c1c56a49c411699e871db94cf5f2682db7058087bf798968c858`。两次脚本退出 0，均用原有五个计量脚本，无运行中修改。全量实验若把逐轮另授权至结束作为一整项，50 次热样本合并耗时 96.070/109.890/131.096 ms。表中仍按授权与消息分别计时。

四批 200 对已撤回整轮 p95 从 46.770 到 49.304，增加 2.534 ms，超标 0.534 ms。A/A 增加 0.102 ms。主请求到达上游前 29.489 → 32.807，上游到首字 8.986 → 8.669，首字到完成 9.161 → 7.928。11 个 B 尾部样本中，上游前耗时增幅最大，同时进入 A 尾部 2 对。两侧各 244 主请求、8 标题、4 HEAD，提示、工具、模型请求及研究文件增量均为零。含前述新版全量五次切回均读回 standard、authorized=false、pending=false，state 返回 503。关闭性能以本表和新版全量共同判定，默认达标，撤回不达标。未重复挑选通过样本。

| 组别 | 热对数 | A 整轮 | B 整轮 | p95 差 | A 首字 | B 首字 |
| --- | --- | --- | --- | --- | --- | --- |
| 本版扩大A/A | 200 | 34.377/43.978/62.149 | 36.131/44.080/59.001 | 0.102 | 29.096/37.735/57.854 | 30.968/37.014/47.251 |
| 本版扩大已撤回 | 200 | 35.624/46.770/62.904 | 36.385/49.304/134.115 | 2.534 | 29.939/37.892/54.889 | 30.849/42.074/129.789 |

| 组别 | 批数 | 进程启动 | 首轮 | 首轮首字 | 热轮到达上游 | 轮/秒 | 热前缀 p50/p95/max B | 全部正文 B | 累计本地估算 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 本版扩大A/A A | 4 | 2195.447/2501.670/2501.670 | 2937.842/3213.685/3213.685 | 2864.117/3144.153/3144.153 | 22.677/29.045/52.887 | 28.416 | 158283/163220/163554 | 38495956 | 9586492 |
| 本版扩大A/A B | 4 | 2368.372/2527.359/2527.359 | 2923.736/3386.127/3386.127 | 2861.668/3311.000/3311.000 | 23.753/29.200/37.899 | 28.189 | 158283/163220/163554 | 38495956 | 9586492 |
| 本版扩大已撤回 A | 4 | 2229.058/2642.265/2642.265 | 2746.769/3297.014/3297.014 | 2690.744/3236.313/3236.313 | 23.255/29.489/49.341 | 27.895 | 158283/163220/163554 | 38495956 | 9586492 |
| 本版扩大已撤回 B | 4 | 2345.896/2636.420/2636.420 | 3252.498/3606.166/3606.166 | 3179.267/3546.043/3546.043 | 24.043/32.807/124.597 | 26.839 | 158283/163220/163554 | 38495956 | 9586492 |

下表进程数据分别为服务端和 CLI。CPU 是含启动的累计毫秒。峰值工作集取各批最大值，其他资源取各批 p50。I/O 为 Win32_Process 累计读写，含管道等操作。两进程峰值不保证同一时刻。文件与数据库为临时配置目录增量，数据库、会话已含在总量中。

| 组别 | CPU ms | 峰值 MiB | 读 B | 写 B | 新增文件 | 配置总增 B | 其中数据库 B | 其中会话 B |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 本版扩大A/A A | 9453.125/11421.875 | 206.121/301.398 | 35343803/143350916 | 21304382/47196683 | 10 | 27977478 | 5323040 | 290847 |
| 本版扩大A/A B | 9734.375/11718.750 | 206.125/305.508 | 35504784/143350916 | 21246904/47196683 | 10 | 27977574 | 5323136 | 290847 |
| 本版扩大已撤回 A | 9468.750/11437.500 | 207.324/302.387 | 35177104/143350916 | 21251008/47196683 | 10 | 27969334 | 5314896 | 290847 |
| 本版扩大已撤回 B | 9046.875/12015.625 | 201.004/300.797 | 35376746/143516003 | 21215857/47336212 | 10 | 27978527 | 5323112 | 290847 |

## 包内服务、CLI 和五语键盘复核

在本树生成的 Windows 目录包里，使用实际 `resources/app.asar` 作为 app root 和 `app.asar.unpacked/src-tauri/binaries/claude-sidecar-x86_64-pc-windows-msvc.exe`，不依赖开发服务器代理。额外测试在忽略目录复用 `executeAgentFlowAgainstProvider` 的临时工作区、隔离模型服务器、会话、WebSocket 和断言，将服务启动命令替换为上述包内可执行文件的 `server --app-root <asar> --host 127.0.0.1 --port <临时端口>`。该服务按现有启动器从同一 exe 派生 CLI。父进程只终止自己启动的进程。源码路径的可提交回归仍为 `bun --no-env-file run scripts/quality-gate/mock-llm/index.ts --only mock-research-context`，包内复核保留临时脚本和日志供交接。

- `artifacts/02-packaged-context.ts flow`，Bun 1.4.3，6.1 s，使用完整 mock-research-context 场景。两个 CLI 会话，78 条观察记录。可见短会话、冷启动与仅选中无额外前置。标记、预览、取差异、应用、切回、重选和恢复通过。精读、两次保存尝试各 3 个现有主循环请求，分别覆盖用户拒绝和允许的已有工具权限。1 MiB 合成命令日志由原工具外置，通过配对 ID 在 offset=8,192 回读 COBALT_87412。当前模型的一份回执为窗口 200,000、留出 8,000，本地估算工具 316、召回 428、摘要 77，替换后净增 489。模拟实报输入 12、输出 8、缓存读写均 0。普通 404 有原有两次尝试，增强 404 与 500 各一次，随后消息均恢复。含图片的授权轮仍保留 10 张，工具与普通相同，没有增强注入或新增回执。流中切回普通收到 cancelled，本次 8.927 ms，源码先前 22.669 ms，均为单次观察，无分位结论。
- `artifacts/02-packaged-electron.ts packaged-zh zh` 和 `artifacts/02-packaged-electron.ts packaged-global zh-TW en jp kr`，用隐藏 Electron 42.7.0 加载包内 ASAR 的真实页面和 preload，临时主进程、每语言独立 profile，同包服务与 CLI。两次内部运行分别 7,729 和 25,782 ms，外层 8.2 和 26.2 s。简体中文、繁体中文、英文、日文、韩文均从设置进入。每种语言验证标准默认、右方向键切到增强草稿、短会话和图片等成本提示、确认后可单轮授权、展开近期计划、左方向键切回。共 10 次原生方向键，DOM 备用事件 0 次。每种语言网络均为 GET selection、PATCH selection、GET state、PATCH selection 四次 200，携带隔离凭据与 cors 模式，主进程未放行外部来源。未点击额外授权，后端读回 standard、authorized=false。包内中文和日文截图经视觉核对。此测试覆盖实际编译界面与跨进程路径，桌面主进程的其他 IPC 未接入，不能证明整个安装生命周期。

## 外置工具结果的重复写入和精确回读

### 完整文件指纹接入前的对照

在临时 HOME 的 Bun 1.5.0 下运行 `bun --no-env-file src/services/research/context/__tests__/toolOutput.bench.ts --full`，退出 0，外层耗时 818.4 s，原始报告 `artifacts/02-tool-read-final.log`。每种尺寸各启动一个隔离子进程，生成连续编号的 4,096 B ASCII 行，用当前 `persistToolResult` 落盘，再用同 ID、同内容调用 10 次。每组仍只有一份文件，mtime 不变。读取器仅给当前合成 ID 可见权限。本表单独量文件路径开销，不含 CLI、模型、账本和完整会话的授权检查。初次、热 p50/p95/最大单位 ms，热态预热 10 对后采 50 对，按奇偶交替先后，从首到尾五个固定位置各读 10 次。

| MiB | 生成、哈希与写入 ms | 10 次重复写入 ms | 占用 B / 增量 B | 原 readFileRange 初次 / 热 | 校验分页初次 / 热 |
| --- | --- | --- | --- | --- | --- |
| 1 | 6.207 | 8.093 | 1048576 / 0 | 1.552/0.264/0.558/0.594 | 4.443/1.569/3.039/3.313 |
| 10 | 24.526 | 12.742 | 10485760 / 0 | 1.241/0.224/0.337/0.406 | 3.894/1.344/1.783/2.035 |
| 100 | 229.508 | 64.005 | 104857600 / 0 | 1.461/0.423/0.638/0.663 | 5.264/2.413/3.368/3.586 |

再分别用普通 1 MiB 文件流和本工具每页最多 4 KiB 从头至尾读 10 遍，每遍 SHA-256 均与生成时相等。分页共 284,160 页、1,110 MiB，均无缺页。下表为 10 遍合计，CPU 是该子进程各阶段合计，RSS 为进程采样值，包含生成、写入、文件流和运行时。全量分页按每 MiB 采样，随机读每对后采样。这组测试后段与聚焦测试和原生编译有时间重叠。

| MiB | 流 / 分页 s | 用户 / 内核 CPU s | 起始 / 读前 / 抽查峰值 / 总采样峰值 / 结束 RSS MiB |
| --- | --- | --- | --- |
| 1 | 0.016 / 3.847 | 1.531 / 2.719 | 170.477 / 167.375 / 171.879 / 196.164 / 174.266 |
| 10 | 0.068 / 64.636 | 12.672 / 45.797 | 172.449 / 174.520 / 177.301 / 260.523 / 169.266 |
| 100 | 0.608 / 742.959 | 126.984 / 508.234 | 179.738 / 258.844 / 263.828 / 475.980 / 156.293 |

按 ID 逐页精读每次重新检查来源、配对、文件身份、规范路径、有效期、边界和页摘要。随机定位只读取所需片段，连续扫完整份文件则代价高。模型工具按页和预算受限，未将此测试中的人工全量循环接入模型，不能用抽查耗时估计整批导出。

## 404 与流失败的普通路径对照

用隔离回环服务把原 `137d22ae` 与本版的首个流式请求设为 404。原实现外层 `apiAttemptBudget` 初值 1 或 2 都发出两次传输，余额分别为 0 和 1。第一次限制增强重发时将预算也传给了普通路径的 404 回退，导致对照变成请求 1/2 次、余额 0/0。已按请求投影显式传 `disableNonStreamingFallback`，仅携带本轮增强的请求禁止流中和建流 404 回退并限制一次传输。普通两组恢复为请求 2/2 次、余额 0/1，增强即使还有余额也仅一次。普通路径原有额度与传输次数的差异交由 07 单独评估。本模块不会为此更改其他调用方的既有行为。

`artifacts/02-404-selective-red.log` 先观察到失败，修复后 `artifacts/02-404-selective-green.log` 7 项、46 断言通过，含两个基线对比临时文件与 `src/services/api/claudeRequestHistory.test.ts`。本树聚焦 16 文件 165 项、1,948 断言通过，6.05 s。Bun 1.5.0 的 `bun --no-env-file run scripts/quality-gate/mock-llm/index.ts --only mock-research-context` 通过，外层 11.4 s。

## 外置结果校验增强后的实测

在相同命令、夹具与采样方法下增加完整文件指纹。第二次运行 `artifacts/02-tool-fullsha.log` 耗时 832.4 s。其后同区回归出现 1 次旧版本误命中。Windows 上对同一新文件连续等长替换 149 次，有 95 次前后记录的文件元数据一致。修复为文件进入稳定期前始终重新计算指纹。该反例连续 50 轮通过，聚焦集合 185 项全部通过。修复后 `artifacts/02-tool-stable.log` 耗时 758.9 s。两次各校验 284,160 页、1,110 MiB，逐遍累积摘要一致，重复同 ID 写入 mtime 不变。两次均有其他本地检查负载，并非空机基准。

| 版本 | MiB | 首写 / 续写 10 次 ms | 总量 / 续写增量 B | 原 readFileRange 初次 / 热 p50/p95/max ms | 本项初次 / 热 p50/p95/max ms |
| --- | --- | --- | --- | --- | --- |
| 完整指纹 | 1 | 5.561/9.588 | 1048576 / 0 | 1.492/0.236/0.393/0.477 | 4.857/1.480/1.909/2.160 |
| 完整指纹 | 10 | 20.381/15.537 | 10485760 / 0 | 1.350/0.253/0.616/0.697 | 12.729/1.557/3.576/3.775 |
| 完整指纹 | 100 | 268.832/78.276 | 104857600 / 0 | 1.812/0.578/0.800/0.899 | 117.057/3.540/3.846/4.017 |
| 含稳定期 | 1 | 6.298/8.584 | 1048576 / 0 | 1.159/0.301/0.543/0.619 | 5.337/2.050/3.377/3.510 |
| 含稳定期 | 10 | 23.417/14.359 | 10485760 / 0 | 1.587/0.338/0.649/0.703 | 16.404/2.095/3.247/3.827 |
| 含稳定期 | 100 | 236.648/76.724 | 104857600 / 0 | 1.804/0.473/0.715/0.759 | 108.516/2.512/3.619/3.865 |

| 版本 | MiB | 文件流 / 分页 10 遍 s | 用户 / 内核 CPU s | 起始 / 读前 / 抽查峰值 / 总采样峰值 / 结束 RSS MiB |
| --- | --- | --- | --- | --- |
| 完整指纹 | 1 | 0.015/3.769 | 1.359/2.641 | 173.793/171.402/176.258/200.602/180.496 |
| 完整指纹 | 10 | 0.071/76.389 | 14.750/55.172 | 185.117/186.078/190.848/272.293/171.484 |
| 完整指纹 | 100 | 0.692/744.064 | 131.688/509.344 | 172.199/255.906/260.547/473.578/157.395 |
| 含稳定期 | 1 | 0.019/6.619 | 1.766/4.734 | 149.461/146.250/157.074/176.684/151.391 |
| 含稳定期 | 10 | 0.081/78.630 | 14.844/58.234 | 149.141/153.418/160.230/241.836/145.172 |
| 含稳定期 | 100 | 0.619/664.909 | 140.203/487.609 | 141.316/235.957/242.590/366.473/136.578 |

100 MiB 第一次回读需处理整个文件，含稳定期的首读 108.516 ms。热读单页 p95 3.619 ms。它与自动检索的 100 ms 限制分开，后者超时不追加材料。重复写入复用现有工具结果文件，跨 ID 去重只针对当次请求的可发送文本。校验分页不适合批量拷贝，100 MiB 连读十遍需 664.909 s。第三方在稳定期后若原地改写、刻意保留全部可观察的文件身份和时间以及校验片段，仍不能保证在无关页面上立即发现。

## 进一步核对真实操作与回归

- 同一消息里先生成超过 1 MiB 的 Shell 日志，再让回环模型读取预览之外的第 8,192 字节并保存事实。初次回读失败 `artifacts/02-same-message-red.log`，修复增量加载后又发现末尾回答到来时两条记录丢失 `artifacts/02-pin-live-red.log`。修正工具版本绑定和末组的引用续接，保存原件与调用不变时才接回。真实 CLI 的 `/cost`、权限拒绝和允许、同轮精读、10 张图片、流中撤销、404/500 及普通重试都在同一组验证。第二次 Server 和 CLI 真实重启后普通模式且旧授权无效。重新选择并另授权后，`search` 回读 AMBER_51830 与 ORCHID_5927。再在相同 socket 授权后改为 mock-switched，实际收到 36 个原有工具，无增强和旧授权。Bun 1.5.0 单场景在 `02-model-switch.log` 通过，外层 17.9 s。
- 另用 `artifacts/02-no-cache.ts` 和 `02-no-cache-server.ts` 从本地模拟上游移除两个缓存字段，复用真实 Server 和 CLI。正常终止和 max_tokens 截断均记录合成输入 12、输出 8、缓存读 null、写 null，漏报不显示为 0。截断时保留真实 assistant 用量，产品的自动继续另发一条普通请求，增强工具出现次序为有、无。`02-no-cache.log` 通过，6.6 s。普通回环模型明确回报 0 时仍显示 0。
- 以同一轮 10 份独立 Bash 输出、不同 taskId 和工具调用 ID 验证。红测命中第九条却先给第一条 ID。现在从所命中的消息块解析调用，核对可见配对后放入 tools[0]，其余去重取到 8 条。检索第 9 条、第 3 条再 decompress 都返回对应原件。同区 9 项、204 断言通过。桌面原先将同组的工具页当成另一个组，文件失效时无法管理。加入 groupRef 后同页与跨页管理、失效和不匹配的服务响应测试先红 6 项，再通过 62 项。
- Windows 的 `artifacts/02-scope-red.log` 复现 3 项，含无 Git 目录时原地出现仓库、同会话两个游离提交、已失效外置文件的整组操作。用一次性目录的合成 .git/HEAD 文本夹具，未运行 Git 分支操作。旧读法漏掉无分支记录中可证明的同提交、更早内容，临时真实 CLI 场景 `02-detached-third.log` 在“普通发一条后重选”取不到原摘要。增加仅保留父指针的断点后同样场景 `02-detached-fourth.log` 14.6 s 通过，含关开、重启、换模型。控制通道、可见链、压缩与重绕 40 项、338 断言通过。
- 对照五项选择的 32 种组合，实际进入 SDK 控制器。16 种标准选择均无活动对象。其余 16 种可选中本项，读空页、关闭，不写研究目录。没有装配其他四个模块，32 种整机组合需由 07 验证。同一会话 100 个项目知识引用，重启后按四页逐一验证原文和 memory 两种引用，100/100 对准确，重绕至 55 组后保留 55 条，另 45 条不可用。另有 100 份工具结果页的重启校验。
- 针对上述修改用 `bun --no-env-file test --max-concurrency=1 --timeout=20000 --coverage --coverage-reporter=text ./src/shared/research.test.ts ./src/services/research/ ./src/server/api/research/context.test.ts ./src/server/services/research/context/ ./src/tools/ResearchContextTool/ ./src/utils/__tests__/tokens.test.ts ./src/utils/cleanup.sessionArchive.test.ts ./src/services/api/claudeRequestHistory.test.ts ./src/utils/__tests__/sessionStorageConcurrency.test.ts`，Bun 1.4.3，`artifacts/02-focus-mask.log` 17 文件、199 项、2,838 断言通过，5.75 s。桌面 `bun --no-env-file run --cwd desktop test --run --maxWorkers=2 --minWorkers=1 src/components/research/context/ src/api/researchContext.test.ts src/api/researchContextManagement.test.ts src/__tests__/memorySettings.test.tsx src/components/layout/Sidebar.test.tsx`，`02-desktop-focused.log` 六文件 307 项通过，22.62 s。存在既有 React act 提示。
- TypeScript 5.9.3、缓存的 bun-types 1.4.4，使用临时 `artifacts/02-types.cjs --all` 和 `02-types-base.cjs --all` 按改动的非桌面 TS 文件比较 syntactic/semantic diagnostics，strict、skipLibCheck、noEmit。最初发现模拟场景的查找结果可能为 false，已修正。最新 `02-types-gaps.log` 273 条诊断，退出 1。新增文件或修改行中仅 01 的冻结测试 evidence.test.ts 第 37 行和 shared/research.test.ts 第 61、62 行共三处 TS2769，保持原样。扣除三项本树存量 270，基线 279。按文件与 TS 代码的多重集对照，仅基线多 9 条 src/Tool.ts TS2503。诊断文本仍有联合类型顺序与模块路径差异。此为补充静态检查，全仓类型未通过。

## 真实请求的连续压缩与高水位退出

真实 Server、会话 WebSocket、CLI 和权限控制链，预置合成模型，窗口 200,000，输出预留 8,000。每个用户批次要求回复约 25,000 个英文字符。在第 2 批第 4,096 字符后放入 SENSOR_0002 = ZEPHYR_64057，问题只提供字段名。查询检查发给回环服务器的最终消息中是否有原值。记录的是可见性，不是模型答对率。每条长回复均检查大于 6,200 个估算 token，所有正式组均验证批数。主轮、工具续答、原生压缩、标题分开。没有增加嵌入或子 Agent，模拟输入按 JSON 请求码元数除以 4 向上取整，输出按回复 content 同法。回环中报告该数，流式读写缓存均返回 0。没有真实分词、缓存命中率、价格或模型表现结论。

| 样本 | 主轮 / 续答 / 原压缩 / 标题 | 原值可见 | 总输入 / 总输出 | 主轮峰值 / 全部峰值 | p50 / p95 / 最大 ms | 相邻前缀 B / 总 B | 模拟器峰值 MiB |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 普通，摘要省略原值 | 42/0/1/2 | 2/7 | 4187424/213693 | 176969/183809 | 101.057/210.637/5589.343 | 15021109/16010755 (93.82%) | 109 |
| 普通，摘要保留原值 | 42/0/1/2 | 7/7 | 4187531/213700 | 176969/183809 | 76.153/101.734/4810.751 | 15021514/16011187 (93.82%) | 108 |
| 仅选择增强 | 42/0/1/2 | 0/7 | 3939172/213693 | 139378/183809 | 102.155/228.85/5119.566 | 13037776/15017747 (86.82%) | 116 |
| 另授权，仅自动召回 | 42/0/1/2 | 7/7 | 3942293/213693 | 139378/183809 | 102.689/178.59/5972.515 | 10253295/15030235 (68.22%) | 94 |
| 另授权并查工具 | 42/7/1/2 | 7/7 | 4615901/213910 | 139451/183962 | 103.273/335.364/4535.447 | 12930152/17724069 (72.95%) | 117 |
| 第 24 批前撤回 | 42/2/1/2 | 2/7 | 4202147/213755 | 139451/183962 | 102.912/307.276/6118.311 | 12871543/16069047 (80.10%) | 99 |
| 增强共 70 批 | 87/16/3/2 | 16/16 | 10655600/440456 | 140137/184637 | 152.313/442.221/6006.53 | 28530395/40406326 (70.61%) | 163 |
| 普通共 240 批 | 272/0/10/2 | 2/30 | 30566630/1507970 | 177090/184068 | 76.335/178.022/4578.34 | 108921553/114911666 (94.79%) | 352 |
| 增强共 240 批 | 272/31/10/2 | 30/30 | 31674096/1508932 | 140122/184622 | 127.607/358.751/5589.24 | 89760904/119331334 (75.22%) | 323 |

| 产物后缀 | 主轮入 / 出 | 工具续答入 / 出 | 原生压缩入 / 出 | 标题入 / 出 | 复现参数 |
| --- | --- | --- | --- | --- | --- |
| `plain-loss` | 4002684/213636 | 0/0 | 183809/35 | 931/22 | `off 34 weak` |
| `plain-exact` | 4002791/213636 | 0/0 | 183809/42 | 931/22 | `off 34 strong` |
| `no-grant-34` | 3754432/213636 | 0/0 | 183809/35 | 931/22 | `enabled 34 weak 0 no-grant` |
| `final-c` | 3757553/213636 | 0/0 | 183809/35 | 931/22 | `enabled 34 weak 0 no-call` |
| `guard-34` | 3760801/213783 | 670207/70 | 183962/35 | 931/22 | `enabled 34 weak` |
| `final-exit` | 3755770/213678 | 261484/20 | 183962/35 | 931/22 | `enabled 34 weak 24` |
| `guard-70` | 8529692/440169 | 1571870/160 | 553107/105 | 931/22 | `enabled 70 weak` |
| `mission-a` | 28727882/1507738 | 0/0 | 1837814/210 | 934/22 | `off 240 loss-all` |
| `final-b` | 26718722/1508390 | 3114080/310 | 1840360/210 | 934/22 | `enabled 240 loss-all` |

- 前缀以相邻主轮和续答的 UTF-8 `JSON.stringify({tools,system,messages})` 公共字节计，首条为 0。主轮 wall 包括冷启动、工具续答与既有自动压缩，未包含点授权和读取状态的 HTTP 耗时。RSS 为持有所有模拟请求的回环测试器采样峰值。每组一次有序长任务，测试期间另有仓库检查，延迟不能代替前文的交替热测。
- 34 批各有 42 条用户消息，含首轮和第 18、22、25、28、30、32、34 批后 7 次查询。第 24 批的模拟原生摘要固定保留六项任务与当前请求，两种普通对照只改变原值是否保留。增强不另授权时旧值可能先移出当前窗口，这里 0/7。另授权仅自动召回已达 7/7。再令模拟模型逐次调用 search 时也为 7/7，每次续答均有精读 handle 和 sameAs，原值在请求里仅出现一次。该组较普通丢值组累计多 428,477 输入，不能把更小的主轮峰值当作总节省。第 24 批前切回普通，后续原生压缩和主轮均无新增工具、折叠或 untrustedHistory。此前的真实工具调用保留配对。
- 240 批主动令每次摘要仅保留当前批次指令，连续 10 次原生压缩均发生在 24、47、70、93、116、139、162、185、208、231。普通原值 2/30，增强 30/30，最后仅提供 MISSION_REF 询问初始任务，普通 0/6、增强取回 6/6，包含原目标、约束、进展、失败、决策和下一步。增强仅 27/272 条首请求包含全部六项，检索并未将它们常驻物理窗口。两组原生压缩和标题次数一致。增强组另有 31 次主动工具续答，累计多 1,107,466 估算输入和 962 输出。最新一轮 53.6 s，较早同口径回放 54.2 s，普通 37.1 s。
- 压力测试实际暴露并修复了三类问题。最初按折叠前余量判断工具准入，34 批只出现 2/7 次工具。改按折叠后两种估算较大值，工具出现 7/7，但末两次同键问句挤掉了原值。现将提问排在原值与更正之后，保留翻页。红测见 `02-repeated-red.log`。随后 70 批试验中，原生压缩拿到未折叠原文，一次输入估算 374,866，超过窗口。已把原生压缩需要的下一轮空间纳入判断，不能继续延后时交回原检查。如换成小窗口后原文已超限，仍优先尝试经校验的本地折叠。仅对正压力分档，步长上限为两次输出与窗口 10% 中较小者，避免微小增量反复破坏前缀。34 批同指令实测可复用比例由 54.93% 到 72.95%，仍低于普通组。70 批再测最大 184,637 加 8,000，16/16 命中。相关红测 `02-reserve-red.log` 和 `02-reserve-usage-red.log`。窗口判断是本地估计，单条大输入、模型边界或旧历史本身超限时仍有原提供商限制。
- 本树保留隔离实验源 `artifacts/02-pressure-controls.ts` 和 `artifacts/02-pressure-server.ts`，前者复用仓库 executeAgentFlowAgainstProvider，后者为原 mock-llm/server 的测试副本，替换其固定 12/8 用量并模拟空缓存。使用 Bun 1.5.0 和上文的临时环境，执行 `bun --no-env-file artifacts/02-pressure-controls.ts <新后缀> <表内参数>`。输出在 `artifacts/02-pressure-<新后缀>/{traffic,observations}.json`。前期分组使用等价的 series、exit、mission 夹具，controls 合并了三种开关。早期调试的 first-off、ordinary-weak、ordinary-strong 未确认所有批次长度，已排除。自动审批曾在旧版回放时超时，带批数校验的回放已实际完成。忽略区仅供复核，不导入产品。

## 最终修复与质量复核

下文记录较晚的版本，前文保留修复前的数据和失败。各批次的时间与样本独立，不把早期测量累加成末版通过数。

- 在原生 compact 之后，已离开 SDK 工作集的祖先仍可检索、固定和精读。阻止对已不在窗口的历史再次归档或给出虚假的负节省预览。若原生保留片段与 SDK 的 UUID、逐行签名和完整组一致则允许操作，旧 parentUuid 链也需验证。相应三项失败用例已过。大批共同词占满 1,024 个候选且较新的更正位于分词截断后时，改成先选最稀有的索引项，再与近期最多 128 个只完成部分索引的候选交错，保留 200 万码元上限。两项更正回归已过。
- `control.test.ts` 通过 `__runHeadlessStreamingForTests` 和真实 StructuredIO 检查未选择、损坏、选择、空状态、用户入轮、撤销与重复操作，不访问网络。`turn.test.ts` 通过实际 query 循环、模拟压缩和请求传输检查缺少缓存读数、发送前撤销重新计算，以及 FallbackTriggeredError 触发时恢复普通检查，防止下一次请求继承私有投影。
- 关闭模式的 PATCH 曾被 Esc 和关闭按钮取消。修复后正在撤销时等待宿主确认，失败可以重试或退出。桌面五种语言都说明首次用普通消息握手、单轮授权、五分钟内入轮、命令/取消/图片、工具和前缀风险。
- 英文 Chrome 冒烟在更新长说明后发现应用预览按钮下缘被挡，见 `artifacts/02-ui-release-check/failure.png` 和 `02-browser-final.log`。预览完成后针对该区块执行 `scrollIntoView({ block: 'nearest' })`，覆盖自动滚入视区的回归。实际重跑见下文。

### 索引、窗口和工具结果

两个离线程序现位于 `src/services/research/context/__tests__/`，防止被当成产品模块。沿用前述语料和运行方法，`artifacts/02-bench-scope.log` 使用 Bun 1.4.3，CPU 10–11，并行桌面打包等检查，外层 62.5 秒。表内峰值是整个合成数据和 LocalIndex 对照进程的采样，不能当成产品新增内存。物理原值数表示仅靠窗口能看到的 100 个目标值中的个数。

| 轮次 | 原文 B | 冷索引 ms | 增量 ms | 进程峰值 MiB | 热复核最慢一组 p95 ms | 32k/128k/200k 物理原值数 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 45780 | 22.067 | 10.858 | 204.6 | 5.733 | 100/100/100 |
| 3 | 48632 | 20.142 | 11.120 | 190.8 | 4.918 | 100/100/100 |
| 10 | 59138 | 26.262 | 11.334 | 190.8 | 4.546 | 100/100/100 |
| 100 | 123651 | 23.729 | 8.729 | 216.6 | 5.847 | 100/100/100 |
| 1000 | 643734 | 74.165 | 11.059 | 252.0 | 5.731 | 38/100/100 |
| 10000 | 5910989 | 861.359 | 33.796 | 530.1 | 7.136 | 4/24/39 |

18 个组合的编号查询 Recall@5 和首条均为 1,800/1,800，另有中英文编号问句首条 1,800/1,800。3,600 个无答案查询零误报，无不完整结果。90 次本地压缩共保留 540/540 个阶段标记，1,349 对工具配对检查无破坏，未新增模型请求。最慢一组含复核的热检索 p95 为 7.136 ms。上文另有 10 次原生压缩的连续请求实测。可检索数据不计入物理上下文上限。

`artifacts/02-tool-relocated.log` 使用 Bun 1.5.0，外层 76.5 秒。迁移路径后默认运行，分别做 10 遍普通顺序读取和 1 遍逐页读取。上文 `--full` 是各 10 遍，不相互替代。下表单位 ms，热态为 50 对的 p50 / p95 / 最大值。

| MiB | 冷首个精读页 | 原存储按段读 | 核验后分页 | 10 遍顺序合计 | 1 遍分页合计 | 重写增量 B |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 5.879 | 0.275/0.576/0.968 | 1.709/3.086/3.789 | 17.778 | 428.111 | 0 |
| 10 | 19.067 | 0.300/0.807/1.132 | 1.830/2.862/4.137 | 87.795 | 4447.631 | 0 |
| 100 | 109.005 | 0.681/0.721/0.737 | 3.016/3.349/14.391 | 1145.025 | 56248.041 | 0 |

100 MiB 首次完整核验超过 100 ms。该数是用户主动要求的工具精读，不在每轮自动召回内。批量取回整份文件耗时较高，按需取页更合适。

### 最终请求对照

`artifacts/02-comparison/ab-20261227-040810` 和 `ab-20261227-041631`，同前述命令分别不加选项和加 `-ToggleStudy`，耗时 464.1 s 和 196.5 s，退出均为 0。以 platform.json 和各回放进程记录的 Bun 1.5.0 为准。CPU 4–9，同机并行运行独立 CPU 集的桌面测试。两轮 snapshot.json 的 SHA-256 均为 `c49639aed5ccef235f04f355d9e8492d1fff7bcfcc495dea354633ae5777dece`，结束后逐项重算 53 份服务端、CLI 和测试脚本快照无差异。

每批两侧各 1 个冷轮、10 个预热、50 个热样本，另有 2 次标题和 1 个 HEAD。每侧每批模拟输入/输出 756/504，报告缓存读写均 0。表内用 p50 / p95 / 最大值，时间为 ms，阈值判定以整轮为准。所有差异限于显式授权增加的工具，未见额外模型调用、标题、嵌入或重试。逐轮会话的工具调用能力另见长史试验。

| 场景 | 热对数 | A 整轮 | B 整轮 | p95 差 | A 首字 | B 首字 | 请求有差异/全部 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A/A | 200 | 30.451/40.081/77.886 | 30.659/38.940/76.148 | -1.141 | 26.217/35.069/73.077 | 26.466/33.547/71.158 | 0/252 |
| 普通 | 200 | 30.837/43.662/62.534 | 31.124/43.943/60.766 | 0.281 | 26.358/33.997/58.721 | 26.673/33.878/56.159 | 0/252 |
| 仅选择 | 50 | 29.807/38.095/54.172 | 50.208/62.276/74.961 | 24.181 | 25.717/33.811/50.207 | 44.798/56.698/70.566 | 0/63 |
| 撤回 | 50 | 30.942/45.983/53.845 | 31.129/53.682/62.949 | 7.699 | 26.474/42.058/49.247 | 26.538/49.510/58.514 | 0/63 |
| 逐条授权 | 50 | 30.057/40.041/44.351 | 73.497/86.733/105.506 | 46.692 | 25.505/34.070/39.660 | 50.613/59.267/72.214 | 60/63 |
| 独立 A/A | 200 | 30.607/39.672/49.607 | 30.711/39.110/60.408 | -0.562 | 26.162/34.096/45.687 | 26.437/33.174/54.144 | 0/252 |
| 独立撤回 | 200 | 30.187/37.069/59.256 | 30.451/36.689/50.064 | -0.380 | 25.854/32.167/54.175 | 26.145/31.755/45.611 | 0/252 |

- 默认普通整轮 p95 增加 0.281 ms，满足 2 ms 门槛。全量实验内 50 对撤回增加 7.699 ms，上游接到主请求之前增加 6.331 ms。独立四批 200 对撤回减少 0.380 ms，到达上游之前减少 1.375 ms。两项同源撤回样本一项超标，一项达标。结合早期两次独立测量超过 2 ms，**不能宣称撤回后的尾延迟稳定达标**。不改变门槛，也不只取最后一批。两组撤回后均未挂起选择，授权已清空，历史工具已移除，管理接口 503，没有额外请求或研究文件。撤回已从宿主移除 claim 并释放空 Map，CLI 清除控制器，没有添加预热或异步清扫。当前证据无法把差值归因于单个函数。
- 普通组和仅选择组 36 个工具，无固定提示和工具定义增量。逐轮另授权组热态确认操作单独耗时 4.623/7.365/10.322 ms。从冷轮后的首次授权起，60 次仅增加同一工具 1,261 B，累计增加 75,660 B，36 → 37 个工具。首末回执均估计工具 316、召回和摘要 0。首次切换相邻公共前缀 151019 → 122417 B，随后表不变。三处缓存断点未改。没有真实缓存命中率或账单证据。
- `mock-lean-profile` 的 12 对录制归一后完全一致，标准与精简首个 system / tools / messages 为 27,390 / 86,233 / 1,482 B 和 3,396 / 25,552 / 930 B，工具数 24 与 18，断点均为 3。

| 组 | 冷样本 | 进程启动 | 冷首轮 | 冷首字 | 热态到达上游 | 轮/秒 | 热前缀 B | 全部正文 B | 累计本地估算 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A/A A | 4 | 4085.149/5070.905/5070.905 | 4184.575/4363.339/4363.339 | 4072.128/4239.664/4239.664 | 19.335/25.640/65.432 | 31.132 | 158341/163278/163612 | 38510108 | 9590032 |
| A/A B | 4 | 4073.218/5069.513/5069.513 | 3879.235/5187.129/5187.129 | 3754.684/5030.462/5030.462 | 19.443/26.286/63.091 | 30.991 | 158341/163278/163612 | 38510108 | 9590032 |
| 普通 A | 4 | 3935.610/4568.432/4568.432 | 4259.108/4502.360/4502.360 | 4021.703/4356.453/4356.453 | 19.573/26.611/53.457 | 30.785 | 158341/163278/163612 | 38510108 | 9590032 |
| 普通 B | 4 | 3935.799/4570.189/4570.189 | 4582.951/5615.368/5615.368 | 4453.108/5459.018/5459.018 | 19.716/26.606/49.126 | 30.745 | 158341/163278/163612 | 38510108 | 9590032 |
| 仅选择 A | 1 | 3819.843/3819.843/3819.843 | 4041.851/4041.851/4041.851 | 3914.907/3914.907/3914.907 | 18.924/26.278/43.072 | 31.937 | 158341/163278/163612 | 9627527 | 2397508 |
| 仅选择 B | 1 | 3812.164/3812.164/3812.164 | 4237.637/4237.637/4237.637 | 4130.242/4130.242/4130.242 | 38.504/51.891/61.441 | 19.26 | 158341/163278/163612 | 9627527 | 2397508 |
| 撤回 A | 1 | 3863.328/3863.328/3863.328 | 3952.958/3952.958/3952.958 | 3829.239/3829.239/3829.239 | 19.543/36.715/42.703 | 30.847 | 158341/163278/163612 | 9627527 | 2397508 |
| 撤回 B | 1 | 3857.179/3857.179/3857.179 | 4352.044/4352.044/4352.044 | 4252.088/4252.088/4252.088 | 19.700/43.046/50.528 | 30.411 | 158341/163278/163612 | 9627527 | 2397508 |
| 逐条授权 A | 1 | 3840.616/3840.616/3840.616 | 3950.756/3950.756/3950.756 | 3822.747/3822.747/3822.747 | 19.212/25.329/33.997 | 32.036 | 158341/163278/163612 | 9627527 | 2397508 |
| 逐条授权 B | 1 | 3839.627/3839.627/3839.627 | 4401.251/4401.251/4401.251 | 4293.471/4293.471/4293.471 | 44.054/52.517/65.430 | 13.359 | 159602/164539/164873 | 9703187 | 2416423 |
| 独立 A/A A | 4 | 3766.987/4030.824/4030.824 | 4133.180/4346.392/4346.392 | 4000.946/4218.544/4218.544 | 19.633/25.902/39.499 | 31.597 | 158341/163278/163612 | 38510108 | 9590032 |
| 独立 A/A B | 4 | 3769.407/4023.408/4023.408 | 4007.707/4214.855/4214.855 | 3885.904/4089.065/4089.065 | 19.506/26.528/46.153 | 31.385 | 158341/163278/163612 | 38510108 | 9590032 |
| 独立撤回 A | 4 | 3812.745/5911.284/5911.284 | 4184.617/4594.328/4594.328 | 4055.968/4444.996/4444.996 | 19.352/25.561/46.240 | 31.968 | 158341/163278/163612 | 38510108 | 9590032 |
| 独立撤回 B | 4 | 3805.766/5910.753/5910.753 | 4058.110/5312.864/5312.864 | 3940.255/5159.517/5159.517 | 19.309/24.186/38.925 | 31.933 | 158341/163278/163612 | 38510108 | 9590032 |

| 组 | A/B Server 峰值 MiB | A/B CLI 峰值 MiB | A/B 会话增量中位数 B | A/B 目录总增量中位数 B | A/B 索引增量中位数 B | A/B 增强文件数 |
| --- | --- | --- | --- | --- | --- | --- |
| A/A | 181.9/179.5 | 297.4/305.7 | 293365/293365 | 6276926/6313958 | 2464216/2501248 | 0/0 |
| 普通 | 182.2/178.3 | 302.1/267.2 | 293365/293365 | 6242416/6275330 | 2435376/2468288 | 0/0 |
| 仅选择 | 178.6/178.2 | 286.8/271.5 | 293365/303735 | 6319087/6708431 | 2505392/2521896 | 0/0 |
| 撤回 | 180.4/179.4 | 296.0/281.5 | 293365/293535 | 6396381/6435094 | 2583672/2620752 | 0/0 |
| 逐条授权 | 177.7/182.1 | 303.4/297.6 | 293365/427668 | 7197688/7247718 | 2682576/2526040 | 0/1 |
| 独立 A/A | 184.4/182.5 | 301.4/304.3 | 293365/293365 | 6262992/6293381 | 2455952/2480672 | 0/0 |
| 独立撤回 | 181.9/182.6 | 298.5/285.3 | 293365/293535 | 6289260/6298624 | 2476552/2484768 | 0/0 |

总目录包括原产品库、WAL、临时文件与会话。各进程峰值不在同一时刻，不能相加当成实际整机开销。模拟端固定用量不随请求长度变化，累计本地估算包括重复前缀和辅助标题，不能用来推断费用。

### 仓库检查与差异判定

测试从此树执行，环境和命令行参数见前文。日志名均相对 `artifacts/`。时间为外层实测秒，脚本内部时间另注。不同 Bun 版本分开记录。先跑聚焦，再执行 `bun run check:impact` 和选中检查，最后对改过的路径重测。默认发现和显式 73 个路径两种检查均退出 0，见 `02-impact-end.txt`、`02-impact-all-end.txt`。末次 `02-impact-closed.log` 也列出 73 项。CLI core 的合并策略仍为 blocked，需 `allow-cli-core-change` 标签和维护者审核，未申请或更改仓库状态。

选中的 **10 项检查中 7 项通过、3 项失败**。以下脚本均用 `bun run`。通过的条目只代表所列运行和环境。

| 命令 | 结论 | 记录 |
| --- | --- | --- |
| `check:policy` | 通过 | 1.4.3，335.9 s，38 文件，608 通过、1 跳过、6,718 断言。`02-policy-final.log` |
| `check:persistence-upgrade` | 通过 | 1.4.3，早期文件占用和超时，完整复核 81.3 s 通过。`02-persistence-scope.log` |
| `check:provider-contract` | 通过 | 1.4.3，91.9 s，46 套，共 1,149 通过。`02-provider-scope.log` |
| `check:chat-contract` | 通过 | 1.5.0，97.5 s，WebSocket 166、conversation 139、桌面 607。`02-chat-scope.log`。早期 1.4.3 在会话测试中多次超时，停滞后只终止本次测试进程，退出 255，未算通过。 |
| `check:agent-flow` | 通过 | 1.4.3，5.3 s，9/9。`02-flow-scope.log` |
| `check:agent-e2e` | 通过 | 1.5.0，688.8 s，15 项专项含 mock-research-context，35 项脚本、221 次回环请求、21 项 replay。`02-e2e-final.log`。原 1.4.3 下 team-review 出现 workRemoved=false，早期 1.5.0 完整运行 1,271.6 s 亦通过。 |
| `check:native` | 通过 | 1.4.3，556.7 s，离线 Rust，通过侧车 3 文件 49 项、跳过 2，Electron 72 文件 1,261 项、跳过 1。Vite 4,776 模块、preview 生成 0 个 stub，Windows x64 目录包清单 1,166 个文件。`02-native-latest.log` |
| `check:server` | 失败 | 1.5.0，1,222.9 s，959 文件，934 首次通过，3 个重跑通过仍按失败处理，15 个复现失败、7 个整文件跳过。`02-server-end.log` |
| `check:desktop` | 失败 | 1.4.3，最新 1,622.6 s，lint 通过，784 文件，777 通过、6 失败、1 跳过，12,926 测试通过、25 失败、8 跳过。该命令未进入 build，构建另见 native。`02-desktop-last.log` |
| `check:coverage` | 失败 | 1.5.0，3,301.525 s，3 套采集通过、2 套失败。`coverage/2026-12-26T17-23-00-420Z/coverage-report.md` |

复核细目如下。

1. 按行排序后将 `agent-e2e/replay/drift.md` 与同提交原始导出的 `02-replay-base-drift.md` 做含重复项的比较，均为 190 项，99 条工具表、91 条 max_tokens，没有新增漂移。没有重录。
2. 最新服务端 3 个不稳定文件是 antigravity-acp、cronScheduler.admission 和 voice/sherpa/install，含 Windows 临时 rename 权限问题。另 22 个复现失败和跳过文件都在前述 33 个基线对照内，逐文件计数一致，32 个稳定失败的测试名与 `02-pairs/*.base.log.json` 对应集合一致。02 的 10 个测试文件和 01 三个文件通过。全量期间有增补，最新聚焦 `02-focus-all.log` 共 17 个文件，含 tokens、cleanup、claudeRequestHistory、sessionStorageConcurrency，212 通过，2,962 断言，21.77 s。
3. 桌面第一轮 2,603 s，776 文件通过、7 失败、1 跳过，12,880 项通过、26 失败、8 跳过，之后修复 SessionMemoryDialog。原提交与本树对照 `02-desktop-base.log`、`02-desktop-same.log` 分别 63.7 和 59.5 s，均 3 文件通过、3 失败，15 项通过、22 失败。两个 macOS 脚本在 Windows 分别失败 15 和 7 项，theme/contrast 读取 CRLF 的 global.css 找不到多行选择器，在 LF 副本上 60/60。原有 packagingOptimization、main.production、mockPaths 单测隔离通过。第二轮 `02-desktop-complete.log` 916.7 s，780 文件通过、3 失败、1 跳过，12,915 项通过、22 失败、8 跳过，和这三份原提交问题一致。
4. 最后全量除上述三文件外，native-agent-desktop-vendor 和 main.production 分别超出 5 s 和 30 s，单进程保留原超时参数复跑 4/4，见 `02-late-timeouts.log`，13.3 s。剩余 1 项是本次新增滚动测试。React 可先提交按钮、再执行被动 effect，故仅等按钮存在可能过早。改成等待真实包含按钮的面板执行滚动，仍检查没有提交应用请求，未放宽阈值。单文件 38/38，见 `02-await-scroll.log`，7.4 s。修复前已通过的带覆盖聚焦为 6 文件 313 项，75.35 s，另跑 i18n 与 API 两文件 29 项，21.21 s，含 14 项重叠。最终复核数字单列如下。
5. 官方覆盖报告 Server/API、Agent tools、Agent utils 行覆盖分别 89.23%、54.38%、48.65%。脚本按 LCOV 判定这三套采集通过，执行测试本身退出 1，且有目标缺口。适配器 82 文件 1,091 通过、2 失败，32.88 s。同提交原始副本 `02-adapters-evidence.log` 56.36 s，82 文件同样 1,091/2，均是 Telegram entrypoint session routing 的 pending permission delivery 去重和 resolution 保留两种 send fails 取值。桌面覆盖运行时遇到修复中的 7 项撤销红测、22 项 macOS 脚本、main.production 和 ERR_IPC_CHANNEL_CLOSED。已聚焦复核，没有把官方门禁改成通过。
6. `COVERAGE_BASE_REF` 与 detached HEAD 一致，官方三点比较没有纳入未提交变更。补充脚本 `02-lines.ts` 复用仓库 parseChangedLinesFromDiff 和 evaluateChangedLineCoverage，合并旧 LCOV 与更近的同路径聚焦报告，排除冻结副本、测试和开发用例。服务端仅跟踪行 111/158（70.25%，低于 90%），含新增 2,477/2,540（97.52%）。桌面仅跟踪行 394/394，含新增 1,099/1,107（99.28%）。见 `02-lines-fresh.log`、`02-lines-ui-all.log`。这是补充证据，不能替代官方报告。
7. `02-type-all.log` 的 TypeScript 5.9.3 非桌面 strict 对照涉及 53 个文件，诊断 273 条，退出 1。已修正本轮新增三个测试类型错误。新增文件或改动行只剩冻结测试副本三条 TS2769，交给 01 和 07。除去这三条后为 270，基线 279，差额为原 src/Tool.ts 的九条 TS2503。

### 实际界面与跨进程复核

- 在临时浏览器 profile、socket、配置目录和模拟服务下复用仓库浏览器场景，执行 `bun --no-env-file -e 'import {runContextBrowserSmoke} from "./scripts/quality-gate/desktop-smoke/research-context.ts"; await runContextBrowserSmoke(process.cwd(),"artifacts/02-ui-scroll")'`。Bun 1.5.0，外层 97.6 s，内部 92,262 ms。英文 Chrome 复核通过，15 张截图，含明暗、503 重试、管理预览、下一轮计划、发送后回执、撤销、36 组分页。人工核对 `02-ui-scroll/04-preview.png` 的应用按钮已完整显示。前 7 条真实用户消息工具数依次 36、36、36、36、37、36、36。第 5 条另授权，第 6 条仅有已经应用的摘录，摘要估计 77，净变化 −187，第 7 条退出后恢复原文，另有 29 条普通消息用于分页。没有背景轮询。
- 最终 Windows 目录包由本树生成。预览构建副作用仅在本树，核对既有文件摘要后已还原。Swift 在 Windows 不适用。未签名、未安装、未走更新或发布。
- 在临时环境执行 `bun --no-env-file artifacts/02-packaged-context.ts clean-exit`，使用包内编译的 Server 与 CLI，通过 98 条观察，含重启与切模型。前两次业务完成但 Windows 清理工作目录 EBUSY，夹具在等待释放时增加 250 ms 重试，`02-packaged-clean-exit.log` 最终退出 0，15.9 s，详见 `02-packaged-clean-exit/observations.json`。
- `bun --no-env-file artifacts/02-packaged-electron.ts packaged-languages zh zh-TW en jp kr` 在临时隐藏 Electron 主进程用实际 asar、preload 和本机侧车，39.7 s，内部 38.918 s。五语每种核对 4 次本机 HTTP 200、2 次原生方向键和 4 张截图。例见 `02-electron-packaged-languages/zh/02-confirm.png`。另跑 `bun --no-env-file artifacts/02-packaged-send.ts send-graceful en`，最初强制关窗退出码 3，改测试主进程为自然 app.quit 后，15.1 s，内部 14.399 s，退出 0。普通 → 单次授权 → 切回普通三次包内发送的工具数为 36、37、36，仅第二次含 ResearchContext。见 `02-electron-send-graceful/en/requests.json` 与 `05-plan.png`。正式主进程其他 IPC 和真实服务商未验证。

### 收尾复核与可复现范围

- 最终仅修正了桌面测试对 React effect 的等待。用 Bun 1.4.3 运行 `bun --no-env-file run --cwd desktop test -- --run --maxWorkers=2 --minWorkers=1 src/components/research/context/ src/api/researchContext.test.ts src/api/researchContextManagement.test.ts src/__tests__/memorySettings.test.tsx src/components/layout/Sidebar.test.tsx src/i18n/index.test.tsx`。7 文件、328 项全通过，外层 28.1 s，内部 26.86 s，见 `02-context-focused-final.log`。随后结果核对包含 `bun --no-env-file run --cwd desktop lint`，ESLint 与 tsc --noEmit 通过，50.4 s，见 `02-desk-lint-final.log`。没有用聚焦结果覆盖全量失败记录。
- 终检运行 `git diff --check`、`git diff`、`git status --short -uall`。32 个已跟踪文件与上文逐处行号一致，另单独阅读并核对 41 个未跟踪文件（含 35 个本项文件和 6 个 01 副本）。无未列出路径、暂存差异或冲突标记。六个公共副本逐文件 SHA-256 与上表和 01 的当前内容相同。
- 保留本树内可复核的合成数据报告、忽略区夹具、工作依赖和 Windows 调试目录包。已保存基线 replay 漂移报告。清理了本次临时导出的原提交副本、六个空的测试临时目录和单次构建工具副本，合计约 3,623 MiB。复现基线需从文首的同一提交重新导出，复现构建需按前述版本准备临时工具。忽略目录不在交付文件清单中，不将生成物或证据副本纳入代码合并。

## 本轮深度复核

2026-12-27，仍为本页首行的 detached 工作树。再次核对 01 的六份文档、提示、相邻树交接和本区规则，复用已有工作。改动前 53 个源码文件与上一轮真实请求快照 `artifacts/02-comparison/ab-20261227-041631/snapshot.json` 一致。沿用已有选择宿主、SessionSocket、CLI 控制、原生中断、工具外置、研究契约和本地检索。没有增加第二套存储、常驻任务、权限开关或模型调用。实验仅使用隔离目录、已安装依赖、合成消息和回环传输。没有再次执行浏览器诊断。

### 问题、复现和修复

本节简写日志 `X` 指本树 `artifacts/02-deep-X.log`。以下均先复现，再修复并回归。

1. 同前缀设备号会串号，查询指定原值可能摘到日志里的最后一次更正。现在分词时识别带数字的连字符标识符，检索仍走原有倒排表与候选上限。裸号优先最新记录，包含值的查询优先整段字面命中。保留原字符串的 UTF-16 坐标，大小写转换长度变化不会移动引用。测试覆盖 1,050 个相邻编号、中英文提问、同一块前后两次读数、大小写扩展及 `700` 与 `7000`、`700.5` 的边界。一般自然语言和不完整请求仍按相关性搜索，精读前须核对引用。
2. 已归档或压缩的组被恢复或固定时，旧回执会误报零增量。改为只对仍在当前工作集且能实际折叠的整组反算一次，已被原生 compact 移出窗口的祖先仍为零。相同 requestId 仍走旧幂等记录。旧工具事件此前可能借同名新调用重新显示。现在记录配对指纹，只投影仍属于可见组的引用，且不外发指纹。以上两项见 `recall-red` 的 5 项复现与 `recall-green` 的 62 项通过。边界和整组管理另见 `bounds-red` 两项失败、`bounds-green` 仍有一项失败，以及 `bounds-green2` 47 项通过。
3. 操作在上一轮最后一个模型回复写入前保存时，组会在回复落盘后扩展。仅在整段原前缀可重算验证时重新绑定，歧义文件不能再出现在工具提示、保存结果、事件和计划的文件引用中。计划里保留该组的对话引用，允许取消固定或恢复，不影响同组其他已验证文字。
4. 原始工具存储以调用 ID 建文件名，遇到已有文件时保留首次写入。单看重绕后的活动链无法证明文件归属。现在在同一遍有界历史读取中，按调用与返回两端跟踪物理记录指纹。同一行重放保留绑定，不同物理记录占用同一 ID 时阻止文件读取和整组折叠。相同会话内被排除的子线程或其他工作目录记录只留 ID 冲突标志，永远不提供文本。每行最多检测 256 个端点，全程最多 250,000 个，超出则停止外置回读、保留可见文字并报告不完整。没有打开其他 Agent 的独立历史文件。两项隐藏来源用例由 `hidden-red` 失败变为 `hidden-green` 五文件 83 项、1,869 断言通过。
5. 一对有相同 ID 的记录和裸 `<persisted-output>` 标签不足以绑定文件。普通文件现在复用 `buildLargeToolResultMessage`、`generatePreview` 和 `PREVIEW_SIZE_BYTES` 核对原生包装、预览及显示长度。路径只是显示字段，不用于选取文件。首个 4 KiB 放不下多字节预览时才补读下一页。在原有文件摘要分块中同时核算 UTF-16 长度，ASCII 块无需解码，跨块 UTF-8 不截断。Bash 和 PowerShell 的独立任务文件仍按结构化 ID、大小和宿主路径验证。仅标签、头部被改写和相同预览但显示长度不同的文件在 `notice-red` 全部复现，修复后 `notice-green` 81 项通过。原始通知仅提供取整后的长度和有限预览，首次打开之前，扫描范围外且具有同一预览及同一显示长度的另一文件不能仅靠通知鉴别。首次成功读取后所有分页另绑定文件版本与全文件摘要。过期、缺失或旧格式无法验证时保留原始会话，不回读文件。
6. 选择宿主达到 256 个条目时，已退出或被替换的 CLI 曾占满容量。只在容量不足时对照现有进程代次回收失效会话，不清理待启动、活跃或还在等待停用回执的会话，不引入后台计时器。控制器已经停用时，同步告知宿主撤销状态，单条无效引用不会关闭整场会话。
7. SDK 在撤回时可能正常结束、抛出中断错误，或已显示工具调用。原逻辑分别可能误报完成、模型错误、达到轮次限制。只在增强发包的有效期内把选择撤回连接到原生中止控制器，使用原有执行器生成配对的取消结果并在 finally 解绑。避免撤回后额外重试、错误收尾或取消下一轮。见 `revoke-red` 4 项失败到 `revoke-green` 33 项、404 断言通过。
8. 短会话曾重复计算固定前缀预算和执行不必要的来源核对。预检与实际渲染现在共用折叠候选选择，显式标记优先、自动仅尾部 256 组且一次最多 32 组，最近两组保留。没有候选也没有主动读取授权时跳过这些工作。已有可用 usage 时推迟固定预算估计，遇到真正折叠、模型切换、手动计划或主动回读仍核验原有窗口、输出、权限、作用域和版本。`opt-red` 2 项失败，`opt-green` 114 项、1,941 断言通过，包含第 4 组在 310 组历史中的手动计划。

### 迁移与交接增量

- 在现有 v1 账本及 v2 manifest 的 active.events 内，仅对包含工具结果的事件存储可选 `pairBindings`，每个事件最多 32 项。读取旧版时，缺少归属证据的工具位置内存迁为 null，旧事件和未知字段保留，旧工具引用不可重新授权。只读打开不会改文件，下次成功写才原子发布。原始消息、工具文件、用户设置和桌面存储均没有新格式。回滚可停用增强并沿原产品读取 JSONL，保留账本，勿将旧事件绑定视作新授权。
- 03 仍使用版本 1 的 state / commands / previews，分页和错误码不变。撤回确认后读取 state 返回 503。历史事件可能有空 refs。仅剩管理用会话引用时不要用旧工具 ID 打开文件。restore 或 pin 的正值为下一次请求预计恢复的开销。工具提示、召回、摘要估算、缓存读写与实际用量仍分开，不能根据状态计划或中断响应的零值推断服务商账单。
- 07 共享文件仅在上表的 `src/query.ts` 和 `src/cli/print.ts` 更新接线，行号已经刷新。其余变更在上表已经列明的 02 所属目录与测试内。01 冻结副本没有增量。

### 本轮文件与测量依据

对首轮交付的增量共 21 个代码和测试文件，无新增公共入口。已跟踪的是 `src/query.ts`、`src/cli/print.ts`。本树已有的未跟踪 02 文件中修改了以下 19 个。

- `src/server/services/research/context/host.test.ts`
- `src/server/services/research/context/host.ts`
- `src/services/research/context/__tests__/toolOutput.bench.ts`
- `src/services/research/context/control.test.ts`
- `src/services/research/context/control.ts`
- `src/services/research/context/engine.test.ts`
- `src/services/research/context/engine.ts`
- `src/services/research/context/history.test.ts`
- `src/services/research/context/history.ts`
- `src/services/research/context/ledger.ts`
- `src/services/research/context/projection.ts`
- `src/services/research/context/toolOutput.test.ts`
- `src/services/research/context/toolOutput.ts`
- `src/services/research/context/transcript.test.ts`
- `src/services/research/context/transcript.ts`
- `src/services/research/context/turn.test.ts`
- `src/services/research/context/turn.ts`
- `src/tools/ResearchContextTool/ResearchContextTool.test.ts`
- `src/tools/ResearchContextTool/ResearchContextTool.ts`

另更新本交接。以文首下方的 32 个已跟踪路径和 41 个新增路径为完整清单，其中 6 个 01 副本必须排除。下列 `artifacts/` 夹具、快照和日志只用于本机复核，不作为产品改动交付。

迁移测试还复现过一处边界问题。服务端先前会剔除未知事件字段，CLI 组装返回值时却仍带着这些字段。现已在 CLI 直接使用 `contextEvent` 的公开 schema 组装返回值，未知字段仅留在账本。见 `event-red` 的一次失败及 `event-green` 四文件 75 项、1,683 断言通过。

### 已选增强、无可折叠内容时的准备时间

本地微基准 `bun --no-env-file artifacts/02-selected-hot.ts`，Bun 1.5.0，CPU 掩码 0xC00，200k 窗口，8k 输出，36 个合成工具及 22,800 字符系统文本。仅测 ContextTurn 构造、beforeCompact、prepare 和 withdraw。以没有手工计划、没有单轮回读授权、每组只含短提示和 OK 的夹具测各 1 次首次、10 次预热和 100 次热态。改前改后均不生成请求投影。首次值在同一进程内依序取得。时间单位 ms，热值依次 p50 / p95 / 最大。核验调用数为引擎 valid 路径里的夹具回调计数，不含普通的宿主控制与发送。见 `hot-before`、`hot-after`。

| 组数 | 首次，前 / 后 | 改前热态 | 改后热态 | 核验调用，前 / 后 |
| --- | --- | --- | --- | --- |
| 3 | 14.3933 / 5.2934 | 1.1452 / 1.4133 / 16.8403 | 0.0611 / 0.0741 / 3.4347 | 111 / 0 |
| 50 | 0.8181 / 0.3424 | 0.6749 / 0.8519 / 2.3509 | 0.0323 / 0.0415 / 0.0641 | 111 / 0 |
| 500 | 1.3287 / 0.2026 | 0.8555 / 1.6886 / 29.3181 | 0.0345 / 0.041 / 0.0564 | 111 / 0 |
| 1500 | 1.5513 / 0.2209 | 1.2589 / 1.658 / 4.9694 | 0.0227 / 0.0296 / 0.0465 | 111 / 0 |

该微基准只比较本轮优化本身，不能换算成普通路径的节省率或整轮提速。

### 已授权再撤回的回环对照

复用真实 Server、SessionSocket、SDK、CLI 和脚本模型。运行 `powershell.exe -NoProfile -NonInteractive -File artifacts/02-comparison/after-use.ps1 -Batches 4 -Samples 50 -Warm 10`，Bun 1.5.0，CPU 掩码 0x3F0。每批在两份隔离 HOME 与合成项目中，对文首原提交 A 和本树 B 交替先发，初始一次冷启动，10 对热身，50 对先授权再撤回，另 10 对热身、50 对稳态，最后真实调用一次 search 与 decompress 后再退出。会话的选择、授权和撤回均经过本机受信 API。系统、消息、工具、缓存、调用数与原始 Content-Length 由夹具逐轮断言。两边用户历史一致时逐条比对，保留既有的临时 ID 归一规则。

第一组为并发压力下运行，耗时 235.45 s，见 `after-use` 和 `artifacts/02-comparison/after-use-20261227-111950-96a365e6/` 的 snapshot、脚本副本、四批原始数据、after-use-summary.json。该快照在本轮最后的外置文件和事件传输校验前取得。机器同时在做类型、迁移和其他检查，观察到可用物理内存最低 403 MiB，保留所有异常值。下表按全部 200 对计算最近秩，不平均各批 p95。A、B 各列依次 p50 / p95 / 最大，单位 ms。

| 操作 | A 整轮 | B 整轮 | A 首字 | B 首字 | p95 差 | 同对差中位数 | B 较慢对数 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 另授权含工具说明 | 33.413 / 85.567 / 706.558 | 75.984 / 144.543 / 364.882 | 28.612 / 65.228 / 570.819 | 52.343 / 89.099 / 237.825 | 58.976 | 41.177 | 194 |
| 撤回后首轮 | 31.429 / 72.425 / 1072.881 | 32.445 / 62.435 / 629.79 | 26.81 / 61.815 / 986.187 | 27.724 / 51.666 / 535.261 | -9.99 | 0.539 | 106 |
| 后续稳态 | 33.723 / 156.954 / 591.366 | 34.178 / 173.973 / 1749.612 | 28.948 / 144.218 / 486.994 | 29.453 / 121.683 / 1553.366 | 17.019 | 0.243 | 104 |

- 含工具说明时，每轮仅多 1,261 B。撤回后首轮 A、B 各 33,383,320 B，稳态各 37,126,260 B，所有对照都无新增字段、工具、模型请求或提示字节。整轮 p95 差分四批为 +2.296、+2.993、−1.657、+20.504 ms 和 −2.686、+2.003、+14.864、+260.383 ms。首轮合并满足目标，稳态合并超标。合并 p95 差与逐对差中位数是两种量。单侧最慢样本不一定来自同一对，不能只用其中之一断言有无回归。
- 选择 PATCH、单次授权、撤回前 GET、撤回 PATCH 分别为 17.130/40.381/270.845、4.464/11.385/29.698、2.400/7.944/26.410、5.873/11.095/77.071 ms。撤回确认到下一次发送 0.011/0.023/0.050 ms。按实测热段首发至末条完成的墙钟时间计，交替授权与撤回合计 800 轮，11.941 轮/s。独立稳态 400 轮，12.552 轮/s。上一轮用 1,000 除以平均耗时得到的数仅为串行服务率换算。
- 每批两边共有相同的 2 个辅助请求和 1 个 HEAD。A 每批主请求 184 次，B 为 186 次。新增的 2 次仅来自批末明确授权的工具精读链。4/4 组原值都只能在精读后看见。随后退出只发一条普通请求，工具数为 36，旧的合法工具调用与不透明回执仍在历史中，每批多 696 B 消息。不能将撤回描述为删除历史，也不能将这 4 对与上方两组 200 对混算。

### 最新长历史矩阵

同上文[长历史实验](#长历史修订值与可逆归档)的语料、种子和逐字核对方法。以 `bun --no-env-file src/services/research/context/__tests__/context.bench.ts` 复测，Bun 1.5.0，亲和掩码 0xF，149.26 s，全部断言通过。原始数据 `matrix` 含每组初次、100 次热查询与 100 次未命中、重启、折叠和 SQLite 文件及 WAL 大小。并行有其他检查，观察到的延迟含争用。单位 ms，内存为采样 MiB。单进程峰值包括两侧及用例构造，增量列为首次建表前后差值。

| 轮 | JSONL B | 增量 B | 初读索引 | 增量读 | 原索引 | 增量 RSS | 峰值 RSS | CPU | 进程内耗时 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 45780 | 157 | 94.865 | 40.708 | 643.45 | 0.902 | 206.707 | 6562.5 | 11707.802 |
| 3 | 48632 | 157 | 73.205 | 32.716 | 403.103 | 1.141 | 203.398 | 5296.875 | 7007.498 |
| 10 | 59138 | 158 | 32.139 | 17.164 | 220.138 | 2.84 | 194.93 | 4453.125 | 4888.013 |
| 100 | 123651 | 159 | 33.446 | 11.305 | 525.317 | 2.477 | 222.125 | 7953.125 | 10100.143 |
| 1000 | 643734 | 160 | 94.074 | 5.912 | 585.015 | 9.23 | 245.488 | 11437.5 | 17579.136 |
| 10000 | 5910989 | 161 | 867.293 | 22.142 | 13382.598 | 67.813 | 418.988 | 20890.625 | 45525.182 |

各窗口按 4,096 输出和测试余量选取物理工作集。每行 100 个修订事实，原索引列为现有历史搜索前五包含最新值的数量。其结果用于浏览，保留历史中的旧值也是正常行为。增强每行首位及前五均 100 个，含编号问句首位也为 100 个，缺失编号及问句均未命中。原索引合计前五为 1,395/1,800。增强会话检索未调用模型。90 次应用、540 次阶段核对、1,349 对保留调用与结果及重绕检查通过。物理窗口可见的精确值往往更少，例如一万轮、32k 时只有 4 个。时间栏为 p50/p95/最大 ms。局部精读只含合成环境原文核对，不含模型、授权 UI 或联网。

| 轮/窗口 | 原前五 | 阶段核对 | 配对 | 物理事实前/后 | 估算输入前/后 | 摘录估算 | 初次/重放前缀 B | 账本 B | 检索 | 含精读 | 问句含精读 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1/32k | 100 | 0 | 1 | 100/100 | 6342/6342 | 0 | 45938/45938 | 0 | 2.004/11.89/16.554 | 10.578/28.714/49.968 | 11.199/27.307/49.709 |
| 1/128k | 100 | 0 | 1 | 100/100 | 6342/6342 | 0 | 45938/45938 | 0 | 1.692/7.187/22.215 | 9.834/31.934/55.962 | 9.021/27.846/49.836 |
| 1/200k | 100 | 0 | 1 | 100/100 | 6342/6342 | 0 | 45938/45938 | 0 | 1.13/2.506/16.761 | 5.116/11.679/35.146 | 4.745/14.321/24.679 |
| 3/32k | 67 | 0 | 1 | 100/100 | 6898/6898 | 0 | 48790/48790 | 0 | 0.989/2.301/5.268 | 3.781/8.342/10.723 | 3.906/12.314/31.14 |
| 3/128k | 67 | 0 | 1 | 100/100 | 6898/6898 | 0 | 48790/48790 | 0 | 1.286/5.587/10.548 | 5.455/14.761/23.12 | 5.793/13.62/26.66 |
| 3/200k | 67 | 0 | 1 | 100/100 | 6898/6898 | 0 | 48790/48790 | 0 | 1.175/3.092/6.763 | 5.055/12.174/16.254 | 4.465/11.166/19.296 |
| 10/32k | 40 | 0 | 2 | 100/100 | 8859/8859 | 0 | 59297/59297 | 0 | 1.201/3.702/15.01 | 4.65/10.127/60.538 | 4.672/11.038/23.039 |
| 10/128k | 40 | 0 | 2 | 100/100 | 8859/8859 | 0 | 59297/59297 | 0 | 0.901/2.447/7.885 | 3.728/8.769/12.735 | 3.545/8.1/14.435 |
| 10/200k | 40 | 0 | 2 | 100/100 | 8859/8859 | 0 | 59297/59297 | 0 | 0.598/1.028/2.22 | 2.056/3.668/5.142 | 2.123/4.231/6.006 |
| 100/32k | 61 | 60 | 14 | 100/90 | 16383/13788 | 770 | 101011/111254 | 16718 | 1.075/1.878/5.776 | 3.276/5.418/16.98 | 3.435/6.89/13.743 |
| 100/128k | 61 | 60 | 14 | 100/90 | 16383/13788 | 770 | 101011/111254 | 16718 | 1.456/3.355/20.668 | 4.748/10.194/25.285 | 4.397/10.943/20.906 |
| 100/200k | 61 | 60 | 14 | 100/90 | 16383/13788 | 770 | 101011/111254 | 16718 | 1.339/3.16/20.011 | 4.364/8.981/22.889 | 4.207/10.551/15.723 |
| 1000/32k | 97 | 60 | 53 | 38/37 | 25812/23705 | 770 | 240522/249589 | 16738 | 1.805/6.155/8.704 | 6.013/13.674/30.459 | 6.052/19.566/34.281 |
| 1000/128k | 97 | 60 | 142 | 100/99 | 59179/57072 | 770 | 625764/634831 | 16738 | 2.042/9.102/16.762 | 7.882/26.346/40.159 | 8.009/24.77/37.756 |
| 1000/200k | 97 | 60 | 142 | 100/99 | 59179/57072 | 770 | 625764/634831 | 16738 | 1.519/8.811/30.598 | 5.043/29.587/105.625 | 5.057/31.813/67.489 |
| 10000/32k | 100 | 60 | 58 | 4/4 | 25840/23738 | 770 | 252795/261810 | 16758 | 1.463/8.998/26.236 | 5.04/18.38/34.475 | 5.634/19.593/48.904 |
| 10000/128k | 100 | 60 | 343 | 24/24 | 121839/119737 | 770 | 1431669/1440684 | 16758 | 2.338/9.937/18.325 | 10.346/22.077/32.465 | 11.046/23.937/28.191 |
| 10000/200k | 100 | 60 | 557 | 39/39 | 193834/191732 | 770 | 2315842/2324857 | 16758 | 2.022/12.988/21.882 | 9.091/32.303/120.829 | 9.11/30.402/62.043 |

各组检索 p95 最高 12.988 ms，含精读 32.303 ms，带问句含精读 31.813 ms。单次含精读最大 120.829 ms，超过 100 ms 自动召回等待上限，该上限由运行时另用慢读用例验证会撤回该轮增强。不能根据这些固定编号结果宣称一般语义召回率或物理窗口扩大。

### 单次授权且全部文字已在工作集的优化

慢盘复核期间又找到一处无效搜索。先前查询后才按消息 UUID 去掉全部已在窗口中的证据。现在按实际消息 ID 检查，组数超过现有消息数或首个缺口就停止。没有本轮折叠且全部来源已在工作集时不调用自动文字搜索。只要有折叠就继续搜，避免保留原 UUID 的摘要误判为原答复。已保存的外置证据仍走原验证步骤，用户明确授予的工具、权限、预算和最后一次发送前校验不变。新增测试保持前后行数相同，只替换答复一行，验证从零次搜索变成一次并准确召回。见 `present-red`、`present-red2`（预计零次，实际一次）及 `present-green`。

与上面准备时间实验相比，此处每次均另给主动读取授权，使用 `bun --no-env-file artifacts/02-visible-hot.ts`。亲和掩码、工具、系统文本与样本数不变。原始报告 `present-before`、`present-after`。各 111 次中 1 次首次、10 次热身、100 次热态。时间 ms，热态为 p50 / p95 / 最大，含没有生成投影的尝试。

| 组数 | 首次，前 / 后 | 改前热态 | 改后热态 | 自动搜索，前 / 后 | 无投影，前 / 后 |
| --- | --- | --- | --- | --- | --- |
| 3 | 49.3299 / 71.0688 | 4.3794 / 29.1716 / 254.1871 | 2.5612 / 41.8997 / 108.5101 | 111 / 0 | 0 / 0 |
| 50 | 5.2695 / 5.3385 | 2.537 / 12.5071 / 49.1051 | 2.5088 / 26.3594 / 63.5341 | 111 / 0 | 0 / 0 |
| 500 | 3.7216 / 267.1279 | 3.6901 / 36.9536 / 150.7303 | 3.2744 / 36.6345 / 189.7823 | 111 / 0 | 0 / 0 |
| 1500 | 5.9559 / 3.7301 | 6.3742 / 65.4721 / 242.1701 | 3.7589 / 32.2655 / 159.6064 | 110 / 0 | 1 / 0 |

共 444 次调用，原来 443 次触发搜索，改后 0 次，授权工具在 444 次中全部可用。受并行检查与 Windows I/O 抖动影响，前两档 p95 上升，后两档下降，不能归因为固定的整轮收益。该实验不发送模型请求，不使用系统时钟替身。

### 同一用户轮内的保存、回读与预算

- 当工具在同一用户轮中保存短事实时，旧逻辑会把原先仅在工具处可见的内容追加回更早的提问。用真实 pin 命令复现了下一次准备请求里新增的 `ORBIT_701=87`。现在自动回读只保留首轮最多八个固定引用的摘要指纹，不保存原文，每次重验可见性、权限和来源。新固定的事实下一条获准消息才会参与自动补充，显式搜索和精读仍即时生效，取消固定立即从自动补充中移除。见 `pin-red`、`pin-green`，1 项 7 个断言。授权未延长，用户输入、历史消息及缓存参数本身均不改写。
- 原来的最近事实检索会先展开并反转所有可见引用，过期游标也会触发这一步。现在先校验游标的版本、阶段和偏移，再从最新组及组内最后引用开始，显式搜索找到本页五条和下一条即可结束。未授权或已隐藏的条目不占名额。自动召回只取 8 条，首轮空集合的后续循环跳过该步骤。仍会枚举标记的键，深页、较多隐藏记录或限定稀有阶段时需要继续过滤。没有新增缓存、索引或落盘。见 `saved-red` 的 2 项复现与 `saved-green` 的 3 项通过。
- 使用 `bun --no-env-file artifacts/02-deep-pin-bench.ts` 在同一会话数据上交替调用修改前的 saved 与当前实现。每种规模预热 10 对，采样 100 对，断言前 8 条完全一致。以下仅为有序筛选的 p50 / p95 / p99，单位 ms。归属检查为 `history.owner` 的次数。此对照没有磁盘、模型或网络耗时，不是普通模式的延迟结论。

| 合成固定记录数 | 原筛选 | 新筛选 | 归属检查 |
| ---: | --- | --- | --- |
| 10 | 0.0094 / 0.0656 / 0.1245 | 0.0038 / 0.0164 / 0.0373 | 10 → 8 |
| 1,000 | 0.5090 / 1.2674 / 7.1187 | 0.0729 / 0.1463 / 0.7511 | 1,000 → 8 |
| 10,000 | 4.6941 / 16.9364 / 25.8407 | 0.6814 / 3.7011 / 7.3651 | 10,000 → 8 |

- 之前的授权召回会先打开一个必然超出预算的引用，核对正文后再丢弃。现用引用 UTF-16 区间和现有估算器的非 CJK 下限提前排除。4,096 字符的普通页即使全为 ASCII，正文和引用包装也超过 1,024 token 上限。更短的候选仍须读回、逐项核对，按完整序列化大小扣减。主动 `decompress` 沿用原工具预算。见 `big-page-red` 读取大块的失败与 `big-page-green` 的 4 项、56 个断言通过。超时仍按 100 ms 撤回当轮增强。

### Windows 跨进程、撤回和五语言收发复核

复用 `desktop/scripts/build-sidecars.ts` 的 Windows baseline 编译参数、已有未改的 `app.asar` 与 preload、`SessionSocket`、仓库的回环模型、合成项目和一次性用户目录。对当前源码编译的临时 exe 只在隔离目录内使用，不覆盖目录包或安装版本。通过 `CLOUDSPIRE_SIDECAR_BUN_PATH` 指向离线 Bun。测试入口为本机 `artifacts/02-deep-compile.ts`，然后使用同一目录的 `02-deep-binary.ts <后缀>`、`02-deep-binary-withdraw.ts <后缀>` 和 `02-deep-packaged-send.ts <后缀>-<locale> <locale>`。所有流程均拦截在回环，模型名、输出、令牌和费用均为模拟，不能等同于供应商账单。

- Bun 1.5.0，源码撤回 `withdraw` 39.43 s，首次普通启动超时。仅将夹具首次冷启动等待由 15 s 改为 85 s 后，`withdraw2` 30.14 s，三个撤回请求耗时 32.485 / 19.483 / 14.091 ms。随后 `compiled` 83.21 s，190,411,264 B 侧车，完整 mock 场景 98 条观察与三次撤回通过，耗时 50.144 / 18.112 / 23.896 ms。以上在最后的事件投影、可见文字和候选筛选调整之前。
- Bun 1.4.3，`compiled-143` 104.06 s，124,740,096 B。只收集到 59 条观察，同轮第四次请求回到普通，随后 Windows 清理临时目录 EBUSY 覆盖了场景原始错误。增加临时目录释放重试并在清理之前输出原始错误，其他场景可独立继续。第二次 `compiled-143b` 182.93 s，该组四次请求均有工具，重启后授权搜索只收到一次模型请求，预期两次。另有一次流在撤回前已结束。两次结果均按失败记录。无法只凭工具计数确认前两次少工具的具体原因。
- 复查回环流发现模拟上游按换行分块。原夹具用空格连接，只有一块，60 ms 后即可完成。已将临时夹具改为 300 行、每行间隔 60 ms，强制断言操作前流状态为 pending。最后版本 `compiled-c-only` 在同一 Bun 1.4.3 重新编译 124,740,608 B，88.16 s 通过。98 条观察覆盖保存、显式读取、拒绝、普通回退、真实重启及再授权。同一用户轮的 4 次请求中，日志精确值所在消息序号为 `[[],[],[28],[28]]`，没有移动到用户提问或重复发送。另一路在刚收到主请求时撤回一次、收到首个 delta 后撤回两次，均只有 1 条请求，pending → cancelled，PATCH 10.025 / 9.456 / 8.906 ms，随后查询 state 均为 503。普通基线及三次普通后续各发一次、工具数均为 36。撤回夹具最后一个样本名 restart 只代表第三次循环，真正的进程重启由完整场景覆盖。
- `compiled-143b` 的 5 个 Electron 42.7.0 子场景独立通过。桌面窗口加载真实目录包，临时主进程仅实现测试用 IPC，不覆盖签名、安装、升级和真实凭据。每种语言从普通首次发送、设置页键盘切换、成本提示和确认、单次授权、回到工作区发送、会话菜单查看计划和用量、方向键切回普通并再次发送。每种语言各 6 个研究接口请求，30/30 带本机授权和 cors 模式且均返回 200，共 10 次原生方向键，均未走 DOM 备用。设置阅读阶段没有发研究请求。每语言 7 张截图，已视觉核对中文计划页和韩文授权页。见 `artifacts/02-electron-pinned-two-<locale>/<locale>/{proof,requests}.json`。这次桌面发送在最后的同轮筛选优化前，之后没有更改桌面代码。

| 语言 | 单场景墙钟时间 ms | 三次主请求工具个数 |
| --- | ---: | --- |
| 简体中文 | 22,159 | 36 / 37 / 36 |
| 繁体中文 | 27,962 | 36 / 37 / 36 |
| 英语 | 29,563 | 36 / 37 / 36 |
| 日语 | 20,925 | 36 / 37 / 36 |
| 韩语 | 24,433 | 36 / 37 / 36 |

### 保护正在询问的原值

1. 仅选择增强且没有单轮授权时，原来会先折叠第 2 批，导致第 18、22 批还在物理窗口里的读数不可见，普通模式反而能看到。修复后只用已有倒排表的引用定位当前请求中可见的答复，最多查看 1,024 个位置。先按原顺序折叠其他交流组，空间仍然不足时才折叠点名组。用户明确的归档、恢复和固定优先，签名、配对、图片和窗口保护不变，没有在此处读取历史正文、恢复隐藏消息或增加工具。预估和最终投影共用该顺序。见 `keep-reading-red` 和 `keep-reading-green`，10 项、81 个断言通过。
2. 一条已验证读数之后，未固定的同类检索提问曾重复占据两个自动补充位置。现在仅对带明确标识、同一问法、只有独立数字计数不同的短提问做去重。赋值、含决策或约束的组以及有标记的组保留。属于自动补充的启发式判断，不改变显式搜索和引用。上限仍为三条自动引文。见 `repeat-prompt-red` 和 `repeat-prompt-green`。同轮同修订号和相同输入仅缓存最多五个候选引用，正文和权限都要重新核对。来源失效立即不再显示，追加更正、改问和切换预算使候选失效。见 `rank-red` 与 `rank-green`。当索引返回时刚好撤回，过去仍会枚举一次固定项。现在在两个异步读点后重新检查取消。见 `stop-rank-red` 与 `stop-rank-green`，6 项、33 个断言通过。
3. 文件核对在当前机器上有显著尾延迟。`bun --no-env-file artifacts/02-deep-append.ts` 使用合成的 80 行，预热 3 轮，采样 30 轮，未增长时精读验证 p50 / p95 / max 为 21.766 / 140.702 / 278.927 ms，追加一行后 3.867 / 16.738 / 26.207 ms。样本负载不同，不能推断追加能加速。没有引入跨次授权或文件内容缓存，没有延长 100 ms 的热检索截止时间。

### 高负载下的最终请求对照

使用 `bun --no-env-file artifacts/02-pressure-controls.ts <后缀> <选项>`，本树真实 Server、CLI 和模拟上游，Bun 1.5.0。A 为同版普通 `off 240 loss-all`，B 为 `enabled 240 loss-all`，C 追加 `0 no-call`，D 追加 `0 no-grant`。本轮保留首测和改动后复测。每次原生压缩只保留当前提示，刻意丢失任务细节。请求口径同上文连续压缩实验。独立同提交基线对照另见上文。临时日志为 `artifacts/02-pressure-<后缀>/traffic.json` 和 `observations.json`，输出均为模拟。以下原值为指定查询中实际发送给模型的消息带有埋入的正确值，末次核对六项任务状态。没有将答案可见性等同于真实模型的正确率。输入和输出均为按 JSON 长度除 4 向上取整的本地估算，包含中间请求。前缀是相邻主请求与工具续答可复用 UTF-8 字节和总字节，不能换算为供应商命中率。RSS 为夹具进程采样，未合并子进程。

| 场景 | 结论 | 外层 s | 首请求 / 续答 / 原生压缩 / 辅助 | 原值 | 末次任务 | 总输入 / 输出 | 峰值含输出保留 | 轮耗时 p50 / p95 / p99 ms | 公共前缀 / 总字节 | RSS MiB |
| --- | --- | ---: | --- | --- | --- | --- | ---: | --- | --- | ---: |
| `deep-a` 普通 | 通过 | 104.41 | 272 / 0 / 10 / 2 | 2 / 30 | 0 / 6 | 30569004 / 1507970 | 192076 | 178.718 / 1050.664 / 1614.486 | 108930548 / 114920822 (94.787%) | 327.67 |
| `deep-b` 授权后请求工具 | 脚本通过，召回未达标 | 212.98 | 272 / 18 / 10 / 2 | 18 / 30 | 6 / 6 | 30507407 / 1508529 | 192473 | 514.658 / 1947.692 / 5006.308 | 88171861 / 114667992 (76.893%) | 318.23 |
| `deep-c` 授权但不调用工具 | 失败 | 180.79 | 272 / 0 / 10 / 2 | 25 / 30 | 0 / 6 | 28575211 / 1507970 | 192076 | 310.635 / 1408.039 / 8956.2 | 78917865 / 106945678 (73.792%) | 304.79 |
| `deep-d` 选择增强，未授权 | 脚本通过，早期原值丢失 | 132.69 | 272 / 0 / 10 / 2 | 0 / 30 | 0 / 6 | 28509105 / 1507970 | 192076 | 228.019 / 1077.719 / 1822.591 | 91486863 / 106681250 (85.757%) | 309.28 |
| `deep-d2` 保留当前点名项，未授权 | 通过 | 77.31 | 272 / 0 / 10 / 2 | 2 / 30 | 0 / 6 | 28509125 / 1507970 | 192076 | 154.11 / 469.891 / 994.368 | 90392944 / 106681332 (84.732%) | 309.77 |
| `deep-b2` 授权并请求工具，最后授权 503 | 未完成 | 130.41 | 270 / 25 / 10 / 2 | 25 / 29 | 未到达 | 30943624 / 1508727 | 192552 | 234.712 / 1226.108 / 2572.228 | 88296250 / 116410421 (75.849%) | 332.95 |
| `deep-c2` 授权但不调用工具，优化后 | 脚本通过，召回未达标 | 111.98 | 272 / 0 / 10 / 2 | 27 / 30 | 6 / 6 | 28520406 / 1507970 | 192076 | 213.676 / 717.49 / 1395.378 | 78504362 / 106726456 (73.557%) | 299.87 |

- 十次原生压缩均在 24、47、70、93、116、139、162、185、208、231 批。D2 只恢复当前工作集的可见性。18、22 两次仍有原文，工具数 36，25 起没有额外注入。开启本身不能把已丢弃的值交给模型。
- C2 在不要求工具续答时，30 次中 27 次看见原值，最后一次可见目标、约束、已完成、失败尝试、决定和下一步共 6/6。其余 3 次未见原值，90% 低于 95% 目标。1800/1800 的离线检索结果不能替代这个端到端结果。B2 的最后一批已响应，之后选择 GET 为 200，授权 POST 为 503，未再发送第 30 个查询，未验证该次选择的后续状态。失败请求没有重放。不能将这两组描述为最终全部通过，也不能从 36 个工具直接确定每次回退的原因。建议 07 在空闲机器按同口径核对来源校验耗时、会话空闲时点和撤销竞态。
- 本轮没有重跑低负载 200 对及最终全套压力复测。保持上面的负载、失败和差异记录，不将上轮 30/30 或有争用的某一次结果当成稳定性能承诺。

### 外置文件复读与中止范围

`bun --no-env-file src/services/research/context/__tests__/toolOutput.bench.ts --full`，见 `file-full`。同一文件重复写 10 次，热测同样 5 个页位置各 10 次，流式和 4 KiB 分页各完成 10 次全文校验。下表耗时 ms，RSS 包含样本构造。原始区间读取无额外配对核验，不能与精读等价替换。

| 文件 | 普通区间 p50 / p95 | 增强页 p50 / p95 | 首次精读 | 十遍流式 / 十遍分页 | 峰值 RSS MiB | 实占 B / 重写增量 |
| --- | --- | --- | ---: | --- | ---: | --- |
| 1 MiB | 0.961 / 4.047 | 6.061 / 49.075 | 326.260 | 57.158 / 35,575.997 | 177.32 | 1,048,576 / 0 |
| 10 MiB | 1.666 / 17.801 | 13.788 / 38.787 | 66.471 | 125.700 / 445,756.068 | 203.81 | 10,485,760 / 0 |

100 MiB 在低优先级两核起跑，随后只对本次基准进程恢复默认普通调度。按照用户停止长测的要求，外层运行 4,674.93 s 时停止，未产生本轮完整记录，不能报完成。此前 100 MiB 数据只代表旧版。分页回读适合按引用精读小段，大量逐页全读成本明显。未增加整文件常驻内存或后台预读。

### 最后验证与未完成项

以下均使用临时配置与合成数据，模型使用回环模拟。日志位于本树忽略目录 `artifacts/02-deep-<短名>.log`。没有消耗真实配额。按用户最新要求停止长测，不编译 Windows 版。

- 最后一次聚焦回归 `focused-end` 使用 Bun 1.5.0，17 个文件，239 通过、0 失败，3,375 个断言，25.60 s。复现命令如下。

```powershell
bun --no-env-file test --coverage --coverage-reporter=lcov --coverage-dir=artifacts/02-deep-end-cov ./src/shared/research.test.ts ./src/services/research/evidence.test.ts ./src/services/research/run.test.ts ./src/services/research/context/ ./src/server/api/research/context.test.ts ./src/server/services/research/context/host.test.ts ./src/tools/ResearchContextTool/ResearchContextTool.test.ts ./src/utils/__tests__/tokens.test.ts ./src/utils/cleanup.sessionArchive.test.ts ./src/services/api/claudeRequestHistory.test.ts ./src/utils/__tests__/sessionStorageConcurrency.test.ts
bun --no-env-file artifacts/02-lines.ts artifacts/02-deep-end-cov/lcov.info
```

- 上述聚焦覆盖在已跟踪变更行上为 112/159（70.44%，低于 90%），计入新增后为 2,525/2,616（96.52%）。此处仅为局部测量。官方覆盖门禁仍未通过。
- `node artifacts/02-types.cjs --all` 用 TS 5.9.3 检查 53 个源码文件，90.22 s，失败。273 条诊断含原有 270 条及 3 条冻结测试 TS2769。与上轮去行号对照差异为零。`bun --no-env-file run check:impact`（`impact-latest`）159.46 s，73 个路径，选中 10 项。维护者审批 `allow-cli-core-change` 未申请。上述两项在最后修改 history.ts、history.test.ts、projection.ts、turn.ts、turn.test.ts 前执行，路径集未变。以下各项是分阶段证据，未按最终代码重跑长测。
- 通过 `check:persistence-upgrade`（203.49 s，v1 事件兼容 pairBindings 和未知字段）、`check:agent-flow`（9/9，22.62 s）、`check:agent-e2e`（1,355.53 s，15 项专项、35/35 模拟场景、222 个回环请求、21/21 回放，190 条漂移按行排序与原提交差异为零）。
- `check:policy` 在 Bun 1.5.0 下 604 过、4 失败、1 跳过，含缺 jq。换锁定的 Bun 1.4.3 和 jq 1.8.2，1,311.51 s，606 过、1 跳过、2 失败，分别为 dead imports 超 20 s 与 mobile release 超 5 s。`check:provider-contract` 在 1.4.3 下 210 s，OpenCode Go 4 项失败。`check:chat-contract` 首次 165/166，WS 失败，第二次 166/166 通过，后续 conversation 138/139，新同 HEAD 分支超 5 s，未进入桌面阶段。
- `check:server` 3,231.99 s，875 文件后在清理时遇 EBUSY，823 过、52 异常含 5 整跳。按相同发现规则、临时 HOME 和超时设置以单进程执行 `bun --no-env-file artifacts/02-deep-server-tail.ts` 补齐剩余 84 文件，418.55 s，80 过、2 整跳（shell/parentProcessGuard、shellOverride）、2 失败（diskOutput、workflows/save，同上轮），共 959 文件无交叉。运行 `bun --no-env-file artifacts/02-deep-retry.ts artifacts/02-deep-server.log` 重试原 52 个，按用户要求停止时完成 20 个，5 过、2 跳过、13 失败。`artifacts/02-deep-compare.ts` 仅完成原基线 print.sessionMessage.test.ts 的 2 项通过。当前代码此前这两项超 30 s，配对重跑中止，无法归因。
- 本轮没有重跑 `check:desktop`、`check:coverage` 和 `check:native`。上轮前两项失败，最后一项通过，详见前文。100 MiB 全文重复回读与服务端重试、对照均已停止。已清理临时 Bun、jq 及导出的原始基线副本（10,443 文件，234,634,666 B），保留忽略目录内的复现脚本和日志。
- 已审阅 `git diff`，`git diff --unified=0` 与审阅快照一致，`git diff --check` 通过。单独审阅 40 个新 TS 文件及本文。`git status --short -uall` 为 32 个已跟踪改动和 41 个新增路径，其中 6 个冻结副本 SHA 与 01 完全一致。独立 detached 工作树，无暂存、提交或发布。
