# 内置极端天气诊断工具

在主输入框描述研究问题或给出获准的资料位置即可。需要时也可用 `/extreme-weather-diagnosis` 指定本技能。技能目录含工作流、七份参考文档与八个脚本。脚本是复算入口，日常使用无需手工配置每个阶段。

## 复算入口

以下相对路径以解包后的技能目录为起点。将尖括号参数替换为本次获准的位置。路径中含空格时保留引号。所有输出写到工作区的新文件中。

```text
python -I -B -X utf8 scripts/data_quicklook.py --root "<资料目录>" --out "<新清单日志>"
python -I -B -X utf8 scripts/selfcheck_wx_common.py
python -I -B -X utf8 scripts/audit_notes.py --notes "<笔记>" --results "<CSV目录>" --out "<新审计表>"
python -I -B -X utf8 scripts/check_report.py "<已编译报告目录>"
```

- 核对已有格点预报时读[格点复核说明](references/07_grid_verification.md)。`research_compute.py`、`research_grid.py` 和 `research_slurm.py` 位于同一个脚本目录。先做小样本及其复验。
- 探针可独立运行。默认只输出到终端，`--limit` 控制枚举文件数。`--area` 依次为南、北、西、东，经度可跨换日线。只有研究对象需要路径且资料已明确时，才给 `--track`、`--name` 和 `--year`。季年匹配 `SEASON`，不能推作事件年份。无匹配时保留未核实状态。
- 共用算子和自检使用 numpy、pandas。网格读取另需 xarray 及与源文件相容的后端。文件清单和抽查日志不证明变量、时段或区域完整。网格未通过检查时须先核实元数据。
- `read_pl` 需要带时区的逐小时时刻，`read_sl` 按已核实的 UTC 日读取。两者都需要 `template=` 指定本地路径模板。区域、层次、路径表和关键时刻由工作区按证据传入。读取后及时关闭数据集。
- 审计使用 pandas，只核对显式登记的 CSV 数值。零条登记、重复候选、非有限数值或超差均未通过。报告检查只核对文件与日志，不能代替编译、物理验证或文献审查。

完整流程见 `SKILL.md`。缺少依赖时保留已完成的检查和无法判断的项目。不得用演示参数或历史结论补齐缺口。
