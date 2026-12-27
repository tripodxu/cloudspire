# 数据、索引与恢复方案

**01 不引入新数据库、后台服务或任何用户数据写入。** 这里区分已存在的存储、各模块待实现的数据记录和 07 最后执行的共用索引迁移。受控原件与用户编辑优先。搜索、统计和生成结果不能反向成为原始历史。接口字段上限及证据算法见 [02-contracts](02-contracts.md)。

## 1. 现有权威来源

根目录由 [envUtils](../../src/utils/envUtils.ts) 解析。下文 `config` 指 `getClaudeConfigHomeDir()`，尊重 `CLAUDE_CONFIG_DIR`。`app` 指 `getCloudspireDir()`，即 `config/cloudspire`。不得在代码里写死 `~/.claude` 或从客户端拼接目录。

| 原数据 | 对接原则 |
| --- | --- |
| [sessionStorage](../../src/utils/sessionStorage.ts) 的项目目录、`<session>.jsonl`、`<session>/subagents/`、`prompt-snapshots.jsonl` | 经当前会话目录解析器和可见父链读取，考虑 fork、resume、重绕、历史压缩和 sidechain。快照可能缺失，不能推断当时实际请求。默认只对已落盘消息产生持久引用 |
| [toolResultStorage](../../src/utils/toolResultStorage.ts) 的 `<session>/tool-results/` | 工具预览可能只保留前缀。按可信调用记录找到文件，逐段读取。文件不存在或未曾外置时不能承诺完整恢复 |
| [memdir](../../src/memdir/) 与 [memory API](../../src/server/api/memory.ts) | 使用现有自定义目录与开关。尊重用户维护的 Markdown，增强缓存不得覆盖普通记忆。把提取的候选写进普通记忆属于单独授权的用户编辑 |
| [Workflow paths](../../src/utils/workflows/paths.ts) 的 `<session>/subagents/workflows/<run>/journal.jsonl`、`<session>/workflows/` 下脚本及现有团队和任务记录 | 经现有执行器重放，不做第二份会话或任务队列。研究产物引用实际 run 和阶段，脚本内容修订必须匹配。预算账本约束本次运行，只为实际新增的派发计费 |
| 现有服务的任务定义、调度和运行历史 | 05 的本地订阅引用已有 taskId。旧任务继续按旧执行类型分派。只把正文和必要远端状态保存在采集所有者，通知不作为事实来源 |

[projectIdentity](../../src/server/services/projectIdentity.ts) 提供显式根、别名与修订信息。作用域在已认证连接和授权项目上由服务端确定。内部映射为 `配置空间 + 项目身份 → scopeId`，下一级再绑定库、账户、会话分支、Agent 与可见集合。ID 使用宿主生成的随机不透明值，禁止直接将远程名称、用户输入、路径或 DOI 用作文件名。Windows 与大小写敏感平台复用现有根解析，目录移动、符号链接、项目重识别、服务器切换不能自动扩大原授权。

## 2. 待实现的规范记录

无模块启用时不创建研究目录、不扫描也不改 settings。在用户第一次实际保存数据时才通过已有配置空间管理创建 `app/research/v1/<scopeId>/<module>/`，按实体分目录。**这是新增数据的设计位置**。能以现有会话、任务、文件、Workflow 记录表达的内容只存稳定引用。采用带格式版本的本地记录与受管原件，不把整库塞进一个 JSON 或用户全局设置。高频事件分段保存并设定轮转，文件边界由实测确定。

第一版可让可信 Server 对每个 scope 和对象串行写，CLI 通过已有受信桥申请，离线只读已授权的本地内容。写时以 `expectedRevision` 比较并交换，先落不可变文件、再原子发布小型 manifest。读者只读 manifest 当前版本。批次提交用同目录临时文件、写完再替换和恢复记录。并发进程无共享锁时只能由唯一写入方受理，不能依赖单进程 Map 排他。拒绝目录逃逸、设备名、意外链接、被换掉的文件身份。私有目录和文件权限沿用现有用户数据策略。

