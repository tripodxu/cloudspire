# 07 文献库工作区

## 范围

- `desktop/src/pages/research/library/LibraryWorkspace.tsx` 复用共享的 `ResearchHeader`，始终展示获准项目、刷新与关闭。真实空库只呈现一处空态，导入和数据管理并排。已有材料时，两项入口移至页头。选集数量与清空、整理、比较、讨论保留在同一可换行工具栏。
- `desktop/src/components/research/library/CatalogPane.tsx` 与工作区共用空库判断。筛选后零结果、目录返回不完整、仍有选集或打开的版本均不进入全页空态。目录无结果时保留搜索和重置，隐藏未选择文献的预览。当前行带侧边线及 `aria-current`，勾选状态保持由复选框表达。
- `PaperDetails.tsx` 和 `PaperAttachments.tsx` 明确区分标题、作者和来源、阅读状态、附件及其操作。长标题可见两行，作者信息和文件名保留完整的悬停提示。选中附件同时显示勾选文件图标和主题高亮，保留阅读、打开原文、重新解析、撤回和重新关联。
- 复用已有主题变量、组件和五种语言文案。未改授权、API、存储结构与附件选择逻辑，未增加新翻译键。

## 短路径复验

从仓库根目录执行 `bun --no-env-file scripts/quality-gate/research/desktop.ts --preview`。合入本地 `main` 并清理 01～07 工作树后，使用相同命令。详见[预览与证据边界](07-ui-smoke.md)。

1. 在隔离预览中启用空库。检查 `Your library is empty` 仅出现一次。在同一区域找到 `Import` 和备份、索引入口，打开数据管理后用 Escape 返回。刷新与关闭仍在页头。
2. 点 Import → Project path，输入相对路径 `alpha.pdf`，再点 Import。关闭导入对话框后点 Select and read。检查页头导入与数据管理、目录标题与附件。目录标题获得焦点后用方向键或 Home、End 移动，按 Enter 打开。仅移动焦点不会改变选集。用复选框选中后可见选集数量及操作。
3. 在工作区宽度小于 760 px 时输入未提交的搜索词，打开目录中的文献。焦点应落在返回按钮上。返回后焦点回到原行，保留搜索草稿和目录节点。宽屏可并排查看目录与详情。
4. 应用无命中的筛选条件或开启全文模式得到零结果。应出现重置操作和一个导入入口。清除筛选后回到实际目录状态。关闭动作仍交给原始撤权链路。

## 本轮实测

- 切换简体中文后，在侧栏看到「研究」分组，进入「文献库」可见尚未授权的启动页。
- 英文预览手测使用 1280 × 720 和 1094 × 897 两种窗口。以 Project path 导入 `alpha.pdf` 并选中，在同一会话配合 GitHub 订阅生成 2 条证据、1 组分歧。从报告回跳到 PDF 第 2 页第 2 段，原文与坐标高亮可见。深色主题按 Escape 只关原文详情并返回报告查证按钮。
- 关闭后重新开启仍能看到保存的文献，关闭两项来源并重载后仅保留普通会话。手动导入使用项目路径，自动化脚本中的文件上传路径仍待运行。

## 定向组件复验

本轮 `ScopeForm`、`CatalogPane`、`LibraryWorkspace` 3 个文件共 **71 项通过**，覆盖来源失效后的表单焦点、文献选择、检索与窄屏返回。以下 PowerShell 命令在仓库根目录使用已纳入仓库的隔离脚本，组件使用模拟数据和 API。

```powershell
$script = @'
import { startVitest } from 'vitest/node'
const ctx = await startVitest('test', [
  'src/pages/research/brainstorm/ScopeForm.test.tsx',
  'src/components/research/library/CatalogPane.test.tsx',
  'src/pages/research/library/LibraryWorkspace.test.tsx',
], { watch: false, run: true, maxWorkers: 1, server: { deps: { inline: [/zod/] } } })
if (!ctx) throw Error('Failed to start tests')
await ctx.close()
'@
bun --no-env-file scripts/quality-gate/research/run.ts exec --desktop bun --no-env-file -e $script
```

## 早期检查记录

- 直接用 Bun 启动 Vitest 时，附件 6 项通过，其余 3 个套件在加载 `zod/v4` 时收集失败。Node 方式启动 esbuild 遇到 EPERM，自动审批超时。改为以上内联 Zod 的方式后，工作区、目录和详情共 104 项通过。
- 随后补测全文模式零结果。先复现缺少重置入口，修复后工作区与目录 63 项通过。该阶段去重为 111 项，含工作区 50、目录 13、详情 42、附件 6 项。复验后两项时，把上方文件列表替换为 `src/components/research/library/PaperDetails.test.tsx` 和 `src/components/research/library/PaperAttachments.test.tsx`。
- 早期新增 5 项覆盖空库操作、全文模式零结果、420 px 窄屏返回、目录键盘导航和查询零结果，另有五语言搜索与导入标签检查。420 px 属于 jsdom 模拟尺寸。上述历史结果与本轮复验有重叠，不能累加。完整自动化 `--full`、全语言主题矩阵、Windows 构建与长测均未运行。
