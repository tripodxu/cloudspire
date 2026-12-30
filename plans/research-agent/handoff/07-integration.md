# 07 全局集成与验收 · Cloudspire 1.01

后续主线的[科研长测与浸润](../16-endurance.md)单列新功能、原基线差异与复验结果。下文保留 07 集成时的实测。

本阶段完成后的 Windows 安装包、Bun 1.5.0 与跨平台完整验证见 [09 验收报告](09-windows-verification.md)。

**本地集成完成，发布验收仍有缺口。** 01～06 的变更已在独立的 07 工作树汇合。普通用户沿用原来的记忆和压缩设置。增强记忆、上下文洞察、文献库、GitHub 追踪、科研创新各自选择，开一项不会顺带打开另一项。已在合成项目中从桌面导入一份 PDF，刷新回环仓库的版本事件，零模型预算得到支持和反驳材料，并回到第 2 页第 2 段及固定修订原文。

**合入后的复核。** 功能提交 `9b2cf469` 已快进到本地 `main`。主目录复跑 21 项功能短测和 2 项版本测试，全部通过。项目方随后明确批准本次 CLI 核心改动，[本地影响分析](07-verification.md)复核为 `Blocked: no`。完整测试要求不变。

- [操作指南](07-usage.md)覆盖开启、授权、切换、退出和导出。想先查看效果，可按其中的零预算流程操作。
- [复验入口与结果](07-verification.md)区分短测、历史失败、未执行的完整检查与维护者门槛。[32 项组合](07-matrix.tsv)及[每个上游请求](07-requests.tsv)提供逐项证据。
- [完整差异](07-files.tsv)包含 444 条路径记录，其中 334 个新增、110 个修改，含 140 个测试文件。[性能筛选](07-perf-selection.tsv)逐条列出 273 条候选路径的取舍。依赖目录、构建产物、临时日志均不入 Git。
- [数据版本和回退](07-data.md)列出升级约束、备份位置和恢复次序。使用真实资料前请先备份，尤其是原文、笔记及私有仓库分区。

本轮遵照补充要求，在 07 完成实现和验证，再以本地 Git 提交快进合入 `main`，保留 `perf-next-wave`，仅清理已核对、已归档的研究树。此前计划、提示词和 02～06 交接保留原文，其中的工作目录和命令代表当时阶段。本轮没有推送、发版、打 Windows 安装包、启动长测或使用真实提供方。

## 版本、基线与来源

桌面端对用户显示 `1.01`。基线的 `desktop/package.json` 已是 `1.0.1`，沿用现有语义版本、更新器和 `formatDesktopVersion`。修复了预览宿主中旧的版本常量，改读实际包版本。在本地预览核对侧栏 `v1.01`、关于页 `Version 1.01`，版本定向测试 2 项通过。未改 CLI 本地占位版本。

公共提交为 `137d22aef81f8be1f52b02f00799e8a86703d6c6`。主目录 `E:/mimo/cloudspire`，共同 Git 目录 `E:/mimo/cloudspire/.git`。下列目录均位于 `E:/mimo/cloudspire/.superpowers/worktrees/`。01～07 检入同一基线，导入依据是工作区差异和未跟踪文件。主目录事前有 27 项用户改动，均不在集成清单中。

| 来源 | 工作目录 | 已跟踪修改 | 新增 | 取舍与初始证据 |
| --- | --- | ---: | ---: | --- |
| 01 | `research-agent` | 0 | 18 | [六份计划](../00-research.md)、[六份提示词](../prompts/07-integration.md)、三份契约实现和三个测试 |
| 02 | `research-02-context` | 32 | 41 | [记忆与控制通道](02-context.md)，含 6 个公共副本 |
| 03 | `research-03-insights` | 23 | 40 | [会话洞察](03-insights.md)，含 6 个公共副本 |
| 04 | `research-04-library` | 29 | 89 | [文献库](04-library.md)，含锁文件、依赖声明和 6 个公共副本 |
| 05 | `research-05-github` | 25 | 65 | [仓库追踪](05-github.md)，58 个专属新增、1 个交接文件和 6 个公共副本 |
| 06 | `research-06-brainstorm` | 11 | 43 | [科研创新](06-brainstorm.md)，含 6 个公共副本 |
| 07 | `research-07-integration` | 110 | 334 | 最终候选，含 07 自建接线、修复、脚本、测试和交接 |
| 性能 | `perf-next-wave` | 225 | 48 | 原树保留，完成研究接线后采纳 33 个路径，其余 240 个留在原树 |

