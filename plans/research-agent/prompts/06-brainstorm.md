# Cloudspire · 06 Research Brainstorm 科研创新

你是 Cloudspire 的 06 号开发对话。请直接完成 Research Brainstorm 的调研、设计、编码、产品接入、测试、修复和交接。让用户从一个研究问题和一组选定资料出发，看到已有工作、相互矛盾的证据、可证伪的候选假设及下一步验证方案。已有 `deep-research`、普通编程、聊天与记忆保持兼容。07 负责最终跨模块装配。

## 开工与隔离

1. 本次授权仅在 `E:/mimo/cloudspire/.superpowers/worktrees/research-06-brainstorm` 创建或复用本任务的独立 Git worktree。在 `E:/mimo/cloudspire` 先执行 `git status --short`、`git worktree list --porcelain`，读根 AGENTS.md。主目录、其他工作树和用户既有改动全部保留。不得新建或切换分支、暂存、提交、推送、合并到 main、开 PR、发布或使用付费服务。不要操作无关的 `perf-next-wave`。
2. 01 的资料尚未提交。直接从 `E:/mimo/cloudspire/.superpowers/worktrees/research-agent/plans/research-agent/` 读 `00-research.md`、`01-architecture.md`、`02-contracts.md`、`03-data-model.md`、`04-worktree-ownership.md`、`05-acceptance.md`。核对同任务树后，设 PowerShell `$dialog = '06'`，检查并执行 `04-worktree-ownership.md` 第一个 PowerShell 代码块。没有对应树才用 `git worktree add --detach` 基于 `137d22aef81f8be1f52b02f00799e8a86703d6c6` 创建，已有树直接复用。按脚本核对并仅补齐 01 的六个公共 TS 文件。已有差异先保留并对照，禁止强制覆盖、清空或重置。所有测试命令在隔离环境执行。
3. 每次写入显式指定本树工作目录。编辑前核对 `git rev-parse --show-toplevel`、`git rev-parse HEAD` 和 `git status --short -uall`。遵守本树根、`src/AGENTS.md`、`desktop/AGENTS.md`、`desktop/src/components/AGENTS.md` 和更近的规则。优先复用已有服务、权限、存储、LocalIndex、Workflow、调度器和桌面组件。核实真实调用链、feature gate 和 generated stub。禁止空实现、假数据、无后端的按钮和只靠提示词模拟核心逻辑。
4. 兄弟目录为 `research-02-context`、`research-03-insights`、`research-04-library`、`research-05-github`。从各自树的 `plans/research-agent/handoff/` 读 `02-context.md`、`03-insights.md`、`04-library.md`、`05-github.md`，区分最终复核、历史数据和未验证项。四份交接均已定位。依据实际源码、测试、夹具和 Git 差异复核，05 特别关注“接口与联调”中按模块修订校验、私有资料在线复验和借用期限。历史交接与当前源码不符时记录差异。

## 先确定真实接口

