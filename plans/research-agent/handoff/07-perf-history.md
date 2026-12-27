# 07 · 历史、搜索和活动统计的定向优化

07 完成来源接入后，从同一基线 `137d22aef81f8be1f52b02f00799e8a86703d6c6` 下的 `perf-next-wave` 选取三组改动。在 07 内核对来源 SHA、应用前检查和应用后内容，再整合本树用例。没有改写来源树、索引版本、持久化字段或会话协议。

## 取舍

- `src/server/services/projectSessionHistory.ts` 每次预览按项目分批，最多 8 个项目并发。各项目仍依次尝试候选项，置顶及运行中的额外项单独限流。排序前解析时间，同时间按原 ID 与路径顺序决定结果。新增读取前的配置范围检查，保留归档过滤、置顶修订和变更重试。未接入额外的常驻清理器。
- `src/server/services/searchService.ts` 在单次查询内，按来源分组核验索引命中，每个来源共用一个正文读取句柄，按原序返回主会话及子任务匹配。混合指纹、等长改写、删除、正文不符均放弃整组索引结果并回退规范文件。取消继续向上抛出。文件读取保留内容窗口、句柄与路径验证，不改索引写入、不扩展正文来源。无索引时，已知候选行号的提取阶段读至最后命中行即可结束，初次候选扫描成本仍在。
- `src/server/services/localIndex/activityIndex.ts` 用同一个 SQLite 语句复用按请求标识去重的结果，先处理有差异且需重估价的副本，再汇总日期与模型。无标识的记录仍单独求和。该项针对已有活动统计，03 洞察继续执行授权内的独立计量。

本批未引入仅凭文件元数据跳过指纹检查、跨会话缓存原始命令、全文索引扩容、持久化迁移和按偏移直接跳转。保留 07 原有的会话策略、权限及撤权流程。没有将论文、私有仓库或头脑风暴证据接入普通索引。

## 本树短测

在 07、Windows、Bun 1.5.0 的隔离环境中，先加用例再导入生产改动。原实现的预览并发峰值为 1，主会话与子记录的 3 个交错命中共打开文件 5 次，首行命中提取仍读满 856,676 B，按区间统计用量执行 2 条查询。首轮测试曾误用旧命令探测钩子，改用实际的 `resolveRipgrepCommand` 后，原实现的混合指纹回退验证通过。

本树改后 33 项通过、0 失败，共 170 条断言。并发实测大于 1 且不超过 8，交错命中打开文件 4 次（含两次指纹读取），首行命中读取量低于原文件的四分之一，统计用量只发 1 条查询。7 天、30 天和全部区间均与规范计量一致。另验中途等长改写、不同指纹、取消、排序、中文命中、工具正文过滤、子任务以及配置切换。

第一组 17 项通过，69 条断言，隔离子进程 1,052 ms。

```powershell
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file test --max-concurrency=1 ./src/server/services/projectSessionHistory.test.ts ./src/server/__tests__/searchService.contentIndex.test.ts
```

第二组 16 项通过，101 条断言，过滤 40 项，隔离子进程 3,523 ms。

```powershell
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file test --max-concurrency=1 -t 'stops streaming unindexed|counts the entire fallback|skips malformed|searches only user|matches Chinese|cancellation into the active|stops before scanning|caps matches per session|routes phase-B|date-only nested|merges matched|deduplicates shared reply|preserves range, parent-session|differentially matches bounded|replaces and deletes|unknown-model' ./src/server/__tests__/searchService.sessions.test.ts ./src/server/__tests__/local-index-activity-parity.test.ts
```

上述数据是本地合成用例的计数或短测耗时，不能推算整机加速比例、长期 p95 或全部场景兼容性。本批没有运行长测、全文索引迁移、Windows 构建或真实用户数据验证。
