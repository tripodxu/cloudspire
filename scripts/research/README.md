# 在数据所在环境执行研究计划

研究树导出的计划把一次实验绑定到课题、节点和资源预留。将 `research_compute.py` 和计划放在允许读取数据的工作机，直接指定当地的输入文件。默认计算只用 Python 3.9 以上的标准库，要求带 SQLite 模块。脚本不访问模型或网络，不执行计划中的命令。

## 先用合成样本试算

在仓库根目录执行以下命令。Windows 可将 `python3` 换为 `python`。

~~~sh
python3 -I -B scripts/research/research_compute.py run scripts/research/examples/plan.json scripts/research/examples/ocean.csv ocean-result.json
python3 -I -B scripts/research/research_compute.py verify scripts/research/examples/plan.json scripts/research/examples/ocean.csv ocean-result.json
~~~

第一条命令只创建新文件。第二条命令重读计划、样本和回执，重新计算并逐字段核对。预期得到 3 组、4 对样本，整体 MAE 从 2.25 降到 1.5 °C，海湾 A 站夏季的误差反而增大。`verified` 表示该输入能重现这份结果，研究者还需要判断样本、分组和假设是否合理。

表格计算和复验共用文件格式、去重与字段检查，分别统计分数。海洋误差计算先按百万分之一单位转成整数，再合并各组。复验直接在原单位下用十进制数累计，整体误差单独逐行计算。分类计算统计预测正确数，复验则统计错误数，并用唯一样本索引另查训练集和测试集大小。两条路径均逐行处理数据。

生产任务使用研究树中为该节点导出的原始计划。可在一次命令中加入多组 `--also PLAN INPUT RECEIPT`，每组使用独立的预留编号和输出文件，按顺序执行。单组失败会继续后续组，整个命令返回非零。不要把整批重新投递，按输出序号检查失败项。

## 输入与结果

| 计划 `method` | 本地示例 | 计算和复核 |
| --- | --- | --- |
| `regional-errors` | [ocean.csv](examples/ocean.csv) | 逐行对齐观测、基线与候选，按区域、站点和季节分别计算 MAE、RMSE。整体分数按匹配样本加权 |
| `classification` | [land.csv](examples/land.csv) | 比较两个分类器的准确率和各区域每个真实类别的错误数。训练集和测试集有相同样本或空间块时，只报告泄漏规模 |
| `integer-program` | [mine.json](examples/mine.json) | 对小型有界整数模型做分支定界。复验时穷举全部取值。示例在产能、需求和开采前提约束下，目标值从 25 提高到 27 |
| `counterexample` | [polynomial.json](examples/polynomial.json) | 在闭区间内逐个代入整数。计算用霍纳法，复核用幂展开。示例中 `x = 2` 使 `x² − 4x + 3 = −1`，推翻恒非负的判断 |

其他示例可复制[合成计划](examples/plan.json)，替换 `method` 以及 `nodeId` 和 `ticketId`，再指定相应输入。用以下命令可一次覆盖四组样本、回执篡改和作业异常。

~~~sh
python3 -I -B -m unittest discover -s scripts/research -v
~~~

**表格。** 使用 UTF-8 CSV 或 TSV，第一行表头遵循相应示例，单条记录只能占一行。样本顺序不限。每行最多 16 KiB，最多 1,024 个分组。脚本逐行计算摘要并处理样本，临时 SQLite 索引按样本标识的摘要查重，空间随样本量增加。请把系统临时目录设在允许计算的存储域内。索引大小和回执大小分别受计划的 `storageBytes` 限制，输入文件留在原处。

