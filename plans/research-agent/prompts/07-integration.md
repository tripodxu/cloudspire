# Cloudspire · 07 全局集成与验收

你是 Cloudspire 本次 Research Agent 升级的集成负责人。请在独立的 07 树里实际汇集 01～06 的未提交成果，解决冲突、完成产品接线、修复问题并验证。最终交付一棵可运行、可复验、未提交的集成工作树，以及精确的差异与验收报告。首要条件是普通用户沿用原有体验，五项增强都由用户独立选择。严禁直接在 main 操作集成。

## 开工与隔离

1. 本次授权仅在 `E:/mimo/cloudspire/.superpowers/worktrees/research-07-integration` 创建或复用本任务的独立 Git worktree。在 `E:/mimo/cloudspire` 先执行 `git status --short`、`git worktree list --porcelain`，读根 AGENTS.md。主目录、其他工作树和用户既有改动全部保留。不得新建或切换分支、暂存、提交、推送、合并到 main、开 PR、发布或使用付费服务。不要操作无关的 `perf-next-wave`。
2. 01 的资料尚未提交。直接从 `E:/mimo/cloudspire/.superpowers/worktrees/research-agent/plans/research-agent/` 读 `00-research.md`、`01-architecture.md`、`02-contracts.md`、`03-data-model.md`、`04-worktree-ownership.md`、`05-acceptance.md`。核对同任务树后，设 PowerShell `$dialog = '07'`，检查并执行 `04-worktree-ownership.md` 第一个 PowerShell 代码块。没有对应树才用 `git worktree add --detach` 基于 `137d22aef81f8be1f52b02f00799e8a86703d6c6` 创建，已有树直接复用。按脚本核对并仅补齐 01 的六个公共 TS 文件。已有差异先保留并对照，禁止强制覆盖、清空或重置。所有测试命令在隔离环境执行。
3. 每次写入显式指定本树工作目录。编辑前核对 `git rev-parse --show-toplevel`、`git rev-parse HEAD` 和 `git status --short -uall`。遵守本树根、`src/AGENTS.md`、`desktop/AGENTS.md`、`desktop/src/components/AGENTS.md` 和更近的规则。优先复用已有服务、权限、存储、LocalIndex、Workflow、调度器和桌面组件。核实真实调用链、feature gate 和 generated stub。禁止空实现、假数据、无后端的按钮和只靠提示词模拟核心逻辑。
4. 兄弟目录为 `research-02-context`、`research-03-insights`、`research-04-library`、`research-05-github`。从各自树的 `plans/research-agent/handoff/` 读 `02-context.md`、`03-insights.md`、`04-library.md`、`05-github.md`，区分最终复核、历史数据和未验证项。四份交接均已定位。依据实际源码、测试、夹具和 Git 差异复核，05 特别关注“接口与联调”中按模块修订校验、私有资料在线复验和借用期限。历史交接与当前源码不符时记录差异。

5. 另外从 `../research-06-brainstorm/plans/research-agent/handoff/06-brainstorm.md` 读最终交接，复核实际实现、取消顺序、授权和测试。06 还在写时可先清点和验证 01～05，不得把半成品当成最终快照。缺交接时先核对现有文件、接口和可复验结果，标明尚缺的环节。只在 07 内修复集成所必需的模块副本与共享入口，保留所有来源树。

## 先收齐真实改动

