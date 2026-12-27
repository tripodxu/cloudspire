# 公共契约 v1 与集成清单

适用基线 `137d22a`。**已实现**部分以 [src/shared/research.ts](../../src/shared/research.ts)、[evidence.ts](../../src/services/research/evidence.ts)、[run.ts](../../src/services/research/run.ts) 为准。声明由 TS 调用方复用，运行时数据按 Zod 校验。**拟接入**部分依然需要业务实现、注册、持久化和端到端测试，没有现成的研究 HTTP 端点或开关页面。契约变更由 01 维护，冻结后由 07 接手。业务对话在自己的交接文档提案，不各自复制改名。

## 1. 选择和生命周期（已实现）

~~~ts
type ResearchSelection = Readonly<{
  version: 1
  memory: 'standard' | 'billion-context'
  insights: boolean
  papers: boolean
  github: boolean
  brainstorm: boolean
}>
type ResearchModule = 'memory' | 'insights' | 'papers' | 'github' | 'brainstorm'
~~~

- `resolveResearchSelection(input: unknown)` 只解析宿主传入的本次选择，快照冻结。缺省为普通记忆，四项 false。合法 v1 可只给部分选项，必须传 `version: 1`。错误类型、未知版本或多余字段整组退回缺省。只有明确的 `memory: 'billion-context'` 启用 M1，单独开启其余任何组合都不启用 M1。
- `isResearchEnabled(selection, module)` 读取已解析快照。产品启动时不得依赖先组装增强提示或工具、再根据此值删掉它们。无选择的普通路径在加载研究实现之前短路。现有记忆总开关、原权限、裸模式等由宿主照旧执行。`standard` 不会强制打开被用户禁用的普通记忆。
- `createResearchRun({scopeId, selection, signal, sources?, limits?})` 为单次研究运行创建局部状态，返回 `enabled / search / resolve / consumeContext / reserveModel / usage`。调用方提供作用域与 AbortSignal，不读取用户目录，无单例、后台线程或模型依赖。仅在用户动作或已授权增强轮次中创建。不直接解析 UI 请求体中的授权。
- 切换、删除、重绕、撤销授权、切换项目或运行时，宿主先 `abort()` 旧实例，工作项同时验证版本，取消后 `enabled` 为假，读取不再返回迟到内容，已发模型请求仍能结算。旧实例不自动跟随设置对象变化。不得通过重新创建实例给同一 run 补充配额。跨进程与续跑的账本由运行宿主保管，见 [03](03-data-model.md)。

## 2. 来源、片段与证据（已实现）

~~~ts
type ResearchSourceKind = 'session' | 'tool-result' | 'memory' |
  'paper' | 'github' | 'web' | 'artifact'
type ResearchUnitKey = {
  scopeId: string
  kind: ResearchSourceKind
  sourceId: string
  revision: string
  unitId: string
}
type ResearchUnit = ResearchUnitKey & { text: string }
type EvidenceRef = ResearchUnitKey & {
  version: 1
  start: number
  end: number
  digest: string
}
type EvidenceLink = {
  claimId: string
  relation: 'supports' | 'contradicts' | 'background'
  ref: EvidenceRef
}
~~~

`researchIdSchema` 要求 1–160 个 ASCII 字符，首字符字母或数字，余下仅字母、数字、点、下划线和短横。使用受信宿主生成的 ID，不能把路径、DOI、带签名链接或用户提供的文件名当 ID。`scopeId` 对应已授权配置空间与项目。分支、会话、子 Agent、库与账户由所有者再做归属检查，知道 ID 不等于有读取权。

| kind | 所有者 | sourceId → unitId 映射建议 | 修订边界 |
| --- | --- | --- | --- |
| `session` | 02 | 会话分支或子代理流 → 消息 UUID + 内容块序号 | 对应逻辑消息的可见版本，普通尾部追加不应使全部旧引用失效 |
| `tool-result` | 02 | 会话内工具调用 → 文本块或分片序号 | 完整结果的内容指纹及编码。无原件只返回 unavailable |
| `memory` | 02 | 项目内记忆条目 → 稳定小节与片段 | 条目修订，手动更改立即失效 |
| `paper` | 04 | 作品的某个版本和附件 → `page.12.part.2` 等 | 原件、解析器与选项共同绑定，原始页码从 1 起 |
| `github` | 05 | 主机、仓库与对象的内部映射 → 摘要段、文件块或评论 | 固定 SHA 或该对象正文的修订，保留网页永久链接 |
| `web`、`artifact` | 06 | 授权网页快照或研究产物 → 节与片段 | 网页实际采集修订或产物修订，保留派生关系 |