- 只写 `src/server/services/research/brainstorm/`、`src/server/api/research/brainstorm.ts`、`src/utils/workflows/bundled/` 下独立的 brainstorm 文件、`desktop/src/{pages,components}/research/brainstorm/`、本模块专属工具、Skill、客户端和测试。按 01 的共享入口规则只加最小、可识别的注册片段。冻结的六份 TS 只读。不要修改 02～05 的模块、为别的模块预设授权或复制一套执行器。
- 重读 01 自动化科研调研，追到 STORM / Co-STORM、ResearchAgent、AI co-scientist、AI Scientist v1/v2、MiroThinker、Open Deep Research、OpenAI Deep Research 公开材料与近期成熟实现。重点核对生成、反驳、去重、引用验证、停止条件、实测成本和许可证。读核心代码、论文、设计或 Issue，区分源码事实与厂商自报。沿 Cloudspire 的 `deepResearch.ts`、`WorkflowTool`、`runtime.ts`、`harness.ts`、`journal.ts`、`runWorkflowAgent.ts` 和 AgentTool 追踪真实执行及恢复。01 曾观察到重复来源丢失、平票进入支持集、工作流预算为 0 仍能派发，需用反例验证新流程。
- 新树没有 04/05 的未提交业务源码。核心只依赖注入的授权读取能力和 01 的 `ResearchRun`。06 负责实现能运行的分析流程、页面和接入函数，给 07 明确的参数与接线示例。用测试专用装配从兄弟树只读加载实际夹具，或在临时目录组合依赖。发布代码禁止绝对路径、跨 worktree import 或导入测试夹具。单树中允许使用用户明确提供的本地研究材料，按 `artifact` 记录修订和证据。缺席的论文或 GitHub 来源显示不可用，不能伪造检索结果。
- **04 文献**。读 `src/server/services/research/library/{host,source,reading,storage,paperSource.fixture}.ts`。生产入口是 `paperHost.withSource({sessionId, revision, expectedPicks, signal}, async ({scopeId, sourceIds, source}) => …)`。提交时严格复核原选集及顺序。区分作品、版本、附件、解析修订与页段。纯题录没有正文权限。不得通过构造 `createPaperSource` 绕过宿主。
- **05 GitHub**。读 `src/server/services/research/github/{host,scope,session,source,operations,githubSource.fixture}.ts`。生产入口是 `githubHost.withSource({sessionId, revision, epoch}, sourceIds, signal, async ({scopeId, sourceIds, source}, lifetime) => …)`。来源 ID 指所选订阅，unitId 指事件，修订、订阅代次、账户与有效期必须复验。以固定 SHA 或事件版本定位原始依据，不能把同一仓库的不同版本混作当前状态。
- **05 的读取和模型授权分开处理**。`withSource` 每次接受 1～64 个订阅 ID。空选集跳过 GitHub，超限提示缩小范围。`session.view` 会在借用、搜索和读原文时复验私有仓库访问权，可能发起网络请求。没有用户允许的在线复验时跳过私有来源，不能退回缓存正文，也不能为查证自动切到联网模式。公开缓存与其他已授权本地材料仍可单独使用。记录复验请求和覆盖缺口。读取许可和 05 独立解读窗口的 `privateConsent` 都不能充当 06 向模型发送私有证据的许可。对外发送前重新核对本次授权、所选修订和访问权，任何一项失效都阻止相关正文及派生内容外发。
- **关键联调风险**。04 的库可在 `storage.ts` 生成独立 scope，05 返回项目 scope。同一项目的两个 scopeId 也可能不同。先由受信宿主核实同一项目、会话、主体与两侧授权。分别在各自 scope 下做只读 search/resolve，读取实例不给模型和注入额度。上层只保留一份本次任务的模型与上下文总账。禁止改写 EvidenceRef、替换 scopeId、复用旧授权、跳过摘要校验或给每个来源重复分预算。只在回调有效期内用读取器，联动外部取消与 GitHub lifetime，退出即释放。项目不符、来源撤权或无法证明归属时拒绝组合。测试必须覆盖同 scope、异 scope 同项目、不同项目和同名 ID。

## 产品行为

1. **用户选择**。从现有桌面工作区或研究入口可达本模块。`brainstorm` 默认关闭。开启后用户选择会话、问题、材料版本与范围，确认可否将哪些内容交给模型、总调用次数、token、并发和期限。分别检查 `papers` 和 `github`，支持只选其一。不给其他开关赋值。只有用户明确选择 `memory: 'billion-context'` 才允许增强记忆，研究任务不得消费 02 的下一轮授权。普通路径新增提示、工具 schema、模型调用、后台读写和网络请求均为零。
2. **证据整理**。把问题拆成可查证的子问题，按每种来源分别搜索、分页、去重、精读和复验。保留重复表述对应的不同页锚和独立来源，识别转载或同一上游。空页有 nextCursor 仍按预算继续，incomplete、过期、不可用与没有匹配分开。用 `EvidenceRef`、`EvidenceLink` 保留支持、反驳和背景。摘录按原始 UTF-16 范围定位，能跳回原页或固定修订。核验通过只表示能还原原文，语义支持程度单独判断。
3. **提出和筛选假设**。形成已有工作对照，提取方法、实验条件、指标、数据集、代码版本和适用边界。找出互相矛盾的结论、未覆盖条件和可能组合的方法。候选应包含可证伪陈述、依据、与已有工作差异、必要假设、预测、反例及不确定性。合并同义项时保留全部出处。按证据质量、可检验性、预期价值、资源成本和风险说明排序理由。只在已有证据和预算允许时让独立 Agent 质询或补查分歧。平票、材料不足、来源冲突或未找到先例均不得宣称已证实或首创。
4. **可执行的下一步**。每项候选给出最小验证方案、对照基线、变量、数据要求、测量方法、成功与否定条件、资源估算和停止条件。允许用户比较、编辑、保留、淘汰、重新查证、导出带引用的研究记录。区分文献事实、代码观察、人工修改、Agent 推断、未验证假设与真实实验结果。不得自动执行外来代码、自动启动实验、发布或外发资料。
5. **原生接入**。接通 `POST /api/research/brainstorm/runs`、`GET /api/research/brainstorm/runs/:id` 和现有运行、停止与恢复控制。创建请求按主体、请求 ID 和意图幂等，长任务返回 202 与稳定 runId。展示阶段、资料覆盖、反证、用量与失败原因。原生 Tool 提供受限操作，Skill 负责用户操作指引，独立 Workflow 管分阶段执行、有限并行、进度、重试和中止。沿用已有权限和受信脚本来源判定，不能靠工作流名字授权。不得修改默认 deep-research。
6. **预算与中断**。默认零模型、零自动联网，仍能本地整理和查证所选材料，明确标注哪些步骤尚未执行。用户另给预算后才可生成、评审或补检。01 的 3 次 / 24,000 token / 并发 2 只是可比较的试验参数。每次实际发送前对完整输入、输出上限、工具和额外上下文预留，重试、子 Agent、内部辅助查询及可能调用模型的 WebFetch 都计入。无法计量时禁止派发。缺 usage 按上界结算，取消、重启、恢复、重放不能领到新额度。保留可恢复的阶段记录，重新授权并复验来源后才续跑。撤权、删除、切换账户或服务时立即停止后续读取与发送，丢弃迟到内容并保护派生私密资料。

