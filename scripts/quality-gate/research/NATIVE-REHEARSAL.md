# 原生科研会话演练

维护者可以用 [nativeSession.ts](./nativeSession.ts) 检查 Cloudspire CLI 能否读懂已审核的程序、取得真实计算结果、核对证据并交付文件。仅使用允许向所选模型服务披露的公开材料。演练需要预先配置的 Linux 工作区，脚本不会部署主机、安装依赖或上传整个仓库。

| 模式 | 实际发生的操作 | 能证明什么 |
| --- | --- | --- |
| 只给 `--manifest` | 在本机校验清单和已列入的本地文件 | 文件格式、摘要、预算符合入口要求。远端数据和环境尚未检查 |
| `--offline-smoke` | 用固定回复代替模型，通过 SSH 启动原生 CLI，真实执行已审核程序 | 校验读取、执行关联、写入和复读这条路径。会占用远端资源，不使用已保存服务或模型额度 |
| `--allow-live` | 经同一条 SSH 路径运行 CLI，由本机当前已保存的主模型决定工具步骤 | 可观察模型如何分析和交付。会发送授权材料并消耗额度，需另行核对科学结论 |

两个开关互斥。下文采用 Windows PowerShell 和 Bun 1.5.0，在仓库根目录运行。各段命令使用同一个 PowerShell 会话。

## 1. 核准材料与环境

先固定来源、版本或下载时间、使用许可、原始 SHA-256 及适用范围。保留核对记录，单独存放留出资料、参考答案和独立审计结果。不要把它们放入提问、程序、清单或挂载数据。

1. 逐行审阅 `analysis.py`，包括依赖、文件访问、样本筛选、缺测处理、单位和时间基准。仅让程序读取清单内的资料。检查正常输出、异常信息和警告，避免逐行打印原始资料。模型先前生成的脚本同样需要审阅。
2. 程序从 `/work/input` 启动，按绝对路径读取 `/data/...`。用短小的标准输出给出指标名称、单位、有效样本数、排除项和复算所需数字。程序看不到 `/work/out`，持久交付物由 CLI 的 `Write` 工具另行保存。
3. 本地计算原始字节的 SHA-256，与已审核版本比对后再生成清单。远端数据由维护者预先放置并核对，例如在指定工作区运行 `sha256sum bench/public/data/obs/observations.csv`。若摘要发生变化，先查明原因并复审。更新清单本身不能证明变更合理。

示例目录使用占位文件名，请换成已审核的真实材料。`manifest.json` 由下一节生成。远端 `check/` 是已检出目标提交、装好依赖的可信源码树。

```text
本机仓库/
  artifacts/native-public/trial-01/
    analysis.py
    method.md
    manifest.json

远端 $HOME/<workspace>/
  .cs-purpose                       工作区标记
  check/                            含 src、scripts、node_modules、preload.ts 等
  bench/bwrap/usr/bin/bwrap
  bench/science/bin/python          已备好依赖的虚拟环境
  bench/public/data/obs/observations.csv
  tmp/                              可创建临时目录与 Unix 套接字
```

远端须支持用户级 systemd、`flock`、`taskset`、嵌套 bubblewrap 命名空间与指定的 CPU 2、3。需有 Git、可从 PATH 找到的 Bun、`/usr/bin/python3.13`、`/usr/lib`、`/usr/lib64` 和 `/usr/share/zoneinfo`。虚拟环境挂到 `/venv` 后应能以 `/venv/bin/python` 启动并加载依赖。内层只挂载系统 Python 3.13 解释器，注意虚拟环境中可能失效的解释器链接。详见 [native_sandbox.py](./native_sandbox.py)。

本机 SSH 别名须已核对主机指纹，并支持非交互认证。脚本启用严格主机检查，禁用代理转发和端口转发。远端会核对短主机名、工作区物理路径、标记、提交及指定源码路径的已跟踪差异。未跟踪文件与依赖目录仍需维护者自行核准。

Windows 的 OpenSSH 客户端需要本机的 `ProgramData` 来定位系统配置，启动器会保留这个变量。远端 CLI 还需要源码树的 `stubs/ant-claude-for-chrome-mcp.ts` 与 `stubs/color-diff-napi.ts`。运行器分别只读挂载这两个文件，缺少任一项时先排查 CLI 启动。

