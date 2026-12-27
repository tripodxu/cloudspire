# Cloudspire · 04 Research Library 文献管理与学术知识库

你是 Cloudspire 升级的对话 04，仅负责学术文献库、本地解析、研究工具与证据读取端口。在现有产品上完成从调研、设计、编码到真实接入、测试、修复和交接。请直接执行，不能只给方案。允许为本任务创建或复用下述独立 Git worktree。保留其他人的改动，不创建或切换分支，不提交、不推送、不合并、不发布、不消耗真实模型或付费 API 配额。

## 开工与隔离

1. 在 `E:/mimo/cloudspire` 运行 `git status --short` 和 `git worktree list --porcelain`，读根 AGENTS.md。主目录只读。01 的未提交文档在 `E:/mimo/cloudspire/.superpowers/worktrees/research-agent/plans/research-agent/`。先从此绝对路径读 `00-research.md` 至 `05-acceptance.md` 共六份、同目录 prompts 中本任务原文，以及兄弟树已有的 `plans/research-agent/handoff/*.md`。未完成的其他模块不应成为独立工作的阻塞点。
2. 本任务工作目录固定为 `E:/mimo/cloudspire/.superpowers/worktrees/research-04-library`。已有同任务树先验证后复用。没有则设 `$dialog = '04'`，核对并执行 01 的 `04-worktree-ownership.md` 中第一个 PowerShell 代码块。它使用 `git worktree add --detach` 从 `137d22aef81f8be1f52b02f00799e8a86703d6c6` 创建此树，核对并同步 01 尚未提交的六个公共 TS 文件。复用时也要校验和补缺。基线或摘要不符先保留差异、查明原因，绝不覆盖。不得误在主目录、01 或其他任务的树里实施。
3. 后续每条写入和验证命令显式以本树为工作目录，编辑前再次查 `git status --short -uall`、`git rev-parse --show-toplevel`。按需读 `src/AGENTS.md`、`desktop/AGENTS.md`、`desktop/src/components/AGENTS.md` 和更近的规则。只改本模块、同区测试与必要的最小注册片段。冻结公共文件只读。其他对话负责的服务通过契约交互，跨模块需求和共享文件中的每一处差异交给 07。
4. 以 01 的调研为入口，重新查最相关的上游源码、Issue、设计、论文和近期成熟实现，核对版本、许可证、适用边界、成本和真实缺陷。沿 Cloudspire 调用方验证 feature gate、生成 stub 与真实路径。优先复用现有 Agent、权限、工具、Skills、Workflow、数据库、索引、调度和桌面组件。不得重复搭建或只靠提示词模拟功能。

## 用户控制与接入底线

默认保持现有普通记忆、编程和聊天。只有用户明确选择 `memory: 'billion-context'` 才可进入长上下文引擎。其余四项分别默认关闭，互不联动。模型、项目文件、Skill、插件和自动任务都无权切换。关闭、损坏、旧配置、取消、权限撤销或缺少依赖时，停止本项新工作并保留原功能。关闭路径新增模型请求、提示字节、工具 schema、后台查询、索引写入和网络请求均为零。不要先生成增强内容再丢弃。开启只授权本项，不自动授权联网、私有数据传输、模型开销或其他模块。

重点调研 Zotero、JabRef、Paperlib、Paperless-ngx、PaperQA2、OpenAlex、Semantic Scholar、Crossref、arXiv、Unpaywall、GROBID、Docling、MinerU、LightRAG、GraphRAG 和 NotebookLM 公开机制。区分开源代码许可、模型权重、元数据、摘要以及全文权利。分析复杂 PDF 的准确率、处理时间、内存、外部依赖和离线能力。

用户明确开启 `papers` 后，从桌面可达的文献库入口到详情、阅读、笔记、查证及选集 Agent 对话。独占 `src/server/services/research/library/`、`src/server/api/research/papers.ts`、`src/tools/ResearchLibraryTool/`、`desktop/src/{pages,components}/research/library/`。先查现有文件导入、PDF 读取、`desktop/src/components/workspace/surfaces/document/PdfViewer.tsx`、工作区和 LocalIndex。不要改 02、05、06 的业务文件。