| 记录 / 负责人 | 逻辑键和必要字段 | 保留与冲突规则 |
| --- | --- | --- |
| 用户选择 / 07 | 会话和授权主体 → `version, memory, insights, papers, github, brainstorm`，外层 `revision`。会话选择默认内存态，需要跨重启时通过现有配置迁移存本地 | 不从文档、工具或模型恢复开关，不给旧用户自动开启。字段变化由单项 PATCH 规范化。版本不识别时保持原数据只读，行为回普通 |
| 上下文 / 02 | `sessionId + branch + agentId + itemId` → 原消息/工具定位、阶段、钉住/归档状态、受控摘要、依据引用、revision。命令另记 `requestId + inputDigest + result` | 同一 requestId 不同正文拒绝。归档只变工作集。预览绑定主体、来源集、分支、预算、版本与期限，过期不可执行。原文缺失显示缺口。调试日志不复制提示和全文 |
| 观察 / 03 | `sessionId + agentId + requestId + attempt` 和事件序号，输入、输出、缓存、价格版本、来源、实报/估计/不可用 | 主要从 inspection、真实 usage 和 trace 派生。按请求去重，父子总数不可叠加。缺失用 null。无研究全文副本，关闭不新增采样 |
| 文献 / 04 | `workId → editionId → attachmentId → revision → unitId`。作品标识、版本关系、元数据逐字段来源、人工锁定、集合、标签、笔记、页码与原文框选。单独登记受管副本或外部引用 | DOI、arXiv 版本和附件内容指纹分开索引。相同文件可以多个条目引用。弱匹配请求确认。解析修订包含原件指纹、提取器版本与选项。提取受同等权限约束，无法重现的 OCR 和用户批注不能当缓存随意清理 |
| 技术情报 / 05 | `host + principal + subscriptionId`，远端稳定仓库 ID、实体类型、对象 ID、修订、事件时间、采集时间、永久链接、分页检查点、ETag、Last-Modified、下次允许时间 | ID 不依赖可改名的 owner/repo。条件头缓存键含身份、请求、API 版本和表示。事件去重包含修订。先提交本页事件，再推进本页游标，完整覆盖后推进成功水位。断点重放有重叠。不完整的区间不报“无变化” |
| 研究产物 / 06 | `runId + artifactId + revision`，问题、选中来源修订、阶段、claimId、事实/推断/假设、`EvidenceLink[]`、冲突与验证步骤 | 派生的结论不能循环自证。记录支撑和反驳各自出处。授权丢失先隐藏派生私密内容，保留不泄露信息的失效状态。无来源时只可陈述缺口或未验证的假说 |
| 运行预算 / 宿主、06、07 | `runId + attemptId`，调用次数、上下文消耗、预留、实际计量、阶段和状态。幂等键含 run、阶段、任务、尝试 | 01 的内存实例只约束单进程单次运行。跨进程集中预留后再发。恢复先从宿主流水重算剩余，未决按上界计，不能创建新实例清零或把 retry 省略。无可靠状态则不自动续费 |

### 证据和关联

以 `(scopeId, kind, sourceId, revision, unitId)` 寻址，`[start,end)` 为原始单元的 UTF-16 范围，`digest` 绑定键、范围及摘录。单元最多 65,536 码元，单条摘录最多 4,096 码元，分割时不拆代理对。字节偏移给文件读取，UTF-16 给 JS，PDF 页码从 1 开始并可附坐标系、页面旋转和范围。搜索清洗后的下标必须映回原始单元再调用 `createEvidenceRef`。命中后重新授权、取原件并核验，陈述的真伪另行判断。

边以 `(claimId, relation, digest)` 唯一。反向维护 `(scopeId, kind, sourceId, revision) → 受影响的 claimId/笔记/摘要`。跨论文和代码的对应关系可来自论文主动给出的 URL、作者自述或用户确认，保留证据与置信来源。只靠相似标题的候选不标成配套实现。05 只消费用户明确交给它的关联标识与公开元数据，不能以 `github` 身份读取私人论文正文。需要全文对照时由已授权的 06 经两侧读取端口组合。

## 3. 现有 LocalIndex 和增量投影

默认数据库均在 `app/db/`。这些文件用于可重建的本地读取，对应模式来自本次基线，**文件名里的 v1 与 schema 版本不同**。自定义 trace 存储另有自己的路径。

| 现有库 | 版本 | 复用方式 |
| --- | --- | --- |
| `index-v1.sqlite` | [9](../../src/server/services/localIndex/migrations.ts) | 会话、活动及项目标量，通过已有协调器查询 |
| `search-index-v1.sqlite` | [1](../../src/server/services/localIndex/searchContentMigrations.ts) | 授权会话搜索、JSONL 增量投影、FTS5 external content/trigram、短词 `instr` |
| `trace-index-v1.sqlite` | [6](../../src/server/services/localIndex/traceMigrations.ts) | 已有请求与轨迹定位，观察层只读 |
| `scheduled-runs-v1.sqlite` | [2](../../src/server/services/localIndex/scheduledRunMigrations.ts) | 既有任务运行索引，保留旧执行语义 |

