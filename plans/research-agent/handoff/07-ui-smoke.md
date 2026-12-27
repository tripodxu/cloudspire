# 07 桌面操作复验

本轮在隔离的本地预览中手动走通了双来源查证，核对了版本 1.01，并复验了 Escape 误关报告的修复。**完整自动化 `--full` 和独立外观组未执行。** 具体结果见下方「本次实测」。

所有命令从仓库根目录执行，使用已安装的 Bun、Node、根目录和 `desktop/` 依赖。交付目标是将成果合入本地 `main` 并清理 01～07 工作树。以下命令直接使用仓库文件，无需恢复这些工作树或旧的临时脚本。

```powershell
bun --no-env-file scripts/quality-gate/research/desktop.ts --help
bun --no-env-file scripts/quality-gate/research/desktop.ts --self-test
bun --no-env-file scripts/quality-gate/research/desktop.ts --preview
```

下面是可单独选择的自动化入口，供后续有完整验收时间时使用。

```powershell
bun --no-env-file scripts/quality-gate/research/desktop.ts --full --only permission
bun --no-env-file scripts/quality-gate/research/desktop.ts --full --only sources
bun --no-env-file scripts/quality-gate/research/desktop.ts --full
bun --no-env-file scripts/quality-gate/research/desktop.ts --full --only appearance
```

- `--self-test` 检查参数互斥、五种语言的字典加载、20 组外观参数、桌面入口、预览版本和夹具脚本语法。不会启动浏览器或服务。
- `--preview` 打印一次性本地 URL、合成 PDF 路径与模拟 Write 提示。自行在独立临时浏览器资料目录打开 URL，关闭页面后在启动终端按 Ctrl+C。脚本清理服务与临时目录，手动打开的浏览器资料由使用者关闭或丢弃。结果写作 `preview-ended`，不会标记自动验收通过。
- 只有 `--full` 触发自动操作，默认先执行权限，再在同一临时会话走资料和证据链。需要本地可执行的 `agent-browser` 和 Chromium、Chrome 或 Edge，支持指定 `AGENT_BROWSER_EXECUTABLE_PATH`。不会下载浏览器或创建 Windows 安装包。找不到依赖时退出报错，可单独使用预览。
- 外观组仅在单独指定 `--full --only appearance` 时执行。统一调度器中的等价命令为 `bun --no-env-file scripts/quality-gate/research/run.ts --full appearance`。不带参数、`--self-test`、`--preview` 和普通 `--full` 均不触发该组。
- 启动器复用 `scripts/pr/test-environment.ts` 和 `scripts/quality-gate/sandbox.ts`，独立生成临时 HOME、配置、提供方、会话与本地令牌，使用项目自带 mock SDK CLI。源码 API、Vite 和公开 GitHub 夹具只绑定 `127.0.0.1`。渲染器运行真实 desktop 入口，以浏览器实现的宿主桥接本地 API 和 WebSocket。系统通知、外链和真实 GitHub 凭据不可用。只使用本次生成的合成资料。

## 版本核对

早期预览继承了通用浏览器宿主的占位值 `0.1.0`。修复后，预览启动时读取 `desktop/package.json` 的版本 `1.0.1`。展开侧栏核对 `v1.01`，再打开 Settings → System → About 核对 `Version 1.01`。正式桌面更新比较仍使用三段式版本号，通用浏览器夹具保持原样。

自检核对预览入口与桌面包版本一致，并检查 `1.0.1` 显示为 `1.01`、`1.0.10` 保持原样。自检不发起更新请求，也不验证已安装的 Electron 应用。

## 手动步骤与自动断言

以下是复验方法。只复验资料链时可跳过第 1 步。手测与自动化路径的差异见「本次实测」。

