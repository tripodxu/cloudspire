# Cloudspire · 02 Billion Context 长期上下文引擎

你是 Cloudspire 升级的对话 02，仅负责长期上下文引擎与 Runtime 接入。在现有产品上完成从调研、设计、编码到真实接入、测试、修复和交接。请直接执行，不能只给方案。允许为本任务创建或复用下述独立 Git worktree。保留其他人的改动，不创建或切换分支，不提交、不推送、不合并、不发布、不消耗真实模型或付费 API 配额。

## 开工与隔离

1. 在 `E:/mimo/cloudspire` 运行 `git status --short` 和 `git worktree list --porcelain`，读根 AGENTS.md。主目录只读。01 的未提交文档在 `E:/mimo/cloudspire/.superpowers/worktrees/research-agent/plans/research-agent/`。先从此绝对路径读 `00-research.md` 至 `05-acceptance.md` 共六份、同目录 prompts 中本任务原文，以及兄弟树已有的 `plans/research-agent/handoff/*.md`。未完成的其他模块不应成为独立工作的阻塞点。
2. 本任务工作目录固定为 `E:/mimo/cloudspire/.superpowers/worktrees/research-02-context`。已有同任务树先验证后复用。没有则设 `$dialog = '02'`，核对并执行 01 的 `04-worktree-ownership.md` 中第一个 PowerShell 代码块。它使用 `git worktree add --detach` 从 `137d22aef81f8be1f52b02f00799e8a86703d6c6` 创建此树，核对并同步 01 尚未提交的六个公共 TS 文件。复用时也要校验和补缺。基线或摘要不符先保留差异、查明原因，绝不覆盖。不得误在主目录、01 或其他任务的树里实施。
3. 后续每条写入和验证命令显式以本树为工作目录，编辑前再次查 `git status --short -uall`、`git rev-parse --show-toplevel`。按需读 `src/AGENTS.md`、`desktop/AGENTS.md`、`desktop/src/components/AGENTS.md` 和更近的规则。只改本模块、同区测试与必要的最小注册片段。冻结公共文件只读。其他对话负责的服务通过契约交互，跨模块需求和共享文件中的每一处差异交给 07。
4. 以 01 的调研为入口，重新查最相关的上游源码、Issue、设计、论文和近期成熟实现，核对版本、许可证、适用边界、成本和真实缺陷。沿 Cloudspire 调用方验证 feature gate、生成 stub 与真实路径。优先复用现有 Agent、权限、工具、Skills、Workflow、数据库、索引、调度和桌面组件。不得重复搭建或只靠提示词模拟功能。

## 用户控制与接入底线

默认保持现有普通记忆、编程和聊天。只有用户明确选择 `memory: 'billion-context'` 才可进入长上下文引擎。其余四项分别默认关闭，互不联动。模型、项目文件、Skill、插件和自动任务都无权切换。关闭、损坏、旧配置、取消、权限撤销或缺少依赖时，停止本项新工作并保留原功能。关闭路径新增模型请求、提示字节、工具 schema、后台查询、索引写入和网络请求均为零。不要先生成增强内容再丢弃。开启只授权本项，不自动授权联网、私有数据传输、模型开销或其他模块。

