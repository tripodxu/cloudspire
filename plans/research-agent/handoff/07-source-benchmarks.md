# 07 文献、GitHub 与科研创新长测复验

**本轮按要求未运行三组长测，未构建 Windows 版。** 下文按 [验收标准](../05-acceptance.md) 和 [04](04-library.md)、[05](05-github.md)、[06](06-brainstorm.md) 交接核对 07 入口与断言。各单树历史数据不计入 07 结果。

## 运行与取证

在依赖齐备的 07 根目录逐组执行。每行独立运行，入口自动设置环境变量、临时用户目录和串行测试参数，无需真实令牌或模型。下列三组均使用本地夹具。

```powershell
bun --no-env-file scripts/quality-gate/research/run.ts --full papers
bun --no-env-file scripts/quality-gate/research/run.ts --full github
bun --no-env-file scripts/quality-gate/research/run.ts --full brainstorm
```

每组打印独立的 `artifacts/research-check-*` 路径。先核对 `results.json` 的 `complete`、`passed` 和逐项退出码，再查 `<任务名>.stdout.log` 与 `<任务名>.stderr.log` 中的指标、失败和跳过数。可选用 PowerShell `Tee-Object` 另存入口进度。清单中的 `ms` 是整个子进程耗时。超时、缺指标和跳过均不能判定达标。清单中的基线 SHA 仅作标识，三组都不会另外启动基线树。

## 04 文献

- `papers-0`、`papers-1`、`papers-4` 运行 `library/libraryBenchmark.test.ts`，设置 `CLOUDSPIRE_PAPER_LIBRARY_BENCH=1` 和相应的 `CLOUDSPIRE_PAPER_LIBRARY_MIB`。每份合成 PDF 额外填充 0、1、4 MiB，主用例超时 180 秒。每档 100 份中英 PDF、400 页、10,000 单元和 900 条干扰题录，共 1,000 条，含双栏、预印本版本和重复导入。另测损坏、扫描和缺页。
- 查 `Paper library benchmark`。从同一 SQLite 库复制投影开关两组，各测重开连接首读、预热 10 次、交替执行 100 条金样，选集每次 64 份。报告目录、选集、回读的 n、p50、p95、最大值，导入吞吐、重建、删除、恢复、库及索引字节、CPU 与峰值 RSS。未清操作系统缓存。
- 两组目录与选集 Recall@10 均须 ≥90%，热检索 p95 均须 ≤200 ms。页段、摘录、区间和坐标金样须命中 100/100，检查误命中、越选集、失效旧引文与意外 fetch。另由 `papers-exchange` 运行 `library/bibliography.test.ts`，对 1,000 行 BibTeX、RIS、Zotero 导出回读逐项判等，限夹具支持字段。

## 05 GitHub

- `replay` 运行 `github/replay.test.ts`，设置 `CLOUDSPIRE_GITHUB_REPLAY_BENCH=1`，主用例超时 360 秒。110 页同时间戳，10,000 条唯一发布事件，置换 2,000 条并追加 1,000 条重复。第 14 页 429、第 31 页 503，重开数据库和连接两次。核对水位、禁发期 0 请求、125 次冷请求、接收 11,002 条和写入 10,002 条，后两项均含仓库与标签。逐条验 ID、原文及链接，另抽 100 条回读。通知领取后再重开，验证未确认、ACK 和去重。
- 查 `cold`、`hot`、CPU、RSS、库字节和通知耗时。热态预热 10 次、测 50 次，每次 113 个 304，正文字节、接收和新增均为 0。输出 p50、p95、p99，50 个样本按最近秩取 p99 即最大值。热态单轮上限 128，产品手动和自动分别为 40 和 20。计时不含公网延迟，重开属于进程内模拟。
- `github-edges` 另跑 `sync.test.ts`、`edges.test.ts`、`store.test.ts`。用受控响应直接断言首屏 304 不调用正文读取器，仍会检查后页。分别测 403/429 的较晚重试期限、无头二次限流与普通拒绝、GraphQL 部分错误、分叉与缺页、SQLite 中断回滚、静默时区和夏令时。**此三文件已单独短测**，43 项通过，274 条断言，0.743 秒。未跑万条回放。短测复验命令如下。

```powershell
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file test --max-concurrency=1 ./src/server/services/research/github/sync.test.ts ./src/server/services/research/github/edges.test.ts ./src/server/services/research/github/store.test.ts
```

## 06 科研创新

- `comparison` 运行 `brainstorm/comparison.test.ts`，设置 `B06_PROFILE=1`，超时 35 秒。真实 Workflow VM、模拟 Agent，轮换原 `deep-research`、`batch` 和 `dispute`。已知答案、同源转载、冲突、版本、无证据和不足预算各 5 题。每模式首题 1 次、预热 10 次、两轮共 60 个热样本，正确性和用量汇总仅取首轮 30 题。
- 查三模式汇总和 `shared process`。输出首次执行耗时、p50、p95、最大值、RSS、CPU、摘录字节、调用数、估算 token 和追问数。两种新策略检查 100 个锚点、独立来源召回、事实全有引用、反例全保留、无伪造、无空题误报、无平票误判和无越限派发。原脚本记录套用新上限后的假设越限数。
- 并发、取消、重试、无 usage、协议转换和崩溃续跑须另查 [07 联调](07-sources.md) 的 A、C、H 组。比较脚本只输出汇总，未产出逐题盲审包。仍需收集脱敏候选、论断与原文，隐藏策略并打乱顺序，由独立评审逐条判断支持关系，报告支持条数与抽检总数，目标 ≥95%。另列方案差异、可检验性和失败反例。当前不能据模拟票数推断新颖性、实验证实或真实费用。
