# 07 文献、GitHub 与科研创新联调

## 结论与使用路径

07 已把 04、05 的本机授权接到 06 的生产宿主。下述实测来自 07 工作树。04、05、06 各自交接中的历史时延、跨进程截图和单树测试结果另存，未计入本页。此次使用临时会话、合成 PDF、本地 SQLite 和回环模拟上游，全程无真实账号、模型费用或外部请求。

1. 选择本机的普通项目会话。需要文献时，在文献库为该会话启用、导入并确认选集。需要 GitHub 时，在同一会话启用 GitHub，选择访问方式、订阅并同步。等待当前订阅和选集显示后再开启科研创新。切换页签时保留来源页签，关闭来源页签会撤掉相应借用。可以只开一种来源，也可只粘贴资料。
2. 打开「科研创新」，选中同一会话，打开「在本次会话中启用」。输入问题，按需要勾选文献选集和具体订阅。仅题录条目没有正文。新增来源和重新连接后的授权需关闭再开启科研创新，重新确认。工作流关闭时此功能不可用。
3. 保持模型调用数和 token 上限为零即可本地整理。私有资料须单独勾选「允许在线复验所选私有仓库的访问权」。关闭此项会跳过私有来源，显示覆盖缺口。05 的临时解读授权、06 的在线读取和 06 的模型发送分别生效。要把私有摘录发给模型，还需选择模型、预算、GitHub 资料类别，明确勾选「本次也允许模型使用所选私有 GitHub 证据」。
4. 打开支持或反驳的引文。论文先经 06 复核，再用 04 的模块修订定位原始 PDF 和页段。GitHub 显示原始事件和可用的 SHA，点击打开前再次核对事件地址与 SHA。导出会重新读取报告、校验修订和引用，记录保留原 scopeId、来源、修订、单元、UTF-16 区间和摘要。
5. 「停止」保留剩余额度。恢复须再次确认相同资料、模型和范围。关闭科研创新、切换会话或退出服务会终止当前访问并清除预览。退出 06 不删除文献、批注、订阅或普通聊天。进程重启后仅有回执，恢复需重新授权并提供相同内容。

## 集成决定

- 统一选择接口为 `/api/research/selection/:sessionId`。PATCH 使用全局 `expectedRevision`，watch 使用 `?module=brainstorm&revision=<moduleRevisions.brainstorm>`，业务请求各用本模块修订。GitHub 另验访问 epoch。04 第二个窗口尝试绑定已有 watch 会收到 409，首个窗口继续工作。收到迟到的启用回执时，桌面只在原连接释放对应授权。
- 06 只从已经握手的宿主读取该会话的确认范围。授权证明由宿主提供，绑定本机主体、项目、会话和权限生命周期。04 复核有序选集、文献版本与附件解析修订。05 校验稳定账户、仓库、订阅代次和可见性，私有选项仅显示订阅标识。启动页列选项时不打开私有正文或自动联网。
- 06 分别在各自 scope 内调用 `paperHost.withSource` 与 `githubHost.withSource`，交给独立的 01 读取器验证。证据原标识不改写，回调结束即停止读取。GitHub 每次借用、检索、读取原文和定位均可能再次耗用在线检查。06 的 `networkRequests` 记录私有复验操作次数，实际网络请求以 05 连接统计和回环端捕获为准。
- 04 选集变化、05 对应订阅停用、修订或连接变化使相关任务失效。06 watch 通过 `source-revoked` 发送来源类型、可选订阅标识和受影响的运行 ID，不带标题或正文。失效任务中止、清除报告和工作流临时结果，桌面取消在途读取、关闭对应原文并丢弃迟到结果。其他本地运行、其他订阅的定向同步继续有效。项目或本机身份整体失效则结束会话。GitHub 上游在闲置时撤销权限，最早在下次受控在线检查时发现，已发出的数据无法追回。
- 06 继续使用内置 Workflow VM。调用、上下文及模型 token 在整次运行内共用预算，发送前写入预扣，取消或缺少可信用量时按上界结算。回执文件为配置目录下的 `cloudspire/db/brainstorm-receipts.sqlite`。原文、模型答复和临时授权不进入该回执。升级与回退需保留用户资料、旧库备份与原件，不应删除或降级数据库来恢复授权。

## 07 实测

