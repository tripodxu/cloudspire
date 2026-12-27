# 07 CLI 关闭态对照

**本页最初两对数据为性能筛选前的记录。** 最终的 6 组 CLI 和 3 组 Server 冷轮对照见 [07 关闭态基线](07-baseline.md)。

**真实 CLI 的一次 500 重试对照和一次 404 兼容回退对照通过。热路径性能尚未验收。** 用户要求跳过长测，未运行 `--full`、Windows 构建或真实提供方。原 05 的普通、临时、bare、工具组 p95 增幅分别为 30.12、51.24、62.55、166.32 ms，均未过线，最后一次 retry 组中止。07 的单对冷启动不能覆盖这些结果。

## 本树短测

2026-12-27，07 集成树对照同一提交 `137d22aef81f8be1f52b02f00799e8a86703d6c6`。Windows x64、Intel i7-12700H、物理内存 16890978304 B、Bun 1.5.0，直接执行 TypeScript 源码。两侧共用临时只读项目、同版依赖、固定会话 ID 与用户消息，分别使用隔离的 HOME、配置、缓存和回环服务。未使用真实用户凭据。

早期两次均由工作树临时隔离包装器执行 `bun --no-env-file artifacts/07/run.ts bun --no-env-file scripts/quality-gate/research/cli.ts --smoke retry`。第一次模拟 404 流式接口不可用。为分开验证兼容回退和同协议重试，现将这条分支命名为 `fallback`，第二次标准 `retry` 改用 HTTP 500。两份证据按当时的参数保存，正式复验用下节的新命令。

| 500 重试，1 个冷轮，0 预热，0 热样本 | 原始基线 | 07 |
| --- | ---: | ---: |
| 进程启动至发送 stdin，ms | 7.81 | 6.68 |
| 发出用户帧至首个 CLI 输出帧，ms | 4056.77 | 2971.41 |
| 首次上游主请求，ms | 4083.34 | 2995.94 |
| 第二次上游主请求，ms | 4596.61 | 3555.15 |
| 首字，首个非空 text delta，ms | 4599.57 | 3557.46 |
| 整轮，收到 result，ms | 4761.19 | 3659.27 |
| 观测到的配置读取次数 | 22 | 22 |
| 同步配置读取耗时，ms | 4.47 | 4.26 |
| 首轮后模块缓存项数 | 3187 | 3189 |
| CPU 用户 / 系统，ms | 2500 / 5500 | 1968.75 / 4921.875 |
| 子进程 maxRSS，KiB | 179284 | 171692 |
| 进程文件读 / 写计数 | 6873 / 3413 | 6866 / 3437 |
| 独立转译缓存，文件 / B | 1131 / 15342968 | 1139 / 15376241 |
| 除转译缓存外新增临时状态，文件 / B | 3 / 2134 | 3 / 2134 |
| 研究目录、索引字节、后台任务、被阻止的外部 fetch | 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 |

- 500 的早期记录来自当时本地的 `artifacts/07/samples/cli-retry.json`，该临时文件不随源码交付。外层含基线导出和两侧关闭共 14.254 秒。每侧 1 次 HEAD 预热，2 次 POST，先流式 500 再流式 200。每次 21 个工具、3 个缓存断点。两次请求累计正文 232114 B、system 54556 B、messages 1944 B、tools 175068 B。相邻主请求的工具、系统和消息 JSON 公共前缀 115816 B。请求数、工具集合、可比提示字节和估计输入增量均为零。
- 每侧累计估计输入 57888 token，包含首次失败请求。成功的回环响应固定报告输入 12、输出 8、缓存读写 0，失败响应没有 usage。没有据此计算账单、真实缓存命中率或真实模型质量。工具、消息、缓存标记未经归一化的哈希相同；系统和 metadata 原始哈希存在差别，按下节列明的允许项归一化后整包 SHA-256 前 12 位均为 `2b4eb1d01848`。
- 每侧观测到 `.claude.json` 8、`providers.json` 6、`settings.json` 3、`.mcp.json` 5 次读取。07 只多加载 `GitHubIntelligenceTool/gate.ts`、`ResearchLibraryTool/gate.ts` 两个入口，未加载专属 dispatch 或增强上下文引擎。转译缓存多 8 个文件、33273 B。这个样本不能定位热路径瓶颈，也不支持据此改动 MCP 实时读配置行为。
- 404 早期样本在 `artifacts/cli-VAm30M/cli-retry.json`。外层 14.784 秒。两侧各 1 次 HEAD、2 次 POST，流式 404 后转非流式 200，6 个缓存断点，累计正文 232100 B、估计输入 57884。首次上游请求 5415.68 → 3269.00 ms，首个带文本的 assistant 帧 5421.55 → 3274.05 ms，整轮 5596.18 → 3360.13 ms。该路径没有增量文本帧，不与流式首字混算。
- 随后补充正式样本的固定伪随机种子、每轮前配置计数快照和辅助调用、输出估计汇总。未重跑冷启动。最终 `bun --no-env-file artifacts/07/run.ts bun --no-env-file test --max-concurrency=1 ./scripts/quality-gate/research/cliReport.test.ts` 的 3 项、16 断言通过，核验归一化边界、失败请求与成功用量、样本数、临界值和慢尾保留。以本机 Bun 类型声明 1.4.4 和桌面 TypeScript 执行以下局部检查，退出 0。该结果不代表全仓类型检查。

