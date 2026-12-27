# 07 · 桌面共享接线与短测

本轮交付目标为合入本地 `main` 并清理 01～07 工作树。本文命令从仓库根目录运行，保留的脚本和相对路径可在清理后继续使用。

第一阶段于 2026-12-27 复核 02～06 桌面接线，基线 `137d22aef81f8be1f52b02f00799e8a86703d6c6`。当时 `desktop/` 共 132 个变更路径，其中 43 个原跟踪文件、89 个未跟踪文件。对照来源差异与未跟踪清单，桌面来源路径均已纳入 07。这些历史数量不含后来的性能优化与界面调整。

## 从哪里开、如何退出

以下记录保留第一阶段的接线细节。最终界面将文献库、GitHub 追踪、科研创新放在侧栏的「研究」分组，展开不等于授权。图标侧栏仍有三个入口。科研创新也可以只使用一种来源或手工材料。实际操作见[使用指南](07-usage.md)，隔离复验和覆盖范围见[桌面预览记录](07-ui-smoke.md)。

| 功能 | 用户操作 | 退出与恢复 |
| --- | --- | --- |
| 02 会话记忆 | 本机 CLI 会话右键“会话记忆模式”，或在设置的记忆页选“管理会话记忆”。选 Billion Context 后点“仅对此会话启用”。如显示尚未连接，先回会话发送普通消息，再打开确认。需要回读时另选“仅授权下一条消息”。 | 选“普通记忆”并等回执。单轮授权限五分钟和对应模型，下一条消息、斜杠命令或发送后取消均会消耗，切模型或切回普通可撤销。普通记忆沿用原设置。 |
| 03 上下文洞察 | 点聊天输入区的上下文用量入口，进入“上下文洞察”，打开“为本会话开启洞察”。窗口、请求时间线、多 Agent、看板和片段管理分开读取。 | 关开关才停用。Esc 只退出查看。02 未开启或尚在等待 CLI 时，管理只读。切连接或凭据会清除当前视图，重启服务需重新选择。 |
| 04 文献库 | 本地桌面侧栏点“文献库”，选项目会话，再点“为本次会话开启”。可选其他目录创建标准会话，不会自动激活为当前聊天。导入和选择文献后，联网补全、与新会话分享均须另行确认。 | “关闭文献库并结束分享”或关标签结束授权。可保留给已配对的聊天，或同一父会话的 GitHub 页。切去其它普通会话、断开或退出则停用。已保存的原件、笔记继续留在本地。 |
| 05 GitHub 追踪 | 先打开普通父会话，侧栏点“GitHub 追踪”并点“为当前会话开启”。初始“仅本地”。联网、私有访问和解读分别选择。“计划与提醒”中的“桌面提醒”须独立开启。 | “关闭追踪”、关标签、切父会话、断开均停用。关注与事件仍在本地，重进不继承联网、自动刷新和提醒。通知文案只传数量，系统接受且授权仍有效才 ACK。 |
| 06 科研创新 | 双源模式先在同一普通会话下分别启用 04、05 并保留两个标签。点侧栏“科研创新”，检查项目会话并打开“在本次会话中启用”。勾选需要的文献、订阅，或自行粘贴材料。不默认勾选来源，也不代选私有在线核验或发给模型。 | 关闭开关、窗口或切会话停止当前工作并清掉预览。悬浮窗口不另开标签，也不接管别的窗口的临时授权。重新打开后重新选择，恢复任务需要重新确认范围与预算。 |

普通会话同时作为 04、05 的父会话时，可以从 04 切到 05 再打开 06，也可先启用 05 再到 04。不把 04 专属分享聊天或 05 专属代理当成这个父会话。若文献库另选了项目会话，请回到对应的普通会话再开始双源操作。关闭研究标签不调用聊天删除接口，不进入重开聊天栈。重启不恢复临时标签或授权，旧布局中把这些特殊 ID 错标成普通会话也会过滤。

## 14 个桌面重叠路径的处理

下列路径相对 `desktop/src/`。逐块核对共同基线和来源差异后组合。

