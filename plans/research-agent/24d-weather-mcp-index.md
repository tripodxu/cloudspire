# 24d · 气象工具的覆盖范围与模型目录的可信度

[调研总览](24-research-ecosystem.md) · [气象工作流与评测](24a-weather-workflows.md) · [逐条错链审计](24e-weather-reference-audit.md) · [文献工具](24c-literature-mcp.md)

建议先做两项小改动。把工具显示的行数与真正计算的样本数分开，把目录里的名称与原文的身份分开。两项都可以复用 v1.04 的研究计划与证据回执。本篇对外部源码和公开资料做静态核查，未安装 MCP、下载权重或调用气象服务。

## Weather MCP 的几个容易误读的细节

检查 [weather-mcp/weather-mcp 固定版本](https://github.com/weather-mcp/weather-mcp/blob/c22bfa58f5bcfc6b70b62be2fa9b477884094356/package.json#L1-L4)。仓库声明包名 `@dangahagan/weather-mcp`、版本 `1.152.2`，此处没有验证 npm 分发包与源码相同。[MIT 许可](https://github.com/weather-mcp/weather-mcp/blob/c22bfa58f5bcfc6b70b62be2fa9b477884094356/LICENSE)覆盖项目代码。提供数据的机构各有自己的使用条件。

| 核查点 | 从源码读到的行为 | Cloudspire 可取之处 |
| --- | --- | --- |
| 工具选择 | [清单和预设](https://github.com/weather-mcp/weather-mcp/blob/c22bfa58f5bcfc6b70b62be2fa9b477884094356/src/config/tools.ts#L26-L178)列 21 个工具，含位置管理与服务检查。默认 `basic` 只暴露 6 个，历史查询在 `standard` 才加入。[工具列表预算](https://github.com/weather-mcp/weather-mcp/blob/c22bfa58f5bcfc6b70b62be2fa9b477884094356/src/config/tools.ts#L487-L498)按字节分别限制精简、完整清单 | 按计划阶段暴露能力，分别计量工具描述、结果和实际模型 token。工具清单里的字节上限不能当作 token 数 |
| 位置 | [解析器](https://github.com/weather-mcp/weather-mcp/blob/c22bfa58f5bcfc6b70b62be2fa9b477884094356/src/utils/locationResolver.ts#L511-L595)优先用显式坐标，损坏的坐标直接报错。随后查已存别名、城市名，最后才可能用默认位置。地名查询取首个结果，再附可能的同名地点 | 接受自然语言，保留查询名、候选、解析依据和最终几何范围。可用项目站表消歧。多个候选都会改变结论时，继续做与位置无关的工作，停止点位断言 |
| 结果粒度 | [工具定义](https://github.com/weather-mcp/weather-mcp/blob/c22bfa58f5bcfc6b70b62be2fa9b477884094356/src/server/weatherServer.ts#L613-L819)复用 `summary / standard / full`。预报、预警、影像、河流、野火和闪电使用分级输出。综合天气摘要也接受参数，默认值为 `summary`。[逐小时预报](https://github.com/weather-mcp/weather-mcp/blob/c22bfa58f5bcfc6b70b62be2fa9b477884094356/src/handlers/forecastHandler.ts#L332-L348)依次最多显示 24、48、请求天数乘 24 行，仍受上游实际可用范围限制 | 摘要要标注显示范围，计算使用已核对的原始样本。只有必要时才按证据位置读更多内容 |
| 历史资料 | [历史查询](https://github.com/weather-mcp/weather-mcp/blob/c22bfa58f5bcfc6b70b62be2fa9b477884094356/src/server/weatherServer.ts#L751-L777)用日期和 `limit`。日期跨度至多 366 天，逐小时等明细默认上限 168 行，参数最大 744，部分美国记录限制更严。日摘要另计 | 不能根据请求日期推断已经读全。返回截断、分页、缺测与质量剔除应分别计算 |
| 覆盖 | [工具和覆盖说明](https://github.com/weather-mcp/weather-mcp/blob/c22bfa58f5bcfc6b70b62be2fa9b477884094356/README.md#L69-L103)列出全球预报、短临降水、预警、雷电、河流、野火、海洋和空气质量。短临和官方预警有地域限制，[可选密钥](https://github.com/weather-mcp/weather-mcp/blob/c22bfa58f5bcfc6b70b62be2fa9b477884094356/README.md#L243-L254)能扩充部分服务 | 保存实际提供者、位置和可用时段。未覆盖、限流、超时、有效空集、测得零值分开返回。实时雷电接口不能证明长期探测效率恒定 |

### 四个相似的问题会选到不同的产品

- “下周的天气怎样”可查[预报接口](https://open-meteo.com/en/docs)。默认 7 天，按参数最多 16 天，具体模式的预报范围仍可能缩短。
- “过去几十年的气候态怎样”要固定[再分析产品](https://open-meteo.com/en/docs/historical-weather-api)。ERA5 可追溯到 1940 年，ERA5-Land 从 1950 年起。跨年使用自动混合的资料可能引入来源变化。格点再分析与站点观测要分开记录。
- “某次起报后 48 小时的预报准不准”需要[单次起报](https://open-meteo.com/en/docs/single-runs-api)，跨日比较相同时效可考虑[固定提前量](https://open-meteo.com/en/docs/previous-runs-api)。[历史预报连续序列](https://open-meteo.com/en/docs/historical-forecast-api)拼接多次起报的前几小时，会改变检验对象。
- “当时能否据此预警”还要证明输入在当时已发布。起报、有效、首次可获得和本次抓取是四个时刻。缺少可用时刻时，保留事后评估，不能给出实时可用性承诺。

这些是上游产品语义。不能据此推断 MCP 已实现所有端点。[Open-Meteo 免费接口条款](https://open-meteo.com/en/terms)限定用途、频率和署名。Cloudspire 的本地检验不应隐式触发公开地理编码，特别是私有站点或自定义区域。

### 一份小而完整的返回应当能回答四个问题

| 问题 | 拟返回的信息 | 既有入口 |
| --- | --- | --- |
| 实际查了哪里 | 输入地点、站号或网格坐标、坐标系、匹配方法、空间误差、站点迁移和适用时段 | [选样及源行](../../src/tools/ResearchStudyTool/seriesSelection.ts) |
| 用的是哪一批数据 | 上游产品、模式与版本、运行时次、有效时段、时区、变量和单位、层次、成员、质量标记、原文件版本 | [时次与重复键](../../src/tools/ResearchStudyTool/measurementKeys.ts) |
| 覆盖是否足够 | 预期样本、已取得、唯一、通过质控、参与计算、实际展示各有多少，未取完或无法计算的原因 | [序列计算](../../src/tools/ResearchStudyTool/series.ts)、[预报事件](../../src/tools/ResearchStudyTool/weather.ts) |
| 怎么复查 | 产物版本和摘要、可重定位的源行或网格范围、缺页、下页位置、决定结论的少数样本 | [既有分页回读](../../src/services/research/context/toolOutput.ts)、[研究计划](../../desktop/src/pages/research/assistant/ResearchPlan.tsx) |

**验收反例**。设计一段跨三天的小时序列，把峰值放在第 49 个时次。三档展示应得到相同的峰值、时刻和原始位置。如果上游本身只给 48 行，三档都要承认覆盖不足。另测跨时区日期、夏令时、累积量重置、同名站点和因限流中断翻页。不能把增加显示行数当作补齐数据。

## 目录可以指导探索，进入报告要回到原文

[地球科学模型目录](https://github.com/xiangyu-mm/Cool-EarthScience-Foundation-Models/blob/0dbf4aef3ac7a0e1cc506e676a6720760647af15/README.md#L14-L33)用领域和模态组织线索，[综述 v2](https://arxiv.org/html/2605.12542v2)补充感知、推理和发现的任务差异。对气象项目，优先按实际问题分流。格点场预测查预报模型和基准，雷达图像问答查图像质量与地面参照，事实综合查论文段落，执行任务查可运行的代码和数据接口。跨海气或冰冻圈问题可以沿相邻领域补检。避免把所有模型作为一张排行榜。

本次[逐条核对](24e-weather-reference-audit.md)发现，目录大气与气候栏 17 个 arXiv 直链有 4 个明确错配。综述中的参考文献反而能追到对应论文。目录[使用说明](https://github.com/xiangyu-mm/Cool-EarthScience-Foundation-Models/blob/0dbf4aef3ac7a0e1cc506e676a6720760647af15/README.md#L250-L269)中的克隆地址含占位符，本次按该提交请求根目录的 `references.bib` 与 `LICENSE` 均返回 404。不能依赖该路径批量导入，也没有依据随安装包分发目录内容。

Cloudspire 已在 [discoveryIdentity.ts](../../src/server/services/research/library/discoveryIdentity.ts) 处理跨源标识符关系和题名冲突，在 [libraryPublications.ts](../../src/tools/ResearchStudyTool/libraryPublications.ts) 核对已读版本及正文位置。还应补一项检查。只有一条目录记录时，也要拿目录声称的作品与标识符解析出的题名、作者或摘要交叉比对。名称可能只是缩写，不能仅用字符串相等拒绝。冲突保留原条目，另寻可核验版本。修正论文身份后，再查原文对具体断言的支持范围。

### 从核实过的目录条目再往前查一步

最相关的新增线索是 [Zephyrus v2 §3–4](https://arxiv.org/html/2510.04017v2)。作者把天气资料、地理查询、预报、气候态和模拟放在统一计算环境里，比较生成完整程序与逐步执行回看的路径。两者都有纠错机会。其评测先抽取结构化答案、校验格式，再按数值、时间、布尔、空间和描述分别计分。

[论文表 12](https://arxiv.org/html/2510.04017v2)中，GPT-5.2 的逐步反思方案有效输出率 98.9%，正确率 58.9%，直接方案正确率 57.7%。Gemini 2.5 Flash 的两种正确率分别为 52.5% 和 56.0%。这是论文内的结果，不能直接套用到 Cloudspire。更适合迁移的做法是将“有回答”“算对”“定位正确”“证据支持”分开评估，并通过同预算配对试验决定何时值得增加一次复核。默认遇到关键证据冲突或可修复的缺口时才展开，已获得充分证据就停止。
