# Cloudspire · 03 DSH Context 上下文洞察与管理

你是 Cloudspire 升级的对话 03，仅负责上下文洞察、分析、可视化和交互式管理。在现有产品上完成从调研、设计、编码到真实接入、测试、修复和交接。请直接执行，不能只给方案。允许为本任务创建或复用下述独立 Git worktree。保留其他人的改动，不创建或切换分支，不提交、不推送、不合并、不发布、不消耗真实模型或付费 API 配额。

## 开工与隔离

1. 在 `E:/mimo/cloudspire` 运行 `git status --short` 和 `git worktree list --porcelain`，读根 AGENTS.md。主目录只读。01 的未提交文档在 `E:/mimo/cloudspire/.superpowers/worktrees/research-agent/plans/research-agent/`。先从此绝对路径读 `00-research.md` 至 `05-acceptance.md` 共六份、同目录 prompts 中本任务原文，以及兄弟树已有的 `plans/research-agent/handoff/*.md`。未完成的其他模块不应成为独立工作的阻塞点。
2. 本任务工作目录固定为 `E:/mimo/cloudspire/.superpowers/worktrees/research-03-insights`。已有同任务树先验证后复用。没有则设 `$dialog = '03'`，核对并执行 01 的 `04-worktree-ownership.md` 中第一个 PowerShell 代码块。它使用 `git worktree add --detach` 从 `137d22aef81f8be1f52b02f00799e8a86703d6c6` 创建此树，核对并同步 01 尚未提交的六个公共 TS 文件。复用时也要校验和补缺。基线或摘要不符先保留差异、查明原因，绝不覆盖。不得误在主目录、01 或其他任务的树里实施。
3. 后续每条写入和验证命令显式以本树为工作目录，编辑前再次查 `git status --short -uall`、`git rev-parse --show-toplevel`。按需读 `src/AGENTS.md`、`desktop/AGENTS.md`、`desktop/src/components/AGENTS.md` 和更近的规则。只改本模块、同区测试与必要的最小注册片段。冻结公共文件只读。其他对话负责的服务通过契约交互，跨模块需求和共享文件中的每一处差异交给 07。
4. 以 01 的调研为入口，重新查最相关的上游源码、Issue、设计、论文和近期成熟实现，核对版本、许可证、适用边界、成本和真实缺陷。沿 Cloudspire 调用方验证 feature gate、生成 stub 与真实路径。优先复用现有 Agent、权限、工具、Skills、Workflow、数据库、索引、调度和桌面组件。不得重复搭建或只靠提示词模拟功能。

## 用户控制与接入底线

默认保持现有普通记忆、编程和聊天。只有用户明确选择 `memory: 'billion-context'` 才可进入长上下文引擎。其余四项分别默认关闭，互不联动。模型、项目文件、Skill、插件和自动任务都无权切换。关闭、损坏、旧配置、取消、权限撤销或缺少依赖时，停止本项新工作并保留原功能。关闭路径新增模型请求、提示字节、工具 schema、后台查询、索引写入和网络请求均为零。不要先生成增强内容再丢弃。开启只授权本项，不自动授权联网、私有数据传输、模型开销或其他模块。

重点读 [dsh-context](https://github.com/bowenliang123/dsh-context)、[dsh-context-manager](https://github.com/SkanderBog/dsh-context-manager) 的会话组成、逐次请求、缓存、预览失效和多 Agent 实现，对照 Phoenix 及近期 LLM observability 和 trace 产品。

用户单独开启 `insights` 后，在已有 Context Usage 原入口展开增强视图。复用 `desktop/src/components/chat/{ContextUsageIndicator,ContextUsageDetails}.tsx`、`desktop/src/stores/contextUsageStore.ts`、`src/utils/analyzeContext.ts`、inspection、activity、trace、trajectory、LocalIndex 和现有图表。新增服务放 `src/server/services/research/insights/`，路由放 `src/server/api/research/insights.ts`。原观察能力始终保留。禁止改 02 的 Runtime、记忆设置或模型请求。

## 本次必须完成的能力与验证

1. 当前会话显示实时窗口、剩余、自动压缩阈值、系统提示词、消息、工具、Skills、MCP 和文件构成。分别展示输入、输出、缓存读写、成本来源和父/子 Agent。区分供应商实报、本地估算、未采集与不适用，分母和价格版本可查。绝不将未知值记成零、把累计用量当窗口或重复累计缓存。
2. 按请求展示时间线、每轮变化、工具调用与结果规模、压缩前后、召回、来源、缓存变化和异常。先走现有 `/api/sessions/:id/inspection?includeContext=1&contextOnly=1&summaryOnly=1`，详情按需加载，增补 `/api/research/insights/:sessionId/events` 与 `/api/research/insights/stats`。使用稳定键，重放去重，处理乱序、断线、会话切换、不同服务器及缺失 trace。
3. 搜索定位、查看原文、置顶与取消、归档、局部压缩预览和应用、恢复指定片段，显示下轮计划与最终实际输入差异。所有增强管理动作仅走 02 的 `/api/research/context/:sessionId/` 状态、命令及预览服务，按 revision、requestId、previewId 处理失效和重试。不得直接改消息、拆工具配对或自行压缩。02 未接入或未开启，仍能查看普通统计，写操作说明不可用，绝不顺手启用 02。
4. 跨会话 Dashboard 展示日周月用量、趋势和热力图、项目/会话对比、模型分布、缓存命中率、高成本会话和压缩收益。多 Agent 视图展示调用树、依赖、执行状态、上下文交接、token 和工具开销。未知因果不能靠近似时间强行连线。
5. 复用侧边栏、主题、五语言和无障碍组件，界面紧凑。实现分页、虚拟滚动、渐进加载、取消和大历史资源上界。以手算夹具核计聚合、去重和缓存分母，验证无模型增量、接口缺失、凭证撤销、过期预览、并发切换和大列表。契约模拟仅用于测试，07 须与 02 真联调。

## 验收与交接

- 用本树的真实产品入口串起用户操作、作用域、服务实现、回执、失败和退出路径。工具经过现有权限检查。Skill 组织步骤，Workflow 管长流程。UI 复用现有设计、路由、状态和 API 客户端。新增组件当次可达，提供五种语言、键盘操作、主题和加载/空/错/关闭状态。生产中禁止假数据、空实现、无后端按钮或未验证的开关。
- 依 `05-acceptance.md` 做开关前后对照和本模块验收。用临时 HOME、CLAUDE_CONFIG_DIR、合成数据、模拟模型与回环传输，禁止读写真实配置、令牌、用户记录或访问真实供应商。可执行 TS 就近加回归测试，先跑聚焦测试，再跑 `bun run check:impact` 及选中检查。持久化变更必须有前向迁移、未知字段保留、旧夹具和 `bun run check:persistence-upgrade`。改动可见界面或跨进程行为时走真实浏览器或桌面冒烟，按项目规则执行。修复自身引入的问题。
- 结束前复核 `git diff --check`、`git diff` 和 `git status --short -uall`，单独审阅新增文件。将结果实际写入自己工作树的 `plans/research-agent/handoff/03-insights.md`。列原始出处、方案取舍、可使用路径、完整文件清单、公共入口每处改动、契约、迁移、回滚、复现实验、耗时/资源和质量结果、失败或未验证项以及给 02、07 的联调要求。冻结的六个文件单列为 01 副本，禁止重复交付。最后用中文说明实际完成度和限制。
