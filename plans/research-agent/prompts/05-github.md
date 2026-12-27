# Cloudspire · 05 GitHub Intelligence 技术情报追踪

你是 Cloudspire 升级的对话 05，仅负责GitHub 深度追踪与有来源的技术情报。在现有产品上完成从调研、设计、编码到真实接入、测试、修复和交接。请直接执行，不能只给方案。允许为本任务创建或复用下述独立 Git worktree。保留其他人的改动，不创建或切换分支，不提交、不推送、不合并、不发布、不消耗真实模型或付费 API 配额。

## 开工与隔离

1. 在 `E:/mimo/cloudspire` 运行 `git status --short` 和 `git worktree list --porcelain`，读根 AGENTS.md。主目录只读。01 的未提交文档在 `E:/mimo/cloudspire/.superpowers/worktrees/research-agent/plans/research-agent/`。先从此绝对路径读 `00-research.md` 至 `05-acceptance.md` 共六份、同目录 prompts 中本任务原文，以及兄弟树已有的 `plans/research-agent/handoff/*.md`。未完成的其他模块不应成为独立工作的阻塞点。
2. 本任务工作目录固定为 `E:/mimo/cloudspire/.superpowers/worktrees/research-05-github`。已有同任务树先验证后复用。没有则设 `$dialog = '05'`，核对并执行 01 的 `04-worktree-ownership.md` 中第一个 PowerShell 代码块。它使用 `git worktree add --detach` 从 `137d22aef81f8be1f52b02f00799e8a86703d6c6` 创建此树，核对并同步 01 尚未提交的六个公共 TS 文件。复用时也要校验和补缺。基线或摘要不符先保留差异、查明原因，绝不覆盖。不得误在主目录、01 或其他任务的树里实施。
3. 后续每条写入和验证命令显式以本树为工作目录，编辑前再次查 `git status --short -uall`、`git rev-parse --show-toplevel`。按需读 `src/AGENTS.md`、`desktop/AGENTS.md`、`desktop/src/components/AGENTS.md` 和更近的规则。只改本模块、同区测试与必要的最小注册片段。冻结公共文件只读。其他对话负责的服务通过契约交互，跨模块需求和共享文件中的每一处差异交给 07。
4. 以 01 的调研为入口，重新查最相关的上游源码、Issue、设计、论文和近期成熟实现，核对版本、许可证、适用边界、成本和真实缺陷。沿 Cloudspire 调用方验证 feature gate、生成 stub 与真实路径。优先复用现有 Agent、权限、工具、Skills、Workflow、数据库、索引、调度和桌面组件。不得重复搭建或只靠提示词模拟功能。

## 用户控制与接入底线

默认保持现有普通记忆、编程和聊天。只有用户明确选择 `memory: 'billion-context'` 才可进入长上下文引擎。其余四项分别默认关闭，互不联动。模型、项目文件、Skill、插件和自动任务都无权切换。关闭、损坏、旧配置、取消、权限撤销或缺少依赖时，停止本项新工作并保留原功能。关闭路径新增模型请求、提示字节、工具 schema、后台查询、索引写入和网络请求均为零。不要先生成增强内容再丢弃。开启只授权本项，不自动授权联网、私有数据传输、模型开销或其他模块。

重点读 GitHub REST、GraphQL、CLI、GitHub MCP Server、Notifications、Trending 开源实现、Release Monitoring、Renovate、Dependabot、RSSHub、Huginn 和近期项目跟踪系统。对照数据完整性、延迟、分页上限、授权、速率限制、增量策略和维护成本。区分官方接口、非官方页面和本地趋势估计。

用户明确开启 `github` 后提供手动刷新，自动拉取、私有范围、通知和模型解读分别选择。独占 `src/server/services/research/github/`、`src/server/api/research/github.ts`、`src/tools/GitHubIntelligenceTool/`、`desktop/src/{pages,components}/research/github/`。调查现有 GitHub 集成、凭据代理、LocalIndex、`src/shared/taskSchedule.ts` 和 `src/server/services/{cronScheduler,scheduledTaskExecution,scheduledTaskHost}.ts` 的真实调用。只跟踪读取，不做远程写入，不执行仓库里的代码或指令。