`createEvidenceRef(unit, start, end)` 生成引用，不发网络请求。单元 ≤65,536 个 UTF-16 码元，范围采用 JS `slice` 的零起、左闭右开，1–4,096 个码元。拒绝截断代理对、空白、越界和非整数。不得先小写、归一化换行或 NFC 后再拿搜索下标切原文。跨页拆为多条关系，并在所属模块保留页码、段落、框选坐标或字节范围映射。

`digest` 为 UTF-8 编码的 `JSON.stringify([1, scopeId, kind, sourceId, revision, unitId, start, end, quote])` 的 SHA-256 小写十六进制。相同内容出现在不同位置有不同引用。该值用于相等性与完整性检查。授权须由读取器独立确认，引用中不复制正文。正文其他位置变动由所有者更新 revision。

业务统一走 `run.resolve(module, ref)`。底层 `resolveEvidence(scopeId, input, readUnit, signal)` 只做范围与内容核验，不能绕过运行选择单独暴露给外部。引用必须通过 `evidenceRefSchema`，按当前可见来源回读后比较全键、原文和摘要。`verified` 返回 `{status, ref, quote}`，只说明引文可复现，语义支持和可信程度须单评。`stale` 表示同一来源的版本或片段已变。`unavailable` 汇合无权限、无原件、模块关闭、键不符、读取失败等情形。`cancelled` 表示运行取消。后三者不返回引文、内部路径和异常内容。

相同主张可有多条 `evidenceLinkSchema` 关系，同一证据可以支持一项、反对另一项。按 `claimId + relation + digest` 去重，主张重写时保留全部来源。转载归为同一上游，Agent 推断不能自证。正反并存时显示争议，不以平票认定支持。

## 3. 04、05 向 06 提供的读取端口（已实现契约与调用保护）

~~~ts
type ResearchQuery = {
  query: string
  sourceIds: string[]
  limit: number
  cursor?: string
}
type ResearchPage = { refs: EvidenceRef[]; nextCursor?: string; incomplete: boolean }
type ResearchSource = {
  readUnit: (key: ResearchUnitKey, signal: AbortSignal) => Promise<ResearchUnit | null>
  search?: (query: ResearchQuery, signal: AbortSignal) => Promise<ResearchPage>
}
~~~

实际实现必须由 04 导出 `createPaperSource`，05 导出 `createGitHubSource`。返回值均为 `ResearchSource`，这两项交接要求有 `search`。构造参数由模块注入已有存储和宿主授权上下文，不向 06 暴露数据库句柄。每个实例已绑定本次主体、scope、可查看的来源 ID 集与可见修订，查询和回读都须先复核，不能只靠前端传参或事后过滤。空搜索不代表授权全库。06 只依赖 `ResearchRun`，由 07 在当前服务进程装配来源。尚无能力时返回不可用。

- `run.search(module, kind, query)` 要求调用模块和来源所有者均已启用。所有者可读自己的资料，洞察与 Brainstorm 可按本次明确选择组合来源。其他模块间需要显式受信联结。05 如需论文匹配，应由宿主接收用户选中的书目 ID 和公开链接，或在已授权的组合研究中完成，不能直接遍历文献库。
- 查询串 trim 后 1–512 个码元，来源 1–64 个 ID，`limit` 为 1–20，游标 1–2,048 个码元。大集合由宿主分批，限制总页数，按确定顺序归并。空列表、范围外的结果、来源类型错误、超量或无实现都返回 `unavailable`，整页拒收。用户更换筛选条件、源修订或会话，旧 cursor 失效。
- `{status:'ok', page}` 仅带引用，空且完整才代表无匹配。`incomplete: true` 表示覆盖不足，不等同于有下一页。`nextCursor` 由所有者生成并校验。`unavailable/cancelled` 没有 page。命中仅为候选，必须再次 resolve。多个候选间无统一可比的相关性分，调用方优先尊重来源内顺序并限制单一来源占比。
- 候选检索的输入 `sourceIds` 只收窄本次搜索。回读可以发生在搜索前或其他页面，仍须由绑定的 `readUnit` 校验用户勾选范围。不得把未授权全文交给排序、摘要或模型再做过滤。

已通过 [跨来源测试](../../src/services/research/run.test.ts) 的组合方式如下。`papers` 和 `github` 由宿主提供，信号、配置和限制只由宿主决定。

~~~ts
import type { ResearchRun } from '../../src/services/research/run.js'
import type { ResearchQuery } from '../../src/shared/research.js'