- 检验预报时，先分别按起报时刻和预报时效匹配观测、基线与候选。用单独的计划比较不同的时效。对照数据字典把已声明的缺测码转为空字段，保留原件和转换说明。例如 `-999` 会按数值读入，程序不会替用户判断它是否代表缺测。
- 海洋数据每个 `region,station,time` 必须唯一，时间精确到分钟或秒，带 `Z` 或明确的 UTC 偏移。相同时刻改写时区或季节仍视为重复。季节直接采用输入标签。单位全表一致，数值采用十进制，整数部分最多 12 位，小数部分最多 6 位。观测、基线或候选缺失请留空，该行计入 `missing`，只对其余成对样本评分。没有有效配对的组不出分。`maeReduction` 为基线减去候选。
- 分类数据的 `block` 和 `sample` 在全表使用统一编号。`train` 行只提供真实标签，预测两列留空。`test` 行同时给出真实标签和两套预测。至少各有一行。同一集合中重复样本会被拒绝，跨集合重复则返回 `leakage` 并撤下所有分数。

**整数和多项式。** 输入为不超过 64 KiB 的 UTF-8 JSON。数值是绝对值最多 1,000,000 的整数。关系可用 `<=`、`=`、`>=`。整数规划按 `variables` 的顺序填写闭区间、目标系数和各条约束。可选 `baseline` 和 `candidate` 都必须是可行向量，脚本独立核算分数。支持最多 16 个变量、64 条约束、250,000 种组合，且组合数乘以变量数及约束数加一的乘积不超过 20,000,000。若站点已安装开源 GLPK，可在本机 `run` 或 `verify` 末尾加 `--check-glpk`，固定调用 `glpsol` 交叉核对最优目标值或不可行状态。多项式系数从常数项向高次项排列，最多 16 项，最多检查 1,000,000 个整数。有限区间内找不到反例不会被标成一般性证明。

## 在原站点比较 NetCDF 网格

获准的 `regional-errors` 工单可将输入换成 `.grid.json` 清单。把 `research_grid.py` 和 `research_compute.py` 放在同一目录，用 [格点复核说明](../../src/skills/bundled/extreme-weather-diagnosis/references/07_grid_verification.md) 生成清单、检查说明字段并在站点复算。仅这条路径需要 Python 3.10+、numpy、xarray 及文件所需的 scipy 或 netCDF4。正式使用 WeatherBench-X 面积权重时还需该站点已配置该包。没有安装时可以提供已核实的面积场。

清单和所有源文件字节共同决定输入摘要。完全相同的文件内容、变量与切片不能同时作为参照与待测值。按块计算及独立十进制复算都只对三者共同有效的格点评分，报告两种权重、覆盖率和排名反转。登录节点只读小清单和文件元数据，不扫描整场。作业执行和复验各读一遍文件内容计算摘要，再按选定切片评分，需要为两次处理预留额度。

```sh
python3 -I -B research_compute.py run PLAN.json FIELD.grid.json NEW.json
python3 -I -B research_compute.py verify PLAN.json FIELD.grid.json NEW.json
```

## 在 Slurm 站点运行

把 `research_slurm.py` 与 `research_compute.py` 放在同一目录。在能调用 `sbatch` 和 `sacct` 的 Linux 节点上操作。Python 路径、脚本、计划、输入和结果目录须对计算节点可见。站点、账户和队列沿用该环境现有的授权与默认配置。`site` 是项目的站点标识，无远程登录功能。

~~~sh
python3 -I -B research_slurm.py PLAN.json INPUT RESULT.json
python3 -I -B research_slurm.py PLAN.json INPUT RESULT.json --submit
python3 -I -B research_slurm.py PLAN.json INPUT RESULT.json --status
python3 -I -B research_slurm.py PLAN.json INPUT RESULT.json --status --checks 3 --interval 15 --handoff RETURN.json
~~~