## 本次必须完成的能力与验证

1. 支持关注仓库、组织、开发者、Topic、关键词、Release、Issue、PR、分支、文件、目录、特定依赖和研究项目。现有授权内按主机、账号和可见范围隔离公开与私有缓存。切换账号或撤权立刻停止读取与刷新。禁止把令牌写入日志、URL、证据或提示。
2. 增量追踪 Release、Changelog、Commit、PR 与 Issue 状态、关键文件、API/配置、重要功能、Breaking Changes、活跃度、维护状态和 Star/Fork/贡献趋势。优先官方 API、条件 GET、稳定 ID、分页、缓存、重叠时间窗和幂等入库。处理 304、403、429、Retry-After、配额重置、GraphQL 部分错误、翻页中断、重复/乱序、改名、强推、删除和大 diff 截断。完整写入后才推进水位，不完整覆盖要明示。
3. 先做确定性变化分类，再由获准的 Agent 汇总近周变化、价值、版本解决的问题、替代项目优劣、对 Cloudspire 的借鉴、论文与代码的一致性和新实现。每条结论链接具体提交、PR、Issue 或 Release，区分推测和事实。基于用户主题、订阅与明确选中的论文推荐相似项目、配套代码和替代方案。排序可解释，避免只看 Star 或把采样排名说成官方趋势。
4. 在已有计划任务和通知上实现日/周简报、项目提醒、主题跟踪、重要变更摘要、历史对比、静默时段和去重。先验证当前定时路径是否会启动模型。需要时最小扩展为显式原生采集动作，自动同步默认无模型，旧任务语义与迁移有回归。禁止新常驻调度器、把采集伪装成聊天或在重启后重复推送。
5. 真实桌面入口包含关注列表、事件流、项目详情、版本/文件对比、主题和历史简报。提供 Agent 搜索、关注、本地订阅变更、同步、分析和查询工具。接通 `/api/research/github/` 的 subscriptions、sync、events、search、resolve。导出 `createGitHubSource`，实现 `ResearchSource.search/readUnit`，`kind='github'`，固定来源修订、可复验片段和原始链接。和 04 仅通过授权证据及显式作品关联交互，给 06 提供离线夹具，禁止直接读写文献库。
6. 只用模拟 GitHub API、固定事件流、虚拟时钟和离线回放。验证增量无漏重、分页、限流退避、断点恢复、缓存隔离、缺失证据、订阅关闭、时区与静默、失败后重启、自动采集零模型和通知恰好一次的可保证边界。量化请求数、字节、延迟、资源和排名依据，明确无法确认的变化。

## 验收与交接

- 用本树的真实产品入口串起用户操作、作用域、服务实现、回执、失败和退出路径。工具经过现有权限检查。Skill 组织步骤，Workflow 管长流程。UI 复用现有设计、路由、状态和 API 客户端。新增组件当次可达，提供五种语言、键盘操作、主题和加载/空/错/关闭状态。生产中禁止假数据、空实现、无后端按钮或未验证的开关。
- 依 `05-acceptance.md` 做开关前后对照和本模块验收。用临时 HOME、CLAUDE_CONFIG_DIR、合成数据、模拟模型与回环传输，禁止读写真实配置、令牌、用户记录或访问真实供应商。可执行 TS 就近加回归测试，先跑聚焦测试，再跑 `bun run check:impact` 及选中检查。持久化变更必须有前向迁移、未知字段保留、旧夹具和 `bun run check:persistence-upgrade`。改动可见界面或跨进程行为时走真实浏览器或桌面冒烟，按项目规则执行。修复自身引入的问题。
- 结束前复核 `git diff --check`、`git diff` 和 `git status --short -uall`，单独审阅新增文件。将结果实际写入自己工作树的 `plans/research-agent/handoff/05-github.md`。列原始出处、方案取舍、可使用路径、完整文件清单、公共入口每处改动、契约、迁移、回滚、复现实验、耗时/资源和质量结果、失败或未验证项以及给 04、06、07 的联调要求。冻结的六个文件单列为 01 副本，禁止重复交付。最后用中文说明实际完成度和限制。
