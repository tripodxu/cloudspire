# 从找论文到逐条核对结论

本次调研从 Cloudspire 的 `b411868` 开始，代码已对齐 `e66b189`，延续[文献身份与引文核验](10-reference-integrity.md)。本文把三个问题分开处理。哪些论文值得读？读到的文字来自哪一版、哪一处？几项结果能否合并成同一个判断？

最重要的改动是让检索遗漏、重复研究和相反结果在写作前可见。检索排名只决定先看什么。引用必须指回实际读到的版本。判断结论时，先检查样本、指标、对照和观测窗口，再讨论有几组证据。

## 1. 可以从现有系统学到什么

### PaperQA2 的证据收集与弃答

[FutureHouse 的论文 v2](https://arxiv.org/html/2409.13740v2)把搜索论文、沿引用找新论文、收集证据和生成回答拆成可反复调用的步骤。收集证据先通过稠密检索选段，再用语言模型结合问题重排、提取上下文摘要。生成阶段使用筛选后的材料。[开源工具实现](https://github.com/Future-House/paper-qa/blob/main/src/paperqa/agents/tools.py)可用来核对工具边界，主分支与论文的实验版本可能有差异。

作者在 LitQA2 上报告三次运行的均值与标准差。每题平均使用 14.5 ± 0.6 篇论文，已回答问题的精确率为 85.2% ± 1.1%，全部问题的准确率为 66.0% ± 1.2%，21.9% ± 0.9% 的答案选择信息不足。与人类准确率的差异未达显著水平（p = 0.66）。引文追踪消融中，DOI 召回率改善（p = 0.022），准确率差异的 p 值为 0.069。以上数字适用于[该版本的实验和题集](https://arxiv.org/html/2409.13740v2)，无法推出任意学科长综述的幻觉率。

据此，Cloudspire 把候选、正文位置和结论分开。先用已有索引做小规模筛选，保留文献出现在哪些查询中，再按正文复查。无法读到原件时保留线索和缺口。没有引入新的向量库、嵌入模型或收费重排服务。

### STORM 和 Co-STORM 的视角与组织

[STORM，NAACL 2024](https://aclanthology.org/2024.naacl-long.347/)先从相关主题发现视角，模拟具有不同背景的提问者与基于检索的专家交谈，再根据收集到的材料组织提纲。[开源框架](https://github.com/stanford-oval/storm)把准备和写作分成不同阶段。在 FreshWiki 的人工评价中，与提纲驱动的 RAG 基线相比，被评为组织良好和覆盖广泛的比例分别提高 25 和 10 个百分点。作者也观察到来源偏见转移和不相关事实被串联的风险。指标反映文章组织与广度，不能代替逐条事实核验。

[Co-STORM](https://arxiv.org/abs/2408.15232)允许用户观察并引导多方讨论，用动态思维导图跟踪已知信息。本次保留“先发现盲区、再按证据组织”的方法。网页调研将领域机制、方法评审、质疑者和邻近学科作为四个提问方向，最后一个方向根据前三轮结果补查。每个角度对应结论编号和未决编号。没有新增模拟访谈团队或交互式思维导图。

### 商业 Deep Research 的可观察行为

| 产品与公开资料 | 用户能观察或控制的部分 | 对当前 Agent 的启发 |
| --- | --- | --- |
| [ChatGPT Deep Research](https://help.openai.com/en/articles/10500283-deep-research-in-chatgpt) | 可审阅和修改计划，指定站点、文件或已连接应用，执行中可调整重点和来源 | 区分拟定的检索词、实际回报的检索词和来源权限。记录中断后的完成范围 |
| [Gemini Deep Research](https://support.google.com/gemini/answer/15719111?hl=en) | 可编辑计划，选择 Google 搜索、连接的资料、上传文件或 NotebookLM 笔记本，也可取消 Google 搜索 | 已授权的本地文献库应当能独立完成发现与核对。选择本地文档不会触发外网检索 |
| [Perplexity Deep Research](https://www.perplexity.ai/en-GB/hub/blog/introducing-perplexity-deep-research) | 产品发布说明描述检索、阅读、调整计划再写报告的循环 | 在原有搜索次数内留一次补查，将有价值的种子和空白方向送入下一次检索 |

这些材料只能支撑公开功能或厂商自述。产品已经能接入部分私有来源，可控程度取决于连接器、部署和授权设置。没有用这些页面推断内部检索算法、训练资料或不同产品的准确率排名。

### 其他开源方案和研究

| 参考 | 可复用的机制 | 本次取舍 |
| --- | --- | --- |
| [OpenScholar 论文](https://www.nature.com/articles/s41586-025-10072-4)及[公开方法](https://arxiv.org/html/2411.14199v1) | 在约 4500 万篇论文的数据集上训练检索与重排组件，用反馈、补检和引文检查改写初稿 | 保留带来源的片段和复核阶段，写作器只能重排结论 ID。当前没有其语料库和训练组件 |
| [Ai2 Paper Finder](https://allenai.org/blog/paper-finder) 与 [Asta Paper Finder 源码说明](https://github.com/allenai/asta-paper-finder/blob/main/README.md) | 识别查找意图，分解条件，检查摘要或片段的相关性，跟随引用和追加查询。开源说明限定发布版以单次请求为核心 | 找论文时保留未读候选，寻找证据时要求正文。对候选按多次检索排名和来源分散度筛选 |
| [AutoSurvey](https://arxiv.org/abs/2406.10252) | 初检和提纲、分节写作、整合改写、评价迭代各自负责不同任务 | 将已审查的结论交给组织阶段，保留争议、条件及相反结果，避免自动补写无依据小节 |
| [LangChain Open Deep Research](https://github.com/langchain-ai/open_deep_research) 的[公开提示](https://github.com/langchain-ai/open_deep_research/blob/main/src/open_deep_research/prompts.py) | 把研究简报、分题检索、反思、压缩与交付分开 | 在补查时只传有界的标题和问题。阅读与核验保留对应出处，报告阶段校验 ID 集合 |

## 2. 检索、筛选与综合如何配合

### 公开网页调研

入口为 [`/deep-research`](../../src/utils/workflows/bundled/deepResearch.ts)。计划阶段把学术检索或证据综合标为 `literature`。普通主题仍使用通用核验规则。

1. 最多四个角度。如果文献计划给足四个角度，先搜前三个，将每个角度至多三个可用地址的标题和缺失方向交给第四次搜索。优先补同义词、相反结果和引文链。标题仅作为不可信数据。用户提出的限制应随问题保留。
2. 每个角度最多返回六条候选。先排除无效地址、合并完全相同的阅读地址，保留查询串、锚点和版本。对每张列表中的同一地址只计一次，按倒数排名融合，再轮流为每个角度分配读取机会。第一轮优先不同作品，在有余量时再读其他版本或页面。每个角度最多分配三个地址，总计最多十二个。
3. 每次阅读至多提交两项带摘录的学术判断。摘要、二手介绍、来源地址不符和只有抓取提示的内容不能进入支持结论。每个待核验判断分别寻找独立支持和反例。复核者需提供其他原文的摘录、地址、可比性和理由，并核对初始摘录与判断是否对齐。对能识别的简单数值、单位和方向冲突额外检查。两次评审引用同一来源会明确提示。评审人数不代表研究数量。
4. 报告按研究角度显示候选页、已读页、有效正文片段页、支持结论页和 `C1`、`U1` 等编号。页面可跨角度重叠，计数不可直接求和。结构化结果分别保留计划的 `suggestedQuery` 和检索代理回报的 `reportedQueries`。无法核实正文的候选按作品最多显示十二条，其余给出省略数。写作器遗漏、重复或捏造编号时，按原始核验结果回退。

网页摘录、检索词、章节和可比性由代理回报，无法由这个工作流直接逐字复核远端原文。网页报告标明这层限制。需要可复查的精确引文时，使用下一节的原文核验或已授权的文献库。

### 常规科研会话

[`ResearchStudy`](../../src/tools/ResearchStudyTool/study.ts) 使用同一主会话当前轮内的工具记录。以 `plan` 固定可检验问题、检验方式和替代解释。设定 `purpose: "literature"` 后，首次分页的 `inspect` 增加[候选排序](../../src/tools/ResearchStudyTool/discovery.ts)。

- 用实际配对、结构化结果与可见 `Links` 列表相符的 WebSearch 回执。失败、部分返回、空结果和缺少可核对结构的数据分别统计。部分失败时保留可见命中，另标 `incomplete`，未检索时也会标为不完整。候选指针给出回执 ID 及从 1 开始的命中位置。检索词、标题、URL 和摘录不会被再次复制到排名结果。
- 将 DOI、arXiv 版本族、PubMed 记录或清理跟踪参数后的页面作为候选键。与网页工作流按地址排阅读顺序不同，这里按作品族和请求去重。同一次请求多次命中只取最佳名次，重复请求不增加权重。回传最多十个候选，各有最多两个其他检索位置。
- 两处排序都借用了 [Reciprocal Rank Fusion](https://cormack.uwaterloo.ca/cormack/cormacksigir09-rrf.pdf) 的公式 `Σ 1 / (60 + rank)`，名次从 1 起算。例如两次检索分别排第三、第一的同一论文得分约 0.03227，一次检索排第一的论文约 0.01639。相同排序在两个近义查询中重复出现仍可能偏高，排名只影响阅读优先级。
- 原件限定为完整、可见、连续的本轮文本读取，或满足已有完整性检查的连接器文档。[`auditLink`](../../src/tools/ResearchStudyTool/sources.ts) 核对题名及同一标头内的 DOI、带实际版本的 arXiv 编号或作者与年份。匹配唯一原文、检查数值是否被截断，返回从 1 开始的文本行号及原始 UTF-16 偏移。摘要只能作为线索，参考文献中的引文不能借给本篇论文。文件改写或新读本内容变化会使旧定位失效。
- 对每个主张，用 `review.assessments[].papers` 提交 1–8 处证据，每次审查合计至多 32 处。关系为 `supports`、`contradicts`、`background` 或 `incomparable`。已知共享样本时，用相同 `cohort` 标记。旧的 `basis/check` 仍然可以使用。两种格式不能用于同一个判断。
- 对正文证据，按实际标头、归一题名、来源和已知共用样本做传递分组。模型省略标头里的编号也不会把它变成独立研究。分组与摘要线索都使用从 0 起算的链接下标。明确支持或反驳需要同方向至少两组有效正文，正反并存时保留两边并给出未决原因。明确的共同来源足以合并，缺少已知重叠无法证明统计独立。
- [引文过滤](../../src/tools/ResearchStudyTool/publications.ts) 会在最终输出时再核对最后一次有效审查及其正文位置。引用必须匹配读到的版本，合并预印本版本的规则只用于计数。对可识别的未核验引文保留提示。该机制无法鉴别出版商真伪、发现所有撤稿，或自动判断原句是否在语义上支持模型给出的关系。

### 选中文献库

[`/paper-library`](../../src/tools/ResearchLibraryTool/skill.ts) 保持原有选择和授权范围。适用于已经收集的一批 PDF 或书目。整个发现阶段只读，不下载论文、导入书目或写入笔记。

| 调用次序 | 返回信息 | 如何继续 |
| --- | --- | --- |
| `catalog` | 版本、作品、附件和可读章节 | 确认入选范围，单列只有元数据的记录 |
| [`discover`](../../src/server/services/research/library/reading.ts) | 1–4 个字面短语，每页最多 8 个来源，每个来源每个归一化短语抽取至多 6 个匹配。默认返回 12 个位置，最多 20 个 | `coverage` 按原始短语序号列出本页候选作品数、展示作品数和截断信息。用 `next` 继续来源分页，对 `moreIn` 指明的附件从头用字面 `search` 补查 |
| [`related`](../../src/server/services/research/library/relationships.ts) | 以已选来源为种子，在授权集合内找被引、施引和词项相似的作品。优先有明确引用定位的线索，每个作品保留一个版本，最多 12 项 | `cited-by-seed` 是种子引用的文章，`cites-seed` 是引用种子的文章。`lexical` 只表示标题或标签相似。核对引用对应的版本，保留未匹配项 |
| `references` | 可继续扫描被截断的参考文献。每个方向每页最多检查 64 个参考段和 32 个标识符，反查初次最多读 12 个有参考文献的候选附件 | 正向传原始有序 `sourceIds` 和 `nextCursor`。反向使用 `discovery.nextReferences` 中的完整请求。即使一页为空也要检查游标 |
| `read`、`resolve`、[`audit`](../../src/tools/ResearchLibraryTool/audit.ts) | 读取方法及结果，核实版次、页码、段落和摘要指纹。按主张列出支持、反驳、背景各自的作品数、未知归属、同一定位的冲突标签和跨作品分歧 | OCR 转写需要目视复核。不同文章可能使用同一数据集，同一作品也可能包含不同实验，均需人工判断依赖性 |

本地筛选顺序优先正文、其次摘要、最后参考文献。在同类位置中先分配给已展示次数较少的作品，再优先覆盖未出现的短语、多词命中和原生文本。一个长段落内相距较远的命中可分别定位。分页内的作品数不能直接跨页累加，合并时要以 `workId` 去重。词项相似度按集合的 Jaccard 系数计算，中文等连续文字使用相邻字对。未标注的方法、样本关系和术语同义性无法从这种相似度可靠推断。

在选集对话里，先从头读取第一页，再对同一版次的正文位置执行 `resolve`。引文核验对照[选集记录与第一页](../../src/tools/ResearchStudyTool/libraryPublications.ts)。即便目录里有关联预印本，期刊 PDF 里只印了 DOI 时，也只输出能核实的期刊字段。

按 [TARCiS 引文追踪建议](https://www.bmj.com/content/385/bmj-2023-078384)，前向和后向引文检索适合补充主题检索，尤其是检索式难以充分表达问题时。按 [PRISMA-S](https://link.springer.com/article/10.1186/s13643-020-01542-z)，正式综述还要报告数据库、执行日期、完整检索式、限制条件、各来源记录数和去重步骤。本次记录提供筛选依据，但没有完整数据库检索历史、双人筛选或文献排除流程，不能宣称完成系统综述。

## 3. 用同一个问题检查三个入口

示例问题为“短临降水预报方法在不同站点相对持续性基线是否都能改善误差？优先找独立复现，也保留负结果”。以下是操作示例，未对该科学问题下结论。

1. 公开资料可用时，要求 `/deep-research` 分开查方法、持出站点、失败样本和相邻地区的迁移结果。主题词可以使用 `precipitation nowcasting`、`persistence baseline`、`unseen stations` 和 `no improvement`。明确限定预测时效、地点和发表时间。未获外发授权的材料留在本地。
2. 已有原文时，在普通对话请求“按主张核对每篇论文的原句，标明正文行号，对同一数据集的不同版本合并计数”。用 `ResearchStudy` 比较每个判断，指出哪些计算是论文报告、哪些是本轮实际执行。
3. 只使用本地论文时，在获授权的文献库对话中运行 `/paper-library 只用已选论文，按数据集、预测时效、基线、误差指标和局限对照，给出页码和反例`。对只找到摘要、书目信息或 OCR 转写的文献保留待查项。

建议交付的最小证据表如下。示例行只说明判据。

| 待判断主张 | 原文与定位 | 可比条件 | 依赖关系 | 保留结论 |
| --- | --- | --- | --- | --- |
| A 方法降低误差 | 同一预印本 v1、v2 的结果段 | 同一站点和时效 | 同一作品，合并为一组 | 单组线索，待独立复现 |
| A 方法可跨站点迁移 | 两篇结果段分别报告改善和退化 | 同一指标和基线，不同站点 | 站点是否重叠待查 | 保留冲突，按站点和天气类型拆分 |
| 短时效改善能持续到长时效 | 一篇只报告 30 分钟，另一篇只报告 6 小时 | 预测窗口不匹配 | 数据集信息不全 | 不直接合并，寻找同样本上的分时效结果 |

## 4. 如何评价效果

### 这次可复现的轻量检查

| 小型离线对照 | 原有路径或风险 | 本次观察 |
| --- | --- | --- |
| 两个阅读名额，第一篇重复出现 rainfall，第二篇包含罕见站点和相反结果 | 字面 `search` 的前两项来自同一篇 | `discover` 返回两篇作品，含罕见词的反例排首位，两处位置都可独立回查 |
| 一个预印本的不同版本，外加一篇独立研究和第三组反例 | 按链接数计票可能把重复版本误作重复实验，两条引文也无法同时表达第三组证据 | 两个版本合成一组。出现反向证据后，确定性判断要求修改，附局限的未决判断保留所有方向 |
| 两个复核者投赞成，另一篇摘录却把 2 mm 写成 20 mm | 单看赞成票会放过简单数量不符 | 网页结果进入待核验区，保留冲突摘录 |
| 两个角度指向同一页，另一个角度无结果 | 重复抓取消耗阅读名额，空白方向容易消失 | 同一地址只阅读一次，两个角度指向同一结论 ID，空白方向保留在覆盖记录中 |
| 原文被重新读取且内容已变、同一位置被标注为支持和反驳、OCR 尚未复核 | 旧定位或同一段的双重标签可能虚增可信度 | 旧定位需重验。同一位置冲突与跨作品争议分开，OCR 暂不计作已验证支持 |

可复查的用例位于[工作流](../../src/utils/workflows/bundled/deepResearch.test.ts)、[普通科研会话](../../src/tools/ResearchStudyTool/study.test.ts)、[原件核验](../../src/tools/ResearchStudyTool/sources.test.ts)、[本地检索](../../src/server/services/research/library/library.test.ts)、[引文关系](../../src/server/services/research/library/relationships.test.ts)、[选集引文](../../src/tools/ResearchStudyTool/libraryPublications.test.ts)和[文献库工具](../../src/tools/ResearchLibraryTool/ResearchLibraryTool.test.ts)。这些结果来自构造的输入和模拟回复，仅验证行为。未调用真实模型，未运行大规模论文评测，无法据此给出真实召回率或幻觉率的改善幅度。

### 后续评测应如何拆分

- **找得到**。参考 [LitSearch](https://aclanthology.org/2024.emnlp-main.840/) 的 597 个机器学习和自然语言处理检索问题，增加中文、气象和跨学科问题。先冻结可访问的相关作品及等价版本，分别算 `Recall@10`、首篇相关论文的倒数排名、反例召回和重复版本占位。只有一篇已知目标的题目用命中率，不能把未标注文章都当作负例。
- **引得对**。参考 [ALCE](https://aclanthology.org/2023.emnlp-main.398/) 区分文字流畅性、事实正确性和引文质量。逐项核对身份、版本、定位、句意和适用范围。分别报告“有充分支持的主张 / 需要引用的主张”和“实际支持对应主张的引用 / 已输出的引用”。没有输出时单列弃答，分母为零的比率不填满分。
- **综合得当**。参考 [DeepResearch Bench](https://arxiv.org/abs/2506.11763) 把报告质量与有效引用分开评。盲审是否保留反例、是否解释冲突、能否区分不同样本和指标、能否给出能区分竞争解释的最小检查。对不可回答的问题分别记录正确保留和错误断言。
- **公平比较**。借鉴 [AstaBench](https://allenai.org/asta/bench) 的受控工具环境，固定检索时间截点、语料、工具权限、运行预算和评分标准。对同一批问题逐步打开候选排序、引文补查、作品归并和证据复核，分别列出质量增量、读过的页面数、模型消耗和耗时。保留失败和预算耗尽的运行记录。

## 5. 文献工作树的实现和验证记录

以下记录对应整合前的独立工作树。主线另有[整合计划与科研验收要求](13-integration.md)。

本地变更集中在以下路径。未创建分支或提交，也没有新增模型服务、依赖或持久化配置。

| 位置 | 改动文件 |
| --- | --- |
| `src/utils/workflows/bundled/` | `deepResearch.ts`、`deepResearch.test.ts` |
| `src/tools/ResearchStudyTool/` | `ResearchStudyTool.ts`、`discovery.ts`、`receipts.ts`、`sources.ts`、`study.ts`、`publications.ts`、`libraryPublications.ts`、`sources.test.ts`、`study.test.ts`、`libraryPublications.test.ts` |
| `src/server/services/research/library/` | `operations.ts`、`reading.ts`、`relationships.ts`、`library.test.ts`、`relationships.test.ts` |
| `src/tools/ResearchLibraryTool/` | `input.ts`、`ResearchLibraryTool.ts`、`skill.ts`、`audit.ts`、`ResearchLibraryTool.test.ts` |
| `scripts/quality-gate/mock-llm/` | `researchStudy.ts`、`paperLibrary.ts`、`mockLlm.test.ts` |
| `plans/research-agent/` | `11-literature-synthesis.md` |

新增 22 个回归用例。以下 6 组聚焦命令共 138 个用例通过，失败 0 个。按列出的顺序分别为 69、34、20、12、1、2 个。仅统计每组最后一次有效结果。每次运行都使用临时用户目录和配置，网络传输用例只使用本机模拟服务。

```powershell
bun test ./src/tools/ResearchStudyTool/sources.test.ts ./src/tools/ResearchStudyTool/study.test.ts ./src/tools/ResearchStudyTool/receipts.test.ts ./src/tools/ResearchStudyTool/publications.test.ts ./src/tools/ResearchStudyTool/libraryPublications.test.ts ./src/tools/ResearchStudyTool/progress.test.ts
bun test ./src/utils/workflows/bundled/deepResearch.test.ts
bun test ./src/server/services/research/library/library.test.ts ./src/server/services/research/library/relationships.test.ts -t 'discovery |every evidence path|paper overview samples|comparison keeps|repeated page headings|bounded section scan|missing pages and metadata|repeated headings share|removed selection stops|reference links drop|related |longer or malformed token|managed PDF fingerprint|Agent cannot expand|desktop and selected scans'
bun test ./src/tools/ResearchLibraryTool/ResearchLibraryTool.test.ts
bun test ./src/tools/ResearchLibraryTool/registration.test.ts
bun test ./scripts/quality-gate/mock-llm/mockLlm.test.ts -t 'research script'
```

另用内存脚本将脚本化回复接到真实的 `runStudyAction` 和 `studyPublicationFilter`。模拟两份原文，按计划、读原文、检查、审查、交付的顺序重放，保留两条真实出现在测试原文中的标识符，拦截第三条虚构 DOI。该检查未启动完整 CLI 或桌面端。

静态检查包括 `git diff --check`、差异审阅、`git status --short`、Bun 对 25 个改动的 TypeScript 文件的语法转译和报告内相对路径检查。未做全库类型检查。运行 `bun run check:impact` 得到 CLI 核心与服务端两个影响区域。仓库规则要求合入 CLI 核心改动前取得维护者批准和 `allow-cli-core-change` 标签。

按轻量验证范围，未整套运行 `check:policy`、`check:server`、`check:provider-contract`、`check:chat-contract`、`check:agent-flow`、`check:agent-e2e`、`check:persistence-upgrade` 和 `check:coverage`，也未运行 `bun run verify`。完整 CLI 场景已补充，实测范围限于上面的离线用例与内存重放。
