# 科研 Agent 源码复核与两项已落地的改进

2026-12-31 UTC · Cloudspire 基线 `eeac495f` · [上一轮项目比较与许可核对](24b-research-agents.md)

**同一工作被引用两次，不该多得一票。同一方向被提出两次，也不该挤掉反例。** 本次改动在头脑风暴服务内处理这两种重复。一个决定证据能否独立互证，另一个决定把有限的调查和复核次数花在哪里。用户仍在原输入框提出问题。

以下五个仓库沿用上一轮的固定提交，逐项追踪函数之间实际传递的对象。上游反例均为静态推演，引用的上游测试仅核对源码。本地实测范围见末节。

## 1　AI-Scientist-v2 · 等待结束与实验结束有区别

[SakanaAI · e248f3b4](https://github.com/SakanaAI/AI-Scientist-v2/blob/e248f3b4cc49bf583d675087da232282754b1bdc/ai_scientist/treesearch/agent_manager.py#L697-L745) 的阶段管理器把前一阶段选中的节点加入当前日志，调用 `agent.step`，写入进度后再判断是否进入多种子重复实验。[ParallelAgent.step](https://github.com/SakanaAI/AI-Scientist-v2/blob/e248f3b4cc49bf583d675087da232282754b1bdc/ai_scientist/treesearch/parallel_agent.py#L2053-L2091)把父节点转成字典，用空值代表新草稿，生成一份日志摘要。[并行任务](https://github.com/SakanaAI/AI-Scientist-v2/blob/e248f3b4cc49bf583d675087da232282754b1bdc/ai_scientist/treesearch/parallel_agent.py#L2128-L2169)接收节点、阶段、评估指标和 GPU 编号。主进程用 [Node.from_dict](https://github.com/SakanaAI/AI-Scientist-v2/blob/e248f3b4cc49bf583d675087da232282754b1bdc/ai_scientist/treesearch/journal.py#L303-L328) 按父 ID 恢复关系，[追加时](https://github.com/SakanaAI/AI-Scientist-v2/blob/e248f3b4cc49bf583d675087da232282754b1bdc/ai_scientist/treesearch/journal.py#L374-L377)才分配步骤号。因此应按父子关系追溯，不应从步骤顺序推断因果。

**失败边界。** [收集结果](https://github.com/SakanaAI/AI-Scientist-v2/blob/e248f3b4cc49bf583d675087da232282754b1bdc/ai_scientist/treesearch/parallel_agent.py#L2147-L2190)按提交顺序等待，某项超时后记录错误，最后释放 GPU 分配记录。[Python Future.result](https://docs.python.org/3/library/concurrent.futures.html#concurrent.futures.Future.result) 的等待超时不能证明任务已停止。另一个易遗漏的细节是[可参与选优的节点](https://github.com/SakanaAI/AI-Scientist-v2/blob/e248f3b4cc49bf583d675087da232282754b1bdc/ai_scientist/treesearch/journal.py#L389-L433)要求运行与绘图都未标错。

**反例与迁移。** 一个分支已算出不利于候选的检验结果，后续仅绘图失败。若只保留可选优节点，就丢失反例。建议 Cloudspire 把运行、结果、图形分别标记。绘图出错时先停用该图，原始数值保留供复核。沿用[资源票据](../../src/server/services/research/brainstorm/resources.test.ts#L73-L94)对断线作业的处理，未确认终态不释放配额。现有[探索回归](../../src/server/services/research/brainstorm/exploration.test.ts#L155-L177)还检查快分支可以先复核，不用等慢分支结束。

## 2　AI-Researcher · 修订必须指向新一轮的实际结果

[HKUDS · 1cc73039](https://github.com/HKUDS/AI-Researcher/blob/1cc7303946899996e06a9b497f06f31220e0b059/main_ai_researcher.py#L169-L208) 的原生路径按是否已给想法分派两个流程。以 [run_infer_plan.py](https://github.com/HKUDS/AI-Researcher/blob/1cc7303946899996e06a9b497f06f31220e0b059/research_agent/run_infer_plan.py#L102-L114) 为例，`AgentModule` 包装实现者、评审者和结果分析者。分析者的 [case_resolved](https://github.com/HKUDS/AI-Researcher/blob/1cc7303946899996e06a9b497f06f31220e0b059/research_agent/inno/agents/inno_agent/exp_analyser.py#L20-L42) 追加 `experiment_report`，每项含分析和下一轮计划。调用者保留消息历史，从共享上下文末项取回分析。[交互缓存](https://github.com/HKUDS/AI-Researcher/blob/1cc7303946899996e06a9b497f06f31220e0b059/research_agent/inno/workflow/flowcache.py#L16-L64)区分两种恢复方式，直接复用会合入历史和上下文后返回，继续执行则带着它们再调用。

**反例与迁移。** [给定方案](https://github.com/HKUDS/AI-Researcher/blob/1cc7303946899996e06a9b497f06f31220e0b059/research_agent/run_infer_plan.py#L431-L479)与[文献起步](https://github.com/HKUDS/AI-Researcher/blob/1cc7303946899996e06a9b497f06f31220e0b059/research_agent/run_infer_idea.py#L461-L509)都把首次提交结果放入 `submit_res`。循环得到 `refine_res` 后，下一轮提示的显式结果栏仍填 `submit_res`。历史里可能已有新结果，两个位置却可能不一致。设首次运行遗漏缺测掩码，修订后排名逆转，判断依据应当是修订后那次运行的回执。Cloudspire [按请求、角色、输入摘要和运行标识核对缓存](../../src/server/services/research/brainstorm/exploration.ts#L229-L278)，[修订节点](../../src/server/services/research/brainstorm/explorationEvidence.ts#L124-L164)须由另一角色针对新目标复核。扩展到脚本时应再绑定原件版本、样本掩码与执行回执，保留旧失败及更正原因。

## 3　STORM · 展示编号、原文位置、独立来源要分开

[Stanford OVAL · fb951af7](https://github.com/stanford-oval/storm/blob/fb951af7744dab086e34962e9bc6fe878e145f83/knowledge_storm/storm_wiki/modules/storm_dataclass.py#L58-L80) 将多轮对话的片段按 URL 归并，同一 URL 下再去重。各节从[信息表](https://github.com/stanford-oval/storm/blob/fb951af7744dab086e34962e9bc6fe878e145f83/knowledge_storm/storm_wiki/modules/storm_dataclass.py#L109-L145)检索自己的片段。[章节汇总](https://github.com/stanford-oval/storm/blob/fb951af7744dab086e34962e9bc6fe878e145f83/knowledge_storm/storm_wiki/modules/article_generation.py#L111-L133)按完成顺序收集内容，[引用映射](https://github.com/stanford-oval/storm/blob/fb951af7744dab086e34962e9bc6fe878e145f83/knowledge_storm/storm_wiki/modules/storm_dataclass.py#L186-L207)把节内编号转成全局编号，最后按[文章遍历次序](https://github.com/stanford-oval/storm/blob/fb951af7744dab086e34962e9bc6fe878e145f83/knowledge_storm/storm_wiki/modules/storm_dataclass.py#L374-L412)重排。

**最小反例。** 直接给 [update_section](https://github.com/stanford-oval/storm/blob/fb951af7744dab086e34962e9bc6fe878e145f83/knowledge_storm/storm_wiki/modules/storm_dataclass.py#L267-L288) 两条资料，正文同时引用 `[2]` 和 `[3]`。越界清理从列表长度 2 开始，因此也会删去合法的第二条。若第二条恰是反驳证据，删完编号后文章看上去会更一致。这个例子只针对该函数收到上述输入时的行为。

**本次迁移。** Cloudspire 使用请求内别名回查原件摘要，不能用别名或网址个数替代独立来源数。[来源分组](../../src/server/services/research/brainstorm/artifacts.ts#L20-L27)复用[标识解析器](../../src/shared/researchIdentifiers.ts)，将可识别的 DOI 写法归一，将同一 arXiv 的不同版本、解析链接和对应预印本 DOI 归入同一来源。[证据取样](../../src/server/services/research/brainstorm/inference.ts#L176-L213)、[提议排名](../../src/server/services/research/brainstorm/analysis.ts#L343-L374)和[独立互证](../../src/server/services/research/brainstorm/explorationObservations.ts#L66-L77)用同一分组依据。每条摘录仍保留原位置、版本和用户提供的标识。不同版本一升一降时仍显示争议。普通路径不会因查询参数含 DOI 就被合并。没有明确关联的期刊 DOI 和预印本、同源观测的不同论文，仍需资料证明二者关系。


## 4　GPT Researcher · 先去重，再分配调查和复核次数

[assafelovic · 4ba90d3d](https://github.com/assafelovic/gpt-researcher/blob/4ba90d3d7280a5696f562b0bb24da476171c432f/gpt_researcher/skills/deep_research.py#L666-L687) 把研究计划中的追问和自动回应拼回原问题，进入 `deep_research`。[查询解析器](https://github.com/assafelovic/gpt-researcher/blob/4ba90d3d7280a5696f562b0bb24da476171c432f/gpt_researcher/skills/deep_research.py#L77-L131)以查询文本为键，保留首个检索目的，再按宽度取前几项。[子任务](https://github.com/assafelovic/gpt-researcher/blob/4ba90d3d7280a5696f562b0bb24da476171c432f/gpt_researcher/skills/deep_research.py#L458-L529)获得并发名额后再次检查费用上限，把已访网址集合和预算父对象传给子研究员。[费用记录](https://github.com/assafelovic/gpt-researcher/blob/4ba90d3d7280a5696f562b0bb24da476171c432f/gpt_researcher/agent.py#L975-L982)可回传父级。单项异常返回空值，[汇总时](https://github.com/assafelovic/gpt-researcher/blob/4ba90d3d7280a5696f562b0bb24da476171c432f/gpt_researcher/skills/deep_research.py#L534-L597)滤掉这一项。检索成功但无有效正文时，[下一层](https://github.com/assafelovic/gpt-researcher/blob/4ba90d3d7280a5696f562b0bb24da476171c432f/gpt_researcher/skills/deep_research.py#L599-L647)仍继承已访网址，只继续展开有正文的结果。

**两条上游测试。** [重复查询](https://github.com/assafelovic/gpt-researcher/blob/4ba90d3d7280a5696f562b0bb24da476171c432f/tests/test_deep_research_parsing.py#L192-L205)覆盖 JSON 与行文本，宽度为 2 时，重复的第一项没有挤掉第二项。[空结果](https://github.com/assafelovic/gpt-researcher/blob/4ba90d3d7280a5696f562b0bb24da476171c432f/tests/skills/test_deep_research_empty_results.py#L64-L113)和有内容的分支都计费，只有后者继续递归。按查询去重也有代价，若两个研究目的分别检查观测误差与物理机制，检索词碰巧相同，第二个目的就可能丢失。

**本次迁移。** 只处理[模型生成的方向](../../src/server/services/research/brainstorm/explorationEvidence.ts#L34-L44)。原有条数、长度、引用合法性检查全部通过后，才按 Unicode NFC 和连续空白归一后的文本保留首次出现的方向。保留大小写、符号与单位差异，人工指定的方向仍按原规则处理。随后沿用[为每项调查留出复核次数](../../src/server/services/research/brainstorm/exploration.ts#L165-L221)及[实际调用前的令牌预留](../../src/server/services/research/brainstorm/budget.ts#L65-L100)。在 5 次调用额度下，1 次拆题后正好能做 2 次调查和 2 次复核。语义相近但措辞不同的假设仍各占名额，避免把真正的反向检验吞掉。

## 5　Auto-Deep-Research · 交接可以用文字，完成要有回执

[HKUDS · 9d671a33](https://github.com/HKUDS/Auto-Deep-Research/blob/9d671a334d22d58b34ea12af08994af393bbe685/autoagent/cli.py#L140-L153) 把工作目录、代码、网页及文件环境放进共享上下文，默认交给总调度。[转交函数](https://github.com/HKUDS/Auto-Deep-Research/blob/9d671a334d22d58b34ea12af08994af393bbe685/autoagent/agents/system_agent/system_triage_agent.py#L29-L64)把子任务说明和下一角色装进 `Result`，返回总调度时传回状态描述。[工具分派](https://github.com/HKUDS/Auto-Deep-Research/blob/9d671a334d22d58b34ea12af08994af393bbe685/autoagent/core.py#L185-L257)按当前角色的函数集处理调用，以 `tool_call_id` 关联工具消息、合并上下文并给出接手角色。[非流式循环](https://github.com/HKUDS/Auto-Deep-Research/blob/9d671a334d22d58b34ea12af08994af393bbe685/autoagent/core.py#L351-L381)复制历史、浅拷贝上下文，用新增消息数判断是否达到轮次限制，默认上限为无穷大。

**最小反例。** 在[强制工具调用路径](https://github.com/HKUDS/Auto-Deep-Research/blob/9d671a334d22d58b34ea12af08994af393bbe685/autoagent/core.py#L403-L444)，`case_resolved` 或 `case_not_resolved` 可以结束循环。[完成工具](https://github.com/HKUDS/Auto-Deep-Research/blob/9d671a334d22d58b34ea12af08994af393bbe685/autoagent/tools/inner.py#L4-L24)仅格式化字符串，[CLI](https://github.com/HKUDS/Auto-Deep-Research/blob/9d671a334d22d58b34ea12af08994af393bbe685/autoagent/cli.py#L188-L206)再尝试提取答案。给完成工具传入“计算已结束”，即使未附作业号和输出，它也能生成完成文本。这个接口本身不能证明集群任务成功。

**迁移边界。** Cloudspire [用任务键安排交接](../../src/server/services/research/brainstorm/exploration.ts#L28-L43)，[复核](../../src/server/services/research/brainstorm/explorationEvidence.ts#L145-L166)检查对应目标、复核者和证据位置。保留现行的权限隔离，私有观测和公开研究相反时，允许在本机降为争议。[已有回归](../../src/server/services/research/brainstorm/exploration.test.ts#L425-L454)检查私有引文未进入模型请求，调用次数保持 4 次。将来接入集群时，调度者只接收授权范围内的任务标识和状态，交付还须匹配该次作业的终态、原件摘要及受检输出。缺任一项就列出缺项，不能凭角色转交后的文字确认计算完成。

## 本地回归与复现

下表是隔离环境下的合成输入，验证控制流程和证据计数，不代表某个气象结论成立。

| 输入 | 修复前或对照 | 本次观察 |
| --- | --- | --- |
| [完全重复或仅空白不同的方向](../../src/server/services/research/brainstorm/exploration.test.ts#L124-L142)，尾项与首项分别含 `MW` 和 `mW` | 完全重复使整组失效，空白变体占去尾项名额 | 两个不同单位的方向均完成调查和复核，总计 5 次调用 |
| [同一 DOI 的不同写法或同一预印本的不同版本](../../src/server/services/research/brainstorm/exploration.test.ts#L178-L204) | 可能误标支持或反驳 | 均保持未核实，两位研究员引用同一工作仍缺独立依据 |
| [两版读数方向相反](../../src/server/services/research/brainstorm/exploration.test.ts#L224-L237) | 既有行为对照 | 保留两处原始定位和争议状态 |
| [来源计数、排名和普通路径](../../src/server/services/research/brainstorm/inference.test.ts#L376-L435) | 别名计成两份，试改时又发现对整个网址统一大小写会误合并 | 同一 DOI 计为一份，引用保留，独立 DOI 或仅路径大小写不同的网址仍分开 |

本机 Bun 1.5.0，限制两核、单并发，使用临时 `HOME` 与 `CLAUDE_CONFIG_DIR`。这些测试未访问真实模型、公共网络或集群。首轮聚焦回归 4 项失败、1 项对照通过。另加普通路径边界用例后修正了过度归并。最终以下四个文件共 178 项通过，0 项失败，按名称过滤 1 项大规模压力测试。资源票据和上游测试只读源码，未执行全量验证。

```powershell
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file test --max-concurrency=1 ./src/server/services/research/brainstorm/exploration.test.ts ./src/server/services/research/brainstorm/inference.test.ts ./src/server/services/research/brainstorm/analysis.test.ts ./src/server/services/research/brainstorm/contracts.test.ts -t '^(?!.*2,008).*'
```
