# 05 · GitHub 技术情报交接

2026-12-27，工作树 `E:/mimo/cloudspire/.superpowers/worktrees/research-05-github`，detached HEAD `137d22aef81f8be1f52b02f00799e8a86703d6c6`。只在本树实现，未切分支、提交、推送、合并或发布。可从本地桌面进入，测试只用了合成数据、离线回放与回环服务。按用户后续要求停长测、不打包 Windows 版。**核心路径通过，全仓门禁未全绿，不能据此发布。**

## 使用与授权边界

1. 在本地桌面选中已有项目会话，点侧栏 **GitHub 追踪 → 为当前会话开启**。远程桌面、手机、普通命令行和临时子会话没有该授权入口。没选会话会提示。初始状态为标准记忆，五个模块都不工作。选择 github 不打开其他模块，普通工具、提示与普通聊天没有被注入 GitHub 说明。
2. **仅本地 → 添加关注**，输入 `owner/repo`。可选仓库、Release（可选特定标签）、Issue 或 PR（正整数编号）、分支、文件、目录、依赖（如 `lib@^1.2.0`，须明确上游仓库）、研究项目（手选作品 ID、DOI 等）。另支持组织、开发者、Topic、关键词发现。仅本地读匿名公开缓存、改本地订阅，不触发 GitHub 请求。只有用户另选「公开仓库」才能匿名刷新。组织和开发者观察公开仓库列表，主题及关键词用公开仓库搜索，深入跟踪需另选仓库。
3. **私有仓库**单独选择。仅允许已有凭据能读的指定私有仓库。按受信任主机、账号稳定 ID、公私、项目及配置目录分隔。公开模式不使用登录态。通过现有 `gitPrStatusService` 的 `resolveGitHubTokenWithEnv`、GHES 主机策略和 `networkSettings` 代理发请求，凭据只进请求头，不作为查询、正文、证据、诊断或提示字段。拒绝可疑密钥、带凭据的链接、任意跳转和异常响应，不执行仓库内容。私有读取需要在线复验，列表最多 64 个稳定仓库 ID 合成一次 GraphQL 查询，暂停和冻结行只留用户自填的订阅标识以便移除。账号、项目身份或访问范围改变会终止旧授权。GitHub 服务端在闲置时撤权无法主动推送给本地，最早在下一次受控访问发现；已经外发的数据不能撤回。未做真实授权测试。
4. **刷新 / 全部刷新**立即返回任务 ID。回执列本批新增量、请求、未修改、响应正文读取字节和耗时，另列本连接累计网络使用，含授权检查。可停止、暂停、恢复、退订。退订级联清除此源历史，关闭追踪保留本地订阅和历史。切换项目、断线、关闭标签或退出撤销授权及临时解读。离开页面切回同一会话可保留授权，重启不恢复。
5. **事件流 → 核验来源**从本地固定修订重算原文区间及摘要，通过后才可再验并打开原始链接。Release 或 Issue 页面可能变动，验证说明的是已保存的片段。详情显示上周与近周贡献、关闭、发版、Star/Fork 差值和覆盖缺口。对比限同库 Release，或同路径同类型的文件快照/补丁，每页 100，二进制和缺失记录排除。主题推荐可输入用户明确选择的作品，历史简报按采集当地日或周一归档，附重要变更计数、证据和投递状态。
6. **计划与提醒**分别选择自动刷新（关、小时、日、周一）、本地日/周简报、通知（关、重要、全部）、IANA 时区与静默时段。相同起止不静默。复用现有 `CronScheduler` 的 60 秒时钟。只有本次用户授权存续且桌面在线才执行，不在重启时补发，休眠错过多次只合并一次。手动和自动刷新都不启动模型。无变更不生成空简报。系统通知仅含数量，私有解读的通用会话预览已抑制。
7. **模型解读**需再次选订阅、请求次数和总量，私有证据需专门同意。只打开窗口没有推理。发问题或 `/github-intelligence 对比近周变化` 后，现有消息流逐次询问工具授权，可拒绝、停止或结束。使用父会话选定的运行时，临时目录、隔离配置、无父历史、无附件、无通用执行工具。模型调用仅限独立解读。按最终 UTF-8 请求字节 + 1,024 的保守输入估算和硬输出上限累计，每次重试也计，单次输出上限取 8,192 及模型、用户更低限制。未知上限的协议（例如省略输出字段）拒发。总上限 12 次、1,048,576 估算 token，累计输入最多 524,288。这里是预留上界，未读取真实账单。直连在授权与实际外发之间存在跨进程时间差，托管代理在各协议转换和重试的最终发送点复验。