async function readCandidates(run: ResearchRun, query: ResearchQuery) {
  const found = await run.search('brainstorm', 'paper', query)
  if (found.status !== 'ok') return found
  const quotes = []
  for (const ref of found.page.refs) {
    const result = await run.resolve('brainstorm', ref)
    if (result.status === 'cancelled') return result
    quotes.push(result)
  }
  return { ...found.page, quotes }
}
~~~

## 4. 02 与 03 的桥接（已实现类型与输入校验，执行归 02）

`researchContextCommandSchema` 为严格联合，字段见 [shared/research.ts](../../src/shared/research.ts)。须带 `sessionId, expectedRevision, requestId`。不接收兜底的裸文本、文件路径或任意替换消息数组。02 在已获授权的目标作用域、会话和分支上串行执行，03 只发起用户明确操作。

| 操作 | 额外输入 | 执行约束 |
| --- | --- | --- |
| `pin / unpin / archive / restore` | `refs`，1–32 个 session、tool-result 或 memory 引用 | 所有者逐条重新验证、按完整交流分组。工具调用和结果不可拆分。归档只改变投影。查看原件不代表恢复进下一轮 |
| `preview-compact` | 同上 | 不改历史，保护当前目标、最近轮、指令和未闭合工具。返回 `status: 'preview', previewId, revision, estimatedDeltaTokens`。预览如需模型须先获得单独预算 |
| `apply-compact` | 仅 `previewId` | 令牌绑定主体、会话、可见链、输入版本、所选组、模型窗口及预览内容。一次应用，过期或参数漂移报 conflict，不再生成第二份摘要 |
| 成功或失败 | `ResearchContextResult` | 成功返回 applied 与新 revision。冲突刷新，无法授权或缺少引擎为 unavailable，取消为 cancelled。相同 requestId 和同一动作重试返回原回执，异参拒绝 |

`ResearchContextEvent` 为有序增量。`sessionId, agentId?, requestId, revision, sequence, action, deltaTokens, measurement, refs` 中 sequence 为会话内单调序号，action 含上述动作及 recall、offload、fallback。delta 为变化后减变化前，节省为负。`reported / estimated / unavailable` 分开显示，缺值用 null。事件中无原文、身份凭据或成本猜测。03 通过已有 inspection、activity、trace 和 trajectory 补充当前模型、窗口、时间和价格来源，不能由相关时间戳猜出可修改的身份。事件重传按会话及序号去重，缺口先重取最新快照。

## 5. 预算（已实现单实例，模型接线待集成）

| 方法 | 语义 |
| --- | --- |
| `consumeContext(module, tokens)` | 完整渲染后的新增上下文用现有 token 估算器计量，含提示、工具说明、标签和正文。正整数、模块已选、未取消且未超 `maxContextTokens` 时扣减并返回 true。返回 false 原请求不变。每次实际拼入都计，缓存命中不免窗口占用 |
| `reserveModel(module, upperBound)` | 在并发派发前同步检查 `maxModelCalls/maxModelTokens`，返回 null 就不得调用。成功即占一次和估算上界。按已组装输入的保守上界加硬限制输出预留，无法约束则不发送。洞察模块两种扣减均禁止 |
| `ticket.settle(actualTokens?)` | 流终止在 finally 结算一次。按现有 [getTokenCountFromUsage](../../src/utils/tokens.ts) 汇总输入、缓存写、缓存读和输出，按 provider 映射去重。缺失、零占位、错误、非整数按预留上界记账。超出预留如实计到安全整数上限，后续按实际余额准入。重放同一回执不重复扣 |
| `usage()` | 独立快照 `{modelCalls, modelTokens, reservedTokens, contextTokens}`。前两项为已派发次数与已结算 token。未决预留单列，不计为节省。上下文总量和模型 token 是两种限制，不能相加当作账单 |

三项上限缺省均为 0。零即禁止，负数、无穷、非法配置拒绝构造。产品装配失败时不阻塞普通聊天。额度只针对本次新增的研究工作，原有用户主轮不挪用研究配额。此处不代替用户授权、供应商输出限制和超时。示例策略为 M1 用户主动开启后先设额外模型 0、单次新增上下文上限 `min(1024, 可用安全余量的 10%)` 向下取整。M2 只读。M3 本地导入、M4 同步均为 0 额外模型。M5 仅在用户选择投入后试用 3 次总计 24,000 token、并发最多 2、最多一轮分歧复核。**这些是待验证的起始值，未作为默认值写入代码。** 无额度时保留已核实的候选、反例与缺口。不给 Workflow 传 0 期待停止。

## 6. 用户入口和 API（拟接入，当前不可请求）