每棵来源树均核对顶层目录、共同 Git 目录、HEAD、`status --short -uall`、`diff HEAD --name-status` 和 `ls-files --others --exclude-standard`。01～06 无删除、重命名或二进制补丁。去重后 333 个路径，含 67 个已跟踪、266 个新增。六份公共 TS 在各树逐字节相同，只导入一次。260 个其他新增逐个检查类型、目标缺失和复制前后摘要。44 个独占已跟踪文件按所有者用 `git diff --binary --output` 和 `git apply --check` 后应用。冲突逐处对照基线及各来源。02～05 交叉 22 个，06 加入后为 23 个，新增交叉为 `desktop/src/api/client.test.ts`。05 的 25 个修改中 20 个交叉，另 5 个独占。

01 的三份生产契约保持原始字节。依据 02 交接在 `src/shared/research.test.ts` 和 `src/services/research/evidence.test.ts` 补类型约束，消除三处 TS2769。原六份计划、提示词和五个来源交接的原始摘要保留。07 在本树以冻结锁离线安装依赖，核验 `fast-xml-parser@5.5.8`、`pdfjs-dist@6.3.289` 和 `zod@4.3.6` 从本树解析。原工作树使用的旧路径仅作追溯。

## 共享入口的实际行为

以下 9 项与[桌面逐路径决策](07-desktop.md)中的 14 项合计 23 项。服务端路径相对 `src/`，模拟入口相对仓库根目录。

| 入口 | 合并结果 |
| --- | --- |
| `server/router.ts` | 只保留一个 `case 'research'`，按需加载 [selection.ts](../../../src/server/api/research/selection.ts)。仅分发 selection、context、insights、papers、github、brainstorm 及受限的旧文献入口。 |
| `server/index.ts` | 区分受信任的本地桌面、远程页面和本地 SDK。04 工具、05 工具、模型准入及专用代理验证回环地址和 SDK 会话。远程页面、挂件不能获取桌面授权。停服释放研究宿主和解读会话。 |
| `server/services/conversationService.ts` | 分开控制 02 下一轮领取、04 专用启动绑定与 05 子进程隔离。SDK 换连接废止待用许可。05 不进入普通诊断缓存，其他会话限制条数与字节，在线回调仍接收完整消息。 |
| `server/ws/handler.ts` | 本地用户轮才可领取历史许可。限制 04 的外部投递与 05 的输入、审批及并发。连接关闭通知宿主，归档、删除、重绕等由 `sessionService.ts` 配合撤权。 |
| `constants/tools.ts` | 保留两种专用工具名称，避免重复定义。普通会话工具清单不因导入常量而扩充。 |
| `tools.ts` | 专用会话在工具发现、旧别名及合并 MCP 之前返回受限工具集。权限无效时不得回落普通 Shell 或任意工具。 |
| `skills/bundled/index.ts` | 04、05 按专用会话分别惰性加载技能，对普通技能注册不加研究说明。 |
| `utils/workflows/bundled/index.ts` | 普通内置 `deep-research` 保留。文献定义按作用域分开缓存。GitHub 解读禁用通用工作流列表，`github-weekly-review` 单取受信脚本，项目同名文件无替换机会。06 走既有 VM。 |
| `scripts/quality-gate/mock-llm/index.ts` | 注册 `mock-research-context`、`mock-paper-library`、`mock-github-review`，共用既有临时目录、回环网络与真实 CLI/Server 路径。 |

**选择和撤销。** `GET /api/research/selection/:sessionId` 返回 v1 快照，含完整选择、可用模块、全局修订、各模块修订及记忆许可状态。`PATCH` 仅接受不超过 2048 B 的 JSON 单项意图 `{expectedRevision, requestId, module, value}`。按会话串行核对身份与修订，相同请求幂等，冲突返回 409 后重新读取。绑定实际配置根、主体、项目、会话文件身份。关闭、凭据改变或会话失效时取消关联的在途操作。`pending` 表示 CLI 尚未确认，不能据此回读历史。

业务入口使用模块修订，GitHub 另核对授权 epoch。文献、仓库、科研创新使用 `GET /api/research/selection/:sessionId/watch?module=…&revision=…` 维持连接。文献走二进制首字节握手，其他两项用 NDJSON。旧 `/api/research/papers/selection/:sessionId` 及 watch 复用相同授权。保留资料、笔记、回执和已有配置，重载不恢复研究标签、私有读取、模型发送、历史下一轮和联网授权。