| 分组 | 结果 | 关键覆盖 |
| --- | --- | --- |
| A | 6 通过，138 断言，7.41 秒 | 真实宿主、统一路由、异 scope、私有权限、停止与迟到结果 |
| B | 34 通过，784 断言，3.15 秒 | 碰撞、跨项目拒绝、空页续取、修订、单来源、回调期限与撤权 |
| C | 19 通过，1600 断言，2.55 秒 | 30 题经原 deep-research 和两个 06 策略、并发与重试预算、3 类回环协议、回执升级及崩溃恢复、普通工具列表 |
| D | 17 通过，192 断言，3.00 秒 | 04 真实路由、双窗口、项目替换、权限和 06 API |
| E | 21 通过，618 断言，1.71 秒 | 05 API、每次读取复验、资料授权与临时解读、通知 ACK 和取消 |
| F | 8 通过，87 断言，0.89 秒 | 定向检查 04 读取批次、同步和异步来源、外部文件变化、恢复与回滚 |
| G | 3 个文件共 27 通过，17.69 秒 | 桌面授权表单、在途撤销、导出、引文、PDF 定位、GitHub 外链前复验 |
| H | 47 通过，1,225 断言，10.63 秒 | 补测 04 握手、旧路径、32 组合和 06 实际借用，部分覆盖与 A、D、F 重叠 |

H 复核了 04 的连接时序。此前仅启用、未连接时请求目录会返回 200，已用临时库复现。修复后同一模块修订的 watch 建立前，目录、导入、恢复及分段恢复均返回 403，不创建库文件。桌面收到首字节后再访问文献库，专用 CLI 须经此连接选集并授权新会话。统一 watch 和旧的 `/api/research/papers/selection/:sessionId/watch?revision=…` 均有回归。第二个窗口不能抢占已连接的修订。撤销连接同时结束在途借用和关联的专用会话，旧修订不能用于新连接。

A 的统一路由用例经真实 `handleApiRequest`、临时 JSONL 和模块 watch 完成托管 PDF 导入、选择、同步、创建、查询与复验。已核对第 2 页、原文件逐字节一致、GitHub 反证原始事件和固定 SHA。私有反证可在本地显示，未同意分享时模型接收的请求只有获准的论文证据。在另一用例中，已读取私有原文后、模型发送前切换模拟账号，模型端捕获 0 次请求，通知流没有私有正文。真实 GitHub 宿主验证了 0、1、64 个不同订阅及 65 越界和重连失效。阻塞回环模型响应后停止并重复请求、恢复，实际发送共 1 次，预扣只结算 1 次。

A 使用了模拟 GitHub 和模型服务，G 使用 jsdom、模拟网络、模拟 PDF 画布与外部打开动作。两组证据分别覆盖服务和组件，未在此处执行真实桌面跨进程验收。G 首次在受限沙盒中因 esbuild 子进程 EPERM 无法启动，获准后保持临时用户目录运行。原先撤销无关订阅会关闭 06 整页、已取消的暂停请求会影响有效借用，均已通过失败用例复现并在修复后通过。按用户要求未做长测、性能采样、Windows 构建。离线 30 题只验证固定输入和预设断言，未做独立人工盲评。未据此判断真实模型质量、实际费用或发布就绪状态。

## 复验命令

A 至 G 用 07 临时隔离入口 `bun --no-env-file artifacts/07/run.ts` 执行下列参数。H 使用下列正式入口。复验在 07 根目录使用保留的隔离入口，各行独立执行。B 使用 07 已导入的同树夹具。C 保持默认短测，不开启 `B06_PROFILE`。

```powershell
# A
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file test --max-concurrency=1 ./src/server/services/research/brainstorm/desktopSources.test.ts
# B
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file test --max-concurrency=1 ./src/server/services/research/brainstorm/host.test.ts ./src/server/services/research/brainstorm/sources.test.ts ./src/server/services/research/brainstorm/siblingSources.test.ts
# C
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file test --max-concurrency=1 ./src/server/services/research/brainstorm/workflow.test.ts ./src/server/services/research/brainstorm/provider.test.ts ./src/server/services/research/brainstorm/receipts.test.ts ./src/server/services/research/brainstorm/comparison.test.ts ./src/tools/ResearchBrainstormTool/ResearchBrainstormTool.test.ts
# D
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file test --max-concurrency=1 ./src/server/services/research/library/lifecycle.test.ts ./src/server/api/research/brainstorm.test.ts
# E
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file test --max-concurrency=1 ./src/server/api/research/github.test.ts
# F
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file test --max-concurrency=1 ./src/server/services/research/library/source.test.ts ./src/server/services/research/library/library.test.ts ./src/server/api/research/papers.test.ts -t 'public reader paginates|in-flight revocation|injectable scan|desktop and selected scans|catalogue hints|only the approved project|portable restore keeps|multi-part backup cursors'
# G
bun --no-env-file scripts/quality-gate/research/run.ts exec --desktop node node_modules/vitest/vitest.mjs run --maxWorkers=1 src/pages/research/brainstorm
# H
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file test --max-concurrency=1 ./src/server/api/research/papers.test.ts ./src/server/services/research/library/lifecycle.test.ts ./src/server/services/research/brainstorm/desktopSources.test.ts ./src/server/api/research/selection.test.ts
```