```powershell
# 早期局部类型检查另用了本机 Bun 类型缓存。按实际安装位置设置此路径。
$bunTypes = Join-Path $env:USERPROFILE '.bun/install/cache/bun-types@1.4.4@@registry.npmmirror.com@@@1/index.d.ts'
bun --no-env-file scripts/quality-gate/research/run.ts exec node desktop/node_modules/typescript/bin/tsc --noEmit --target ESNext --module ESNext --moduleResolution bundler --typeRoots desktop/node_modules/@types --types node --allowImportingTsExtensions --skipLibCheck --strictNullChecks $bunTypes scripts/quality-gate/research/cli.ts scripts/quality-gate/research/cliReport.test.ts
```

## 复验入口与判定

下列命令从集成版本的仓库根目录执行。早期临时入口与正式入口的对应关系见[复验说明](07-verification.md)。前两条各做一对，后两条只在明确要求完整测量时执行。可选环境变量 `CLOUDSPIRE_RESEARCH_EVIDENCE` 指向 07 的 `artifacts` 下独立绝对目录，未设置时自动分配目录。每组输出 `cli-<mode>.json`，保存原始数值、未脱敏与归一化请求字段的哈希和字节数、工具名称、缓存断点、各项差异，不保存请求正文或凭据。

```powershell
bun --no-env-file scripts/quality-gate/research/cli.ts --smoke retry
bun --no-env-file scripts/quality-gate/research/cli.ts --smoke fallback
bun --no-env-file scripts/quality-gate/research/cli.ts --full
bun --no-env-file scripts/quality-gate/research/cli.ts --full fallback
```

- `cli.ts` 通过 `baseline.ts` 导出基准源码，再由 `cliRuntime.ts` 运行两侧真实 `src/entrypoints/cli.tsx`。默认完整组包括普通 `ordinary`、不保存会话 `temporary`、`bare`、实际读取合成文件 `tool` 和流式 500 重试 `retry`。单测某组可在 `--full` 后追加模式。额外 `fallback` 单独检查 404。工具组每轮使用不同的等长文件名，核验实际 Read 回执的 ID 与内容，避免复读去重将正文替换成未变更提示。
- 完整测量每侧每组一次冷轮、10 次预热、50 个正式热轮，逐对交替先后顺序。两侧保留系统实时时钟，完整模式从相同的伪随机种子 7 启动，保留产品重试算法和计时。上面的冷轮短测使用运行时原始重试抖动。流式首字取首个非空文本增量，非流式回退记录首个文本消息。整轮从写入用户帧到收到正常 result。控制探针采样和请求哈希计算位于计时段外。
- `cliProbe.ts` 仅作为临时 CLI 子进程预加载项，采集配置文件读 API 调用数、模块缓存、CPU、RSS、I/O 和 fetch 方法及路径。未命中的配置文件读取也计数。模块内部缓存、原生调用和其他进程并不保证可观测。磁盘为隔离 HOME 起止快照，单列转译缓存、索引和研究目录。瞬时文件和操作系统级全部网络或 I/O 未做追踪。
- `cliReport.ts` 保留 JSON 对象和数组顺序，对最后实际收到的请求重新序列化。仅将两侧等长临时 HOME 的末字符、`metadata.user_id` 中的设备 ID、账单头中的五位 `cch` 同宽归一化，不删除 metadata、工具、时间或用户文本。单独核对系统、消息、工具、缓存标记、元数据及整包。估计 token 按 JSON 的 UTF-16 码元数除四向上取整，输入包含失败尝试，输出为成功回复内容。另列模拟 usage。采样命中真实回环请求，不能替代真实提供方证据。
- 只有完整样本才用共用 `meter.ts` 的最近秩 p50、p95、最大值和样本数。关闭态首请求、首字、整轮三项 p95 逐项允许增量为 `max(2 ms, 基线 p95 × 3%)`。任何未完成、请求或工具差异、越界加载、研究写入、后台任务或超限均返回非零。短测始终不给出性能通过结论。该阶段未运行普通、临时、bare 和工具组，后续已补一次冷轮配对。全部热态仍未运行。

## 复核后的判定变化

- 上述两个真实冷轮均早于性能筛选和本次脚本修订。新版仍将五个默认组与额外 404 组分开。每组严格要求顺序号 0～60，分别为 1 次冷轮、10 次预热与 50 个正式轮。重复编号、非有限值、零耗时、输出尾帧截断不能获得性能通过结论。
- 在全部实发请求按顺序比较的基础上，再按用户轮核对前台请求和首字帧类型，防止仅汇总时恰好抵消。标题和辅助仍在总流量核对。临时 HOME 的尾字符只在路径边界归一化，不能掩盖同前缀的相邻目录变化。首个冷轮和结束时均检查模块缓存，允许普通 gate 模块，遇专属工具实现、dispatch、上下文控制或引擎即失败。
- `baseline.ts` 向 CLI 和 02 共用证据目录校验。基线仍从固定提交按白名单导出，共用 07 依赖。两侧实际计时都包含插桩，用户文件仅比较临时目录的数量变化和索引字节，文件内容与瞬时写入不在比较范围内。已存证据中的性能结果只对该次旧脚本有效。
- 本次与 02 的报表联测 7 项、48 断言通过，命令见 [上下文说明](07-context.md)。单独把上游模拟及相关依赖加入未载入项目路径映射的 `tsc` 命令时，出现源模块解析等错误和一处本次报表回执泛型错误。修正泛型后，以项目配置及 `strictNullChecks` 定向检查 `baseline.ts`、五个 CLI 文件和两个压缩脚本，8 个文件均无诊断。该次静态修订不包括 CLI 用户轮。后续又补了三项独立的 p95 判定，以及同步启动失败后关闭模拟服务的回归。
