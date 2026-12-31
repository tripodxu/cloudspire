# 24a · 气象工作流如何公平比较预报

[调研总览](24-research-ecosystem.md) · [气象工具](24d-weather-mcp-index.md) · [科研编排](24b-research-agents.md)

**优先做两件事。** 让 Agent 说明预报发布时能拿到哪些初值，再用同一批观测、相同区域和同一套权重重算候选与基线。两个环节都可能翻转排名。随后把诊断步骤和产物的依赖关系记进现有研究记录。用户仍只需在原输入框提出问题，已有证据足够时不应再启动一套代理或预报模型。

本文对应附件第一部分 1–3 和第四部分 1、4。以 Cloudspire `f3d33d21` 为对照，外部代码链接均锁定提交。以下为论文、官方文档和源码静态核查，未安装第三方软件、下载数据权重或运行模型。末节给出拟验收条件。

## 1　EarthLink 与 ESMValTool 的分工

[Guo 等的预印本 §2.3、§4](https://arxiv.org/html/2507.17311v3)在第二轮使用首轮成功任务积累的知识和工具。仓库能确认[按问题检索计划](https://github.com/OpenEarthLab/EarthLink/blob/ccd18fba919d174648b77580658039ab4e95145b/src/agent/plan.py#L87-L125)、[按语义挑选配方](https://github.com/OpenEarthLab/EarthLink/blob/ccd18fba919d174648b77580658039ab4e95145b/src/agent/recipe.py#L36-L110)和[按计算需求检索诊断代码](https://github.com/OpenEarthLab/EarthLink/blob/ccd18fba919d174648b77580658039ab4e95145b/src/agent/diag.py#L52-L123)。这解释了如何复用经验。仅凭检索入口，无法确认每次运行都会自动审核、更新知识库，更不能推断底层模型持续训练或跨课题精度必然提升。

附件的五阶段描述基本成立。[主流程](https://github.com/OpenEarthLab/EarthLink/blob/ccd18fba919d174648b77580658039ab4e95145b/src/main.py#L211-L319)会检查问题是否属于地球科学、规划实验、生成或恢复配方、执行诊断并汇总图像。已有实验计划时前两步可跳过。配方通过 [`esmvaltool run`](https://github.com/OpenEarthLab/EarthLink/blob/ccd18fba919d174648b77580658039ab4e95145b/src/agent/recipe.py#L353-L375) 执行，生成的 Python 诊断脚本[另起进程并设置超时](https://github.com/OpenEarthLab/EarthLink/blob/ccd18fba919d174648b77580658039ab4e95145b/src/agent/diag.py#L756-L790)，图像分析会[把图像编码送入视觉模型](https://github.com/OpenEarthLab/EarthLink/blob/ccd18fba919d174648b77580658039ab4e95145b/src/agent/img_analyze.py#L47-L86)。输出图可作为复核对象，图像解说本身无法证明数值或因果机制。

有两条规则不宜移植。[计划提示](https://github.com/OpenEarthLab/EarthLink/blob/ccd18fba919d174648b77580658039ab4e95145b/src/agent/plan.py#L18-L32)允许缺观测时改用 CMIP，并要求计划省略敏感性试验等内容。用户若要求以实测资料验证异常，应保留证据缺口。模式结果可另立探索分支，不能替观测完成原目标。私有图件、脚本、检索向量与日志默认留域，进程超时也不能代替执行隔离。

**科学计算由谁完成。** [Righi 等的技术论文](https://gmd.copernicus.org/articles/13/1179/2020/)与 [Eyring 等的诊断论文](https://gmd.copernicus.org/articles/13/3383/2020/)分别说明处理框架和诊断方法。ESMValTool 提供[温度单位转换、共同年份、区域与年度统计示例](https://github.com/ESMValGroup/ESMValTool/blob/4397cc872fcdacb32b62c3adc42fd32122106e66/esmvaltool/recipes/examples/recipe_python.yml#L30-L83)及[区域降水趋势、GPCP 与 ERA5 参照](https://github.com/ESMValGroup/ESMValTool/blob/4397cc872fcdacb32b62c3adc42fd32122106e66/esmvaltool/recipes/ref/recipe_ref_trend_regions.yml#L77-L208)。ESMValCore 根据 [YAML 配方](https://docs.esmvaltool.org/projects/ESMValCore/en/latest/recipe/overview.html)组织[前处理、诊断依赖与恢复](https://github.com/ESMValGroup/ESMValCore/blob/b06a1107498be0a97bc4603f952dfcd0d3c5011f/esmvalcore/_recipe/recipe.py#L1117-L1305)，并能[记录文件派生关系](https://github.com/ESMValGroup/ESMValCore/blob/b06a1107498be0a97bc4603f952dfcd0d3c5011f/esmvalcore/_provenance.py#L306-L334)。这些入口支持气候态、偏差、趋势和情景变化研究，结论仍取决于所选模式、成员、参考期及资料覆盖。

一个值得直接转成回归的细节是 `recipe_impact.yml` 的[说明写未来期为 2036–2065 年](https://github.com/ESMValGroup/ESMValTool/blob/4397cc872fcdacb32b62c3adc42fd32122106e66/esmvaltool/recipes/recipe_impact.yml#L19-L24)，[提取配置却从 2035 年开始](https://github.com/ESMValGroup/ESMValTool/blob/4397cc872fcdacb32b62c3adc42fd32122106e66/esmvaltool/recipes/recipe_impact.yml#L178-L196)。静态检查能确认两者不一致，最终用了哪些年份要看实际产物。Agent 应比对用户目标、展开后的参数和结果坐标，不能复制任一处文字作为已算证据。

[EarthLink 部署说明](https://github.com/OpenEarthLab/EarthLink/blob/ccd18fba919d174648b77580658039ab4e95145b/README.md#L50-L109)示例使用 ESMValTool 2.12.0，数据需另备，[项目声明 CC BY-NC-SA 4.0](https://github.com/OpenEarthLab/EarthLink/blob/ccd18fba919d174648b77580658039ab4e95145b/README.md#L288-L302)。此处只借鉴方法。当前 [ESMValTool 快照](https://github.com/ESMValGroup/ESMValTool/blob/4397cc872fcdacb32b62c3adc42fd32122106e66/pyproject.toml#L28-L43)要求 Python 3.12 至 3.15，依赖 ESMValCore、Dask 和 Iris。工具与 [Core](https://github.com/ESMValGroup/ESMValCore/blob/b06a1107498be0a97bc4603f952dfcd0d3c5011f/LICENSE#L1-L5)的代码许可均为 Apache-2.0。新快照与旧示例的兼容性未实测。

## 2　Earth2Studio 把模型要求放在运行之前

[Robinson 等的 EGU 会议摘要](https://www.egu26.eu/EGU26-21905.html)和[官方示例](https://nvidia.github.io/earth2studio/main/examples/)介绍可组合的推理流程，不能据此认定某个模型优于业务预报。[确定性推理](https://github.com/NVIDIA/earth2studio/blob/cc0ef89931d71ed56a834cf9d16080379a53b8f4/earth2studio/run/__init__.py#L136-L192)先将模型移至计算设备，取得输入坐标，再按所需变量、时间与时效取数，映射网格后逐步推进。同模块另有[诊断与集合流程](https://github.com/NVIDIA/earth2studio/blob/cc0ef89931d71ed56a834cf9d16080379a53b8f4/earth2studio/run/__init__.py#L226-L392)，支持 [Zarr 和 NetCDF4](https://github.com/NVIDIA/earth2studio/blob/cc0ef89931d71ed56a834cf9d16080379a53b8f4/earth2studio/io/__init__.py#L17-L24)。[耦合调度](https://github.com/NVIDIA/earth2studio/blob/cc0ef89931d71ed56a834cf9d16080379a53b8f4/earth2studio/coupling/runner.py#L79-L151)还要检查组件间的输入依赖和时间步长。Cloudspire 应在加载权重之前先查模型说明和资源预算，避免等到占用设备才发现输入不符。

[模型目录](https://github.com/NVIDIA/earth2studio/blob/cc0ef89931d71ed56a834cf9d16080379a53b8f4/earth2studio/models/px/__init__.py#L20-L70)覆盖全球与区域模型。以 [StormCast-CONUS](https://github.com/NVIDIA/earth2studio/blob/cc0ef89931d71ed56a834cf9d16080379a53b8f4/earth2studio/models/px/stormcastconus.py#L118-L132) 为例，美国本土 HRRR 投影上的初值和粗分辨率驱动条件限制了适用范围。给任意经纬框并不能使其迁移到其他地区。[HealDA 同化模块](https://github.com/NVIDIA/earth2studio/blob/cc0ef89931d71ed56a834cf9d16080379a53b8f4/earth2studio/models/da/healda.py#L152-L225)的观测筛选窗口默认延伸至分析时刻后 3 小时。因此运行前要分别核对模型输入窗口、观测实际到报和业务截止，不能把标称时刻直接当资料可用时刻。

[仓库根 AGENTS.md](https://github.com/NVIDIA/earth2studio/blob/cc0ef89931d71ed56a834cf9d16080379a53b8f4/AGENTS.md#L10-L53)按任务指向版本匹配的文档和技能，选型考虑区域、变量、时效及显存。[官方安装示例](https://github.com/NVIDIA/earth2studio/blob/cc0ef89931d71ed56a834cf9d16080379a53b8f4/README.md#L33-L71)面向多种编码助手，明确给出 `npx skills add NVIDIA/earth2studio --skill earth2studio-discover`，也允许直接阅读本地技能。技能安装不能代替 Python 依赖、模型权重或运行授权。该快照[提示 1.0.0 接口存在破坏性变更](https://github.com/NVIDIA/earth2studio/blob/cc0ef89931d71ed56a834cf9d16080379a53b8f4/README.md#L3-L7)，[评测配方仍标在建](https://github.com/NVIDIA/earth2studio/blob/cc0ef89931d71ed56a834cf9d16080379a53b8f4/recipes/eval/README.md#L1-L9)。[包依赖](https://github.com/NVIDIA/earth2studio/blob/cc0ef89931d71ed56a834cf9d16080379a53b8f4/pyproject.toml#L12-L36)包括 PyTorch、Zarr 和 netCDF4，代码按 Apache-2.0 发布，[外部权重和数据另有条款](https://github.com/NVIDIA/earth2studio/blob/cc0ef89931d71ed56a834cf9d16080379a53b8f4/README.md#L103-L117)。

## 3　WeatherBench 2 和 WeatherBench-X 定义如何公平比较

[Rasp 等原文 §3、§6.2](https://arxiv.org/html/2308.15560v2)解释了 ERA5 同化窗口与业务初值的时效差异，并说明以 HRES 零时效场近似分析场时，与官方分析产品仍有区别。[公开榜单的 2022 年高空评分](https://sites.research.google/weatherbench/)以 IFS HRES 为比较基线，业务模式对 IFS 分析场评分，其他模式对 ERA5 评分。[新版快速入门](https://weatherbench-x.readthedocs.io/en/latest/wbx_quickstart.html)却演示 HRES 对 ERA5。两者都可研究，回答的问题不同。复现榜单应按当期协议。要声称在同一组观测上优于基线，须另做同参照、同样本配对试验。

[旧仓库](https://github.com/google-research/weatherbench2/blob/87a0abd2c86cf54471757d9b23e1a53a282f2861/README.md#L11-L15)建议迁移评测代码，[新版](https://github.com/google-research/weatherbenchX/blob/fd857ec5eaa16d9f8563d52867505c095096662b/README.md#L5-L15)确认原基准仍维护，支持网格及站点、卫星稀疏资料。两者均有分布式实现，见 [WB2](https://github.com/google-research/weatherbench2/blob/87a0abd2c86cf54471757d9b23e1a53a282f2861/weatherbench2/evaluation.py#L29-L38) 与 [WB-X 的 Beam 流程](https://github.com/google-research/weatherbenchX/blob/fd857ec5eaa16d9f8563d52867505c095096662b/weatherbenchX/beam_pipeline.py#L23-L36)。代码均采用 Apache-2.0，见 [WB2 许可](https://github.com/google-research/weatherbench2/blob/87a0abd2c86cf54471757d9b23e1a53a282f2861/LICENSE#L1-L5)与 [WB-X 许可](https://github.com/google-research/weatherbenchX/blob/fd857ec5eaa16d9f8563d52867505c095096662b/LICENSE#L1-L5)。新版依赖 [Xarray、Beam 等](https://github.com/google-research/weatherbenchX/blob/fd857ec5eaa16d9f8563d52867505c095096662b/setup.py#L17-L33)，[云端 Zarr 数据逐集有许可限制](https://weatherbench2.readthedocs.io/en/latest/data-guide.html)。

值得复用的是三条具体判断。

- **持续性基线取哪一刻。** [旧版实现](https://github.com/google-research/weatherbench2/blob/87a0abd2c86cf54471757d9b23e1a53a282f2861/weatherbench2/evaluation.py#L164-L191)已警告按有效时刻预裁剪可能丢失起报时观测。新版[延迟加载器](https://github.com/google-research/weatherbenchX/blob/fd857ec5eaa16d9f8563d52867505c095096662b/weatherbenchX/data_loaders/latency_wrappers.py#L94-L168)按请求时刻选已经发布的最近一轮并调整时效。固定延迟是建模假设，有真实发布记录时应优先使用。
- **每个格点代表多少面积。** [新版权重](https://github.com/google-research/weatherbenchX/blob/fd857ec5eaa16d9f8563d52867505c095096662b/weatherbenchX/weighting.py#L62-L128)对矩形经纬网按纬带边界的正弦差积分。没有纬度维时返回单位权重。等经度宽度这一前提不能推广到曲线网格、任意投影或站网，缺格面积时不得宣称面积平均。
- **先合并什么。** [分块聚合](https://github.com/google-research/weatherbenchX/blob/fd857ec5eaa16d9f8563d52867505c095096662b/weatherbenchX/aggregation.py#L67-L123)分别合并加权统计量与权重，再归一化。[RMSE](https://github.com/google-research/weatherbenchX/blob/fd857ec5eaa16d9f8563d52867505c095096662b/weatherbenchX/metrics/deterministic.py#L318-L330)对聚合后的平方误差开方。[先开方再平均](https://github.com/google-research/weatherbench2/blob/87a0abd2c86cf54471757d9b23e1a53a282f2861/weatherbench2/metrics.py#L240-L246)是另一指标。还须明确[缺测掩膜策略](https://github.com/google-research/weatherbenchX/blob/fd857ec5eaa16d9f8563d52867505c095096662b/weatherbenchX/aggregation.py#L275-L294)，独立忽略各自缺测点不能保证样本一致。

## 4　Cloudspire 应补的四项能力与最小验收

以下均为建议，验收数字来自可手算的构造输入，不能当作真实模式成绩。先在本机用小表和模拟调度回执验证判断，生产资料和权重无需离域。

### P0　区分初值、可用时刻和检验窗口

现有 [`measurements.ts`](../../src/tools/ResearchStudyTool/measurements.ts#L7-L35) 已记录变量、量纲、层次、空间、覆盖率、起报和时效。[时间键检查](../../src/tools/ResearchStudyTool/measurementKeys.ts#L6-L52)会区分起报与有效时间，[事件检验](../../src/tools/ResearchStudyTool/weather.ts#L26-L43)要求基线和候选共享起报与时效。保留旧语义，给候选、基线及其初值分别补充来源版本、观测截止、最早可用时刻和依据。再按用户问题选“同起报比较”或“同一业务截止能得到的最佳预报”。后者需单列实际时效，不得复用同起报判据。

- **迟到检验。** 目标为同日 12 UTC，00 UTC 起报的 12 小时预报在 02 UTC 可得，06 UTC 起报的 6 小时预报在 07 UTC 才可得。以 06 UTC 为业务截止时只纳入前者。截止移到 08 UTC，两者都可用，但不能算两个独立天气个例。缺发布时间证据时只报告回算，不宣称实时能力。事后用于评分的观测可以晚到，不能倒灌为初值或持续性基线。
- **窗口检验。** 仅在有证据表明是完整 3 小时窗口平均率时，2 mm/h 可与该窗累计 6 mm 比较。改成瞬时率、缺一时段或跨起报累计重置均应暂停该项评分。复用[单位换算逻辑](../../src/tools/ResearchStudyTool/measurements.ts#L227-L326)及[现有累计量检查](../../src/skills/bundled/extreme-weather-diagnosis/references/04_data_traps.md#L17-L23)，返回缺的资料和仍可比较的范围。

### P0　让区域评分有可复算的共同分母

[表格比较](../../src/tools/ResearchStudyTool/columns.ts#L537-L579)已复用有效行，[内置气象手册](../../src/skills/bundled/extreme-weather-diagnosis/references/03_diagnostics_cookbook.md#L9)也要求共同掩膜。[现有面积平均算子](../../src/skills/bundled/extreme-weather-diagnosis/scripts/wx_common.py#L302-L320)使用纬度余弦。建议把手册要求落实到计算回执，记录网格、重映射方法、权重来源、三方交集与丢弃原因。先核对坐标再配对，按区域、时效和变量保存误差平方加权和、有效面积、目标面积及样本数。站点等权与网格面积分开报告。

- **翻转检验。** 两格面积比为 3∶1，候选绝对误差为 0 和 4，基线均为 2.5。等格点权重时两者 RMSE 为 √8 和 2.5，按面积加权则为 2 和 2.5，排名反转。单块与分两块后合并应一致。删掉基线第二格，两者只能在 75% 面积比较，不能把其余格当零。全部缺测时返回无可比样本。将格点顺序打乱，按坐标对齐后分数仍应一致。

### P1　把目标级复核延伸到配方、数值表和图件

[现有 `inspect.recheck`](../../src/tools/ResearchStudyTool/study.ts#L942-L961)已能标出需要重查的目标。沿用 [`ResearchStudy` 的复核](../../src/tools/ResearchStudyTool/study.ts#L819-L918)和[既有试验登记](../../src/tools/ResearchStudyTool/experiments.ts#L93-L180)，把请求校验、规划、配置、执行和结果核对作为同一目标的五个步骤。由 Agent 从原问题与授权材料填入配方，给每个步骤绑定输入版本、选择范围、算子参数、执行环境和输出。保留已有程序运行前完整读取与执行回执要求。先核对数值表再解释图，重用已核验方法时只带适用条件和失败记录，旧课题结论不得自动带入。

- **更正检验。** 两个诊断共用一份温度场，只有一个使用地形掩膜。更正掩膜后，仅撤销对应的统计表、图和结论，保留另一项。让图题年份与结果坐标相差一年，应要求重出该图。只有图像而缺数值产物时，允许描述可见现象，不能确认精确指标。把参照从站点实测换成再分析时须重新标明原目标是否满足。

### P1　把版本和资源检查放在技能入口

[仓库已有任务路由](../../AGENTS.md)和[打包的极端天气技能](../../src/skills/bundled/extremeWeatherDiagnosis.ts#L8-L33)。建议把资料检查、预报匹配、区域评分拆成按需读取的短指南，按安装版本、输入条件和可用算子选择。仅当用户确需新预报且已授权时才考虑独立推理环境。每个指南注明可离线完成的步骤、依赖、预计内存与显存、输出格式及不可用时能交付什么。

- **隔离检验。** 用包含两份本地预报及共同实测参照的小表发出一次比较请求。即使没有 GPU 和网络，也应能完成小表检验，不下载权重、不上传目录或图件。移除实测参照后应仅报告预报差异，不能判断谁更准。换成区域外模型或不兼容版本应说明具体缺口。重任务若获授权，先估算单批峰值、并发与输出体积，按共享主机已约定的一半资源上限和调度余量取小值。独占显卡不可用、余量未知或超过预算时只返回缩小窗口、分批或排队方案，不自动占用其他项目资源。
