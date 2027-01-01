# 25h · 让有限的复核机会优先检验反例

2027-01-01 UTC · [调研总览](24-research-ecosystem.md) · [科研编排](24b-research-agents.md) · [前次源码复核](25b-agent-code.md)

当四个假设只剩一次复核机会，Cloudspire 会先检查有相反证据、写明成功及否证判据、预估耗时较短的假设。其余候选依然可见。没有收到复核的候选不会得到评语。两篇论文明确声明共用一份样本时，两份引文都保留，支持来源合计最多一组。另一篇论文只要保留相反观测，争议就不能靠票数消失。

## 源码分析如何改变实现

[AI Scientist v2 论文](https://arxiv.org/abs/2504.08066)介绍自动化研究中的实验树搜索。这里核对了 [SakanaAI 固定版本](https://github.com/SakanaAI/AI-Scientist-v2/tree/e248f3b4cc49bf583d675087da232282754b1bdc)的三条调用路径。只做源码分析，没有运行上游实验。

| 上游代码实际做了什么 | Cloudspire 采用的规则 |
| --- | --- |
| [阶段管理器](https://github.com/SakanaAI/AI-Scientist-v2/blob/e248f3b4cc49bf583d675087da232282754b1bdc/ai_scientist/treesearch/agent_manager.py#L143-L177)分别管理实现、调参、研究和消融。某阶段的迭代上限缺省时用通用步数 | 所有方向共用原任务的调用、时间和令牌额度。发起调查前为复核留空间，避免拆题耗尽最后一次请求 |
| [分支调度](https://github.com/SakanaAI/AI-Scientist-v2/blob/e248f3b4cc49bf583d675087da232282754b1bdc/ai_scientist/treesearch/parallel_agent.py#L1964-L2051)按概率选择可调试的失败叶，检查深度，避免同一棵树独占一轮。调参与消融还可以回到先前阶段的候选 | 已有相反证据的方向优先，其次是尚未覆盖的样本。每条分支至多一次修正和一次复查。同一失败的完全相同修正只派发一次 |
| [候选选择](https://github.com/SakanaAI/AI-Scientist-v2/blob/e248f3b4cc49bf583d675087da232282754b1bdc/ai_scientist/treesearch/journal.py#L420-L502)可按验证指标选优，也能让模型选，模型失效时回落到指标 | 保留展示排名，另行决定先复核谁。规则只使用已授权的证据、候选和请求大小。选优本身不再调用模型 |

## 两个入口各做什么

**在原输入框开启科研创新。** [桌面入口](../../desktop/src/pages/research/assistant/study.ts)默认 `batch`，有可用模型时上限为两次调用、65,536 令牌，原授权不变。[工作流](../../src/server/services/research/brainstorm/workflow.ts)先尝试完整复核请求。若在发出请求、扣减调用次数之前就超出预算，按[复核顺序](../../src/server/services/research/brainstorm/analysis.ts)从末尾逐个去掉候选。最多六个候选，至多五次缩小。若连一个都放不下，返回已获得的材料及 `budget`。

- 顺序依次看可见争议、成功和否证条件是否都有量化判据、单一可比较的预估耗时。同等条件保持原顺序。秒、分、小时可换算。机器数、模糊区间和单次耗时无法推断总时间。
- [缩小复核包](../../src/server/services/research/brainstorm/inference.ts)保留原包全部证据、反例和引文别名，只接受实际保留的候选编号。内存重放需匹配源摘要、请求、前序记录和本次候选集合，还要重新验证可读性。
- [写入研究树](../../src/server/services/research/brainstorm/treeNodes.ts)时保留测量、成功、停止、成本及否证条件。过长的条件按完整字段拆分，原文仍在报告里。

**沿已有研究树继续探索。** [树入口](../../src/server/services/research/brainstorm/treeHost.ts)检查原来源授权和模型。[调度器](../../src/server/services/research/brainstorm/exploration.ts)保持方向编号及显示顺序，最多四个方向。若没有已给方向且调用上限只有两次，直接使用当前语言的否证问题。剩余一次不再启动新调查。[预算复核](../../src/server/services/research/brainstorm/budget.ts)在外发前再次检查实际剩余次数、上下文和模型令牌，重放缓存可复用，物理重试照常计费。

- 只在模型有权使用的完整摘录里找相关方向。用词重合只影响调查次序。正反两侧都可见才把分歧作为优先信号。只供本地查看的反例可以降低结论强度，不能触发额外外发。
- [来源分组](../../src/server/services/research/brainstorm/artifacts.ts)沿用论文 DOI 和预印本版本归一，仅对明确标出的数据集或样本 ID、DOI 等建立关联。非 DOI 编号区分大小写，数据集与样本编号分开。仅出现相同产品名、地域或时段不构成同源。标识缺失时仍需检查原始资料，独立来源数不能直接证明独立复现。
- [复核与修正](../../src/server/services/research/brainstorm/explorationEvidence.ts)优先保留能检查反例的修正，同级按实际请求中可变内容的字节数选择。只有原尝试、检查结果、理由、引文角色与修改建议都相同才省去重复请求。相反解读分别保留。未完成或被阻断的修正不让既有结论过期。

## 确定性回归

使用内存模型与临时目录，检查实际发出的请求体、调用数量、树节点及回放结果。下列数字属于测试夹具，未使用真实模型、远程机器或外部天气资料。

| 输入边界 | 修改前 | 修改后 |
| --- | --- | --- |
| 四项候选、两次请求、6,400 令牌 | 仅提出假设，完整复核包超限 | 发出提议及复核各一次。保留有反例且可量化的八分钟方案，忽略未送审项的伪造评语。四项均保留，重放新增调用为零 |
| 三个方向、两次调用，第二个方向有直接相反的观测 | 顺序选中第一个 | 调查并复核第二个，结论保持争议，其他方向标明阻断 |
| 两篇论文明确使用同一批样本 | 来源计为两组，可被判为支持 | 来源计为一组，单凭这两篇无法判为支持或推翻。两个定位都在 |
| 32 篇文章共用同一数据，第 33 篇来自另一组，最多交给模型 32 项 | 最后一组被挤掉 | 保留另一组。若标识被 PDF 标为不确定，隐藏字符不改变顺序 |
| 已扣三次、上限四次且需要拆题 | 消耗最后一次调用生成计划 | 停在预算边界，未启动新工作 |
| 修正被阻断 | 旧结论提前标记过期 | 原结论保留，直到出现经复核的后继结论 |

Bun 1.5.0 下 8 个测试文件共 236 项通过，0 项失败，过滤 1 项含 2,008 次调用的压力测试。在仓库根目录可用 PowerShell 复核。

```powershell
$files = 'analysis','artifacts','contracts','exploration','inference','workflow','tree','treeHost' |
  ForEach-Object { "./src/server/services/research/brainstorm/$_.test.ts" }
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file test --timeout=20000 --max-concurrency=1 -t '^(?!.*2,008)' @files
```

这组测试验证分支选择、证据保留和预算边界。候选耗时来自计划，实际成本仍需计算回执。独立的研究角色可能共用一个模型。结论质量、跨事件泛化和真实节省的费用还需按[盲测方案](24-research-ecosystem.md)另外评估。
