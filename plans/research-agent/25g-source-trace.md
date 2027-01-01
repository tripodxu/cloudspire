# 25g · 从论文线索追到具体提交

对应 [24 号计划 P1.3](24-research-ecosystem.md) 和 [科研 Agent 源码对照](24b-research-agents.md)。改动沿用 [GitHubIntelligence](../../src/tools/GitHubIntelligenceTool/GitHubIntelligenceTool.ts) 和已选仓库的临时会话。主聊天能发现仓库，不能凭搜索结果获得该临时会话的权限。没有授权时只能报告线索。

## 一句话怎么问

在已授权的 GitHub 研究会话中，可以问「请在线读取所选公开仓库，核对论文提到的参数在实际配置里怎么写，对照 README 和我给的运行记录。给出可回看的行，区分默认值、示例和实际运行值。」

Agent 从 `list` 取订阅的 `id`、`generation` 和完整 `head`，按需调用 `trace`。用户无需填写这些字段。工具只接受当前选择中的仓库、项目、分支、文件或目录。没有同步记录时报告缺口，只有用户明确要求同步才可执行工具的 `sync`。从问题或论文发现候选仓库不会触发关注、安装或执行。

在桌面输入框开启**科研创新**后，[直接指定公开仓库](../../desktop/src/pages/research/assistant/intent.ts)会将其加入[本地关注列表并同步公开记录](../../desktop/src/pages/research/assistant/sources.ts)。若明确要求“仅本机”，只可查询已有缓存。缓存缺失时会说明缺口，不会新增关注或同步。