下列路径相对 `/api`。沿用 [router](../../src/server/router.ts) 的动态加载、[ApiError](../../src/server/middleware/errorHandler.ts) 与 [desktop client](../../desktop/src/api/client.ts)，无第二个监听端口。响应只返回当前会话可见数据。本地受信控制面管理选择，来源内容和管理操作对 H5、远程、未分类请求默认不可达，需接通现有权限后分别验收。未启用时不展示新工具和业务内容。宿主从已认证连接解析项目与授权，不能由正文指定布尔值绕过。

| 对话 | 接入与职责 | 真实前端入口及工具分工 |
| --- | --- | --- |
| 02 | `GET /research/context/:sessionId/state` 返回 revision、可用动作、分页事件。`POST /research/context/:sessionId/commands` 用上节联合，响应含回执。`GET /research/context/:sessionId/previews/:previewId` 取有界只读差异。观察分页 `after,limit≤100` | 记忆设置与会话菜单互斥选择模式。Agent 通过受限工具搜索、读取、钉住、归档、恢复，主动压缩也先预览。桥接和 UI 同用一套服务 |
| 03 | 保持 `GET /sessions/:id/inspection?includeContext=1&contextOnly=1&summaryOnly=1`，详情去掉 summaryOnly。需要的历史聚合放 `GET /research/insights/:sessionId/events` 与 `GET /research/insights/stats`，沿用 trace、trajectory 与 activity | 原 ContextUsageIndicator/Details 和活动视图，按需展开。无增强引擎时原观察路径正常，写操作不可用且不偷偷启用引擎 |
| 04 | `POST /research/papers/import`、`POST /research/papers/search`、`GET /research/papers/:id`、`POST /research/papers/resolve`，注释、版本、导出、删除和重建均在同前缀 | 文献库 → 详情 → 现有 PDF surface 及页锚。工具调用本地检索与授权导入，Skill 组织比较和笔记，不代替解析器 |
| 05 | `GET/POST /research/github/subscriptions`、`POST /research/github/sync`、`GET /research/github/events`、`POST /research/github/search` 和 `POST /research/github/resolve` | 关注 → 事件 → 固定修订对比。工具只读查询、用户明确授权的本地订阅变更，现有计划任务与通知。不得以隐式模型调用实现采集 |
| 06 | `POST /research/brainstorm/runs` 提交问题、选中来源和请求上限，宿主取授权交集。返回 runId 与现有 Workflow 标识。过程和停止复用既有运行控制，`GET /research/brainstorm/runs/:id` 只读产物与证据 | 选中来源 → 确认范围与成本 → 现有 Workflow 进度 → 对照、假设、反证和验证方案。支持中止，恢复先核验条件 |
| 07 | 共用选择入口 `GET/PATCH /research/selection/:sessionId`。PATCH 只接受用户控制面经确认的单项意图与 expectedRevision，响应为已规范化快照与 revision。管理入口在功能关闭时仍可读取已安装能力或重新开启 | 各对话先在独立树接通自己选项的最小注册，07 统一装配。请求体只允许选本人可控项，模型工具、Skill、项目文本均不得切换 |

长任务提交后返回 202 和稳定作业 ID，不占用普通聊天回合。查询成功 200，空集与未就绪分开。非法输入 400，越权按既有策略拒绝，隐藏的对象用 404，修订或过期预览冲突 409，过大 413，配额不足 429，维护或依赖不可用 503。写入绑定 requestId、主体、作用域、动作及规范化输入摘要，重试不重复导入、发布或启动。私有标题、正文、查询与签名链接不进 URL 或诊断。游标和响应长度有上限，退出、切换会话或服务器即取消与清屏。版本不兼容时保留原产品路径，禁止前端凭接口不存在猜作空集。

## 7. 独立开发时的传输约定（设计冻结，未注册）

这些 DTO 约束 02/03 和 07 的联调。`ResearchContextCommand`、`ResearchContextResult`、`ResearchContextEvent`、`ResearchSelection`、`EvidenceRef` 复用 [已实现的公共类型](../../src/shared/research.ts)。其余类型在此约定字段与语义，向外发送前由各 API 所有者按现有校验工具验证。各树不要各自改写公共源码副本。

~~~ts
type SelectionIntent = {
  expectedRevision: string
  requestId: string
} & (
  | { module: 'memory', value: 'standard' | 'billion-context' }
  | { module: 'insights' | 'papers' | 'github' | 'brainstorm', value: boolean }
)

type SelectionState = {
  version: 1
  sessionId: string
  revision: string
  selection: ResearchSelection
  available: ResearchModule[]
}

type ContextState = {
  version: 1
  sessionId: string
  revision: string
  actions: ResearchContextCommand['action'][]
  events: ResearchContextEvent[]
  nextAfter: number | null
  gap: boolean
}

