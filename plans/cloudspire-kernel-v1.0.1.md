# CloudSpire 1.01 内核与桌面资源优化

Windows x64 短测中，十个活跃标签的进程树私有工作集减少 **372.5 MiB（20.7%）**，打包后标准 CLI 完成一次问答的峰值工作集减少 **62.6 MiB（35.1%）**。最明显的代价出现在长历史跳转和部分标签切换。标准模式、工具权限、上下文预算、分页大小和断线恢复窗口保持原有规则。

## 测量结果与边界

下表对比 [5ad2963](https://github.com/tripodxu/cloudspire/commit/5ad2963b543fc2cf85df6a9c8ef5acf93eb04224) 和同一基线加上内核优化的构建。两份性能样本的包版本均为 `1.0.0`。随后才调整桌面显示与版本元数据，见 [1.01 版本说明](../release-notes/v1.0.1.md)。版本调整后没有重复整套性能采样。

| 场景和指标 | 基线 | 优化后 | 配对数 |
| --- | ---: | ---: | ---: |
| 十个真实 CLI 活跃，进程树私有工作集 | 1,802.5 MiB | 1,430.0 MiB | 2 |
| 同组静置 55 秒，进程树私有工作集 | 1,659.6 MiB | 1,353.1 MiB | 2 |
| 标准 CLI 启动到完整回复并退出，峰值工作集 | 178.6 MiB | 116.0 MiB | 10 |
| 同一启动场景，耗时 | 952.9 ms | 576.7 ms | 10 |
| 标准 CLI 连续 32 轮，静置私有工作集 | 134.3 MiB | 111.8 MiB | 7 |
| 同一连续问答场景，累计 CPU 时间 | 1,937.5 ms | 1,468.8 ms | 7 |
| 一万和十万条历史打开与定位，进程树峰值 | 1,238.6 MiB | 1,052.3 MiB | 2 |
| 展开 50 MiB 输出，耗时 | 711.7 ms | 455.4 ms | 2 |

测试使用同一台 Windows x64 主机、Bun 1.4.3、相同的合成历史和本机回环模拟服务。桌面两轮交换运行顺序，CLI 先预热再交替启动。表中为各组中位数。私有工作集统计进程独占的驻留内存，工作集包含共享页。桌面按进程树采样，可能错过瞬时峰值。真实 CLI 指实际打包的可执行文件，模型推理和公网等待未计入。

- **存在变慢的路径。** 十万条历史定位首条回复约慢 9.3%。两组标签逐页切回的中位耗时分别增加 44.35 ms 和 2.68 ms。连续问答后续单轮 P95 的中位数从 23 ms 增至 24 ms。
- **收益随构建方式变化。** 从源码启动标准 CLI 的峰值仅降 1.7%。替换为十个模拟 CLI 后，活跃内存增加 8.2%。本轮优化在解包后少占 10.68 MiB，压缩安装包增加 1.79 MiB。
- **适用范围有限。** 两对桌面样本只说明本机短测表现。长时间运行、真实供应商、外网切换、系统安装升级和其他系统的性能仍待验证。

## 实现、失败信号与回退

| 改动与入口 | 保留的行为和失败信号 | 出现问题时优先回退 |
| --- | --- | --- |
| [构建](../desktop/scripts/build-sidecars.ts)和[终端渲染](../src/ink.ts)按需初始化，仅在 Windows x64 本机目标使用分块及顶层预编译 | [编译后冒烟](../desktop/scripts/compiled-cli-smoke.ts)验证独立目录下的帮助页、首轮请求和实际工具回传 | 若罕用命令首次执行失败，先撤销该目标的编译选项并重建 |
| [会话服务](../src/server/services/sessionService.ts)共享相同文件版本和查询参数的读取，[会话接口](../src/server/api/sessions.ts)复用已经校验的响应 | 各请求独立取消，最后一个读者离开才终止底层操作。文件替换、清空和过期请求不得重新填充旧缓存 | 如出现串页或过时数据，先撤销响应复用与并发合并，保留会话文件 |
| [本地索引](../src/server/services/localIndex/sessionIndex.ts)与[搜索](../src/server/services/searchService.ts)只取命中所需记录 | 保留完整计数、页序和游标重试。索引不完整时回读原始文件 | 若顺序或命中数不符，先恢复原始读取 |
| [并行流](../src/utils/generators.ts)对每个来源只保留一次未完成读取，[输出](../src/utils/task/TaskOutput.ts)按需保留预览 | 比对调用 ID、工具结果、写入字节和取消顺序。拒绝授权时执行次数须为零 | 若有重复执行或输出缺失，分别回退流合并或写盘批处理 |
| [断线恢复](../src/server/ws/resumableStreams.ts)压缩可压缩的缓冲内容，[分片发送](../src/server/p2p/mux.ts)遇拒收立即停止 | 不确认缺失的分片，保留未确认消息和重连重试。同通道请求可能需要重试 | 如重连耗时上升，优先撤回压缩，保留缺帧时的重新同步 |
| [消息列表](../desktop/src/components/chat/MessageList.tsx)分块更新高度，[历史缓存](../desktop/src/lib/chatHistoryCache.ts)复用未变记录 | 核对定位、消息身份、超大记录、插入前页和整表失效 | 如出现滚动错位，恢复全量测量和合并，不改持久化数据 |

## 参考实现

以下 GitHub Star 数为 2026 年 12 月 26 日选样快照。链接指向当时查阅的源码版本。上面的实测数据均来自 CloudSpire。

| 仓库与 Star 快照 | 固定提交的依据 | 在本项目中的取舍 |
| --- | --- | --- |
| [OpenClaw](https://github.com/openclaw/openclaw) · 396,810 | [不同命令分开定预算](https://github.com/openclaw/openclaw/blob/6e124e40639a972603aaa089c942f70fb4361df5/scripts/check-cli-startup-memory.mjs#L222-L263)、[隔离环境采样](https://github.com/openclaw/openclaw/blob/6e124e40639a972603aaa089c942f70fb4361df5/scripts/check-cli-startup-memory.mjs#L313-L367)、[逐轮检查再取中位数](https://github.com/openclaw/openclaw/blob/6e124e40639a972603aaa089c942f70fb4361df5/scripts/check-cli-startup-memory.mjs#L395-L430) | 版本号、帮助、首轮请求、长会话各自计时。Windows 包的内存预算以同机原版为参照，单列进程私有工作集和总工作集 |
| [OpenCode](https://github.com/anomalyco/opencode) · 236,371 | [共享位置服务](https://github.com/anomalyco/opencode/blob/d348fa4018cd78c29aeb2e8958276c5e0a3fa0f7/packages/core/src/location-services.ts#L31-L111)、[检查终端、MCP 和后台活动](https://github.com/anomalyco/opencode/blob/d348fa4018cd78c29aeb2e8958276c5e0a3fa0f7/packages/core/src/location-activity.ts#L70-L152) | 相同输入允许多个读取者共享一次扫描。每个请求独立取消，最后一人离开才中止底层读取。空闲时只释放可重建的读取缓存 |
| [OpenAI Codex](https://github.com/openai/codex) · 140,068 | [轮次列表与详情分离](https://github.com/openai/codex/blob/f8cc658d4616a071489aa0d2d67a04b57cb20412/codex-rs/app-server/README.md#L102-L132)、[共享历史快照](https://github.com/openai/codex/blob/f8cc658d4616a071489aa0d2d67a04b57cb20412/codex-rs/core/src/context_manager/history.rs#L485-L491)、[并行工具与取消](https://github.com/openai/codex/blob/f8cc658d4616a071489aa0d2d67a04b57cb20412/codex-rs/core/src/tools/parallel.rs#L338-L446) | 详情分块交付，原始消息完整保留。相同历史页复用校验过的 JSON。进度汇合保留原并行上限和读写顺序 |
| [Pi](https://github.com/earendil-works/pi) · 129,708 | [下一条命中确认截断](https://github.com/earendil-works/pi/blob/4ef85d70f25088f1a5bc494ac85abf617d18480a/packages/coding-agent/src/core/tools/grep.ts#L247-L310)、[事件队列与等待者](https://github.com/earendil-works/pi/blob/4ef85d70f25088f1a5bc494ac85abf617d18480a/packages/ai/src/utils/event-stream.ts#L3-L78)、[尾段上下文估算](https://github.com/earendil-works/pi/blob/4ef85d70f25088f1a5bc494ac85abf617d18480a/packages/coding-agent/src/core/compaction/compaction.ts#L196-L241) | 原序搜索多保留一条用于分页标志。并行流每个来源只等一个未决结果。上下文估算仍逐字等价，避免以截短历史换取速度 |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli) · 110,269 | [相邻工具分组](https://github.com/google-gemini/gemini-cli/blob/65067659da4db7a7f354379b7aa118b3cf2b749a/packages/core/src/scheduler/scheduler.ts#L513-L578)、[UTF-8 与 JSON 转义成本](https://github.com/google-gemini/gemini-cli/blob/65067659da4db7a7f354379b7aa118b3cf2b749a/packages/core/src/utils/tool-utils.ts#L174-L313) | 将并行和串行调用分别比对。按实际字节限制写盘缓冲区，模型估算沿用 UTF-16 规则，重放窗口沿用此前单位 |
| [Zed](https://github.com/zed-industries/zed) · 97,634 | [局部重测消息行](https://github.com/zed-industries/zed/blob/653d9b9fb1201edc55902db5996e190e260f720c/crates/agent_ui/src/conversation_view.rs#L2153-L2183)、[流式搜索重扫延迟](https://github.com/zed-industries/zed/blob/653d9b9fb1201edc55902db5996e190e260f720c/crates/agent_ui/src/conversation_view/thread_search_bar.rs#L44-L47) | 在能确认高度属于当前列表时按块更新。审批、取消、工具边界和末尾文本保持及时可见，未延迟整条事件流 |
| [Goose](https://github.com/aaif-goose/goose) · 58,239 | [SQLite 过滤聊天记录](https://github.com/aaif-goose/goose/blob/250d77def390b48065d22aa8841e1404361b69d8/crates/goose/src/session/chat_history_search.rs#L143-L210) | 对稀疏命中，把物理行号作为单个参数交给 SQLite。仍核验源版本、元数据行和实际覆盖范围，索引不完整时回退 |
| [Aider](https://github.com/Aider-AI/aider) · 50,605 | [按文件变化校验标签缓存](https://github.com/Aider-AI/aider/blob/5dc9490bb35f9729ef2c95d00a19ccd30c26339c/aider/repomap.py#L234-L266) | 扫描结果和实际打开的文件版本相符才写缓存。用文件设备号、文件号、字节数和纳秒修改时间区分追加及替换 |
| [LangGraph](https://github.com/langchain-ai/langgraph) · 46,807 | [检查点的游标与查询限制](https://github.com/langchain-ai/langgraph/blob/2d0dc8c66c5b11e74e58dbe7fa01a09b28158d26/libs/checkpoint-sqlite/langgraph/checkpoint/sqlite/__init__.py#L350-L374) | 游标有效期间维持稳定顺序。没有后续页时不保留新快照，已签发游标可重试末页，超时才释放 |

## 如何核验

1. 使用两份隔离副本、固定的依赖和临时用户目录。先运行 `bun run check:impact`，按仓库规则处理 CLI 核心变更的审批和检查。通过 [离线测试工具](../scripts/pr/test-environment.ts) 隔离用户配置，不连接真实模型。
2. 用 `bun run verify` 检查功能，用 `bun run check:native` 验证目标平台构建。在原版与候选分别检查 CLI 帮助、标准问答、流式工具、拒绝权限、重连恢复、超大记录和逐条历史一致性。对比 [性能脚本](../scripts/perf) 的进程树采样，分列源码和安装包指标。
3. 本轮版本调整前，隔离环境综合验证 10 项通过、0 项失败、3 项跳过，Windows 原生检查另行通过。覆盖率工具统计的变更行中 976 / 991 命中。额外两项 Windows 符号链接测试在两版上都受权限限制。版本调整后另行核验界面与更新逻辑，包和更新协议使用 `1.0.1`，桌面显示 `1.01`。