## 2. 生成清单并预检

以下示例要求本机已有 `analysis.py` 和 `method.md`，远端已有 `obs/observations.csv`。请按实际文件调整两个映射及问题。远端没有单独数据时，去掉读取和检查 `$dataHash` 的两行，把 `data` 写成空对象 `@{}`。

```powershell
$runner = 'scripts/quality-gate/research/nativeSession.ts'
$dir = (Resolve-Path -LiteralPath '.\artifacts\native-public\trial-01').Path
$manifest = Join-Path $dir 'manifest.json'
if (Test-Path -LiteralPath $manifest) { throw '请选用新目录，保留上次清单' }

$files = [ordered]@{}
foreach ($name in @('analysis.py', 'method.md')) {
  $files[$name] = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $dir $name)).Hash.ToLowerInvariant()
}
$dataHash = (Read-Host '输入已审核的远端 CSV 的 SHA-256').Trim().ToLowerInvariant()
if ($dataHash -cnotmatch '^[0-9a-f]{64}$') { throw '请核对摘要' }
$spec = [ordered]@{
  question = '按方法说明检查观测资料。先通读并运行获准的程序，核对结果与局限，保存简短报告，复读后再回答。证据不足处请明确说明。'
  files = $files
  data = @{ 'obs/observations.csv' = $dataHash }
  maxTurns = 12
  outputTokens = 8192
  seconds = 300
}
[System.IO.File]::WriteAllText($manifest, ($spec | ConvertTo-Json -Depth 5), [System.Text.UTF8Encoding]::new($false))
bun --no-env-file $runner --manifest $manifest
if ($LASTEXITCODE -ne 0) { throw '清单预检失败' }
```

预检输出 `mode=dry`、清单摘要、文件名和预算。核对列表里只有预期材料。运行前保留这份清单，以便比对结果中的 `manifestSha256`。

| 字段 | 限制 |
| --- | --- |
| 清单与 `question` | 清单小于 64 KiB，UTF-8 无 BOM。提问非空、无 NUL，最长 16,384 个 UTF-16 代码单元 |
| `files` | 与清单同目录的普通文件，单链接，不递归。1 至 24 项，每项 1 至 131,072 字节，总计最多 1 MiB。UTF-8 无 NUL。只接受 `.md .txt .csv .tsv .json .py`，必须包含且只允许一个脚本 `analysis.py` |
| `data` | 以远端 `bench/public/data/` 为根，最多 12 项非空文件，总计最多 128 MiB。用 `/` 分隔，最多 3 层子目录，路径短于 240 字符。只接受 `.npz .nc .csv .tsv`。远端核对摘要后复制只读快照 |
| `files` 和 `data` 的键值 | 文件名以英文字母或数字开头，后续用英文字母、数字、下划线、点或短横线，扩展名小写。`files` 的主文件名最多 111 字符，避开 Windows 保留名。数据子目录名不含点。值为 64 位小写十六进制 SHA-256 |
| `maxTurns`、`outputTokens`、`seconds` | 整数，分别为 1–24、1–16,384、15–900。前两项之积最多 196,608。演练需要至少 6 轮。服务端可进一步降低单次输出上限 |

文件大小合格仍可能超出单次 `Read` 的令牌限制。程序和需复读的文件应足够短，一次完整读出。分次读取的片段不能拼成这项授权凭据。

## 3. 先演练，再决定是否实测

`--host` 是 SSH 主机别名，`--machine` 等于远端 `hostname -s`，`--workspace` 只填远端家目录下的单层目录名。三者均以英文字母或数字开头，后续可使用字母、数字、点、下划线或短横线，最多 80 字符。`--marker` 与工作区 `.cs-purpose` 内容匹配，长 32–40 字符，仅小写十六进制字符和短横线。`--revision` 是 `check/` 的 40 位小写 Git 提交号。