type ContextPreview = {
  version: 1
  sessionId: string
  revision: string
  previewId: string
  expiresAt: string
  estimatedDeltaTokens: number
  groups: {
    effect: 'preserve' | 'summarize' | 'archive'
    refs: EvidenceRef[]
    proposedText?: string
  }[]
  incomplete: boolean
}
~~~

- **选择。** 07 提供的 GET 和成功 PATCH 均返回 SelectionState。available 由当前运行时已安装且可验证的能力生成，不能替代用户选择。旧版或接口缺席时保留原有设置页与普通路径。PATCH 每次只改一项，字段值、主体、项目、会话、版本和请求 ID 由宿主核验。选择的 revision 与可见历史的 revision 含义不同，禁止互换。
- **状态与顺序。** 02 的 GET state 返回 ContextState。`after` 为最后收到的会话事件序号，非负安全整数，初次取 0。按序号递增，limit 默认 50、最大 100。nextAfter 为继续分页所需的最后序号，null 说明已追平。客户端保留已处理的最大序号。事件轮转或序号缺口返回 gap，03 丢弃不连续的增量并重取 inspection 和最新状态，不凭差值反推完整原文。关闭、引擎缺席或会话未就绪时不启动模型来凑状态。
- **预览。** POST commands 成功返回 ResearchContextResult。previewId 只能在相同授权的会话下 GET，ContextPreview.expiresAt 使用 UTC ISO 8601。groups 含本次操作覆盖的完整交流组，包括配对后扩大选择的部分。proposedText 只含已生成、可供确认的替代文字，不回传整份历史。首版最多 32 组，返回体最多 64 KiB，超限提示缩小选择。incomplete 为真时禁止应用。apply 必须引用已查看、未过期的同一份完整预览。只有成功落盘的写操作更新 revision，预览不改历史。客户端显示估算变化，发送后的实际统计来自运行事件和 inspection。
- **错误。** 现有 [errorResponse](../../src/server/middleware/errorHandler.ts) 对 ApiError 返回 `{error, message}`，连接取消可为无正文 499。HTTP 409 映射 conflict，未授权、资源隐藏、缺少引擎或不识别响应映射 unavailable，取消映射 cancelled。客户端可按错误码提示刷新或重新选择，不把响应错误当作成功的空页。重复的成功请求返回原回执，预览应用后再次提交不同 requestId 不重复执行。
- **CLI 控制面。** [requestControl](../../src/server/services/conversationService.ts#L2667) 只对现存会话有意义，检查 abort、超时、会话身份和发送前的授权代次。沿 [controlSchemas](../../src/entrypoints/sdk/controlSchemas.ts#L220) 新增受校验的独立控制消息，在 [print](../../src/cli/print.ts#L3850) 处理，不给现有 get_context_usage 偷加副作用。仅同步本轮模式、修订与可验证的有限状态。不得把用户选择放进系统提示或让工具参数修改。第一轮 CLI 就绪前完成选择握手，未确认时本轮沿普通路径并提示未生效，禁止在下一轮隐式补发上一轮的内容。撤销时服务端立即拒绝旧请求，CLI 必须确认已清除旧快照才能以同一进程继续增强会话。没有控制通道的后端报告不可用。

### 04、05 的联调样本

对 `POST search` 传 ResearchQuery，返回 ResearchSearchResult。对 `POST resolve` 传 `{ref: EvidenceRef}`，返回 EvidenceResolution。当前主体、作用域与所选资料由服务端会话获得。HTTP 不允许指定任意调用模块。受信组合与外部请求共用权限和版本核验。下列约束保证 06 不需要访问两个业务库。

1. 04 和 05 分别提供一个已授权的单元，共用同一 scope，在自己的测试夹具中用 `createEvidenceRef` 生成真引用。读取完全相同的摘录但更改 unitId 或 revision 时 digest 应不同。把两个读取器注入同一 ResearchRun，在两项与 brainstorm 都开启时分别查找、复验、绑定同一 claimId，保留支持和反驳两条关系。
2. 再次请求前撤销其中一个来源。该项不得返回旧正文，其他项能按当前授权继续。上一次运行 abort 后，迟到结果不写入本次产物。只有私人标题、完整链接等展示信息需要单独读取所有者详情，不能把这些字段塞进严格的 EvidenceRef。
3. 针对检索返回空页、incomplete、过期 cursor、未安装适配器和单元替换分别验证。内容的显示锚点由所有者在复验后解析，04 使用页码和坐标，05 使用固定修订的网页链接。引用本身不携带本机文件路径。
