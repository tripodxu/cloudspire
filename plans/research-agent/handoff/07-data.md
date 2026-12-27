# 07 数据兼容、备份与回退

**停用研究功能可以保留全部资料。** 先停止运行、关闭文献库和 GitHub 连接、退出科研创新，再关闭洞察并切回普通记忆。遇到不兼容版本时，保留文件和报错，先核对备份。回退应用无须清空研究目录、删除文献或重写数据库版本号。

以下以 `H` 表示 [getClaudeConfigHomeDir()](../../../src/utils/envUtils.ts) 实际配置根目录，`C` 表示 `H/cloudspire`。文中的名称均针对 07 工作树。目录 `research/v1`、接口 v1、SQLite 的 `user_version` 和可重建投影的格式号各自独立。

## 数据归属与旧版兼容

[统一选择](../../../src/server/services/research/selection.ts)按本机身份、项目、会话文件和会话 ID 管理内存状态。[选择协议](../../../src/shared/research.ts)的缺失项采用普通记忆及其余四项关闭。无效或未来格式的整份选择回到默认值。保留原桌面设置和普通记忆偏好，不给共享 `settings.json` 添加研究版本标记。[文献与 GitHub 临时标签](../../../desktop/src/stores/tabStore.ts)不随标签布局恢复。重启后重新选择，旧修订、watch、下一轮许可、私有读取、定时任务和模型发送授权均不能靠恢复文件重新取得。

| 模块 | 位置及内容 | 读取、升级和限制 |
| --- | --- | --- |
| 02 上下文 | `C/research/v1/<范围摘要>/context/<会话摘要>.json` 和同名 `.<摘要>.receipts`。范围绑定工作目录、Git 工作树及 HEAD、配置和会话路径。只存标记、引用、事件和幂等回执，原对话与外置工具结果仍在原处。 | [control.ts](../../../src/services/research/context/control.ts)、[ledger.ts](../../../src/services/research/context/ledger.ts) 读取缺省或 v0 时在内存补成 v1。第 4,097 条回执触发分段，v2 清单保留 v1 活跃数据，每个满段 4,096 条。加锁、核对旧摘要、先写分段再原子发布清单，保留扩展字段。段缺失、被改或版本不识别时拒绝载入，不能将清单单独还原或改回 v1。 |
| 03 洞察 | 只读 `H/projects/<项目目录>/<会话>.jsonl` 及同级 `<会话>/subagents/` 内的子记录和元数据。无独立 SQLite、持久化游标或新的会话格式。 | [access.ts](../../../src/server/services/research/insights/access.ts)、[stats.ts](../../../src/server/services/research/insights/stats.ts) 用已就绪的 LocalIndex 列举至多 100 个会话，再复核规范文件。统计缓存仅保留最近两个授权的数值汇总，30 秒过期，撤销即清。索引未就绪时汇总不可用。涉及记忆的应用操作仍经 02 的许可与修订检查。 |
| 04 文献 | `C/research/v1/<项目键>/papers/library.sqlite`。题录、笔记、托管 PDF、外部文件映射、解析单元、合并历史和回执都受保护。库内独立保存证据范围。 | [storage.ts](../../../src/server/services/research/library/storage.ts) 当前 v2。无文件的只读请求使用内存库。空库可初始化，未标版本但已有表等对象的库拒绝接管。v1 仅支持无附件的旧版记录，在事务内保留 `legacy` 原记录和扩展字段，转换失败回滚。未来版本拒绝打开。`legacy` 随对应记录删除，不能代替整库备份。 |
| 05 GitHub | `C/research/v1/<项目键>/github/<主机、主体和可见性摘要>/tracking.sqlite`。存订阅、事件正文、校验信息、断点、限流、简报投递状态与回执。 | [database.ts](../../../src/server/services/research/github/database.ts) 当前 v2。已有 v1 订阅表增列并保留未知列，核对分区身份。空读无文件时走内存库。自动同步、通知和访问方式保存在[当前连接](../../../src/server/services/research/github/session.ts)。暂停保留数据，取消订阅会级联移除该来源的相关记录，回退时优先暂停。 |
| 06 科研创新 | `C/db/brainstorm-receipts.sqlite` 保存运行与命令回执、范围和输入摘要、截止时间、预算、用量及预留。06 不把问题、原文、模型答复或人工编辑后的报告写入回执库。报告只保留在当前连接的内存中，需要留档时单独导出。 | [receipts.ts](../../../src/server/services/research/brainstorm/receipts.ts) 当前 v2。v1 缺少证据绑定，升级后旧版运行中、已停或失败的任务标记为已撤销。v2 未过期任务重启后需重新授权并提供相同输入。[未结预扣](../../../src/server/services/research/brainstorm/budget.ts)按上限计入已用额度，不重置预算或延长期限。 |

