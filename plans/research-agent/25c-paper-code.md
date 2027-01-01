# 25c · 检索命中的那一版，才是 Agent 能引用的那一版

对应[文献工作流调研](24c-literature-mcp.md)。本轮追到三个固定提交的调用方、异常分支及测试。第三方结论来自静态阅读。Cloudspire 的修复用隔离夹具实测，未接入外部服务。

## 1. PaperQA · c692d0d

[元数据入口](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/src/paperqa/clients/__init__.py#L156-L213)在每个阶段并行查提供方，汇总后运行后处理器，请求字段齐全即停止。[查无记录、连接异常与超时](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/src/paperqa/clients/client_models.py#L111-L143)均可返回空值。字段齐全只说明可以停止补齐，无法证明来源相互吻合。[可选撤稿处理器](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/src/paperqa/clients/retractions.py#L20-L82)默认不会按天淘汰本地 CSV，使用时还要记录数据更新时间。

[Crossref](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/src/paperqa/clients/crossref.py#L277-L348)按题名只取首项再比相似度，按 DOI 则核对返回标识。[比较函数](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/src/paperqa/utils.py#L105-L114)计算空白分词后两个词集的交并比。连续中文的一处断行就可能让交集变空，同一批词换序却仍可满分。

[Semantic Scholar](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/src/paperqa/clients/semantic_scholar.py#L235-L294)无作者时要求满分，有作者时还用作者匹配和题名下限。多条返回时，它用相似度最高项核查，随后把整包交给[解析器](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/src/paperqa/clients/semantic_scholar.py#L158-L173)，后者对嵌套结果取首项并优先用 arXiv 构造 DOI。若最佳项排第二，核查和采用的可能是两篇论文。[边界测试](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/tests/test_clients.py#L386-L404)覆盖空数组和缺题名，未在这组用例中验证这种顺序差异。Cloudspire 因此用整条记录评分和交付，禁止跨版本补拼标识或摘要。

## 2. academic-research-mcp · ad16c14

[题名打分](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/utils.py#L33-L64)把词命中与序列相似度按 65% 和 35% 相加。但第一步仅保留英文字母和数字，纯中文即使完全相同也会提前得到零分。[已有相似度测试](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/tests/test_utils_and_orchestrator.py#L23-L62)覆盖英文局部匹配、通用词和大小写。Cloudspire 保留中文字序、正负号和数字，仅在同一标识内处理汉字间排版空隙。

[普通缓存装饰器](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/cache.py#L245-L265)跳过显式错误，但 [smart_search](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/orchestrator.py#L132-L203)另用聚合缓存。某个上游异常会被跳过，所有上游都失败也可能产生可缓存的空结果。相比之下，[引文缓存](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/semantic_scholar_client.py#L259-L271)用方向、论文标识和条数区分请求，[并发采集](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/orchestrator.py#L603-L653)按事件循环共享进行中的请求，等待者取消不连带取消其他人。[测试](https://github.com/alisoroushmd/academic-research-mcp/blob/ad16c146557c4cab9e5c6347a95f2c960ed81b08/tests/test_snowball.py#L317-L350)明确五次相同种子只调用一次，同时原始计数仍为五。请求次数、命中条数、独立研究数需要分别保留。

## 3. mcp-research · ffd8ab6

[arXiv 按编号查询](https://github.com/francojc/mcp-research/blob/ffd8ab65b929e19e7f75a14523db745e68eed83a/arxiv_client.py#L197-L216)取首条并以请求编号缓存 48 小时，未在该处重核返回版本。[成功用例](https://github.com/francojc/mcp-research/blob/ffd8ab65b929e19e7f75a14523db745e68eed83a/tests/test_arxiv_client.py#L186-L213)只给编号吻合的响应。更容易遗漏的是[磁盘查询键](https://github.com/francojc/mcp-research/blob/ffd8ab65b929e19e7f75a14523db745e68eed83a/arxiv_client.py#L119-L138)含查询、分页和排序，实际[并发调用](https://github.com/francojc/mcp-research/blob/ffd8ab65b929e19e7f75a14523db745e68eed83a/arxiv_client.py#L172-L188)却只传固定端点。若两个不同查询同时冷启动，[请求管理器](https://github.com/francojc/mcp-research/blob/ffd8ab65b929e19e7f75a14523db745e68eed83a/request_manager.py#L106-L161)可能视为同一请求，后者持锁等待，前者又须拿到该锁才能交付。仅验证[磁盘键唯一](https://github.com/francojc/mcp-research/blob/ffd8ab65b929e19e7f75a14523db745e68eed83a/tests/test_cache_manager.py#L239-L244)覆盖不到这条路径。

[前向引文](https://github.com/francojc/mcp-research/blob/ffd8ab65b929e19e7f75a14523db745e68eed83a/semantic_scholar_client.py#L235-L305)遇异常返回空数组，[上层](https://github.com/francojc/mcp-research/blob/ffd8ab65b929e19e7f75a14523db745e68eed83a/server.py#L304-L312)把它解释成未找到后续论文。[现有空结果测试](https://github.com/francojc/mcp-research/blob/ffd8ab65b929e19e7f75a14523db745e68eed83a/tests/test_mcp_tools.py#L132-L148)没有区分这两种原因。Cloudspire 保留单轮授权、超时和失败状态。本次没有新增持久查询缓存或跨会话共享。

## 4. 已修复的路径与验证

| 隔离输入和改前表现 | 现在的处理 |
| --- | --- |
| 只有一版摘要补足主题，另一版有 DOI。原来会漏掉整组 | [逐版评分](../../src/server/services/research/library/discover.ts#L202)后取一条真实记录，双标识仅用于同分选择。反转顺序仍返回相同的相关版本 |
| 同一 DOI 因中文换行被判冲突，或预印本改题后整组消失 | [题名核对](../../src/server/services/research/library/discoveryIdentity.ts#L16)允许纯 arXiv、全部明确版次且不带 DOI 的稿件分版改题。同版异题、未指明版本的异题和期刊关联冲突仍保守排除 |
| 单篇查询中 DOI 与解析网址矛盾，或预印本编号与自指 DOI 版次不同 | [发现与补全共用校验](../../src/server/services/research/library/enrichment.ts#L34)。冲突行不进入候选，单条矛盾返回 `invalid`，兼容大小写、百分号编码和同族无版本 DOI |
| 一个来源全是矛盾记录，另一来源查空。原来报告零命中 | [区分无法判读与正常空结果](../../src/server/services/research/library/discover.test.ts#L299)。全是无效记录时返回 `unavailable`，仅有排除类型时仍为空，有合法记录时保留可用项 |
| 旧书目指向冲突版次、两个不同出版 DOI，或远端摘要所附题名不符。此前即使报冲突也写入摘要 | [保留完整备选记录](../../src/server/services/research/library/edits.ts#L176-L211)，主记录和字段来源保持原样。缺题、主标题省略副标题、预印本与正式出版编号并存仍能补齐。仅缺普通书目字段且不带摘要时沿用原有字段级合并 |

[逐句量值校验](../../src/tools/ResearchStudyTool/paperScope.ts)将数字与原文作者、范围和物理单位一起核对。风速可用 kt、kn、knots 或带风速语境的“节”。华氏、摄氏的温差和绝对读数分开处理。压强和变化率、单位面积累计量和通量、百分比和百分点均不能互换。保留大小写，区分 MJ 和 mJ。可以按十进制前缀直接比较的量先统一前缀，不能据此推定水当量、改变时间分母或认定因果。[量值回归](../../src/tools/ResearchStudyTool/paperScope.test.ts)覆盖错引、同值异义和明确的同量纲写法。

[分母和时标测试](../../src/tools/ResearchStudyTool/paperScope.test.ts)还核对从审阅到最终输出的同一条量值。原文只写累计 10 mm，不能支持“每小时 10 毫米”或“每年 10 mm”。趋势可以按中文“每年上升”、斜线、`per` 和逆次方比对，月、年、十年分别保留。没有依据时不把自然月当成固定天数。不认识的分母或范围两端的分母不一致时要求复核，不能将读数降格成普通解释后原样发出。该检查适用于可识别、可绑定的陈述，不能代替同行复核。

[发现回归](../../src/server/services/research/library/discover.test.ts#L99)、[单条查询回归](../../src/server/services/research/library/enrichment.test.ts#L76)和[书目写入回归](../../src/server/services/research/library/library.test.ts#L1362-L1397)共新增七项。先复现六项失败，又用旧书目补出一处冲突漏判，最后复现并修复全部冲突被误报为空结果。修复后连同书目交换、双视角检索共五个文件，Bun 1.5.0 单并发通过 125 项、1,086 条断言。可在仓库根目录复查。

```powershell
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file test --max-concurrency=1 ./src/server/services/research/library/discover.test.ts ./src/server/services/research/library/enrichment.test.ts ./src/server/services/research/library/library.test.ts ./src/server/services/research/library/bibliography.test.ts ./src/server/services/research/researchDiscovery.test.ts
```

本轮只证明候选及补全记录的对应关系。摘要仍是检索线索，原文能否支持结论须另行复核。未改库格式、前端接口或联网授权。