1. 默认仅预览参数和脚本，输出包含本机路径，请留在站点内。检查资源与当前授权后才使用第二条命令。适配器从计划生成单节点、单任务作业，按预留传入 CPU 数、时间和非零 GPU 数。四种内置算法为单进程 CPU 计算，分配 GPU 不会自动启用加速。当前算法可选择 `gpu=0`。
2. 首次提交前在计划所在目录独占创建 `.cloudspire-*.request`，收到编号后另写 `.cloudspire-*.job`。所有调用可用 `--ledger DIR` 统一指定同一个现有共享目录。共享目录与课题、预留编号共同决定防重投范围，移动目录或清除标记会失去保护。任务排队期间，原计划、文件路径、输入大小或修改时间变化会使执行端拒绝计算。
3. `submitted` 只表示已收到作业编号或队列仍在推进。`--status` 只查记账，要求 `sacct` 返回同一作业编号和专属名称。若 `state=COMPLETED` 且 `reason=verification-required`，停止轮询。此时 `status=unknown`、`receiptVerified=false`、退出码为 1。只有调度成功且同一工单的站点复验通过，才返回 `finished`。在获准复算的计算节点上选择 `--status --verify`，或直接用 `--status --handoff RETURN.json` 核验并写出新文件。两者均会重读输入和复算，请按预算选用一次。将普通回执导入研究树后，另行记录站点的作业终态和耗时。
4. 提交超时、无记录、状态冲突、回执不匹配等情形返回 `unknown`。保留标记并查询原作业。提交响应丢失时，先在站点确认编号，再使用 `--status --job-id 123`。跨集群可指定 `--status --job-id '123;cluster'`。只有匹配的队列记录才能补记编号。查询不会重新提交。

5. 可选的 `--checks` 取 1 至 8，`--interval` 取 5 至 120 秒。只有原作业仍在队列中时才继续查询。未知、失败、取消或已完成都立即停止。上面的最后一行可代替单次查询，最多查三次。不需要常驻进程。
6. 只有完成复算的作业才会新建 `RETURN.json`。它含原回执、作业号、运行秒数、终态、退出码、信号与配对校验值。回到同一实验导入此文件，对照 `sacct` 预览后点“登记状态”，用量和结果摘要同时入账。没有复合文件时仍可导入原始结果并手动登记。两种方式都要遵循站点输出规则，校验值不能代替调度器身份核验。

## 计划与回执契约

- 计划上限 8 KiB，`version` 为整数 1，字段见[示例](examples/plan.json)。`treeId`、`nodeId`、`ticketId` 最多 160 字符，`site` 最多 80 字符，均以 ASCII 字母或数字开头，后续允许字母、数字、点、下划线和连字符。`resources` 只接受整数，CPU 1 至 4,096，GPU 0 至 1,024，时长 1 至 2,592,000 秒，存储为正安全整数个字节。脚本检查工作时限，硬性资源限制由站点执行。
- 回执上限 512 KiB，包含 `plan`、`sourceDigest`、`outputDigest`、`summary`、`result`、`environment`。摘要最多 2,000 个 UTF-16 单元。环境包括 `engine=cloudspire-compute-v1`、`python`、`system`、`jobId`。直接计算时优先取 `--job-id`，其次依次读取 `SLURM_JOB_ID`、`PBS_JOBID`、`LSB_JOBID`，默认值为 `local`。复验时可传 `--job-id` 核对原始编号。外部资源不接受 `local`。如果站点未设置这些调度变量，请在 `run` 和 `verify` 命令末尾用 `--job-id` 传入同一个真实作业编号。环境标识最多 128 字符。
- `sourceDigest` 为输入原始字节的 SHA-256 小写十六进制，包含 BOM 和换行。`outputDigest` 计算其余五个字段的 UTF-8 紧凑 JSON，所有对象递归按固定 ASCII 键排序，不额外转义非 ASCII 字符，再取相同算法的摘要。可变的区域名等内容只放在值中。计数和整数目标采用安全整数，误差与比率采用十进制字符串，最多保留 12 位小数。
- `result.status` 区分 `complete`、`incomplete`、`leakage`、`infeasible`、`counterexample` 和 `bounded`。作业完成与科学判断分开记录。指纹可检查内容是否一致，无法证明作者身份、队列终态或输入的科学有效性。回执不含原始样本行，分组标签、派生指标和可行解仍应按项目授权范围保管。
