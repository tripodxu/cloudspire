# 七个对话的文件所有权与接力顺序

**一个写代码的对话独占一个 worktree。** 01 已复用 `research-agent`，02～05 的独立工作树与交接文件均已就位。先开 06，用 04、05 的读取契约及实际离线夹具开发。06 交接后再开 07，在独立目录完成真实宿主联调与全局验收。两份提示词都包含创建或复用工作树的步骤。

| 对话 | 专用目录（均在 `E:/mimo/cloudspire/.superpowers/worktrees/`） | 输出或可复制提示词 |
| --- | --- | --- |
| 01 总体架构 | `research-agent`（已有） | 本目录 00～05、六份提示词、冻结的 6 个 TS 文件 |
| 02 Billion Context | `research-02-context` | [开工提示词](prompts/02-long-context.md) · `handoff/02-context.md` |
| 03 DSH Context | `research-03-insights` | [开工提示词](prompts/03-context-insights.md) · `handoff/03-insights.md` |
| 04 文献管理 | `research-04-library` | [开工提示词](prompts/04-library.md) · `handoff/04-library.md` |
| 05 GitHub 追踪 | `research-05-github` | [开工提示词](prompts/05-github.md) · `handoff/05-github.md` |
| 06 Research Brainstorm | `research-06-brainstorm` | [开工提示词](prompts/06-brainstorm.md) · `handoff/06-brainstorm.md`，依赖 04、05 的检索与复验契约 |
| 07 全局集成 | `research-07-integration` | [开工提示词](prompts/07-integration.md) · `handoff/07-integration.md`，统一装配与验收 |

交接文件均在**各自树的** `plans/research-agent/handoff/` 下。读取其他对话的交接用兄弟树绝对路径，禁止在别人目录写入。新树只能继承基线提交。01 的六份计划和未提交的源文件不会自动出现。开发者从 01 只读计划，同时按下节复制固定版本的源码和测试到本树。若有同任务的既存树但路径不同，先核对任务归属、git common dir 和基线，复用那个目录并向 07 记录实际路径，不能再创建第二个同任务树。

## 从未提交的 01 启动

先在 01 只读检查 [架构](01-architecture.md)、[契约](02-contracts.md)、[数据](03-data-model.md) 和 [验收](05-acceptance.md)。下面的 PowerShell 由后续对话自己执行。先设字符串 `$dialog = '02'`（按任务改为 03、04、05、06 或 07），再运行代码。脚本在固定基线建 detached 工作树，经过两轮校验仅复制不存在的公共文件。已有不同内容会停在同步步骤，不得强制覆盖、清空或重置。已有依赖可由 Bun 向上解析，桌面与适配器测试使用各树自己的锁文件和依赖，禁止改主目录依赖或复制凭据。没有分支需求，无须创建分支。