1. 权限和资料场景固定英文。将打印的模拟 Write 提示原样输入普通会话并点 Run。待 Allow 出现时核对标签显示待确认、没有运行圆点，目标文件尚不存在。点 Allow 后待确认标记和许可按钮消失，界面重新显示 Run、工具记录和文件名 `ui-smoke-output.txt`，临时文件内容严格等于 `written-through-the-desktop-ui`。模拟回复已包含在发出的提示中，因此不把回复字符串当作成功依据。
2. 展开侧栏 Research 分组，图标模式可直接使用组内入口。进入 Research library，点 Enable for this session。确认 `Your library is empty` 和零选集，在空态点 Import。自动脚本通过文件选择框上传打印路径下的 `alpha.pdf`。手动复验也可选 Project path，输入项目相对路径 `alpha.pdf`。再点 Import，出现 Evidence fixture 后关闭导入框，点 Select and read。保留文献页标签。
3. 在同一会话进入 GitHub tracking，启用后点 Local only，选择 Public repositories 并 Apply。核对已切到 Public repositories。在空列表点 Add subscription，类型选 Release，仓库填 `lab/example`，标签留空，点 Follow 和 Refresh all。首次刷新应显示 `Batch · 3 new · 3 requests · 0 unchanged`。在 Activity 核对三条事件 Tag、Repository 和 Release，版本标题为 `v1.1.0 · Edition 1`。不固定事件顺序、响应字节数或耗时。保持定时刷新和提醒关闭，保留追踪页标签。
4. 从侧栏打开 Research Brainstorm 并启用，输入问题 `Alpha`，只勾选 Paper library 和唯一 GitHub 订阅。展开两项材料的 Revision，核对已选 PDF 的版本和 GitHub 订阅修订。保留零模型调用、零模型 token，无手工材料。点 Confirm and compare。Conflicts and gaps 应显示 1 组分歧，包含 Support 和 Counterevidence。进入 Evidence，确认恰有 2 条原文，分别展开详情并点对应 Verify source。核对 PDF 第 2 页第 2 段、摘录和坐标高亮，再核对 GitHub 反例原文高亮、仓库及由 40 个小写 `a` 组成的 SHA。每次查看原文后按一次 Escape，确认只退出原文弹窗，研究报告和两条证据仍可用。不要点 Open on GitHub。手动复验时还应核对焦点回到刚才的查证按钮，在报告中再按一次 Escape 返回侧栏。
5. 若研究弹窗仍开着，先关闭弹窗。GitHub 页点 Turn off，文献页点 Turn off the library and end sharing，重载页面。脚本从只读 `GET /api/research/selection/:sessionId` 核对每一步，包括共用会话、未被更改的来源修订、全局修订变化、默认普通记忆和已关闭的洞察。重载后要求各项仍关闭，标签栏和已保存的打开列表都只保留原普通会话。除创建临时会话外，驱动不直接发送控制面写请求。

## 独立外观组

- 组合为 `en`、`zh`、`zh-TW`、`jp`、`kr`，各自使用 `white`、`dark`，在 1440 × 1040 和 760 × 800 两种窗口下操作。语言和主题写入一次性浏览器配置并重载，按实际 HTML 语言和主题属性检查，按钮和弹窗查找使用本地语言包。只针对桌面布局。
- 每组从关闭状态开始。用 Enter 打开文献库、查看数据管理，进入 GitHub 仅本地模式、打开添加订阅，再打开研究弹窗并用空格启用。驱动定位并聚焦目标，再发送真实键盘事件。用 Tab 检查弹窗内焦点，用 Escape 关闭并核对焦点返回。各模块退出后只读核对选择已关闭。订阅弹窗不提交，研究弹窗不开始比较，GitHub 夹具请求必须为零。
- 每组核对当前根区域和主要控件的宽度、横向越界和可见翻译键，分别保存文献空库、GitHub 空列表、研究输入区的截图。仅在该组操作和关闭检查均通过后，将组合写入 `appearance-checks.json`。完整通过应有 20 行记录、60 张分阶段截图及选择证据。
- 该组聚焦 04、05、06 的入口、空态和开关，未逐项覆盖所有翻译、按键顺序、加载和错误分支。界面像素、对比度、正文截断仍需人工核对。02、03 的专项入口和带数据的证据链单独复验。

## 证据与边界