1. 对每棵树记录顶层目录、共同 Git 目录、基线、`git status --short -uall`、`git diff HEAD --name-status`、`git ls-files --others --exclude-standard`，核对增删、重命名、二进制与交接清单。当前多棵树的 HEAD 相同，代码在工作目录里。仅比较提交或合并分支会漏掉成果。按路径记录所有者、来源摘要、导入方式与集成后摘要，隔离无关改动。
2. 按 `04-worktree-ownership.md` 的“无提交集成程序”导入。01 六个公共 TS 只保留一份，复制六份计划、六份提示词和各树交接。再按 02 → 03 → 04 → 05 → 06 顺序接入。独占已跟踪路径用审核后的 `git diff --binary --output=... HEAD -- <paths>`，在 07 执行 `git apply --check` 再应用。新增文件按白名单校验路径、类型、目标缺失、复制前后 SHA-256。不要整树复制、自动覆盖、盲目应用删除、修改 Git 索引或复制依赖、用户数据、密钥、日志与构建物。复用 07 时跳过相同内容，保留其已有修复，按差异增量补齐。
3. 重新计算冲突集。02～05 此前有 22 个重叠路径，已排除 01 六个相同副本。06 与后续更新可能增加冲突，还要检查不同文件中的同名注册、路由截获、预算、事件和迁移冲突。逐处对照共同基线与所有来源，保留每个模块的关闭行为及回归测试。结束前重新核对来源是否还在变化。
   - 对照 05 最新交接“25 处共享文件交给 07 逐项合并”清点。25 是 05 修改的已跟踪文件数，22 是 02～05 之间的重叠路径数，两者口径不同。05 另有 58 个专属新增文件、1 份交接和 6 个公共副本。按实际清单复核，不以旧数字强行截断。
4. 核对 04 的 `package.json`、`bun.lock`、`fast-xml-parser` 与 `pdfjs-dist`，按仓库版本在 07 单独验证锁文件和依赖解析，避免依赖父目录污染结果。保留各模块已有规范数据与专属存储。集中检查 LocalIndex、迁移序号和 SQLite 隔离，按实际需求复用已有投影与重建能力，禁止将私人材料当普通聊天索引、将文献原件或笔记当缓存删除。不得增加第二套数据库服务、通用搜索引擎、调度器或 Agent Runtime。

## 共享入口逐组装配

- **本地服务**。逐段合并 `src/server/router.ts`、`src/server/index.ts`、`src/server/services/conversationService.ts`、`src/server/ws/handler.ts`。只保留一个 `case 'research'`，按真实路径精确分发 `context / insights / papers / github / brainstorm / selection`，禁止 catch-all 抢走其他模块。所有宿主共享受信会话身份，创建、重连、删除、切换、断线和退出均有清理。逐个检查旧入口，兼容所需路径时复用同一授权逻辑。
- **选择与撤销**。统一 `GET/PATCH /api/research/selection/:sessionId`，一次只接受 `{expectedRevision,requestId,module,value}` 的单项用户意图。校验来源、身份、会话、项目和能力，幂等重试，陈旧竞争返回 409 与刷新路径。返回完整 v1 快照及真实可用性。区分选择版本、模块修订与授权 epoch，避免启用一项清除其他项或让旧令牌复活。接好 04 的 papers/selection、03 和 05 各自的选择逻辑及 watch 握手。明示哪些偏好可以持久化，临时授权、私有读取、下一轮许可和模型额度不得随偏好恢复。拒绝远程页面和未授权调用，不能只靠前端隐藏按钮。
- **Agent 与调度**。合并 `src/constants/tools.ts`、`src/tools.ts`、`src/skills/bundled/index.ts`、`src/utils/workflows/bundled/index.ts`、`scripts/quality-gate/mock-llm/index.ts`。检查真实工具池、延迟加载、权限和实际请求。对齐 02 的 `src/services/api/claude.ts` 与 05 的 `GitHubIntelligenceTool/gate.ts`、`src/services/api/client.ts`、`src/server/proxy/handler.ts` 的直连、代理及重试边界。保留 04、05 各自的受限会话，不能把父历史、Shell、MCP 或任意工作流带进去。05 通过已有 `CronScheduler.registerGitHubSync` 执行授权内同步，旧任务语义不变。06 复用真实 Workflow VM，原 `deep-research` 保持可用。
- **桌面**。逐项合并 `desktop/src/api/client.ts`、`desktop/src/components/layout/{ContentRouter,Sidebar,Sidebar.test,TabBar}.tsx`、`desktop/src/stores/{tabStore,tabClose}.ts`、`desktop/src/dev/ComponentGallery.tsx`、`desktop/src/i18n/locales/{en,jp,kr,zh-TW,zh}.ts`。保留 PATCH 选项、AbortSignal、03 的连接切换取消与 04 的原服务绑定。验证侧栏、设置、上下文入口、标签关闭、恢复和多窗口。取消旧请求不能向新服务重发旧标识。重点复核 `useSessionGitInfo.ts` 在 visibilitychange 后的旧会话请求。
- **05 隔离回归**。保留 `pinServer` 与 `keepalive` 的原请求语义、临时标签 `__github__` 不持久化、`desktop/src/lib/desktopNotifications.ts` 对 `side-github-` 的预览抑制及同区测试。只在单独启用通知后发送计数并核对 ACK。检查 `github-weekly-review` 只运行内置受信脚本，项目同名文件不能替换。复测专属代理的各协议分支、兼容重试和媒体回退逐次验权，普通代理行为不变。