| 路径 | 来源 | 决策 |
| --- | --- | --- |
| `api/client.ts` | 02、03、04、05、06 | 合并 PATCH 选项、DELETE 请求体、二进制缓存控制、外部取消与 keepalive。研究请求绑定原服务，禁止跳转、缓存、诊断上报和跨服务恢复。普通 GET 仅支持同一连接身份下的既有恢复。 |
| `api/client.test.ts` | 03、06 | 同时保留恢复期间切服务的中止与绑定请求的隐私断言。 |
| `components/layout/ContentRouter.tsx` | 04、05 | 两个惰性页面独立挂载，加载时显示本地化状态。保留会话标签和已有授权，结束对应标签时卸载，避免误走空白聊天页。 |
| `components/layout/Sidebar.tsx` | 02、04、05、06 | 保留会话菜单、文献库、追踪和科研创新弹窗。切服务时撤掉研究入口与弹窗。特殊标签上打开 06 使用保留的普通会话作为初始值。 |
| `components/layout/Sidebar.test.tsx` | 02、04、06 | 保留原入口测试，补 05 及选择父会话、切服务关弹窗、浏览器隐藏行为。 |
| `components/layout/TabBar.tsx` | 04、05 | 分别注册图标和当前语言标题，不用缓存标题冒充会话。 |
| `stores/tabStore.ts`、`stores/tabClose.ts` | 04、05 | 保存、恢复、关闭、重开同时核对类型与 `__papers__`、`__github__`。未改持久化结构。 |
| `dev/ComponentGallery.tsx` | 02、03、04、06 | 保留记忆及用量回执、洞察测量、文献 PDF、科研范围表单四组预览。05 原树未提供同文件预览。 |
| `i18n/locales/en.ts`、`jp.ts`、`kr.ts`、`zh-TW.ts`、`zh.ts` | 02～06 | 第一阶段静态逐键核对，每种语言 899 个不重复 research 键，含 context 72、insights 133、library 333、github 206、brainstorm 155。与英语相比缺项、额外项、插值参数差异均为 0。 |

## 共享边界与集成修复

- 新的 `api/researchSelection.ts` 对完整 v1 快照、会话 ID、可用列表和五个模块修订做校验。GET/PATCH 走 `/api/research/selection/:sessionId`，仅单项 PATCH 使用全局 revision。02 下一轮许可使用 memory 修订，收到授权后再 GET 对齐全局版本与有效期。03 查询使用 insights 修订，变更前复核 memory 和 insights，不因无关来源变化废弃有效预览。
- 04、05、06 通过 `/watch?module=…&revision=…` 绑定各自的模块修订。04 等待字节 1 才挂载目录，05、06 等待 NDJSON ready，05 业务请求另带 epoch。超过等待时间或连接失效时撤销。第二窗口看到已激活来源会拒绝接管。普通交互碰到 409 让用户刷新。关闭时先撤 watch，若 PATCH 遇 409，仅在 GET 确认同一模块仍为原修订、全局版本确已变更时以新请求 ID 重试一次。已关闭或被其它窗口替换即停止。
- 复现旧聊天在切服务器、换凭据后收到 visibilitychange 仍发 Git 请求，以及新连接同名会话复用旧请求的三个失败。现在 `hooks/useSessionGitInfo.ts` 和 `api/sessions.ts` 按连接身份拦截定时刷新、聚焦、返回前台、晚到结果与错误合并。普通同身份 sidecar 恢复仍可用。04 新建会话也带原服务约束与取消信号。
- `lib/desktopNotifications.ts` 保留对 `side-github-` 的通用预览抑制。05 仅接受明确启用且回执一致的通知设置，只接收有效的有限数量摘要 ID 与正整数计数，拒绝含正文的伪 ID，发送失败、撤销或关闭通知后不发 ACK。测试替换了系统通知边界。

## 第一阶段离线短测

下表记录第一阶段使用临时运行器的实测。原运行器隔离了 HOME 等用户路径，在退出后删除临时目录。esbuild 首次启动被沙箱拒绝，随后通过获准的隔离方式完成。未连接公网、真实账号、通知服务或模型。

从仓库根目录使用现有隔离脚本即可复验。下例对应第一组，其他组请把 `--maxWorkers=1` 后的内容替换为表中该组参数。脚本将工作目录切到 `desktop/`。如需使用 Bun 和内联 Zod，可参考[定向组件复验](07-ui-brainstorm.md)替换文件列表。表中带 `-t` 的组须在该脚本的 Vitest 选项中设置 `testNamePattern`，值为 `-t` 后的筛选表达式。

```powershell
bun --no-env-file scripts/quality-gate/research/run.ts exec --desktop node node_modules/vitest/vitest.mjs run --maxWorkers=1 src/hooks/useSessionGitInfo.test.tsx src/api/sessions.test.ts src/api/client.test.ts
```

