# 06 · Research Brainstorm 科研创新交接

2026-12-27，工作树 `E:/mimo/cloudspire/.superpowers/worktrees/research-06-brainstorm`，分离 HEAD `137d22aef81f8be1f52b02f00799e8a86703d6c6`。目标读者为 07 集成者。

## 交付状态与操作

本树可从真实桌面侧栏启动单会话研究。默认关闭，单独打开弹窗不向研究 API 发请求。启用后，可以用用户粘贴的本地材料离线完成检索、已有工作对照、冲突线索、覆盖缺口与引文回查。给出单独的模型范围和额度后，才会提出并质询候选假设。04 和 05 未提交到本树，生产默认显示为不可用。实际宿主组合在合成资料的测试装配中已跑通，统一选择与撤权仍由 07 负责。

1. 在本机桌面选择一个有可用工作目录和会话文件的普通会话，侧栏打开“科研创新”，核对会话，打开“在本次会话中启用”。远程模式和普通浏览器无入口。临时子对话不可作为研究主体。
2. 填入问题、资料标题和版本、原文。转载资料可填相同的上游标识。可试用问题“增量编码能否降低传输时延？”，用两行合成原文“增量编码降低传输时延。指标：时延 8 ms”和“增量编码没有降低传输时延。条件：短报文”。启用相关宿主后，还能选当前论文选集或指定订阅。无正文的论文只提示缺口。
3. 缺省 0 调用、0 token、并发 1、120 秒。零预算仍能看原文与对照。若当前会话有可计量的已保存 API 模型，填写次数、总 token、并发和期限，选批量质询或分歧补查，勾选可交给页面所列模型的资料类别。私库在线复验和向模型交付私有正文需分别选择。问题会随模型请求发送。修改问题、材料、范围或预算会清除相关模型勾选。
4. “已有工作”列出可回读原文及字段，“分歧与缺口”保留反向证据，“候选假设”可比较、修改、保留、淘汰或恢复待定。点引文加载原单元并高亮 UTF-16 半开区间。点导出时再次 GET 全部证据和报告修订，生成带引用的本地 Markdown。外来文字在导出中作为缩进文本处理，不自动打开链接或执行代码。
5. 运行中可停止并重新确认恢复。关闭窗口、切会话、切服务器、断开授权流或失去宿主授权会中止任务，清掉临时正文、推断和编辑。**需要保留完整记录时请先导出**。重新打开后可恢复的只有期限内未完成的收据，必须重新提供原问题、语言、材料、策略、限额和同等授权。不会自动重跑或新增额度。

## 基线与前置核对

- 在主目录先查看 `git status --short`、`git worktree list --porcelain` 及根规则。主树既有的 FUNDING 删除、preview-agent 改动和其他计划未改。按 01 所有权文档首段 PowerShell，`$dialog = '06'`。首次创建分离工作树遇共同 Git 元数据写权限限制，获准后仅建指定目录，再执行脚本检查和补齐。没有建分支、切换其他树、暂存、提交或发布。
- 已读同级 `research-agent/plans/research-agent/` 的 00～05，按 04 的共享入口最小例外接线。01 的六个 TS 文件逐个与原树 `Get-FileHash -Algorithm SHA256` 比对一致。传给 07 时只带一套公共文件。01 与四个兄弟树的未提交内容不能靠基线提交重建。
- Windows，根 `package.json` 指定 Bun 1.4.3。本机可用 Bun 1.5.0（9749a871a）、Node 22.21.0，未下载新运行时。桌面使用本地同锁文件的依赖副本，不改锁文件。测试不使用用户会话、保存的真实提供方、真实密钥、付费资源或公网。原始材料调研独立于离线测试。

### 相邻工作树的核对结果

以下是前置资料的复核，不能计入本树测试。检查各自交接近期复核段、源码、夹具和 `git diff --stat HEAD` 加未跟踪清单。开工时四树共享上述基线，文件数是当时快照。

| 树 | 已跟踪改动 / 含未跟踪 | 核对后的接线约束 |
| --- | --- | --- |
| `research-02-context` | 32 / 73 | 后段 239 项聚焦、27/30 与较早特定回读 30/30 的口径不同。一次性 5 分钟授权由实际用户 WS 消息消费。06 不发聊天消息、不取这个许可、不读写记忆。只保留受信选择快照，用户未明确选择增强记忆时仍为 standard。 |
| `research-03-insights` | 23 / 63 | 后段 586 项聚焦。按只读统计面处理。历史统计、取消及跨服务状态不可充当研究预算或发送许可。06 不制造聊天或计费事件，不篡改 03。 |
| `research-04-library` | 29 / 118 | 后段 193 项聚焦与旧结果分开。旧持久化门禁失败和跨树未验证不能推作已通过。核对 host、source、reading、storage、model 和 paperSource.fixture。相同项目的库可以在 storage 分配独立 scope。作品 workId、版本 id、元数据 revision、附件 sourceId、解析 sourceRevision 与页段 unitId 分开。严格 expectedPicks 不接收 workId。 |
| `research-05-github` | 25 / 90 | 后段 112 项聚焦。核对 host、scope、session、source、operations 和 githubSource.fixture。不能用 06 的修订替代 05 的 revision，也不能用项目 scope 替换库 scope。每次借用、搜索和原文读取都可能复验。代次、账户、epoch 和授权寿命独立，05 的 privateConsent 不传给 06。 |

01 的同 scope 样例以及 05 中“同算法”的说明不足以证明 04 实际存储的 scope 一致。06 用两个只读 ResearchRun 各守原命名空间，另设一个有额度的任务总账。05 夹具中的 GitHub 文本重复，含限流造成的不完整页和缺失原件。给两种来源绑定相反关系是结构测试，不能据此说原文语义相反。跨方向识别另用确实相反的合成句验证。

## 原始调研与取舍

