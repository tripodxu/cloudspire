# 07 · 科研创新表单与研究记录

## 交互变化

界面调整涉及 `desktop/src/pages/research/brainstorm/` 下的 `ScopeForm.tsx`、`ReportView.tsx`、`Brainstorm.tsx`。后续预览发现嵌套弹窗的 Escape 会误关报告，另在 `desktop/src/components/ui/Modal.tsx` 修复按键处理并补充回归测试。

- 研究问题置顶，资料和预算在容器宽度小于 700 px 时改用单列。已授权的文献和订阅排在手动输入区前方。新增或移除材料后，键盘焦点回到对应标题。某来源失效时，正在填写的材料和焦点保留。
- 费用区保留调用、token、并发和时间上限，默认调用额度仍为零。指定模型额度后展示评审方式和可分享来源。在线复验私有仓库、把某类资料发送给模型、允许模型使用私有证据仍分别确认，不预选。更改研究范围时沿用既有撤销和重新授权逻辑。
- 状态、主要用量、来源缺口和停止、恢复、导出操作放在记录开头，运行标识和细分计量归入“覆盖与用量”。原文复验按钮保留支持、反证与背景关系，辅助技术可读出来源。证据定位串、检索词、验证计划和排序依据可按需展开。比较两条假设时按容器宽度切换双列，编辑、原始假设和争议提示保持可见。
- 证据卡优先显示题名。展开 Revision 可核对完整版本、来源标识和定位信息。GitHub 详情直接显示仓库和 SHA。查证期间保留触发按钮的焦点，防止重复提交。最上层弹窗只处理一次 Escape，避免事件继续关闭父弹窗。

## 实际预览与复验

在仓库根运行下列命令。合入本地 `main`、清理 01～07 工作树后，仍从同一仓库根目录复验。

```powershell
bun --no-env-file scripts/quality-gate/research/desktop.ts --preview
```

1. 按[桌面预览步骤](07-ui-smoke.md)在同一会话选中 `alpha.pdf`，关注并刷新 `lab/example` 的 Release。保留两个来源标签，在 Research Brainstorm 填写 `Alpha`，只勾选 Paper library 和本次订阅。模型调用和 token 上限保持 0。
2. 英文界面手测使用 1280 × 720、1094 × 897 两种窗口。报告实际显示 1 组分歧、2 条证据。查证文献可见 PDF 第 2 页第 2 段高亮，查证代码事件可见反例原文和 40 位 SHA。
3. 初测按 Escape 会同时关闭原文和报告。修复后刷新页面，在深色主题下打开 PDF，按一次 Escape 只关闭 PDF 并回到文献查证按钮。再打开 GitHub 原文，按一次 Escape 只关闭该详情并回到相应按钮。此时报告仍在，第三次 Escape 才退出并回到侧栏。

## 定向组件复验

本轮使用临时用户目录隔离 Vitest，弹窗、报告和工作区 3 个文件共 **36 项通过**。表单 `ScopeForm.test.tsx` 与文献目录、文献工作区一起复测，命令和结果见[文献库复验](07-ui-library.md)。从仓库根运行以下 PowerShell 命令。

```powershell
$script = @'
import { startVitest } from 'vitest/node'
const ctx = await startVitest('test', [
  'src/components/ui/Modal.test.tsx',
  'src/pages/research/brainstorm/ReportView.test.tsx',
  'src/pages/research/brainstorm/Brainstorm.test.tsx',
], { watch: false, run: true, maxWorkers: 1, server: { deps: { inline: [/zod/] } } })
if (!ctx) throw Error('Failed to start tests')
await ctx.close()
'@
bun --no-env-file scripts/quality-gate/research/run.ts exec --desktop bun --no-env-file -e $script
```

早期组件轮在 Windows、Bun 1.5.0、Vitest 3.2.4、jsdom 下共 31 项通过，涵盖表单 7 项、报告 9 项、工作区 15 项。首次出现两个导出按钮，原因是状态区与报告使用相同的 React key。增加独立前缀后工作区 15 项复测通过。后续复验与早期用例重叠，不累计计数。

Node 曾因 esbuild 子进程 EPERM 启动失败，自动审批超时。直接用 Bun 启动 Vitest 时还遇到外部 Zod 载入问题。上面的命令让 Vitest 转换仓库已有 Zod 模块，保留实际校验逻辑。手动预览与组件复验均未覆盖完整 `--full` 组、全部语言主题、Electron 原生窗口或 Windows 构建。
