# 25d · 从天气服务和科研流程里借鉴什么

[回到实施清单](25-agent-implementation.md) · [原调研](24d-weather-mcp-index.md)

## 一次提问有几份请求，结果能给几个环节用

[Weather MCP 的 shareNoaaLookups](https://github.com/weather-mcp/weather-mcp/blob/c22bfa58f5bcfc6b70b62be2fa9b477884094356/src/handlers/weatherSummaryHandler.ts#L187-L230) 为一次汇总构造临时服务对象。查询台站和地点时，它先把进行中的请求放进 Map，再让多个分区等待同一结果。普通失败让等待方按各自规则再试，超时则共享失败，查完就释放。[告警合并](https://github.com/weather-mcp/weather-mcp/blob/c22bfa58f5bcfc6b70b62be2fa9b477884094356/src/handlers/weatherSummaryHandler.ts#L233-L244)另外保留之前成功读过的列表和文档，撤销告警仍需生效。这里有两个不同的时钟，一次请求的剩余时间，以及一份结果可以用多久。

Cloudspire 在[发现服务](../../src/server/services/research/researchDiscovery.ts)把并发合并限制在相同授权、会话、资料源和查询内。另设短暂的成功复用期限。失败、限流和截断都不能作为“已完整查过”的依据。取消时仍要检查其他等待者和授权，复用之前再验权限。[测试](../../src/server/services/research/researchDiscovery.test.ts)用上游真实调用次数和撤权后能否收到内容来判断。若查询条件变了，节省一次请求的收益小于错用结果的损失。

### 三个计数各回答一个不同的问题

[NOAA 预报窗口测试](https://github.com/weather-mcp/weather-mcp/blob/c22bfa58f5bcfc6b70b62be2fa9b477884094356/tests/unit/forecast-noaa-horizon.test.ts#L421-L465)将请求 168 小时、来源返回 156 小时、三档展示 24 / 48 / 156 小时拆开。另测恰好返回 144 小时时不能误报不足。若把展示长度当资料长度，换档会改变推断。

- [线索发现](../../src/tools/ResearchStudyTool/discovery.ts)按来源和排名融合。重复记录、仅因窗口太窄而未显示的记录和来源实际缺失分别处理，找反例时能越过头部重复结果。
- [资料回读](../../src/tools/ResearchStudyTool/inspection.ts)对同一份已有回执切换详略。分母、关键行、冲突和可核数值继续以原件和计算回执为准。需要原文时用既有定位信息重新读取。
- [上游容量测试](https://github.com/weather-mcp/weather-mcp/blob/c22bfa58f5bcfc6b70b62be2fa9b477884094356/tests/unit/tools-list-budget.test.ts#L122-L135)使用序列化后的 UTF-8 字节，并用[非 ASCII 对照](https://github.com/weather-mcp/weather-mcp/blob/c22bfa58f5bcfc6b70b62be2fa9b477884094356/tests/unit/tools-list-budget.test.ts#L163-L174)验证量尺。中文等字符的字节数会超过 JavaScript 字符串长度。这里只能衡量传输量。对话成本另看真实模型输入、缓存、输出与请求数，详见[成本实测和限制](25j-context.md)。

## 目录的另一栏能否独立通过核验

[大气栏的 19 条记录](24e-weather-reference-audit.md)已用于开发。为了检查是否把“年份不同”或“缩写不同”误判成错链，这里另外遍历同一提交的[海洋及水环境栏](https://github.com/xiangyu-mm/Cool-EarthScience-Foundation-Models/blob/0dbf4aef3ac7a0e1cc506e676a6720760647af15/README.md#L93-L128)，只检查其中 9 个 arXiv 直接入口。逐条打开原始记录，比对名称、任务和首版上传日期。没有把目录内的二手描述转成研究结论，也没有把这次人工核验计入留出盲测。

| 目录行 | arXiv 首版 | 可以核对的范围 |
| --- | --- | --- |
| [OceanGPT](https://github.com/xiangyu-mm/Cool-EarthScience-Foundation-Models/blob/0dbf4aef3ac7a0e1cc506e676a6720760647af15/README.md#L97) | [2023-10-03](https://arxiv.org/abs/2310.02031) | 题名有 OceanGPT，原稿与后续修订日期不同 |
| [LITE](https://github.com/xiangyu-mm/Cool-EarthScience-Foundation-Models/blob/0dbf4aef3ac7a0e1cc506e676a6720760647af15/README.md#L99) | [2024-04-01](https://arxiv.org/abs/2404.01165) | 题名有 LITE，生态系统任务，不能据缩写和短名合并 |
| [Llamarine](https://github.com/xiangyu-mm/Cool-EarthScience-Foundation-Models/blob/0dbf4aef3ac7a0e1cc506e676a6720760647af15/README.md#L100) | [2025-02-28](https://arxiv.org/abs/2503.00203) | 题名有 Llamarine，面向海事行业 |
| [MarineGPT](https://github.com/xiangyu-mm/Cool-EarthScience-Foundation-Models/blob/0dbf4aef3ac7a0e1cc506e676a6720760647af15/README.md#L107) | [2023-10-20](https://arxiv.org/abs/2310.13596) | 题名有 MarineGPT，题名相符不能替代图像理解效果验证 |
| [MarineDet](https://github.com/xiangyu-mm/Cool-EarthScience-Foundation-Models/blob/0dbf4aef3ac7a0e1cc506e676a6720760647af15/README.md#L109) | [2023-10-03](https://arxiv.org/abs/2310.01931) | 题名有 MarineDet，检测任务和生成任务分开 |
| [CoralVQA](https://github.com/xiangyu-mm/Cool-EarthScience-Foundation-Models/blob/0dbf4aef3ac7a0e1cc506e676a6720760647af15/README.md#L111) | [2025-07-14](https://arxiv.org/abs/2507.10449) | 目录标 2024，首次上传 2025，题名明确称为数据集，不能据目录当成模型成绩 |
| [KUNPENG](https://github.com/xiangyu-mm/Cool-EarthScience-Foundation-Models/blob/0dbf4aef3ac7a0e1cc506e676a6720760647af15/README.md#L118) | [2025-04-07](https://arxiv.org/abs/2504.04766) | 目录标 2024，首次上传 2025，KunPeng 与全大写别名大小写不同 |
| [MarineSaliency](https://github.com/xiangyu-mm/Cool-EarthScience-Foundation-Models/blob/0dbf4aef3ac7a0e1cc506e676a6720760647af15/README.md#L119) | [2025-04-03](https://arxiv.org/abs/2504.02391) | 当前题名为 Marine Saliency Segmenter，目录短名不足以单独确证或排除作品 |
| [IceDiff](https://github.com/xiangyu-mm/Cool-EarthScience-Foundation-Models/blob/0dbf4aef3ac7a0e1cc506e676a6720760647af15/README.md#L127) | [2024-10-10](https://arxiv.org/abs/2410.09111) | 题名有 IceDiff，海冰预报不能直接证明大气任务有效 |

这九条中有两条目录年份与首次上传年不同。项目开始、预印本公开、期刊正式出版可以在不同年份。日期差异值得标注，单凭日期不能证伪作品身份。题名能认出项目的条目也仍需逐句核正文。[作品匹配](../../src/server/services/research/library/discoveryIdentity.ts)和[文稿引用](../../src/tools/ResearchStudyTool/publications.ts)承担不同任务。标题相符的另一版本没有这项实验，仍要撤回该句的支持标记。

## 从论文到可复查结果

| 拆开的源码位置 | 在 Cloudspire 中检验什么 |
| --- | --- |
| [ARIS 研究管线](https://github.com/wanshuiyin/Auto-claude-code-research-in-sleep/blob/a8fa389fc7a5b92c9c65cb59401f3baa89ee60a0/skills/research-pipeline/SKILL.md#L57-L69)将转向次数、是否续跑、论文下载和写作分开 | 一次科研请求可以自动推进，但用户仅要求设计时就停在设计。文献、图像、代码执行和外部同步各有权限边界 |
| [证据查找器](https://github.com/wanshuiyin/Auto-claude-code-research-in-sleep/blob/a8fa389fc7a5b92c9c65cb59401f3baa89ee60a0/tools/evidence_check.py#L180-L205)对可读文件逐个查值，区分缺路径和找不到值 | 同一个数字在文章两处出现并不等于单位、时段和对象相符。[逐句引用检查](../../src/tools/ResearchStudyTool/paperScope.ts#L490)保留原句与解释的区别，数值不能从相邻论文借来 |
| [结果到论断](https://github.com/wanshuiyin/Auto-claude-code-research-in-sleep/blob/a8fa389fc7a5b92c9c65cb59401f3baa89ee60a0/skills/result-to-claim/SKILL.md#L171-L182)要求找出能改变判断的一次比较，区分预算不足与相反结果 | [实验复核](25l-experiment.md)固定原判据并重算敏感性。[分支选择](25h-branch-selection.md)优先处理会改变结论的争议。若共享数据或同一论文的不同版本支持同一个方向，独立证据数仍需另算 |
| [自动评审停止条件](https://github.com/wanshuiyin/Auto-claude-code-research-in-sleep/blob/a8fa389fc7a5b92c9c65cb59401f3baa89ee60a0/skills/auto-review-loop/SKILL.md#L23-L32)同时检查评审分数和结论，并限制轮数 | 研究树保留反例，补查前预留复核和回答预算。关键回执缺失时，单个模型自评再高也不能补出观测 |
| [队列状态机](https://github.com/wanshuiyin/Auto-claude-code-research-in-sleep/blob/a8fa389fc7a5b92c9c65cb59401f3baa89ee60a0/skills/experiment-queue/SKILL.md#L93-L111)把可重试资源失败和其他故障分开 | [Slurm 入口](../../scripts/research/research_slurm.py)在恢复时先找原任务。任务状态未知、会计记录未到或结果验证失败，都不得触发第二次提交。[域内计算](25e-weather-compute.md)另行核对输入和输出 |

这些链接对应固定提交。目录仅提供内容索引，ARIS 的部分约束在技能说明中，强度和进程级检查不同。此处用它们设计反例和约束，没有把第三方代理、指令或运行凭证装进发布包。