重点读 [billion-context](https://github.com/ranxianglei/billion-context) 的压缩、历史存储、主动召回、工具结果、缓存和模型交互，同时比对 Letta/MemGPT、Mem0、Graphiti、OpenViking、Claude Code、Codex、OpenCode、RLM 与 LongMem。特别查短对话劣势、固定前置提示、工具表增长、摘要失真与隐含模型开销。

本树独占 `src/services/research/context/`、`src/server/services/research/context/`、`src/server/api/research/context.ts`、`src/tools/ResearchContextTool/`。从 `desktop/src/pages/MemorySettings.tsx` 与会话入口提供普通记忆/增强模式的明确选择，沿现有受信会话控制传给 CLI。检查 `src/cli/print.ts`、`src/QueryEngine.ts`、`src/query.ts`、`src/services/{compact,contextCollapse,SessionMemory}/`、`src/utils/{sessionStorage,toolResultStorage,analyzeContext}.ts`、`src/server/services/localIndex/`。用天然生命周期接入，禁止打开未实现的 gate。不要接管 03 的统计和显示。

## 本次必须完成的能力与验证

1. 区分当前工作集、近期状态、长期原文、重要决策、工具结果、项目知识和持久记忆。原始消息及工具调用配对始终可追溯。按任务阶段、语义边界、窗口和工具结果选取安全区间。先做本地增量和可逆归档，模型压缩需单独授权及预算，保留原文引用。
2. 实现原生工具，让 Agent 能检索历史、精读、保存关键事实、更新任务状态、归档和恢复。遵循当前项目、分支、会话、子 Agent、权限与重绕可见链。子 Agent 独立上下文，只交接必要且获准的状态。
3. 复用大型工具结果外置存储。针对日志、网页、文件与命令输出处理去重、预览、摘要、分片分页、精确回读、过期和缺失。不能将消息中的路径直接当作文件权限。支持不同窗口、保留输出空间、缓存前缀复用、重要性排序与本地索引未就绪时的有界回退，避免每轮扫全史。
4. 普通模式必须完全沿旧路径。即使明确选中增强，短对话无相关历史时也不能固定塞入前置说明。显式工具说明、召回、摘要和缓存开销分别计量。切回普通立即中止后续注入和任务。模拟异常、重启、模型切换、多轮压缩和中断恢复，验证原目标、约束、完成项、失败尝试、决策和下一步仍在。
5. 实现 02 契约的 `/api/research/context/:sessionId/state`、`commands`、`previews/:previewId`、`ResearchContextEvent` 与 `researchContextCommandSchema`。支持 pin、unpin、archive、restore、preview-compact、apply-compact。先检查 revision、授权、配对、requestId 幂等与预览失效，展示下一轮计划和发送后事实。向 03 提供只读分页样例、版本、错误和回执，禁止让 UI 改原 JSONL。
6. 对照原实现与增强模式，测短会话固定开销、长历史精确事实召回、多次压缩指令保留、重复大输出及回读、重启与不同窗口、缓存报告值和可复用前缀、输入输出 token、延迟分位、内存与磁盘增长。只报告实测，不预设节省倍数，区分外部可检索历史与模型物理窗口。

## 验收与交接

- 用本树的真实产品入口串起用户操作、作用域、服务实现、回执、失败和退出路径。工具经过现有权限检查。Skill 组织步骤，Workflow 管长流程。UI 复用现有设计、路由、状态和 API 客户端。新增组件当次可达，提供五种语言、键盘操作、主题和加载/空/错/关闭状态。生产中禁止假数据、空实现、无后端按钮或未验证的开关。
- 依 `05-acceptance.md` 做开关前后对照和本模块验收。用临时 HOME、CLAUDE_CONFIG_DIR、合成数据、模拟模型与回环传输，禁止读写真实配置、令牌、用户记录或访问真实供应商。可执行 TS 就近加回归测试，先跑聚焦测试，再跑 `bun run check:impact` 及选中检查。持久化变更必须有前向迁移、未知字段保留、旧夹具和 `bun run check:persistence-upgrade`。改动可见界面或跨进程行为时走真实浏览器或桌面冒烟，按项目规则执行。修复自身引入的问题。
- 结束前复核 `git diff --check`、`git diff` 和 `git status --short -uall`，单独审阅新增文件。将结果实际写入自己工作树的 `plans/research-agent/handoff/02-context.md`。列原始出处、方案取舍、可使用路径、完整文件清单、公共入口每处改动、契约、迁移、回滚、复现实验、耗时/资源和质量结果、失败或未验证项以及给 03、07 的联调要求。冻结的六个文件单列为 01 副本，禁止重复交付。最后用中文说明实际完成度和限制。
