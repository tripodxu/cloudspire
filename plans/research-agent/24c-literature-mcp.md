# 24c · 让每条气象科研结论都能回到原文

[调研总览](24-research-ecosystem.md) · [错链审计](24e-weather-reference-audit.md) · [科研编排](24b-research-agents.md)

Cloudspire 最值得先补的是从**发现论文**到**确认这篇论文支持这一句**之间的核查。用户仍只开「科研创新」，在同一个输入框提出问题。Agent 应能说明查到了哪一版、实际读到哪一页、还有什么相反证据。找不到原文时交付检索记录与待核问题，不能拿一条可打开的 DOI 代替核查。

以下按 2026-12-31 可见的论文、发布记录及固定提交静态核对。未安装或运行第三方服务，未调用学术检索或模型接口。限流数值指对应代码的客户端策略。

## 1. PaperQA2 的实验与当前库要分开看

[2024 年论文第 3–4 页](https://arxiv.org/pdf/2409.13740#page=3)用 GROBID 解析文献。Agent 可多次检索论文、获取证据，再决定是否作答。向量初筛之后，模型围绕问题为片段打分并生成带上下文的摘要。图 2 分阶段追踪目标 DOI 在搜索、前 30 个片段、重排和最终引用处的召回。这种拆分能区分漏搜、读错段和写作时漏引。固定每步只走一次的对照组在 LitQA2 上准确率更低（p = 0.015），值得借鉴的是读完再决定是否改词补查。该结果不能外推为气象问题的准确率。[论文附录第 12 页](https://arxiv.org/pdf/2409.13740#page=12)也说明当时的基础开源库未含实验用的 GROBID 解析、非本地全文检索和引文遍历工具。

[项目说明](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/README.md#L137-L210)将第 5 版及以后称为 PaperQA2，2025 年 12 月改用日历版本。可对照[发布版 v2026.08.12](https://github.com/Future-House/paper-qa/releases/tag/v2026.08.12)。下文审阅的是后续提交 [c692d0d，Apache-2.0](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/LICENSE)。

- **证据选择。** [工具入口](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/src/paperqa/agents/tools.py#L109-L314)串联检索、收集和作答。[片段检索](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/src/paperqa/docs.py#L464-L589)用最大边际相关性兼顾相关度与多样性，[默认取 10 段](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/src/paperqa/settings.py#L98-L119)，再做[上下文摘要与评分](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/src/paperqa/core.py#L178-L263)，累积正分且不重复的片段，针对当前问题按评分降序展示。相似度和相关分均不能判断结论方向或样本独立性。
- **解析与图表。** [默认入口](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/src/paperqa/settings.py#L170-L184)优先已安装的 PyMuPDF，否则用 PyPDF。[Docling](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/packages/paper-qa-docling/src/paperqa_docling/reader.py#L127-L232)可区分图、表与公式。[Nemotron](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/packages/paper-qa-nemotron/src/paperqa_nemotron/reader.py#L150-L193)支持按页回退，其 [API 默认地址](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/packages/paper-qa-nemotron/src/paperqa_nemotron/api.py#L468-L500)指向 NVIDIA。两者均属可选路径，非英语及公式解析需另测。解析器产出媒体时，[默认开启增强](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/src/paperqa/settings.py#L243-L251)，在[切块前](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/src/paperqa/readers.py#L485-L492)用本页及[前后各一页](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/src/paperqa/settings.py#L353-L360)正文生成[媒体描述](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/src/paperqa/settings.py#L1054-L1090)。描述可帮助找到图，图中符号、等值线与色标仍须回看原图。
- **引用身份。** [入库](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/src/paperqa/docs.py#L174-L295)可从内容哈希起步。缺少书目信息时，模型可据首段拟引文，失败可退到未知作者、文件名与当年年份。[默认元数据链](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/src/paperqa/clients/__init__.py#L25-L36)为 Crossref、Semantic Scholar 和期刊质量后处理，OpenAlex、Unpaywall、撤稿数据处理另选。[输出](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/src/paperqa/types.py#L478-L526)将上下文编号映射到文献名称和书目并清除未知编号。编号有效仍可能引错论文或过度解读段落，期刊评分也不能代替证据。

## 2. academic-research-mcp 的九类服务怎样被调用

[ad16c14 的包清单](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/pyproject.toml#L5-L26)标注 0.2.0、MIT。以下按该提交分析。[九类服务](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/README.md#L5-L17)中，ORCID 查人，[Unpaywall](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/unpaywall_client.py#L1-L9)查开放版本并要求联系邮箱，Google Scholar 要从[单源入口](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/server.py#L200-L208)等显式调用。[预印本接口](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/medrxiv_client.py#L21-L57)将 medRxiv 与 bioRxiv 算作一类，关键词经 Europe PMC 查询，默认只查 medRxiv。

**发现与查证分两步。** [`smart_search`](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/server.py#L93-L154)默认取 10 条、含预印本、精简返回。[精简记录](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/formatters.py#L19-L59)保留标题、缩短的作者、年份、被引次数、DOI 和可选摘要片段。[调度](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/orchestrator.py#L141-L201)依次尝试 OpenAlex、医学主题才加的 PubMed、Semantic Scholar、arXiv、medRxiv、Crossref，够数就停。`sources_queried` 仅列有返回的来源，不能用于统计已查空和失败。[年份](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/orchestrator.py#L391-L409)只传给其中三个接口，分别为 OpenAlex、Semantic Scholar 和 Crossref。

[`find_paper`](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/server.py#L159-L180)默认给详细结果。[常规 DOI 与 PMID](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/orchestrator.py#L240-L316)先查 OpenAlex，DOI 再尝试 Crossref，最后尝试 Semantic Scholar，并核对返回标识。全部明确 404 与网络失败分开处理。arXiv、预印本 DOI 和 Semantic Scholar 自有编号另走分支。[按题名匹配](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/orchestrator.py#L365-L387)中同 DOI 每多一个来源加 0.15 分，最佳候选达到 0.20 即可返回。多个索引可复制同一条错误元数据，题名命中只能作线索。

**去重、引文和筛选各有口径。** [普通搜索](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/orchestrator.py#L412-L442)按小写 DOI 去重，无 DOI 时比较小写标题前 80 个字符。[综述登记](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/review_manager.py#L272-L319)才按 DOI、缺 DOI 则 PMID、均无时对同样无标识者比规范化题名或相似度 ≥ 0.85。两种结果不能混算。[题名规范化](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/utils.py#L62-L64)只保留英文字母和数字，纯中文题名可能变空。[引文工具](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/server.py#L543-L596)通过 Semantic Scholar 找引用该文的后作和该文参考的前作，双向时标出单侧失败。[滚雪球检索](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/orchestrator.py#L582-L650)最多接收 50 个种子，但抓取异常可退成空列表，不能据此断言无人引用。引文边仅记录发现路径。

`smart_search` 要传 `review_id` 且结果非空才[登记](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/server.py#L141-L151)。[PRISMA 计数](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/review_manager.py#L605-L662)用原始总数减登记唯一数算重复，全部唯一记录算已筛。若召回 15 篇各异论文，仅返回 10 篇，空综述就可能显示移除了 5 条重复，且尚未评阅的 10 篇已筛。Cloudspire 应分别记录取回、去重、预算截断、实际筛查、无法获取全文、排除理由与纳入。

**缓存和限速。** [共享 SQLite](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/db.py#L37-L59)启用 WAL、5 秒忙等待及锁协调。[默认有效期](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/cache.py#L28-L31)为检索 24 小时、论文 7 天、作者 3 天，[引文边](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/semantic_scholar_client.py#L208-L255)按检索处理，[过期项读取时删除](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/cache.py#L79-L97)。[HTTP](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/http_client.py#L165-L238)对 429 和部分 5xx 最多重试三次，429 考虑 `Retry-After`。[arXiv](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/arxiv_client.py#L28-L38)本地间隔 3 秒，[Semantic Scholar](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/s2_pacing.py#L16-L54)另设 1.1 秒间隔，Windows 无 `fcntl` 时不能依赖同等跨进程互斥。[批量采集层](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/orchestrator.py#L69-L90)匿名并发 1，有密钥上限 10，默认间隔均为 1 秒。这些层叠约束不会因增大并发而消失。

## 3. mcp-research 的字段检索与 Zotero 写入边界

[ffd8ab6 的清单](https://github.com/francojc/mcp-research/blob/ffd8ab65b929e19e7f75a14523db745e68eed83a/pyproject.toml#L5-L17)标注 0.1.0。[该提交目录](https://github.com/francojc/mcp-research/tree/ffd8ab65b929e19e7f75a14523db745e68eed83a)和清单未见明确复用许可，建议只借鉴交互与数据设计。

[高级搜索](https://github.com/francojc/mcp-research/blob/ffd8ab65b929e19e7f75a14523db745e68eed83a/server.py#L482-L539)可填题名、作者、摘要、刊会、关键词、起止年，默认 arXiv 和 Semantic Scholar。[查询转换](https://github.com/francojc/mcp-research/blob/ffd8ab65b929e19e7f75a14523db745e68eed83a/advanced_search.py#L130-L174)对 arXiv 有题名、作者、摘要等限定，对 Semantic Scholar 主要给作者加前缀，二者均会略过否定项。[年份范围](https://github.com/francojc/mcp-research/blob/ffd8ab65b929e19e7f75a14523db745e68eed83a/advanced_search.py#L337-L376)仅在 Google Scholar 分支显式传入。[推荐工具](https://github.com/francojc/mcp-research/blob/ffd8ab65b929e19e7f75a14523db745e68eed83a/server.py#L584-L679)虽给出内容、引文和混合三种名目，实际将种子题名用 OR 组合，再搜候选、去重和排序，不能据返回的标签认定遍历了引文图。

[导出入口](https://github.com/francojc/mcp-research/blob/ffd8ab65b929e19e7f75a14523db745e68eed83a/server.py#L332-L371)逐一配对记录编号和来源，仅回查前两个默认源，跳过未找到的项，给 [BibTeX、RIS 或 CSL-JSON](https://github.com/francojc/mcp-research/blob/ffd8ab65b929e19e7f75a14523db745e68eed83a/export_utils.py#L143-L157)加说明文本。自动交换应单独返回文件内容和逐条失败记录。[普通去重](https://github.com/francojc/mcp-research/blob/ffd8ab65b929e19e7f75a14523db745e68eed83a/deduplication.py#L154-L183)先比 DOI 和 arXiv，一旦均未命中，题名、作者与刊会按 0.8、0.3、0.2 加权，[默认阈值 0.8](https://github.com/francojc/mcp-research/blob/ffd8ab65b929e19e7f75a14523db745e68eed83a/deduplication.py#L274-L301)，不同 DOI 的同题论文可能误合并。

[Zotero](https://github.com/francojc/mcp-research/blob/ffd8ab65b929e19e7f75a14523db745e68eed83a/zotero_client.py#L18-L63)按用户标识和密钥启用，可[列出及创建集合](https://github.com/francojc/mcp-research/blob/ffd8ab65b929e19e7f75a14523db745e68eed83a/server.py#L859-L943)，按[来源、刊会、类别和自定义值](https://github.com/francojc/mcp-research/blob/ffd8ab65b929e19e7f75a14523db745e68eed83a/zotero_client.py#L468-L494)打标签。三个细节值得用作反例。

1. [批量添加](https://github.com/francojc/mcp-research/blob/ffd8ab65b929e19e7f75a14523db745e68eed83a/server.py#L791-L821)会把输入编号作为检索词，候选可能超出用户选定范围。
2. [查重](https://github.com/francojc/mcp-research/blob/ffd8ab65b929e19e7f75a14523db745e68eed83a/zotero_client.py#L273-L330)按 DOI 或 arXiv 全字段搜索并取首条，可能只在备注中提及目标 DOI。题名回退仅比少量候选，异常也可能走到新建。
3. [已有项](https://github.com/francojc/mcp-research/blob/ffd8ab65b929e19e7f75a14523db745e68eed83a/zotero_client.py#L89-L126)加标签后立即返回，未确保进入目标集合。成功读到条目模板也不能证明有写权限。

## 4. Cloudspire 的落地顺序

**先复用现有路径。** [检索编排](../../src/server/services/research/researchDiscovery.ts#L65)已按授权对两个视角归并，最多展示五篇。[发现服务](../../src/server/services/research/library/discover.ts#L199)覆盖 Crossref、arXiv 与请求节流。[身份归并](../../src/server/services/research/library/discoveryIdentity.ts#L16)在截断前按 DOI 和 arXiv 版本族关联，剔除冲突。保留[本地 SQLite 目录](../../src/server/services/research/library/storage.ts#L104)、[PDF 与 OCR](../../src/server/services/research/library/pdf.ts#L87)、[书目导入导出](../../src/server/services/research/library/bibliography.ts#L199)和 [Zotero 文件解析](../../src/server/services/research/library/bibliographyFormats.ts#L159)。无需再建文献库、单设检索页或将整套外部 MCP 置于主链。

**P0　逐句核对来源。** 让 Agent 先按问题挑选候选与可能的反例，授权内回查标识与原文，匹配版本、作者、题名与出版记录。保留各字段出处，更正和撤稿单独标明。题名相似仅建议关联，查无记录、服务异常和身份冲突分别返回。无公共编号的本地手稿可按文件摘要值和页码引用，明确标注出版身份未核实。沿用[原文审计](../../src/tools/ResearchLibraryTool/audit.ts#L98)和[数值范围校验](../../src/tools/ResearchStudyTool/paperScope.ts#L356)，把支持、反驳、背景对应到原句与版本。若两篇研究复用同一再分析资料及同一时窗，分别列出方法，不能仅凭两条 DOI 宣称独立验证。未核到原文时，明确哪项主张仍缺证据。

**P1　按需深读。** 先取相关且来源多样的片段，单独检索反证。每段摘要保留原文定位，按问题、方法可比性与证据方向重排。若主张依赖图表，才在域内解析对应页及邻页，保存文件版本、页码、图号、分图、坐标框、表头、单位与图例。增强说明只进检索索引，交付前回读原件。分辨不清时退为待复核。不要将近地面与高空、逐小时与日累计、起报与有效时刻直接并列。

**P1　控制查询和缓存。** Agent 在域内从自然语言提取检索字段，按源标记已应用、本地补筛、无法确认。沿用授权、取消与本轮预算。`detail` 取 `summary`、`standard` 或 `full`，依次给标识与状态、方法及范围、按页展开的原文定位。三档保留错误和截断信息。气象范围统一保存区域与坐标系、UTC 起止、层次、时间分辨率和单位，另留原始表述。

仅为允许外查的公开关键词与编号增设可清理的 SQLite 缓存，按项目、授权域、提供方、规范字段和接口版本隔离。可用上述三档有效期作试验起点，展示获取时间，更正或撤稿核验另行刷新。并发同查只发一次，限流记重试时间，网络故障不缓存成空结果。读取缓存前重查权限。本地资料路径、私人主题、附件、图像与派生向量默认留在域内，禁止自动切换远程解析器。

**P2　有缺口再扩查或同步。** 围绕已核论文做有限的一跳双向追引，记录种子、方向和失败。Zotero 先生成逐项差异，只有明确授权写入时才按固定条目标识和集合键同步。依据 [Zotero 写入协议](https://www.zotero.org/support/dev/web_api/v3/write_requests)校验版本，冲突后重读，逐项回查集合、标签和标识。重复操作不得另建条目或覆盖用户笔记。

## 5. 可复算的验收设计

以下为建议门槛，尚未实测。选取未用于调参的公开气象论文，覆盖观测、数值模式与遥感，分别留出整篇论文及其所有版本。人工先标目标论文、原页、适用条件、相反证据和允许的未决结论，再固定快照、问题与预算。

| 检验 | 通过条件 |
| --- | --- |
| 同预算比较现有流程、加重排、再加图表回读 | 分别报告前五篇命中、正确页召回、反证召回、逐句可核引用数及分母、请求数和令牌数。只在目标项改善且误引不增加时启用新增步骤 |
| 互换真实 DOI 与标题，混入同名异文、预印本多版、只有摘要及反向色标的材料 | 负例中错误确证、错误合并、把摘要或图表说明当原文均为零。版本更新后旧定位不得继续支撑已改数值 |
| 冻结时钟，重放重复请求、429、单侧超时、取消、撤权与跨项目同查 | 检索、截断、筛选各项可对账。无越权缓存读取、私有内容外发或把失败记为空命中。写入模拟中版本冲突不得覆盖或重复创建 |