## 现有产品路径和取舍

- 沿 `src/tools.ts`、Skill/Workflow 注册、桌面侧栏和实际运行时检查。既有 GitHub 连接器、Git 状态/PR 查询、CLI 认证和链接打开仍按原用途工作，未新增账号体系、通用远程工具或 GitHub 写动作。已有项目内查询不提供跨刷新水位、证据快照与本地简报。正式实现复用会话、SDK 权限、插件禁用规则、密钥扫描、代理、SQLite 路径校验、调度和通知。没有依赖生成的 stub、编译开关或默认模型决定是否开启。
- 旧路径 `src/shared/taskSchedule.ts` → `src/server/services/scheduledTaskSchedule.ts` → `cronScheduler.ts` → `scheduledTaskExecution.ts` / `scheduledTaskHost.ts` 有会话投递或启动 CLI 的语义。新增 `registerGitHubSync({taskId,schedule,signal,execute})` 只接收内存中的授权回调，复用 cron 计算、时钟、超时、迁移排空、并发和撤销。旧任务不迁移为原生动作，未改原持久化任务 schema，也没有新的轮询进程。
- `LocalIndex` 通用会话索引要求会话、角色和行号。复用其 `managedDatabasePath`、忙等待和隔离规则，在专属 SQLite 存储订阅及事件，避免把私有正文写入普通会话索引。使用 SQL 主键、时间线和修订索引。本地全文片段检索有界分页，未增加后台索引器或向量模型。
- 采集串行，REST 列表每页至多 100，重建下一页地址，ETag 优先、Last-Modified 回退，304 不解正文，不能以首页 304 推断余页未变。首次 Issue/Commit 回看 14 天，后续 Issue 时间窗重叠至少一天，Commit 固定 head 并比较，Release 与标签复扫。每页事实、验证器、列表和断点同事务写入，最后一页复核首页、持久化轮询时限，最后完整事务才推进成功水位。恢复时复核仓库稳定 ID、重放上页并检查签名。改名记录稳定身份，同名替换冻结。正文 A→B→A 且发布时间不变会单列一次重新观察并保留旧证据。
- 手动任务默认总计 40 个请求，自动 20 个，单次抓取 15 秒，整批 120 秒，每页 4 MiB，每订阅每轮读取 24 MiB 门槛。私有自动提醒预留一次最终验权，独立视图、模型授权检查另计。403 区分权限拒绝与二次限流，429 / Retry-After / reset 取更晚者，无头二次限流从 60 秒指数退避。相同主机和账号在进程中共享禁发期限，单分区在 SQLite 续存；不同项目重启后的首次身份发现不能共享另一分库的记录。GraphQL 部分错误不采信。不完整、截断、强推、失去比较基线、未列出、内容屏蔽和失权有不同状态。完整列表消失只能说明本次未列出，无法确认远程删除。接口没有跨页事务快照，轮询间短暂变更、被删历史、中页并发漂移仍可能不可见。
- 先按远程结构、路径和规则标注发布、修复、破坏性变化、配置、API、依赖等。依赖只解释对应仓库的标签与用户提供的 semver 范围，未知格式显示未知。局部趋势以两次真实快照和两周可见事件估算，匿名提交作者不计入可识别贡献者。推荐以所选订阅为范围，每源至多 200、合计约 1,500 条、每仓最佳一条证据，返回前 12。显式作品关联 +68，文中作品匹配 +44，主题 +30，关键词每项 +12 至多 36，关注 +8，一周内活跃 +4，30 天维护 +8，归档 −24。Star 数不计分。相似性、替代关系和论文一致性仍需核实。
- 通知按订阅和采集轮次的稳定 ID 在事务中先领取为 `unconfirmed`，系统接受回执转 `accepted`。崩溃或回执丢失不会重投，不能保证用户看见，跨进程外部恰好一次不可保证。静默结束前复验，暂停立即移除候选，关闭通知取消本会话待发项。每批留最多 24 个优先证据 ID，单次最多领取 64 批，合并计数扣除已知相同 ID。分批、不同订阅或未留存的 ID 不能保证跨订阅逐事件去重；已退出授权的旧待发项可能保留历史 pending 状态但不会复投。

