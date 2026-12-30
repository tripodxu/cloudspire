# Cloudspire 研究树交付与验收

本页保留独立工作树的历史验证记录。主线合并后的范围见[气象科研 Agent 整合计划](../13-integration.md)，当前操作见[研究树与实验](../../../docs/cases/research-tree.md)。下文的命令、截图与通过项只对应当时的代码。

从 [01–06 节功能对照与实施计划](../10-research-tree.md) 进入。开发基线为 `7b043fd`，独立 worktree 为 `research-tree`。这里记录源码交付与验证范围。未合并主目录中另行开发的 `ResearchStudyTool`、`studySession` 或 `deepResearch` 改动，未制作新安装包。

## 从聊天开始

在这个 worktree 的桌面端本机项目会话开启**科研创新**，发送下面的课题。选择**创建研究树**。

~~~text
研究树：为什么跨区域分类的总体准确率提升，南区湿地识别反而变差？
~~~

1. 增加两条研究方向，分别核对空间划分和湿地标注。选中主问题后点**从这里继续**，确认实际列出的方向和共同前提。模型默认关闭。未授权模型或没有材料时可整理路径，结论保留待核验状态。
2. 关闭树，在同一会话按[中文案例](../../../docs/cases/research-tree.md)或[英文案例](../../../docs/en/cases/research-tree.md)导入一份记录。将记录附到标注分支，点依据核对原件。需要改方向时添加修正，检查旧结论降为待重查，另一分支仍可用。
3. 用**项目内共享**向其他分支提供线索。展开本次引用的节点，跳回前提，检查哪些运行使用了它。关闭树可在当前会话看到近期结论和待核验数量，点击可回到原节点。也可以直接在同一输入框发 `研究树 #2：按季节拆开后还成立吗？`，把 2 换成该项目的实际编号。检查路径和草稿后启动。仅打开草稿不会调用模型。若编号对应的前提已被修正，原结论仍可查看，可以跳到修正分支，追问内容可用作修正草稿，不能直接按旧前提启动。导出 Markdown 后，可在树里用 `#编号` 定位归档条目。
4. 在实验与资源页登记获准的设备和限额，选择节点并预留一次实验。导出计划，在数据所在环境按[计算脚本说明](../../../scripts/research/README.md)执行并复验。点击对应实验节点的**查看实验计划与回执**可回到原站点和预留。核对作业终态、退出码和用量后再结账。
5. 可以复制分类示例，把测试样本 `004` 的空间块从 `S2` 改为 `S1`。用新计划计算和复验。导入后检查重叠块为 1，分数已撤下。点**修正分支 #编号**回到树里，沿着按空间块重划的建议继续。缺测会提示重查配对范围，作业失败会提示排查退出码。失联、撤销或已被修正的旧作业不会自动重投。
6. 若课题已满，先复制尚未保存的内容。用**导出研究记录**保存当前项目，选择**新建课题**延续研究。进行中的任务、待导入回执和待结算作业在原项目保留位置。

## 实现与边界

| 功能 | 实现入口 | 已交付及适用范围 |
| --- | --- | --- |
| 项目与申请 | [资源表单](../../../desktop/src/pages/research/tree/ProjectResources.tsx) · [资源账本](../../../src/server/services/research/brainstorm/resources.ts) | 登记自有设备或导出申请，记录审批依据、调整、撤回、有效期、存储索引、预留与实耗。大文件保留原位。外部审批由资源方完成，未申请免费额度或分配实体空间 |
| 研究路径 | [项目存储](../../../src/server/services/research/brainstorm/tree.ts) · [交互视图](../../../desktop/src/pages/research/tree/ResearchTree.tsx) | SQLite 按身份、项目和范围隔离。支持修订、重开、优先级、折叠、键盘搜索、比较、暂停、修正和导出。撤回前提会影响引用它的其他分支 |
| 主对话与角色 | [研究请求](../../../desktop/src/lib/researchRequest.ts) · [探索调度](../../../src/server/services/research/brainstorm/exploration.ts) · [项目技能](../../../.agents/skills/research-tree/SKILL.md) | 普通对话不自动开树。显式研究请求走原 Agent 工具边界，树内调度走现有 Workflow。每轮最多 4 个方向、并发 2、最多 12 次模型调用。校验者是独立的请求和角色，可共用同一个后端。每条失败方向最多自动修正并复核一次 |
| 校验与证据 | [判断逻辑](../../../src/server/services/research/brainstorm/explorationEvidence.ts) · [授权及恢复](../../../src/server/services/research/brainstorm/treeHost.ts) | 核对引文位置和版本、推导、计算状态、同源与反证。保留可复查的论证、结果和缺口。精确原文按定位符重取，保存笔记不延续资料授权。重新打开不会自动读取私有在线 GitHub 来源。中断后的续跑要求原任务和授权仍有效 |
| 计算与复验 | [标准库计算器](../../../scripts/research/research_compute.py) · [Slurm 适配](../../../scripts/research/research_slurm.py) · [回执契约](../../../src/shared/researchResources.ts) | 回执约束课题、节点、预留、输入和输出摘要，复核分组计数与加权指标。回执完整性、原数据复算、作业终态和科学判断分别记录。Slurm 支持预览、显式提交和原作业查询，未向真实队列投递 |

