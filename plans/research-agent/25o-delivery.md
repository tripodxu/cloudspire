# 25o · v1.05 交付与验证

2027-01-01 UTC · [实现索引](25-agent-implementation.md) · [用户指南](../../docs/cases/weather-research.md) · [模型实测和失败记录](25n-live-review.md)

## 先看一次可复核的反例

本地交付目录为 `artifacts/windows-1.05-0157ce0/`。安装包、数据和验收日志均不提交到源码仓库。[打包源码](https://github.com/tripodxu/cloudspire/tree/0157ce081f82b3d51083d12b7bebde0219383182)只取已提交文件。界面版本为 **v1.05**，Windows 更新器沿用三段版本 **1.0.6**。作者字段为 `tripodxu <xd040402@gmail.com>`。

1. 打开 `demo/README.md`。演示压缩包可单独带走，保留目录层次。若数据移到别处，将手册示例的目录换成实际路径。
2. 项目对话开启一次**科研创新**。在同一条消息里输入“请比较两套风速预报在共同站点上的误差，核对文献索引与原文。”并带上 `demo/wind` 的完整路径。先看研究计划、仅本机标志和文献身份冲突，再核对共同样本与逐站误差。
3. 查看删站复核。7 站等权比较候选两项指标略好，去掉 PHLI 后 MAE 持平、RMSE 排名反转。这个例子说明结论对站点选取敏感。产品时段与实际到报信息不全，不能据此推荐业务系统。
4. 在**副本**中把观测替换成 `demo/temperature/observations.csv`，再恢复。看原结论撤回、恢复后重新计算，以及未变文献为何不必全部重读。按[目录复核记录](25p-local-review.md)核对读入次数。
5. 从 `demo` 中另外八份公开材料任选一份。仅将问题和它自己的 `input` 交给模型。核对工具和来源后再评价正文。不要把本页、其它答卷、评分标准或答案附件一并提供给模型。

[组件对照](25q-components.md)用同一输入隔离了摘要回读、反例重排和分支的效果。上述桌面操作走本机文件服务。使用已接入模型的单题命令在 `demo/README.md` 中另列，两类试验分别留证。

若现场更适合读论文，打开 `papers/README.md`，只选 HESS 原件并要求逐处核对表 1 与相邻正文。先让 Agent 标出差异，再拿期刊附表独立检查。复核时可见同一 92% 条件下表中 79.9%、正文 79.7% 两个不同读数。附表与论文表格一致，差异成因仍不清楚。详见[期刊原件与行列核对](25r-published-tables.md)。

## 交付清单

| 文件 | 用法 |
| --- | --- |
| `cloudspire-1.0.6-Windows-x64-Setup.exe` | Windows x64 安装程序。未签名，未安装到用户机器，未发布自动更新 |
| `Cloudspire-v1.05-demo.zip` | 10 组真实公开材料及手册，46 个文件。已逐文件比较解压数据与原件 |
| `Cloudspire-v1.05-grid.zip` | [格点复算](25e-weather-compute.md)的独立材料，14 个文件。含 NOAA 归档段、4 份 CF NetCDF、两份回执及两条检查路径。解压后先读 `grid/README.md` |
| `Cloudspire-v1.05-papers.zip` | 两篇原始 PDF、期刊附表、手册、检查脚本及清单，共 9 个文件。独立复核和应用内复查分别说明 |
| `demo/evidence/reproduce.py` | 只依赖 Python 标准库。对照原始报文和站点观测，重新计算误差与删站结果 |
| `SHA256SUMS.txt`、`package-inspection.json` | 对照安装程序、更新元数据、拆包结果、桌面入口、内嵌服务和移动资源 |
| `verification/` | 检查脚本与本次解包程序的隔离回环测试日志。没有用回环答卷作实机演示 |

安装程序为 213,781,478 字节。以下是安装程序和三个演示包的 SHA-256。

```text
e9d341f7c221ba4561e413ca83a82d457015e1039b725addbb355c0689ca486f  cloudspire-1.0.6-Windows-x64-Setup.exe
4736015de5a62ccb3b7758c36eb20d11e33bd7349929c8d627679dcf76de4e32  Cloudspire-v1.05-demo.zip
14561b03b93f57ebb4c38d2fe81865e41728c1dd51eed54dd046d5726e871594  Cloudspire-v1.05-grid.zip
1654020a2d974ff71d750bcd422ab314407f468208e52a4fb0a8778d36d7b9e9  Cloudspire-v1.05-papers.zip
```

## 验收记录

| 范围 | 状态和证据 |
| --- | --- |
| Windows x64 | `electron:build`、`test:compiled-sidecar-smoke`（49 项通过、2 项跳过）、`electron-builder --win nsis --x64 --publish never`、`test:package-smoke` 通过。拆包复核 1,292 个文件、10,281 个更新分块、23 个路由入口和 27 个移动脚本包。检查了中英文附录标签 |
| 解包程序启动 | 使用空白临时目录和后台窗口。首轮把可见性作为通过条件，因隐藏运行超时。按仓库启动检查复测，记录到 `did-finish-load` 和 `after-final-show`，`/health` 为 `ok`，`/` 返回 HTML，用时 1.824 秒。保留 `verification/extracted-start.json`。未检查安装后前台窗口的视觉表现 |
| 提取的服务程序 | SHA-256 为 `0e2f486edc7509df1a24844d11fe35bd72faf7fb967199f0ba7cd363cffb36e0`。科研范围、启动、混合目录、格点和文献库 5 条回环场景通过。另用 HESS 原件重新定位 4 个证据点、13 个未分列片段，检查授权裁图、像素及撤回。内置 `extreme-weather-diagnosis` 展开后 17 个文件逐字节一致，16 项算子自检通过 |
| 桌面与单输入框 | [五份公开原件替换](25p-local-review.md)用实际文件服务核对撤回和恢复。`0157ce08` 的 HESS 浏览器检查读文献 10 次，未执行目录脚本。另有隔离浏览器回归覆盖文献库与会话互跳、选区授权、保存一条笔记、撤权重载、仓库历史和头脑风暴。Windows 与 Linux 时次、站点、目录匹配各通过 310 项。桌面类型检查和改动文件 ESLint 通过 |
| 图表与原文 | [两篇原件](25r-published-tables.md)共 41 页，图表 29 项，可裁取 17/21 幅图。5 张表中 61 个片段未分列。[另 11 篇的题注复核](25s-caption-checks.md)重开 235 个文字位置。开发中修正过的 10 篇和最后留出的 1 篇分开计。超过 32 MiB 的文件另列 |
| 科研工具与中断 | 回归包括单篇摘录、两次截断、原件过期、适用范围和时段分母。截断可保留位置，未交付仍计失败。较早批次有 415 项隔离检查及 3 条 CLI 回环。后续速率和适用范围批次 Windows 327 项、Linux 328 项通过。源码追溯与文献身份批次两端各通过 106 项。批次有重叠，不相加 |
| 外部文献库 | [Zotero 同步](25f-zotero-sync.md)专项 30 项通过，覆盖缺字段重读、版本、冲突和条件写回。另用包内程序实测 `zotero-sync --help` 和未配密钥拉取。前者列出操作，后者拒绝并写入 0 个文件。未连接用户真实库。旧导出若丢失书目类型须回读原库 |
| 格点和作业 | Windows 50 项格点检查通过，含 3 项实际加载 WeatherBench-X 的检查。Linux 通过 29 项，缺依赖的 50 项跳过。安装包带接入脚本，用户的科学计算环境单独配置。从 ARL 用标准库复算两份回执中的等权和面积误差。另在副本篡改归档、候选场、面积和回执，四种均识别。详见[273 格点实测和调度边界](25e-weather-compute.md) |
| 增量和成本 | [五个组件场景](25q-components.md)通过，包括按到报时间阻断。对同一份合成表，v1.04 与打包提交在回环中各请求 7 次、调用 5 次工具，均保留未决。请求体合计由 302,281 降至 284,037 字节，最后一次反而更长。字节数不能换算成实际节费 |
| 在线模型 | [8 道公开题共 25 次有界运行](25n-live-review.md)，含重试和修复后的回归。最后一组配对两侧均为 2/3 题、15/17 项。追加单篇回归未交付，按 0/1 题记录。后续只做离线核验 |
| 附加 TypeScript 严格检查 | 部分检查未通过。早期 `226fb00d` 与 `38c10d36` 的 17 文件诊断一致。与 v1.04 比较相同的 15 个文件，均有 16 条诊断。另对照基线和 `6a6a89ca` 的 `src/query.ts`，去掉行列号并排序后 37 条诊断逐行相同。后续新增批次逐文件复查，没有发现新增诊断。这些对照不覆盖整仓 |
| 长测与上线 | 未做浸润、整仓覆盖率或完整的无筛选 `verify`。未运行 GPU 推理、实际生产排队、外部库写入、用户配置下的安装和自动升级。没有据此宣称发布就绪或替用户启用新外部服务 |

Windows 使用 Bun 1.5.0，在低优先级的两核进程中构建。远端 `kcgl` 使用独立目录、锁和 CPU、内存限制，Bun 为 1.4.4。早期 `09432cf6` 的原生检查、25 次限额模型运行以及最终安装程序测试分别留证。初轮端到端批次触到时间上限，拆分后仍有三条进程异常退出，单条隔离复测通过。不可将分批通过计为一次完整门禁通过。

## 保持可复现

[首次提交检查](https://github.com/tripodxu/cloudspire/actions/runs/53180118631)发现四个失败分组。服务端按测试文件冷启动时，发起计算的限制值引入了证据解析的循环加载，另有一份工具说明超出预算 37 个字符。桌面端有 7 处文字和 1 处字号不符合规范，打包测试把实际需要的 PDF 原生渲染模块当成可剔除依赖。已在 [93d48c9a](https://github.com/tripodxu/cloudspire/commit/93d48c9a380150b612bc037dfa7da243c4a8c1c2)、[22012083](https://github.com/tripodxu/cloudspire/commit/220120838f52ad3171dbe003f0b8bf38bdc8541a) 和 [226fb00d](https://github.com/tripodxu/cloudspire/commit/226fb00d157480208e51f558b698cd9bdbd8dff9) 中修正。当前包保留原执行上限和工具预算，重新从提交文件构建。Windows 上跳过的是 macOS 辅助程序和 POSIX 可执行位测试。[站点部署](https://github.com/tripodxu/cloudspire/actions/runs/53180118639)在 GitHub Pages 初始化时返回 404。未改动仓库设置。

[打包提交的 GitHub 质量检查](https://github.com/tripodxu/cloudspire/actions/runs/53208557442)有 13 项成功，其中包括桌面、服务端、持久化、Agent 流程和端到端检查。其余 6 项按变更范围跳过。[此前覆盖更广的一次检查](https://github.com/tripodxu/cloudspire/actions/runs/53198819649)在 `cb41ec0a` 有 17 项成功、2 项跳过，包含文档、原生与移动端。该次[独立站点部署](https://github.com/tripodxu/cloudspire/actions/runs/53198819794)仍在 Pages 配置阶段返回 404。未改仓库设置。

最终短检查以 `eeac495f` 为比较基线，限定到本次提交。使用 `bun run check:impact` 选取影响范围，并以 `bun run verify --only impact-report --only policy-checks --only provider-contract-checks --only chat-contract-checks --only agent-flow-checks --only persistence-upgrade` 核对关键契约。打包提交上这六项全部通过。其余检查按上表的版本、平台和批次单列。远端验证资料已回收到 `artifacts/research25/kcgl/reports38.tgz`，包含 24 份报告和 215 份日志，SHA-256 为 `ff4f28477a38f1bafe6992d4165723d9243ca41df068defc4e06bc6ce556261d`。核验后已删除本轮远端专用检查目录。

以下是仓库根目录内的短检查示例。真实 API 开关与外部同步写入都不属于这组命令。

```powershell
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file test --max-concurrency=1 ./src/tools/ResearchStudyTool/study.test.ts ./src/tools/ResearchStudyTool/progress.test.ts ./src/tools/ResearchStudyTool/publications.test.ts
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file test --max-concurrency=1 -t 'a length stop after an excerpt' ./scripts/quality-gate/research/studySession.test.ts
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file test --max-concurrency=1 ./src/server/services/research/library/zoteroSync.test.ts ./src/server/services/research/library/bibliography.test.ts ./src/entrypoints/zoteroSync.test.ts ./src/server/services/research/library/library.test.ts
bun --no-env-file scripts/quality-gate/research/desktop.ts --assistant-folder
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file scripts/quality-gate/desktop-smoke/paper-library.ts --agent-turn
bun --no-env-file scripts/quality-gate/research/desktop.ts --full --only sources
```

## 外部对标

[诸葛](https://zhuge.intern-ai.org.cn/)三例目前 **0/3 可判胜**。首例的用户结果包只做清单核对，参考答案没有交给候选。所需的路径机构与风速定义、分层场、逐时场、月参考场、独立降水和海洋垂向场仍缺同版或等价证明。现有公开降水切片之间可核对字节和格点，同源资料不能充当独立检验。6 小时再分析与逐日海温也不能代替原逐时和海洋分层输入。

公开页的科学数据入口转入 OpenXLab 登录，自动审批未授权继续，未获取受限内容。按[事先约定的顺序](20-v1.03.md)，先核齐首例原始输入和读取权限，冻结判据和双方预算，完成同口径比较与独立迁移后再启动后两例。当前不具备声称优于外部系统的证据。