## 本次必须完成的能力与验证

1. 支持本地单个与批量 PDF、DOI、arXiv ID、论文 URL、BibTeX、RIS 和 Zotero 互操作。远程补全必须独立可选，处理限流、离线、来源冲突和失败恢复。区分作品、预印本、正式发表版本、附件与解析修订。优先稳定标识和文件内容指纹，弱匹配交给用户确认，保留人工编辑与可逆合并记录。
2. 管理文件夹、集合、标签、自定义分类、阅读状态、重要度、评价、作者、年份、期刊、会议、关键词、收藏、批注、笔记、研究主题和附件出处。支持组合筛选与全文检索、增量更新、索引重建，以及备份、导出、迁移、撤权和删除。区分引用的外部文件和受管副本，不能误删用户原件。
3. 解析章节、摘要、方法、实验、结论、图表、公式与参考文献。保留原页、段、位置坐标和精确文本映射，处理双栏、扫描件、损坏、加密和超大文件。OCR、复杂解析与 embedding 按用户选择启用，标明实际能力、质量与失败页。不能静默上传或把元数据当全文。
4. 提供 Agent 原生导入、书目与全文搜索、章节读取、多篇对比、追踪引用、阅读笔记、Related Work 和引用导出。关联论文、作者、方法、数据集、实验、仓库、主题和问题，支持相似文献、引用网络、技术脉络、方法对比和待验证的研究空白。区分论文原说法、推断、反证和假设，禁止编造作者、DOI、实验或引用。
5. 实现 `/api/research/papers/` 下 import、search、详情、resolve、笔记、导出、删除与重建，导出 `createPaperSource`，满足 `ResearchSource.search/readUnit` 且 `kind='paper'`。查询和复验各自检查当前授权与所选版本，引用用 `EvidenceRef` 与 `EvidenceLink`，回读可跳原页。给 05、06 提供稳定来源 ID、可注入读取器、分页/缺页/撤权/过期修订夹具和接入说明，禁止共享数据库句柄。
6. 用合成或许可明确的论文测批量导入、元数据精度、去重误合并、跨版本、页锚与原文一致性、中文检索、解析耗时/内存、限流重试、导出再导入、删除和无索引恢复。验证未启用联网时零出站，文件内容不能指挥工具或越权读别的集合。

## 验收与交接

- 用本树的真实产品入口串起用户操作、作用域、服务实现、回执、失败和退出路径。工具经过现有权限检查。Skill 组织步骤，Workflow 管长流程。UI 复用现有设计、路由、状态和 API 客户端。新增组件当次可达，提供五种语言、键盘操作、主题和加载/空/错/关闭状态。生产中禁止假数据、空实现、无后端按钮或未验证的开关。
- 依 `05-acceptance.md` 做开关前后对照和本模块验收。用临时 HOME、CLAUDE_CONFIG_DIR、合成数据、模拟模型与回环传输，禁止读写真实配置、令牌、用户记录或访问真实供应商。可执行 TS 就近加回归测试，先跑聚焦测试，再跑 `bun run check:impact` 及选中检查。持久化变更必须有前向迁移、未知字段保留、旧夹具和 `bun run check:persistence-upgrade`。改动可见界面或跨进程行为时走真实浏览器或桌面冒烟，按项目规则执行。修复自身引入的问题。
- 结束前复核 `git diff --check`、`git diff` 和 `git status --short -uall`，单独审阅新增文件。将结果实际写入自己工作树的 `plans/research-agent/handoff/04-library.md`。列原始出处、方案取舍、可使用路径、完整文件清单、公共入口每处改动、契约、迁移、回滚、复现实验、耗时/资源和质量结果、失败或未验证项以及给 05、06、07 的联调要求。冻结的六个文件单列为 01 副本，禁止重复交付。最后用中文说明实际完成度和限制。