## 已复算的合成实验

通过 SSH 在指定 Linux 机器的独立临时目录内计算。CPU 亲和性上限为 4 个逻辑核中的 2 个，按作业串行、降低调度优先级，监视进程树 RSS 和可用内存。Python 计算器为单进程。结果只用于检验研究流程。

| 场景 | 复算结果 | 复核方法 |
| --- | --- | --- |
| 跨区域分类 | 4 个测试样本正确数由 2 增到 3，南区湿地由 1 降到 0 | 初算统计命中，复算统计错误并用样本索引核对划分和总数 |
| 分区域海洋误差 | 4 对观测的总体 MAE 由 2.25 降至 1.5 °C，海湾 A 站夏季由 1 升到 3 °C | 初算以百万分之一为单位累加整数误差。复算用原单位十进制，同时独立计算总体和每组误差 |
| 整数规划 | 采矿样例可行目标值由 25 提高至 27 | 分支定界后穷举有界组合，检查产能与前置约束。内置求解上限为 16 个变量、25 万种组合 |
| 多项式 | 在 `x = 2` 处，`x² − 4x + 3 = −1` | 霍纳法计算，幂展开重算。未发现反例只能覆盖给定整数范围 |
| 流式数据 | 单核 50 万行，4 组各 12.5 万行。总体 MAE 由 2.5 降到 1.5 °C，唯一退化组为 A 站夏季 | 生成器预先规定每组误差，另查输入摘要和计数。计算 10.385 秒，独立重算 7.151 秒，子进程最大 RSS 为 23,556 KiB，单次观测不作性能承诺 |

[调度测试](../../../src/server/services/research/brainstorm/exploration.test.ts) 使用真实工作流和脚本模型，分 251 批完成 1,004 次探索和 1,004 次独立复核，峰值并发为 2。测试同时检查重复计费、调用上限和角色身份。TB 级测试只登记逻辑文件尺寸。未调用真实付费模型、GPU 或第三方科研服务，未复现文章所列科研成绩。

另做一次单项目测试，将同样数量的脚本角色调用通过真实 Workflow 和内存 SQLite 汇入一棵树，登记一个 2 TB 的逻辑索引。251 批结束后读取 6,276 个节点，逐条核对 1,004 条结论的两份证据引用、研究者和独立校验者。每批 4 个方向，同时执行 2 路，最多另有 2 个方向等候。在单独的中断恢复用例中，从请求停止到返回用时 0.499 毫秒，恢复时回放 2 步，新发 2 次脚本调用。上述测试共用时 10.053 秒，测试进程最大 RSS 为 426,592 KiB。该数字不含浏览器，不能外推到持久化磁盘或真实模型。相关记录在 `kcgl/logs/single-tree.log`，测试源文件为 `kcgl/single-tree.ts`，使用与 `exploration.test.ts` 相同目录下的相对导入。

## 复验入口

在隔离环境、依赖已就绪时，从仓库根目录使用以下命令。浏览器三项需要可用的 Chromium 与仓库指定的 agent-browser。桌面入口使用真实渲染器和本地服务，模型由回环脚本代替。

~~~sh
bun --no-env-file --no-install run scripts/quality-gate/research/run.ts exec bun --no-env-file --no-install test --max-concurrency=1 --timeout=30000 ./src/server/services/research/brainstorm ./src/server/api/research/brainstorm.test.ts ./src/shared/researchResources.test.ts ./scripts/quality-gate/research/desktop.test.ts ./src/tools/ResearchBrainstormTool/ResearchBrainstormTool.test.ts
bun --no-env-file --no-install run scripts/quality-gate/research/run.ts exec --desktop node ./node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1 --no-file-parallelism --testTimeout=30000 src/lib/researchRequest.test.ts src/pages/research/tree/ src/pages/research/assistant/ src/pages/research/brainstorm/ src/components/chat/UserMessage.test.tsx src/components/chat/ChatInput.test.tsx
python3 -I -B -m unittest discover -s scripts/research -v
bun --no-env-file --no-install scripts/quality-gate/research/desktop.ts --tree
bun --no-env-file --no-install scripts/quality-gate/research/desktop.ts --assistant
bun --no-env-file --no-install scripts/quality-gate/research/desktop.ts --assistant-compute
~~~

## 验证记录与发布边界

可在这个 worktree 下的 `artifacts/research-validation/` 找到运行记录。打开 `index.html` 可依次查看八组操作截图、复算数据和求解器记录。这里的材料不随源码提交。浏览器证据使用合成论文、合成数据和隔离目录，模型角色走回环服务。

