# 气象实验与代码复核

气象研究首先要区分三件事。脚本是否按预期结束，输入和对照是否可比，结果能否在另一个天气过程中复现。一次命令执行成功只能回答第一件事的一部分。即使整体 RMSE 下降，也要单独核对强降水事件的漏报和空报。

## 调研结论

| 参考 | 可复用的机制 | 气象科研中的取舍 |
| --- | --- | --- |
| [R&D-Agent 论文](https://arxiv.org/html/2505.14738v1)及[微软实现](https://github.com/microsoft/RD-Agent) | 研究者根据实验结果修改假设，开发者根据执行反馈修复实现。 | 运行错误先查环境、读数和单位。跑通后若假设被反驳，保留反例，回到物理解释和观测支持上。 |
| [AIDE 论文第 3 节](https://arxiv.org/html/2502.13138v1)及[开源项目](https://github.com/wecoai/aideml) | 分开起草、调试与改进，控制调试深度，保留父节点和单次改动。 | 保留对照、修复、单因素敏感性和独立复验分支。固定主指标和判据，避免在同一场暴雨上反复挑选有利阈值。 |
| [OpenHands 论文](https://arxiv.org/html/2407.16741v3)及[开源项目](https://github.com/OpenHands/OpenHands) | 执行动作和环境返回的观测分离，按事件顺序反馈给 Agent。 | 沿用会话已有的代码与命令工具。只认实际回执，区分已提交、未取全、失败、收到输出和科学判断。 |
| [WRF 运行指南](https://www2.mmm.ucar.edu/wrf/users/wrf_users_guide/build/html/running_wrf.html) | 预处理、初始化、积分有不同的输入、完成信息和产物。 | 分别检查 namelist、驱动场、积分日志及 wrfout 中的目标变量和时次。初始化成功、队列接单均不能说明积分完成。 |
| [CF 1.11 第 7 节](https://cfconventions.org/Data/cf-conventions/cf-conventions-1.11/cf-conventions.html#cell-methods)及 [ECMWF 累积量换算表](https://confluence.ecmwf.int/pages/viewpage.action?pageId=212460134) | 时间坐标、时间界限与统计方法共同定义量。ERA5-Land 小时产品有从预报起点开始累积的量。 | 先核对产品版本、复位时刻和有效区间。需要时先差分再合计，禁止直接把连续累计值相加。不能把 mm/h 和 mm 混用。 |
| [METviewer 样本匹配](https://metplus.readthedocs.io/projects/metviewer/en/v4.0.1/Users_Guide/overview.html)与 [MET 检验手册](https://metplus.readthedocs.io/projects/met/en/latest/Users_Guide/appendixC.html) | 同一次起报、时效和验证样本上比较预报。用列联表拆解分类得分。 | 观测、试验、基线必须共享样本。报告命中、漏报、空报、正确否定和配对变化，防止大量非事件掩盖差异。 |
| [预报检验工作组 FAQ](https://jwgfvr.github.io/forecastverification/)与[预报比较中的统计检验研究](https://journals.ametsoc.org/view/journals/mwre/146/6/mwr-d-17-0295.1.xml) | 指标受事件基率、样本量和相关结构影响。 | 单次过程中的多站点并非独立天气过程。不同时间窗仍可能受同一天气系统影响，不能从行数推导独立性、显著性或因果。 |

这些资料支持实验步骤与指标的选取。文中机器学习任务的排行榜和收益不外推到气象任务。

## 从问题到可复查的实验

以“更换物理参数化方案后，24 小时降水达到 25 mm 的 CSI 能否提高”为例。25 mm 只用来演示，实际阈值取自研究问题或业务定义。

1. 先写明可被推翻的判断、竞争解释和主指标。列明数据版本、起报、时效、累计窗口、站网、垂直层、单位、对照方案、缺测码和复验过程。明确只允许试算的范围。
2. 代码先做最小检查。读取元数据，检查时间端点、重复站号、单位和复位。用一个可手算的例子验算命令输出，记录脚本版本与参数。若失败，保留失败记录，只修一个具体原因，重新执行。按现有授权使用运行环境。
3. 固定参考与基线，比较同一批样本上的试验方案。敏感性分支一次只换一个因素，保留变差、持平与改善。换一项物理方案时，驱动场、网格、初边值、积分时长和检验口径应保持一致。
4. 沿用同一方案，在另一场预留过程上复算。对照结论相反时，报告两次方向、基率和适用范围，优先排查天气型、样本覆盖与代表性。重复运行、换文件名或同一次过程中的另一列不能算一次独立复验。
5. 报告原始来源、具体命令、配置差异、可复算数字、残留限制和下一次能区分解释的低成本检查。没有资源授权时停在小样本或实验设计。保留负结果，明确哪些环节没有执行。

## 指标口径

设 H 为命中、M 为漏报、F 为空报、C 为正确否定，N 为四者之和。按 [MET 的二分类检验定义](https://metplus.readthedocs.io/projects/met/en/latest/Users_Guide/appendixC.html)计算。检出率 POD 为 H/(H+M)，空报比 FAR 为 F/(H+F)，频率偏差为 (H+F)/(H+M)，CSI 为 H/(H+M+F)。随机命中期望 R 为 (H+M)(H+F)/N，ETS 为 (H−R)/(H+M+F−R)。FAR 和非事件中的误报概率 F/(F+C) 分母不同。

分母为零时显示未定义。试验分数减去基线分数得到差值。检查同一观测上的挽回漏报、新增漏报、消除空报和新增空报。即使差值为正，也要检查事件数和漏报代价。点对点列联表无法回答空间位移问题，邻域评分需要保留有地理定义的网格。

## 在现有 Agent 里使用

可以直接对助手说「用这两场过程的站点资料，检验方案 A 相对原方案的 24 小时降水 ≥25 mm 预报。主看 CSI，同时看漏报、空报和 RMSE。用小样本独立复算。只做离线检验，别启动模式。」如果用户只需要设计，选择 `design`，写明应当如何验证，不安排执行。

### 先固定检验条件

[ResearchStudy](../../src/tools/ResearchStudyTool/ResearchStudyTool.ts) 的 `plan` 在 `purpose: "analysis"` 下接受可选的 `objectives[].event`。下例固定一个提升假设。小于等于和小于可分别用 `lte` 和 `lt`，适合低温等下界事件。瞬时观测的 `durationHours` 取 0。

```json
{
  "id": "rain",
  "question": "试验相对基线的 CSI 是否提高？",
  "test": "同一站网配对检验，在预留天气过程复验",
  "alternative": "改善由少数站点或天气型驱动",
  "event": {
    "variable": "precipitation_amount", "unit": "mm",
    "statistic": "accumulation", "durationHours": 24,
    "validTime": "end", "operator": "gte", "threshold": 25, "metric": "csi"
  }
}
```

每份原始 CSV 或 TSV 对应一个验证时刻或共同区间，包含表头，不含引号。下面是手算示例，数值为合成数据。

```csv
end,station,obs,test,base
2024-07-02T00:00Z,A,25,25,21
2024-07-02T00:00Z,B,30,23,25
2024-07-02T00:00Z,C,2,0,28
2024-07-02T00:00Z,D,1,3,4
```

使用 `inspect` 选取原始完整读取回执。执行 `analyze`，设置 `columns` 中的 `reference=obs`、`estimate=test`、`baseline=base` 和 `keys=["station"]`。将 `comparison` 绑定到该表。左边是观测、分析或再分析，右边是两套预报共同的元数据。两侧都要写清物理量、单位、时间统计、起止时间、垂直层、空间范围和有效行数。本例为地表同一站网、4 行完整记录，起点与起报均为 7 月 1 日 00 UTC，终点为次日 00 UTC。预报必须给出 `issuedAt`。若两套预报的起报、时效或空间支持不同，先在数据环境内对齐或分开评估。工具逐行校验有效时间，起报与空间信息仍取决于填写的元数据。

[事件计算](../../src/tools/ResearchStudyTool/weather.ts) 会先取同一批站点。拒绝错时、重复键、残缺三元组及已识别降水量中的负数。示例的试验 CSI 为 1/2，基线为 1/3，差值约 +0.1667。A 站从漏报变成命中，B 站从命中变成漏报，C 站消除一次空报。移除 A 站后差值变成 −0.5。

`leaveOneOut` 借用[逐一删除观测的思路](https://personal.utdallas.edu/~herve/abdi-Jackknife2010-pretty.pdf)，只诊断单点影响。观测、试验、基线的二值组合最多 8 种，逐组减 1 后按原组大小计数。`firstReversal` 从表头后的第 1 行起算。移除后没有观测事件或分数未定义的情况计入 `unavailable`。不据此推断置信区间或显著性。

### 把一次代码运行接到实验记录

[执行记录](../../src/tools/ResearchStudyTool/experiments.ts) 复用有权限的 Bash、PowerShell 以及可追溯的后台任务回执。先在原会话里运行最小脚本，随后用 `trial` 登记 `source`，值取自 `inspect` 中的命令回执。首个节点使用 `step: "control"`，后续填父命令的 `parent` 和单项改动 `change`。登记动作只读取执行结果，不启动进程、提交任务或安装软件。

| 发生的情况 | 应怎样继续 |
| --- | --- |
| 后台任务尚未结束或输出不完整 | 继续查询原任务，取回退出信息和完整输出。提交成功不能说明远端作业完成。 |
| 命令失败或脚本复算不一致 | 保留失败节点。修正一个原因后重跑，登记 `repair`。连续修复上限 2 次，每个目标最多登记 8 次尝试。这是研究记录的预算，不改变命令工具权限。 |
| 结果已收到 | 核对完成标记、产品、时次和行数。失败的假设保留为负结果。 |
| 同一过程改方案 | 登记 `sensitivity`。已绑定事件复算时，核验同一表、观测、基线、时窗与时效，只允许改试验列。 |
| 预留过程复验 | 登记 `replication`。已绑定事件复算时，要求同一检验口径、不同表、相同预报列和不重叠时窗。 |

可选的 `trial.reproduce` 由先前的计算回执 `id` 与一个数值路径 `metric` 组成。先算原表，再让脚本独立读取同一份数据。程序按实际输出校对样本标识、路径和全精度数值。样本标识为工具所读 UTF-8 文本的 SHA-256 前 12 个小写十六进制字符，核查时注意行尾和编码。脚本只输出一个 JSON 对象，下面的 Python 片段只适用于上述完整小表，输入来自标准输入。

```python
import csv, hashlib, io, json, sys

raw = sys.stdin.buffer.read()
rows = list(csv.DictReader(io.StringIO(raw.decode("utf-8"))))

def csi(column):
    obs = {r["station"] for r in rows if float(r["obs"]) >= 25}
    pred = {r["station"] for r in rows if float(r[column]) >= 25}
    return len(obs & pred) / len(obs | pred)

print(json.dumps(dict(sourceHash=hashlib.sha256(raw).hexdigest()[:12],
                      metric="event.delta.csi", value=csi("test") - csi("base"))))
```

一致仅表示这次输出与所选计算值相符。它不能证明脚本实现、资料来源或天气过程的独立性。同一份样本的脚本复算和原计算只计一次。发生数值分歧时，保留同一目标与指标修复，未解决时不能给出确定性结论。

### 汇总与限制

[复核逻辑](../../src/tools/ResearchStudyTool/study.ts) 对事件目标要求两次合格的计算回执，分别用 `basis` 和 `check` 指向计划指定的 `event.delta.csi` 或 `event.delta.ets`。提高和降低的判断分别要求差值同时为正或同时为负。有观测事件、得分可定义的同方案过程若出现反向结果或持平，需要说明差异并保留不确定性。只有单场、无观测事件或指标未定义时，给出局限和下一步检查。更正时效后，依赖旧口径的计算和脚本复算均会失效。

本次增强作用于当前主会话。不会自动把历史命令、助手生成的表格或搜索摘要当成原始观测。原始资料中的天气型、模式设置、资料同化依赖和站点代表性仍要核查。评分以每行同权计算，格点面积加权、概率预报、邻域评分、自动反累计和 WRF 积分不在这个表格检验路径内。

## 工作树中的离线验收

以下为整合前的记录。主线另有[整合计划与科研验收要求](13-integration.md)。

[同区回归](../../src/tools/ResearchStudyTool/study.test.ts) 新增 12 项，[脚本化回复测试](../../scripts/quality-gate/mock-llm/mockLlm.test.ts) 新增 1 项。当前工作树基线为 `e66b189`。本轮以下两个范围合计 123 个不同用例通过，失败 0 个。代码调整后只复测受影响的文件，使用其最后一次有效结果。测试使用临时用户目录和配置。

```powershell
bun test ./src/tools/ResearchStudyTool/study.test.ts ./src/tools/ResearchStudyTool/columns.test.ts ./src/tools/ResearchStudyTool/measurements.test.ts ./src/tools/ResearchStudyTool/timeAxis.test.ts ./src/tools/ResearchStudyTool/receipts.test.ts ./src/tools/ResearchStudyTool/sources.test.ts ./src/tools/ResearchStudyTool/publications.test.ts
bun test ./scripts/quality-gate/mock-llm/mockLlm.test.ts -t 'research script'
```

- [模拟对话](../../scripts/quality-gate/mock-llm/researchStudy.ts) 通过内存回放连接到实际的计划、计算、复核和引文过滤。第二场的 RMSE 从约 2.89 降到 0.58，却新增一次漏报。两场 CSI 差值为 +1 和 −1，首次确定性判断被要求修正，修正后保留两条数值证据及局限。
- 另用 Python 标准库独立计算上面的四站样本，工具回执由本地夹具构造。将 ≥ 误写成 > 时得到 0，触发数值分歧。修正后两个实现都得到 0.16666666666666669。另对 1 至 4 个位置的 494 种无序二值组合逐行删除，从头计算 CSI 和 ETS，988 次与分组算法一致。
- 对桌面端共用的 `inspectLocalTable` 做了函数级检查，4 行中 2 行有效、MAE 为 1.5，重复键被拒绝。未启动桌面端。局部 TypeScript 检查只覆盖选定模块，未解析全部外部导入。
- 在 `main` 的 `2ff4ed3` 版本文件副本中检查了两阶段合并补丁，保留原有配对算术复核、按目标修复计算回执及 DOI 作者和年份匹配。使用临时模块加载器核对组合后的 3 个相关测试文件，71 项通过。该组与工作树测试有重叠，不重复累计。
- `bun run check:impact` 识别到 CLI 核心和服务端。仓库合入流程要求维护者批准及 `allow-cli-core-change` 标签。按本次轻量约束，未运行整套 `check:policy`、`check:desktop`、`check:server`、`check:provider-contract`、`check:chat-contract`、`check:agent-flow`、`check:agent-e2e`、`check:persistence-upgrade`、`check:coverage` 或 `bun run verify`。未调用真实模型、下载气象数据、连接集群或启动 WRF。合成算例不能证明真实预报技巧提高。
