# 25o · v1.05 交付与验证

2027-01-01 UTC · [实现索引](25-agent-implementation.md) · [用户指南](../../docs/cases/weather-research.md) · [模型实测和失败记录](25n-live-review.md)

## 先看一次可复核的反例

本地交付目录为 `artifacts/windows-1.05-226fb00/`。安装包、数据和验收日志均不提交到源码仓库。[打包源码](https://github.com/tripodxu/cloudspire/tree/226fb00d157480208e51f558b698cd9bdbd8dff9)只取已提交文件。界面版本为 **v1.05**，Windows 更新器沿用三段版本 **1.0.6**。作者字段为 `tripodxu <xd040402@gmail.com>`。

1. 打开 `demo/README.md`。演示压缩包可单独带走，保留目录层次。若数据移到别处，将手册示例的目录换成实际路径。
2. 项目对话开启一次**科研创新**。在同一条消息里输入“请比较两套风速预报在共同站点上的误差，核对文献索引与原文。”并带上 `demo/wind` 的完整路径。先看研究计划、仅本机标志和文献身份冲突，再核对共同样本与逐站误差。
3. 查看删站复核。7 站等权比较候选两项指标略好，去掉 PHLI 后 MAE 持平、RMSE 排名反转。这个例子说明结论对站点选取敏感。产品时段与实际到报信息不全，不能据此推荐业务系统。
4. 在**副本**中把观测替换成 `demo/temperature/observations.csv`，再恢复。看原结论撤回、恢复后重新计算，以及未变文献为何不必全部重读。按[目录复核记录](25p-local-review.md)核对读入次数。
5. 从 `demo` 中另外八份公开材料任选一份。仅将问题和它自己的 `input` 交给模型。核对工具和来源后再评价正文。不要把本页、其它答卷、评分标准或答案附件一并提供给模型。

[组件对照](25q-components.md)用同一输入隔离了摘要回读、反例重排和分支的效果。上述桌面操作走本机文件服务。使用已接入模型的单题命令在 `demo/README.md` 中另列，两类试验分别留证。

## 交付清单

| 文件 | 用法 |
| --- | --- |
| `cloudspire-1.0.6-Windows-x64-Setup.exe` | Windows x64 安装程序。未签名，未安装到用户机器，未发布自动更新 |
| `Cloudspire-v1.05-demo.zip` | 10 组真实公开材料及手册，46 个文件。已逐文件比较解压数据与原件 |
| `Cloudspire-v1.05-grid.zip` | [格点复算](25e-weather-compute.md)的独立材料，14 个文件。含 NOAA 归档段、4 份 CF NetCDF、两份回执及两条检查路径。解压后先读 `grid/README.md` |
| `demo/evidence/reproduce.py` | 只依赖 Python 标准库。对照原始报文和站点观测，重新计算误差与删站结果 |
| `SHA256SUMS.txt`、`package-inspection.json` | 对照安装程序、更新元数据、拆包结果、桌面入口、内嵌服务和移动资源 |
| `verification/` | 检查脚本与本次解包程序的隔离回环测试日志。没有用回环答卷作实机演示 |

安装程序为 213,755,338 字节。三份文件的 SHA-256 如下。

```text
6d6aabad6145dd89ab4621fa4c5f662c48d04e93a8fcf41ce8e934123b5a2800  cloudspire-1.0.6-Windows-x64-Setup.exe
5bba8242aa4b2fde2354441ca258256923925f81d22c6a6f010f01c4dff220b2  Cloudspire-v1.05-demo.zip
d2e790d9280ef6399472d4a0650c335bd10d3e196779c7f071f2a807ac0c960a  Cloudspire-v1.05-grid.zip
```

## 验收记录

| 范围 | 状态和证据 |
| --- | --- |
| Windows x64 | `electron:build`、`test:compiled-sidecar-smoke`（49 项通过、2 项跳过）、`electron-builder --win nsis --x64 --publish never`、`test:package-smoke` 通过。拆包复核 1,289 个文件、10,216 个更新分块、23 个路由入口和 27 个移动脚本包 |
| 从安装程序提取的服务程序 | 核对 SHA-256 后实际运行，科研范围、启动、混合目录、格点和文献库 5 条回环场景通过。内置 `extreme-weather-diagnosis` 展开后 17 个文件逐字节一致，16 项算子自检通过。文献回环还实际渲染了合成 PDF 中的局部图，分别覆盖拒绝、准许和撤回 |
| 单输入框和桌面 | 通过。隔离浏览器分别检查项目问答、上下文、计算、手选和目录。[真实五文件替换](25p-local-review.md)用实际文件服务和公开原件。在 `226fb00d` 又分别重放仓库场景与五份真实文件，替换观测后旧误差撤回，恢复后重算。Windows 和 Linux 各通过 87 项组件、语言、样式和打包测试。桌面类型检查和改动文件 ESLint 通过 |
| 科研工具与中断 | 打包源码通过 15 个文件共 415 项隔离测试，另通过 3 条 CLI 进程回环场景。6 个文件另在 Windows 和 Linux 逐文件启动，各通过 199 项。两种计数有重叠。包含单篇摘录复核、两次输出被截断、原件过期和适用范围。中断后可保留位置，任务仍计为失败 |
| 外部文献库 | 文献库、书目交换、同步和 CLI 的四文件联合检查通过 128 项。已核对材料类型、条件式写回和跨版冲突。另用安装包中的服务程序实测 `zotero-sync --help` 和未配密钥的拉取。前者列出三种操作，后者拒绝并写入 0 个文件。未连接用户真实库。旧导出若已丢失书目类型，须重新读取原库 |
| 格点和作业 | 36 项格点检查通过，包括本次补测的 GRIB 统计类型与 CF 声明冲突，以及 3 项加载 WeatherBench-X 的检查。安装包只带接入脚本。配套资料用标准库从 ARL 独立复算出两份回执中的等权、面积误差。另在临时副本篡改归档、候选场、面积和回执，四种都被识别。详见[273 格点的实测和调度边界](25e-weather-compute.md) |
| 增量和成本 | [五个组件场景](25q-components.md)全部通过。其中一个按输入到报时间主动阻断。摘要字节数、上游请求、可核算结果和模型 token 分开统计 |
| 在线模型 | [8 道公开题共 25 次有界运行](25n-live-review.md)，含重试和修复后的回归。最后一组配对两侧均为 2/3 题、15/17 项。追加单篇回归未交付，按 0/1 题记录。后续只做离线核验 |
| 附加 TypeScript 严格检查 | 未通过。`226fb00d` 与 `38c10d36` 的 17 文件诊断日志逐字节一致。另和 v1.04 中 15 个同路径文件对照。两版均有 16 条诊断，包括内部占位类型、测试参数和返回值缩窄。去掉行列号按全文排序，诊断清单 SHA-256 均为 `1db91b70ad5b7059526134c9e26e672f38f0b303b6d9ec122f72801ea13dcc87`。这一对照只覆盖列入检查的文件。另查启动、预算和运行登记涉及的 4 个文件，未发现诊断 |
| 长测与上线 | 未做浸润、整仓覆盖率或完整的无筛选 `verify`。未运行 GPU 推理、实际生产排队、外部库写入、用户配置下的安装和自动升级。没有据此宣称发布就绪或替用户启用新外部服务 |

Windows 使用 Bun 1.5.0，在低优先级的两核进程中构建。远端 `kcgl` 使用独立目录、锁和 CPU、内存限制，Bun 为 1.4.4。早期 `09432cf6` 的原生检查、25 次限额模型运行以及最终安装程序测试分别留证。初轮端到端批次触到时间上限，拆分后仍有三条进程异常退出，单条隔离复测通过。不可将分批通过计为一次完整门禁通过。

## 保持可复现

[首次提交检查](https://github.com/tripodxu/cloudspire/actions/runs/53180118631)发现四个失败分组。服务端按测试文件冷启动时，发起计算的限制值引入了证据解析的循环加载，另有一份工具说明超出预算 37 个字符。桌面端有 7 处文字和 1 处字号不符合规范，打包测试把实际需要的 PDF 原生渲染模块当成可剔除依赖。已在 [93d48c9a](https://github.com/tripodxu/cloudspire/commit/93d48c9a380150b612bc037dfa7da243c4a8c1c2)、[22012083](https://github.com/tripodxu/cloudspire/commit/220120838f52ad3171dbe003f0b8bf38bdc8541a) 和 [226fb00d](https://github.com/tripodxu/cloudspire/commit/226fb00d157480208e51f558b698cd9bdbd8dff9) 中修正。当前包保留原执行上限和工具预算，重新从提交文件构建。Windows 上跳过的是 macOS 辅助程序和 POSIX 可执行位测试。[站点部署](https://github.com/tripodxu/cloudspire/actions/runs/53180118639)在 GitHub Pages 初始化时返回 404。未改动仓库设置。

最终短检查以 `eeac495f` 为比较基线，限定到本次提交。使用 `bun run check:impact` 选取影响范围，并以 `bun run verify --only impact-report --only policy-checks --only provider-contract-checks --only chat-contract-checks --only agent-flow-checks --only persistence-upgrade` 核对关键契约。打包提交上这六项全部通过。其余检查按上表的版本、平台和批次单列。 远端验证资料已回收到 `artifacts/research25/kcgl/reports31.tgz`，包含 17 份报告和 138 份日志，SHA-256 为 `5ec28d80ba69d1ab10306d5ae28407af0c792c387e38c6cd7057bd3163d38eb5`。

以下是仓库根目录内的短检查示例。真实 API 开关与外部同步写入都不属于这组命令。

```powershell
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file test --max-concurrency=1 ./src/tools/ResearchStudyTool/study.test.ts ./src/tools/ResearchStudyTool/progress.test.ts ./src/tools/ResearchStudyTool/publications.test.ts
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file test --max-concurrency=1 -t 'a length stop after an excerpt' ./scripts/quality-gate/research/studySession.test.ts
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file test --max-concurrency=1 ./src/server/services/research/library/zoteroSync.test.ts ./src/server/services/research/library/bibliography.test.ts ./src/entrypoints/zoteroSync.test.ts ./src/server/services/research/library/library.test.ts
bun --no-env-file scripts/quality-gate/research/desktop.ts --assistant-folder
```

## 外部对标

[诸葛](https://zhuge.intern-ai.org.cn/)三例目前 **0/3 可判胜**。首例的用户结果包只做清单核对，参考答案没有交给候选。所需的路径机构与风速定义、分层场、逐时场、月参考场、独立降水和海洋垂向场仍缺同版或等价证明。现有公开降水切片之间可核对字节和格点，同源资料不能充当独立检验。6 小时再分析与逐日海温也不能代替原逐时和海洋分层输入。

公开页的科学数据入口转入 OpenXLab 登录，自动审批未授权继续，未获取受限内容。按[事先约定的顺序](20-v1.03.md)，先核齐首例原始输入和读取权限，冻结判据和双方预算，完成同口径比较与独立迁移后再启动后两例。当前不具备声称优于外部系统的证据。