**上下文和调度。** [02 与 03](07-context.md)共用实际会话，但各持修订。取消一次状态或预览请求不撤销其他读取，切回普通记忆会使旧代失效。03 单开只读。02 下一轮许可最长 300 秒，绑定项目、进程、模型及消息，领取后不顺延。`services/api/claude.ts`、`services/api/client.ts`、`server/proxy/handler.ts` 和 `GitHubIntelligenceTool/gate.ts` 在直连、代理转换、重试和媒体回退前保留授权检查。GitHub 自动同步用现有 `CronScheduler.registerGitHubSync`，只在授权范围内生效，提醒单独开关，仅交付计数并核对 ACK。

**证据和预算。** [04、05 交给 06 的回归](07-sources.md)在同一主体、项目、普通会话下分别调用 `paperHost.withSource({sessionId, revision, expectedPicks, signal}, callback)` 与 `githubHost.withSource({sessionId, revision, epoch}, sourceIds, signal, callback)`。05 每次借用 1～64 个订阅。保留原范围与证据锚点，在回调内按原 scope 检索并复验。私有复验失败不能回读私有缓存。私有读取、GitHub 解读、科研创新模型发送分别同意。读取后、发送前模拟账户变化，上游收到 0 次请求。零预算只整理。多步、重试、并发、取消及崩溃续跑共用运行账本，缺可靠 usage 时按上限结算。已发送的内容无法追回。

**桌面。** 客户端保留 PATCH、`pinServer`、`keepalive`、外部取消和二进制选项。切服务后原请求不带旧标识重发，切回可见窗口不再触发旧会话 Git 查询。`__github__` 不落盘，`side-github-` 屏蔽预览。侧栏统一分组，选中来源、关闭和撤权入口保留。精简文献空态和资料表单，原文与完整修订可展开。修复嵌套弹窗一次 Escape 关闭两层、焦点丢失的问题。见[桌面实操与范围](07-ui-smoke.md)、[文献工作区](07-ui-library.md)和[原文核验](07-ui-brainstorm.md)。

## 性能和界面增量

先冻结研究功能，再选择与普通聊天、历史查找及桌面渲染直接相关的改动，最后复核交互和脚本。[性能目录](07-perf-selection.tsv)中 `take` 8 个、`adapt` 25 个，以统一行尾后的内容是否等同原树区分。导入方式为 24 个受检补丁、2 个新增常量、7 个手工组合。另有 7 条同名文件只保留研究集成版本。原树的构建流程、资源替换、其他状态缓存和独立试验继续保留在那里。

- [CLI](07-perf-cli.md)减少流事件分配与历史工具别名的重复遍历。160 个工具、128 个调用的合成输入中，别名读取 18,614 → 320 次。修复同一字符串切换块类型后错误复用 token 的情况，数组和工具参数仍重读。
- [历史与检索](07-perf-history.md)限制项目预览并发为 8，同一正文复用读取句柄，命中时仍核对指纹和规范记录。活动统计对同一次查询只去重一次。首行命中的提取读取量低于原文件四分之一。
- 代理转换按需加载，Chat 和 Responses 处理跨块分隔符与终态，追踪处理 Unicode 截断及不完整帧。WebSocket 重放回收已确认帧，诊断留存限制为 40 条、合计 512 KiB，不保留 GitHub 专用会话消息。断流、取消、重试、ACK 及协议回归见[复验说明](07-verification.md)。
- [桌面](07-perf-desktop.md)首片同步展示，后续合并刷新，限制不相关任务与会话刷新。236 步合成 Markdown 样本的累计待渲染字符 3,355,863 → 332,085，已完成片段数组引用变化 236 → 11。以上为工作量计数，不能换算成整轮速度。

## 已知限制和判定