## 接口与联调

- `GET/PATCH /api/research/selection/:sessionId`。PATCH 仅接受 `{module:'github',value:boolean,expectedRevision,requestId}`。`GET .../watch?revision=...` 以 NDJSON 发 ready、changed、network、meter、notify、agentClosed、revoked。服务端 30 秒未订阅回收，桌面 10 秒未握手停止。只认有本地授权的回环桌面，含 Electron file 页面实际省略 Origin 的受限请求形式。临时 05 实现只公布 github。07 合并统一选择面时要保留其他模块状态、按模块修订校验，不要整对象覆盖。
- `/api/research/github/` 的桌面操作附 `sessionId,revision,epoch`，不带凭据参数。`GET subscriptions`，`POST subscriptions` 接受 requestId、change（follow、pause、resume、unfollow）。`POST access/preferences` 区分主机、联网及计划。`POST sync` 返回 202，`GET jobs/:id`、`POST cancel` 查看或取消。`GET/POST events`、`POST search/resolve/detail/brief/compare/recommend` 只读已授权范围。`POST ack` 是本地回执。`POST agent` 打开/结束，`tool/admit` 专属 SDK 通道，不向通用页面开放。请求限 32 KiB，冲突、过期或格式错误均拒绝，不向 UI 回显远程响应或凭据。
- 04 只共享项目 scope 算法和获准的证据。以规范化原生目录及 dev、ino 的 JSON 元组哈希生成 projectKey，以配置目录与 projectKey 的元组哈希建立 scopeId。作品 ID 只来自显式选取，05 不访问论文库。当前支持手选 ID 和匹配 README/变更片段，尚无真实 04 双向选择器，不能据此宣称论文已复现。
- 06 通过 `githubHost.withSource(scope, sourceIds, signal, async ({scopeId,source,sourceIds}, lifetime) => ...)` 借用，每次 search/readUnit 复核授权、generation 与中止信号。不能保留回调外引用。`source.ts` 导出 `createGitHubSource`，kind 为 github，固定 sourceId、unitId、revision，原文 UTF-16 区间和摘要由 01 校验，链接由同域 resolve 提供。`githubSource.fixture.ts` 的 `githubSourceFixture(scopeId)` 提供 `source()`、query、units、refs、revise()、revoke()，覆盖缺失、过期、取消和矛盾证据。
- 07 合并下列共享入口，特别是 selection、router、工具及工作流注册、侧栏、权限、代理、日志和生命周期。保持私有证据只在受控窗口可见。不得将通用 Workflow、Shell、MCP、父历史或自动批准带进该会话。集成后验证多模块组合、跨项目、真实桌面登录和打包。CLI core 合入另需维护者和 `allow-cli-core-change` 标记，05 未申请或变更仓库设置。

## 调研证据与边界

以下是 01 计划之外重新查阅的公开文档、问题、论文与源码。版本为本轮查阅的发布页或文档快照。默认分支链接会随上游更新，未将其冒充为固定发布标签。未引入这些项目的代码、依赖、第三方采集服务或付费接口。