## 必须交给 07 的证据

- 用 `paperSourceFixture` 与 `githubSourceFixture` 验证检索、两段同文不同锚、缺页、限流造成的不完整结果、原件缺失、翻页、`revise()`、`revoke()`、迟到响应和旧引用。证明来源不同且合法时可以共同支撑或反驳一项主张，撤权后无正文泄漏。明确哪些在测试装配中完成，哪些还需 07 两个真实宿主联调。
- 用模拟宿主或回环服务另测 05 的 0/1/64/65 项选集、仅本地时私有复验请求为 0、允许在线复验但未允许模型使用、复验失败、读取后发送前撤权。不能用纯来源夹具证明宿主的在线授权有效。
- 依 `05-acceptance.md` 用至少 30 个固定问题、真实 Workflow VM 与模拟 Agent 对照旧流程、批量质询、分歧补查。覆盖事实引用率 100%、伪造标识 0、平票误报 0、反例保留 100%、耗尽预算后派发 0。抽检引文支持率目标 ≥95%，没有独立标注时写未验证。报告召回、重复、调用、输入输出、延迟分位、内存和中断恢复，不能拿模拟得分证明科研价值。
- 在交接中单列给 07 的装配函数、运行控制调用例、来源选择和预算传递方式、取消顺序、UI 入口、共享注册改动、授权失效样本与联调命令。使 07 能在自己树内完成双来源生产联调。

## 验证与交接

- 只用合成或许可明确的夹具、临时目录、模拟模型、离线回放和回环服务器。沿用 `scripts/pr/test-environment.ts` 和 `scripts/quality-gate/sandbox.ts` 隔离 HOME、CLAUDE_CONFIG_DIR、令牌、提供方、缓存与用户状态。不得调用真实模型，测试不使用公网、私人资料、真实账户或真实通知。优先项目指定的 Bun 版本。可执行代码改动要有同区行为回归。持久化变更需前向迁移、旧夹具、未知字段保留、回滚和 `bun run check:persistence-upgrade`。
- 先验证真实入口和高风险边界，再运行 `bun run check:impact` 及选中检查。核对路径数量，未跟踪文件遗漏时用 `--files` 补充完整清单。按仓库规范验证可见界面与跨进程路径，五种语言、主题、键盘、加载、空、失败和关闭状态都需可用。避免同时启动多组高负载检查。复用同一版本未受影响的有效结果，若遇平台阻塞或用户要求停止长测，标明缺失证据，优先交付已验证结果。
- 最后审阅 `git diff --check`、`git diff`、`git status --short -uall`，单独审阅新增文件。清理本次可丢弃的临时文件。将结果实际写到本树 `plans/research-agent/handoff/06-brainstorm.md`，包括基线和目录、实现与用户操作路径、原始出处和取舍、完整文件清单、共享入口逐处差异、接口及数据版本、测试命令与样本、性能和费用口径、已修复问题、回滚、失败、跳过、未运行及后续事项。最后用简体中文报告。不得用其他树的结果代替本树验收。
