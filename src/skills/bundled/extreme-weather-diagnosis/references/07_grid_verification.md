# 在资料所在环境复核格点预报

## 何时用

用户希望比较两份已有预报与一份独立参照，且确实有获准的 NetCDF 文件时使用。先向用户呈现比较目标、时段、共同样本和会推翻判断的结果。已有统计表可直接用研究工具按行复算。原始格点场用这里的脚本。只问设计时给出所需材料与可检验的判据。

先用资料清单核对来源和许可。可以接收 ESMValTool 预处理、Earth2Studio 推理或其他程序已写出的 CF 文件。保留运行清单、处理历史、预报版本、参照版本和变量定义。记录哪些步骤实际运行过。不要把读取现成输出描述为重新推理或复现整套模型。未知来源不得冒充观测。

## 由 Agent 生成清单

优先使用同项目研究树中已批准实验导出的 `PLAN.json`。方法为 `regional-errors`，工单必须匹配当前研究节点和资源。不要捏造工单或批准状态。脚本连同 `research_grid.py` 在同一目录使用。对每个有效时刻单独生成一个 UTF-8 文件，文件名以 `.grid.json` 结尾。

以下是字段布局。尖括号均由 Agent 从获准文件和记录中提取，不能原样运行或用记忆填补。

```json
{
  "version": 1,
  "standardName": "<CF standard_name>",
  "unit": "<原始共同单位>",
  "validTime": "<UTC 有效时刻>",
  "reference": {"path": "<参照文件>.nc", "variable": "<变量>"},
  "baseline": {"path": "<对照文件>.nc", "variable": "<变量>"},
  "candidate": {"path": "<候选文件>.nc", "variable": "<变量>"},
  "area": {"path": "<面积文件>.nc", "variable": "<面积变量>"}
}
```

- 路径相对清单所在目录，用 `/` 表示下级目录。禁止远程 URL、盘符、上级路径和链接。数据保持在原授权域内。不要为凑齐目录而复制私有资料到域外。
- `validTime` 及其他时间均用 UTC 整秒 `YYYY-MM-DDTHH:mm:ssZ`。多个时次、层或成员须在各字段对象内加 `select`，以实际维名和从零开始的索引选择。回到坐标值核实索引的真实含义。只选已约定的成员，不能按结果好坏挑选。保留选层、成员、来源及依据。
- 每个场选取后须有明确的时间坐标和两条单调、以度表示的经纬度轴。两份预报起报时间要一致。支持直接有效时间，或起报时间与解码后的预报时效。高度或气压层、变量、单位与坐标须一致。重复经线、隐式裁剪和插值均不接受。投影网格、非公历时间、时段平均、累计和混合层请在原站点用获准的处理链先行对齐，并保留原始定义和转换记录。
- 业务截点检验必须有起报坐标和可追溯的实际到报记录。在清单加入 `decision` 对象，填写 `cutoff`、`baselineAvailable`、`candidateAvailable`。两份预报均需在起报后或同时到报且不迟于截点，截点须早于有效时刻。事后参照仅用于评分。缺到报依据时省略整个对象，结果只作事后比较。
- 优先用同网格的静态正面积，标准名 `cell_area`，单位 `m2`、`m^2`、`km2` 或 `km^2`。仅当经向与纬向均至少两点、经度等距且允许由中心点推断边界时，可删去 `area` 并写 `"weighting": "weatherbenchX"`。此选项实际调用站点已安装的 `weatherbenchX.weighting.GridAreaWeighting`，并记录模块指纹。库缺失时停止这一分支，不自动安装或改用等权。
- 两种路径均需 numpy 和 xarray。NetCDF3 通常还需 scipy，NetCDF4 需 netCDF4 后端。使用已有可信环境，将数值库线程数限制在工单内。资料未知时，优先做不触发下载或队列提交的本地检查。

## 计算与复核

以下命令在有权限计算的站点运行。计算、输出和复验都计入本次预算。回执仅创建新文件。不要在宿主机绕过生成代码的隔离要求。

```text
python -I -B scripts/research_compute.py run PLAN.json RECORD.grid.json RESULT.json
python -I -B scripts/research_compute.py verify PLAN.json RECORD.grid.json RESULT.json
```

需要 Slurm 时先用 `scripts/research_slurm.py PLAN.json RECORD.grid.json RESULT.json` 预览。只有明确授权的工单才追加 `--submit`。用相同三个路径加 `--status --checks 3 --handoff RETURN.json` 查询原作业和复验。标记丢失、提交超时、队列不明或输入改变时，保留工单并核对原任务，禁止重新提交。站点允许时才带回合并回执。核对作业号、终态、秒数和退出码后再登记。

全场先按共同有效掩膜筛选。变量按十进制最近偶数保留六位小数，面积按百万分之一平方米计，WeatherBench-X 的相对权重按十五位小数计。输出包含等权与面积加权的 MAE、RMSE、有效格点数、缺测数和权重覆盖率。RMSE 在汇总平方误差后开方。复验重新读取清单和文件，用原单位重新累计。解释时分开报告两种口径。缺测未覆盖区域不得外推，排序反转要明确写出。一个有效时次不能证明机制或跨天气过程的泛化。