1. 不指定文件时，先返回范围内可查的代码和配置路径。每页最多 12 条，按 `next` 继续。单文件或唯一明确候选可直接取行。仅拿到路径时报告 `not-read`。
2. 给定 `path` 和完整参数名或 1 起算的行号后，返回原文、行号及固定提交链接。单个文件至多返回 4 个命中，每行不超过 512 字符。多余或过长的匹配标为 `partial`。普通文本命中只证明出现过该词。
3. 可附带论文 DOI、arXiv 标识和运行记录中的完整提交号。README 里发现相同标识仅标为 `mentioned`。缺版本或同时提到多个版本时保留不确定性。[版次判断](../../src/server/services/research/github/traceEvidence.ts)先检查已读取的同族标识，再限制可展示的行。长行中出现另一版时不额外返回长行，也不会据剩下的短行宣称只有一个版本。[同一版次测试](../../src/server/services/research/github/trace.test.ts#L201)覆盖中文标点、Markdown 加粗、arXiv 和 DOI 解析链接中的不同版次。检查路径时跳过查询参数和片段，保留未改写的原行。陌生网址的查询参数里碰巧出现的 DOI 不能作引文依据。两个明确且不同的预印本版本才报版本冲突。工具不会替代论文原文核验。
4. 运行记录缺失时返回 `unreported`，同提交为 `declared-match`，不同提交为 `version-conflict`。三者都保留 `verified: false`。没有运行日志与产物核验，不能宣称实验使用了此配置。
5. 同步后再次用新版本和上轮的 `previous.source`、`previous.readme` 指纹检索。对同一问题重新核对两处引文，分别报告未变、已变或不可用。参数定位时仅平移行号不会撤销证据。按新链接引用，重新检查受影响的结论。指纹不覆盖文件其余部分，也不会自动改写旧报告。

返回中的 `recheck.source` 与 `recheck.readme` 只列有旧指纹的一侧或两侧。只有 `same` 能沿用相应的证据，`changed` 要重审差异。完整在线目录确认为缺文件时为 `missing`，能读但没有对应项时为 `no-match`。本轮没有核对、目录不全、权限或网络失败、限流、订阅过期分别为 `not-checked`、`partial`、`access-failed`、`limited`、`stale`。发生限流后不继续取另一份文件。配置已不可解析时，哪怕文本行还在，也不能再拿它证明参数值。旧版参数指纹首次跨版本核验时需要重新确认。

## 证据边界

[版本与访问校验](../../src/server/services/research/github/trace.ts) 复用已授权会话、网络读取预算和[本地提交历史](../../src/server/services/research/github/history.ts)。默认只取同一仓库、同一提交、同一路径的完整缓存快照。补丁只能提供候选文件名。私有会话仍遵守既有身份复核要求，新增在线源码读取限已授权公开仓库且须明确请求。

在线时先核对仓库身份，再根据所选范围查 [GitHub 提交](https://docs.github.com/en/rest/commits/commits#list-commits)。文件或目录以该路径最后一次变动为准。按提交指向的 [Git 树](https://docs.github.com/en/rest/git/trees#get-a-tree) 查常规文件，按 [blob 标识](https://docs.github.com/en/rest/git/blobs#get-a-blob) 读取并校验长度、对象摘要与 UTF-8。避免 [Contents 端点](https://docs.github.com/en/rest/repos/contents#get-repository-content) 在某些场景自动跟随符号链接。每次至多 5 次请求，单个在线文件上限 512 KiB。跳过子模块和符号链接，拒绝可疑凭据、损坏或不完整的内容。目录之外的 README 不作为证据。

[配置与说明对照](../../src/server/services/research/github/traceEvidence.ts) 只比较可唯一解析的 JSON、YAML 数值或布尔值。README 需在同一行明确给出相同文件路径、完整参数名和字面量。例如 `configs/model.yaml: forecast.weight = 0.5`。同名叶子、脚本赋值、多个候选、引用字符串、精度不可靠的值或插值均保留 `unresolved`。`different-literals` 只表示两处写法对应的值不同，运行覆盖参数仍需查证。

| 回执 | 交付时如何表述 |
| --- | --- |
| `not-checked` / `not-read` | 缺可验证版本或访问条件，或只有路径，尚未读到源码 |
| `no-match` / `partial` | 限定文件未命中，或可见内容不完整。均不能推出项目没有实现 |
| `limited` / `access-failed` | 区分上游限流与访问错误，有重试时间则列出。只有 README 受阻时单列 `documentationGap` |
| `stale` | 订阅代次或提交已变。旧版本不作为当前证据 |
| `history.incomplete` | 本地首页最多检查 40 个提交。缺父提交、仍有后页或存在覆盖缺口时，不推断完整演变过程 |

## 实测与复现

公开仓库快照取自 SakanaAI/AI-Scientist-v2 的提交 `e248f3b4cc49bf583d675087da232282754b1bdc`。[配置第 38 行](https://github.com/SakanaAI/AI-Scientist-v2/blob/e248f3b4cc49bf583d675087da232282754b1bdc/bfts_config.yaml#L35-L45) 的 `agent.num_workers` 为 4。[README 第 133–134 行](https://github.com/SakanaAI/AI-Scientist-v2/blob/e248f3b4cc49bf583d675087da232282754b1bdc/README.md#L128-L134) 在举例时用了短名。用公开仓库元数据、提交、树和两个文件离线回放，5 次读取定位了上述行。结果为 `unresolved`、`run.verified=false`、`history.incomplete=true`，没有把示例判成实现错误。未运行上游程序或调用真实模型。

在仓库根目录用 Bun 1.5.0 复现确定性回归。第一条检查权限、内容完整性、版本变更和证据提取。第二条走真实 CLI 与本地脚本模型，验证模型从工具结果获取版本、定位配置、分析发布并拒绝未授权取消关注。

```powershell
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file test --max-concurrency=1 --timeout=20000 ./src/tools/GitHubIntelligenceTool/GitHubIntelligenceTool.test.ts ./src/server/services/research/github/trace.test.ts ./src/server/api/research/github.test.ts ./src/server/services/research/github/source.test.ts ./src/server/services/research/github/history.test.ts ./src/server/services/research/github/agent.test.ts ./src/server/services/research/github/sync.test.ts
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file scripts/quality-gate/mock-llm/index.ts --only mock-github-review
```