```powershell
$remoteArgs = @(
  '--manifest', $manifest,
  '--host', (Read-Host '已配置的 SSH 主机别名'),
  '--machine', (Read-Host '远端短主机名'),
  '--workspace', (Read-Host '远端工作区目录名'),
  '--marker', (Read-Host '已核对的工作区标记'),
  '--revision', (Read-Host '已核对的远端完整提交号')
)
$smoke = Join-Path $dir 'smoke-01'
bun --no-env-file $runner @remoteArgs --offline-smoke --out $smoke
if ($LASTEXITCODE -ne 0) { throw '演练未通过，先查看失败阶段' }
Get-Content -LiteralPath (Join-Path $smoke 'summary.json') -Raw -Encoding UTF8
```

`--out` 的父目录须存在，输出目录本身必须是新路径。重试请改用新编号。演练固定六次请求，依次读取程序、运行程序、调用 `ResearchStudy.inspect`、写入 `wiring.txt`、复读文件和结束会话。只有一次成功执行、程序关联成立、一份文件完成创建和复读、无失败或悬而未决的调用时，演练才可能通过。演练的 `answer.md` 与 `wiring.txt` 只用于检查传输。

**实测会消耗额度。** 先核实上述演练结果、可披露范围、预算和 Cloudspire 当前选中的已保存 API 服务及主模型。仅在已获授权时单独执行下一段，不传入密钥、服务地址或模型名。

```powershell
$live = Join-Path $dir 'live-01'
bun --no-env-file $runner @remoteArgs --allow-live --out $live
$trialExit = $LASTEXITCODE
Get-Content -LiteralPath (Join-Path $live 'summary.json') -Raw -Encoding UTF8
if ($trialExit -ne 0) { throw '实测未完成，请检查摘要与已落盘的文件' }
```

[本机网关](./studySessionProvider.ts) 使用产品的服务映射，支持 Anthropic、OpenAI Chat 和 OpenAI Responses 兼容路径。上游须使用 HTTPS，回环地址允许 HTTP。省略输出令牌控制的服务不适用。实测时保持服务选择不变。预算计的是准入请求与输出上限，输入令牌和实际费用须向服务商核对。

## 4. 核实执行、复读和科学结论

`summary.json` 保存请求诊断、审批和计数。终端只显示请求次数，文件保留逐次摘要。返回成功时检查 `files/`、`stdout-1.txt`、可能的 `stdout-2.txt` 及 `answer.md`。`runs` 按成功次序记录 CLI 返回的输出摘要，`outputs` 记录交付文件名和摘要。Bash 可能合并标准错误、调整行尾或截短输出，核对时以实际保存的内容为准。

| 观察项 | 判断方法 |
| --- | --- |
| `stage`、`exit`、`sessionCompleted` | 正常收尾为 `done`、远端退出码 0、会话完成。实测中模型可能只回复文字，仍可满足这三项 |
| `evidence.programReadComplete` 和 `evidence.successfulRuns` | 前者表示看到了程序完整正文。后者仅计前台成功完成的程序调用。若为 0，不能声称运行成功 |
| `evidence.programRead` | 至少一次后续 `inspect` 看到了可用且匹配的命令和程序读取收据。要求同一页、正确顺序、来源摘要一致、可见输出非空且与工具结果相符。仅有命令完成、预览或空输出均不足以成立 |
| `evidence.filesCreated` 和 `evidence.filesReadBack` | 对照交付文件清单。复读需完整、内容匹配，写入成功本身只证明保存 |
| `evidence.reviewStatus` | `missing` 尚无当前计划下的复核结果，`revise` 需修正，`partial` 仅部分支持，`reviewed` 代表工具复核通过，`error` 或 `invalid` 表示复核调用或结果有问题。演练只做 `inspect`，通常为 `missing` |
| `evidence.approvals`、`evidence.failed`、`evidence.pending` 和 `rejectedBy` | 分辨审批拒绝、工具失败、未完成调用和网关拒绝。还应检查 `requests` 的返回状态 |

对照 `approvedProgram` 与原程序 SHA-256，再用保留的清单核对数据来源。逐项将报告中的数字、单位、样本数、时间窗及筛选规则定位到输出和程序。另用独立方法复算关键结论。相同程序重复执行、模型自审及演练通过，都不能单独证明科学结论成立。

## 5. 隔离边界与故障定位

### 数据流

