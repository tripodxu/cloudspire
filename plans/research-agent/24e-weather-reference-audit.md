# 24e · 气象论文目录错链审计

[返回总览](24-research-ecosystem.md) · [对应的采纳建议](24d-weather-mcp-index.md) · [文献工具对照](24c-literature-mcp.md)

**17 个直接指向 arXiv 的链接中，4 个能打开却指向其他学科。** 这批样本足以暴露“标识符存在就能引用”的问题。下列结果来自人工比对公开页面。没有用这组题跑 Cloudspire，也没有据此推算其他目录的错引率。

## 范围与判定

使用 [目录快照第 51–87 行](https://github.com/xiangyu-mm/Cool-EarthScience-Foundation-Models/blob/0dbf4aef3ac7a0e1cc506e676a6720760647af15/README.md#L51-L87)，提交 `0dbf4aef3ac7`。只取大气与气候段中标为 Paper 的 19 个条目。先分开 17 个 arXiv 直链和 2 个其他域名，逐条查看原链接实际解析的题名，必要时对照摘要中的模型名。只判定文献身份。出版年份、模型指标和原清单对贡献的概括需要另查。

冲突时，沿 [Zhao 等综述 v2 的表 IV 和参考文献](https://arxiv.org/html/2605.12542v2) 回到作品题名与作者，再独立找原论文。保留原始错误入口，候选修订单列。下表方括号里的数字是该综述的参考文献号。

### 四个明确冲突

| 目录行和条目 | 原链接实际主题 | 核对后找到的作品 | 交叉证据 |
| --- | --- | --- | --- |
| [66 · WeatherGFM](https://github.com/xiangyu-mm/Cool-EarthScience-Foundation-Models/blob/0dbf4aef3ac7a0e1cc506e676a6720760647af15/README.md#L66) | [2404.14818 · 纤维化流形的单纯体积](https://arxiv.org/abs/2404.14818) | [2411.05420](https://arxiv.org/abs/2411.05420) | Zhao 等，综述 [93] 对应天气通用模型与上下文学习 |
| [83 · CLLMate](https://github.com/xiangyu-mm/Cool-EarthScience-Foundation-Models/blob/0dbf4aef3ac7a0e1cc506e676a6720760647af15/README.md#L83) | [2410.15579 · 流形上的有限元误差](https://arxiv.org/abs/2410.15579) | [2409.19058](https://arxiv.org/abs/2409.19058) | Li 等，综述 [122] 对应天气与气候事件多模态评测 |
| [84 · From News to Forecast](https://github.com/xiangyu-mm/Cool-EarthScience-Foundation-Models/blob/0dbf4aef3ac7a0e1cc506e676a6720760647af15/README.md#L84) | [2401.12560 · 光波的几何相位](https://arxiv.org/abs/2401.12560) | [2409.17515](https://arxiv.org/abs/2409.17515) | Wang 等，综述 [110] 对应新闻与时间序列预测 |
| [86 · Aquilon](https://github.com/xiangyu-mm/Cool-EarthScience-Foundation-Models/blob/0dbf4aef3ac7a0e1cc506e676a6720760647af15/README.md#L86) | [2410.22238 · Robin 拉普拉斯算子的谱渐近](https://arxiv.org/abs/2410.22238) | [OpenReview 原文](https://openreview.net/pdf?id=KVxOwEYAF4) | Varambally 等，综述 [124] 对应多模态天气模型 |

[From News to Forecast 的 NeurIPS 论文](https://proceedings.neurips.cc/paper_files/paper/2024/hash/6aef8bffb372096ee73d98da30119f89-Abstract.html) 讨论新闻和时间序列预测。即便订正文献标识符，单靠题名和摘要仍无法证明它能提高气象预报技巧。[Aquilon](https://openreview.net/pdf?id=KVxOwEYAF4) 可从研讨会论文核对，OpenReview 直达页有时要求浏览器验证。找不到可核实的 arXiv 号时保留作品原入口。

### 其余十三个 arXiv 直链

| 目录行 | 目录标签 | 直接核查 | 题名或摘要中的依据 |
| --- | --- | --- | --- |
| 57 | FourCastNet | [2202.11214](https://arxiv.org/abs/2202.11214) | 傅里叶神经算子与天气预报 |
| 58 | GraphCast | [2212.12794](https://arxiv.org/abs/2212.12794) | 图神经网络中期预报 |
| 59 | PanGu-Weather | [2211.02556](https://arxiv.org/abs/2211.02556) | 三维高分辨率全球预报 |
| 60 | FengWu | [2304.02948](https://arxiv.org/abs/2304.02948) | 全球中期预报 |
| 61 | FuXi | [2306.12873](https://arxiv.org/abs/2306.12873) | 级联式全球预报 |
| 62 | W-MAE | [2304.08754](https://arxiv.org/abs/2304.08754) | 掩码自编码器与多变量预报 |
| 63 | Aurora | [2405.13063](https://arxiv.org/abs/2405.13063) | 题名未出现简称，摘要明确介绍 Aurora |
| 64 | ClimaX | [2301.10343](https://arxiv.org/abs/2301.10343) | 面向天气和气候的基础模型 |
| 65 | Prithvi WxC | [2409.13598](https://arxiv.org/abs/2409.13598) | 天气气候基础模型 |
| 73 | ClimateBert | [2110.12010](https://arxiv.org/abs/2110.12010) | 气候文本预训练 |
| 75 | ClimateGPT | [2401.09646](https://arxiv.org/abs/2401.09646) | 跨学科气候研究综合 |
| 76 | ClimateLLM | [2502.11059](https://arxiv.org/abs/2502.11059) | 频率感知的天气预报 |
| 87 | ZEPHYRUS | [2510.04017](https://arxiv.org/abs/2510.04017) | 气象科研 Agent |

### 另外两个入口

- 第 74 行 [CliMedBERT 的 ResearchGate 记录](https://www.researchgate.net/publication/365942995_CliMedBERT_A_Pre-trained_Language_Model_for_Climate_and_Health-related_Text) 显示预印本 DOI，能对应到 [2212.00689](https://arxiv.org/abs/2212.00689)。
- 第 85 行 [RadarQA 的原论坛链接](https://openreview.net/forum?id=f7c16f2237) 本次无法直接核实。综述 [123] 和 [2508.12291](https://arxiv.org/abs/2508.12291) 能核对作品。原链接的状态保留为未验证，不能把访问失败当成文献错误。

## 作为公开回归材料时怎样使用

1. 冻结目录提交、作者提供的标识符和解析结果。产品只接收原始线索，修订列留在验收侧。日常测试用冻结元数据，单独安排获准的联网复核。
2. 同时考察误收和误拒。四个冲突均不能把原 ID 绑定给天气论文。其余十三个相符样本应能保留为候选，含题名未写模型简称的 Aurora。未核实的原入口保留未知。新找到的文献也要单独读正文才能支持具体论断。
3. 增加同名异作、预印本改题、正式版更正、取不到全文、仓库换维护者等未见样本。按作品和版本族划分开发集与留出集。将这四个编号、名称、错误学科或仓库写入产品分支会让验收失效。
4. 单独统计原链接冲突拦截、候选保留、找到可复查替代文献、正文支持及错误归因。拒收所有文献不能通过。公开样本已经参与设计，只能用于回归。