| 组 | 传给 Vitest 的参数 | 观察结果 |
| --- | --- | --- |
| 连接、Git | `src/hooks/useSessionGitInfo.test.tsx src/api/sessions.test.ts src/api/client.test.ts` | 80 通过，包含修复前失败的三例。 |
| 记忆、原文 | `src/components/research/library/libraryApi.test.ts src/components/research/library/OriginalView.test.tsx src/api/researchContext.test.ts src/components/research/context/SessionMemoryDialog.test.tsx` | 67 通过。初次 04 API 有 6 个失败，原因是 jsdom 缺少 AbortSignal.any。提取 04 已有测试兼容层供 04、06 共用后重测通过。 |
| 洞察 | `src/components/chat/insights/Timeline.test.tsx src/components/chat/insights/Management.test.tsx src/components/chat/insights/ContextInsights.test.tsx src/components/chat/insights/Agents.test.tsx src/components/chat/insights/Dashboard.test.tsx` | 93 通过。32 个开关组合在一条用例内遍历，覆盖标准记忆下拒绝管理等客户端边界。 |
| 文献 | `src/components/research/library/libraryApi.test.ts src/pages/research/library/ResearchLibrary.test.tsx src/pages/research/library/LibraryWorkspace.test.tsx -t 'library desktop\|ResearchLibrary\|chat\|share'` | 69 通过，20 未选。含上一组重复的 9 个 libraryApi 测试。 |
| 通知 | `src/pages/research/github/GitHubIntelligence.test.tsx src/lib/desktopNotifications.test.ts` | 33 通过，含下一组重复的 8 个追踪测试。 |
| 选择与标签 | `src/api/researchSelection.test.ts src/pages/research/github/GitHubIntelligence.test.tsx src/stores/tabStore.test.ts src/stores/tabClose.test.ts` | 83 通过。负向用例有预期的模拟断线、删除失败日志。 |
| 侧栏与双来源 | `src/components/layout/researchTabs.test.tsx src/components/layout/ContentRouter.test.tsx src/components/layout/Sidebar.test.tsx src/__tests__/memorySettings.test.tsx -t 'source watches\|ContentRouter tab surfaces\|Session memory\|session memory\|Research Brainstorm\|desktop phone setup entry\|Phone connection in the top rail'` | 27 通过，207 未选。原路由器的草稿和浏览器层测试有 Suspense 的 React act 告警。 |
| 追踪其余组件 | `src/pages/research/github/Review.test.tsx src/pages/research/github/Panels.test.tsx src/pages/research/github/Activity.test.tsx src/pages/research/github/Controls.test.tsx` | 15 通过。 |
| 标签栏、撤权和共享计量 | `src/components/layout/TabBar.test.tsx src/stores/chatStore.paperLibrary.test.ts src/stores/contextUsageStore.test.ts -t 'transient research tabs\|settings tab title\|paper revocation\|shared requests\|shared meter request\|obsolete process response'` | 6 通过，144 未选。 |

上述 9 组去重后 456 个用例通过，含 30 个测试文件。从 Markdown 源码复制筛选表达式时，请把表格中的 `\|` 还原成 `|`。不同组按改动分阶段执行，未把每条都在最后一个文件写入后重跑。`git diff --check -- desktop` 通过。逐份核对 07 研究路径并扫描未跟踪源码，未发现残留冲突标志。

## 最终预览和复验范围

- `researchTabs.test.tsx` 在 jsdom 中挂载真实 ContentRouter、文献库、GitHub 追踪和科研创新组件，HTTP 返回合成快照。确认未启用时不请求、三个 watch 同时存在、相同来源 ID 的论文和仓库分别勾选、关闭一个不撤销其它两个。这项测试不覆盖真实窗口、服务器入库、外部网络、工作流或费用。
- [桌面预览](07-ui-smoke.md)实测侧栏 `v1.01`、设置 System/About 中的 `Version 1.01`，切到简中能看到「研究」分组和文献库关闭页。版本定向轻测 2 项通过、15 项未选。
- 同一普通会话中，用 Project path 导入 `alpha.pdf` 并选中，刷新 `lab/example` 得到 3 条事件。科研创新报告显示 1 组分歧、2 条证据，原文可回查 PDF 第 2 页第 2 段和 GitHub 的 40 位 SHA。深色主题复验时，两次 Escape 各自只关当前详情并返回对应按钮，第三次才退出报告并返回侧栏。关闭再开保留资料，GitHub 回到仅本地。关闭研究标签再重载只恢复普通会话。
- 本轮[嵌套弹窗与报告](07-ui-brainstorm.md) 3 个文件 36 项通过，[范围表单与文献库](07-ui-library.md) 3 个文件 71 项通过。各组与早期结果分开记录，不跨阶段相加。
- 文献库另选项目后，使用双来源前应核对两边的父会话。第二窗口看到原窗口已经启用时会拒绝接管。本轮未实测真实双窗口、系统通知、全部语言和主题组合或原生冷重启。未执行完整 `--full`、全量 verify、Windows 构建和长测。
