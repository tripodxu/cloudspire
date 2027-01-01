# 25s · 图表题注能否在另一份论文里找到

**第 4 组唯一符合读取上限的论文中，7 个印刷题注均找到，没有多报，14 个文字位置可以重开。** 另一个文件超过 32 MiB。前三组用了 10 篇论文定位和修正问题，首次读取漏掉 11 个题注，多报 5 个。修正后在这 10 篇上重放，105 个题注均找到，没有多报。只有第 4 组使用了未再调参的最终版本。一个可读样本无法给出一般准确率。

## 量什么

在每批运行前固定版本、论文、读取上限和计数规则。用独立的 PyMuPDF 文字、字体与坐标提取核对印刷标题，结合版面复核。参照判读与 Cloudspire 提取相互隔离。没有请学科专家逐页标注。原件按 SHA-256 核对，页码从 PDF 第一页算起。

- 按文件、物理页、类别和编号逐项配对。续表另页有印刷题注再计一次。独立分图未单独印题注时不另计。没有标签的文章也保留，用来核查误报。
- 同一题注下的多个数据行只计一个定位。同页另一处正文引用即使编号相同也算多报。逐一消耗对应的参照项，不能把相同编号直接去重。
- 通过文献工具逐页取清单，再针对无确定列的表单独提问。核对返回的版本、文件、引文和页码能否在原文重新定位。此项不读图像、无模型调用。核对单元格、裁图与正文差异另见[两篇论文的原件复核](25r-published-tables.md)。

## 首次读取

| 批次与源码 | 材料和各自的题注数 | 页数 | 命中 / 应有 | 多报 | 发现 |
| --- | --- | ---: | ---: | ---: | --- |
| 1 · [cb41ec0a](https://github.com/tripodxu/cloudspire/tree/cb41ec0a5a4e5f175fafaf3c5d8176b097c39da3) | [climpred](https://joss.theoj.org/papers/10.21105/joss.02781) 0、[scores](https://joss.theoj.org/papers/10.21105/joss.06889) 1、[NHESS 2025](https://nhess.copernicus.org/articles/25/675/2025/) 3、[NHESS 2023](https://nhess.copernicus.org/articles/23/2857/2023/) 12 | 35 | 16/16 | 3 | 第四篇第 3、5、7 页的正文引图被多计 |
| 2 · [3033c3ca](https://github.com/tripodxu/cloudspire/tree/3033c3ca16c7f8c1cf531471d0cd9ed34f125460) | [ESMValTool](https://gmd.copernicus.org/articles/13/1179/2020/) 8、[AMT](https://amt.copernicus.org/articles/16/547/2023/) 22、[ESSD](https://essd.copernicus.org/articles/18/7455/2026/) 15 | 55 | 44/45 | 2 | 第一篇第 16 页右栏的表 4 被拆开。另两篇第 2 和 14 页分别多计图 2 和图 13 |
| 3 · [df065040](https://github.com/tripodxu/cloudspire/tree/df065040b7022ea9c3c0039c9b75644bdcfbbcdb) | [PLOS Climate](https://journals.plos.org/climate/article?id=10.1371/journal.pclm.0000497) 12、[PLOS ONE](https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0319477) 8、[WeatherBench 2](https://arxiv.org/abs/2308.15560) 24 | 80 | 34/44 | 0 | 第三篇第 35 至 44 页图 S1 至 S10 全部缺失 |
| 4 · [ec21975c](https://github.com/tripodxu/cloudspire/tree/ec21975c8c2a3206cc665e1ba6322534d3d02561) | [arXiv 2008.08626](https://arxiv.org/abs/2008.08626) 7 | 15 | 7/7 | 0 | 正文 6 个，附录第 12 页表 A1 一个。正文对表 A1 的引用没有重复计算 |

同批选入的 [GenCast](https://arxiv.org/abs/2312.15796) 响应头给出 40,918,354 字节，超过当次允许的 33,554,432 字节。没有读取全文，不把这篇记成零题注或成功。

## 修了什么，仍需核查什么

1. [题注识别](../../src/server/services/research/library/figures.ts)区分句中引述和印刷题注。[原图定位](../../src/server/services/research/library/figureImage.ts)继续查后续批次。同号有多个位置、索引不完整或已取消时，不能拿第一处当唯一裁图目标。
2. [PDF 行分析](../../src/server/services/research/library/pdfEngine.ts)用行长、间距与栏边界判断数字和标签能否合回同一行。合并保留原位置，不把正常换行的正文当作新题注。
3. [章节识别](../../src/server/services/research/library/pdfLayout.ts)遇到独立的附录或补充材料标题时退出参考文献段。附录里的测量和数据标识符不自动算作论文参考文献。[阅读器](../../desktop/src/components/research/library/PaperReader.tsx)的筛选、段落标签与对比视图均可显示这一节。旧文件需重新解析，旧引用需要按新版本重新核对。

在 `ec21975c` 重放前三组 170 页，重新打开 221 个不同文字位置，其中 210 个属于标签和题注，11 个是未确定列关系的节选。仍有 18 个题注对应的条目标为待核，第四组另有 2 个。**能回到原处不代表数值可以直接入表，更不代表已理解图中的物理关系。** 这次没有覆盖扫描件、手写标注或全部出版版式。

## 复算

本地交付目录的 `verification/caption-scores.json` 存放各组版本、文件官方地址、字节数、摘要、参照项和两次结果。出版物不随验证清单再分发。使用相同原件，以清单中的 `key` 命名 PDF。下例使用本机已按批次保留的原件。在其他机器上也可以把 11 个 PDF 放进同一目录，只传这一个目录。若出版方更新文件，脚本会因摘要不一致停下。

```powershell
Set-Location -LiteralPath 'E:\mimo\cloudspire'
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file artifacts/windows-1.05-0157ce0/verification/recheck-captions.ts artifacts/research25/published-check35 artifacts/research25/published-check36 artifacts/research25/published-check37 artifacts/research25/published-check38
```

此脚本检查当前源码的重放结果。打包源码 `0157ce08` 实际重放 11 份原件、235 个不同位置，与 `ec21975c` 封存的结果一致。首次运行时的 `design.json`、独立 `baseline.py`、`baseline.json` 和首次 `observations.json` 保留在各批目录，供复查首测与重放的区别。