| 来源 | 观察与决策 |
| --- | --- |
| [REST 版本](https://docs.github.com/en/rest/about-the-rest-api/api-versions)、[最佳实践](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api)、[限流](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) | GitHub.com 请求指定 2026-03-10，GHES 采用 2022-11-28，需要目标主机支持。一般匿名 60 次/小时，用户认证常见 5,000 次/小时，搜索另计。只有满足认证条件的 304 才可按官方规则免主限额，不能把零正文字节等同零成本。 |
| [Release](https://docs.github.com/en/rest/releases/releases)、[Issue](https://docs.github.com/en/rest/issues/issues)、[比较提交](https://docs.github.com/en/rest/commits/commits#compare-two-commits)、[文件](https://docs.github.com/en/rest/repos/contents) | Release 和 Tag 要分开；Issue 列表也含 PR，按仓库 ID、类型和编号识别。Compare 不分页最多 250 提交，文件只在第一页且至多 300；单提交文件分页也有上限，目录 Contents 至多 1,000 项。目录采用路径过滤的提交及补丁，不声称得到全量目录树。 |
| [Events](https://docs.github.com/en/rest/activity/events)、[Notifications](https://docs.github.com/en/rest/activity/notifications)、[Search](https://docs.github.com/en/rest/search/search)、[GraphQL](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api) | 事件窗口约 30 天、最多 300 条，有延迟；收件箱依赖用户参与及订阅，不能证明全部变更。未订阅远端通知或标记已读。搜索最多 1,000 条且可能 incomplete_results。GraphQL 连接页为 1–100，单查询 50 万节点预算，私有可见性使用最小查询及逐项校验。 |
| [GitHub CLI v2.108.0](https://github.com/cli/cli/releases/tag/v2.108.0) 与 [Release 查询](https://github.com/cli/cli/blob/trunk/pkg/cmd/release/list/http.go)，[GitHub MCP Server v2.4.2](https://github.com/github/github-mcp-server/releases/tag/v2.4.2) 与 [仓库工具](https://github.com/github/github-mcp-server/blob/main/pkg/github/repositories.go)，均 MIT | CLI 按创建时间的翻页无法发现所有历史编辑。MCP 可配置[只读](https://github.com/github/github-mcp-server/blob/main/docs/server-configuration.md)，但[限流错误丢失问题](https://github.com/github/github-mcp-server/issues/4028)提示需要保留响应头和反压语义。复用认证查询，采集器直接读取官方响应，不要求另装 CLI/MCP 服务才能公开跟踪。 |
| [Renovate 45.55.0](https://github.com/renovatebot/renovate/releases/tag/45.55.0) [数据源](https://github.com/renovatebot/renovate/blob/main/lib/modules/datasource/github-releases/index.ts)（AGPL-3.0-only）、[ETag 讨论](https://github.com/renovatebot/renovate/issues/11420)、[Dependabot v0.409.0](https://github.com/dependabot/dependabot-core/releases/tag/v0.409.0) [更新检查](https://github.com/dependabot/dependabot-core/blob/main/common/lib/dependabot/update_checkers/base.rb)（MIT） | 分开最新发布、标签和实际可解版本，保留依赖范围的解释；不解析整个锁文件依赖树或自动提交升级。 |
| [Release Monitoring API](https://release-monitoring.org/static/docs/api.html)、[Anitya 2.4.0 文档](https://anitya.readthedocs.io/_/downloads/en/stable/pdf/#page=9)（GPL-2.0）、[Argus 0.43.7](https://github.com/release-argus/Argus/releases/tag/0.43.7)（Apache-2.0） | 版本监控可以低成本发现最新标签，无法同时提供文件、PR、历史覆盖和项目级授权。Argus 本次只确认发布及许可，未独立验证 01 引用的 [#349](https://github.com/release-argus/Argus/issues/349) 原因，不据此作实现假设。 |
| [RSSHub v2026.12.27-9029.g80c0ec0](https://github.com/DIYgod/RSSHub/releases/tag/v2026.12.27-9029.g80c0ec0) [Trending 路由](https://github.com/DIYgod/RSSHub/blob/master/lib/routes/github/trending.tsx)（AGPLv3）、[失效记录 16853](https://github.com/DIYgod/RSSHub/issues/16853) 和 [17247](https://github.com/DIYgod/RSSHub/issues/17247)、[github-trending-api 解析器](https://github.com/huchenme/github-trending-api/blob/master/src/functions/utils/fetch.js)（MIT） | 非官方 HTML 选择器易变且可能附带二次请求。[社区讨论](https://github.com/orgs/community/discussions/161519)不构成正式 API 契约。使用已授权的本地样本，不展示为官方 Trending。 |
| [Huginn v2026.12.25.2](https://github.com/huginn/huginn/releases/tag/v2026.12.25.2) [RSS Agent](https://github.com/huginn/huginn/blob/master/app/models/agents/rss_agent.rb)（MIT）、[Miniflux 2.3.7](https://github.com/miniflux/v2/releases/tag/2.3.7) [响应处理](https://github.com/miniflux/v2/blob/main/internal/reader/fetcher/response_handler.go)（Apache-2.0）、[changedetection.io](https://github.com/dgtlmoon/changedetection.io) 0.71.5（Apache-2.0） | 事件 ID 去重、304 先行和局部差分都可借鉴。仅存 RSS 项 ID 会漏掉同项编辑，网页差分不能替代稳定仓库身份。 |
| [DeepRelease](https://arxiv.org/abs/2201.06720)、[SmartNote](https://arxiv.org/abs/2505.17977)、[StarScout](https://arxiv.org/abs/2412.13459) | PR 是发布说明的重要依据，摘要受到受众选择影响，Star 可能被操纵。先固定可复验内容，工作流组织引用，模型解释需要授权。未用论文指标替代产品准确率，未证明真实模型一定逐句引用。 |

## 数据、迁移与回滚

- 数据路径 `getCloudspireDir()/research/v1/<projectKey>/github/<hash(host, principal, visibility)>/tracking.sqlite`。匿名主体为 anonymous，私有为 viewer 稳定 ID。数据库身份行复核 scope。只读空项目用内存空库，首次本地变更才建文件。SQLite FULL 同步，受管路径和旁文件校验，拒绝异常链接。
- `PRAGMA user_version` 0 空库建表到 v2，合成 v1 只有本地订阅，先 `VACUUM INTO tracking.sqlite.v1.backup` 再增列建表。旧 target 未知字段及额外列保留，未知数据库版本或异常非空库拒绝。阶段 previous、pollUntil、恢复记录 restoredAfter 为可选元数据，旧记录按原算法验证。无共享 settings.json、计划任务、localStorage 持久化格式改写，跟踪标签明确排除保存与恢复。
- 回滚先关闭追踪并退出解读，等待采集终止和连接释放。07 撤除下列入口与专属新增文件，保留本地数据库供恢复。需要回到 v1 时停服后备份整组 v2 文件，校验旧备份以及归属后恢复旧库，v1 看不到升级后的事件。v0 原无库时旧客户端忽略专属路径即可。不要删除普通索引、账号设置、其他树或 01 文件。

## 完整交付清单与公共入口

以下按目录列出 **58 个新增源码/测试文件** 和本交接 `plans/research-agent/handoff/05-github.md`，另有 25 个现有文件的局部改动。忽略目录中的临时实验、日志和截图不进入产品。

- `desktop/src/pages/research/github/` 下含 `Activity.test.tsx`、`Activity.tsx`、`Controls.test.tsx`、`Controls.tsx`、`GitHubIntelligence.test.tsx`、`GitHubIntelligence.tsx`、`Panels.test.tsx`、`Panels.tsx`、`Review.test.tsx`、`Review.tsx`、`client.ts`、`useRequest.ts`。
- `scripts/quality-gate/mock-llm/` 下含 `github.ts`、`githubTransport.ts`。
- `src/server/api/research/` 下含 `github.test.ts`、`github.ts`。
- `src/server/proxy/` 下含 `handler.github.test.ts`。
- `src/server/services/` 下含 `cronScheduler.github.test.ts`。
- `src/server/services/research/github/` 下含 `agent.test.ts`、`agent.ts`、`budget.test.ts`、`budget.ts`、`database.ts`、`digest.ts`、`domain.ts`、`edges.test.ts`、`github.fixture.ts`、`githubSource.fixture.ts`、`host.ts`、`insights.test.ts`、`insights.ts`、`model.ts`、`normalize.ts`、`operations.ts`、`replay.test.ts`、`reports.test.ts`、`reports.ts`、`scope.test.ts`、`scope.ts`、`session.ts`、`source.test.ts`、`source.ts`、`store.test.ts`、`store.ts`、`sync.test.ts`、`sync.ts`、`transport.ts`、`types.ts`。
- `src/tools/GitHubIntelligenceTool/` 下含 `GitHubIntelligenceTool.test.ts`、`GitHubIntelligenceTool.ts`、`bridge.ts`、`dispatch.test.ts`、`dispatch.ts`、`gate.ts`、`review.ts`、`schema.ts`、`skill.ts`、`workflow.ts`。

### 25 处共享文件交给 07 逐项合并

| 路径 | 改动及原路径保护 |
| --- | --- |
| `src/server/router.ts` | research 下只懒加载 selection 与 github。其他 research 资源留给 07。 |
| `src/server/index.ts` | 仅本地 SDK 身份开放 tool、admit、受控代理；专属 SDK/WS/会话接口检查回环与来源，拒绝跨端恢复；迁移和关机关闭解读。 |
| `src/server/services/conversationService.ts` | 在组装参数、启动、投递、请求许可、控制、SDK 认证与回复、保留/重放、子会话退出点检查临时会话。禁止嵌套或自动投递，隔离环境，不保留该通道 SDK 回放和错误预览。 |
| `src/server/ws/handler.ts` | 局部接入本地消息白名单、用户轮次、一次性许可、取消和最后连接退出。提取只读 runtime 快照，不为此生成对话标题。 |
| `src/server/proxy/handler.ts` | 可选按次发送回调随现有网络配置穿过六条协议处理路径、兼容重试和媒体回退，仅专属请求禁用追踪/正文诊断。普通代理仍用 fetch。 |
| `src/services/api/client.ts` | 仅专属启动加载 dispatch，最终发送前做模型预算和权限复核。 |
| `src/server/services/cronScheduler.ts` | 同一时钟的显式原生注册、调度、注销、DST 去重、在途任务和迁移停止。只注册 GitHub 时不加载持久任务。 |
| `src/tools.ts`、`src/constants/tools.ts` | 基础注册、过滤和合并都隔离专属工具集，保留拒绝规则，并禁止通用子 Agent 继承。 |
| `src/skills/bundled/index.ts`、`src/utils/workflows/bundled/index.ts` | 仅专属 Skill 和固定 `github-weekly-review` 脚本，禁项目同名覆盖，不暴露可任意执行的工作流。 |
| `scripts/quality-gate/mock-llm/index.ts` | 注册可单独复现的 mock-github-review。 |
| `desktop/src/api/client.ts` | 新增可选 pinServer、keepalive 与 PATCH，固定本地连接，禁止重定向、诊断上传、缓存及切服恢复。 |
| `desktop/src/components/layout/Sidebar.tsx`、`ContentRouter.tsx`、`TabBar.tsx`（同目录） | 本地导航、懒加载、保留父会话、标签图标及翻译。 |
| `desktop/src/stores/tabStore.ts`、`desktop/src/stores/tabClose.ts` | __github__ 是临时专用标签，排除普通会话持久化、恢复及关闭流程。 |
| `desktop/src/lib/desktopNotifications.ts`、`desktop/src/lib/desktopNotifications.test.ts` | 专属解读不发普通会话内容通知，单独获准的计数通知仍走原渠道，含回归。 |
| `desktop/src/i18n/locales/en.ts`、`zh.ts`、`zh-TW.ts`、`jp.ts`、`kr.ts`（同目录） | 每种语言 206 个 research.github 键，含加载、空、失败、关闭、来源、权限、预算和范围。 |

### 01 冻结副本，禁止作为 05 再交付

已从 01 指定目录核对 SHA-256，下列 6 个未跟踪副本没有本地改动。合入只取 01 的版本。

```text
src/services/research/evidence.test.ts 1356404458D570FDB6BE85115165BCED4B01E45DB85AE57F081E9DCE50B3067B
src/services/research/evidence.ts 19D46E2300ED09E9A183E29C4113D01FA2E1D543825A948E0E4A4EA85E5F755B
src/services/research/run.test.ts A4D53E9F818353AD55E4F1A85B593B182C9E2AFF35FFE07D849A439A03BB9A94
src/services/research/run.ts FB422FDC68F81A7DED8C5C1F8668D4403882D2A688CC8026D4B94DD86E76A981
src/shared/research.test.ts BDB1075E3D7FA7758BFE5ACFF6E41773FA405DB802046A7A9DDA5219F69388C1
src/shared/research.ts 383C6B976DD5C05AAB7295D6478FE75FBD8DB002CAA719C49172E03F52F03777
```

## 验证和复现

均在上述工作树，Windows PowerShell、Bun 1.5.0、Node 22.21、Vitest 3.2.4。部分仓库门禁使用 Bun 1.4.3、jq 1.8.2 和 Git Bash。先在独立进程中清空凭据类环境变量，用临时 HOME、USERPROFILE、CLAUDE_CONFIG_DIR、XDG_*、APPDATA、LOCALAPPDATA、GH_CONFIG_DIR、TEMP/TMP、GIT_CONFIG_GLOBAL，并设置 BUN_OPTIONS=--no-env-file、BUN_CONFIG_NO_INSTALL=1、CLOUDSPIRE_SKIP_DOTENV=1、DISABLE_TELEMETRY=1、CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1。服务测试内再建仓库 sandbox，供应商及 GitHub 全为合成夹具。命令不可在真实用户配置上直接执行。

```powershell
bun --no-env-file test --timeout=20000 --max-concurrency=1 ./src/server/services/research/github/ ./src/server/api/research/github.test.ts ./src/tools/GitHubIntelligenceTool/ ./src/server/proxy/handler.github.test.ts ./src/server/services/cronScheduler.github.test.ts
bun --no-env-file run --cwd desktop test --run --maxWorkers=1 --testTimeout=15000 src/pages/research/github/ src/lib/desktopNotifications.test.ts
$env:CLOUDSPIRE_GITHUB_REPLAY_BENCH='1'
bun --no-env-file test --timeout=35000 ./src/server/services/research/github/replay.test.ts
$env:CLOUDSPIRE_GITHUB_REPLAY_BENCH=$null
bun --no-env-file run scripts/quality-gate/mock-llm/index.ts --only mock-github-review
bun --no-env-file run check:impact
```

- **最终聚焦** 服务端/工具/调度 15 文件 112 通过、2,151 断言、7.03 秒。桌面 6 文件 45 通过、22.41 秒。其后仅把测试数组的字符串类型收窄为常量。05 新增服务侧 46 文件及桌面相关 13 文件定向 TypeScript 语义检查分别 0 诊断。旧任务相关两组回归早期 52 和 59 通过。01 冻结契约 18 通过、192 断言。早期桌面邻域 15 文件 467 通过，旧快照结果不与最终数字相加。
- **10,000 Release 回放** 110 页，同时间戳、20% 乱序、追加 10% 重复；第 14 页 429、第 31 页 503、两次重开文件库和独立运行时，通知领取后又重启。共读取 11,002 条，写入 10,002，含仓库和标签各 1，10,000 个 Release ID、原文和链接逐一核对，完整区间漏记/重复入库均 0。权限及证据另抽样 100 项。断点和失败期水位未越过，禁发期 0 请求，暂停后 0 读取新增，模型/上下文预算 0。冷时 1,672.75 ms，六批各 15/20/24/24/24/18 次，共 125 请求、11 次 304、2,630,525 B。相比旧 120 请求增加 5 次恢复身份复核。SQLite 文件 10,690,560 B。
- **热态** 为独立测量将单批测量上限设为 128，产品仍为手动 40/自动 20。预热 10 加 50 轮，每次 113 个 304、正文读取和新入库均 0。p50 / p95 / 最大 73.44 / 82.63 / 392.89 ms。冷热与验证共 6,905 次模拟调用，CPU 用户/系统 2.016 / 2.797 秒，峰值 RSS 139,080 KiB，增量 85,831,680 B。这是本地回放，不含真实公网 RTT。历史简报 SQL 改用索引驱动的 ID 查找，开发期同一明细样本约从 19,184 ms 降到 33.52 ms，不能外推到真实用户库。
- **关闭对照** `artifacts/05-gate-probe/run.ps1` 与同目录 README 保留脚本和分组结果。真实 CLI 对 HEAD，各组 1 冷、10 预热、50 正式交替。普通、临时、bare、工具四组每侧 307 请求、921 缓存断点、32,564,774 B 正文（剔除 metadata，归一化随机路径和标记后），system 5,978,543 B、tools 22,179,924 B、messages 4,379,598 B 一致。实际仅加载 gate，未加载 dispatch，无新增模型请求、研究目录或索引写入。冷转译缓存多 8 个文件 22,281 B。最终一轮耗时约 196 秒，retry 组应用户要求中止，先前 5 组 429 请求的结果不替代这次复核。

| 关闭态场景 | HEAD 整轮 p50 / p95 / 最大 ms | 本树整轮 p50 / p95 / 最大 ms | p95 增量 / 目标上限 ms |
| --- | --- | --- | --- |
| 普通 | 49.62 / 183.97 / 2533.82 | 45.07 / 214.09 / 374.90 | +30.12 / 5.52，超标 |
| 临时 | 28.79 / 123.75 / 444.13 | 27.86 / 174.99 / 440.48 | +51.24 / 3.71，超标 |
| bare | 30.92 / 138.87 / 358.53 | 42.17 / 201.42 / 288.84 | +62.55 / 4.17，超标 |
| 工具 | 59.11 / 159.97 / 865.89 | 68.55 / 326.29 / 872.68 | +166.32 / 4.80，超标 |

本机有并发负载，普通首字 p95 129.80→147.66 ms，工具首请求 98.24→90.50 ms、整轮明显波动。4 次 GitHub gate 本地微测约 1.1–2.1 微秒；2,400 次空 MCP 工具装配仍发生 4,800 次原有配置读取，45 次 >2 ms 的样本中有 29 次耗时过半在读取。无法确定全部尖峰原因。07 可独立评估 `src/services/mcp/config.ts` 空输入提前返回，非空仍需实时校验撤权。05 未改变共享 MCP 行为，未宣称延迟达标。

- **真实跨进程离线冒烟** `mock-github-review` 通过，真实 CLI、WS 和模拟供应商。打开解读 0 次推理；实际问答 5 个回环请求，正文 97,835 B，预留输入 102,955，总量 143,915，工具仅 GitHubIntelligence，3 次批准 1 次拒绝。验证证据和退出销毁。`artifacts/agent-e2e/github-review/review-metrics.json` 有指标。
- **桌面** 本树忽略目录 `artifacts/05-browser` 有离线脚本、截图。可用 `node artifacts/05-browser/build.mjs` 和 `bun --no-env-file artifacts/05-browser/run.ts all` 复现。只构建测试所需前端组件，调用预装 Electron 42.7.0，不打包 Windows。真实 Sidebar、TabBar、ContentRouter、页面、API、权限输入、CLI、WS，测试壳替换启动配置、通知和外链出口。最新 34.51 秒通过，模拟 GitHub 7 请求，公开模式 0 凭据检查，批准解读才产生 2 次回环模型请求。键盘开启、关注/刷新、回执、证据、对比、主题、历史、语言与主题切换、批准、暂停/恢复、关闭均走通，退出授权失效，1 条计数通知及 ACK，0 外部请求。曾发现通用会话预览额外产生 2 条通知，已在现有通知入口修复并复验。退出有 CLI 已自行结束后的 taskkill 回退日志，未观察到续发。未实测真实操作系统通知、浏览器打开 GitHub、GitHub.com、GHES 或真实模型。
- **产物位置** 本树 `artifacts/05-test` 有 module-final、github-ui-release、replay-final、ui-smoke-10、impact-final、strict-module-2、strict-page 等日志。仅作为当前工作树的补充证据，独立源码测试与本交接可移交。

## 全仓状态和剩余风险

- `bun run check:impact` 最终扫描 90 文件，39.49 秒，CLI core、desktop、server，3,277 个外部依赖文件，选中 10 项。报告明确阻止无维护者批准的 CLI 核心合入。`check:agent-flow` 9 通过（19.33 秒）。先前 `check:persistence-upgrade` 通过（418.58 秒）、`check:provider-contract` 46 套通过（281.23 秒）。后续补了可选断点字段、恢复记录及专属模型发送检查，只复测相关短用例，未重跑这两套长测。
- `check:policy` 605 通过、1 跳过、3 失败（约 1,340 秒）。domain 正则导致源码扫描器失步已修正，改动范围的 .ts 文件静查无失步/死导入。超 3,000 文件工作流夹具单测已在默认时限下复测通过。全库植入死导入检查曾超时，未重跑。`check:chat-contract` 第一阶段 WS 166 通过，第二阶段 137 通过、2 条合成 Git 夹具超 5 秒；两条单独重测默认时限下 2 通过（4.41 秒），第三阶段未运行，整套仍未通过。
- 额外 `check:desktop-ui-smoke` 两次失败，首次浏览器 open 超时，改用隔离 Chrome 后普通模拟与 Write 回放均等待权限框超时。不能拿 05 的专用 Electron 通过代替通用门禁。`check:native` 进行到本地 Rust 测试时按用户要求中止，未进入 Windows 打包。`check:desktop`、`check:server`、`check:agent-e2e` 全套、`check:coverage` 和全量 verify 未完成或未运行，用户已明确不要长测。未向主目录、兄弟树或远程提交任何改动。

## 最终复核

- 已分别复核 `git diff --check`、`git diff` 和 `git status --short -uall`。25 个修改文件，65 个未跟踪文件（58 个本模块代码/测试、1 份本文、6 个 01 副本），暂存为空。65 个新增文件分别做了空白检查、清单与 SHA-256 记录，64 个本次涉及的策略范围 .ts 文件未检出失步或死导入，5 种语言键集合相同。
- 已清理本次临时 HOME、Rust 构建、前端临时 bundle 和未使用的打包副本。保留本树的本地依赖、复现脚本、日志、离线实验和截图。独立 05 的选择面和 04/06 的接口仍需 07 统一装配。
