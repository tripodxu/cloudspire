# extreme-weather-diagnosis · 使用说明

一个把「请深入分析××台风/极端暴雨」变成**可复现观测诊断报告**的 skill。

## 安装
把本目录整个放到 `~/.claude/skills/extreme-weather-diagnosis/`（或打包的 `.skill` 解包到那里）。
下次新会话中，输入同类提示词（如"请深入分析2023年第5号台风杜苏芮……"）即可自动触发。

## 一句话工作流
深研（证据）→ 探针（数据）→ 00_common（口径+算子校验）→ 4 个实验任务（脚本→结果→图→笔记）
→ 审计（数字对账）→ 报告（XeLaTeX）→ 交付复核。

## 最小依赖
- Python 3：numpy、pandas（数据任务再要 xarray、netCDF4、matplotlib；建议 scipy）
- 报告：XeLaTeX + ctex + Noto CJK（无则降级为 Markdown 报告）
- 数据：按环境实际（本机默认路径在 `scripts/wx_common.py` 与 `SKILL.md` 的降级一节）

## 自检
```bash
python scripts/selfcheck_wx_common.py      # 16 项解析校验，应全 PASS
python scripts/data_quicklook.py --help    # 数据探针
python scripts/audit_notes.py --help       # 笔记数字对账
python scripts/check_report.py <report_case_dir>
```

## 目录
- `SKILL.md` — 7 条质量闸门 + 8 阶段流程（主文件）
- `references/` — 01 深研协议 / 02 四任务交付物 / 03 诊断公式 / 04 数据陷阱 / 05 报告蓝图 / 06 写作证据规则
- `scripts/` — wx_common.py（共用算子与绘图规范）、selfcheck_wx_common.py、data_quicklook.py、audit_notes.py、check_report.py

## 维护
- 每发现一个"实测过的坑"，追加到 `references/04_data_traps.md`。
- 改了 `wx_common.py` 的算子后，重跑 `selfcheck_wx_common.py`。
- 本 skill 为“通用协议”，不要把某个具体个例的数字写进 SKILL.md（个案放进你的报告）。