输出位于 `artifacts/desktop-ui-smoke/research-07/<运行 ID>/`。每次记录 `result.json`、`user-state-guard.json` 和进程日志。自动场景另存阶段截图，资料及外观场景的 `selection-checks.json` 仅记录选择、修订、数量和访问模式。失败时检查浏览器日志和可用的失败截图。进程被强制终止时可能没有收尾记录，不能计为通过。

原命令在已有测试隔离环境内单独运行。新入口不会自动串行执行这些较长的流程。

| 复验范围 | 原命令 |
| --- | --- |
| 通用权限、团队和回放验证 | `bun --no-env-file run check:desktop-ui-smoke` |
| 02 桌面上下文与模拟上游 | `bun --no-env-file run scripts/quality-gate/desktop-smoke/deterministic-cli.ts --research-context-only` |
| 03 洞察首屏与键盘列表 | `bun --no-env-file scripts/quality-gate/research/run.ts --full insights` |
| 04 文献导入、阅读、标注等 | `bun --no-env-file run scripts/quality-gate/desktop-smoke/paper-library.ts` |
| 05 受限会话与模拟模型协议 | `bun --no-env-file run scripts/quality-gate/mock-llm/index.ts --only mock-github-review` |

05 原命令验证模型路径，未提供可复用的跨来源桌面自动化。07 无需 05 忽略目录的私有脚本。本入口不能单独证明 Electron 原生行为、应用冷重启、多窗口、私有在线复验、真实通知或原命令通过。

## 本次实测

### 本地预览

预览运行真实桌面渲染器和本地 API，GitHub 响应、PDF 和项目会话使用合成数据。未登录真实 GitHub 账号，未请求外部模型。

| 检查 | 人工观察 |
| --- | --- |
| 版本与语言 | 展开侧栏看到 `v1.01`，Settings → System → About 显示 `Version 1.01`。切换简体中文后看到「研究」分组和未开启的「文献库」页面。 |
| 双来源 | 英文界面使用 1280 × 720 和 1094 × 897 两种窗口。Project path 输入 `alpha.pdf` 后导入并选中，订阅 `lab/example` 的 Release。首次刷新发出 3 次夹具请求，得到 Tag、Repository 和 Release 三条事件。 |
| 报告与原文 | 问题 `Alpha` 得到 1 组分歧、2 条证据。PDF 定位到第 2 页第 2 段并高亮，GitHub 原文高亮反例并显示 40 个小写 `a` 组成的 SHA。 |
| Escape | 初次复现一次 Escape 同时关闭详情和报告。修复后刷新预览，在深色主题分别打开两种原文。两次 Escape 各自只关当前详情，焦点回到对应查证按钮。第三次 Escape 退出报告，焦点回到侧栏。 |
| 退出与重开 | 关闭后重新开启仍能看到已保存资料，GitHub 回到 Local only。关闭两项来源并重载后仅保留原普通会话，研究标签没有恢复。 |

手测采用 Project path。文件上传自动化、全部语言主题组合、真实双窗口、原生系统通知及 Electron 冷重启仍未验证。

### 离线检查

```powershell
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file scripts/quality-gate/research/desktop.ts --self-test
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file test ./scripts/quality-gate/research/run.test.ts
```

入口自检通过，调度解析测试 2 项通过、21 条断言。20 组外观配置仅通过加载和解析。版本轻测按 `-t 1.01` 筛选，2 项通过、15 项未选。可从仓库根目录复验。

```powershell
bun --no-env-file scripts/quality-gate/research/run.ts exec --desktop bun --no-env-file node_modules/vitest/vitest.mjs run --maxWorkers=1 src/components/layout/UpdateChecker.test.tsx src/pages/settings/AboutSettings.test.tsx -t 1.01
```

[弹窗、报告与研究工作区](07-ui-brainstorm.md) 3 个文件 36 项通过，[范围表单、目录与文献工作区](07-ui-library.md) 3 个文件 71 项通过。后两组含早期测试的复验，不能跨阶段累加。本轮未执行 Windows 构建、打包或长测。
