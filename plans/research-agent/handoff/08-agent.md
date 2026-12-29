# Cloudspire 1.01 · 科研 Agent 优化与验收

本阶段之后补做的 Windows 打包、完整 `verify` 与气象样本复算见 [09 验收报告](09-windows-verification.md)。 此后的单输入框与科研复核进展见 [11 气象研究实施记录](11-weather-agent.md)。

截至 2026-12-28，集成分支为 `main`。07 的范围、五项独立开关、版本显示、普通用户体验、原始 01～06 对照和性能树取舍见 [07 交接](07-integration.md)。本轮基线为 `86fa9de`，目标和基线反例见 [08 优化方案](../08-agent-optimization.md)。此轮延续现有 Agent、资料库、研究面板、工具和会话权限。

**可复现的结果**是从研究问题得到带引文的可质疑方案，再用小样本独立复算。合成样本和回环模型验证了程序行为。尚未接入研究组私有资料或真实队列，不能据此判断真实模型的研究质量。

## 操作入口

1. 在当前会话启用需要的研究功能。文献与仓库分别选择资料和版本。资料对照可用零模型预算。模型参与前须核对问题、选中摘录和端点的许可范围。公开调研、原文核对与模型分享各有自己的权限。
2. 在研究面板提出假设，核对提案中的对照、适用前提、成功与否定条件、成本、局限和引用原文。批评与复议只看当前允许的证据。模型对同一出处持相反意见时，争议保留，不把它当作额外的支持或据此推导新的反证。
3. 按[中文示例](../../../docs/cases/weather-research.md)或[英文示例](../../../docs/en/cases/weather-research.md)试算。用户在问题末尾给出明确条件时，可以先审阅模型选中的本机复算草案。样本需另行提供，开启独立的零模型预算计算。也可以直接进入本机复算，不经过模型。
4. 核对 UTC 窗口、单位、缺测和预报时效。样本不足时不给分，修正前先核对原始样本，提交前再次校验版本。原结果保留。临时 503 可保留本轮编辑，重试需要用户明确操作，撤权或版本变化时旧编辑失效。
5. 私有数据优先在批准的计算域内使用。只导出参数，连同 Python 脚本放到样本所在处即可。桌面导入会将样本交给当前连接的 Cloudspire 服务，服务也必须在允许的数据边界内。计算记录和图仍可能敏感，尤其图中包含逐时派生值。

## 主要变更与证据

| 范围 | 可复查实现与提交 | 行为边界 |
| --- | --- | --- |
| 资料与引用 | `src/server/services/research/brainstorm/{artifacts,sources,analysis,inference}.ts`，`1eb1541`、`4c9943b`、`c19b30b`、`bdae1fc`、`14928d0`、`2cd4e17` | 兼顾后部专业词、不同来源和相反证据。保留数值正负、单位大小写、统计限定和比较口径。质询保留研究前提，评审对象与引文按本轮重新绑定。不同来源和不同原文只是排序线索，不能证明独立性。 |
| 公开调研与工具 | `src/utils/workflows/bundled/deepResearch.ts`、WebFetch、WebSearch、Bash、TaskOutput，`38b09d4`、`66b3487`、`c432b36`、`a8119b2`、`e92405f` | 保留争议、空结果及不完整读取的区别。约束摘要引用，复用重复查询。读取器给的片段可能是摘要。主任务查询子任务进度时不再附带子任务工作文本。 |
| 跨轮与洞察 | `src/services/research/context/`、会话服务、洞察与调试输出，`66ca508`、`adbbf38`、`793f18e`、`43a66b8` | 支持用户纠正、撤回和来源复查。首次实际消息保留授权，真实清空仍撤权。计量区分当前请求和旧回执。结构化中断与普通失败分开。历史日志没有被重写。 |
| 论文与代码版本 | `src/server/services/research/`，`74e5e6d`、`008d99e`、`ae091d6`、`add6067` | 兼顾重复小节与靠后结果。仓库身份、版本标签和原文地址需一致，缺失正文标识不完整。 |
| 后台作业 | `src/utils/{ShellCommand,shellJobGuidance}.ts`、`src/tasks/LocalShellTask/`，`7a0ae91`、`de819f0`、`646641e` | 提交回执、客户端退出和远端终态分别处理。长输出预览核对工具调用与任务编号。先退出的命令保留原结果。Slurm、PBS、LSF 和 SSH 提醒不查询真实队列，不会自动重新提交。 |
| 本机试算与交付 | `src/shared/researchLocalTrial.ts`、`src/server/services/research/brainstorm/localTrial.ts`、`desktop/src/pages/research/brainstorm/`、`scripts/quality-gate/research/replay_local_trial.py`，`96ce81f`、`5dc393b`、`6b73733`、`8168ad0`、`6dc692b` | 24 小时降水或 2～48 对单一时效的预报误差。CSV / TSV 上限 4096 个 UTF-16 单元、12 KiB。原始字节指纹、逐时窗口、单位和数值先核对，再画图。不能自动确认仪器、观测代表性、累计量含义或统计显著性。 |

