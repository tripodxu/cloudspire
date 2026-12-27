# 07 CLI 热路径筛选与复核

2026-12-27，Bun 1.5.0。01～06 接线完成后，从 `../perf-next-wave` 的未提交改动中选取三项。两树共同基线为 `137d22aef81f8be1f52b02f00799e8a86703d6c6`。本轮只跑隔离、离线短测。两组共 88 项通过、267 次断言。**未执行 Windows 构建、长测或真实模型调用，未判定整轮性能达标。**

## 采用范围

| 07 文件 | 来源及处理 | 验证重点 |
| --- | --- | --- |
| `src/services/api/streamWatchdog.ts`、`streamWatchdog.test.ts` | 先核对来源文件 SHA-256，再按白名单执行 `git apply --check` 和补丁。只原地更新内部事件计数与阶段，取快照及生成超时错误仍复制状态。07 另加一项超时重试回归。 | 5,000 次增量后旧快照不变，外部修改返回值不影响当前状态，晚到的服务端工具事件无法改变先前的重试判断。 |
| `src/services/tokenEstimation.ts`、`tokenEstimation.test.ts` | 同样导入后修改。仅对单个不可变字符串复用估算，每个对象只存最近一次字符串、解释方式和结果。数组、工具参数和嵌套结果每次重读。 | 在来源版本复现同一对象从 `redacted_thinking` 改为 `text`、字符串相同时错误沿用 1 token，实际应为 154。07 区分两种解释方式，补原地改参数、追加结果及数组与字符串切换的回归。 |
| `src/utils/messages.ts`、新增 `src/utils/messages.toolLookup.test.ts` | 仅手工接入历史工具查找。首个调用沿用 `findToolByName`，第二个调用起按本次工具数组顺序索引。每个名字或别名第一次匹配即生效，精确区分大小写。工具引用可用集只含正式名。 | 先出现的别名与后出现的正式名冲突、同别名竞争、交换工具顺序、未知名称、改别名及移除工具后重放。无工具调用时不读别名。 |

三项均不缓存研究选择、权限、工具执行结果或请求体。未改变 `claude.ts` 调用方的超时器、重试额度、02 授权及 05 预算。

## 07 实测

实测时使用 07 临时隔离包装器。以下为仓库根目录的等效复验命令，正式入口会为每条命令创建并清理临时用户目录。

```powershell
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file test --max-concurrency=1 ./src/services/tokenEstimation.test.ts ./src/services/api/streamWatchdog.test.ts ./src/services/compact/autoCompact.test.ts
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file test --max-concurrency=1 ./src/utils/messages.toolLookup.test.ts ./src/utils/messages.test.ts
```

- 第一组 48 项、174 次断言通过，测试程序耗时 1.97 秒。修复前用 `-t 'rechecks the interpretation|recomputes mutable'` 试跑两个新增样例，一项失败。
- 第二组 40 项、93 次断言通过，测试程序耗时 1.95 秒。接入前单跑新增文件，三项通过，别名读取次数断言失败。160 个工具、128 个调用时，读取从 18,614 次降为 320 次，普通文本为 0 次。
- 补充短探针使用同样 160 个工具，`Tool0` 到 `Tool159` 各有别名 `OldName0` 到 `OldName159`。第 i 个调用取编号 `159 - i % 31`，带输入 `{ i }`、ID `q` 加序号，逐一配对返回 `ok`。零调用输入为普通用户文本 `plain`。接入前后用独立 Bun 进程依次测 0、1、128 个调用，每组预热 5 次，用 `performance.now()` 记录 25 次 `normalizeMessagesForAPI`，按最近秩取分位。计时外比较 `JSON.stringify(output.map(m => m.message.content))` 的 SHA-256，三组均相同。

| 调用数 | p50 毫秒，前 → 后 | p95 毫秒，前 → 后 | 最大毫秒，前 → 后 |
| --- | --- | --- | --- |
| 0 | 0.0205 → 0.0253 | 0.2563 → 0.5468 | 0.5136 → 0.5786 |
| 1 | 0.0155 → 0.0199 | 0.2095 → 0.1181 | 0.2270 → 0.2338 |
| 128 | 0.1261 → 0.0720 | 0.4345 → 0.4440 | 0.5225 → 0.4490 |

该探针只比较 07 引入工具查表前后的单次函数调用。长历史的别名读取量和中位耗时下降，p95 略升，零调用组尾部波动更大。样本小且选用靠后的别名，不能推断常规请求提速。第一阶段 [CLI 基线对照](07-cli-benchmark.md) 的实发证据早于本轮优化，未用作优化后的复测数据。

## 静态诊断及未采用项

- 用同一 TypeScript CompilerHost、07 依赖及类型配置对照共同基线文件。已核对 `tokenEstimation.ts` 基线 blob 为 `5b4a320389349a4aed99b41aadf879cce2c744f5`。基线 471:48 和改后 493:48 各 1 条 TS2345，均为 SDK 的 `tool_result.content` 子数组与原有内容类型不兼容。此次只将字符串分支提前处理，未扩大既有类型声明。`messages.ts` 基线 blob 为 `3057eb4a173e2c153917add96505d7129008cbec`，含 `src/types/message.ts` 自动生成占位模块缺少命名导出等 54 条诊断，两侧按错误码、报错位置原文、完整消息排序后相同。另四个受检文件无诊断。项目类型检查仍有既有失败。
- 单独加载 `QueryEngine` 时已载入 React、61 个 Ink 模块和 75 个组件模块，再导入 `MessageSelector` 只新增 1 个模块。只迁移选择器不能消除依赖，未改 `QueryEngine.ts`、CLI 入口或构建方式。
- `sessionStorage.ts` 的增量队列和 `services/api/claude.ts` 的首包复用涉及 02 写入作用域、压缩边界、权限与预算时点，未接入。未采用按对象身份长期复用工具 schema 的方案，以免原地更新后读取旧值。
- `src/cli/{structuredIO,remoteIO}.ts` 与 `src/utils/{process,streamJsonStdoutGuard}.ts` 的候选快写路径保留原输入 schema 和取消处理，但引入了接收任意已序列化字符串的接口，也会提前发送缓冲区的未换行片段。07 保留现有逐行校验。未修改这些文件。
