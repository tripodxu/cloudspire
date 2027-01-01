# 25i · 按图号、分图与表格单元格复核文献

科研问题涉及图表时，Agent 可以在已授权的项目文献里跨篇寻找图注、正文说明与印刷表格。原始问题和正常的文献授权流程保持不变。用户不需要手填查询参数，也无需打开新的开关。

例如，可以对已选论文说“对照各篇文章的关键图表，列出哪些结论得到数值支持、哪些只见到图注。核对分图、单位、时段与反例，逐项给出原文位置”。若只有文献题录，需先获得原文，Agent 应当明确缺口。这个例句不预设任何研究结果。

## 从 PaperQA 源码得到的约束

[论文](https://arxiv.org/abs/2409.13740)研究科学知识检索、综合与矛盾识别。以下实现细节来自独立核对的 [PaperQA 固定快照](https://github.com/Future-House/paper-qa/tree/c692d0dfeac4a0296599f7fe21a253a58b7ac12a)，不据此推断论文实验使用同一版多模态实现。

| 上游实际行为 | Cloudspire 的取舍 |
| --- | --- |
| [readers.py 在分块前增强媒体](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/src/paperqa/readers.py#L482-L492)，[默认邻接半径为一页](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/src/paperqa/settings.py#L353-L360)，[增强阶段收集邻页正文](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/src/paperqa/settings.py#L1054-L1091) | 以 PDF 原有页段为界，在当前页及前后各一页查找明确指向同一图号和分图的正文。邻近位置和相同关键词单独出现时，均不足以证明对应关系。 |
| [Docling 保存页码、框和描述来源](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/packages/paper-qa-docling/src/paperqa_docling/reader.py#L145-L213)，把生成描述与可引用文本分开，[跨页表格存在限制](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/packages/paper-qa-docling/src/paperqa_docling/reader.py#L215-L224) | 保留每个字段对应的印刷原文和位置。坐标来自文字运行框，可能覆盖一个词组，不能视作图像裁切框。表格按页拆开，跨页表头不自动沿用。 |
| [Nemotron 的回退入口按页调用备用解析器](https://github.com/Future-House/paper-qa/blob/c692d0dfeac4a0296599f7fe21a253a58b7ac12a/packages/paper-qa-nemotron/src/paperqa_nemotron/reader.py#L214-L235) | 复用已导入的文本索引与原件指纹。识别不完整的页面保留定位，停止组装数值。未引入外部视觉服务、额外依赖、后台任务或新的持久化格式。 |

## 代理会如何取证

1. [文献工具](../../src/tools/ResearchLibraryTool/ResearchLibraryTool.ts)先用 `catalog` 确定可读版本。只有当前授权会话中的 `sourceIds` 可用。[内置技能](../../src/tools/ResearchLibraryTool/skill.ts)会在结论依赖图表时引导 Agent 使用只读的 `figures` 操作。
2. [检索服务](../../src/server/services/research/library/figures.ts)每次处理至多四个附件。可省略 `queries` 浏览全部，或传一至四个词组、图号、分图号。每个结果保留 `workId` 和源文件修订号。先轮流返回不同作品，再补同一篇的其他行。不同版本仍分开定位。即使这一页为空，只要有 `nextCursor` 就用相同查询与有序来源继续。
3. 只有能对应到同一附件、同一图号和分图且没有重复目标的明确指代才进入 `mentions`。同段提到多图、图号范围或重复图号时不强行配对。连续标明的分图可单独返回 `panelText`，仍保留整段图注供核对反向图例。预览过长时，额外的 `continuations` 指向后文命中词。用 `read` 继续检查上下文。
4. [表格读取](../../src/server/services/research/library/figureTables.ts)同时支持默认解析的独立文本段和布局解析的制表符行。按同页坐标、列对齐、行间距、列数和数字行联合核查。每条记录对应一个印刷行，按列给出 `heading`、`value` 以及能从该列标题或数值直接定位的 `unit`。第一列也保留，避免读错行。所有符号、负号和数量级维持原样。
5. 对准备引用的图号、图注、正文、表头、行标、取值和单位逐项调用 `resolve`。每个 `ref` 绑定授权范围、附件、修订号、段落、原文字符区间和摘要校验值。用 `audit` 复核所引证据。撤销授权、更换附件、内容变化或不能重新读出原件时，停止沿用旧引文。

## 如何读文字检索结果

| 字段 | 允许据此陈述的内容 |
| --- | --- |
| `evidence = caption-only` | 可引用图注或明确提及它的段落。不能凭文字反推出色标、曲线位置、等值线或未写出的读数。 |
| `evidence = printed-row` | 在回读表头、行名和值之后，可说明该页印刷的内容。跨论文比较前还要核对统计口径、基线、时段、空间尺度与单位。 |
| `unitStatus = unstated` 或 `ambiguous` | 没有可靠的直接单位，或出现冲突。保留原字串，暂停换算和带量纲比较。部分单位表达式会保守地留待人工复核。 |
| `evidence = review` | 检查 `reason`。OCR、缺页、重复标签、模糊布局、截断等情况需要回看原页。多层表头、行列错位、跨页续表、超过八列等情况不自动拼接。 |
| `reviewLines` | 明确查某个表号且该版本表号唯一时，提供表号附近的部分印刷原文。只适用于 `uncertain-layout`。展开后逐段回到原页。不能用行序推断列关系、缺值、单位或正文差异。 |
| `reason = text-value-difference` | 该行标记为 `review`。从 `textComparison` 读正文中的条件和值，再与印刷行逐项核对。差异本身不确定原因。[用真实降雨论文回查四处原文](25r-published-tables.md) |
| `coverage` 与 `incomplete` | 区分题录、原件不可用、页面不完整和可读文本。失败页返回总数及前十六个页码。未检出不能证明论文中没有该图表。 |
| `imageRead = false`、`rawDataRead = false` | 本操作仅核查文字与版面。结论需查看图像或原始数据时，要另取对应证据。 |

文字检索在文献库内完成，不新增上传请求。已授权对话依旧按原有模型权限分享返回的文字片段。

## 用户对图例、色标或读数提出疑问时

例如“请核对原图里的色标方向，区分图上的读数和作者提供的数据。看不清就停在原页位置”。普通总结、检索或表格对照不会主动申请图像权限。

1. Agent 先从 `figures` 取得准确的 `label.ref`，再请求 `inspectFigure`。[本地定位](../../src/server/services/research/library/figureImage.ts)重新核对授权附件、文件指纹、修订号、原文字段、PDF 复制权限及物理页。只接受能唯一对应到图注上方的内嵌位图。模型不能自选文件、页码、坐标、授权标记或整页截图。
2. [图像授权](../../src/tools/ResearchLibraryTool/figureAccess.ts)核对本轮直接用户请求与图号。在已选账号的静态能力声明明确支持图像，或当前会话中同一模型已完成一次含用户图片的对话时，才允许发起单次确认。不会用论文图像试探模型。只支持文字、能力未知、绕过权限、自动批准、后台、拒绝、批准内容被改写、模型切换或授权失效时，不发送图片。
3. 批准窗口显示目标模型、印刷图号、页码、坐标、尺寸和记录保留范围。展开原始请求可核对来源 ID 和修订号。用户只能批准本次区域或拒绝，[服务端](../../src/server/services/conversationService.ts)也会拒绝持久化授权、自动批准、改写请求或重放过期批准。定位与渲染各有 30 秒网络预算，阅读弹窗不消耗渲染预算。批准后，当前模型才会收到可见版面的局部 PNG。图像会保留在对话记录中，也可能随对话历史再次传给模型。涉及私有材料时需使用符合本地数据边界的模型环境。
4. [PDF.js 页面渲染](../../src/server/services/research/library/pdfEngine.ts)使用开发依赖目录或桌面应用 `app.asar.unpacked/node_modules` 内的 `@napi-rs/canvas` 1.0.9 及匹配平台的原生模块。裁片在内存中渲染，像素边界向内取整，不提取可能被遮盖的原始位图。PNG 超出工具预算时仅降低同一区域的分辨率，仍超限则保留本地定位。
5. 缺少可信渲染器、多图并列、跨分图范围、仅有矢量图、旋转、裁切、注释遮挡或缺页均可能无法可靠定位。收到 `local-only` 时按页码和可用区域在本地查看。只有实际收到图片块才可描述可见内容，`region-prepared` 单独出现不能证明模型已看见图片。无法辨清图例、单位、坐标刻度时保留分歧。图上估读不能替代原始数据，也不能据此虚构精确数值。

## 离线复核

在仓库根目录使用 Windows Bun 1.5.0。以下命令均使用临时用户目录。模拟文档只用于回归，不作为科研案例或演示结论。

```powershell
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file test --max-concurrency=1 --timeout=20000 ./src/tools/ResearchLibraryTool/ResearchLibraryTool.test.ts ./src/server/services/research/library/library.test.ts ./src/server/services/research/library/lifecycle.test.ts -t "figures |inspectFigure|only host inputs|a figure permission"
bun --no-env-file scripts/quality-gate/research/run.ts exec --desktop node ./node_modules/vitest/vitest.mjs run --maxWorkers=1 --no-file-parallelism src/components/chat/PermissionDialog.test.tsx src/components/chat/MobileApprovalDock.test.tsx
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file scripts/quality-gate/mock-llm/index.ts --only mock-paper-library
```

- 第一项检查边缘像素、页眉页脚隔离、图内颜色反转、图号漂移、渲染器覆盖、模型拒收图片、阅读弹窗期间网络预算到期、取消、换源、撤权和过期批准。
- 第二项在模拟 DOM 中点击真实桌面权限组件，核对发送给 WebSocket 的单次批准消息及“本次会话允许”选项已隐藏。
- 第三项由[离线场景](../../scripts/quality-gate/mock-llm/paperLibrary.ts)驱动真实本地服务、SDK 和 CLI，使用同样的 WebSocket 消息先拒绝、再批准同一图像区域。检查模拟模型收到一张 640 × 320 PNG，左右像素分别为红色和蓝色。下一轮等到弹窗请求再撤销文献授权，迟到的批准不能触发新模型请求。该测试没有调用真实视觉模型，不能据此推断科研判读精度。