~~~powershell
$ErrorActionPreference = 'Stop'
$primary = 'E:\mimo\cloudspire'
$trees = Join-Path $primary '.superpowers\worktrees'
$architecture = Join-Path $trees 'research-agent'
$baseline = '137d22aef81f8be1f52b02f00799e8a86703d6c6'
$names = @{
  '02' = 'research-02-context'
  '03' = 'research-03-insights'
  '04' = 'research-04-library'
  '05' = 'research-05-github'
  '06' = 'research-06-brainstorm'
  '07' = 'research-07-integration'
}
if (!$names.ContainsKey($dialog)) { throw 'Set $dialog to the assigned two-digit number' }
$target = Join-Path $trees $names[$dialog]
git -C $primary status --short
git -C $primary worktree list --porcelain
if ((git -C $architecture rev-parse HEAD) -ne $baseline) { throw 'Reconcile architecture base first' }
if (!(Test-Path -LiteralPath $target)) {
  git -C $primary check-ignore -q -- ".superpowers/worktrees/$($names[$dialog])/"
  if ($LASTEXITCODE -ne 0) { throw 'Worktree folder is not ignored' }
  git -C $primary worktree add --detach $target $baseline
  if ($LASTEXITCODE -ne 0) { throw 'Worktree creation failed' }
}
if ((git -C $target rev-parse --show-toplevel) -ne $target.Replace('\','/') -or
    (git -C $target rev-parse HEAD) -ne $baseline -or
    (git -C $target rev-parse --path-format=absolute --git-common-dir) -ne
    (git -C $architecture rev-parse --path-format=absolute --git-common-dir)) {
  throw 'Existing directory or baseline differs. Preserve it and review first.'
}
Set-Location -LiteralPath $target
git status --short
$files = [ordered]@{
  'src/shared/research.ts' = '383C6B976DD5C05AAB7295D6478FE75FBD8DB002CAA719C49172E03F52F03777'
  'src/shared/research.test.ts' = 'BDB1075E3D7FA7758BFE5ACFF6E41773FA405DB802046A7A9DDA5219F69388C1'
  'src/services/research/evidence.ts' = '19D46E2300ED09E9A183E29C4113D01FA2E1D543825A948E0E4A4EA85E5F755B'
  'src/services/research/evidence.test.ts' = '1356404458D570FDB6BE85115165BCED4B01E45DB85AE57F081E9DCE50B3067B'
  'src/services/research/run.ts' = 'FB422FDC68F81A7DED8C5C1F8668D4403882D2A688CC8026D4B94DD86E76A981'
  'src/services/research/run.test.ts' = 'A4D53E9F818353AD55E4F1A85B593B182C9E2AFF35FFE07D849A439A03BB9A94'
}
foreach ($file in $files.Keys) {
  $from = Join-Path $architecture $file
  $to = Join-Path $target $file
  if ((Get-FileHash -LiteralPath $from -Algorithm SHA256).Hash -ne $files[$file]) {
    throw "Contract source changed: $file"
  }
  if ((Test-Path -LiteralPath $to) -and
      (Get-FileHash -LiteralPath $to -Algorithm SHA256).Hash -ne $files[$file]) {
    throw "Keep local changes and reconcile: $file"
  }
}
foreach ($file in $files.Keys) {
  $from = Join-Path $architecture $file
  $to = Join-Path $target $file
  if (!(Test-Path -LiteralPath $to)) {
    [System.IO.Directory]::CreateDirectory([System.IO.Path]::GetDirectoryName($to)) | Out-Null
    [System.IO.File]::Copy($from, $to, $false)
  }
  if ((Get-FileHash -LiteralPath $to -Algorithm SHA256).Hash -ne $files[$file]) {
    throw "Copy mismatch: $file"
  }
}
bun --no-env-file test ./src/shared/research.test.ts ./src/services/research/
if ($LASTEXITCODE -ne 0) { throw 'Verify local dependencies and contract suite before integration' }
git status --short -uall
~~~

固定摘要针对这次交接的原始文件字节，包括行尾。若 01 公共层后来获准提交，可让新工作树直接基于指定的公共提交并核对契约版本，不再照搬旧 SHA。已有工作树仍保留本地修改，先比差异再同步。不要为了共享成果自行 commit、stash、改 git 索引或覆盖用户状态。

## 写入边界

表内新目录是约定的所有权前缀，实施时遵循最近的 AGENTS.md 和已有目录组织。测试、同名 API 客户端和模块局部组件归相同所有者。不要为满足路径而增加空目录或占位导出。

| 对话 | 模块专属文件与既有接入点 | 必须交出的接口与禁区 |
| --- | --- | --- |
| 01 | `src/shared/research{,.test}.ts`、`src/services/research/{run,evidence}{,.test}.ts`、这六份文档与 prompts | 仅契约、权限前置检查、预算、证据校验。无业务写入，无注册及开关界面。02～06 只读冻结副本 |
| 02 | `src/services/research/context/`、`src/server/services/research/context/`、`src/server/api/research/context.ts`、`src/tools/ResearchContextTool/`。唯一可改 `src/query.ts`、`src/QueryEngine.ts`、`src/cli/print.ts` 的研究上下文生命周期。独占 `desktop/src/pages/MemorySettings.tsx` 内模式入口和拆出的专用组件 | 管会话模式、召回、恢复、命令回执、状态和事件。复用 sessionStorage、toolResultStorage、compact，有必要才作兼容扩展并单列差异。不能用 stub 代替运行钩子，不接管统计 UI |
| 03 | `src/server/services/research/insights/`、`src/server/api/research/insights.ts`、`desktop/src/components/chat/ContextUsageIndicator.tsx`、`ContextUsageDetails.tsx`、`desktop/src/stores/contextUsageStore.ts` 及自己的详情页。仅此对话按需扩展 `src/utils/analyzeContext.ts` 的统计 | 读取现有 inspection、trajectory 与 02 事件，写操作完全交给 02 的命令服务。没有引擎时普通统计可用，管理不可用。不能改 02 的运行循环、原文或记忆设置 |
| 04 | `src/server/services/research/library/`、`src/server/api/research/papers.ts`、`src/tools/ResearchLibraryTool/`、`desktop/src/pages/research/library/`、`desktop/src/components/research/library/`。按需兼容扩展 `desktop/src/components/workspace/surfaces/document/PdfViewer.tsx` | 导出 `createPaperSource`、带页锚的检索/原文复验、离线夹具和版本说明。不能写 05 订阅、06 工作流或通用索引架构 |
| 05 | `src/server/services/research/github/`、`src/server/api/research/github.ts`、`src/tools/GitHubIntelligenceTool/`、`desktop/src/{pages,components}/research/github/`。独占研究采集所需 `src/shared/taskSchedule.ts`、`src/server/services/{cronScheduler,scheduledTaskExecution,scheduledTaskHost}.ts` 的最小兼容扩展 | 导出 `createGitHubSource`、固定修订的事件与复验夹具。只新增可区分、默认关闭、零模型的原生采集动作，验收旧任务重放。不得把普通计划任务改成新动作、另开常驻进程或写论文库 |
| 06 | `src/server/services/research/brainstorm/`、`src/server/api/research/brainstorm.ts`、`src/utils/workflows/bundled/` 下独立的 brainstorm 文件、`desktop/src/{pages,components}/research/brainstorm/` | 工作流通过注入的端口读选中证据。保留 deep-research 行为。不能修改 04/05 存储、擅自开启来源或更改公共预算 |
| 07 | 负责最终的选择持久化与跨进程传递、公共注册、索引迁移、合并翻译与回归。接收 01 契约变更提案，串行处理 | 统一 `GET/PATCH /api/research/selection/:sessionId`，合并唯一受信宿主，核对版本和每个实际调用点。不能整文件替换共享入口或按最后写入者覆盖 |

### 共享入口的最小例外

以下文件由 07 统一装配。**在各自工作树内**，02～06 可为本模块加入必要且可单独识别的注册语句、读取选择的接线和测试，端到端走真实入口。遵守 desktop 同次接线和五语言规则。不要编辑对方模块、预埋其他模块的开关、全文件格式化或各写一套共享宿主。在交接的“共享差异”逐项列出路径、符号或锚点、必要性、依赖、关闭行为和验证命令。

- 注册面包括 `src/tools.ts`、`src/skills/bundled/index.ts`、现有 Workflow 注册点、`src/server/router.ts`、服务器启动、会话控制桥、Settings 路由、`desktop/src/components/layout/{ContentRouter,Sidebar}.tsx`、`desktop/src/stores/tabStore.ts` 等。只用本模块前缀和按需导入。五份 `desktop/src/i18n/locales/{en,jp,kr,zh-TW,zh}.ts` 使用 `research.context`、`research.insights`、`research.library`、`research.github`、`research.brainstorm` 分区。
- 独立树先在本模块真实用户入口传递本项意图、应用 v1 快照，只允许改自己的字段。初期可用本会话选择，不要求跨重启记住开关。需要持久化的模块配置在自己的命名空间做迁移，不能各改全局 schema。07 汇总时去掉重复装配，保留单独关闭、撤销及重启语义。
- 通用 `src/server/services/localIndex/` 的建表、版本号、worker 协议、全局迁移入口由 07 独占。模块提供投影生成和增量适配器，原型先走已支持且语义正确的查询或模块内有界直接读取。不能伪造会话来喂搜索，也不能为实验建第二个常驻检索器。必要公共变更写出依赖、测试和无索引路径，不宣称未接通的索引已验收。
- 02 和 03 可同时开发。03 用 02 契约做测试替身，产品只能请求真实服务，缺失时明确说明原因。02 输出 API 版本、样例和回执测试，07 必须用两者真实联调。04、05 各自给出正例、撤权、旧修订、分页、限流或不完整页夹具。06 据此开发，实际联调由 07 完成。

## 无提交集成程序

1. 逐树记录 `git rev-parse HEAD`、`git status --short -uall`、`git diff HEAD --stat` 和交接文件中的交付清单。只在所有者标明已完成的快照上集成，变动时重新校验。先核对 01 的六个 SHA-256，其他树里的相同副本一律跳过。注意 `git diff` 看不到未跟踪文件。
2. 07 用本页脚本准备自己的树。把 01 的计划及 prompts 按清单复制到 07。依次接入 02 → 03、04 和 05 → 06。独占的已跟踪文件按清单导出补丁，在 07 检查后再应用。示例中 `$ownedPaths` 只含已逐项审核的仓库相对路径，`$delta` 位于 07 的临时目录且尚不存在。不要让 PowerShell 重编码补丁。

~~~powershell
if (!$ownedPaths -or (Test-Path -LiteralPath $delta)) { throw 'Check patch input and destination' }
git -C $owner diff --binary --output=$delta HEAD -- $ownedPaths
if ($LASTEXITCODE -ne 0) { throw 'Patch export failed' }
git -C $integration apply --check $delta
if ($LASTEXITCODE -ne 0) { throw 'Resolve the overlap in the integration tree' }
git -C $integration apply $delta
if ($LASTEXITCODE -ne 0) { throw 'Patch apply failed' }
~~~

3. 用 `git -C $owner ls-files --others --exclude-standard` 对照交接清单，仅对新增普通文件在 07 校验路径、父目录、目标缺失后复制，按源和目标 SHA-256 双向核对。不得复制 .git、依赖、密钥、用户配置、临时数据库、日志、构建物和未列明文件。共享入口逐段人工组合，迁移版本一次分配，清点工具和翻译无重复。
4. 每接入一项运行本项的关闭路径与聚焦测试。最后跑 [验收矩阵](05-acceptance.md)，覆盖 CLI、桌面、API、工具、工作流、重连和删除。未满足的能力保留关闭并列明缺口，禁止用不可达的 UI 掩盖失败。保留所有者原树用于对照和回退。没有额外授权时，07 也不提交、不推送、不合并到 main、不清理别人的树。

## 交接内容

每份交接写明实际路径、基线 SHA、契约摘要、调研原链与版本、取舍和许可证、做到了什么、如何在产品里打开和退出、所有变更（含新增文件与共享差异）、接口与迁移、精确复现命令、通过/失败/跳过/未跑、样本量与资源、对其他模块的请求和仍未完成的场景。避免只报“已接入”或只附截图。01 的交接由本目录 00～05 合成，当前验证状态见 [05](05-acceptance.md)。