| 项目 | 可用范围 | 尚缺什么 |
| --- | --- | --- |
| 普通会话 | 32 种选择组合、SDK 普通分支和专用工具隔离已过。真实 CLI 与本地服务各接回环模拟，6 类 CLI 和 3 类 Server 共 9 对冷轮，双方各 14 次请求。系统、消息、工具、缓存断点的受检字段等价，配置读取次数相同。 | [样本、资源与计量](07-baseline.md)不含热 p95。首次 Read 的普通文件差 +27 B，复测 +6 B、−3 B，只有末次定位到会话名长度。探针不能证明全部进程、所有瞬时写入均新增 0。 |
| 02、03 | 普通记忆无自动提权，管理和洞察边界、控制回执及分页通过。 | 02 旧样本自动可见 27/30，约束 6/6，111.98 秒，估计输入 28,520,406、输出 1,507,970。早期额外精读到 30/30 用了 31 次续答，另有末轮 503。不能当作自动达标。07 没有重跑十压。[洞察](07-insights-benchmark.md)完整时间阈值未测。 |
| 04、05、06 | 选集、私有复验、冲突证据、预算和取消通过本地夹具。桌面用项目路径导入、回环版本同步及查证成功。 | [规模、回放与质量](07-source-benchmarks.md)未跑完整组。真实账号、独立人工盲评、真实上传选择器、全语言和原生多窗口仍缺证据。 |
| 合入与发布 | 本地差异已覆盖 cli-core、desktop、docs、server。`check:agent-flow` 9/9，桌面局部类型诊断 0。 | 根侧 13 个诊断在基线有对应项。CLI 变动已获本地批准，远程 PR 仍遵循仓库规则。完整 `verify`、`check:persistence-upgrade` 和其他长任务、原生构建未执行。 |

05 单树的普通、临时、bare、工具热整轮 p95 曾比基线高 30.12、51.24、62.55、166.32 ms，retry 组中止。07 冷轮补了 500 重试和 404 回退。后续低干扰长测仍需对首请求、首字、整轮分别满足 `max(2 ms, 基线 p95 × 3%)`。若仍超限再用 05 归档复原对照。未放宽阈值或移除慢样本。本次计量为本地估算和模拟 usage，真实提供方调用与实付费用均为 0。

## 如何核对和回退

1. [逐文件清单](07-files.tsv)以仓库相对路径为键。`git` 是 M 或 A。`sources` 为每个来源的编号、状态和原始 SHA-256，逗号分隔。`integrated`、`perf`、`ui` 为各阶段磁盘字节的 SHA-256，`sha256` 为最终值，`blob` 为 Git 换行规范化后的对象 ID。缺失或清单自引用用 `-`。`method` 按顺序说明复制、独占补丁、重叠合并、07 自有修改、性能筛选和后续复核。`report-safety` 表示防止覆盖旧证据，`handoff-edit` 表示更新复验入口，`approval-record` 表示补记本地批准与合入后的实测。
2. 对阶段摘要，按路径字典序逐行拼接 UTF-8 的「路径、一个制表符、该阶段摘要、一个 LF」，忽略该阶段不存在的路径，然后求 SHA-256。以下时间为 2026-12-27 UTC。提交后核对使用 [inventory.ts](../../../scripts/quality-gate/research/inventory.ts) 的 `--committed`，Windows 行尾变化不影响 Git 对象核查。
3. 01～07 的原始差异按树归档在本机 `.superpowers/archives/research-20261227-137d22a/`，不提交。原始 07 对应功能提交，`research-07-integration-approved.zip` 另含批准记录。压缩包内 `status.json` 记录来源清单，`changes/` 保留原始字节。逐包核对 SHA-256 和解压内容。原 02～05 的 `artifacts/` 单独保留在本地 `ignored/`，含旧脚本与运行状态，不能随源码分发。需要复原单树时只对独立的干净基线副本按该包 A/M 恢复。性能树仍在原位置。
4. 停用先关各模块和关联标签，停止同步并关闭会话。升级前导出并备份，恢复前停止服务并保留新旧两份数据。文献库、GitHub 跟踪库和科研创新回执库各自为 SQLite v2，普通 LocalIndex 仍为 v9，文献投影格式 3。严禁把原件、笔记、回执、私有库当作派生索引删除。需回退代码时在干净副本反向应用本次集成提交，保留用户原有改动，再按[数据回退顺序](07-data.md)核对应用版本和库版本。仅回退代码不能恢复已迁移的数据或旧授权。

| 阶段 | 时间 | 路径 | SHA-256 |
| --- | --- | ---: | --- |
| 接线完成 | 14:48:08 | 375 | `6bfcc498ca4498d0788be5cf96e69aecc4f1b2baa5b118a3543ce61d6bff70d8` |
| 性能选取 | 15:07:11 | 424 | `6a1831c9e5272170d0e13066ee82483c12d84f2ae8c936eb40fecc162b914a27` |
| 桌面复核 | 16:16:57 | 439 | `422f447a0ec2349ac9bf9b10e88078b8a8d1f0e1014daf2447e6e89cbff18e68` |