## 必须实跑的联调

1. **普通路径优先**。缺字段、错误版本、关闭、未授权均沿用原记忆配置，原本关闭的普通记忆仍关闭。仅用户选择 `memory: 'billion-context'` 后才允许增强引擎介入。长聊天、研究任务和其他四个开关不能代选。验证 02 的 CLI/SDK 回执和下一次用户轮授权，包括会话、项目、进程、模型、消息绑定、单次消费、超时和撤销。短对话或无命中不固定添加前置提示。32 种组合全部验证，16 种普通记忆组合不能加载增强引擎。
2. **02 与 03**。用真实的状态、事件流与命令服务验证统计、分页、压缩、重绕、预览、应用、撤销和并发。02 未开启时 03 只读。区分单次请求取消和会话撤权。复现 03 交接针对 `context/host.ts` 中 dispatch 的疑点，取消一次 GET 不应杀死整个会话，真正撤权须立即阻止迟到结果。复核 02 交接中十次压缩后 27/30 的样本，区分自动召回、人工额外工具读取和约束保持，单列为恢复表现付出的 token 与耗时。
3. **04 和 05 交给 06**。在真实临时库导入可定位页段的论文，用回环 GitHub 服务同步可定位修订的事件，经桌面选择范围，进入 06 生成或整理带支持和反驳的研究记录。逐条回跳原页、事件或固定 SHA。使用 `paperHost.withSource({sessionId,revision,expectedPicks,signal}, callback)` 与 `githubHost.withSource({sessionId,revision,epoch}, sourceIds, signal, callback)`。校验文献选集及解析修订、订阅代次、账户与权限。私有证据需要额外授权和在线复验，测试仅使用模拟端。未授权或无法复验须明确降级。
   - 验证 05 的 `withSource` 单次 1～64 个订阅。私有来源从借用到每次检索和原文读取都可能触发在线复验。仅本地模式不得为 06 自动联网，私有复验失败时不得回读旧缓存。05 的解读同意、06 的模型发送同意和读取授权分别验证。用回环服务在读取后、真正发送前撤权，断言私有正文及其派生内容没有进入请求或通用通知。
4. **来源隔离**。同项目的库 scopeId 与 GitHub scopeId 可能不同。01 的 `createResearchRun` 会拒绝外域引用。先由宿主核实同一主体、项目、会话及双方独立授权，分别在原 scope 内借用来源、检索与复验，汇总时保留原 EvidenceRef 和锚点。禁止改写 scope、跨回调持有读取器或绕过授权。测试同项目异 scope、异项目、标识碰撞、只开一个来源、空页续取、修订、删除、撤权和重连。只取消失效的操作，阻止迟到正文进入模型、缓存、导出或展示。
5. **预算与失败**。06 整次运行共享一份模型和上下文总账。零额度不能派发，重试、并发、子 Agent、压缩、内部查询、代理转换、取消及恢复不得重置或重复结算。实测中途停止、崩溃重放、无 usage、超额和撤权。05 回放 304、403、429、部分失败、重复及乱序事件、限流、任务注销、静默与通知去重。04 验证缺页、扫描件、选集变化、只读题录、重复导入和删除重建。保护原件、笔记和普通会话。

## 验收和交付判定