05、06 从有效 v1 文件升级时，如同目录的 `tracking.sqlite.v1.backup` 或 `brainstorm-receipts.sqlite.v1.backup` 尚不存在，先用 `VACUUM INTO` 生成副本，再在事务内迁移。两者均拒绝高于 v2 的库和已有表但版本为 0 的库。若同名备份已存在，不能假定它是最近一次升级前的快照。文件名中的摘要及 SQLite 的删除选项不提供静态加密，含私有正文的库、导出和备份都需限制访问。

## LocalIndex 与迁移隔离

- [普通索引](../../../src/server/services/localIndex/config.ts)使用 `C/db/index-v1.sqlite`。[迁移序列](../../../src/server/services/localIndex/migrations.ts)仍止于 v9 的 `activity_usage_records`。07 对 [activityIndex.ts](../../../src/server/services/localIndex/activityIndex.ts) 的优化只改查询。04、05、06 的 v2 各自在不同文件内生效，没有占用 LocalIndex 的迁移号，也没有把三者的资料库接到普通聊天索引。
- 04 复用 LocalIndex 开关。在文献库内重建目录和全文投影，当前 `projectionFormat=3`。投影缺失、旧版或关闭时可回读规范单元。显式重建只替换 `catalogue`、`projection` 两张派生表，保留文献、文件映射和回执。普通索引的[隔离恢复](../../../src/server/services/localIndex/recovery.ts)限定于 `index-v1.sqlite` 及其伴随文件，不可对整个 `C/db` 或研究目录执行同类清理。
- [数据库路径检查](../../../src/server/services/localIndex/managedDatabasePath.ts)覆盖主文件及 `-wal`、`-shm`、`-journal`，拒绝不安全链接。[迁移维护](../../../src/server/migrationMaintenance.ts)期间研究入口拒绝新工作，跟踪在途操作。各库独立提交，没有跨库的单次事务。

## 升级与安全回退顺序

1. **升级前**，先导出仍需要的 06 报告。已有文献库可另做[整库备份](../../../src/server/services/research/library/backup.ts)或[分段备份](../../../src/server/services/research/library/archive.ts)，题录导出不能恢复附件和笔记。单独保留外链 PDF 原件。若当前版本已不能打开某个库，跳过应用内导出，先保全现有文件。
2. **停写后备份**，关闭相关桌面、CLI 与本地服务，确认没有其他写入者。将配置根目录及必要外部原件复制到受控的新位置，保留目录结构、项目身份、会话原文、账本所有分段、数据库和存在的伴随文件。核对清单、大小及校验值，保留原始快照。不要单独复制仍在写入的 SQLite 主文件。
3. **升级核验**，用隔离副本检查版本和份数，打开后抽查笔记、引文页码、托管原件、订阅及剩余额度。首次打开已有库就可能触发迁移。项目键和身份绑定可能因移动目录或换账号而改变，遇到不匹配时停止，保留原件，不手改范围或强行共用私有分区。
4. **需要降级时**，先关闭研究功能并另存升级后的新数据。用匹配旧版本的升级前快照在独立位置验证旧应用，确认可读后再切换。禁止把旧主库和新日志拼接，不能通过降低版本号、清空库或删除用户文件修复。文献归档只恢复到空的独立目标库，校验完成后再由用户明确重绑字节一致的外链。没有兼容快照时保留当前数据与可读取它的版本，先停止相关功能。

## 07 证据边界

- 本次复现 04 读取已有 `papers` 表但版本为 0 的库时仍会初始化。修复后读和创建两条路径均拒绝，文件逐字节不变。含空库、v1 未知字段、未来版本、投影重建、备份和磁盘故障在内，[storage.test.ts](../../../src/server/services/research/library/storage.test.ts) 16 项通过，327 条断言，1.53 秒。
- 既有 07 隔离短测见 [02 与 03](07-context.md)、[04 与 06](07-sources.md) 和 [05](07-source-benchmarks.md)。涵盖回执分段、旧游标、文献归档恢复、GitHub 旧库备份及未知列、06 旧版升级和预扣恢复。分组有交集，不累计通过数。
- 本轮未启动全局 `check:persistence-upgrade`、真实用户配置迁移、整机降级演练、长测或 Windows 构建。以下首行为已执行的短测，第二行仅供后续完整验收。

```powershell
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file test --max-concurrency=1 ./src/server/services/research/library/storage.test.ts
bun --no-env-file scripts/quality-gate/research/run.ts --full persistence-upgrade
```
