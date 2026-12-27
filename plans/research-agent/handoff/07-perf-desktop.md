# 07 桌面性能增量

来源为 `../perf-next-wave` 的未提交改动，与 07 同为 `137d22aef81f8be1f52b02f00799e8a86703d6c6`。在 01～06 集成后只读比对来源，先选择 6 个独占文件，以 `artifacts/07/perf.py desktop-list` 核对来源摘要、生成独占补丁并通过 `git apply --check` 后导入。再于 07 内按实际调用链调整。重叠文件只改相关代码，保留 04 的撤销通知和 03 的工作区可见性判断。

## 采用的改动

| 路径均相对 desktop/src | 行为和取舍 |
| --- | --- |
| `lib/streamingMarkdownSegments{,.test}.ts` | 避免每次把全部旧段拼成新字符串。逐段核对完整前缀，文本相同且没有新段时复用原数组。引用判断合入原来的围栏扫描，识别换行、转义括号、列表和引用嵌套。中段等长替换会重新切分。仍要核对前缀字符，不能称为常数时间。 |
| `stores/sessionStore{,.test}.ts`、`components/layout/sidebarTaskGroups.ts` | 列表归并和侧栏分组每行只解析一次时间戳，保留本地自然日和置顶顺序。归并按 ID 与全字段浅比较保留未变行和数组。消息数和权限无变化时避免通知，空会话转为非空的清理仍执行。按快照建立弱引用索引，两份同名记录仍按会话 ID 独立更新。 |
| `stores/taskStore{,.test}.ts`、`components/tasks/SessionScheduleMark.tsx` | 按任务数组身份建立已挂接任务索引，保留原完成态、停用态和重新分配规则。每次任务数组替换扫描一次，空结果共享稳定引用。 |
| `pages/ActiveSession{,.test}.tsx` | 只订阅页面渲染实际需要的状态，流式正文只传递有无文本的变化。保留原消息列表和计时器订阅。覆盖空态、后台变化和切换会话。 |
| `stores/chatStore.ts`、`stores/chatStore.openingDelta.test.ts` | 活动会话无积压时立即展示首片。后续及后台片段仍按原来的 50 ms 窗口批处理。显示中的文本和排队文本沿用原完成、停止、工具边界清空顺序。 |

未迁入流式双存储与原地修改、简化消息重载摘要、固定行高的侧栏虚拟化。它们还需要分别核对其他正文和计数订阅者、等长替换后的布局、可变行高与键盘焦点。重连预热及休眠事件保持 07 原有行为，避免改变跨进程生命周期。本批未改 Electron、打包或持久化格式。

## 07 本地证据

- 改前定向用例复现 4 种引用漏判。两次后续正文与时钟变化触发了两次模拟输入区渲染，改后为 0。试验限定在页面组件与原订阅关系，不能换算为整页帧率。
- 在相同 Bun 进程分别读取 HEAD 与 07 的切分函数，使用 10 次重复的 `'Summary of the local sample. '.repeat(96) + '\n\n~~~ts\nconst map = { [key]: value }\n~~~\n\n'`，末尾追加 `end`。总长 28,263 字符，从第 120 字符开始每次再显示 120 字符，最后一次截至末尾。236 次调用均核对 `settled.join('') + live` 与本步原文一致。累计 live 长度从 3,355,863 降至 332,085，返回 settled 数组的引用变更次数从 236 降至 11。这是合成分段工作量计数，不代表真实模型耗时、费用、p95 或端到端渲染倍数。
- 在 07 根由临时 `artifacts/07/run.ts --desktop` 隔离环境执行下列离线检查。现从仓库根目录复验时，给每条命令加前缀 `bun --no-env-file scripts/quality-gate/research/run.ts exec --desktop`。首次沙箱阻止 esbuild 启动，复验改由受控执行环境运行，保留临时 HOME 等隔离。

```powershell
node node_modules/vitest/vitest.mjs run --maxWorkers=1 src/lib/streamingMarkdownSegments.test.ts src/components/layout/sidebarTaskGroups.test.ts src/components/tasks/SessionScheduleMark.test.tsx src/stores/sessionStore.test.ts src/stores/taskStore.test.ts src/pages/ActiveSession.test.tsx
node node_modules/vitest/vitest.mjs run --maxWorkers=1 src/pages/ActiveSession.test.tsx -t "skips composer renders"
```

前两条命令覆盖 6 个文件，209 项通过。个别已有组件用例有 React `act` 提示，离线错误夹具也会记录预期异常。针对新增页面用例补充异步等待及后台变更后单独复验 1 项通过，未见该项警告。该次复验不重复计数。

首片独立用例按上述 Node 方式启动时遇到自动审批超时。集成负责人改用下列原生 Bun 沙箱命令完成复验，4 项通过，Vitest 用时 5.58 秒，命令总耗时 6.778 秒。与前述用例合计 213 项通过。

```powershell
bun --no-env-file scripts/quality-gate/research/run.ts exec --desktop bun --no-env-file node_modules/vitest/vitest.mjs run --maxWorkers=1 src/stores/chatStore.openingDelta.test.ts
```

此前已在隔离环境的 Bun 与 jsdom 同进程加载真实 `chatStore`、`tabStore`，禁用网络、通知和声音，模拟 WebSocket 发送。实际断言了前台首片同步出现、旧快照未变、后台排队时切回不会逆序、完成前后内容只出现一次、停止时保留已排队文本并忽略迟到片段，退出 0。独立新增测试还包含工具边界与 49/50 ms 的精确计时。以上手工断言不重复计数。

没有运行 Windows 编译、长时压力测试或完整发布门禁。回退时只逆转本批文件中列出的变更，尤其应保留 `ActiveSession.tsx` 的工作区显示判断、`chatStore.ts` 的文献撤权分支与对应 07 测试。