2026-12-27 复核。固定提交只约束相应文件，`main` 链接会随上游变化。下表区分源码机制、按配置推算与作者自报。没有复跑上游评测、调用托管服务或复制第三方实现。许可仅记录所查代码的公开声明，不外推到模型权重或数据。06 的实现和本树实测另列。

| 原始材料 | 核对结果与取舍 |
| --- | --- |
| Stanford [STORM](https://github.com/stanford-oval/storm/blob/fb951af7744dab086e34962e9bc6fe878e145f83/knowledge_storm/storm_wiki/modules/knowledge_curation.py) 与 [Co-STORM](https://github.com/stanford-oval/storm/blob/main/knowledge_storm/collaborative_storm/engine.py#L630-L700)（[MIT](https://github.com/stanford-oval/storm/blob/fb951af7744dab086e34962e9bc6fe878e145f83/LICENSE)） | 前者并行不同视角，单个 `ConvSimulator` 在轮次上限、空问题或结束语处停下。后者由用户或发言策略推进。[#589](https://github.com/stanford-oval/storm/issues/589) 及 [format_search_results](https://github.com/stanford-oval/storm/blob/main/knowledge_storm/collaborative_storm/modules/collaborative_storm_utils.py) 揭示先判字数会让重复摘录触发截断、丢掉后续独立来源。借鉴分题检索，先归组并保留所有定位，再限制模型输入。 |
| [ResearchAgent 论文](https://aclanthology.org/2025.naacl-long.342/)、[迭代管线](https://github.com/JinheonBaek/ResearchAgent/blob/main/code/pipelines/research_pipeline.py)、[校验器](https://github.com/JinheonBaek/ResearchAgent/tree/main/code/pipelines/agents) | 从种子论文扩展引文与[共现实体](https://github.com/JinheonBaek/ResearchAgent/blob/main/code/knowledge/store.py)，依次评问题、方法和实验。若每轮都产出有效内容，默认 3 轮 × 3 阶段 × 5 维度相当于每个种子 45 次评审调用，另计生成和重试。这是静态推算。保留分项理由，批量质询，避免用均分断定创新。[仓库根目录](https://github.com/JinheonBaek/ResearchAgent) 未见明确代码许可。 |
| Google [AI co-scientist §3.3](https://arxiv.org/html/2502.18864v1) 及[公开设计](https://research.google/blog/accelerating-scientific-breakthroughs-with-an-ai-co-scientist/) | 监督者协调生成、反思、排名、邻近、演进及元评审。优先比较相近、新增或领先候选，领先者多轮辩论。Elo 表示相对名次。采用近义分组和有限分歧复查，平票保留争议。未核实完整运行源码、许可或统一费用上限。 |
| Sakana [AI Scientist v1](https://github.com/SakanaAI/AI-Scientist/blob/1de1dbc1f4ee2c5f61e9c94348d55eb51d7fa2eb/ai_scientist/generate_ideas.py)、[v2 阶段管理](https://github.com/SakanaAI/AI-Scientist-v2/blob/96bd51617cfdbb494a9fc283af00fe090edfae48/ai_scientist/treesearch/agent_manager.py) | v1 的 `check_idea_novelty` 每项默认最多 10 轮，模型给出肯定或否定终判可提前停。[论文自报](https://arxiv.org/abs/2408.06292) 每篇低于 15 美元，限其机器学习实验。[v2 配置](https://github.com/SakanaAI/AI-Scientist-v2/blob/96bd51617cfdbb494a9fc283af00fe090edfae48/bfts_config.yaml#L36-L42) 四阶段上限 20、12、12、18 轮，不能换算为总调用数。取基线、消融和停止条件，未命中不推出首创，不自动执行实验。[v1](https://github.com/SakanaAI/AI-Scientist/blob/main/LICENSE) 和 [v2](https://github.com/SakanaAI/AI-Scientist-v2/blob/main/LICENSE) 均有定制使用及分发条件。 |
| Sakana [AI Scientist v3](https://github.com/SakanaAI/AI-Scientist-v3/blob/main/src/investigation/cli.py#L161-L225)（[Apache-2.0](https://github.com/SakanaAI/AI-Scientist-v3/blob/main/LICENSE)） | 分开生成与执行，用[文件摘要和 JSON Pointer](https://github.com/SakanaAI/AI-Scientist-v3/blob/main/docs/evaluation_evidence.md) 定位证据。[无胜者规则](https://github.com/SakanaAI/AI-Scientist-v3/blob/main/docs/no_winner_studies.md) 区分已完成但无人达标、未评估及证据损坏。借鉴冻结输入与负结果记录，不引入容器和自动实验树。 |
| MiroThinker [v1](https://arxiv.org/abs/2511.11793)、[1.7 / H1](https://arxiv.org/abs/2603.15726) 及 [Orchestrator](https://github.com/MiroMindAI/MiroThinker/blob/370f98361553ddf787bedc5745760e04114cb161/apps/miroflow-agent/src/core/orchestrator.py)（[Apache-2.0](https://github.com/MiroMindAI/MiroThinker/blob/main/LICENSE)） | v1 自报 256K 窗口最多 600 次工具调用，H1 强调局部及全程验证。源码 `_check_duplicate_query` 达到回滚上限仍可放行重复请求。借鉴逐步复验，按选择和修订隔离检索，重试照计预算。 |
| LangChain [Open Deep Research](https://github.com/langchain-ai/open_deep_research/blob/main/src/open_deep_research/deep_researcher.py#L222-L247)（[MIT](https://github.com/langchain-ai/open_deep_research/blob/main/LICENSE)） | [默认](https://github.com/langchain-ai/open_deep_research/blob/main/src/open_deep_research/configuration.py#L61-L114) 并发单元 5、监督迭代 6、研究员工具迭代 10。完成信号或无工具也可结束，压缩与报告另有重试。[作者 100 题记录](https://github.com/langchain-ai/open_deep_research/blob/main/README.md#L68-L92) 中 `6532a41` 用 58,015,332 token、45.98 美元、RACE 0.4309，`c0a160b` 用 207,005,549 token、87.83 美元、0.4344。代码和模型均变化，不能归因于某个步骤。取有限并发和总账，避免按子题重复给额度。 |
| OpenAI [Deep Research 说明](https://openai.com/index/introducing-deep-research/)、[系统卡 §3.3.1](https://cdn.openai.com/deep-research-system-card.pdf)、[Web Search API](https://developers.openai.com/api/docs/guides/tools-web-search?api-mode=responses) | 产品支持跟踪和中断。公开 API 分开搜索动作与 `url_citation`，`max_tool_calls` 限单次响应内置工具总次数。借鉴检索记录和主张引文分离，外部内容只作资料。未核实托管产品内部调度及可复用代码许可。 |
| [DeerFlow 子任务执行器](https://github.com/bytedance/deer-flow/blob/main/backend/packages/harness/deerflow/subagents/executor.py#L135-L209)（[MIT](https://github.com/bytedance/deer-flow/blob/main/LICENSE)）与 [Google Scientist One](https://research.google/pubs/scientist-one-verifiable-autonomous-research-via-chain-of-evidence/) | 前者分开取消、超时、限额与 `execution_done_event` 清理完成。取先阻止新派发及迟到结果、仍结算在途请求的原则。后者论文自报虚构引用 0/830，方法与代码对齐仅 7/15。定位、语义支持、实验复现须分别验收，未核实后者代码许可。 |

## 实现边界与共享差异

### 执行链

`src/utils/workflows/bundled/deepResearch.ts` 的旧脚本按标准化主张全局去重，仅记录第一条来源。Verify 使用 `refuted > confirms` 排除主张，1 比 1 可以进入 supported。其 WorkflowTool 通过脚本来源、权限和开关选择工作流，经 `prepareWorkflowScript / executeWorkflowScript` 进入 runtime、harness、limiter 和 journal，通常走 `runWorkflowAgent` 与 AgentTool 的子代理执行路径。通用 tokenBudget 利用轮次消耗，零值不能保证派发前拦截。旧流程按原样保留，仓库内反例见 `comparison.fixture.ts`、`comparison.test.ts`。

06 使用同一真实 VM、`registerWorkflowTask`、`updateWorkflowProgressBatch`、`pauseWorkflowTask`、共享 limiter 和 WorkflowJournalSnapshot 的缓存键。每次任务状态独立，不把敏感资料放进 CLI 全局任务、SDK 通知、普通转录或通用落盘 journal。在 VM 的 `runNestedWorkflow` 入口仅接受固定原生操作，`agent` 经原有 `runAgentImpl` 注入点走单次受限、无工具的模型请求。保留阶段、并发、取消与一次有额度的失败重试。这里没有启动通用 AgentTool 子会话，也没有另写 VM 或独立后台调度器。`runWorkflowAgent` 的完整聊天上下文、内部重试和 WebFetch 可能增加不可预留调用，故未授权这些路径。

- `trustedBrainstorm` 同时核对 built-in、无 filePath、名称和脚本原文。`areWorkflowsEnabled`、现有磁盘规则、Workflow、ResearchBrainstorm 以及 Agent 的拒绝或未解决 ask 都受检查。私有宿主首次借用前先检查搜索及核验权限，报告回读前再检查核验权限。模型无法改变选择、预算、开关或脚本。
- `ResearchBrainstormTool` 通过 `buildTool` 构造，只在该次受信上下文中读取，允许搜索已选类别或核验已有 digest，返回计数。调用前后核对同一个 ToolUseContext 和授权。`brainstormSkill` 是禁止模型自动调用的用户指引，页面的操作说明通过该定义读取五语文本。二者和脚本均未列入默认 CLI 工具、Skill 或工作流发现列表。
- 复用 01 证据摘要与 UTF-16 范围、既有本地认证、会话工作目录和项目根识别、提供方路由与协议转换、`outputBudget`、网络代理策略，以及 LocalIndex 的受管路径保护。没有第二个常驻索引器。材料仅在本次选择中做有界读取，未改公共索引、迁移入口、工具总表、聊天或记忆。
- 普通模式的新增提示、模型 schema、模型调用、研究端点访问和研究存储初始化均为零。依据为路由按需导入、授权前不建库、默认清单测试和渲染器零请求断言。没有对全仓普通模式重新跑性能门禁。

| 共享路径与锚点 | 必要改动、依赖及关闭行为 | 聚焦验证 |
| --- | --- | --- |
| `src/server/router.ts`，`case 'research'` | 仅新增一处动态导入。07 合并其他 research 分支，统一 selection 和 watch 再按模块分发，不能以本树的 case 覆盖 02～05。普通 API 不加载模块。 | `brainstorm.test.ts` 的真实 router 测试、回环桌面短测 |
| `desktop/src/api/client.ts`，`ApiRequestOptions`、`request`、`api.patch` | pinServer 禁止重定向、缓存、跨服务恢复重试和共享慢请求诊断，keepalive 用于关闭。仅设置选项时生效。与 05 同类改动合并一次。 | `client.test.ts` |
| `desktop/src/components/layout/Sidebar.tsx`，`showBrainstorm`、`brainstormOpen` | 复用 NavItem、FlaskConical、Modal、Suspense 和 LoadingState。只在本地桌面显示，点击后懒加载。未新增常驻 tab 或 ContentRouter。 | `Sidebar.test.tsx` 和渲染器短测 |
| `desktop/src/dev/ComponentGallery.tsx`，`Research Brainstorm` | 开发预览只演示本地 ScopeForm 交互与材料数，不访问 API，不出现在生产路径。 | 组件可达性和设计系统检查 |
| `desktop/src/i18n/locales/{en,jp,kr,zh-TW,zh}.ts` | 各新增 155 个 `research.brainstorm.*` 静态键，参数一致。07 按命名空间合并。 | 五语键对照、未翻译检查和切换短测 |

### 分析和计量

- `runInput` 为严格 v1 请求形状。最多 12 份独立原文，每份 65,536 个 UTF-16 码元，总计 192,000。HTTP 请求体 1 MiB。保留前导空格、代理对和换行，文本本身不归一化。标题与原文共同决定材料修订，摘要绑定原 scope、kind、source、revision、unit、start 和 end。离线提取问题中引号短句及关键词，形成方法/基线、条件、反驳三个核查方向。原文分段、轮转排序，单份最多 512 段，回读 48 个本地命中。外部每类最多 12 页、24 个不同引用，空页带游标继续。重复游标、截断、缺页、限流、撤权、无结果与无正文区分处理。宿主只返回 incomplete 时无法进一步推断具体缺口原因。
- 对照字段来自原文，方法组合、方向与重叠判断是启发式线索。作品与附件不同，论文版本、事件 ID 和代码修订保留在记录中。同文保留全部锚点，不同 GitHub 修订单独分组。显式上游标识、04 的可信作品 ID、05 可选仓库 ID 用于识别共同来源，缺失时分别按本地材料、版本或订阅保守分组，不能自动识别所有转载。
- 先按本次许可过滤资料，再在允许范围内检测分歧、归组和排序。优先反例和争议所引资料，模型包最多 32 组。只给临时引文别名、类别、文本、上游组数及必要的匿名修订标签。生成与质询各为独立上下文，分歧补查会重读原件、携带争议候选和先前质询再查反例，无新增公网上游搜索。最后再在本地补回未授权外发的反证，不能因私有线索触发额外模型调用。未知别名、无引文、无区分的成功/否定条件均不采纳。排序综合上游多样性、阈值可测性、预计收益、估算成本和反证风险，理由逐项显示。平票、缺证据和未发现先例均无已证实或首创状态。
- 支持当前会话明确绑定的已保存、可限制输出的兼容 API 路由。经实际转换后的 Anthropic Messages、OpenAI Chat Completions、Responses 正文计量，仅 HTTPS 或回环 HTTP。没有可用凭据、官方登录专用路由、Azure 特殊路由、无输出上限的提供方等不开放外发。模型没有外部工具、WebFetch、代码执行、实验、发布或隐藏的 SDK 重试。每个发送阶段最多再试一次，每次独立预留，失败仍扣。无资料或无法计量时停止派发。
- 上层一份 `createResearchRun` 同时控制次数、模型 token 和上下文。并发上限 1～2，调用 0～12，token 0～1,048,576，期限 10～1,800 秒。预留正文 UTF-8 字节数加 1,024 的封装余量，再加硬输出上限。此为已支持协议的保守工程上界，非所有第三方服务的精确 tokenizer。实际 usage 分列输入、输出、缓存，缺失或无效按上界结算。供方报告超出约束会记录实际消耗、丢弃结果并停止后续阶段。不能证明不遵守协议的外部服务会执行上限。`networkRequests` 计 05 私有借用和视图复验尝试，非计费请求或 GraphQL 内部所有重试次数。

## 给 07 的装配与控制

### 唯一受信宿主

生产 API 的最后一个可选依赖是 `BrainstormHost`。装配点为 `src/server/services/research/brainstorm/host.ts` 的 `createBrainstormHost({ project, sources, home? })`。`projectForSession` 默认从本机普通会话取文件、项目根和当前运行时提供方，不启动 CLI。`bindProject` 也可对接已有的 launch、live、runtime 三个解析函数。`home` 只供受信宿主指定。测试可用临时目录或 `:memory:`。作用域不能由请求体指定。

下例中的 `sessionGrant`、`paperGrant`、`githubGrant` 是 07 需要提供的本机受信快照回调名称。它们不是本树的全局对象。`paperHost`、`githubHost` 必须传实际业务实例。下方实测装配可在 `siblingSources.test.ts` 的 `prepareLibrary` 和最后一项 integration 查阅。

```ts
import { createBrainstormHost } from './services/research/brainstorm/host.js'
import { projectForSession } from './services/research/brainstorm/project.js'
import { handleBrainstormApi } from './api/research/brainstorm.js'

const study = createBrainstormHost({
  async project(sessionId) {
    const project = await projectForSession(sessionId)
    const active = sessionGrant(sessionId)
    if (project.projectKey !== active.projectKey) throw Error('Project changed')
    return {
      ...project, selection: active.selection, principal: active.principal,
      signal: active.signal,
      current: () => active.current() && project.current(),
    }
  },
  sources: {
    paperHost, githubHost,
    grant(kind, sessionId) {
      return kind === 'paper' ? paperGrant(sessionId) : githubGrant(sessionId)
    },
  },
})

return handleBrainstormApi(req, url, segments, context, study)
```

- `sessionGrant` 是会话、主体、项目、当前选择和撤权信号的联合证明。`current()` 必须同步检查，`renew()` 在发送和读取前重新核对会话、目录及服务。默认本机主体按本地配置目录绑定。07 的多账号主体要换为自己的稳定身份，不能由渲染器提交。停止服务时调用 `study.close()`。服务启动时不创建研究数据库。
- `sources.grant(kind, sessionId)` 只读已授权本地快照。不能为了获取证明调用私有 `session.view`。没有证明就不返回该模块。每一侧都必须含 `kind, sessionId, projectKey, principal, scopeId, revision, signal`，可加 `grantId`。使用持久、可主动 abort 的授权信号，撤权、删除、账户/网络模式或宿主切换立即中止旧信号。不能只换一次渲染器标签。授权快照要与实际宿主同源。取列表后提交前，若订阅可见性、账户、代次、授权或 scope 变了，06 拒绝第一次借用。
- paper 另给 `expectedPicks: [{id, revision, sourceId, sourceRevision?}]` 原顺序。可给 `editions: [{id, revision, workId, title?}]` 来辨认同作品不同版本。把正选集及原信号交给 `paperHost.withSource({sessionId, revision, expectedPicks, signal}, use)`。纯题录无正文，不构造替代 source。
- github 另给 `epoch, account, subscriptions: [{sourceId, generation, visibility, label?, repositoryId?}]`，可见性必须是 public 或 private。sourceId 表示订阅，unitId 是事件，revision 对应固定 SHA 或事件修订。传 `githubHost.withSource({sessionId, revision, epoch}, ids, signal, use)`。每次 1～64 个去重 ID，0 跳过，65 拒绝。仅本地时过滤私有项，不读私有缓存。公有项继续独立搜索。在线复验不等于 allowPrivate。两边授权和项目先全部检查，再进入嵌套回调。每个读者在自身 scope 下 search/resolve，不分配模型或上下文额度。返回后即失效。
- 一个 06 授权使用独立 revision。统一 `/api/research/selection/:sessionId` 时，07 需要按 module 分发 PATCH，按会话及模块修订路由 watch，并将各模块独立 revision/epoch 放回相应字段。不得把 06 的 revision 用作 papers 或 github 的凭证。05 的解读窗口和 02 的下一轮授权均不承担此职责。

### 实际调用示例

推荐使用 `desktop/src/pages/research/brainstorm/client.ts`。客户端只接受已认证本机桌面，锁定初始服务器、令牌和用户连接。HTTP 层要求 local-trusted、回环、本地进程凭据和受信渲染器来源，拒绝远程浏览器/设备。以下示例中的变量均来自当前 UI 和一次明确确认。默认本地调用时保留 `online: false`、`calls: 0, tokens: 0`，省略 model 即可。

```ts
const client = new BrainstormClient(sessionId, clearRenderedReport)
const choice = await client.enable()
const input: RunInput = {
  requestId: crypto.randomUUID(), language: 'zh', question, materials,
  chosen: {
    online: userAllowsOnlineRevalidation,
    ...(takeAllCurrentPapers && choice.papers ? { papers: choice.papers } : {}),
    ...(selectedSubscriptions.length && choice.github ? { github: {
      revision: choice.github.revision, epoch: choice.github.epoch,
      sourceIds: selectedSubscriptions,
    } } : {}),
  },
  budget: { calls: 3, tokens: 24000, concurrency: 2, seconds: 120 },
  strategy: 'dispute',
  model: { id: choice.model!.id, kinds: allowedKinds, allowPrivate: userAllowsPrivateModel },
}
const run = await client.create(input)
const snapshot = await client.get(run.runId)
if (snapshot.status === 'running' && userStopped) await client.stop(run.runId)
if (userReconfirmed) await client.resume(run.runId, {
  requestId: crypto.randomUUID(), confirm: true,
  online: input.chosen.online, model: input.model,
  ...(afterRestart && { restore: input }),
})
// 仅在完成且报告可用时核对选中的引文
if (snapshot.report?.evidence[0]) await client.verify(run.runId, snapshot.report.evidence[0])
// 切换会话、关闭窗口或切换连接时释放授权
client.close()
```

| HTTP 路径（前缀 `/api/research`） | 形状与行为 |
| --- | --- |
| `GET /selection/:sessionId`、`PATCH /selection/:sessionId` | 初始 off，PATCH 严格接受 `{module:'brainstorm', value, expectedRevision, requestId}`。返回 SelectionView v1。启用后 30 秒内必须连接。关闭时使用本次 revision。 |
| `GET /selection/:sessionId/watch?revision=…` | NDJSON 的 ready 行确认独占流，心跳为空行，断开即撤权。 |
| `POST /brainstorm/runs` | 以下所有运行路径都需 `?sessionId=…&revision=…`。严格 RunInput，返回 202、同一 runId 与 workflowRunId。同主体同 requestId 同意图只执行一次，改变意图 409。一个会话同时一个活跃任务。 |
| `GET /brainstorm/runs/:id` | RunView v1，阶段、coverage、usage、reasons、状态及可用报告。已完成报告在返回及导出前重新借用核验，不向无权调用者回退旧正文。 |
| `POST /brainstorm/runs/:id/stop` 与 `/resume` | stop 传 requestId。resume 传 requestId、confirm、online、model 和必要的 restore，沿用绝对期限和剩余预算。 |
| `POST /brainstorm/runs/:id/review` 与 `/verify` | review 传 requestId、expectedRevision、candidateId、statement、decision（open/keep/reject）。人工修改保留模型原句和证据原归属。verify 仅传 requestId 和运行内 digest。返回原单元、原 ref、quote、title，客户端逐字段比较 ref 并验证原文切片。 |

授权失效样本包括同名 ID 跨项目、前端点选后 generation 改变、epoch 过期、纸本选集顺序变化、在线复验拒绝、处理模型输入前材料换版、响应晚于 abort、服务或令牌切换。停止时先封住新操作和写入权，终止 VM 及子控制器，保留已预扣费用，清掉派生状态并结束借用。05 lifetime 与外部 signal 联动。400 表示输入无效，403/404 表示授权或材料不可用，409 是快照或幂等冲突，413 是请求过大，429 是本会话忙，503 是无法完成。错误消息不带本地路径、响应原文或密钥。

### 持久化与回滚

受管文件为 `<CLAUDE_CONFIG_DIR>/cloudspire/db/brainstorm-receipts.sqlite`。独立 SQLite `user_version=2`，没有全局 schema 或浏览器持久化变更。只存随机运行标识、租约、摘要化的主体/会话/意图/材料绑定、证据集摘要、阶段、状态、修订、原期限、上限和计量。原始请求 ID、问题、标题、原文、模型输入输出、凭据和路径不落入收据。活动报告与同一授权下的已完成步骤 journal 仅驻内存，最多保留最近 32 个任务。跨进程只恢复阶段与计量，重新检索、复验相同证据集，不能凭收据恢复正文。次数、额度与期限都不重置。崩溃遗留的 reservation 按上界结算。租约比较阻止旧写者覆盖新任务，复核和停止请求与相应回执使用事务。

- 空库直接建立 v2。旧 v1 是合成兼容夹具，验证先 VACUUM INTO 到同目录 `.v1.backup`、事务内补列/命令表、保留未知列、旧未完成任务撤权。DDL 失败回滚。未知未来版本及非空未版本化数据库拒绝打开。
- 回退功能先关窗口、撤销会话、停止旧宿主。07 移除本模块注册时保留 01 和其他模块。保持收据文件原样归档，旧代码不认识的文件不自动删除。需要恢复 v1 时，先备份当前库和同族文件，在独立目录校验备份版本及内容，再由维护者离线恢复。禁止把旧未完成回执当新额度继续用。没有自动修复用户数据。

## 本树离线测量

三条路径均实际执行 Workflow VM，仅替换 Agent 边界。30 个固定问题在 `comparison.fixture.ts` 内，已知、转载、对立、版本差异、无证据、预算不足各 5 个。一般输入 3 次、24,000 token、并发 2、30 秒。边界组分别为 0/0、3/1、1/24000、2/24000、3/64。旧脚本按原流程执行，保留独立的计数器记录“若施加相同硬上限，哪些调用会在耗尽之后发生”。旧工作流本身没有 06 的调用次数合同。所有费用与票数均为模拟。

| 同一组 30 题 | 原 deep-research | 批量质询 | 分歧补查 |
| --- | ---: | ---: | ---: |
| 独立上游宏平均 Recall@4（25 题有答案） | 39.67% | 100% | 100% |
| 最终保留的定位 / 100 | 33 | 100 | 100 |
| 重复定位 / 无答案误命中 / 伪造标识 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| 有原件引用的事实行 | 33/33 | 45/45 | 45/45 |
| 保留的反例定位 | 5/20 | 20/20 | 20/20 |
| 平票进入支持集或分歧未标注 | 18 | 0 | 0 |
| 有最小检验方案的候选 / 定向补查 | 0 / 0 | 22 / 0 | 22 / 10 |
| 模拟 Agent 调用 / 同口径耗尽后调用 | 284 / 204 | 43 / 0 | 53 / 0 |
| 估计输入 / 输出 token | 85,287 / 10,217 | 15,218 / 12,030 | 19,325 / 12,530 |
| 首次触达或回读的原文 UTF-8 字节 | 5,298 | 5,706 | 5,706 |
| 各模式首题耗时 ms | 11.347 | 14.457 | 3.558 |
| 热 p50 / p95 / 最大 ms | 0.914 / 1.254 / 4.517 | 1.111 / 2.554 / 10.120 | 1.251 / 1.891 / 2.355 |
| 同进程采样 RSS MiB | 234.05 | 233.84 | 233.92 |

- 固定试验每种模式 1 次首题、10 次预热、2 轮各 30 题，轮替次序，热样本各 60 个，最近秩分位。正确性、字节和成本只取首轮 30 题。共用 Bun 进程在基准末尾 `maxRSS=239868 KiB`，该段 CPU user 609375 µs、system 46875 µs。各模式共享模块缓存，首题不是独立冷启动。没有实网、解析真实论文、真实模型或持久化耗时，不能外推实际时延。
- Recall 按最终保留定位前 4 条的唯一上游计算，25 个非空问题宏平均，5 个空问题另看误命中。旧路径取 supported，06 取对照行全部原件。原脚本把同文主张压成第一条，06 先归组保留锚点。无答案误命中 0/5，06 漏掉可见定位 0/100。旧脚本目标不同，未专门生成候选方案。新流程按原文句归组，事实行有原文引用只证明能复原，不代表语义正确。
- 旧路径的模拟问答含系统说明、结构化输出 schema、提示、检索文本和回复，06 统计实际构造的模拟请求和回复，无通用工具 schema。两边使用同一 `roughTokenCountEstimation`，不是提供方 usage 或货币报价。计数不包含模型外部计算。中断、失败重试和真实上限另在专门的短测中验证。未使用付费额度。
- 模拟生成器故意漏掉反例、重复同义候选并提交不存在的 E999。检验方案要求对照、变量、数据、测量、成功、否定、资源和停止条件。22 题形成候选，5 题为空、3 题连第一次完整预留都不足。分歧组只对 10 题追加一次独立重读和质询。本地仍保留被排除出模型范围的反证。**独立抽检语义支持率 ≥95%、人工盲评、科学价值、真实实验结果和新颖性均未验证**。

### 关键回归样本

- `siblingSources.test.ts` 从获准的两个同级树按显式测试变量只读导入原夹具。04 三页查询回读 `page.1.part.1`、`page.1.part.2` 同文不同摘要及第 3 页，第 2 页缺失。05 三页读取两个有效事件，缺失原件与 incomplete 保留。两侧分别 revise、revoke、取消和迟到，旧引用无可读正文。另有同 scope、同项目异 scope、跨项目拒绝、相同 sourceId 及篡改摘要。
- 实际 `PaperHost` 的导入、choose 和 `GitHubHost` 的连接、订阅、同步均在临时目录。用合成 PDF 和模拟私有 Release 构造相同项目下不同 scope。仅本地时私有请求、凭据检查和复验次数均为 0。通过 06 运行，给模型的许可只有论文，报告有两种原始作用域，单次模拟发送含 Alpha retrieval、不含 Alpha 1，计数与模拟 GraphQL 请求相符。独立的末段切换账户样本共 5 个视图请求，最后一次失效，阻止发送，05 关闭，04 仍开。05 的独立 privateConsent 没有进入该请求。
- 另用注入宿主验证 0、1、64、65 项、私有复验失败、回调外失效、空页游标、授权在读取至发送之间改变、迟到响应，以及不允许外发的私有反例不能改变公开包、导致额外质询。相反的合成材料能在同一候选中保留支持与反驳。
- 真实 API 入口、202 幂等、相同请求更改意图拒绝、输出上限、完整 UTF-8 预留、并发 1/2、三种协议回环、停止后的迟到结果、旧租约、进程重建、预算耗尽、虚假同名脚本、Workflow 禁用、ask/deny、策略在导出前变化均有断言。第二次请求在途时停止，消耗第一次实际用量及第二次上界。原授权续跑重放一次、总发送仍 2。重建实例后用同一数据库恢复 1 次预算的任务，最终累计发送 1 次。
- 接入期间修复了借用结束后仍持有读者、外部数组扩大选集、私有错误诊断外泄、纯题录误借、选择页面和提交时的代次/可见性漂移、关闭时尚未完成的开启、先借用后查权限、收据写入与报告可见顺序、恢复后迟到结果、已完成或过期收据误给恢复按钮、跨服务重试和人工修改后的引文归属问题。

## 复现与验证边界

所有命令的工作目录都是本树。临时隔离器 `artifacts/06/isolated.ts` 运行完清理，以下为复用内容。07 可按相对位置在自己的树内使用。它通过官方 sandbox 创建临时 HOME、配置、凭据与缓存，命令完成后检测不应出现的用户状态变动并清除沙箱。不要直接在日用配置上运行测试。

```ts
import {createQualityGateSandbox} from '../../scripts/quality-gate/sandbox.ts'
import {createOfflineTestEnvironment} from '../../scripts/pr/test-environment.ts'
const sandbox = createQualityGateSandbox({
  label: 'b06', source: createOfflineTestEnvironment({}),
  envOverrides: {
    NODE_ENV: 'test', BUN_CONFIG_NO_INSTALL: '1', CLOUDSPIRE_SKIP_DOTENV: '1',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL', DISABLE_TELEMETRY: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', ...Object.fromEntries(
      Object.entries(process.env).filter(([k])=>k.startsWith('B06_'))
    ),
  }
})
try {
 const [command,...args] = process.argv.slice(2)
 const proc = Bun.spawn([command,...args],{cwd:process.cwd(),env:sandbox.env,stdout:'inherit',stderr:'inherit',stdin:'ignore'})
 process.exitCode = await proc.exited
 if (sandbox.detectUserStateMutations().length) throw Error('Unexpected state mutation')
} finally {
 sandbox.cleanup()
}
```

```powershell
bun --no-env-file artifacts/06/isolated.ts bun --no-env-file test ./src/shared/research.test.ts ./src/services/research/
$env:B06_PROFILE='1'
# 仅 06 合并前，从两个指定同级 worktree 读真实源码与夹具
$env:B06_SIBLING_SOURCES='1'
bun --no-env-file artifacts/06/isolated.ts bun --no-env-file test --timeout=10000 --max-concurrency=1 ./src/server/services/research/brainstorm/ ./src/server/api/research/brainstorm.test.ts ./src/tools/ResearchBrainstormTool/ ./src/utils/workflows/meta.test.ts
Remove-Item Env:B06_SIBLING_SOURCES
Remove-Item Env:B06_PROFILE
# 07 合并后在自己的树中执行，确认 5 个 integration 均实际运行，不能把 skip 计作通过
bun --no-env-file artifacts/06/isolated.ts bun --no-env-file test --max-concurrency=1 ./src/server/services/research/brainstorm/siblingSources.test.ts
```

| 检查 | 实际结果 |
| --- | --- |
| 01 冻结副本 | 在 06 自跑 18 通过，192 断言。6 文件 SHA-256 各与 01 相同。 |
| 06 服务、API、Tool、同级来源及既有 Workflow meta | 合并短测 72 通过、0 失败、4,450 断言、3.43 秒。含 56 项 06 测试及 16 项原 meta 测试，无 skip。 |
| 桌面 | 从 desktop 目录在临时用户环境用 `node node_modules/vitest/vitest.mjs run --maxWorkers=1`。`src/pages/research/brainstorm` 21，`src/api/client.test.ts` 27，`src/components/layout/Sidebar.test.tsx -t 'Brainstorm|browser.sidebar'` 2。`src/__tests__/componentReachability.test.ts src/theme/designSystem.test.ts src/theme/tokenUsage.test.ts src/__tests__/untranslatedText.test.ts` 共 20。各组通过，共 70。Windows 下 esbuild 子进程权限错误经批准在隔离环境恢复。 |
| 语义与语法 | 使用 TypeScript createProgram，服务端按项目配置追加 strict/noEmit/skipLibCheck，逐个检查本区和 router 等 28 个文件，0 诊断。桌面 19 个文件 0 诊断。是定向检查，未全仓 typecheck。 |
| 跨进程短测 | 本机未安装 ego-browser。仅打出 Vite 测试渲染页，用已安装 Electron 隐藏窗口、临时 userData、拦截非回环流量、本机 Bun.serve、真实会话服务和 handleApiRequest，模拟桌面 host 与 Anthropic 端点。走 Sidebar → 空态 → 选择 → Space 启用 → 本地对照 → 引文 mark → Escape → 导出并读回 → 第二次生成和质询 → 人工编辑 → 五语、浅深与 680 窄窗 → Escape 关闭，授权撤销。只录到 propose 和 challenge 各一次。组件测试另测加载、失败、超时与撤权。初次 Vite 加载配置时原生依赖被误打包，临时入口显式加载 React/Tailwind 后通过。首次非研究列表模拟返回形状不合，切到真实 GET sessions 后复跑通过。测试页面未复制所有字体资源，存在构建提示。无原生 Windows 编译、安装包或全桌面启动结论。 |

## 最终影响检查与剩余事项

用户在本次对话中明确“cli核心改动批准”。据此在本地影响分析传入 `allow-cli-core-change`。没有创建 PR 或远程标签，没有改仓库规则。最终报告 **54 个文件、cli-core / desktop / server、Blocked 为 no**，有 1,086 个清单外的导入依赖，未报告缺失同区测试。策略放行只代表本次本地影响分析的判定。

```powershell
bun --no-env-file artifacts/06/isolated.ts bun --no-env-file run check:impact
$files = git -c core.quotepath=false ls-files -m -o --exclude-standard
bun --no-env-file artifacts/06/isolated.ts bun --no-env-file run check:impact --files ($files -join ',')
bun --no-env-file artifacts/06/isolated.ts bun --no-env-file run check:impact --files ($files -join ',') --labels allow-cli-core-change
bun --no-env-file artifacts/06/isolated.ts bun --no-env-file run check:agent-flow --artifact-dir artifacts/06/flow
```

- 首次在隔离器内直接扫得 1,322 项。该隔离器不加载全局 Git 配置，实际工作区 `core.autocrlf=true`。用 `git -c core.autocrlf=false diff --name-only` 复现 1,279 个已跟踪路径，加 43 个未跟踪正好 1,322。按正常 Git 视图复核为 11 个修改加 43 个未跟踪，故在隔离器外仅取文件名，在隔离器内以 `--files` 传全量 54 项。未传批准标签时 CLI core 标为 blocked，收到批准后按上面命令复核不再阻止。没有修改本地 Git 选项。mobile 和 provider-contract 仅由首次误计范围选中。
- **通过** `check:agent-flow` 的 9/9 模拟场景，用时约 5.84 秒。首轮对话、工具允许与拒绝、工具失败、API 错误、中断、权限重连、流续接和会话恢复均通过。迁移测试后续将旧夹具补为完整 v1，验证保留在途 4,096 token 的收费、撤权拒绝恢复、升级后可新建和读取记录，单独复测 `receipts.test.ts` 4/4、47 断言通过，不重复计入合并短测项数。
- **中止** `check:policy`。在首个 issue-router 套件中确认是长测，按用户要求只停止本树该命令的测试子进程。外层退出 1，脚本退出 255，不计通过。没有把中止当作新功能失败。
- **按用户要求跳过长测与 Windows 构建**。未跑完整 `check:desktop`、`check:server`、`check:chat-contract`、`check:agent-e2e`、`check:native`、`check:persistence-upgrade`、`check:coverage` 和 `bun run verify`。单独的 v1 迁移、故障回滚、旧租约和重启测试不能替代全仓持久化升级门禁。没有付费模型、公网资料、用户真实账号、发布或合入结论。
- **交给 07**。统一模块控制器和真实授权失效事件，核验同一桌面登录下 04/05 真实选择及项目身份、双宿主与服务断开、账户切换、跨模块并发、旧任务兼容和与 02/03 同时开启。用同树 integration 复验后补长门禁和独立引文盲评。外部网络或真实模型试验需另有明确授权。
- 已核对 `git diff --check`、跟踪差异、逐项未跟踪清单、合并标记与尾随空白。`git diff --cached --name-only` 为空。冻结文件无变动，临时渲染页、截图和隔离辅助脚本不作为交付文件。

## 文件清单

以下 54 项为 Git 可见的本树变更。11 项是在基线上修改的共享入口、翻译和对应测试，其余为新增内容，其中 6 项属于 01 冻结副本。未暂存任何文件。忽略目录内的依赖和临时测试页不属于交付清单。

```text
desktop/src/api/client.test.ts
desktop/src/api/client.ts
desktop/src/components/layout/Sidebar.test.tsx
desktop/src/components/layout/Sidebar.tsx
desktop/src/dev/ComponentGallery.tsx
desktop/src/i18n/locales/en.ts
desktop/src/i18n/locales/jp.ts
desktop/src/i18n/locales/kr.ts
desktop/src/i18n/locales/zh-TW.ts
desktop/src/i18n/locales/zh.ts
desktop/src/pages/research/brainstorm/Brainstorm.test.tsx
desktop/src/pages/research/brainstorm/Brainstorm.tsx
desktop/src/pages/research/brainstorm/ReportView.test.tsx
desktop/src/pages/research/brainstorm/ReportView.tsx
desktop/src/pages/research/brainstorm/ScopeForm.test.tsx
desktop/src/pages/research/brainstorm/ScopeForm.tsx
desktop/src/pages/research/brainstorm/client.ts
desktop/src/pages/research/brainstorm/record.ts
desktop/src/pages/research/brainstorm/report.fixture.ts
plans/research-agent/handoff/06-brainstorm.md
src/server/api/research/brainstorm.test.ts
src/server/api/research/brainstorm.ts
src/server/router.ts
src/server/services/research/brainstorm/access.ts
src/server/services/research/brainstorm/analysis.ts
src/server/services/research/brainstorm/artifacts.ts
src/server/services/research/brainstorm/budget.ts
src/server/services/research/brainstorm/comparison.fixture.ts
src/server/services/research/brainstorm/comparison.test.ts
src/server/services/research/brainstorm/contracts.ts
src/server/services/research/brainstorm/host.test.ts
src/server/services/research/brainstorm/host.ts
src/server/services/research/brainstorm/inference.ts
src/server/services/research/brainstorm/project.ts
src/server/services/research/brainstorm/provider.test.ts
src/server/services/research/brainstorm/provider.ts
src/server/services/research/brainstorm/receipts.test.ts
src/server/services/research/brainstorm/receipts.ts
src/server/services/research/brainstorm/siblingSources.test.ts
src/server/services/research/brainstorm/sources.test.ts
src/server/services/research/brainstorm/sources.ts
src/server/services/research/brainstorm/task.ts
src/server/services/research/brainstorm/workflow.test.ts
src/server/services/research/brainstorm/workflow.ts
src/services/research/evidence.test.ts
src/services/research/evidence.ts
src/services/research/run.test.ts
src/services/research/run.ts
src/shared/research.test.ts
src/shared/research.ts
src/tools/ResearchBrainstormTool/ResearchBrainstormTool.test.ts
src/tools/ResearchBrainstormTool/ResearchBrainstormTool.ts
src/tools/ResearchBrainstormTool/skill.ts
src/utils/workflows/bundled/brainstorm.ts
```