现有 `search_sources` 要求会话所有者和 transcript 路径，`search_documents` 要求正 JSONL 行号、真实字节段和 user/assistant 角色。文献和仓库不伪装成会话。优先以 [SearchService](../../src/server/services/searchService.ts) 处理已支持的内容。在明确收益前，新增来源采用模块内已授权小集合的有界查找，达上限就报 incomplete。索引关闭、维护或损坏时不在主轮做全盘扫描。

满足性能需求后由 07 在**同一内容库**扩展有类型投影。沿用 [投影流程](../../src/server/services/localIndex/searchContentProjector.ts)、[提交 worker](../../src/server/services/localIndex/searchContentCommitWorker.ts)、[事务与查询](../../src/server/services/localIndex/searchContentIndex.ts) 的生命周期、取消、忙等上限和修复策略。新 SQL 必须同时进入 worker 携带的提交函数及其独立测试。变更服务端查询而漏掉 worker 会导致实际写入与测试分叉。下表为逻辑模型，未分配新的 schema 号。

| 派生表 | 键及索引 | 更新单位 |
| --- | --- | --- |
| `research_sources` | 主键 `(scope, kind, source_id)`，另按 `(scope, kind, state, updated_at, source_id)`，含当前 revision、解析版本、generation、授权代次 | 一项来源，脏标记、删除、ACL 变更优先于抓取 |
| `research_units` | 整数 rowid，唯一 `(scope, kind, source_id, revision, unit_id)`，来源外键及级联，保存定位和允许索引的规范化文本 | 单元分批建临时代，校验原件版本及权限后一次切换。旧代异步回收 |
| `research_units_fts` | 复用同一 SQLite FTS5 实现和触发器模式，external content 指向 units，查询先交集授权键。短词有界回退 | 随 units 插入、替换、删除同事务维护。禁止在结果已返回后才按项目过滤 |
| `research_edges` | `(scope, claim_id, relation, digest)` 唯一，反向按来源修订查找 | 从规范记录重新生成，删除与撤权用于定向失效 |

索引结果仅作候选，原件和授权再次确认后才能显示摘录。请求固定排序键与稳定 ID 消除同分抖动。游标绑定作用域、过滤条件、授权代次及索引代。换账号、筛选或源版本时旧游标失效。一次至多 64 个已授权 sourceId、20 条引用。后台批处理检查 abort 并让出主循环，优先处理当前操作，积压、剩余空间不足或覆盖不全明确报告。模型热路径不等回填。

## 4. 开关、迁移、删除和恢复

1. **切换**只改选择和运行许可。先撤销旧运行、停止订阅和延迟重试、隔离旧缓存，再接受新动作。重新开启不自动发送先前未发的调用。可保留用户数据，并提供独立导出与删除。已发出的外部请求不能靠本地取消收回。
2. **版本演进**区分规范记录、解析器、索引、权限和 API。未知未来版本只读保护。历史数据没有研究字段时沿原路，不在读取旧配置时自动写回。新增持久化方案复用现有迁移注册与维护窗口，逐版本验证、备份、再原子发布，保留未知字段，不给共享 settings 增加全局 schema 标记。保留回退可读格式，失败继续用上个完整版本。执行旧夹具、空库、混合版本、磁盘满、崩溃恢复、二次运行和 `bun run check:persistence-upgrade`。
3. **删除或撤权**先撤销读取、递增可见代次并中止在途任务，记录不含正文的待清理清单，阻止旧作业写回。按反向依赖清除候选、FTS、解析缓存、预览、摘要、引用副本、UI 缓存和计划任务。删除受管原件前检查所有引用。解除外部文件链接不删除用户文件，清理研究模块不删除原会话。既有会话删除、保留期限和重绕也要触发相同失效。过程中断则保持不可见，重启从清单幂等继续。备份和外部副本的保留期须在界面说明。
4. **重建**只从仍可见、当前修订的规范记录生成新代，核对总数、抽样回读、索引一致性和墓碑后交换。重建不会恢复已删资料或私有权限，不重跑模型或网络请求。索引可删可重建，笔记、订阅、原件与研究决策不能经 Doctor 自动修复。备份需携带来源、版本、关系和摘要清单，排除凭据与可再生索引。恢复后重绑授权与文件，未确认前保持关闭。
5. **诊断**仅记录阶段、耗时、计数、错误类别与可公开的随机关联 ID。禁止记录全文、私有查询、绝对路径、Authorization、账号密钥或有签名的下载 URL。索引也是敏感数据，必须遵守同样的目录、作用域和清理规则。