| 检查 | 结果和范围 |
| --- | --- |
| Linux 定向回归 | 核心 783 项通过。Bun 21 个文件 312 项、Vitest 15 个文件 447 项、Python 24 项。最终发送的 163 份源码、脚本和测试材料与远端逐文件比对，摘要全部相同，清单为 `kcgl/logs/manifest.json` |
| 覆盖率和构建 | 按仓库 `evaluateChangedLineCoverage` 和 `CHANGED_LINE_SCOPES` 合并定向覆盖结果，范围内变更行含新增 4,189 / 4,288（97.69%），其中新增文件 2,818 / 2,905（97.01%）。桌面 `tsc --noEmit`、定向 ESLint、33 个改动的服务端、共享及检查文件严格类型诊断、Vite 渲染器构建均通过。未计入其他路径 |
| 容量与结账 | 先复现一条笔记会占用待写回空间、桌面端缺少针对性提示，再验证预留写回位置、超限不预先创建任务、实验结账和修正仍可保存，最后一条记录能写到第 8,192 号节点。界面保留尚未写入的草稿。每棵树最多 512 次研究运行、16 MiB 项目记录。导出只包含已保存内容 |
| 浏览器操作 | `--tree` 通过，20 个节点、7 次脚本角色调用，含并行、比较、独立检查、修正、从旧结论跳转、回主对话按编号追问。`--assistant-compute` 的文献回查、导出计划、实际 Python 计算复算、海洋误差导入、结账和分类泄漏修正均在容量调整后重跑通过。此前 `--assistant` 的授权与预留释放通过。三次检查均无真实用户配置变更。另有 `--self-test` 解析 20 种外观参数组合，这一项不启动界面 |
| 求解器交叉核对 | 在独立临时目录运行 GLPK 5.0。采矿样例经 `verify --check-glpk` 复验，解为 `[1, 8, 1]`。另按种子 20261229 生成 96 个有界调度模型，最大化和最小化各 48 个。66 个可行，30 个不可行。分支定界、穷举和 GLPK 对可行性及可行时的最优目标值全部一致。详见 `kcgl/dispatch-models.py` 和 `kcgl/logs/glpk-suite.log` |
| 相邻功能回归 | 另跑 8 个文件的 80 项 Bun 用例、7 个文件的 108 项桌面用例，均通过。扩测 36 个文件时有 502 项通过、1 项跳过、1 项失败。跳过的论文库基准单独启用后通过，1,000 条记录、1 万个 PDF 片段、100 个双语查询，有无索引均精确命中 100 项 |
| 已复现的基线失败 | 扩测失败项 `src/server/services/research/github/agent.test.ts` 在该机器的受限环境中返回 409。单独跑当前代码和基线 `7b043fd` 均在 `github/agent.ts:67` 拒绝开启旁路会话。保留现有策略，详见 `kcgl/logs/isolated-github.log` 与 `base-github.log` |
| 计算器和 Slurm 适配 | SSH 实跑 `python3 -I -B -m unittest discover -s scripts/research -v`，24 项通过。海洋与分类两种计分错误均先在旧算法上复现，新版拒绝把分区标签对调后重新计算摘要的回执。四种合成计划重新读取原输入复验通过，服务端四份回执均可导入 |
| 会话和模型边界 | 开发期间运行的 `bun run check:chat-contract` 和 `bun run check:agent-flow` 通过，后者 9 个场景。离线 `bun run check:agent-e2e` 的 35 个脚本场景和 21 个回放通过，另有 190 条差异提示。这批记录早于后续界面、引导文案和计算器修改 |
| 迁移、文档及策略 | 开发期间 `bun run check:persistence-upgrade` 通过，包含旧研究树样例。`bun run check:docs` 构建与 55 项检查通过。最终增补案例后单独执行 `node site/scripts/check-docs.mjs`，118 页、481 处本地链接和图片、21 对双语截图均通过。`bun run check:policy` 通过 612 项，跳过 1 项。上述记录不代表最终差异的全量复测 |
| 全仓检查 | 本机早期启动的 `check:server` 和 `check:desktop` 出现失败并中止，未取得全量通过结果。服务端日志包括适配器依赖缺失、Windows 路径问题和超时。桌面早期失败的研究用例已在远端做定向回归。原生核心只做过编译，离线 Windows 检查缺少 `async-broadcast v0.7.2`，未跑完 `check:native`。未运行全仓 `check:coverage` 或 `verify` |
| 影响分析 | 开发期间运行 `bun run check:impact`。按后续低负载约束使用 `bun run check:impact --no-dependency-graph` 重查路径。内置研究工具的五语使用说明和用例位于 `src/tools/`，触发 CLI 核心规则。发起 PR 需维护者批准和 `allow-cli-core-change` 标签。未改动审批配置，未提交或推送 |

原文中的免费算力、平台审批和物理存储由资源方提供。自有设备、研究树内资源预留与外部审批记录不证明真实配额已经生效。批量调度的脚本测试与 50 万行计算均不代表真实模型或生产集群吞吐量。
