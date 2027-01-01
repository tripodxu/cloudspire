# Zotero 书目增量交换与写回复核

`zotero-sync` 是 Cloudspire CLI 的显式命令。[启动分支](../../src/entrypoints/cli.tsx#L51-L56)直接进入[书目交换命令](../../src/entrypoints/zoteroSync.ts)，不会启动模型。科研对话、导入、导出均不会自动上传。Zotero 端的新增和更改只由同一次预演对应的 `apply --approve` 执行。

## 本机操作

下列命令适用于 Windows PowerShell 与 Bun 1.5.0。第一条在 Cloudspire 源码根目录执行，后续命令在同一个研究项目目录运行。使用打包后的 CLI 时，可把 `bun --no-env-file $entry zotero-sync` 换成 `cloudspire zotero-sync`。安装前可先运行帮助检查入口。

```powershell
$entry = (Resolve-Path -LiteralPath '.\src\entrypoints\cli.tsx').Path
bun --no-env-file $entry zotero-sync --help
Set-Location -LiteralPath (Read-Host '研究项目根目录的完整路径')
$library = Read-Host 'Zotero 库路径，使用 users/数字用户ID 或 groups/数字组ID'
$collection = Read-Host '目标集合的八位大写字母数字键'
$scopeArgs = @('--library', $library, '--collection', $collection)
$env:CLOUDSPIRE_ZOTERO_API_KEY = (Get-Credential -UserName 'Zotero' -Message '在密码框输入专用 API key').GetNetworkCredential().Password
```

用户 ID 与 API key 可在 [Zotero 密钥页](https://www.zotero.org/settings/keys)查看。集合键取自网页库地址中的 `/collections/<KEY>`。只下载或预演时可使用只读密钥。密钥放在当前 PowerShell 进程，不写入项目、命令参数或聊天。请在专用终端运行，结束后清除该变量。

### 拉取到项目

```powershell
bun --no-env-file $entry zotero-sync pull @scopeArgs --out papers-01.json
```

检查返回的 `count`、`omitted` 和 `removed`。`count` 大于零时，在当前项目文献库选择导入，选中 `papers-01.json`。桌面端按[扩展名识别 Zotero JSON](../../desktop/src/components/research/library/PaperImport.tsx#L39-L50)，服务端[解析书目](../../src/server/services/research/library/bibliographyFormats.ts#L177-L219)后，交给现有[导入及版本处理](../../src/server/services/research/library/ingest.ts#L142-L248)。保留这份文件作为下一次拉取的参照。直接拉取不会写本地数据库。

```powershell
bun --no-env-file $entry zotero-sync pull @scopeArgs --after papers-01.json --out papers-02.json
```

第二次只下载版本变化或先前待核实的题录。新文件的 `items` 仅包含本次增量，`cloudspire` 保存目标库和集合、版本表、项目路径指纹、账号及题名和标识符的摘要。请先完成前一份文件的导入，再把它作为参照。旧版已接收而远端版本一直未变化的题录不会自动重读。升级后若希望用新规则检查这些题录，省略 `--after` 并选择新文件名，完整重取一次。`unchanged` 时无需导入。已有输出文件不会被覆盖。

- [空题录](../../src/server/services/research/library/zoteroSync.ts#L33-L52)在拉取时单列为待核项，其余完整记录仍可导入。下次拉取会重试待核的键。账号、集合、版本或删除状态不一致仍会中止，写入预演遇到残缺目录也不会继续。
- [标识核对](../../src/server/services/research/library/zoteroSync.ts#L64-L109)同时检查主字段、解析链接、`Extra` 中的 DOI 与 arXiv 号及显式版次。例如主字段和附加字段指向不同 DOI 时，两条线索都会阻止重复新建。二者均不能据此授权写入或判定回读成功。
- `omitted` 逐项列出缺少稳定标识、身份冲突或重复的远端键，保留供下次复核。核对正式 DOI、预印本版本及题名后再选取。 同一远端键可以增补标识，但规范题名不能冲突，原有 DOI 和 arXiv 族都须保留。冲突时保留上次确认的身份，下一次仍拉取该键。回写须核对具体版次，明确标注为期刊或会议论文的记录即使缺少期刊名，也不能仅因带有预印本编号就当作预印本修改。
- `removed` 表示该键离开当前可见集合，可能是移出、删除或可见范围变化，Cloudspire 保留已有文献。若索引和正文两次读取之间出现缺项或版本漂移，本次停止，不写新文件。
- 只处理顶层书目。附件、笔记和批注不下载为文献。单次最多交换 1,000 条变化，文件上限 8 MiB。超出时请按 Zotero 子集合拆分，分别保留增量文件。

### 预演与有条件写回

在 Cloudspire 的当前项目文献库选中至多 50 篇，导出 [Zotero · CSL JSON](../../desktop/src/components/research/library/LibraryTransfer.tsx#L87-L102)，把 `references.json` 放入上述项目目录。BibTeX、RIS 也可作为输入。若只需入集合，可省略 `--tag`。预演会读取目标库的顶层题录以排除跨集合重复，不会写入。

```powershell
$selection = @('--input', 'references.json', '--tag', '待研读')
$preview = bun --no-env-file $entry zotero-sync preview @scopeArgs @selection | ConvertFrom-Json
$preview | ConvertTo-Json -Depth 12
```

| 逐项结果 | 核对内容 |
| --- | --- |
| `create` | 仅新增具有稳定标识的预印本或期刊题录。核对 `body` 中的题名、DOI、arXiv 编号、集合和显式标签。不会上传摘要、作者、原文件、笔记或本地链接。 |
| `add` | 按已有条目键和版本号增补所选集合及标签。保留旧标签类型和其他集合，已有书目字段不变。 |
| `unchanged` | 目标条目已经具备所需属性，不写。 |
| `review` | 标识、版本、题名、文献类型、回收站状态或重复候选需要复核，跳过此项。 |

**书目类型与版次分别核对。** [预演和回读](../../src/server/services/research/library/zoteroSync.ts#L111-L126)要求条目类型也一致。新增期刊文章要有 DOI，新增预印本要有 arXiv 编号。会议论文只能增补已匹配的同版会议条目。书、章节、论文集和报告即使带有 DOI、刊名或预印本链接，也不能作为期刊文章或预印本写回。遇到类型冲突时，先查原始题录。旧交换文件若已丢失原始类别，应从原库重新导出。

确认待写行和目标无误后方可执行。以下操作会修改 Zotero。输入上一步显示的 `approve`。项目、账号、文件内容、标签、集合或远端版本变化后，旧摘要失效，重新预演。

```powershell
$approval = Read-Host '确认写回后输入刚核对的 approve 摘要'
bun --no-env-file $entry zotero-sync apply @scopeArgs @selection --approve $approval
```

`verified` 表示写回后已按条目键核对题名、类型、标识、版本、集合和标签。`conflict`、`failed`、`unverified`、`skipped` 分别表示版本冲突、远端拒绝该项、尚未核实、后续写入已停。批量操作可能部分成功。先在 Zotero 检查相关键，再重新预演剩余项。程序不会在响应丢失后自动重复创建。返回码 0 表示当前操作完成，1 表示无法执行，2 表示有待核项或集合移出记录。

已有条目增补集合后还要逐项[比对远端原字段](../../src/server/services/research/library/zoteroSync.ts#L277-L305)。如果作者、日期、来源等已有值消失或改变，该项会返回 `unverified` 和 `metadata-changed`。后续写入暂停。已经发出的修改可能已生效，程序不会自动撤销或重发。请在 Zotero 核对原条目和所属集合，再决定是否重新预演。

```powershell
Remove-Item -LiteralPath Env:\CLOUDSPIRE_ZOTERO_API_KEY
```

## 为什么这样实现

- [mcp-research 的批量入口](https://github.com/francojc/mcp-research/blob/ffd8ab65b929e19e7f75a14523db745e68eed83a/server.py#L790-L823)把编号转成搜索请求。[查重代码](https://github.com/francojc/mcp-research/blob/ffd8ab65b929e19e7f75a14523db745e68eed83a/zotero_client.py#L273-L311)可能取全字段首条，失败也可能返回空。[已有项分支](https://github.com/francojc/mcp-research/blob/ffd8ab65b929e19e7f75a14523db745e68eed83a/zotero_client.py#L89-L126)加标签后直接返回。Cloudspire 严格以指定导出文件为来源，用版本一致的分页清单核对整库，不采信备注命中。遇到数据缺页、前后版本不一或限流时停止。
- [Zotero 同步协议](https://www.zotero.org/support/dev/web_api/v3/syncing)说明了如何通过 `/keys/current` 检查当前主体和权限，再区分库与条目版本。[请求层](../../src/server/services/research/library/zoteroTransport.ts)固定使用 `https://api.zotero.org`、版本 3 和密钥请求头，拒绝重定向。遵循[读取协议](https://www.zotero.org/support/dev/web_api/v3/basics)，一次按最多 50 个键取正文，按页检查数量和版本，仅保留与所选题录相关的候选。读取单个响应上限 1 MiB，单次请求上限 20 秒，整个操作设两分钟截止时间。
- [写入协议](https://www.zotero.org/support/dev/web_api/v3/write_requests)规定批量结果要逐项判断，更新数组需要传完整列表。[同步服务](../../src/server/services/research/library/zoteroSync.ts)用库版本限制新建、条目版本限制增补，收到 412 后重读并停止写入。新增项和已有项均逐项回读，检查旧标签和集合仍在。此流程适用于明确选中的书目交换，不处理笔记合并、附件同步、冲突自动覆盖或删除传播。

## 复核

[命令入口测试](../../src/entrypoints/zoteroSync.test.ts)启动真实源码 CLI 验证帮助与缺密钥退出，再把模拟 Zotero 响应经命令写成 JSON，交给临时 Cloudspire SQLite 库连续导入两次。[协议测试](../../src/server/services/research/library/zoteroSync.test.ts)拦截 HTTP 请求，检查目标地址、请求头、条件写入、回读、权限和冲突。在 Windows 上，这个协议文件的 30 项均通过。另在 Linux 与书目交换、CLI、文献库和桌面脚本联跑。未连接真实账号，未写入真实 Zotero 库。

```powershell
bun --no-env-file scripts/quality-gate/research/run.ts exec bun --no-env-file test --max-concurrency=1 ./src/server/services/research/library/bibliography.test.ts ./src/server/services/research/library/zoteroSync.test.ts ./src/entrypoints/zoteroSync.test.ts
```