本机把 `files` 所列正文、题干、沙箱内的文件路径和摘要经 SSH 发往远端。`data` 的原始文件直接在远端装载。两层 Linux 沙箱各有独立的临时目录和网络命名空间，均不能直连外网。外层 CLI 通过 Unix 套接字和 SSH 标准流向本机转交模型请求，内层 Python 看不到转交套接字。实测时由本机联系所选服务，真实凭据留在本机。模型仍可能收到问题、文件名、读取正文、脚本输出和报错。通道不会自动脱敏，禁止使用私有或未获准外发的材料。

### 工具权限

允许 `ResearchStudy`、`Read`、`Write` 和 `Bash`。后面三项逐次由 [审批逻辑](./native_policy.py) 判定。`Read` 只读列入的输入文本和已保存的交付文件。唯一可执行命令为 `python -I -B /work/input/analysis.py`，最多批准两次，执行失败也消耗一次。禁用自动后台化，演练使用 Bash 默认 120 秒超时。模型新写的 `.py` 文件只能交付，修正后要先人工审阅并在新清单中固定为 `analysis.py`。

### 容量和资源

`Write` 仅在 `/work/out/` 下独占创建最多六份非空 UTF-8 文本，支持 `.md .txt .csv .tsv .py`。每份文件、每次返回的命令输出分别最多 128 KiB。远端持独占锁，`CPUQuota=100%`，进程限于 CPU 2、3，`nice=15`，`MemoryHigh=1400M`，`MemoryMax=1800M`，`TasksMax=96`，作用域最长 975 秒。各沙箱 `/tmp` 上限 128 MiB，常用数值库限单线程。本机负责文件读写、SSH、回环网关与服务转译，脚本未对本机设置上述 CPU 或内存上限。本机主超时计时器设为 `seconds + 45` 秒。

### 排查失败

若无摘要，先查清单、输出目录及参数。`provider` 检查本机服务和格式，`ssh` 检查连接、工作区标记、提交和锁，`inputs` 检查远端文件和摘要，`sandbox` 或 `cli` 检查运行环境、完整读入、工具及输出限制，`relay` 检查请求状态和拒绝类别，`timeout` 检查程序耗时与会话预算，`output` 检查文件名、大小和计数，`state` 检查实测期间本机配置是否变化。[远端会话](./native_session.py) 不保存请求原文和 CLI 错误流。失败可能只留下阶段信息，重试前保留已有记录。

### 验证范围

本地隔离单测覆盖清单、审批、读取与执行关联、文件复读和演练判定。以下两次在提交 `070e1a64` 上使用同一份公开清单、预审程序和远端输入。本机复查目录为 `artifacts/replay-research/case1/`，不随源码分发。

| 记录 | 实测结果 | 能确认的边界 |
| --- | --- | --- |
| `nativeSmoke03/` | 固定回复 6 次，实际运行 1 次，1 份文件已复读 | CLI、SSH、读取与执行关联、写入和复读路径可用 |
| `nativeLive01/` | 真实请求 11 次，303 秒，实际运行 1 次，报告写入并复读各 1 次。科研工具成功 5 次、失败 1 次，复核为 `partial` | 模型依据既有程序检查了一项主张。会话结束，仍有未决问题 |

两份 `stdout-1.txt` 的 SHA-256 均为 `8e853bfc715be1f1fb7d9e8becc079ac237e8571a2f11717b3ecf2fc7c4512b9`。这是同一程序的重复执行。真实报告的数值表与该输出一致，但报告对环境贡献和时间相关强度的判断缺少对应估计。请从本机实测输出目录的 `files/` 阅读报告。报告里的 `/work/out/` 是会话临时路径。

上述旧摘要只能确认失败次数，无法还原具体失败动作。后续版本的 `evidence.operations` 保留最近 256 项工具调用。`started` 和 `finished` 是同一条事件序列中的序号，缺少结束序号表示尚未收到回执。先核对最后一次执行后是否有匹配的 `inspect`，再比较 `readback` 的 `verified` 回执与 `review` 的先后。若先复核后改写文件，这次复核无法覆盖新文件。

`failure` 只记录错误类别。对照 `status`、`issueCount`、`blocked`、`verdicts` 和 `readBack` 查看仍需处理的问题。只有实际回执含相关字段时才有记录，缺项不能按零计算。遇到命令收据分页或次序无法核实，执行关联会保持未确认。最终仍须对照输入、程序和输出，逐条审阅科学判断。
