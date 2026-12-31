# 24b · 通用科研 Agent 能给 Cloudspire 补上什么

2026-12-31 UTC · Cloudspire 源码基线 `f3d33d21` · [调研总览](24-research-ecosystem.md) · [气象工作流](24a-weather-workflows.md) · [文献与引文核验](24c-literature-mcp.md)

**首要改进是让 Agent 选对下一项检验。** 一个输入框接收问题和资料位置。已给方法时，先做成本低、能区分竞争解释的检验。只给文献时，先查相反证据或尚未解释的现象，形成可证伪的问题。只有当多条路径确实会改变判断且有剩余预算时，才让研究树分叉。所有分支遵守同一授权范围，共用一份资源账本。

本文对应附件第二部分 1、2、4 和第四部分 1。逐项核对论文、项目文档和固定提交的调用路径。版本号取自代码元数据。本次未运行上游项目，论文结果仅适用于各自的评估条件。

## 六个项目各取什么

| 项目与代码快照 | 值得迁移 | 应保留的边界 |
| --- | --- | --- |
| [AI-Scientist-v2 · e248f3b4](https://github.com/SakanaAI/AI-Scientist-v2/blob/e248f3b4cc49bf583d675087da232282754b1bdc/launch_scientist_bfts.py#L245-L266) | 记录父实验、修补原因、消融与重复试验 | 生成的程序需要另行隔离，模型选优不足以支持结论 |
| [AI-Researcher · 0.3.0](https://github.com/HKUDS/AI-Researcher/blob/1cc7303946899996e06a9b497f06f31220e0b059/pyproject.toml#L5-L8) | 从具体想法或参考文献起步，分开检查实现与科学解释 | 实现质量、实验结果和论文交付分别验收 |
| [STORM · 1.1.1](https://github.com/stanford-oval/storm/blob/fb951af7744dab086e34962e9bc6fe878e145f83/setup.py#L17-L21) | 先按竞争解释提问，再按章节检索证据 | 多个视角可能都引自同一资料 |
| [GPT Researcher · 0.18.1](https://github.com/assafelovic/gpt-researcher/blob/4ba90d3d7280a5696f562b0bb24da476171c432f/pyproject.toml#L14-L18) | 限制追问深度，某层全失败时停下 | 本地文档模式仍可能联网 |
| [Auto-Deep-Research · 0.1.3](https://github.com/HKUDS/Auto-Deep-Research/blob/9d671a334d22d58b34ea12af08994af393bbe685/setup.cfg#L1-L9) | 分开授予浏览、文件和计算能力 | 容器只覆盖部分环节 |
| [ARIS · a8fa389f](https://github.com/wanshuiyin/Auto-claude-code-research-in-sleep/blob/a8fa389fc7a5b92c9c65cb59401f3baa89ee60a0/skills/research-pipeline/SKILL.md#L97-L147) | 区分做完与验过，保留不支持假设的结果 | 新增评审模型、SSH 队列都会带来成本和权限变化 |

## 先决定实算还是探索

### AI-Scientist-v2 如何回到失败的分支

[论文图 2 和方法说明](https://arxiv.org/pdf/2504.08066v1#page=6)把实验分成初始实现、基线调参、研究方案执行和消融。每个节点保留父子关系，出错后生成修补子节点，重复实验和结果聚合另有节点。三份工作坊投稿中有一份达到接收门槛，按事前安排撤回。[同行评议经过](https://arxiv.org/pdf/2504.08066v1#page=9)说明了评估规模与条件，无法据此推算气象任务成功率。

代码里的最佳优先树搜索（BFTS）有四处细节直接影响预算和可靠性。

1. [随库配置](https://github.com/SakanaAI/AI-Scientist-v2/blob/e248f3b4cc49bf583d675087da232282754b1bdc/bfts_config.yaml#L17-L76)设 `num_workers=4`、`steps=5`、单次执行超时 3600 秒。四个阶段的迭代上限分别配置为 20、12、12、18。[阶段管理器](https://github.com/SakanaAI/AI-Scientist-v2/blob/e248f3b4cc49bf583d675087da232282754b1bdc/ai_scientist/treesearch/agent_manager.py#L143-L177)优先取阶段值，缺项才用 `steps`。把 5 当作全程最多五次执行，会低估成本。
2. [进程池](https://github.com/SakanaAI/AI-Scientist-v2/blob/e248f3b4cc49bf583d675087da232282754b1bdc/ai_scientist/treesearch/parallel_agent.py#L1168-L1184)检测到 GPU 时收紧并发，没有 GPU 则走 CPU。[选择逻辑](https://github.com/SakanaAI/AI-Scientist-v2/blob/e248f3b4cc49bf583d675087da232282754b1bdc/ai_scientist/treesearch/parallel_agent.py#L1947-L2030)按 `debug_prob=0.5` 尝试从失败叶中随机取一个，按候选叶的 `debug_depth <= max_debug_depth` 判断资格，后者配置为 3。它限制的是候选叶深度，不保证整棵树仅重试三次。调参和消融可回到前阶段选出的节点，正常改进没有好节点时可重新起草。
3. 多个可用候选走[模型选优](https://github.com/SakanaAI/AI-Scientist-v2/blob/e248f3b4cc49bf583d675087da232282754b1bdc/ai_scientist/treesearch/journal.py#L420-L490)，代码生成、输出评议和图像解读还可分别调用模型。[树导出](https://github.com/SakanaAI/AI-Scientist-v2/blob/e248f3b4cc49bf583d675087da232282754b1bdc/ai_scientist/treesearch/utils/tree_export.py#L399-L432)尝试把已完成阶段汇入 `unified_tree_viz.html`，导出失败也可继续。[后续写作与评审](https://github.com/SakanaAI/AI-Scientist-v2/blob/e248f3b4cc49bf583d675087da232282754b1bdc/launch_scientist_bfts.py#L272-L317)还可调用模型检查生成的正文和图注。Cloudspire 的树图应优先显示原始指标位置和淘汰原因。
4. 上游[明确建议沙箱](https://github.com/SakanaAI/AI-Scientist-v2/blob/e248f3b4cc49bf583d675087da232282754b1bdc/README.md#L26)，[解释器](https://github.com/SakanaAI/AI-Scientist-v2/blob/e248f3b4cc49bf583d675087da232282754b1bdc/ai_scientist/treesearch/interpreter.py#L116-L179)在本机子进程里切换目录、编译并执行生成代码。入口没有自动为每个实验创建 Docker 容器。不能把工作目录、超时或进程池当作数据隔离。

### AI-Researcher 如何从文献走到实验和写作

[论文第 9 页](https://arxiv.org/pdf/2505.18705v1#page=9)的 Level 1 给具体指令和参考文献，覆盖 22 篇目标论文。Level 2 只给参考文献，选取其中 5 篇对应的任务。评估先由代码评审 Agent 核查方法实现，再比较通过者的研究质量。两级样本量不同，第二阶段还筛掉了未通过实现核验的结果，不能将通过者的评分当作全体成功率。

[原生入口](https://github.com/HKUDS/AI-Researcher/blob/1cc7303946899996e06a9b497f06f31220e0b059/main_ai_researcher.py#L169-L216)分派两条路径。给定想法走 [run_infer_plan.py](https://github.com/HKUDS/AI-Researcher/blob/1cc7303946899996e06a9b497f06f31220e0b059/research_agent/run_infer_plan.py#L143-L219) 的资料梳理与实现计划。只给文献走 [run_infer_idea.py](https://github.com/HKUDS/AI-Researcher/blob/1cc7303946899996e06a9b497f06f31220e0b059/research_agent/run_infer_idea.py#L173-L214)，先生成五个候选，再择一完善。两路都会调用实现者和评审者。[计划路径](https://github.com/HKUDS/AI-Researcher/blob/1cc7303946899996e06a9b497f06f31220e0b059/research_agent/run_infer_plan.py#L352-L456)和[文献路径](https://github.com/HKUDS/AI-Researcher/blob/1cc7303946899996e06a9b497f06f31220e0b059/research_agent/run_infer_idea.py#L386-L487)中的额外实现修订受 `MAX_ITER_TIMES` 控制，[未配置时为零](https://github.com/HKUDS/AI-Researcher/blob/1cc7303946899996e06a9b497f06f31220e0b059/research_agent/cli.py#L507-L519)。首次评审仍执行，提交实验后另设两轮分析与改进。修订可以按模型文本中的 `fully_correct` 提前停下，不能据此证明输入对齐或方法有效。

[命令后端](https://github.com/HKUDS/AI-Researcher/blob/1cc7303946899996e06a9b497f06f31220e0b059/research_agent/inno/environment/local_sandbox.py#L36-L51)默认 Docker，选 [auto](https://github.com/HKUDS/AI-Researcher/blob/1cc7303946899996e06a9b497f06f31220e0b059/research_agent/inno/environment/local_sandbox.py#L387-L408) 后 Docker 不可用会回退本机。原生[容器启动参数](https://github.com/HKUDS/AI-Researcher/blob/1cc7303946899996e06a9b497f06f31220e0b059/research_agent/inno/environment/docker_env.py#L96-L109)仍映射工作区和端口，模型请求需单独约束。[写作流程](https://github.com/HKUDS/AI-Researcher/blob/1cc7303946899996e06a9b497f06f31220e0b059/paper_agent/writing.py#L46-L62)先检查研究产物，再组织方法、相关工作和实验，最后生成摘要。[编译器](https://github.com/HKUDS/AI-Researcher/blob/1cc7303946899996e06a9b497f06f31220e0b059/paper_agent/tex_writer.py#L18-L40)在临时目录执行关闭 shell 转义的 `pdflatex`，存在对应书目文件时运行 `bibtex`，成功才替换 PDF。Cloudspire 可采用这种交付顺序，保留独立的引用核验与文件回读。

## 综述如何避免把检索命中当作结论

**STORM 适合在检索之前发现漏问的问题。** [NAACL 论文](https://aclanthology.org/2024.naacl-long.347/)用 FreshWiki 评估长文组织。[表 4 和表 5](https://aclanthology.org/2024.naacl-long.347.pdf#page=7)中，完整方案平均收集 99.83 个不同来源，去掉视角后为 54.36。Mistral 7B-Instruct 判断有引文支持的句子占 84.83%，作者仍发现推断不当和改写失真。这是特定评估器下的百科写作结果。

[STORM Wiki 配置](https://github.com/stanford-oval/storm/blob/fb951af7744dab086e34962e9bc6fe878e145f83/knowledge_storm/storm_wiki/engine.py#L134-L167)把视角数、问答轮次和每轮检索词上限分别设为 3。[对话分组](https://github.com/stanford-oval/storm/blob/fb951af7744dab086e34962e9bc6fe878e145f83/knowledge_storm/storm_wiki/modules/knowledge_curation.py#L321-L343)可并行，[引擎](https://github.com/stanford-oval/storm/blob/fb951af7744dab086e34962e9bc6fe878e145f83/knowledge_storm/storm_wiki/engine.py#L211-L275)分开保存对话、搜索结果、提纲与来源映射，[分节写作](https://github.com/stanford-oval/storm/blob/fb951af7744dab086e34962e9bc6fe878e145f83/knowledge_storm/storm_wiki/modules/article_generation.py#L33-L49)再按章取材。建议只为彼此有区分度的解释分配检索次数。例如降水预报评分提高，先检查两套预报是否使用相同站网、时效和缺测掩码，再讨论物理过程改进能否解释差异。两篇沿用同一观测集的文章可以相互解释，独立验证仍需另查。

**GPT Researcher 适合控制追问成本。** [文档](https://docs.gptr.dev/docs/gpt-researcher/context/local-docs)区分本地文档和混合检索。[代码](https://github.com/assafelovic/gpt-researcher/blob/4ba90d3d7280a5696f562b0bb24da476171c432f/gpt_researcher/skills/researcher.py#L219-L244)在混合模式并行取本地与网络上下文，本地分支也进入公共处理函数。即使已有文档，[规划步骤](https://github.com/assafelovic/gpt-researcher/blob/4ba90d3d7280a5696f562b0bb24da476171c432f/gpt_researcher/skills/researcher.py#L453-L455)仍会请求[初始检索](https://github.com/assafelovic/gpt-researcher/blob/4ba90d3d7280a5696f562b0bb24da476171c432f/gpt_researcher/skills/researcher.py#L63-L110)，实际外联取决于已配置的检索器和剩余预算。[默认配置](https://github.com/assafelovic/gpt-researcher/blob/4ba90d3d7280a5696f562b0bb24da476171c432f/gpt_researcher/config/variables/default.py#L3-L49)指定外部检索、模型和嵌入服务，深度研究宽度 3、深度 2、并发 4，未设总费用上限。值得借用的是[整层查询均失败就停止下探](https://github.com/assafelovic/gpt-researcher/blob/4ba90d3d7280a5696f562b0bb24da476171c432f/gpt_researcher/skills/deep_research.py#L571-L597)。[引用审计](https://github.com/assafelovic/gpt-researcher/blob/4ba90d3d7280a5696f562b0bb24da476171c432f/gpt_researcher/agent.py#L809-L822)能比对访问过的网址，句子能否由原文推出仍需另验。

**Auto-Deep-Research 适合拆分工具权限。** [项目引用](https://github.com/HKUDS/Auto-Deep-Research/blob/9d671a334d22d58b34ea12af08994af393bbe685/README.md#L294-L307)的[论文](https://arxiv.org/abs/2502.05957v3)评估底层 AutoAgent 框架。[命令入口](https://github.com/HKUDS/Auto-Deep-Research/blob/9d671a334d22d58b34ea12af08994af393bbe685/autoagent/cli.py#L86-L140)启动 Docker 代码环境，另建浏览器和文件阅读环境，模型经 [LiteLLM](https://github.com/HKUDS/Auto-Deep-Research/blob/9d671a334d22d58b34ea12af08994af393bbe685/autoagent/core.py#L77-L135) 调用。[上传动作](https://github.com/HKUDS/Auto-Deep-Research/blob/9d671a334d22d58b34ea12af08994af393bbe685/autoagent/cli.py#L207-L212)将所选文件复制进工作区，[容器](https://github.com/HKUDS/Auto-Deep-Research/blob/9d671a334d22d58b34ea12af08994af393bbe685/autoagent/environment/docker_env.py#L98-L117)以 root 启动并挂载该目录、映射端口。代码容器无法保证文件、网页和模型请求都留在域内。私有项目保留原位读取，授予目录访问不能连带授予网络、模型传输或脚本执行。

**ARIS 适合区分阶段完成和证据通过。** [Auto-claude-code-research-in-sleep](https://github.com/wanshuiyin/Auto-claude-code-research-in-sleep/blob/a8fa389fc7a5b92c9c65cb59401f3baa89ee60a0/skills/research-pipeline/SKILL.md#L60-L105) 用技能串联选题、实验、主张复核和可选写作。[数值预检](https://github.com/wanshuiyin/Auto-claude-code-research-in-sleep/blob/a8fa389fc7a5b92c9c65cb59401f3baa89ee60a0/tools/evidence_check.py#L180-L205)只说明指定来源出现该数值。[结果转主张](https://github.com/wanshuiyin/Auto-claude-code-research-in-sleep/blob/a8fa389fc7a5b92c9c65cb59401f3baa89ee60a0/skills/result-to-claim/SKILL.md#L212-L248)建议把部分支持的主张缩小，另记[负结果及教训](https://github.com/wanshuiyin/Auto-claude-code-research-in-sleep/blob/a8fa389fc7a5b92c9c65cb59401f3baa89ee60a0/skills/result-to-claim/SKILL.md#L314-L334)。[复核循环](https://github.com/wanshuiyin/Auto-claude-code-research-in-sleep/blob/a8fa389fc7a5b92c9c65cb59401f3baa89ee60a0/skills/auto-review-loop/SKILL.md#L19-L35)有轮次和评分规则，[实验队列](https://github.com/wanshuiyin/Auto-claude-code-research-in-sleep/blob/a8fa389fc7a5b92c9c65cb59401f3baa89ee60a0/skills/experiment-queue/SKILL.md#L8-L28)面向 SSH 批量调度。可借用有上限的停止条件，评审分数不改变观测证据等级，也无需在现有集群调度器旁再启动一套常驻队列。

## Cloudspire 的实施顺序与验收

以下是建议，验收数字是拟定门槛。现有实现已覆盖的项目作为回归基线。沿用[单输入框流程](22-research-execution.md)和[样本复核](23-v1.04-phys-scope.md)，用户无需选择框架或填写分支编号。

### P0 在调用前分流，先锁定授权和检验条件

- **确定性诊断走短路径。** 参考 [EarthLink 主流程](https://github.com/OpenEarthLab/EarthLink/blob/ccd18fba919d174648b77580658039ab4e95145b/src/main.py#L211-L311)的请求检查、规划、配方、诊断和图像解读，沿用 [ResearchStudy](../../src/tools/ResearchStudyTool/study.ts) 的 `design`、`literature`、`analysis`。已有方法和可读数据时，先记录变量、单位、站点或空间范围、累计窗、基线与判据，执行一次可复算的比较。图表说明须关联生成图表的计算。明确只要设计时停在设计，缺关键输入保留分析目标并标记 `blocked`。
- **只有文献时走证据路径。** 先为最关键的主张找原文位置和相反解释，优先复用本次已读资料。[公开发现](../../src/server/services/research/researchDiscovery.ts)保留授权检查，外部候选只作线索。[目录约束](../../desktop/src/pages/research/assistant/run.ts)和[树上资料限制](../../src/shared/researchTree.ts)必须覆盖规划、嵌入、图像解读、复核和断点恢复。需要新数据才能区分解释时，报告最少还缺什么。
- **验收。** 同一问题分别提供仅设计、两份文献、可算表格、空目录四种输入。前三者分别得到无执行记录的设计、有原文定位的争议点、可回查原行的一项比较。空目录不得冒充负结果。限定本地的每种输入都应通过模拟传输计数验证外部检索、远程模型和上传均为零。撤销授权再恢复会话，旧授权不能复用。

### P1 用现有树挑选下一次实验，保留反例

[研究树](../../src/server/services/research/brainstorm/tree.ts)已有分支更新与请求去重，[探索流程](../../src/server/services/research/brainstorm/exploration.ts)会给独立复核预留预算。[实验记录](../../src/tools/ResearchStudyTool/experiments.ts)按目标区分对照、修补、敏感性和重复验证，每目标最多登记 8 次，连续修补最多 2 次。这里限制的是登记，不能单靠登记阻止多余命令启动。

建议在派发前核对剩余次数、时限和复核额度，优先选择能推翻当前解释、成本较低、与已做试验不重复的一个分支。先串行，资源充足且任务互不依赖才并行。区分运行报错、证据绑定缺失和科学检验失败。运行成功但不支持假设时保存结果，禁止换阈值追求显著性。改阈值可另立敏感性分支，原预测照旧复核。

**验收。** 给同一目标安排两个符合预注册判据的结果和一个相反结果。即使草稿漏掉反例，[判据复核](../../src/tools/ResearchStudyTool/study.ts#L551-L575)也应阻止单向结论，保留分歧并标记 `inconclusive`。另测独立样本一致反驳预测时能保留 `refuted`。同源复算和同一组观测换列均不得新增独立样本。为[现有试验回归](../../src/tools/ResearchStudyTool/experiments.test.ts)增加派发计数，第三次连续修补在启动前拦截。更正一份原件后只撤回依赖它的分支和交付结论。

### P2 从计划追到私有集群作业，再检查交付

现有[计算计划](../../src/shared/researchResources.ts)限定方法与资源，不携带文件路径或执行命令。[资源服务](../../src/server/services/research/brainstorm/resources.ts)负责预留，[Slurm 脚本](../../scripts/research/research_slurm.py)默认预览，提交前留标记，查询状态不再提交。建议沿用 `treeId`、`nodeId`、`ticketId`，让 Agent 从计划卡追到核准的资源票据。共享集群取项目获批余量与站点限额中的较小值，无法确认余量就暂停新作业。执行自动生成的代码必须另有受控容器或站点批准的等效隔离环境，使用只读输入、独立输出、默认断网和资源限额。隔离不可用时保留计划，不在本机兜底执行。私有聚合结果仍受原授权约束。

**验收。** 扩展[资源回归](../../src/server/services/research/brainstorm/resources.test.ts)，用假调度器模拟提交超时、重连、重复查询、授权到期和迟到结果。同一票据至多提交一次，未知状态继续占用配额，不能成为有效证据。只在用户需要文件时生成报告，依次检查[主张与引用](../../src/tools/ResearchStudyTool/publications.ts)、[写后回读](../../src/tools/ResearchStudyTool/fileStep.ts)。文件可打开但引文越界要判交付失败。

**如何比较改进。** 对站点时间序列、区域误差和跨事件留出各选一组未用于调参的任务，冻结数据版本、授权、模型和预算。对照当前版本与新策略，逐题记录首次有效检验耗时、有效证据覆盖的目标数、遗漏反例数、外发次数、模型调用与计算用量。受阻题单列，不能删掉失败题提高通过率。越权传输、虚假引文、漏报已登记反例、重复提交任一出现即不通过。再比较同等预算下多解决了哪些目标。

## 复用边界

本方案只迁移方法。[Sakana 专用许可](https://github.com/SakanaAI/AI-Scientist-v2/blob/e248f3b4cc49bf583d675087da232282754b1bdc/LICENSE#L19-L42)含科研内容披露和分发条件。[AI-Researcher](https://github.com/HKUDS/AI-Researcher/blob/1cc7303946899996e06a9b497f06f31220e0b059/LICENSE)、[STORM](https://github.com/stanford-oval/storm/blob/fb951af7744dab086e34962e9bc6fe878e145f83/LICENSE)、[ARIS](https://github.com/wanshuiyin/Auto-claude-code-research-in-sleep/blob/a8fa389fc7a5b92c9c65cb59401f3baa89ee60a0/LICENSE) 使用 MIT，[GPT Researcher](https://github.com/assafelovic/gpt-researcher/blob/4ba90d3d7280a5696f562b0bb24da476171c432f/LICENSE) 使用 Apache 2.0。[Auto-Deep-Research 的元数据](https://github.com/HKUDS/Auto-Deep-Research/blob/9d671a334d22d58b34ea12af08994af393bbe685/setup.cfg#L1-L9)写明 MIT，但该提交的[根目录](https://github.com/HKUDS/Auto-Deep-Research/tree/9d671a334d22d58b34ea12af08994af393bbe685)未见独立许可文件。若将来分发第三方源码，应按所选版本逐项核实许可和依赖。