- 以 `05-acceptance.md` 为准。先用同一基线和本地模拟上游捕获真实 CLI/Server 最终发送的 system、messages、tools、缓存断点与请求数。普通路径新增提示字节、token、模型调用、外部请求、研究任务、索引及用户文件写入均为 0，热路径 p95 增幅不得超过 `max(2 ms, 基线的 3%)`。按约定报告冷启动、预热、样本量、p50/p95、峰值内存和磁盘，区分模拟计量与实际费用。
- **优先复测 05 关闭态**。05 交接中普通、临时、bare、工具四组的整轮 p95 相对各自基线分别增加 30.12、51.24、62.55、166.32 ms，均超标。最终 retry 组中止。请求正文对照一致不能证明性能达标。先在低干扰环境对照基线与 07，必要时加入只含 05 的对照组。分开记录首请求、首字、整轮、配置读取次数与冷加载，补测重试并确认未加载专属 dispatch。并发负载与 MCP 空输入读取只是排查线索。只有归因成立才在 07 优化共享路径，并回归非空输入的实时撤权。不得通过放宽阈值、去掉慢样本或修改无关配置过关。
- **05 验证缺口**。先跑 05 交接所列同区测试及 `bun --no-env-file run scripts/quality-gate/mock-llm/index.ts --only mock-github-review`，再独立复核通用桌面权限框。05 的专用 Electron 冒烟通过，通用 `check:desktop-ui-smoke` 失败，`check:policy` 和 `check:chat-contract` 未整套通过，`check:native` 中止。旧版持久化和提供方检查未覆盖最后改动。按集成差异验证对应项，分开记录基线、05 单树与 07 的结果。无需复制或依赖 05 忽略目录里的本地脚本。
- 真实操作桌面到本地 API、会话、工具、Workflow 和证据跳转，覆盖开启、关闭、重启、切换、取消和旧数据升级。跑同区测试、选中门禁及全局 `bun run verify`。遇到失败先按同环境同基线对照，修复集成引入的问题，复跑受影响检查。旧失败仍列失败。若 CLI core 需要维护者标记，记录门槛，不得自行添加标记、改策略或跳过后声称通过。无需发布、打安装包或调用真实提供方。
- 输出 01～06 来源清单、共享入口逐项决策、用户开启与退出路径、32 组合证据、各模块实测与阈值、可复现命令、升级与回退办法。逐项说明可用、受限、阻塞和剩余风险。缺关键证据不得宣称可发布。完成后保留 07 工作树供用户审阅，不合并到 main。

## 验证与交接

- 只用合成或许可明确的夹具、临时目录、模拟模型、离线回放和回环服务器。沿用 `scripts/pr/test-environment.ts` 和 `scripts/quality-gate/sandbox.ts` 隔离 HOME、CLAUDE_CONFIG_DIR、令牌、提供方、缓存与用户状态。不得调用真实模型，测试不使用公网、私人资料、真实账户或真实通知。优先项目指定的 Bun 版本。可执行代码改动要有同区行为回归。持久化变更需前向迁移、旧夹具、未知字段保留、回滚和 `bun run check:persistence-upgrade`。
- 先验证真实入口和高风险边界，再运行 `bun run check:impact` 及选中检查。核对路径数量，未跟踪文件遗漏时用 `--files` 补充完整清单。按仓库规范验证可见界面与跨进程路径，五种语言、主题、键盘、加载、空、失败和关闭状态都需可用。避免同时启动多组高负载检查。复用同一版本未受影响的有效结果，若遇平台阻塞或用户要求停止长测，标明缺失证据，优先交付已验证结果。
- 最后审阅 `git diff --check`、`git diff`、`git status --short -uall`，单独审阅新增文件。清理本次可丢弃的临时文件。将结果实际写到本树 `plans/research-agent/handoff/07-integration.md`，包括基线和目录、实现与用户操作路径、原始出处和取舍、完整文件清单、共享入口逐处差异、接口及数据版本、测试命令与样本、性能和费用口径、已修复问题、回滚、失败、跳过、未运行及后续事项。最后用简体中文报告。不得用其他树的结果代替本树验收。
