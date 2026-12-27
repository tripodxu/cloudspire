# Research Agent 调研与选型记录

调研日期 2026-12-26，Cloudspire 基线 `137d22a`。推荐在现有程序内分步优化。普通记忆为默认，增强记忆和其余四项能力各自显式启用。先验证证据可回读、成本能封顶、用户能退出，再扩大研究范围。

| 要解决的问题 | 先采用 | 暂不采用 | 改变决定所需的证据 |
| --- | --- | --- | --- |
| 长会话遗漏 | 有界原件、按需展开、版本化引用 | 常驻压缩说明、拦截代理、多层自动总结 | 同负载下分层测首轮成本、长任务证据召回、缓存与重试 |
| 看不清上下文 | 扩展现有 inspection 与统计投影 | 全量事件回放、常驻轮询、第二个上下文面板 | 实测原接口不能提供的字段及增量开销 |
| 文献和问答 | 本地元数据与原文分层，按页定位 | 强制 OCR、远程向量库、全库知识图 | 同一标注集能证明跨文献增益覆盖导入和重建成本 |
| 技术动态 | 条件请求、修订去重、按需比较 | 用 Trending 或 star 代表质量、后台对话轮询 | 增量漏报、重复提醒、配额和用户反馈 |
| 研究创新 | 复用 Workflow，合并同义主张并保留反证 | 自动全员互评、默认实验执行、无人审核宣称首创 | 固定预算下可定位证据率、反证覆盖和人工盲评改善 |

**阅读口径。** [01](01-architecture.md) 记录真实调用链与占位排查。[05](05-acceptance.md) 区分本机测试与待验指标。下文链接指向原作者源码、论文、官方说明和问题单。分支链接会随上游更新，固定提交只约束对应链接。Issue 用于构造失效样例，不能证明当前版本仍有该缺陷。论文、厂商与维护者数字保留其任务和版本，不跨榜单排名。未调用真实模型或外部数据 API 做效果对比，未复制第三方实现。许可证列仅记录对应代码或数据来源的公开声明。

## 长期上下文与记忆

建议把原始记录、送给模型的上下文和供人查看的统计分开。原文由会话或工具结果的既有存储负责。长期上下文引擎只为本次请求选择材料，折叠后仍能定位原件。洞察模块展示压缩决策与实际用量，不在渲染进程重跑压缩，也不根据统计反写记忆。普通会话不得因此新增模型调用。

### 可逆折叠与上下文洞察