完整文件清单用 `git diff --name-status 86fa9de HEAD` 获取。用 `git log --reverse --oneline 86fa9de..HEAD` 查看分步记录。07 之前的差异另见原交接。独立提交可以逐项审阅，回退应先在隔离副本验证依赖关系，再按相反顺序还原对应提交。保留已有配置、原始样本与计算记录。

## 短测与复验

下列结果按所涉提交记录，有重叠，不累计为总通过数。测试使用隔离目录、临时配置、合成材料、模拟传输和回环服务。没有调用真实模型或真实任务系统。

- **推理**。修复后分析、推理和工作流定向短测 129 项通过。较早单轮 `agent-evidence` 215 项、`agent-recall` 141 项、`agent-tools` 119 项、`agent-trials` 21 项、`agent-execution` 75 项通过。这些是阶段记录，不代表每一项都在最后提交重新跑过。
- **运行与恢复**。命令退出、停止和清理 33 项通过。作业回执与通知 20 项通过。真实 CLI 接模拟服务的 `mock-research-context`、`mock-shell-jobs`、`mock-github-review`、`mock-paper-library` 及后台双子任务场景通过。模拟信号和日志不能证明远端作业实际结束。
- **桌面**。两份复算表单与工作区测试合计 72 项通过。隔离浏览器分别通过降水、中文窄屏深色配对、模拟提案到独立复算。包括 23/24 小时不给分、取消、补齐和精确导出。只验证相应场景。
- **文档**。隔离副本使用离线缓存执行 `bun run check:docs`，站点类型检查、116 页、457 处本地链接和图片、21 对双语截图及 55 项站点测试全部通过。构建仍有大于 500 kB 的分块提示。
- **复算**。Windows Python 与 WSL Ubuntu Python 各 18 组通过。跨语言短测的 4 份桌面记录和 4 次独立计算吻合，拒绝 4 份改动样本与 4 份改动分数，11 类输入诊断匹配。离线浏览器核对两图的标签边界和重叠，未产生外部请求。记录核验只检查约定的 JSON 数据，不能认证作者或周边说明。

在已安装依赖的仓库根目录执行，按改动选择单项。复算脚本使用 Python 3.9 以上标准库。完整用例的准备和命令见上面的示例。

```sh
bun --no-env-file --no-install run scripts/quality-gate/research/run.ts --smoke agent-evidence
bun --no-env-file --no-install run scripts/quality-gate/research/run.ts --smoke agent-replay
bun --no-env-file --no-install run scripts/quality-gate/mock-llm/index.ts --only mock-github-review
bun --no-env-file --no-install run scripts/quality-gate/mock-llm/index.ts --only mock-paper-library
python3 -I -B -m unittest discover -s scripts/quality-gate/research -p test_replay_local_trial.py
```

可将首条的检查名换为 `agent-recall`、`agent-tools`、`agent-trials`、`agent-execution`。桌面隔离脚本为 `scripts/quality-gate/research/desktop.ts`，任选 `--trial`、`--trial-paired`、`--trial-draft`。手动重复脚本入口为 `bun --no-env-file --no-install run scripts/quality-gate/research/run.ts --full agent-repeat`，本次没有启动。长期性能、上下文压力和组合验收沿用 [07 交接](07-integration.md)中的单独流程。

## 尚未验证

按照本轮范围未启动长测、Windows 打包、完整 `bun run verify`、原生构建和全部持续集成检查。旧版 27/30 召回样本和热轮 p95 不能用短测认定达标。受影响文件做过定向类型检查，部分跨模块检查仍有基线诊断，未获得全仓类型通过证据。CLI 核心变更由用户明确批准，影响检查带 `allow-cli-core-change`，没有改远端标签和策略。

后续优先在获准的域内模型、站点和真实数据上分别验证检索质量、实验设计、调度器状态与产物一致性，再扩展格点、日历、长期显著性和实际学术评议。当前实现不能替代上述验证。
