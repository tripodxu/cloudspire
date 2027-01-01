# Cloudspire v1.05 · 从一个问题到可复核的结果

2027-01-01 UTC · [上一轮调研与验收条件](24-research-ecosystem.md) · [桌面使用指南](../../docs/cases/weather-research.md) · [公开资料实测](25n-live-review.md) · [交付与复现](25o-delivery.md)

打开项目对话，开启一次**科研创新**，在原输入框说清目的和资料位置。可以先说“比较候选与基线在共同站点上的预报误差，核对文献索引和原文，保留反例。仅本机。”，再把目录拖入同一条消息。无需先配置仓库、创建分支或填写试验表单。

**怎样判断它确实在工作？** 先看会话计划，再看它用了哪些原件、哪些记录被排除、哪些计算有回执。核对结论时可回到源行、图页或固定提交。只给论文时应得到有出处且能被推翻的假设。只给数据时应把测量和解释分开。仅要求设计、权限被撤回、已到预算或证据不足，都有各自的停止条件。

## 第 24 号计划逐项落地

| 目标 | 用户可以检查的行为 | 实现与复核记录 |
| --- | --- | --- |
| P0.1 文献真实性和逐句引用 | 先核对标识、题名、作者和版本，再查同版正文。单独列出不支持、数值或分母不一致、位置不明的句子。错链不妨碍核算另一份材料 | [身份和原句](25c-paper-code.md) · [图表证据](25i-figures.md) · [真实论文里的数值差异](25r-published-tables.md) · [跨论文题注核查](25s-caption-checks.md) · [错引与预报并行核验](25m-mixed.md) |
| P0.2 气象资料可比性 | 区分起报、发布、可得、业务截止和事后检验。对齐站点、物理量、层次、预报时效、时段及共同掩膜。报告分母、权重和覆盖 | [预报时次](25a-forecast-code.md) · [跨表匹配](25p-local-review.md) · [格点复算](25e-weather-compute.md) |
| P0.3 执行与预算 | 查资料、修补和启动计算各自检查权限、重复与剩余额度。为反例和交付留出机会。仅本机时在发出请求前分流。生成脚本缺少核验或隔离时停下 | [并发与授权](25d-discovery-code.md) · [反证预算](25h-branch-selection.md) · [作业终态](25e-weather-compute.md) |
| P1.1 上下文成本 | 先取摘要和来源，按需看关键行或完整回执。材料、身份或授权变化后重新核验。区分限流、临时失败和没有命中 | [三档回读](25j-context.md) · [资料发现](25d-discovery-code.md) |
| P1.2 自主反证、研究树和图表 | 对重合方向去重，保留不同意见和共享数据来源。比较误差时复核指标与删样本的影响。争议涉及图表才查对应分图和单元格。收到实际回执后更新当前对话中的研究树 | [选分支](25h-branch-selection.md) · [执行与复核](25l-experiment.md) · [读图表](25i-figures.md) · [同轮回执](25p-local-review.md) |
| P1.3 GitHub 源码追溯 | 从论文或问题找候选，回到具体提交、路径和行，区分 README、配置和报告所称的运行版本。版本变化时标明受影响的依据。搜索发现的候选不会自动关注、安装或执行。直接指定仓库时沿用已有的关注规则 | [项目身份与版本](25g-source-trace.md) |
| P2 专业计算、HPC 和外部书目 | 轻量表格本机核算。域内工作器读取已经对齐的 CF 格点场，复核来源、坐标和权重。Slurm 按工单核对身份与终态。Zotero 按版本增量拉取，写回需明确预演和有条件提交 | [计算与作业](25e-weather-compute.md) · [书目同步](25f-zotero-sync.md) |

## 从上游实现提取的具体经验

- [预报与气候计算](25a-forecast-code.md)和[格点复核](25e-weather-compute.md)追踪 EarthLink、ESMValTool、ESMValCore、Earth2Studio、WeatherBench 2 与 WeatherBench-X 如何选择资料、传递坐标和聚合误差。随包提供小规模复核路径。已有预报、模式重算及 GPU 推理各自需要的条件不同。
- [科研 Agent](25b-agent-code.md)和[分支选择](25h-branch-selection.md)核对 AI-Scientist-v2、AI-Researcher、STORM、GPT Researcher、Auto-Deep-Research 与 ARIS 的工作队列、证据复用及失败恢复。引入更多评阅视角也不能增加独立观测的份数。
- [文献原件](25c-paper-code.md)和[图表定位](25i-figures.md)核对 PaperQA、Academic Research MCP 与 MCP Research 的取文、版本、证据和失效路径。Zotero 的读写边界另见[同步说明](25f-zotero-sync.md)。
- [资料服务](25d-discovery-code.md)与[目录审计](24e-weather-reference-audit.md)核对 Weather MCP 和 Cool-EarthScience-Foundation-Models。索引只是线索。沿用[PhysScope 和 PhysAlign 的可核查范围](23-v1.04-phys-scope.md)，没有把未公开的源码或评测集算成已运行。

## 验收时分开看的三件事

1. **流程可达。** [本机桌面路径](25p-local-review.md)验证单输入框读目录、核引、对齐三表和按版本撤回。[有工具调用的回归](25m-mixed.md)另外更换观测再计算。两条路径独立记录。只读模式不会静默把私有材料交给模型。
2. **结论经得起复算。** [实际格点资料](25e-weather-compute.md)展示一个外推比持久性更差的反例。单次证据不是一般规律。对同一资料重复计算也不算新增独立验证。
3. **真实模型能否稳定交付。** [冻结的盲评规则](25k-blind.md)与[实际失分](25n-live-review.md)同时保留未决、退步和未按时完成项。[组件分项比较](25q-components.md)中，局部上下文变短不保证整次会话更便宜。沿用[三案例验收次序](20-v1.03.md)，公开小样和程序回归均不能代替同资料、同预算的案例复现。