| 实现与核查位置 | 实际机制和代价 | Cloudspire 取舍 |
| --- | --- | --- |
| billion-context 的 [CompressionCore](https://github.com/ranxianglei/billion-context/blob/601b1cf958caacb5a1e6426413e83bed02b23dff/kernel/src/compress.ts)、[解压](https://github.com/ranxianglei/billion-context/blob/601b1cf958caacb5a1e6426413e83bed02b23dff/kernel/src/decompress.ts)、[身份设计](https://github.com/ranxianglei/billion-context/blob/601b1cf958caacb5a1e6426413e83bed02b23dff/docs/message-identity.zh-CN.md) | 内核把压缩、查找、展开分开。账本用内容指纹重新关联消息，折叠覆盖另用位置与规范副本校验。`collectBlockContent` 读取原文时保留前缀，`deactivateBlock` 则改变折叠状态。跨宿主重建消息、协议适配和自存副本都会增加维护成本。 | 借鉴只读展开，优先用宿主已有的会话、分支、消息 UUID 和工具调用 ID，指纹用于校验版本。同文不同轮不能合并。放弃流量代理与整份副本。其 [LICENSE](https://github.com/ranxianglei/billion-context/blob/601b1cf958caacb5a1e6426413e83bed02b23dff/LICENSE) 是 MIT 附产品署名条款，本次不引入代码。“十亿”未在本仓验证。 |
| dsh-context 0.100.1 的 [timeline](https://github.com/bowenliang123/dsh-context/blob/3c1704ffbc7bef77ae575cdf4262256cf9f0ceaa/src/host/timeline.ts)、[backfill](https://github.com/bowenliang123/dsh-context/blob/3c1704ffbc7bef77ae575cdf4262256cf9f0ceaa/src/host/backfill.ts)、[fleet](https://github.com/bowenliang123/dsh-context/blob/3c1704ffbc7bef77ae575cdf4262256cf9f0ceaa/src/host/fleet.ts)（[Apache-2.0](https://github.com/bowenliang123/dsh-context/blob/3c1704ffbc7bef77ae575cdf4262256cf9f0ceaa/package.json)） | 将事件累积成带版本的视图。回填校验 `asOfSeq`，按耗时调节批量。父子 Agent 视图依据游标、版本和缓存来源判断可否复用。[计费](https://github.com/bowenliang123/dsh-context/blob/3c1704ffbc7bef77ae575cdf4262256cf9f0ceaa/src/host/foldMetering.ts)区分未缓存、缓存读写和输出，[文本估算](https://github.com/bowenliang123/dsh-context/blob/3c1704ffbc7bef77ae575cdf4262256cf9f0ceaa/src/shared/estimate.ts)另走启发式规则。 | 复用本地增量投影和桌面订阅，面板分别显示窗口占用、累计消耗、估算及其缺口。按 Agent 展开时避免重复计算继承前缀，保留每次真实请求的计费。放弃移植 DSH 事件格式、价格表和按字符数除四的通用估算。 |
| [Lossless Claw](https://github.com/Martian-Engineering/lossless-claw/blob/main/src/compaction.ts)（[MIT](https://github.com/Martian-Engineering/lossless-claw/blob/main/LICENSE)）与 [LCM 论文图 3](https://papers.voltropy.com/LCM) | [SummaryStore](https://github.com/Martian-Engineering/lossless-claw/blob/main/src/store/summary-store.ts) 将原始消息关联到叶摘要，叶摘要再合并成高层摘要。`compactLeaf` 保护近期轮次，压缩失败可回退到有界截取。每层摘要都可能失真，多轮生成增加成本。 | 先做单层证据引用和按需展开。后续只有检索命中率或窗口基准证明必要时才增加摘要层级。可追溯性取决于原件仍在，摘要本身有损。 |

两个公开故障值得直接编成测试。billion-context [#9443](https://github.com/ranxianglei/billion-context/issues/9443) 汇集图像预算和部分折叠后归档不一致的失败。混合工具结果应同时检查请求字节、模型窗口、图像保留次数与原件回读。dsh-context [#339](https://github.com/bowenliang123/dsh-context/issues/339) 的报告者在 0.99.1 上观察到约 1.6 万事件、35 MB 会话，四次从界面就绪至回填日志耗时 4.3–9.4 秒。该间隔包含其他工作，不能当作主线程阻塞时间。冷启动只读检查点，后台可中断地补差，并分测首屏、补齐耗时和事件循环延迟。

### 为什么默认保留普通记忆

只有用户显式选择 `billion-context` 才进入增强模式。缺省或旧会话无选择时走普通路径。未知值和旧折叠缓存均不得激活增强模式。窗口接近上限、开启洞察、安装插件或运行研究工作流均不代表用户已选择。普通路径在压缩工具注册、系统说明拼装、消息打标、归档读取和增强预算预留之前分流。保留原有压缩、记忆配置和权限行为。

1. **短会话也有前置成本。** 上游 [`injectSystem`](https://github.com/ranxianglei/billion-context/blob/601b1cf958caacb5a1e6426413e83bed02b23dff/src/server/inject.ts#L37-L70) 和[工具说明构造](https://github.com/ranxianglei/billion-context/blob/601b1cf958caacb5a1e6426413e83bed02b23dff/kernel/src/compress-tools.ts#L222-L312)表明，短对话避免主动折叠的要求写在给模型的规则里。系统说明和工具定义可提前进入请求。[配置文档](https://github.com/ranxianglei/billion-context/blob/601b1cf958caacb5a1e6426413e83bed02b23dff/docs/configuration.md#injecttool)区分工具与提醒，默认增长提醒以 50,000 token 为一步，另有压力路径。[自主压缩限制](https://github.com/ranxianglei/billion-context/blob/601b1cf958caacb5a1e6426413e83bed02b23dff/src/unprompted-gate.ts)需单独启用。即使关闭工具，[标签说明](https://github.com/ranxianglei/billion-context/blob/601b1cf958caacb5a1e6426413e83bed02b23dff/src/compress-tool.ts#L113-L160)仍可能进入请求。仅关提醒无法保证普通模式零新增输入。
2. **收益随负载变化。** 作者的[技术报告 v0.2](https://github.com/ranxianglei/billion-context/blob/601b1cf958caacb5a1e6426413e83bed02b23dff/paper/模型驱动的分层增量压缩-免训练多代上下文管理.md) §3.7、§6.5、§8.1 分别记录了无当轮提醒的主动压缩（23/103 次）、4,843 个会话中至少 100 条消息的会话占 4.4% 却贡献 93% 的压缩活动，以及 16K 窗口 32 个任务的试点。该试点的阈值自动摘要、billion-context、滑窗分别计约 0.39M、0.54M、0.61M token，作者估算常驻规则约 2K，占该负载每次调用约 25%。这是特定版本小窗口实验，不能当成当前短聊天实测或固定费率。上游未提供可直接套用的 Cloudspire 首轮 token 差值。
3. **替换必须能撤回。** [`prune`](https://github.com/ranxianglei/billion-context/blob/601b1cf958caacb5a1e6426413e83bed02b23dff/kernel/src/prune.ts#L163-L365)依据覆盖区间插入摘要，防止过时摘要落到最新问题后。[`fold-reconcile`](https://github.com/ranxianglei/billion-context/blob/601b1cf958caacb5a1e6426413e83bed02b23dff/src/fold-reconcile.ts)处理宿主重发时身份变化，[`planForkAdoption`](https://github.com/ranxianglei/billion-context/blob/601b1cf958caacb5a1e6426413e83bed02b23dff/src/fork-adoption.ts#L135-L216)按子分支实际保留跨度选择可继承块。Cloudspire 有原生记录，优先严格核对作用域、来源版本、顺序及工具对完整性。分叉截断、编辑或普通压缩已移走的范围禁止再次替换。恢复时只使用仍匹配的块，显式展开的块保持展开。切回普通模式从现有权威记录构建请求，旧投影和迟到的异步结果均不得重新生效。原件已删除须返回不可用。恢复已经归档的片段前重新核对当前读取权限与范围，不能仅凭旧引用重取其他项目的内容。
4. **按同一轨迹比较。** 对未选模式、显式普通、增强未折叠、增强已折叠和切回普通分别重放同一组消息，固定模型、工具、输出预留及时间。记录首轮和稳态序列化请求的系统段、工具、消息 UTF-8 字节，分列估算 token、压缩与重取次数、最长相同前缀、额外调用和延迟 p50/p95。普通路径与无本功能基线的增量应为零字节、零调用。增强路径比较全程输入输出和源片段命中，纳入摘要、恢复及失效后重发。折叠点后的缓存可能失效，字节相同仅能证明前缀未变，真正的缓存读写需提供商用量支持。

### 三种编程 Agent 的取舍

| 来源 | 已核实的行为 | 采用与放弃 |
| --- | --- | --- |
| Claude Code [上下文管理](https://code.claude.com/docs/en/how-claude-code-works)、[自动记忆](https://code.claude.com/docs/en/memory)（[商业条款](https://github.com/anthropics/claude-code/blob/main/LICENSE.md)） | 产品文档写明自动摘要、快速回填时停止反复压缩、按需加载技能、子 Agent 使用独立窗口。自动记忆以 `MEMORY.md` 作短索引，受 200 行和 25 KB 较小值限制，主题文件另读。内部算法未核实。 | 复用现有记忆目录和按需打开方式，不把整座研究库写进规则文件。Cloudspire 的 `src/memdir/memdir.ts` 用 JS 字符串长度比较 25,000，测量时另计 UTF-8 字节。 |
| Codex [compact.rs](https://github.com/openai/codex/blob/main/codex-rs/core/src/compact.rs)（[Apache-2.0](https://github.com/openai/codex/blob/main/LICENSE)） | 本地压缩有前后钩子，`build_compaction_replacement_history` 维护窗口信息并重插上下文。溢出时可缩减摘要输入再试，结束后从最终输入保留待处理消息。这只说明公开客户端路径。 | 固定用户目标、未完成工具对和待处理消息。以实际参与摘要的范围记录覆盖关系，重试丢弃的段落不得记为已覆盖。不依赖特定提供商的远程压缩。 |
| OpenCode [Compaction 设计](https://opencode.ai/docs/compaction/)、[实现](https://github.com/anomalyco/opencode/blob/6b0543969a35796b8dbdb5f743969f13644ae825/packages/core/src/session/compaction.ts)、[子任务快照](https://github.com/anomalyco/opencode/blob/6b0543969a35796b8dbdb5f743969f13644ae825/packages/core/src/session/compaction-subagents.ts)（[MIT](https://github.com/anomalyco/opencode/blob/dev/LICENSE)） | `keepID` 保留近期原文，原生检查点另存替换窗口。后台摘要可与主轮并行，前缀变化或新增内容过多会使结果过期，即使丢弃也付出模型成本。运行中的子任务单独跟踪。 | 采用有界近期原文和版本复核。暂不提前生成摘要。将 [#27924](https://github.com/anomalyco/opencode/issues/27924) 的无进展循环、[#60663](https://github.com/anomalyco/opencode/issues/60663) 的目标丢失作为回归场景。连续无收益应停止，表面格式正确的摘要也不能覆盖仍在执行的任务状态。 |

### 从跨会话记忆到证据检索

| 来源 | 已核实的执行路径 | 适用边界与决定 |
| --- | --- | --- |
| [MemGPT 论文](https://arxiv.org/pdf/2310.08560)、[Letta 旧版记忆块](https://docs.letta.com/v1-sdk/memory/memory-blocks)、[当前 MemFS](https://docs.letta.com/configuration/memory) | MemGPT 在小窗口和外部归档间调页。V1 记忆块按标签、字符上限管理，可跨 Agent 共享。[上游迁移说明](https://github.com/letta-ai/letta)将 V1 服务端移入 archive。现行 [Letta Code](https://github.com/letta-ai/letta-code/blob/main/LICENSE)（Apache-2.0）用 Git 管理记忆，[轮后同步](https://github.com/letta-ai/letta-code/blob/5cc95e7b97d38497185ef6cc161f267bbf18518f/src/agent/memory-post-turn-sync.ts)有等待上限和失败通知。 | 采纳可检查的短记忆与外部归档分层，持久共享限明确作用域。避免增加 Git 同步、独立运行时和默认后台整理 Agent。后者引入额外请求及共享冲突。 |
| [Mem0](https://github.com/mem0ai/mem0/blob/main/mem0/memory/main.py)（[Apache-2.0](https://github.com/mem0ai/mem0/blob/main/LICENSE)） | `Memory._add_to_vector_store` 推断路径先检索相关项，再调用模型提取并批量向量化。`infer=False` 仍逐条调用嵌入模型。用户、Agent、运行 ID 参与作用域过滤。 | 提取、候选去重和更正适合显式整理。普通记录直接存可核查的出处，首期走现有全文检索。避免引入嵌入服务、额外持久层和模型变更后的重算。 |
| [Zep 论文](https://arxiv.org/html/2501.13956v1)、[Graphiti](https://github.com/getzep/graphiti/blob/main/graphiti_core/graphiti.py)（[Apache-2.0](https://github.com/getzep/graphiti/blob/main/LICENSE)） | `add_episode` 接受事实参考时间，解析后保留被后续信息取代的边。[边模型](https://github.com/getzep/graphiti/blob/main/graphiti_core/edges.py)区分事实有效期和系统记录期，[检索](https://github.com/getzep/graphiti/blob/main/graphiti_core/search/search.py)可用倒数排名融合。 | 记录发布或发生时间、采集时间、版本替代关系。图数据库、实体消歧及逐条模型提取成本高，首期用显式证据边。[#1676](https://github.com/getzep/graphiti/issues/1676) 报告共享可变驱动造成跨组串写，现行源码已按请求选择驱动。并发测试必须交叉运行两个项目。 |
| OpenViking [分层检索](https://github.com/volcengine/OpenViking/blob/main/openviking/retrieve/hierarchical_retriever.py)、[会话归档](https://github.com/volcengine/OpenViking/blob/main/openviking/session/session.py)（[AGPL-3.0](https://github.com/volcengine/OpenViking/blob/main/LICENSE)） | `HierarchicalRetriever.retrieve` 按目录和层级约束候选，可选关键词或向量路径及重排。L0、L1 指向摘要和概览，L2 对应详情。归档重试检查原始记录、阶段元数据及已存的原文校验值。 | 借鉴目录摘要、概览、精确原文三级按需读取。索引可从有效原件重建。暂不引入另一套上下文数据库、服务进程、向量化和队列。 |
| [Hindsight](https://arxiv.org/html/2512.12818v1)（[MIT](https://github.com/hindsightai/hindsight/blob/main/LICENSE)） | [recall](https://github.com/hindsightai/hindsight/blob/fc7ea87f381ddba852e4038da6d8fb1539415ec7/hindsight-api-slim/hindsight_api/engine/search/retrieval.py) 将语义、关键词、图和时间通道委托给存储层。[reflect](https://github.com/hindsightai/hindsight/blob/fc7ea87f381ddba852e4038da6d8fb1539415ec7/hindsight-api-slim/hindsight_api/engine/reflect/agent.py) 的 `_resolve_tool_arg_ceiling` 考虑剩余空间和并发调用数。 | 借鉴证据与推断分层及并发预算。Brainstorm 的结论可反查依据，不得回流成独立证据。暂不常驻多路召回和神经重排。 |

### 研究方法及效果证据

[Recursive Language Models](https://arxiv.org/html/2512.24601v1) 将长输入放在外部环境，通过受控片段和递归子调用解题。[参考实现](https://github.com/alexzhang13/rlm/blob/main/rlm/core/rlm.py)（[MIT](https://github.com/alexzhang13/rlm/blob/main/LICENSE)）提供递归深度、轮次、超时、消耗和并发限制。论文观察 4 报告长尾成本。适合显式研究任务按引用取片段、限定子问题和总预算，不默认向日常会话开放递归执行。[LongMem](https://arxiv.org/pdf/2306.07174) 冻结主干并训练旁路网络，[External_Memory](https://github.com/Victorwz/LongMem/blob/main/fairseq/fairseq/modules/dynamic_memory_with_chunk.py) 用 FAISS 管理分块注意力键值（[Apache-2.0](https://github.com/Victorwz/LongMem/blob/main/LICENSE)）。这种机制需要模型内部状态和训练资源，现有多提供商 API 无法通用接入。

下表都是上游作者自报，未在 Cloudspire 复跑。各行只比较同一论文同一任务内的结果，不能把问答成功率换算为本地索引召回率。

| 实验 | 可比较结果 | 对本项目的意义 |
| --- | --- | --- |
| [Mem0 表 2](https://arxiv.org/html/2504.19413v1) 在 [LoCoMo](https://aclanthology.org/2024.acl-long.747/) 上的评估 | 全量上下文、Mem0、图增强版的上下文分别为 26,031、1,764、3,616 token，端到端 p95 各为 17.117、1.440、2.590 秒，评审分各为 72.90%、66.88%、68.44%。 | 较小上下文显著减少输入，也可能丢失信息。检索需同时测证据命中和遗漏。 |
| [Zep 表 2](https://arxiv.org/html/2501.13956v1) 在 LongMemEval-S 上的评估 | 同用 GPT-4o-mini，全量与 Zep 的平均上下文约 115k 和 1.6k，得分 55.4% 和 63.8%。作者使用托管服务和模型评分。 | 另测跨会话时序与更正，不能依据这个结果要求安装图服务。 |
| [LongMemEval-V2](https://arxiv.org/html/2605.12493v1) 的 451 个环境知识问题 | 文件轨迹加编程 Agent 的 AgentRunbook-C 得分 72.5%，最佳检索基线 48.5%，前者延迟高。 | 先在本地定位证据，只有显式研究任务才考虑更慢的二次调查。 |

### 在现有调用链验证选择

- `src/query.ts` 中工具结果预算、微压缩和自动压缩已有顺序。`src/services/contextCollapse/index.ts` 为 generated stub，`src/services/compact/sessionMemoryCompact.ts` 默认受门控。已有 `src/memdir/findRelevantMemories.ts` 会调用 `sideQuery`，不能当成免费的本地排序。普通记忆保持既有路径，所有新增费用按相对基线的增量统计。
- `src/server/services/localIndex/searchContentIndex.ts` 供现有会话正文使用，至少三个码点才走 trigram，更短的查询用 `instr`，未就绪返回 `null`。单独测试中文双字词、代码标识、重复问题和空索引。区分“索引未就绪”“无匹配”“来源已变更”。工具落盘正文不能假定都在该索引。
- 参考 [LongMemEval](https://arxiv.org/abs/2410.10813) 的更新、时序和拒答维度，以及 [Lost in the Middle](https://arxiv.org/abs/2307.03172) 的位置效应。固定同一条事实在开头、中间、末尾，随后更正、删除或分叉。无模型测试检查正确原件是否进入预算、旧版本是否被排除和引用能否解析。真实回答质量须另行评测。

### 上下文管理与追踪的补充核查

- SkanderBog 的 [dsh-context-manager 0.2.2](https://github.com/SkanderBog/dsh-context-manager/blob/v0.2.2/src/manager.mjs#L73-L288)（[MIT](https://github.com/SkanderBog/dsh-context-manager/blob/v0.2.2/LICENSE)）按完整交换分组，保留指令、最近一轮与未闭合的工具交换。可选保留、总结或省略，省略可以不调用模型。预览随会话指纹变化而失效。[检查器](https://github.com/SkanderBog/dsh-context-manager/blob/v0.2.2/src/inspection.mjs#L59-L115) 由来源事件号定位。查看原文和插回原文应是两个动作。[问题 #11](https://github.com/SkanderBog/dsh-context-manager/issues/11) 与 [0.2.2 发布记录](https://github.com/SkanderBog/dsh-context-manager/releases/tag/v0.2.2) 说明依赖宿主内部实现会增加版本维护负担。由 02 负责命令版本和完整性，03 只提交选择和预览 ID。
- [Phoenix 的 trace API](https://github.com/Arize-ai/phoenix/blob/main/src/phoenix/server/api/routers/v1/traces.py#L67-L135) 适合学习如何从 trace 定位 span。再部署一个观测服务会重复存储请求，且有 [Elastic License 2.0](https://github.com/Arize-ai/phoenix/blob/main/LICENSE) 的分发约束。先沿用 Cloudspire 的 [trajectoryService](../../src/server/services/trajectoryService.ts#L771-L815)、[投影](../../src/server/services/trajectoryProjection.ts#L741-L747) 和 [findTraceCall](../../desktop/src/lib/trajectory/findTraceCall.ts#L48-L112)。时间邻近只可提示候选，不能据此认定父子关系或批准历史改写。

## 科研与知识管理

首期把成功条件定为**点击结论就能回到对应版本的原文**。只有题录时可以回答作者、年份、发表状态等元数据问题。只有摘要时可以指出作者在摘要中的陈述，不能据此核实正文的样本、表格或实验细节。默认路径使用本地题录、用户选择的附件与明确的引用关系，联网补全、OCR 和模型精读都须单独启用。以下为代码和公开资料核查，未经第三方服务实测。源码链接指向核查时的主分支，论文版本和故障版本另列。

### 从题录到可定位的原始材料

| 直接证据 | 可复用的机制与维护代价 | Cloudspire 取舍 |
| --- | --- | --- |
| Zotero [去重实现](https://github.com/zotero/zotero/blob/main/chrome/content/zotero/xpcom/duplicates.js) 与 [本地端点](https://github.com/zotero/zotero/blob/main/chrome/content/zotero/xpcom/server/server_localAPI.js)，源码头标为 [AGPL-3.0-or-later](https://github.com/zotero/zotero/blob/main/COPYING) | 先比较规范化 ISBN 和不分大小写的 DOI，再检查标题、年份、作者。两个明确且不同的 DOI 会阻止按标题配对。库、条目、附件和批注各有身份。直接接入内部 SQLite 会耦合其迁移和并发写。 | 支持用户选定的本地导出或只读 API。保存原始标识与规范化别名，按库隔离。相同 DOI 可归到同一书目候选，保留预印本、出版版、勘误、补充文件各自版本和附件。弱匹配给出理由，禁止按标题自动覆盖。 |
| Paperless-ngx [摄取插件顺序](https://github.com/paperless-ngx/paperless-ngx/blob/main/src/documents/tasks.py) 和 [文件预检](https://github.com/paperless-ngx/paperless-ngx/blob/main/src/documents/consumer.py)，[GPL-3.0](https://github.com/paperless-ngx/paperless-ngx/blob/main/LICENSE) | `ConsumerPreflightPlugin.pre_check_duplicate` 比较输入与原件、归档件校验值，考虑回收站。转换会改变字节。[#13326](https://github.com/paperless-ngx/paperless-ngx/issues/13326) 描述预处理改写文件导致重复导入，维护者认为文件已经变化，关闭了该请求。[远程 OCR](https://docs.paperless-ngx.com/advanced_usage/) 还会传出原文并增加费用。 | 分别保存原始附件与派生产物的内容指纹。解析缓存键含原件内容摘要、解析器版本和选项。相同原件重复导入幂等，换解析器仅重建派生内容。借鉴流程，不随桌面安装 Django、任务队列和常驻 OCR。 |
| 补充调研 Docling [流水线](https://github.com/docling-project/docling/blob/main/docling/pipeline/standard_pdf_pipeline.py)、[数据模型](https://docling-project.github.io/docling/reference/docling_document/) 与[技术报告](https://arxiv.org/abs/2408.09869)，代码 [MIT](https://github.com/docling-project/docling/blob/main/LICENSE) | 采用多线程分阶段执行预处理、OCR、布局和表格识别，`ProvenanceItem` 有页码、边界框和字符范围。适合复杂版面，另有 Python 运行时和[模型预取](https://docling-project.github.io/docling/usage/advanced_options/)负担。模型权重授权须按选型核对。[#2204](https://github.com/docling-project/docling/issues/2204) 报告双栏顺序错乱。 | 首选已有文本层和手工摘录。扫描件显式标为待提取，可选接收本地解析产物。页码使用从 1 开始的物理页，另存印刷页标签。解析次序、坐标系不可靠时回退到整页核对，不生成虚假的精确高亮。 |

**同步边界**　[Zotero Local API](https://www.zotero.org/support/dev/web_api/v3/local_api) 默认地址为 `localhost:23119/api/`，应先探测版本、限制单页数量。10+ 的本地游标按 `Zotero-Server-ID`、库和对象类型隔离，和云端各自推进。实例变更清空对应游标并重新核对，旧客户端的同步版本可能漏掉本地修改。对不支持可靠增量的客户端，采用分批清单和内容核对。若日后接入 [Web API v3](https://www.zotero.org/support/dev/web_api/v3/syncing)，同一轮需读取变化项与 `deleted?since=`，多页版本变化时退避重读，完整落盘才推进游标。本地 API 读取附件可能返回指向本地文件的重定向，仍按 Cloudspire 已授权范围解析。第三方 [Zotero MCP #633](https://github.com/54yyyu/zotero-mcp/issues/633) 曾把不同链接文件误判为重复件，已关闭。将它纳入合并预览用例，首期同步不回写或删除原库附件。

**交换格式与原件保真**　补充调研 [Citation.js 的 BibTeX 插件](https://github.com/citation-js/citation-js/tree/main/packages/plugin-bibtex)和 [DOI 解析器注册代码](https://github.com/citation-js/citation-js/blob/main/packages/plugin-doi/src/index.js)，[MIT](https://github.com/citation-js/citation-js/blob/main/LICENSE.md)。BibTeX、BibLaTeX 可映射到 CSL-JSON，必填项检查、标题大小写转换均受选项影响。需要 BibTeX 互操作时可单独评估核心包和本地格式插件，将联网解析显式分离，首期公共层不用添加依赖。保留原始记录、字段来源、作者顺序、团体作者、引文键和未知字段，导出时报告目标格式无法表达的字段。[#204](https://github.com/citation-js/citation-js/issues/204) 曾报告 BibTeX 导出缺 DOI，可据此验证导入、导出、再导入后标识未丢失，另测嵌套花括号、转义符、中文作者、无年份和同键冲突。此处未验证所有版本的往返兼容性。

### 联网补全的最小请求

| 来源 | 实际接口与权限 | 接入决策 |
| --- | --- | --- |
| [OpenAlex 数据模型论文](https://arxiv.org/abs/2205.01833) 与 [Work 字段](https://help.openalex.org/data/works/attributes/) | DOI 可匹配到不同位置，`ids.arxiv` 可省略版本号，`abstract_inverted_index` 可能缺失。列表默认省略[撤下的作品](https://help.openalex.org/data/works/pulled/)，按 ID 可回查。`is_pulled` 和 `is_retracted` 语义有差别。 | 可选的跨库元数据及引用边来源。先用本地 ID 缓存，必要时按 ID 获取少量字段。保留来源和抓取时间，保留用户给出的 arXiv 版本。撤回、替换、失联分别记录，搜索结果缺席不能触发删除。 |
| [OpenAlex 服务计费](https://help.openalex.org/access/pricing/)、[认证与限流](https://help.openalex.org/api/authentication/)、[原文权利](https://help.openalex.org/access/fulltext/) | 数据记录为 CC0，PDF 仍受原许可约束。核查时免费账户的每日 API 额度等值 1 美元，少量无密钥查询可用，游标翻页需要密钥。账户可另有付费余额。 | 不整库镜像，不默认下载附件。自带密钥只服务该用户，使用认证头并脱敏。达到本次授权的请求数或费用上限就停止远程查询，不能假定剩余额度均免费。429 遵守 `Retry-After`，超预算保留本地结果与未完成游标。 |
| 补充调研 [Crossref REST](https://www.crossref.org/documentation/retrieve-metadata/rest-api/) 与[访问规则](https://www.crossref.org/documentation/retrieve-metadata/rest-api/access-and-authentication/) | 可免注册查询出版机构登记的题录和出版后更新，部分信息来自 Retraction Watch。多数书目元数据可复用，部分摘要受版权约束。 | 已知 Crossref DOI 时优先单条查询。返回缺失可提示改用其他来源，避免自动对所有服务重复查询。不同提供者的冲突字段保留各自值，用户校订优先。 |
| [Semantic Scholar 平台论文](https://arxiv.org/abs/2301.10140)、[Graph API 原始规范](https://api.semanticscholar.org/graph/v1/swagger.json) 和 [AI2 协议第 2 节](https://api.semanticscholar.org/license/) | `paper/batch` 限每批 500 个 ID，引用边可按字段选取上下文、意图和影响标记。公开许可限定特定内部非商业研究或教育用途，对公开展示有回链和标识要求，其他用途含商用需联系取得扩展许可。 | 暂不作为默认产品后端，API 密钥本身不足以确定复用范围。不具备适用授权时使用用户可用的本地材料及开放元数据。影响标记也无法证明引用是支持还是反驳。 |

### 问答与知识图谱

**PaperQA2**　[工具实现](https://github.com/Future-House/paper-qa/blob/main/src/paperqa/agents/tools.py)把 `PaperSearch`、`GatherEvidence` 和 `GenerateAnswer` 分开。[Docs.aget_evidence](https://github.com/Future-House/paper-qa/blob/main/src/paperqa/docs.py) 取候选片段，按配置跳过或并发生成摘要，过滤失败、无关、重复内容，再由 `aquery` 序列化上下文。借鉴按问题筛选、保留原文与允许弃答。即使[代码许可为 Apache-2.0](https://github.com/Future-House/paper-qa/blob/main/LICENSE)，整套接入也会增加 Python 环境、嵌入和逐段推理成本。Cloudspire 先本地筛选与按文献去重，再按剩余预算对入选片段精读。摘要绑定输入片段，禁止把摘要作为独立佐证。

[原论文 v2](https://arxiv.org/html/2409.13740v2) 的 LitQA2 有 248 道选择题。作者报告每题平均处理 14.5 篇，作答精度 85.2%，全题准确率 66.0%，选择信息不足 21.9%。作答精度只计实际作答的题目，全题准确率包含弃答题。另一项 [SciConBench 预印本](https://arxiv.org/abs/2606.11337) 拆分原子事实做隔离评估，所测系统最佳事实 F1 为 0.337。两项结果来自不同任务和系统，不能据此给 Cloudspire 预测分数。验收分别统计检索命中、原文定位、主张支持率、矛盾遗漏及应弃答时的误答，将测试答案和评分说明移出可检索语料。

**NotebookLM 的交互**　Google 的[来源说明](https://support.google.com/notebooklm/answer/16215270?hl=en)和[聊天说明](https://support.google.com/notebooklm/answer/16179559?hl=en)现指向 Gemini Notebook。用户能选择参与回答的来源，跳转到引文上下文，把带引用的回答存为笔记。来源可能是副本或同步版本。采纳来源勾选、版本状态和可点击锚点，查询前就限定可用来源，不能在生成后才过滤链接。该产品按[服务条款](https://support.google.com/notebooklm/answer/17004255?hl=en)提供，未核实其内部检索、模型或索引实现，不接入非公开接口。

**引文位置的互操作**　[W3C Web Annotation](https://www.w3.org/TR/annotation-model/#text-quote-selector) 用原文及前后文区分重复片段，文本位置按规范化后的 Unicode 码点计数，起点包含、终点排除。和 JavaScript 字符串偏移或 JSONL 字节位置交换时必须先明确单位，再按同一版本文本转换。用含组合字符、非 BMP 字符、换行和重复句子的样本验证。摘录支持的主张单独关联，来源发生修订时先标记旧引文已过期，只有新版本中能唯一确定对应原文才建议重新关联。多处匹配或原文消失时保留未核实状态。选择器可记录派生页位置，不能把 OCR 修订的字符偏移直接套到原始 PDF 字节。

**图检索的两种成本**　[LightRAG](https://github.com/HKUDS/LightRAG/blob/main/LICENSE) 和 [GraphRAG](https://github.com/microsoft/graphrag/blob/main/LICENSE) 源码均为 MIT。前者的 [`kg_query` 和 `_perform_kg_search`](https://github.com/HKUDS/LightRAG/blob/main/lightrag/operate.py) 区分偏实体与偏关系的关键词，合并关联文本块，支持从留存块重建关系。后者先[生成分层社区](https://github.com/microsoft/graphrag/blob/main/packages/graphrag/graphrag/index/workflows/create_communities.py)与[社区报告](https://github.com/microsoft/graphrag/blob/main/packages/graphrag/graphrag/index/workflows/create_community_reports.py)，再由 [GlobalSearch](https://github.com/microsoft/graphrag/blob/main/packages/graphrag/graphrag/query/structured_search/global_search/search.py) 并发分批回答后归并，适合[全集主题问题](https://arxiv.org/abs/2404.16130)。[FastGraphRAG](https://microsoft.github.io/graphrag/index/methods/) 降低了抽取开销，仍需生成社区报告，默认短语抽取偏英语。

[LightRAG 论文 v3](https://arxiv.org/html/2410.05779v3) 在 Legal 语料中按 610 个二级社区、每份约千 token 估算 GraphRAG 检索量，自报 LightRAG 关键词生成与检索不到百 token。这个口径不含完整问答、预建图或持续维护，不能换算成当前版本端到端节省率。首期只维护显式的引用、版本、证据和派生关系，按限定条数展开一跳。跨文献综述先对来源分组，覆盖不足时显示空缺。后续用固定中英文题集比较多跳召回、证据质量、额外查询时延与重建成本，再决定是否引入图检索。

### 用故障样例约束落地

1. **删除要双向验证。** [LightRAG #4931](https://github.com/HKUDS/LightRAG/issues/4931) 报告旧库升级后删 A 误伤 B 的共享块。[GraphRAG #2590](https://github.com/microsoft/graphrag/issues/2590) 报告 3.2.0 删除后仍可检索，核查时 [`get_delta_docs`](https://github.com/microsoft/graphrag/blob/main/packages/graphrag/graphrag/index/update/incremental_index.py) 按标题计算差集，而 [`load_update_documents`](https://github.com/microsoft/graphrag/blob/main/packages/graphrag/graphrag/index/workflows/load_update_documents.py) 仅返回新增项。回归夹具应包含不同文献共享段落、同名不同文献、同名替换、只删无增和重启。删除时先隔离 A 及依赖它的缓存、摘要和证据，重建后 B 仍能独立命中，最后一份有效引用消失才回收托管副本。外部原件始终归用户所有。
2. **定位与解析分开。** 仓库的 `src/utils/pdf.ts` 经 `FileReadTool` 提供原始 base64 或 `pdftoppm` 页图，未提供逐页全文索引。桌面 `desktop/src/components/workspace/surfaces/document/` 的 `PdfViewer.tsx`、`pdfEngine.ts` 已有窗口化翻页与 PDF.js 文本层。`usePageAnnotation.ts` 读到首尾页后只留展示字符串，`DocumentSurface.tsx` 再写入聊天的 `code-comment`。后续复用选择和跳页交互，在选区尚存时取结构化页范围并绑定修订，不从显示字符串反解析，也不把临时聊天批注当文献库。
3. **复用引擎，隔离投影。** `src/server/services/localIndex/searchContentMigrations.ts` 的 FTS5 trigram 与 `searchContentIndex.ts` 的短词 `instr` 路径可借鉴，现有表要求会话、JSONL 行号和聊天角色。论文应有独立的可重建文献投影，避免伪造聊天来源。中文两字词先按已选范围缩小候选，分别测量短词和长词的检索耗时 P95。`sourceFingerprint.ts` 的窗口指纹可检测文件变化，不能替代导入时对原件计算的完整摘要。
4. **控制补全失败的影响。** 建议用离线响应夹具模拟首次导入、原样重试、分页中断、游标过期、429 和同一篇文献后来被撤下。验证未明确联网时零请求，已导入的本地记录不随网络异常消失，恢复后不会重复计数或覆盖用户笔记。若一次请求只允许使用用户勾选的两份原文，故意把更高分的第三份文献放入索引。检查实际发送给模拟模型的输入，确认它既不包含第三份的文本，也不包含从第三份派生的摘要。

### 题录去重、复杂解析和补充数据源

| 依据 | 工程结论 |
| --- | --- |
| [JabRef DuplicateCheck](https://github.com/JabRef/jabref/blob/37499cdf6e53d70b24b1d53e56068bf185918192/jablib/src/main/java/org/jabref/logic/database/DuplicateCheck.java#L311-L368) 及 [MIT](https://github.com/JabRef/jabref/blob/37499cdf6e53d70b24b1d53e56068bf185918192/LICENSE)，[性能问题 #16579](https://github.com/JabRef/jabref/issues/16579) | 先看标识符，再比较类型、版本、章节及关键字段，临界分数才增加可选字段。批量导入先按键和标题候选缩小范围，避免对所有条目两两比较 |
| [Paperlib 存储查询](https://github.com/Future-Scholars/paperlib/blob/da10c04ab827dc08463e89fe7ca0e51637d827bf/app/service/repositories/db-repository/paper-entity-repository.ts#L37-L63) 与 [GPL-3.0](https://github.com/Future-Scholars/paperlib/blob/da10c04ab827dc08463e89fe7ca0e51637d827bf/LICENSE) | 有内部 ID 时直接定位，缺失时退到题名与作者。适合找候选，重名、扩展版和预印本仍要独立确认。复用判定思想，不移植其存储层 |
| [GROBID 全文解析](https://github.com/grobidOrg/grobid/blob/2616c0f080ee1b861baf68287e5cd2f740d7823f/grobid-core/src/main/java/org/grobid/core/engines/FullTextParser.java#L157-L263)、[服务参数](https://github.com/grobidOrg/grobid/blob/2616c0f080ee1b861baf68287e5cd2f740d7823f/doc/Grobid-service.md#L167-L172) 与 [Apache-2.0](https://github.com/grobidOrg/grobid/blob/2616c0f080ee1b861baf68287e5cd2f740d7823f/LICENSE) | 结构化 TEI 和坐标适合复杂论文。可选适配器先实测延迟与坐标质量。离线时将 header、citation 和 funder 的外部 consolidation 设为 0，并用断网测试证明没有外送 |
| [MinerU 解析流水线](https://github.com/opendatalab/MinerU/blob/fbf5f21a14ecf328239016a24c4d764c626b4967/mineru/backend/analysis/pdf/pipeline.py#L57-L72) 及[附加条款](https://github.com/opendatalab/MinerU/blob/fbf5f21a14ecf328239016a24c4d764c626b4967/LICENSE.md#L31-L48) | 文本、OCR 与高精度视觉模型路线有不同资源需求。服务署名和规模限制需要单独评估，默认不捆绑运行时或权重 |
| [arXiv API 条款](https://info.arxiv.org/help/api/tou.html) 和 [Atom 手册](https://info.arxiv.org/help/api/user-manual.html) | 单连接、请求间隔至少 3 秒，保留带版本的条目 ID。元数据的许可和每篇 PDF 许可分别判断，不能因为可查询就默认可再分发全文 |
| [Unpaywall API](https://unpaywall.org/products/api)、[与 OpenAlex 的数据关系](https://help.openalex.org/access/unpaywall/) | 显式允许提供联系邮箱后按 DOI 获取开放获取候选。与 OpenAlex 共用的数据不算两条独立证据。Crossref 按[官方访问规则](https://www.crossref.org/documentation/retrieve-metadata/rest-api/access-and-authentication/)读取限流响应头和 429，退避期间优先使用本地缓存 |

## GitHub 技术情报追踪

### 传输方式与真实边界

| 直接依据 | 适用点和代价 | 采用方式 |
| --- | --- | --- |
| [REST Releases](https://docs.github.com/en/rest/releases/releases)、[Compare](https://docs.github.com/en/rest/commits/commits#compare-two-commits)、[条件请求与重试](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api) | 公开仓库可匿名读。`latest` 只覆盖正式发布的子集，tag、分支、预发布和编辑事件不能由它还原。比较不传分页参数最多返回 250 个提交，整个比较的文件只在第一页提供，最多 300 个，二进制可能没有 patch | 手动拉取优先。稳定参数分页面保存验证器，发布列表、tag 和发行修订分开。比较用基线和目标的固定 SHA，看到截断或不完整的补丁须显示范围，禁止声称“无其他变化” |
| [GraphQL 点数与节点](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api)、[连接分页](https://docs.github.com/en/graphql/guides/using-pagination-in-the-graphql-api) | 多仓库小字段可减少往返。连接需 first/last 1–100，总节点每次不超过 500,000。嵌套连接相乘，还需处理超时与部分错误 | 只在已授权且依赖批量字段时启用。按连接保留 endCursor 和 hasNextPage，失败分支不推进水位。少量更新优先 REST 的条件请求 |
| GitHub CLI [命令](https://github.com/cli/cli/blob/trunk/pkg/cmd/release/list/list.go)、[取数](https://github.com/cli/cli/blob/trunk/pkg/cmd/release/list/http.go)、[MIT](https://github.com/cli/cli/blob/trunk/LICENSE) | `fetchReleases` 按 CREATED_AT 翻 GraphQL 页，在客户端排除草稿、预发布，再判 limit，并适配部分 GHES 字段差异。进程启动、版本、认证主机和输出字段是额外依赖 | 复用 [gitPrStatusService](../../src/server/services/gitPrStatusService.ts) 的远程 URL、主机信任和 gh 定位逻辑。用户选择 CLI 时用参数数组和 JSON 字段，不能把本机已登录视为后台授权 |
| 官方 GitHub MCP Server [ListReleases](https://github.com/github/github-mcp-server/blob/main/pkg/github/repositories.go#L2107)、[配置](https://github.com/github/github-mcp-server/blob/main/docs/server-configuration.md)、[MIT](https://github.com/github/github-mcp-server/blob/main/LICENSE) | 按页调用客户端，可选 fields 去掉长 body。只读模式可裁写工具。[错误规范](https://github.com/github/github-mcp-server/blob/main/docs/error-handling.md) 与 [#4028](https://github.com/github/github-mcp-server/issues/4028) 体现不同工具曾丢失限流信息 | 复用 [remoteCatalog](../../src/services/connectors/remoteCatalog.ts) 与现有 MCP 权限，适合交互补查。定时同步需要状态码、ETag 与重试时间，不能指望每个 MCP 版本完整透传。无须为普通聊天常驻增加 GitHub 工具 |

**请求预算示例。** [GitHub REST 限额](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)给出匿名 60 次/小时、常见用户认证 5,000 次/小时，具体以当前身份、端点、响应头和次级限制为准。20 个仓库各读 1 页、每 15 分钟一次已是 80 次/小时，未计分页、补查和重试。故匿名默认不轮询。显式开启后以剩余额度分配，保留人工刷新余量，串行合并同主机请求。仅正确授权且返回 304 的条件请求可免主要额度，仍有网络和次级成本。服务可公开接收入站事件时可另评估 webhook，桌面本地部署不为此新增公网入口。

### 开源监控、聚合与变更分析

| 实现 | 源码与问题 | 取舍 |
| --- | --- | --- |
| Trending 抓取 | [github-trending-api](https://github.com/huchenme/github-trending-api/blob/master/src/functions/utils/fetch.js#L19) 用 Cheerio 定位 `.Box article.Box-row`，再解析链接、语言和计数（[MIT](https://github.com/huchenme/github-trending-api/blob/master/LICENSE)）。[RSSHub](https://github.com/DIYgod/RSSHub/blob/master/lib/routes/github/trending.tsx#L72) 从 article/h2 取仓库，再经 GraphQL 补信息（[AGPL-3.0](https://github.com/DIYgod/RSSHub/blob/master/LICENSE)） | [API 讨论](https://github.com/orgs/community/discussions/161519)、[RSSHub #16853](https://github.com/DIYgod/RSSHub/issues/16853) 和 [#17247](https://github.com/DIYgod/RSSHub/issues/17247) 说明依赖网页和缓存解析榜单容易失效。首期用明确订阅与可解释的历史增量。可选网页榜单单独标“非官方快照”，附时间、语言、周期，解析失败不得清空上次有效结果 |
| Argus | [query.go](https://github.com/release-argus/Argus/blob/master/service/latest_version/types/github/query.go) 处理条件请求、304、后页和可配置 tag 回退。[FilterReleases](https://github.com/release-argus/Argus/blob/master/service/latest_version/types/forge/releases.go) 对预发布与 SemVer 分开判定。[Apache-2.0](https://github.com/release-argus/Argus/blob/master/LICENSE)。[#349](https://github.com/release-argus/Argus/issues/349) 报告过重复通知 | 采纳每个响应版本与事件的幂等更新，保留非 SemVer 标签。tag 回退须用户选择并独立标注，不能冒充正式发行。复用本地调度与通知，不装第二个守护进程 |
| Renovate | [github-releases 数据源](https://github.com/renovatebot/renovate/blob/main/lib/modules/datasource/github-releases/index.ts) 将发行元数据与底层 tag SHA 分开，[查询适配器](https://github.com/renovatebot/renovate/blob/main/lib/util/github/graphql/index.ts) 区分 releases 和 tags。[AGPL-3.0-only](https://github.com/renovatebot/renovate/blob/main/package.json)。[#11420](https://github.com/renovatebot/renovate/issues/11420) 记录 ETag 需求 | 复用领域区分，补查移标和同一发行正文改写，避免只按版本字符串去重。此处不需要包管理器扫描、自动升级和 PR 写权限 |
| Miniflux | [请求构建](https://github.com/miniflux/v2/blob/main/internal/reader/fetcher/request_builder.go#L85) 发送 ETag/Last-Modified，[IsModified](https://github.com/miniflux/v2/blob/main/internal/reader/fetcher/response_handler.go#L103) 先处理 304。[Apache-2.0](https://github.com/miniflux/v2/blob/main/LICENSE)。[#4581](https://github.com/miniflux/v2/issues/4581) 提出 feed 变化时只改动变化的条目 | 整页是否变化与单一事件是否变化分两步判断。只投影修改项，文章或 release HTML 视为外部内容。暂不运行新 RSS 服务 |
| git-cliff | [Commit::process](https://github.com/orhun/git-cliff/blob/main/git-cliff-core/src/commit.rs#L265) 可预处理和解析约定式提交，保护 breaking 标记，[MIT 或 Apache-2.0](https://github.com/orhun/git-cliff/blob/main/git-cliff-core/Cargo.toml) | 先从发布正文、PR 标签和 commit 标记提取有依据的变更，再让用户按需分析。未遵循约定的仓库保留“未分类”，无标记不等于兼容。无需引入 Rust 二进制 |

[DeepRelease](https://arxiv.org/abs/2201.06720) 对 900 个项目的研究发现超过 54% 使用 PR 组织发行说明，区分变更条目与类别。[SmartNote](https://arxiv.org/abs/2505.17977) 联合代码、提交和 PR，再面向受众筛选。综合两者，先让用户看见“发生什么、为何与本项目有关、证据在哪”，按需才取比较和模型摘要。[StarScout](https://arxiv.org/abs/2412.13459) 对异常 star 活动的研究也说明，增长量只适合作为发现信号，不能代替代码质量、活跃维护或科研价值判断。

**故障重放。** 用同一仓库的改名、移标、同 tag 重发、旧 release 编辑、第一页 304 后出现后页修订、分页期间插入、HTTP 404/429、部分 GraphQL 错误、断电后重试和通知响应丢失做确定性夹具。404 也可能表示权限不足，先冻结可见性并等待复核。区分最后成功时间与最后尝试时间，按 Retry-After 或配额重置时间延后。请求预算用尽标注不完整。无明确授权不得回退到另一身份。

### 私有通知、依赖与重复投递

- [GitHub Notifications](https://docs.github.com/en/rest/activity/notifications) 提供授权用户的收件箱，遵循 Last-Modified 和 X-Poll-Interval。收件箱有个人订阅和已读语义，无法代表项目全量事件。独立选择授权，不自动标记已读。
- [Dependabot 的更新检查](https://github.com/dependabot/dependabot-core/blob/main/common/lib/dependabot/update_checkers/base.rb#L132-L166) 区分最新版本和当前约束可解析版本（[MIT](https://github.com/dependabot/dependabot-core/blob/main/LICENSE)）。05 可以报告上游变化和约束证据。没有实际解析结果时把兼容性标为未知，不自动执行依赖更新或创建 PR。
- [Huginn RssAgent](https://github.com/huginn/huginn/blob/master/app/models/agents/rss_agent.rb) 的 `check_and_track` 按 ID 追踪并可在同条目发生变化时发事件（[MIT](https://github.com/huginn/huginn/blob/master/LICENSE)）。来源间 GUID 可能碰撞。使用主机、仓库、对象和修订组成幂等键，先入库再推进游标，通知单独去重，无需引入另一套任务服务。

## 自动化科研与创新

**Research Brainstorm 先产出可检验的假设和证据缺口。** 自动检索可以扩大覆盖面，增加评审轮次也会增加调用量。把独立来源、人工判断、实验结果分开记录，才能区分“多个 Agent 重复同一观点”和“多个来源有独立证据”。以下外部项目的费用、偏好和分数均由各项目作者报告，实验任务与评判方法不同，不宜跨项目直接排序。源码按链接中的版本或分支审阅，Issue 是复现线索，本次仅对 Cloudspire 做离线实测。

### 本地实际起点与失效样例

[内置注册](../../src/utils/workflows/bundled/index.ts) 把 [`deep-research`](../../src/utils/workflows/bundled/deepResearch.ts) 接入[发现流程](../../src/utils/workflows/discovery.ts)。脚本先分解视角，再搜索、阅读、双路核验、汇总。取满 4 个视角、每个 3 个来源，得到 `n > 0` 条去重主张且全部调度成功时，`agent()` 次数为 `1 + 4 + 12 + 2n + 1`。一个 Agent 可多次调用模型，脚本未限制每个来源提取的主张数。

用 Bun 1.5.0 的 `bun --no-env-file -` 做一次性探针。沿用 [运行时测试](../../src/utils/workflows/runtime.test.ts) 的 `prepareWorkflowScript(DEEP_RESEARCH_SCRIPT)` 和 `executeWorkflowScript`。在[临时 HOME](../../scripts/pr/test-environment.ts) 中用 `runAgentImpl` 返回固定结构，传入 12 个不同的 `fixture.invalid` 地址，每条主张的两名核验员分别投支持票和反对票。执行真实 VM 和调度逻辑，未调用真实模型、访问网页或写入真实会话。

| 每个来源的返回值 | Agent 调度实测 | 脚本结果 | 对后续实现的约束 |
| --- | ---: | --- | --- |
| 各 1 条不同主张 | 42 | 12 条全部进入 `supported` | 只有反对票多于支持票，脚本才会直接丢弃主张。新流程应保留冲突及双方证据 |
| 各 1 条同文主张 | 20 | 仅 1 条进入 `supported` | 现有 `seen` 仅按规范化主张去重。合并主张时仍要保存其他来源关系 |
| 无主张 | 17 | 空结果，未调用报告 Agent | 空集保持可解释，未检出、获取失败、证据反驳应区分 |

当前 `VERDICT_SCHEMA` 仅要求判定和理由，投票结果无法证明查到了第二来源。[启动器](../../src/tools/WorkflowTool/launchWorkflow.ts) 传入相对输出 token 预算，[harness](../../src/utils/workflows/harness.ts) 在排队前、获得执行槽后检查，`total <= 0` 跳过检查。[规模建议](../../src/utils/workflows/enabled.ts) 只报警，[另有 1000 个 Agent 的硬上限](../../src/utils/workflows/constants.ts)。将同文样例的 `tokenBudget` 设为 `{ total: 0, getTurnSpent: () => 1 }` 再跑，实测仍调度 20 次，仅保留第一条地址。因此零模型预算必须在研究任务派发前直接拦截。并发、重试和子任务都要共享一次运行的预算，已在途的消耗继续结算。

[WebSearch](../../src/tools/WebSearchTool/WebSearchTool.ts) 的 `isEnabled` 取决于[模型与提供方配置](../../src/tools/WebSearchTool/backend.ts)。原生搜索走 `queryModelWithStreaming`，失败可转外部检索 API。[WebFetch](../../src/tools/WebFetchTool/WebFetchTool.ts) 处理正常响应时，只对预批准 URL 返回的短 `text/markdown` 直接透传，其余内容交给 [`applyPromptToMarkdown`](../../src/tools/WebFetchTool/utils.ts) 限长后调用 `queryHaiku`。读取一页也可能产生额外模型请求。统计要覆盖 `web_search_tool` 和 `web_fetch_apply`，零模型模式只用已获授权的原始材料及本地索引。工具摘要只是线索，逐字引用必须回到指定版本的原文定位后比对。

[恢复日志](../../src/utils/workflows/journal.ts) 的 `workflowCacheKey` 串联前一个键、完整提示和选项。重复调用 `workflowCacheKey('x'.repeat(1024), {}, previous)`，从空键开始，对每次结果做 `Buffer.byteLength` 求和，50 次为 1,310,700 B，100 次为 5,191,400 B。这是实测累计键长度，未计 JSON 转义、开始与结果两条日志或文件开销。传入大段全文会使重复存储随调用数近似平方增长。让脚本只携带问题、版本化证据 ID 和有限摘录，恢复时先复核可见性与版本，避免缓存命中重新引入已删除的正文。

### 生成、质询与实验

| 原始实现与证据 | 适用效果和成本 | 对 Cloudspire 的取舍 |
| --- | --- | --- |
| Stanford [STORM 论文](https://aclanthology.org/2024.naacl-long.347/) 与 [知识整理代码](https://github.com/stanford-oval/storm/blob/fb951af7744dab086e34962e9bc6fe878e145f83/knowledge_storm/storm_wiki/modules/knowledge_curation.py) | `StormKnowledgeCurationModule` 并行执行多视角对话，`ConvSimulator` 限制轮次，再用信息表生成提纲。作者报告，与按大纲检索的基线相比，编辑认为组织良好的文章比例高 25 个百分点。每多一个视角都有一串问答和检索 | 采用先列出待证问题、再找不同原始来源的顺序。用现有工作流管理少量互补视角，省去 DSPy 和常驻模拟角色。[代码为 MIT](https://github.com/stanford-oval/storm/blob/fb951af7744dab086e34962e9bc6fe878e145f83/LICENSE) |
| [Co-STORM 论文](https://arxiv.org/abs/2408.15232) 与 [轮次控制](https://github.com/stanford-oval/storm/blob/main/knowledge_storm/collaborative_storm/engine.py) | 同仓 MIT。`DiscourseManager.get_next_turn_policy` 选择发言者，`CoStormRunner.step` 接收用户插话，根据发言策略更新知识树。作者报告，与 RAG 聊天机器人相比，78% 的参与者偏好 Co-STORM。偏好无法说明陈述正确率 | 桌面允许改问题、补证据和提前收束，不维护第二棵持久知识树。[#589](https://github.com/stanford-oval/storm/issues/589) 展示了先按字数截断再去重会挤走新来源。先合并相同摘录并保留来源集合，再做长度截断 |
| [ResearchAgent 论文](https://aclanthology.org/2025.naacl-long.342/)、[实体共现](https://github.com/JinheonBaek/ResearchAgent/blob/main/code/knowledge/store.py)、[迭代管线](https://github.com/JinheonBaek/ResearchAgent/blob/main/code/pipelines/research_pipeline.py) | 从种子论文和引文邻居扩展共现实体，依次生成问题、方法、实验并以均分选优。[问题](https://github.com/JinheonBaek/ResearchAgent/blob/main/code/pipelines/agents/problem_validator.py)、[方法](https://github.com/JinheonBaek/ResearchAgent/blob/main/code/pipelines/agents/method_validator.py)、[实验](https://github.com/JinheonBaek/ResearchAgent/blob/main/code/pipelines/agents/experiment_validator.py) 各有 5 维评审。按默认 3 轮、每轮产物有效推算，单个种子仅评审即 45 次调用，另计生成和重试 | 文献模块提供邻居，阶段产物记录可证伪条件、基线、反例、复现条件。首轮合并评审，保留分项理由，避免把均分当成新颖性证明。[仓库](https://github.com/JinheonBaek/ResearchAgent) 根目录未见明确代码授权，仅借鉴方法 |
| Google [AI co-scientist 技术报告 §3、§5](https://arxiv.org/html/2502.18864v1)、[Nature 论文](https://www.nature.com/articles/s41586-026-10644-y) | 生成、反思、邻近性、排名、改进和元评审由监督者协调，以 Elo 比较候选的相对优劣。穷举两两比较 `k` 个候选需 `k(k−1)/2` 对，论文采用筛选策略降低开销 | 把近似的候选方案分组，优先找能推翻当前首选的证据。只对可能改变决策的分歧补检。保留评判在同次任务中的相对性，不建全局排行榜。依据论文和[公开设计](https://research.google/blog/accelerating-scientific-breakthroughs-with-an-ai-co-scientist/)，未核实可复用的完整运行源码及许可 |
| Sakana [AI Scientist v1 论文](https://arxiv.org/abs/2408.06292)、[新颖性检索](https://github.com/SakanaAI/AI-Scientist/blob/1de1dbc1f4ee2c5f61e9c94348d55eb51d7fa2eb/ai_scientist/generate_ideas.py)、[执行流程](https://github.com/SakanaAI/AI-Scientist/blob/1de1dbc1f4ee2c5f61e9c94348d55eb51d7fa2eb/launch_scientist.py) | 依赖实验模板，`check_idea_novelty` 每个创意默认最多 10 轮，`do_idea` 会执行实验、成文、评审。论文报告单篇成本低于 15 美元，该数字限于文中的机器学习实验环境 | 保留检索式、覆盖范围和未命中记录。未命中不能宣称首创。Brainstorm 输出方案，执行实验仍经现有工具权限检查。[v1 许可证](https://github.com/SakanaAI/AI-Scientist/blob/main/LICENSE) 具有用途和再分发条件，不复制代码 |
| [AI Scientist-v2 论文](https://arxiv.org/abs/2504.08066)、[AgentManager](https://github.com/SakanaAI/AI-Scientist-v2/blob/96bd51617cfdbb494a9fc283af00fe090edfae48/ai_scientist/treesearch/agent_manager.py)、[阶段配置](https://github.com/SakanaAI/AI-Scientist-v2/blob/96bd51617cfdbb494a9fc283af00fe090edfae48/bfts_config.yaml) | 按初始实现、基线调优、创新、消融推进树搜索，阶段迭代配置为 20、12、12、18，节点还有并发、调试和视觉反馈。作者报告 3 篇工作坊投稿中 1 篇分数越过阈值，样本不足以估计通用成功率 | 记录父候选、失败原因、对照和停止条件，避免默认展开实验树。[#125](https://github.com/SakanaAI/AI-Scientist-v2/issues/125) 报告评审所需的 PDF 缺失时最后一步崩溃。各阶段须验证输入，报告失败时仍保留已有证据。[v2 同为定制许可](https://github.com/SakanaAI/AI-Scientist-v2/blob/main/LICENSE) |
| 近期增补 [AI Scientist-v3](https://sakana.ai/agentic-scientist/)、[入口](https://github.com/SakanaAI/AI-Scientist-v3/blob/main/src/investigation/cli.py)、[流水线](https://github.com/SakanaAI/AI-Scientist-v3/blob/main/docs/pipeline.md)、[证据格式](https://github.com/SakanaAI/AI-Scientist-v3/blob/main/docs/evaluation_evidence.md) | `run_idea_generation` 与 `run_single_attempt` 分离，运行时冻结任务输入，评估产物有文件摘要和 JSON Pointer。[无胜者设计](https://github.com/SakanaAI/AI-Scientist-v3/blob/main/docs/no_winner_studies.md) 区分完成但未胜出与未完成。要求可脚本评估的目标，并依赖编程 Agent 与执行环境 | 冻结输入，记录负结果，版本不符时停止沿用旧结论。研究假设没有统一可执行评分器，不引入外部 CLI、容器及其权限模型。该版本[代码为 Apache-2.0](https://github.com/SakanaAI/AI-Scientist-v3/blob/main/LICENSE)，需与 v1、v2 分开看 |
| 近期增补 [karpathy/autoresearch](https://github.com/karpathy/autoresearch)、[固定评价代码](https://github.com/karpathy/autoresearch/blob/master/prepare.py)、[训练循环](https://github.com/karpathy/autoresearch/blob/master/train.py)、[任务协议](https://github.com/karpathy/autoresearch/blob/master/program.md) | 单 GPU 上固定 `evaluate_bpb`，按 `val_bpb` 比较差异。训练预算 300 秒只累计热身后的训练时间，启动、编译、最终评测仍占用墙钟时间 | 适合指标可复算的局部优化。借鉴固定基线与评估器、分别记录有效运行和端到端耗时，不将开放式研究压成单一分数。协议里的无限循环和自动修改 Git 不适用。仓库根目录未见明确代码许可 |

### 深度检索、调度与评价

| 原始实现与证据 | 可借鉴机制 | 局限与取舍 |
| --- | --- | --- |
| OpenAI [Deep Research 发布研究](https://openai.com/index/introducing-deep-research/)、[系统卡](https://cdn.openai.com/deep-research-system-card.pdf)、[Web Search 引用接口](https://developers.openai.com/api/docs/guides/tools-web-search?api-mode=responses) | 浏览、读文件、计算后输出带引用的长报告。公开 API 将搜索动作与正文中的 `url_citation` 分开。保留每条陈述所引的证据，检索历史单独展示 | 系统卡讨论外部内容干扰，发布说明承认来源权威性和置信度校准的局限。网页只能作为资料，不授予工具权限。产品内部调度和模型权重未核实，公共层不依赖托管服务 |
| MiroThinker [v1.0](https://arxiv.org/abs/2511.11793)、[1.7 与 H1](https://arxiv.org/abs/2603.15726)、[Orchestrator](https://github.com/MiroMindAI/MiroThinker/blob/370f98361553ddf787bedc5745760e04114cb161/apps/miroflow-agent/src/core/orchestrator.py) | 通过外界反馈修正轨迹。H1 结合局部检查与整体审查。源码 `_check_duplicate_query` 区分重复请求、回滚次数和总尝试数，达到回滚阈值后仍可能放行重复查询 | v1.0 论文称 256K 窗口下最多 600 次工具调用。[#137](https://github.com/MiroMindAI/MiroThinker/issues/137) 报告评测长尾。按规范化参数、作用域和来源版本去重，重试另计，不绑定特定大模型。[代码](https://github.com/MiroMindAI/MiroThinker/blob/main/LICENSE) 与 [1.7 模型卡](https://huggingface.co/miromind-ai/MiroThinker-1.7) 均标注 Apache-2.0，未推定其他权重许可 |
| LangChain [Open Deep Research 设计](https://www.langchain.com/blog/open-deep-research)、[图节点实现](https://github.com/langchain-ai/open_deep_research/blob/main/src/open_deep_research/deep_researcher.py)、[配置](https://github.com/langchain-ai/open_deep_research/blob/main/src/open_deep_research/configuration.py)、[MIT](https://github.com/langchain-ai/open_deep_research/blob/main/LICENSE) | 先明确任务，再由 supervisor 派发独立子题，`compress_research` 汇总，单独生成报告。并发研究单元、监督迭代和研究员工具迭代的默认值分别为 5、6、10。这些局部限制无法给出总模型成本 | [作者 100 题记录](https://github.com/langchain-ai/open_deep_research/blob/main/README.md) 中，`6532a41` 共 5802 万 token、45.98 美元、RACE 0.4309，`c0a160b` 共 2.07 亿 token、87.83 美元、0.4344。配置与代码都不同，无法归因于单项改动。[#252](https://github.com/langchain-ai/open_deep_research/issues/252) 提醒压缩重试可能移除最新轮次。关键证据独立保留，避免引入第二套图执行器 |
| Hugging Face [同名示例](https://github.com/huggingface/smolagents/blob/main/examples/open_deep_research/run.py)、[设计说明](https://huggingface.co/blog/open-deep-research)、[Apache-2.0](https://github.com/huggingface/smolagents/blob/main/LICENSE) | `create_agent` 下管理者 `CodeAgent` 上限 12 步，可多次调度每次最多 20 步的文本浏览 `ToolCallingAgent`。适合需要逐页查找的问答 | 这与 LangChain 项目分属不同实现。借鉴小范围定位、按需翻页，避免检索内容直接驱动脚本执行。GAIA 答对率无法替代报告逐条引用核验 |
| 近期增补 ByteDance [DeerFlow 架构](https://github.com/bytedance/deer-flow/blob/main/docs/ARCHITECTURE.md)、[子任务执行器](https://github.com/bytedance/deer-flow/blob/main/backend/packages/harness/deerflow/subagents/executor.py)、[MIT](https://github.com/bytedance/deer-flow/blob/main/LICENSE) | 执行器区分超时可见状态与 `execution_done_event` 清理完成，保留累计 token、工具回执和副作用标记。适合并行长任务的取消与恢复 | 取消后阻止新任务和晚到结果覆盖终态，仍结算在途费用。依据工具回执判断是否已产生副作用。只借鉴这一状态语义，并发和进度沿用已有 Workflow 机制 |

**评价需拆开可追溯性与论证质量。** [DeepResearch Bench 论文](https://arxiv.org/abs/2506.11763) 在 22 个领域给出 100 道任务。[评测脚本](https://github.com/Ayanami0730/deep_research_bench/blob/main/run_benchmark.sh) 分离 RACE 报告质量与 FACT 引用验证，后者从报告中[抽取](https://github.com/Ayanami0730/deep_research_bench/blob/main/utils/extract.py)主张和来源，再去重、抓取、判定。[代码为 Apache-2.0](https://github.com/Ayanami0730/deep_research_bench/blob/main/LICENSE)。Cloudspire 可在生成前直接保存主张与原文定位的多对多关系，省掉模型反向提取和重复下载。离线门禁只核实引用覆盖、定位、版本与冲突保留。能打开原文仍不足以证明它支持结论，语义支持率需标注样本另评。

Google [Science One 机制](https://research.google/blog/science-one-framework-a-verifiable-autonomous-research-framework-via-chain-of-evidence/) 进一步把文献、数字、方法和结论分别关联到引用、实验日志、实际代码和结果。[研究摘要](https://research.google/pubs/scientist-one-verifiable-autonomous-research-via-chain-of-evidence/) 自报虚构引用 0/830，但方法与代码对齐仅 7/15。该原型的完整实现和许可未核实。Brainstorm 应让读者直接看到每项假设的证据、反证、最小可行验证与缺口，只有可复查的实验记录才能支持“已验证”。

### 对照验收建议

在同一离线语料上比较现有 `deep-research`、单次批量评审、仅对分歧补检三种策略。固定来源版本、检索命中、模拟回答和总体预算，混入同文多 URL、同一上游的转载、相互矛盾的版本、被撤回的来源和无命中问题。统计独立来源召回、反证保留率、错误确认数、累计请求数、原文读取字节与重放命中率。先排除错引、漏掉反证或越过预算的策略，再比较相同覆盖下的成本。模拟回答只验证流程。新颖性和研究价值仍需领域专家结合检索范围与先前成果评判。
