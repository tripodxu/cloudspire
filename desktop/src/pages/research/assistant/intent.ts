import { withoutLocalDirectives } from '../../../../../src/shared/researchLocal'
import { researchTopics, withoutMeasurementSlash, withoutResearchSourceScope } from '../../../../../src/shared/researchTopics'
export { withoutLocalDirectives }
import type { SourceSelection } from '@/components/research/library/libraryApi'
import type { TranslationKey } from '@/i18n'
import { findMentionRanges, mentionModelText, type ComposerMention } from '@/lib/composerMentions'
import { datasetExtension, hasDatasetName } from '@/lib/desktopHost/researchDataset'
import type { RunInput } from '@/pages/research/brainstorm/client'
import { stationSelection, withoutRegionGroup } from './forecastStations'
import { inventoryQuestion, rowMetric } from './inventoryScope'
import { hasBooleanLookup } from './passageMatch'
import { exactStamp, requestsPoint, requestsQuality, requestsTimeChange } from './tableScope'

export type ComposerSource = { path?: string; name?: string; data?: string; isDirectory?: boolean }
export type PaperInput = { path: string } | { identifier: string }
export type TreeIndex = { id: string; nodeIds: string[] }
export type ResearchRequest = {
  type: 'local'
  innovate: boolean
  reuse: boolean
  question: string
  papers: PaperInput[]
  selectedPapers?: SourceSelection[]
  selectedRepository?: { name: string; subscriptionId: string }
  folders: string[]
  /** A pathless question scoped to already permitted local indexes. */
  catalogOnly?: true
  /** One local data directory, or a location whose contents have not yet been classified. */
  folderScope?: 'data' | 'auto'
  folderCheck?: { forecast: boolean; citations: boolean }
  repositories: string[]
  samples: string[]
  dataset?: string
  tableHeader?: string
  /** Display the current inventory without opening its source again. */
  inventoryFollowUp?: true
  /** Reopen only the versions visible in the current local folder inventory. */
  resourceFollowUp?: true
  /** A short question bound to the existing, in-memory table selection. */
  tableFollowUp?: true
  /** Subject omitted from the question but unambiguous in this turn's locations. */
  implicitReading?: 'papers' | 'github'
  materials: RunInput['materials']
  sync: boolean
  /** An explicit offline restriction also forbids scheduling a new watch. */
  cacheOnly?: true
  confirmFollow: boolean
  localOnly: boolean
  tree?: boolean
  atNode?: { id: string; nodeId: string }
}
export type ResearchRoute = ResearchRequest | { type: 'agent' } | { type: 'error'; key: TranslationKey }

const importPaper = /入库|入庫|导入|匯入|(?:加入|添加到?|保存到?)文[献獻][库庫]|取り込|가져오|\b(?:import|add to (?:the |my )?library)\b/iu
const importPrefix = /^(?:(?:请|請)?(?:帮我|幫我)?(?:导入|匯入)|(?:please\s+)?import\b)\s*/iu
const ordinaryTask = /翻[译譯]|[检檢]查|修改|修[复復]|重命名|重构|调试|[编編][辑輯]|翻訳|번역|\b(?:translate|check|modify|fix|edit|rename|debug|refactor)\b/iu
const readPrefix = /^(?:[请請]?(?:帮我|幫我)?(?:[阅閱研解通]?[读讀]取?|总结|概括|归纳|梳理|汇总|摘录|分析|调研)|(?:please\s+)?(?:read|summari[sz]e|review|analy[sz]e|study)\b)/iu
const codingTask = /(?:写|编写|生成|实现|开发|运行|执行)(?:一个|一段|个)?(?:脚本|程序|代码|函数|命令)|\b(?:write|generate|run|implement)\s+(?:a\s+)?(?:code|script|program|function|command)\b/iu
const chatOnly = /(?:只|仅|只想|仅限)(?:聊聊|聊天)|(?:不要|请勿|禁止|不用)(?:阅读|总结|解读)|\b(?:just chat|chat only|only chat)\b/iu
const command = /^(?:\/[\w-]+(?:[ \t]|$)|(?:git|bun|node|npm|pnpm|yarn|python\d*|cd|cp|mv|rm|cat|echo|ls|rg|const|let|var)\s)/im
const assignment = /^[\w.]+\s*=\s*["'\x60]/im

// A POSIX first directory containing a space can look like a slash
// command. Exempt only a complete, single-file line. A separate path,
// switch, shell expression or trailing instruction remains a command.
function spacedFileLine(line: string) {
  const path = line.trim()
  return /^\/[\w-]+ +[\p{L}\p{N}_][^/]*\//u.test(path) &&
    endsInFile.test(path) && !fileMention.test(path.slice(0, path.lastIndexOf('.'))) &&
    !/[\\;&$'\x60]|\/\/|\s(?:-|\.{0,2}\/)/u.test(path) && location(path, '') === path
}

// A whole directory under a spaced mount can resemble "/name arg/path".
// Limit the ambiguous form to simple directory segments on one line. Quoting
// is still available for punctuation, file-like names and command collisions.
export function spacedDirectoryRoot(text: string) {
  return /^\/([\w-]+)(?: +[\p{L}\p{N}_][\p{L}\p{N}_-]*)+(?:\/[\p{L}\p{N}_][\p{L}\p{N}_-]*)+\/?$/u.exec(text)?.[1]
}

function hasCommand(text: string) {
  return command.test(text) && text.split(/\r?\n/).some(line => command.test(line) && !spacedFileLine(line))
}

// A quoted literal flag such as QC="01" is also valid assignment syntax.
// Recognize it as data only when a local table is in scope.
function isCommand(text: string, localTable = false) {
  if (hasCommand(text)) return true
  if (!assignment.test(text)) return false
  return !localTable || text.split('\n').some(line => {
    const start = assignment.exec(line)
    return start && !requestsQuality(start[0])
  })
}
const paperLabel = /^(?:(?:我的|这篇|这份|这些|這篇|這份|這些)?(?:文献|文獻|论文|論文|文章|附件|PDF|文件|资料|資料|논문|papers?)\s*)?(?:所在)?(?:位置|路径|路徑|目录|目錄|文件夹|資料夾|フォルダ|폴더|folder|directory|path)?\s*(?:位于|位於|在|是|为|為|如下|is|at)?$/iu
// A question about changes "worth watching" does not authorize a subscription.
const follow = /^(?:[请請]?(?:帮我|幫我)?|please\s+)\s*(?:追踪|追蹤|跟踪|跟蹤|订阅|訂閱|[关關]注(?!点|度)|追跡|フォロー|구독|팔로우|\b(?:follow|subscribe|track|watch)\b)/imu
const sync = /同步|拉取|更新|最新|调研|調研|分析|調べ|同期|동기화|\b(?:sync|latest|fetch|review|analy[sz]e)\b/iu
const trialAction = /复算|重算|本[机機地](?:试算|試算|计算|計算)|再計算|재계산|\blocal trial\b/i
const negative = /(?:不要|不用|不需要|勿|禁止|停止|取消|不许)[^，。；,\n]{0,32}(?:导入|匯入|打开|打開|读取|讀取|入库|[检檢]索|搜[索尋]|查找|追溯|分析|使用|关注|订阅|跟踪|追踪|同步|上[传傳]|[发發]给|[发發]送|分享|外[传傳发發]|[传傳]给|计算|复算|调用)|删除|刪除|しない|하지\s*마|\b(?:(?:don['’]t|do not|never|stop)\b[^.,\n]{0,48}\b(?:import|open|read|use|search|find|share|send|upload|follow|subscribe|track|watch|sync|analyze|call|compute)\w*|unfollow|unsubscribe|remove|delete)\b/iu
const repositoryCommand = /^(?:请|請|帮我|幫我|追踪|追蹤|跟踪|跟蹤|订阅|訂閱|关注|關注|同步|更新|拉取|并|並|和|仓库|倉庫|追跡|フォロー|同期|구독|팔로우|동기화|\b(?:github|please|follow|subscribe|track|watch|sync|fetch|and|repository|repo)\b|[\s:：，,。；;.])+$/iu
// A bare owner/name can also be a date or a source path. Full repository
// URLs stay unambiguous, including for same-named repositories.
function ambiguousShorthand(value: string): boolean {
  const name = value.replace(/\.$/, '')
  return /^\d{1,4}\/\d{1,4}(?:-\d{1,4})?$/.test(name) || endsInFile.test(name) || hasDatasetName(name) ||
    /\.(?:[cm]?[jt]sx?|py[wi]?|ipynb|r|rmd|jl|f(?:or|77|90|95|03|08|18)?|c(?:c|pp|xx)?|h(?:pp)?|go|rs|java|sh|ps1|md|txt|rst|jsonl?|ya?ml|toml|ini|sql|xml|html?|css|parquet|zarr)$/i.test(name)
}

const tableQuestion = /分析|盘点|盤點|概览|概覽|字段|欄位|列名|缺[测測失]|[统統][计計]|[数數][值據据]|比[较較]|[对對]比|均[值方]|平均|[误誤]差|偏差|差值|相[关關]|[范範][围圍]|欠損|相関|比較|비교|결측|평균|오차|\b(?:columns?|fields?|assess|summari[sz]e|analy[sz]e|overview|missing|statistics?|mean|range|compar\w*|bias|mae|rmse|correlat\w*)\b/iu

const tableMetric = /缺[测測失]|均[值方]|平均|[误誤]差|偏差|[两兩这這哪各几幾]列|这[张份个]表|這[張份個]表|[栏欄]位|行[数數]|列名|[该該此]表|欠損|결측|평균|오차|\b(?:columns?|rows?|missing|mean|bias|mae|rmse|pearson|this table|the table)\b/iu
const editFile = /修改|重命名|[编編][辑輯]|翻[译譯]|翻訳|번역|\b(?:translate|modify|edit|rename|refactor)\b/iu
const repairTask = /修[复復]|重构|调试|\b(?:fix|debug)\b/iu
const measuredAmount = /\d\s*(?:mm\b|毫米|ミリメートル|밀리미터)/iu
const normalized = (value: string) => value.normalize('NFKC').trim().toLowerCase()

export function isColumnPair(text: string, names: string[]) {
  const fields = normalized(text).split(/\s+(?:minus|[-−]|[减減]去?)\s+|[\s,、]+/u)
  if (fields.length !== 2 || fields[0] === fields[1]) return false
  const known = new Set(names.map(normalized))
  return fields.every(field => known.has(field))
}

// An unqualified "error" could be about code. Require the forecast roles
// and an explicit calculation before allowing a directory row read.
function forecastErrors(text: string) {
  return /\b(?:compare|compute|calculate|assess|show)\b/iu.test(text) && /\berrors?\b/iu.test(text) &&
    /\b(?:baseline|control)\b/iu.test(text) && /\b(?:candidate|estimate)\b/iu.test(text) &&
    /\b(?:obs|observations?|observed|reference|ground truth|against)\b/iu.test(text)
}

function tableContinuation(text: string, columns: string[][] = []) {
  if (ordinaryTask.test(text) || editFile.test(text)) return false
  // “Mean” can be the verb in a definition question, not a statistic.
  if (/^what (?:does|do) .+ mean\s*[?？.]?$/iu.test(text)) return false
  if (measuredAmount.test(text) && /[<>≤≥]|[大小高低][于於]|\b(?:below|above|less than|greater than)\b/iu.test(text)) return true
  if (/^(?:[请請]|please\s+)?(?:(?:本[机機地])?(?:[复復]算|重算|[试試]算)|local trial|再計算|재계산)[。.!]?$/iu.test(text) ||
      /^(?:排除|剔除|去掉|忽略|exclude|omit|ignore)\s*[+−-]?\d/iu.test(text)) return true
  const fields = text.replace(/^(?:[请請])?(?:本[机機地])?(?:[复復]算|重算)\s*[:：]?\s*/u, '')
  if (columns.some(names => isColumnPair(fields, names)) || tableMetric.test(text) || forecastErrors(text)) return true
  if (/^(?:请|請|帮我|幫我|please\s+)?(?:比较|比較|对比|對比|compare\b|contrast\b).{0,65}?(?:[月年](?:平均|均)|\b(?:monthly|yearly|annual) (?:averages?|means?)\b)/iu.test(fields)) return true
  if (!tableQuestion.test(text)) return false
  const words = new Set(normalized(text).split(/[^\p{L}\p{N}._-]+/u))
  return columns.some(names => names.some(name => words.has(normalized(name))))
}

// Preserve explicit threshold trials, including incomplete declarations.
// Ordinary descriptions and paired error metrics need no decision threshold.
export function requestsTrial(question: string) {
  if (!question || question.length > 1024) return false
  if (/MAE\s*(?:降低量|改善幅|감소량|reduction)|\d+[-\s]*(?:小时|小時|時間|시간|h(?:ours?)?)\s*(?:累计|累積|積算|누적|降雨|降水|rainfall)/iu.test(question)) return true
  if (/[误誤]差|偏差|差值|相关系数|相關係數|\b(?:bias|mae|mse|rmse|correlation|errors?)\b/iu.test(question)) return false
  if (/[阈閾]值|[门門]檻|门槛|しきい値|임계값|\b(?:threshold|cutoff)\b/iu.test(question)) return true
  if (!measuredAmount.test(question)) return false
  const amounts = question.matchAll(/\d+(?:\.\d+)?\s*(?:mm\b|毫米|ミリメートル|밀리미터)/giu)
  return Array.from(amounts).some(m => {
    const before = question.slice(0, m.index).trim()
    const after = question.slice(m.index! + m[0].length).trim()
    return (!before && !after) || rainBoundary(before, after)
  })
}

export function rainBoundary(before: string, after: string) {
  const operator = /(?:≥|>=|按|以|达到|達到|至少|不少于|不低于|大于等于|at least)$/iu
  const label = /(?:阈值|閾值|门槛|門檻|界线|界線|threshold|cutoff|下限|しきい値|임계값)\s*(?:设为|为|為|是|of|is|[:：=])?$/iu
  const suffix = /^(?:为界|為界|(?:作为|作為|的)?(?:门槛|門檻|阈值|閾值)|以上|이상|threshold|or more)/iu
  return operator.test(before) || label.test(before) || suffix.test(after)
}

const absolute = /^(?:[a-z]:[\\/]|\/(?!\/))/i
const pathMarker = /(?<![\w/\\])[a-z]:[\\/]|(?<![\w:/\\])(?:[~.][\\/]|\.{2}[\\/]|\/(?!\/))|\\\\|file:\/\//i
// Only mask measurement separators for detection. Parse real locations and
// forward scientific questions from their original, unmodified strings.
const hasPathMarker = (text: string) => pathMarker.test(text) && pathMarker.test(withoutMeasurementSlash(text))
const endsInFile = /\.(?:pdf|csv|tsv)$/i
const fileMention = /\.(?:pdf|csv|tsv)\b/i
const datasetFile = new RegExp(String.raw`[^\s"'“”/\\:<>.]${datasetExtension}(?![\w-]|\.\w)`, 'iu')
function singleDataLocation(extension: string) {
  return new RegExp(
    String.raw`@?["“‘'\x60]([^"“”‘’'\x60\r\n]+?${extension})["”’'\x60]` +
    String.raw`|@?((?:(?<![\w/\\])[a-z]:[\\/]|(?<![\w:/\\])(?:\.[\\/]|\/(?!\/)))[^"'“”‘’<>|:\r\n]*?${extension}` +
    String.raw`|(?<![\w:/\\])[\w.-]+(?:[\\/][\w.-]+)*${extension})(?=$|[.,;，。；、）)\]\s]|[\u3400-\u9fff])`, 'iu',
  )
}
const datasetLocation = singleDataLocation(datasetExtension)
const tableLocation = singleDataLocation(String.raw`\.[ct]sv`)
const inspectData = /[变變]量|[维維]度|坐[标標]|[时時][间間][轴軸]|元[数數][据據]|\b(?:variables?|dimensions?|coordinates?|timestamps?|metadata|inventory|inspect)\b/iu
// “分别计算” requests separate calculations. “别计算” denies them.
const declineData = /(?:(?<!分)[别別]|不准|不必|不|不要|禁止|请勿)\s*(?:[读讀]取?|分析|[计計]算|[处處]理)|\b(?:do not|don['’]t|never)\s+(?:analyse|process|calculate)\b/iu
const withoutWebLinks = (text: string) => text.replace(/(?:https?:\/\/|(?<![\w./\\-])(?:www\.|github\.com\/))[^\s，。；、]+/giu, ' ')

// Keep a positive, narrow request separate from general analysis. An
// additional instruction must not widen "headers only" to a full read.
const headerSubject = /(?:列名|字段名|[栏欄]位名)(?:[称稱])?|表[头頭]|\b(?:(?:column|field) names?|(?:column )?headers?)\b/iu
const forbidReading = /(?:(?<!分)[别別]|不准|不许|不必|不用|不需要|不|不要|禁止|请勿|勿)\s*(?:[读讀]取?|[阅閱][读讀]|打[开開])|\b(?:do not|don['’]t|never)\s+(?:read|open)\b/iu
function headerRequest(question: string) {
  if (!headerSubject.test(question)) return
  const plain = question.replace(/(?:不(?:要|用|需要)?|无需|無需|别|別|请勿|禁止)\s*(?:[计計]算|[统統][计計])|\b(?:(?:do not|don['’]t|never)\s+(?:compute|calculate)|no calculations?)\b/giu, ' ')
  const subject = headerSubject.exec(plain)!
  const before = trimLabel(plain.slice(0, subject.index)).replace(/\s+/g, ' ')
  const after = trimLabel(plain.slice(subject.index + subject[0].length))
  // "Only" must qualify the header, not a filter or unrelated metric.
  const chinese = /[请請]?(?:[帮幫]我)?(?:[只仅僅](?:想|需|要|需要)?)? ?(?:查?看|列出|[显顯]示|[读讀]取?)? ?的?$/u
  const english = /\b(?:please\b ?)?(?:(?:only|just)\b ?)?(?:(?:list|show|read|display)\b ?)?(?:(?:only|just)\b ?)?(?:the)?$/i
  const prefix = chinese.exec(before)?.[0] || english.exec(before)?.[0] || ''
  if (plain === question && !/[只仅僅]|\b(?:only|just)\b/iu.test(prefix) && !/^(?:即可|就好|就行|only\b)/iu.test(after)) return
  return prefix === before && /^(?:即可|就好|就行|only)?[?？.!！]?$/iu.test(after)
    ? 'header' : 'conflict'
}

// A data attachment without a native path must never be uploaded as chat
// context. Resolve only a single path supplied by this turn, before reuse.
function localDataRequest(text: string, commands: string, attachments: ComposerSource[], workDir: string, enabled: boolean, table: boolean): ResearchRoute | undefined {
  const attached = attachments.some(file => hasDatasetName(file.path ?? '') || hasDatasetName(file.name ?? ''))
  const local = withoutWebLinks(commands)
  const binary = attached || datasetFile.test(local)
  if (!binary && !table) return !attachments.length && headerRequest(commands) === 'header' ? problem() : undefined
  if (isCommand(commands, table) || codingTask.test(commands)) return attached ? problem() : undefined
  if (table && headerSubject.test(text)) {
    if (text.length > 32768) return problem()
    const match = attachments.length ? null : tableLocation.exec(text)
    const question = match ? trimLabel(text.slice(0, match.index) + ' ' + text.slice(match.index + match[0].length)) : text
    // A broader "do not send ... to a model" directive can contain a
    // separate denial of file access. Check it before stripping directives.
    if (forbidReading.test(question)) return problem()
    const header = headerRequest(withoutLocalDirectives(question))
    if (header) {
      const file = match?.[1] ?? match?.[2] ?? attachments[0]?.path
      if (header === 'conflict' || binary || question.length > 1024 || !file || attachments.length > 1 ||
          (attachments.length && (!absolute.test(file) || attachments[0]?.isDirectory || attachments[0]?.data))) return problem()
      const tableHeader = location(file, workDir)
      if (!tableHeader || !/\.[ct]sv$/i.test(tableHeader)) return problem()
      return {
        type: 'local', tableHeader, question, innovate: enabled, localOnly: true, sync: false, confirmFollow: false,
        reuse: false, samples: [], papers: [], folders: [], materials: [], repositories: [],
      }
    }
  }
  if (negative.test(commands) || declineData.test(commands)) return problem()
  if (!binary) return
  if (editFile.test(commands) || buildFailure.test(commands) || repairTask.test(commands)) {
    return attached ? problem() : undefined
  }
  if (commands.length > 32768 || table || attachments.length > 1 || chatOnly.test(commands) ||
      /(?:https?|file):\/\/|[~\u0000]|\x60{3}|\bdoi\s*:|\bgithub\b|10\.\d{4,9}\//iu.test(text) ||
      /(?:^|[\\/])\.\.[\\/]/u.test(text) || /\\\\/.test(text)) return problem()

  let question = commands.trim()
  let file = attachments[0]?.path
  if (attachments.length) {
    if (!file || !hasDatasetName(file) || attachments[0]?.isDirectory || attachments[0]?.data) return problem()
  } else {
    const match = datasetLocation.exec(commands)
    if (!match) return problem()
    file = match[1] ?? match[2]
    question = trimLabel(commands.slice(0, match.index) + ' ' + commands.slice(match.index + match[0].length))
  }
  const dataset = file && location(file, workDir)
  if (!dataset || !hasDatasetName(dataset) || question.length > 1024 || fileMention.test(question) ||
      hasPathMarker(question) || datasetFile.test(question) || /["“”‘’\x60]/u.test(question) ||
      trialAction.test(question) || studyIntent.test(question)) return problem()
  if (question && !inspectData.test(question) && !readPrefix.test(question) &&
      !/盘点|盤點|字段|欄位|[时時][间間][范範][围圍]|数据文件|資料檔案|メタデータ|次元|変数|메타데이터|변수|차원|\b(?:fields?|time range|data file)\b/iu.test(question)) return problem()
  return {
    type: 'local', dataset, question, innovate: enabled, localOnly: true, sync: false, confirmFollow: false,
    reuse: false, samples: [], papers: [], folders: [], materials: [], repositories: [],
  }
}
const problem = (key: TranslationKey = 'research.assistant.pathError'): ResearchRoute => ({ type: 'error', key })

function trimLabel(value: string) {
  return value.trim().replace(/^[，,。；;：:]+|[，,。；;：:]+$/gu, '').trim()
}


// Prompt optimization sends the draft verbatim to a separate endpoint. It
// must not get a local path, pasted evidence, or an offline-only request.
export function hasResearchSource(text: string, reuse = false) {
  return fileMention.test(text) || hasPathMarker(text) || datasetFile.test(withoutWebLinks(text)) || dataFolderLabel.test(text) ||
    /^\[[^\r\n\]]{1,120}\]\r?\n/m.test(text) || withoutLocalDirectives(text) !== text || headerRequest(text) === 'header' ||
    /\bgithub\.com\/|\bgithub\s+[\w-]+\/[\w.-]+/i.test(text) || (reuse && !!followUpScope(text))
}

// Only a complete description of where the papers are is a label. An
// instruction to move files or a question about a directory stays in chat.
const paperLocation = /^(?:我的|[这這](?:些|[几幾]?[篇份]))?(?:文[献獻]|[论論]文|文章|附件|PDF|[资資]料)\s*(?:都|就|全都|也)?(?:存放|放|保存|存)?在了?(?:[这這](?:里|裡|[个個](?:文件夹|資料夾|目[录錄])))?$/iu
const englishLocation = /^(?:(?:my|the|these)\s+)?(?:papers?|pdfs?|articles?)\s+(?:is|are)\s+(?:(?:stored|located|saved)\s+)?(?:in|at|under)(?:\s+(?:this|the)\s+(?:folder|directory))?$/i
const libraryOnly = /^(?:请|請)?(?:帮我|幫我)?(?:入[库庫]|(?:存入|加入|添加到?)文[献獻][库庫])$/u

function isPaperLabel(value: string) {
  const label = trimLabel(withoutLocalDirectives(value).replace(/\s+/g, ' ').trim().replace(importPrefix, ''))
  const caption = label.replace(/\s*(?:也|并|和|以及|及|、|\band)$/i, '')
  return paperLabel.test(caption) || paperLocation.test(caption) || englishLocation.test(caption) || libraryOnly.test(caption)
}

const paperSubject = /[论論]文|文[献獻]|文章|[这這那两兩几幾\d]篇|\b(?:papers?|pdfs?|articles?|studies|publications?)\b/iu
const repositorySubject = /[仓倉][库庫]|提交记录|发布记录|\b(?:github|repos?|repositor(?:y|ies)|commits?|pull requests?|releases?)\b/iu
const materialSubject = /[资資]料|材料|原文|附件|\b(?:materials?|sources?|documents?)\b/iu
const selectedSubject = /刚才|刚刚|之前|前面|上面|上述|已[读讀选選]|已导入|[这這那](?:[一两兩几幾\d]+)?(?:篇|份|批|[个個]|些|[仓倉][库庫])|\b(?:this|these|those|that|both|previous|earlier|selected|imported)\b/iu
export const paperSearch = /[检檢]索|搜[索尋]|查找|追溯|查(?:本[机機地])?\s*文[献獻]|\b(?:search|find|look up|trace)\b/iu
const readingAction = /[阅閱研解通]读|总结|概括|归纳|梳理|汇总|摘录|分析|调研|[对對]比|比[较較]|\b(?:read|summari[sz]e|review|analy[sz]e|compare|contrast)\b/iu
const readingTopic = /方法|数据|证据|摘要|结果|结论|发现|讲了|主要内容|异同|不同|区别|差异|更新|变更|变化|发布|\b(?:methods?|data|evidence|results?|conclusions?|findings?|say|about|differ\w*|updates?|changes?|changed|releases?)\b/iu
const howToRead = /(?:怎么|如何)(?:使用|通过)?(?:阅读|读取|总结|分析|对比|比较|更新|拉取|同步)|\bhow (?:to|can i|do i) (?:read|summari[sz]e|analy[sz]e|compare|update|pull|sync)\b/iu
const buildFailure = /(?:构建|编译|安装|运行)(?:报错|失败)|\b(?:build|compiler?|install|runtime) (?:failures?|errors?|failed)\b/iu

// A selected file can be the subject of a study even when the user never
// names a column, statistic or threshold. Do not require a domain keyword.
const studyIntent = /假[设設]|[证證][据據]|反[证證]|[复復][核驗验]|[验驗][证證]|[检檢][验驗]|研究|科[研學学]|替代解[释釋]|交付|[报報]告|\b(?:hypothes[ie]s|counterevidence|falsif\w*|research|study|replicate|reproduce|verify|validate|alternative explanations?|deliverables?|report)\b/iu
// A directory in a quoted file argument can be named "research" or "study".
// Ignore only its directory for this intent check. Keep the original for all
// source, privacy and local-only checks, including any ambiguous second path.
function studyInstruction(text: string, attachments: ComposerSource[]) {
  if (!studyIntent.test(text)) return false
  if (attachments.length || fileMention.test(text) || datasetFile.test(text)) return true
  const instructions = text.replace(/(["'\x60])((?:[a-z]:[\\/]|\/(?!\/))[^"'\x60\r\n]+)\1/giu,
    (raw, quote: string, path: string) => {
      if (!/\.[a-z][a-z0-9]{0,7}$/i.test(path) || !location(path, '')) return raw
      return quote + path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1) + quote
    })
  return hasPathMarker(instructions) || studyIntent.test(instructions)
}

const tableSubject = /(?:[数數][据據]|[观觀][测測]|[结結]果|[记記][录錄]|[样樣]本|表格|表中|附件|[资資]料)|\b(?:tables?|data(?:sets?)?|observations?|samples?|measurements?|values?|results?|files?)\b/iu
const studyCommand = /^(?:[请請]|[帮幫]我|[继繼][续續]|[接然]后|先|再|please\s+)*(?:(?:提出|生成|[检檢][验驗]|[验驗][证證]|[证證][伪偽])(?:一个|[几幾]个|可[检檢][验驗]的?)?假[设設]|[复復][核驗验](?:一下)?(?:[结結]果)?(?:$|[，。,.！!])|(?:formulate|propose|test|verify|falsify)\s+(?:(?:a|the|testable)\s+)*hypothes[ie]s\b)/iu

// A reference must point at the observations themselves. A paper alone
// or a general question about measurement methods does not select a table.
const observation = /[观觀][测測](?![仪儀]器|方法|技[术術]|[设設][备備])|[实實][测測]|[测測]量值|表格|表[里裡中]|[数數][据據]集|観測値|관측값|\b(?:observations?|measurements?|readings?|datasets?|tables?)\b(?!\s+(?:methods?|instruments?|equipment|techniques?)\b)/iu
const dataValues = /[数數][据據](?![结結][构構]|[库庫]|[类類]型)|\bdata\b(?!\s+(?:structures?|types?|bases?)\b)/iu
const questionCue = /[?？]|[为為]何|[为為]什[么麼]|怎[么麼]|如何|是否|能否|解[释釋]|原因|成因|[异異]常|[规規]律|差[异異]|\b(?:why|how|explain|whether|account for|disagree|patterns?|anomal\w*)\b/iu
function jointObservationQuestion(text: string) {
  return (paperSubject.test(text) || /\bliterature\b/iu.test(text)) && observation.test(text) && questionCue.test(text)
}

function observationReference(text: string) {
  if (!observation.test(text) && !dataValues.test(text)) return false
  return /(?:[刚剛]才|[刚剛]{2}|上述|上面|之前|已[选選]中?|[这這那](?:批|次|份|些|[组組]|[张張]))的?\s*(?:[观觀][测測]|[实實][测測]|[测測]量值|[数數][据據]|表格|表[里裡中])/u.test(text) ||
    /\b(?:(?:these|those|this|that|selected|previous|earlier|above)\s+(?:observations?|measurements?|readings?|data(?:sets?)?|tables?)|(?:observations?|measurements?|readings?|data(?:sets?)?|tables?)\s+above)\b/iu.test(text)
}

// With both kinds of source, bare paths select a local inventory. A task
// must also identify table work. A generic reading request is ambiguous.
function jointTableQuestion(text: string) {
  const question = trimLabel(withoutLocalDirectives(text))
  if (!question) return true
  if (headerSubject.test(question) || forbidReading.test(text) || declineData.test(question) ||
      editFile.test(question) || codingTask.test(question) || requestsTrial(question) ||
      /[脚腳]本|代[码碼]|程[序式]|\b(?:scripts?|python\d*|powershell|github)\b|\b(?:doi|arxiv)\s*[:：]/iu.test(question)) return false
  const subject = question.replace(readPrefix, '')
  return tableQuestion.test(subject) || tableMetric.test(question) || requestsQuality(question) ||
    requestsTimeChange(question) || jointObservationQuestion(question) ||
    ((subject !== question || studyIntent.test(question)) && tableSubject.test(subject))
}

// A delivery clause changes presentation, never the sample or permission to
// read a directory. Only a standalone request can repeat a previous analysis.
const reportSuffix = /(?:^|[，,。；;、\n]\s*|[并並]|(?:\b(?:then|and)\s+))(?:(?:[请請]|[帮幫]我)?(?:交付|生成|整理|[给給]我|[导匯]出|[输輸]出)?(?:一份)?(?:\s*markdown\s*)?(?:研究|科研|分析)?[报報]告|(?:please\s+)?(?:(?:deliver|generate|write|prepare|export)\s+)?(?:(?:a|the)\s+)?(?:markdown\s+)?(?:research\s+)?report|(?:研究)?レポート(?:を作成)?|(?:연구\s*)?보고서(?:\s*작성)?)[。.!！]?$/iu

export function tableReportRequest(question: string) {
  if (!question || question.length > 1024) return
  const text = trimLabel(withoutLocalDirectives(question))
  const report = reportSuffix.exec(text)
  if (report) return { follow: report.index === 0, analysis: trimLabel(text.slice(0, report.index)) }
}

// A term in a caption (e.g. an experimental group) isn't an instruction
// to start a study. Require an additional requested task or comparison.
const figureStudyTask = /提出|生成|[设設][计計]|制定|[给給][出我]|[寻尋]找|[构構]建|推[导導]|[检檢][验驗]|[验驗][证證]|[评評]估|交付|撰[写寫]|\b(?:propose|generate|formulate|design|devise|develop|test|verify|validate|evaluate|assess|find|provide|write|prepare|deliver)\b/iu
const figureStudyGoal = /假[设設]|替代解[释釋]|反[证證例]|[实實][验驗](?![组組])|[统統][计計][检檢][验驗]|[检檢][验驗](?:方案|[设設][计計])|[机機]制|\b(?:hypothes[ie]s|counterevidence|alternative explanations?|experiments?|counterexamples?|mechanisms?|statistical tests?)\b/iu
const studyDelivery = /(?:交付|撰[写寫]|生成|整理|[输輸]出|[给給]我).{0,16}[报報]告|\b(?:deliver|generate|write|prepare|produce)\b.{0,48}\breport\b/iu

export function requestsFigureStudy(question: string, repository: boolean, excerpts: boolean) {
  const text = withoutLocalDirectives(question).normalize('NFKC')
  return text.split(/[，,。；;!?！？\n]/u).some(part => {
    const clause = part.trim()
    if (!clause || /不要|不必|不用|不需|[无無]需|禁止|勿|(?:^|[请請]|也|但)[别別]|\b(?:do not|don['’]t|never|skip|without|no need)\b/iu.test(clause)) return false
    if (repository && repositorySubject.test(clause) || excerpts && materialSubject.test(clause)) return true
    if (/[头頭][脑腦][风風]暴|[复復][现現]|[证證][伪偽]|\b(?:brainstorm|replicate|reproduce|falsify)\b/iu.test(clause)) return true
    if (reportSuffix.test(clause) || studyDelivery.test(clause)) return true
    const action = figureStudyTask.exec(clause)
    return !!action && figureStudyGoal.test(clause.slice(action.index + action[0].length))
  })
}

function tableStudyContinuation(text: string) {
  if (paperOnlySubject(text) || repositorySubject.test(text) || codingTask.test(text) || chatOnly.test(text)) return false
  if (studyCommand.test(text) || openTableStudy(text)) return true
  return tableSubject.test(text) && (selectedSubject.test(text) || /\babove\b/iu.test(text)) &&
    (studyIntent.test(text) || /\b(?:test|review|assess|evaluate)\b/iu.test(text))
}

// The question has already had literal locations removed. A bare "compare"
// therefore applies to the supplied sources, not to a previous selection.
export function sourceReadingScope(value: string, supplied?: 'papers' | 'github'): 'papers' | 'github' | 'both' | undefined {
  const question = trimLabel(withoutLocalDirectives(value))
  if (!question || isCommand(question) || ordinaryTask.test(question) || codingTask.test(question) ||
      chatOnly.test(question) || negative.test(question) || howToRead.test(question)) return
  const papers = paperSubject.test(question)
  const github = repositorySubject.test(question)
  if (github && buildFailure.test(question)) return
  const subject = papers || github || materialSubject.test(question)
  if (!github && paperSearch.test(question) && (subject || supplied === 'papers')) return 'papers'
  const compare = /^(?:请|帮我|请帮我|please\s+)?(?:对比|比较|compare\b|contrast\b)\s*(?:和|与|and|vs\.?)?/iu
  const remainder = question.replace(compare, '')
  const comparing = remainder !== question && (!remainder || readingTopic.test(remainder))
  const ask = /什么|哪些|如何|有何|哪里|[?？]|\b(?:what|which|how|where)\b/iu
  if (!readPrefix.test(question) && !comparing && !studyIntent.test(question) &&
      !(subject && (readingAction.test(question) || (ask.test(question) && readingTopic.test(question))))) {
    if (!supplied || subject || !ask.test(question) || buildFailure.test(question)) return
    const activity = /更新|[变變][更化动動]|改了|[发發]布|\b(?:updates?|changes?|changed|releases?|new)\b/iu
    return (supplied === 'github' ? activity : readingTopic).test(question) ? supplied : undefined
  }
  return papers === github ? 'both' : papers ? 'papers' : 'github'
}

export function requestsSourceReading(question: string) {
  return sourceReadingScope(question) !== undefined
}

function followUpScope(text: string) {
  if (withoutLocalDirectives(text) !== text && paperSearch.test(text) && sourceReadingScope(text, 'papers') === 'papers') return 'papers'
  if (selectedSubject.test(text) && (paperSubject.test(text) || repositorySubject.test(text) || materialSubject.test(text))) {
    return sourceReadingScope(text)
  }
}

// A standalone source exclusion narrows discovery. Never strip it from the
// submitted question or interpret a longer refusal as permission to search.
function singleSourceQuestion(text: string) {
  if (hasResearchSource(text) || selectedSubject.test(text) || folderCommand(text) || folderAction.test(text) ||
      /(?:arxiv|doi)\s*[:：]|私有|私人|内部|內部|本地|附件|\b(?:private|internal|local|attachments?)\b/iu.test(text)) return false
  const topics = researchTopics(text)
  if (topics.status !== 'ready' || !!topics.paper === !!topics.repository) return false
  const rest = withoutResearchSourceScope(text)
  if (negative.test(rest) || folderDenial.test(rest)) return false
  return text.split(/[，。；,.;!?！？\n]/u).every(clause =>
    !negative.test(clause) || /^(?:[请請]|please)?$/iu.test(withoutResearchSourceScope(clause).trim()))
}

// A topical follow-up still belongs to the active selection. Leaving a
// public repository requires both a separate question and a public search.
function newPublicTopic(text: string) {
  const input = text.normalize('NFKC')
  const fresh = /^(?:[请請]?\s*(?:另起|另[开開]|[换換]|新[开開])(?:一?[个個])?新?(?:[课課][题題]|[话話][题題]|研究方向)|(?:please )?(?:(?:start|switch to) (?:a )?)?new (?:research )?(?:topic|question|project))(?=[ ,，。；;.!！:：\n])/iu
  const search = /(?:^|[,，。；;.!！:：\n])\s*(?:[请請]?(?:只|[仅僅])?(?:查找?|找|[检檢]索|搜[索尋]?)\s*公[开開]|(?:please )?(?:only )?(?:find|search(?: for)?|look up) public\b)/iu
  const continuing = /上次|上[轮輪]|原有|已有|接着|接著|[继繼][续續]|\b(?:continue|resume|prior|existing|last (?:turn|topic))\b/iu
  return fresh.test(input) && search.test(input) && !continuing.test(input) && singleSourceQuestion(input)
}

function relativeFile(line: string) {
  if (!endsInFile.test(line) || ordinaryTask.test(line)) return
  const remainder = line.replace(readPrefix, '')
  if (remainder !== line && /^[\s:：]/u.test(remainder)) {
    const argument = remainder.replace(/^[\s:：]+@?/u, '')
    return /\.pdf$/i.test(argument) && !/[\s:：?*"<>|]/u.test(argument) ? argument : undefined
  }
  const label = /^([^:：]+)[:：]\s*(.+)$/.exec(line)
  const value = (label && isPaperLabel(label[1]!) ? label[2]! : line.replace(importPrefix, '')).replace(/^@/, '')
  if (/[:：?*"<>|]|^(?:请|帮我|麻烦|阅读|分析|总结|对比|比较|read\b|explain\b|summari[sz]e\b)/iu.test(value)) return
  return value
}

// Accept literal locations in the user's submission only. Nothing in retrieved
// papers, tool output, model messages or earlier chat turns is parsed here.
function location(value: string, workDir: string) {
  if (!value || value.length > 32768 || /[\u0000-\u001f\u007f]|^[\\/]{2}|^~[\\/]|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(value)) return
  const path = absolute.test(value) ? value
    : absolute.test(workDir) ? workDir.replace(/[\\/]+$/, '') + '/' + value.replace(/^\.[\\/]/, '') : ''
  if (!path || /[:*?"<>|]|(?:^|[\\/])\.(?:[\\/]|$)/.test(path.replace(/^[a-z]:/i, ''))) return
  return /^[a-z]:/i.test(path) ? path.replace(/\//g, '\\') : path
}

const folderList = /(?:^|[\s,，；。]|(?<=[)）]))(?:[中内內里裡下]\s*)?(?:[请請]|麻[烦煩])?(?:[帮幫]我)?(?:只|[仅僅])?(?:列出|列[举舉]|[罗羅]列)|(?:^|[\s,;])list\b/iu
const folderLookup = /(?:^|[\s,，；。]|(?<=[)）]))(?:[中内內里裡下]\s*)?(?:[请請]|麻[烦煩])?(?:[帮幫]我)?(?:自行|自己|自[动動]|主[动動])?(?:[查尋寻]?找[出到]?|搜[索尋]?|[检檢]索|[筛篩][选選])/u

// Match both "find <path> 中的资料" and "在 <path> 里面查找资料".
// Require a lookup on the other side of the path or the qualifier: a
// directory label alone must preserve names containing these same words.
function resourceClause(prefix: string, leaf: string) {
  const lookup = folderLookup.test(prefix) || folderList.test(prefix)
  const inside = /(?:[在从從]|目[录錄]|文件[夹夾]|資料夾)\s*[(（]?\s*$/u.test(prefix)
  if (lookup || inside) {
    let joined: number | undefined
    for (const marker of leaf.matchAll(/(?:(?<=\s)(?:目[录錄]|文件[夹夾]|資料夾))?(?:[中内內]|[里裡下]面?)/gu)) {
      if (marker.index <= 1 || leaf.length - marker.index > 1024) continue
      const rest = leaf.slice(marker.index + marker[0].length)
      // A space after a name like 华中 belongs to the existing verb split.
      if (!(lookup && /^(?:的|[与與和]|[关關][于於])/u.test(rest)) &&
          !(inside && /^\S/u.test(rest) && (folderLookup.exec(rest)?.index === 0 || folderList.exec(rest)?.index === 0))) continue
      if (!resourceCue.test(rest) && !otherAssets.test(rest) && !paperSubject.test(rest) &&
          !observation.test(rest) && !dataValues.test(rest)) continue
      // A separate qualifier takes precedence over one embedded in a name.
      if (/[\s)）]/u.test(leaf[marker.index - 1]!)) return marker.index
      joined ??= marker.index
    }
    if (joined !== undefined) return joined
  }
  const english = /\bsearch\s*[(（]?\s*$/iu.test(prefix) ? /\s+for\s+/iu
    : /\b(?:in|within|under|inside)\s*[(（]?\s*$/iu.test(prefix) ? /\s+(?:please\s+)?(?:find|search|locate|look for|list)\s+/iu
      : undefined
  const clause = english?.exec(leaf) ?? folderLookup.exec(leaf) ?? (inside ? folderList.exec(leaf) : null)
  if (clause) {
    const rest = leaf.slice(clause.index)
    if (resourceCue.test(rest) || otherAssets.test(rest) || paperSubject.test(rest)) return clause.index
  }
}

function folderLocation(line: string) {
  if (!hasPathMarker(line)) return
  const quoted = /@?["“‘'\x60]((?:[a-z]:[\\/]|\/(?!\/)|\.[\\/])[^"”’'\x60<>|:]+)["”’'\x60]/i.exec(line)
  if (quoted) return quoted
  // Never accept the tail of ../, ~/ or a second location as a new root.
  const match = /@?((?:(?<![\w./\\~])[a-z]:[\\/]|(?<![\w.:/\\~])(?:\/(?!\/)|\.[\\/]))[^"”’'\x60<>|:，。；;]+)(?=$|[，。；])/i.exec(line)
  if (!match) return
  const value = match[1]!
  // Spaces are valid in directory names. Split only a resource request in
  // the final segment, outside parenthesized parts of the name. Preserve
  // offsets into the original so the entire task still gets checked.
  const leaf = Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\'))
  const masked = value.slice(leaf).replace(/\([^()]*\)|（[^（）]*）/gu, part => '_'.repeat(part.length - 1) + part.slice(-1))
  const clause = resourceClause(line.slice(0, match.index), masked)
  const length = clause === undefined ? value.length : leaf + clause
  const path = value.slice(0, length).trimEnd()
  const left = line[match.index - 1]
  const wrapped = (left === '(' && path.endsWith(')')) || (left === '（' && path.endsWith('）'))
  if (!wrapped && length === value.length) return match
  const index = wrapped ? match.index - 1 : match.index
  const end = match.index + match[0].length - value.length + length
  return { index, 0: line.slice(index, end), 1: wrapped ? path.slice(0, -1) : path }
}

const dataFolderLabel = /^(?:我的|[这這]些)?(?:[观觀][测測]|[实實][验驗])?(?:[数數][据據](?:集)?|表格|[样樣]本)[ \t]*(?:所在)?(?:目[录錄]|文件夹|資料夾)(?:位于|位於|在|是|为|為)?|^(?:(?:my|the)[ \t]+)?(?:data(?:set)?|observations?|measurements?|tables?)[ \t]+(?:folder|directory)\b(?:[ \t]+(?:is|at)\b)?/imu
const dataPlacement = /^(?:(?:我的|[这這]些)?(?:[观觀][测測]|[实實][验驗])?(?:[数數][据據](?:集)?|表格|[样樣]本)(?:都|就)?(?:存放|存|放)?在了?|(?:(?:my|the|these)[ \t]+)?(?:data(?:sets?)?|observations?|measurements?|tables?)[ \t]+(?:is|are)[ \t]+(?:(?:stored|located)[ \t]+)?(?:in|at|under)\b)(?=[ \t:：@“‘"'\x60./~\\]|[a-z]:)/imu
const folderAction = /同步|上[传傳]|[发發]送|分享|移[动動]|复制|新建|创建|写入|[运運]行|[执執]行|\b(?:sync|upload|share|send|move|copy|create|write|run|execute)\b/iu
const folderInventory = /[盘盤][点點]|目[录錄]|文件|清[单單]|字段|[栏欄]位|列[数數]|(?:多少|[几幾哪])列|[变變]量|[维維]度|坐[标標]|[时時][间間][轴軸]|元[数數][据據]|\b(?:inventory|directory|files?|fields?|how many columns|variables?|dimensions?|coordinates?|metadata|schema)\b/iu
const folderDenial = /不(?:要|用|必|准|许|需要|得)|勿|(?:^|[请請\s，,。；;])[别別]|禁止|无需|無需|\b(?:no|not|never|don['’]t|without)\b/iu
const onlyDirectory = /(?:只|[仅僅])[^，。；\n]{0,12}(?:目[录錄]|文件[夹夾]|資料夾)|\bonly\b[^,.;\n]{0,36}\b(?:directory|folder)\b/iu
const resourceCue = /[?？]|[资資]源|[资資]料|素材|[线線]索|[关關][联聯]|相[关關]|[查寻尋]找|搜[索尋]|[筛篩][选選]|\b(?:find|locate|look for|search|related|relevant|analysis|reports?)\b/iu
const otherAssets = /(?:已有|[现現]有|既有)(?:分析|[报報]告|[结結]果)|脚本|代[码碼]|程式|[说說]明文[档檔]|\b(?:resources?|scripts?|code|notes?|existing analyses)\b/iu

function discoveryTask(text: string) {
  return trimLabel(withoutLocalDirectives(text)
    .replace(/(?:不要|禁止|勿)(?:[运運]行|[执執]行)(?:任何)?(?:脚本|程序|代[码碼])|\b(?:do not|never|don['’]t) (?:run|execute) (?:any )?(?:code|scripts?)\b/giu, ' '))
}
const metricExplanation = /什[么麼]是|如何|怎[么麼样樣]|含[义義]|意[义義]|[定释釋][义義]|原理|公式|[计計]算方法|介[绍紹]|解[释釋]|撰[写寫]|[写寫](?:一[段篇]|个|個)|\b(?:explain|define|describe|definition|meaning|formula|how (?:to|do|does|can|is|are)|what (?:does|do) .+ mean)\b|^what is (?:an? |the )?[a-z]+[?？.]?$/iu

function ambiguousDirectory(path: string) {
  return /^(?:[a-z]:|\.)?[\\/]+$|[\s,，、](?:[a-z]:[\\/]|\/|\.{1,2}[\\/]|~[\\/])|[&$?？]/iu.test(path)
}

function folderCommand(text: string) {
  return isCommand(text, true) || codingTask.test(text) || editFile.test(text) || repairTask.test(text) ||
    chatOnly.test(text) || howToRead.test(text) || importPaper.test(text) || follow.test(text) ||
    (folderAction.test(tableReportRequest(text)?.analysis ?? text) && openTableStudy(text) !== 'verify')
}

// Listing a folder and reading its contents are separate intents. A reference
// to the current inventory never authorizes public discovery or a fresh scan.
const previousResources = /[刚剛][刚剛才]|[上前][面述一]|[这這那](?:些|批|[个個]目[录錄])|[找查搜][到出]的|[当當]前目[录錄]|\b(?:you found|found earlier|previous|above|these|those|listed|this folder|that folder)\b/iu
// Resolve a standalone object only against a live selection. A longer noun
// phrase such as “read those comments” has its own object.
const readSelection = /^(?:(?:[请請]|麻[烦煩])?(?:[帮幫]我)?(?:再|先|[继繼][续續])?[阅閱]?[读讀]取?(?:一下)?\s*(?:[刚剛][刚剛才]|上面|以上|前面)?(?:[这這那]些|它[们們])(?:文件)?|(?:please\s+)?read\s+(?:these|those|them))(?:\s*[。.!！?？])?$/iu
const codeResource = /脚本|腳本|代[码碼]|程式|\b(?:scripts?|code)\b/iu
const reportResource = /[报報]告|[笔筆][记記]|[说說]明|已有分析|\b(?:reports?|notes?|readme|documentation)\b/iu
// “说明上面的论文” asks for an explanation. Only a noun such as
// “说明文档” or “论文和说明” selects an additional text file.
const explainResource = /(?:^|[请請再先并並、，；。\s]|[帮幫]我)(?:[简簡]要|[详詳][细細])?[说說]明(?!文[档檔]|文件|[书書])(?=\s*\p{L})/u
const textOperation = /[阅閱研通解]?[读讀]取?|[核查][对對查]|[复復]核|提取|[摘引]录|找出?.{0,10}反[证證]|比[较較]|[对對]比|[归歸][纳納]|梳理|[总總][结結]|分析|[综綜]合|解[释釋]|[检檢][验驗]|核[实實]|如何[计計]算|\b(?:read|review|summari[zs]e|extract|interpret|explain|compare|verify|inspect|analyse|analyze|synthesi[sz]e)\b/iu
const namesOnly = /(?:只|仅|僅)(?:要|需)?(?:列|[盘盤][点點]|查[找询]?|[检檢]索|[筛篩][选選])|清[单單]|元[数數][据據]|文件名|[标標][题題]列表|\b(?:list only|names only|inventory only|metadata only|(?:only|just) list)\b/iu
const viewOnly = /(?:只|仅|僅)(?:要|需)?看/u
const viewContent = /看[^，。；\n]{0,64}(?:[原正全]文|[内內]容|片段|摘要|段落|[结結][论論]|方法|源代[码碼])/u
const resourceInventory = /哪些|哪[几幾]|多少|[几幾][篇份个個]|[标標][题題]|名称|名稱|列表|\b(?:which|what (?:papers?|files?|scripts?|reports?|notes?|resources?)|how many|names?|titles?)\b/iu
const limitedReading = /(?:只|[仅僅])(?:要|需|想)?(?:[阅閱]?[读讀]取?|看|列出)|\b(?:(?:only|just) (?:read|list)|(?:read|list) only)\b/iu
const excludeResource = /(?:不(?:要|用|必|需要)?|勿|(?<!分)[别別])再?(?:[阅閱]?[读讀]取?|查?看|[查找碰管]|打[开開]|包?含|包括|使用|[处處]理)|[排剔]除|去掉|除去|除外|[跳略][过過]|忽略|除(?:了)?(?=[^，。；;\n]{1,48}外)|\b(?:except(?: for)?|exclud(?:ed?|ing)|skip|ignore|without|apart from|rather than|all but|leav(?:e|ing) out|(?:do |does )?not|don['’]t|no)\b\s*(?:(?:read|reading|open|opening|include|including|use|using)\b)?/iu
const resourceType = /^(?:[论論]文|文[献獻]|文章|pdfs?|papers?|articles?|literature|脚本|腳本|源?代[码碼]|程式|scripts?|(?:source )?code|[报報]告|[笔筆][记記]|[说說]明文[档檔]|reports?|notes?|readme|documentation|[数數][据據]|[观觀][测測]|表格|data(?:sets?)?|observations?|tables?)$/iu
const stopReading = /^(?:[请請]?(?:全部?|都|全都)?(?:不要?|[别別]|禁止)[阅閱]?[读讀]取?(?:任何)?(?:文件|[资資]料|它[们們])?|(?:please )?(?:do not|don['’]t|never) read(?: (?:anything|any files?|them))?)[。.!！?？]?$/iu

function resourceExclusion(text: string) {
  const match = excludeResource.exec(text)
  if (!match) return
  const tail = text.slice(match.index + match[0].length).trim().replace(/[。.!！?？]+$/u, '')
  if (!tail && /^(?:除外|excluded)$/iu.test(match[0].trim())) {
    // For “read the materials, scripts excluded”, the restricted type
    // precedes the marker. Require its own clause to avoid guessing.
    const before = text.slice(0, match.index)
    const index = before.search(/[，,；;\n][^，,；;\n]{1,96}$/u)
    if (index >= 0) return { index, tail: before.slice(index + 1).trim() }
  }
  return { index: match.index, tail: tail.replace(/(?:以|之)?外$/u, '') }
}

export function refersToFolderResources(text: string) {
  const exclusion = resourceExclusion(text)
  const positive = trimLabel(text.slice(0, exclusion?.index))
  if (readSelection.test(positive) || stopReading.test(text)) return true
  // A bounded continuation can omit “those”. A new location or a public
  // search still has its own source and must not reuse the current folder.
  const bounded = (limitedReading.test(text) || !!exclusion && (!positive || textOperation.test(text) || folderList.test(text))) &&
    !hasPathMarker(text) && !repositorySubject.test(positive) && !/公[开開]|[线線]上|在[线線]|\b(?:public|online)\b/iu.test(positive)
  return (previousResources.test(text) || bounded) && (paperSubject.test(text) || materialSubject.test(text) ||
    codeResource.test(text) || reportResource.test(text.replace(explainResource, ' ')) || /[资資]源|目[录錄]|\b(?:resources?|folder)\b/iu.test(text))
}

export function folderSubjects(text: string) {
  const papers = paperSubject.test(text) || /\bliterature\b/i.test(text)
  const code = codeResource.test(text)
  const notes = reportResource.test(text.replace(explainResource, ' '))
  const data = /(?<!元)[数數][据據]|[观觀][测測]|表格|[样樣]本|\b(?:data(?:sets?)?|observations?|tables?|[ct]sv|netcdf)\b/iu.test(text)
  return { papers, code, notes, data }
}

// Resolve a negative clause before selecting kinds or ranking filenames.
// Only complete type names can narrow a selection. Unsupported exclusions
// (specific authors, individual files, time ranges) must never broaden it.
export function folderResourceScope(value: string) {
  const task = discoveryTask(value)
  const exclusion = resourceExclusion(task)
  const text = exclusion ? trimLabel(task.slice(0, exclusion.index).replace(/(?:但[是]?|[并並]且?|\bbut)\s*$/iu, '')) : task
  // “Of the papers and scripts, read only the papers” names both kinds
  // for context. Only the object of the limited action grants a read.
  const limit = limitedReading.exec(text)
  const target = limit ? text.slice(limit.index + limit[0].length).split(/[，,。；;\n]/u, 1)[0]! : text
  const kinds = folderSubjects(target)
  if (!exclusion) return { text, kinds, restricted: !!limit && (kinds.papers || kinds.code || kinds.notes) }
  const names = exclusion.tail.split(/\s*(?:、|和|及|[与與]|以及|或|\band\b|\bor\b)\s*/iu)
    .map(name => name.replace(/^the\s+/iu, ''))
  if (!text || !names.every(name => resourceType.test(name))) return
  const denied = folderSubjects(names.join(' '))
  if (!kinds.papers && !kinds.code && !kinds.notes && !kinds.data &&
      (readSelection.test(text) || materialSubject.test(text) || /[资資]源|\bresources?\b/iu.test(text))) {
    kinds.papers = kinds.code = kinds.notes = true
  }
  for (const key of ['papers', 'code', 'notes', 'data'] as const) if (denied[key]) kinds[key] = false
  if (!kinds.papers && !kinds.code && !kinds.notes) return
  return { text, kinds, restricted: true }
}

// A listing refers to the selected files. Leave actual header, field and
// dataset questions with the existing structural inventory.
export function folderListingScope(question: string) {
  const scope = folderResourceScope(question)
  if (!scope) return
  const { text, kinds } = scope
  if (!refersToFolderResources(question) || !(folderList.test(text) || namesOnly.test(text) ||
      viewOnly.test(text) || resourceInventory.test(text))) return
  if (!kinds.papers && !kinds.code && !kinds.notes &&
      (kinds.data || headerSubject.test(text) || inspectData.test(text) || tableMetric.test(text) || rowMetric.test(text))) return
  return kinds
}

// A request to investigate a subject can be imperative. Require a topic,
// not just a processing verb, an inventory instruction or an empty prompt.
function topicalInquiry(text: string) {
  const task = text.trim().replace(/^(?:[请請]|麻[烦煩])?(?:[帮幫]我)?(?:先|自行|自[动動])?/u, '')
  const prefix = /^(?:解[释釋]|分析|[调調]研|研究|判[断斷](?=.*(?:原因|成因))|(?:please\s+)?(?:explain|analy[sz]e|investigate|research|study|(?:determine|find|identify) the causes? of)\b)(?:一下)?/iu.exec(task)
  if (!prefix) return false
  return /[\p{L}\p{N}]/u.test(task.slice(prefix[0].length))
}

export function folderReadingScope(value: string, innovate = false) {
  const scope = folderResourceScope(value)
  if (!scope) return
  const { text } = scope
  if (!text || text.length > 1024 || namesOnly.test(text) || folderList.test(text) ||
      (limitedReading.test(text) && /[标標][题題]|名[称稱]|\b(?:titles?|names?)\b/iu.test(text)) ||
      (viewOnly.test(text) && !viewContent.test(text)) ||
      folderCommand(text) || folderDenial.test(text) || forbidReading.test(text) || negative.test(text) ||
      repositorySubject.test(text) || hasPathMarker(text) || fileMention.test(text) || withoutWebLinks(text) !== text) return
  // A search for an analysis is not an instruction to analyze the file.
  const action = text.replace(/(?:已有|现有|既有|历史|相關|相关)分析|分析(?:[报報]告|文件|[结結]果|[笔筆][记記])/gu, ' ')
  const { papers, code, notes, data } = scope.kinds
  const all = !papers && !code && !notes && !data && (readSelection.test(text) || materialSubject.test(text) || /[资資]源|\bresources?\b/iu.test(text))
  if ((textOperation.test(action) || explainResource.test(action) || viewContent.test(action)) && (all || papers || code || notes)) {
    return { papers: all || papers, code: all || code, notes: all || notes, implicit: false }
  }
  const asksWhy = /(?:[为為]什[么麼]|何因|为何|為何|如何解[释釋]|原因是什[么麼]|\b(?:why|what explains|how can we explain)\b)/iu
  if (innovate && !data && !code && !notes && !folderInventory.test(text) &&
      !folderList.test(text) && !ordinaryTask.test(text) && (asksWhy.test(text) || topicalInquiry(action))) {
    return { papers: true, code: false, notes: false, implicit: true }
  }
}

// Keep a joint folder request local, including proposals that mention PDFs.
// A paper question on its own still uses the explicitly selected library.
const mixedSubjects = /(?:[结結]合|[参參]考)?(?:[论論]文|文[献獻]|pdf)\s*(?:[和与與及、+]|以及)\s*(?:表格|[数數][据據])|(?:[结結]合|[参參]考)?(?:表格|[数數][据據])\s*(?:[和与與及、+]|以及)\s*(?:[论論]文|文[献獻]|pdf)|\b(?:(?:papers?|pdfs?) and (?:the )?(?:tables?|data)|(?:tables?|data) and (?:the )?(?:papers?|pdfs?))\b/iu
function paperOnlySubject(text: string) {
  return paperSubject.test(text) && !(studyIntent.test(text) && mixedSubjects.test(text))
}

// A generic request can name several research steps. Recognize them only
// when there is no unparsed variable, time range, filter or other instruction.
// "Testable" describes the proposal. It does not request a test on the data.
export function openTableStudy(value: string): 'propose' | 'verify' | undefined {
  if (!value || value.length > 1024) return
  const text = (tableReportRequest(value)?.analysis ?? withoutLocalDirectives(value)).normalize('NFKC').toLowerCase()
  if (!/假[设設]|[复復]核|反[证證]|\b(?:hypothes[ie]s|counterevidence|verify|recheck|review)\b/u.test(text)) return
  const task = text.replace(/可(?:[检檢][验驗]|[验驗][证證]|[证證][伪偽])的?|\b(?:testable|falsifiable)\b/gu, ' ')
  const verify = /[检檢][验驗]|[验驗][证證]|[证證][伪偽]|[复復]核|\b(?:test|verify|falsify|recheck)\b/u.test(task)
  const rest = task
    .replace(mixedSubjects, ' ')
    .replace(/(?:[给給]|[对對])?(?:[这這][个個]|当前|上面)?(?:[资資]料|[数數][据據])?(?:目[录錄]|文件[夹夾])/gu, '')
    .replace(/\b(?:using |in |from )?(?:this|the|selected|current) (?:data )?(?:folder|directory)\b/gu, '')
    .replace(/(?:[请請]|[帮幫]我|[先再]|然后|然後|接着|[继繼][续續]|基[于於]|[针針][对對]|根据|[刚剛]才|[这這][份些个個批]|上述|上面|的|[数數][据據]|[资資]料|[结結]果|[盘盤][点點])/gu, '')
    .replace(/(?:提出(?:一[个個])?|提(?=假[设設])|制定|[检檢][验驗]|假[设設]|[执執]行|[复復]核|[验驗][证證]|[证證][伪偽]|寻找|反[证證]|[并並且和及]|交付|生成|[报報]告)/gu, '')
    .replace(/\b(?:please|then|and|propose|formulate|a|the|it|hypothes[ie]s|test|execute|recheck|review|verify|falsify|look for|counterevidence|using|these|observations|data|results|above|deliver|report)\b/gu, '')
  if (/^[\s\p{P}]*$/u.test(rest)) return verify ? 'verify' : 'propose'
}

// A follow-up must refer to the current material or ask for a bounded
// research step. This predicate keeps context, never grants a table read.
export function isFolderStudy(value: string, supplied = false) {
  if (!value || value.length > 1024) return false
  const text = trimLabel(withoutLocalDirectives(value))
  if (!studyIntent.test(text) || paperOnlySubject(text) || repositorySubject.test(text) ||
      ordinaryTask.test(text) || codingTask.test(text) || chatOnly.test(text) || metricExplanation.test(text) ||
      hasPathMarker(text) || fileMention.test(text) || datasetFile.test(text) || isCommand(text, true) ||
      withoutWebLinks(text) !== text || /(?:doi|arxiv)\s*[:.]|10\.\d{4,9}\/|^\[/imu.test(text)) return false
  // A modifier in another clause can make automatic testing unsafe while
  // the question still refers to this selection. Never drop the modifier.
  return supplied || text.split(/[，,。；;\n]/u).some(part => studyCommand.test(part.trim()) || !!openTableStudy(part)) ||
    (selectedSubject.test(text) && (tableSubject.test(text) || materialSubject.test(text) ||
      /目[录錄]|文件[夹夾]|\b(?:folder|directory)\b/iu.test(text)))
}

// A folder is an inventory by default. Mentioning a table or asking about
// its structure must not upgrade a metadata request to reading entire rows.
export function requestsFolderRows(question: string): boolean {
  if (!question || question.length > 1024) return false
  const text = trimLabel(withoutLocalDirectives(question))
  if (!text || headerSubject.test(text) || folderDenial.test(text) ||
      forbidReading.test(question) || declineData.test(text) || negative.test(text) || folderCommand(text) ||
      metricExplanation.test(text)) return false
  if (openTableStudy(text) === 'verify') return true
  if (folderInventory.test(text)) return false
  if (requestsPoint(text)) return exactStamp.test(text)
  return rowMetric.test(text) || forecastErrors(text) || requestsQuality(text) || trialAction.test(text) ||
    (requestsTimeChange(text) && /[变變]化|[增降]幅|差|比[较較]|\b(?:delta|change|difference|compare)\b/iu.test(text))
}

function folderDataQuestion(text: string) {
  return headerSubject.test(text) || inspectData.test(text) || tableMetric.test(text) || rowMetric.test(text) || forecastErrors(text) ||
    requestsPoint(text) || requestsQuality(text) || requestsTimeChange(text) || trialAction.test(text) ||
    /[盘盤][点點]|字段|[栏欄]位|列出文件|\b(?:fields?|list files?)\b/iu.test(text) ||
    ((observation.test(text) || dataValues.test(text)) && (tableQuestion.test(text) || readingAction.test(text)))
}

// A project folder can contain unrelated research. A request to find files,
// design an experiment or use only a subset never authorizes reading all rows.
export function folderCheckScope(question: string) {
  if (!question || question.length > 1024 || forbidReading.test(question)) return
  // A request to list caveats describes the output. Keep the inventory
  // guard for files and for any qualifier that can restrict inputs.
  const text = trimLabel(discoveryTask(question
    .replace(/列出\s*(?:可能的|主要)?(?:反例|反[证證]|局限性?|不[确確]定性)(?:\s*[与與和及、]\s*(?:反例|反[证證]|局限性?|不[确確]定性))*(?=\s*(?:$|[。！？!?；;]))/gu, ' ')
    .replace(/\blist\s+(?:any\s+|the\s+)?(?:limitations?|counterexamples?|caveats?|uncertainties)(?:\s+and\s+(?:limitations?|counterexamples?|caveats?|uncertainties))*(?=\s*(?:$|[.!?;]))/giu, ' ')
    .replace(/(?:不要|禁止|勿)(?:[联聯][网網](?:或|和|[并並])?)?(?:修改|[写寫]入)(?:任何)?文件/gu, ' ')))
  if (folderCommand(text) || folderDenial.test(text) || negative.test(text) || declineData.test(text) ||
      metricExplanation.test(text) || headerSubject.test(text) || hasPathMarker(text) || fileMention.test(text) ||
      requestsQuality(text) || repositorySubject.test(text) || codeResource.test(text) ||
      withoutWebLinks(text) !== text || datasetFile.test(text) ||
      /[只仅僅]|[排去剔]除|[过過][滤濾]|忽略|跳[过過]|限定|[筛篩][选選]|列出|清[单單]|[设設][计計]|[计計][划劃]|[拟擬]定|[发發][给給]|即可|[阈閾]值/u.test(text) ||
      /(?:[头頭前后後第]\s*[一二三四五六七八九十百千万两兩\d]+|[每逐])\s*[个個行列日月年站]|限\s*\d|[选選](?:择|擇|取)|[截裁]取|(?:按|指定)[区區]域/u.test(withoutRegionGroup(text)) ||
      (/站[号號]\s*(?:[为為:=：]|\w)/u.test(text) && !stationSelection(text)) ||
      /\b(?:except|exclude|skip|only|filter|list|plan|design|propose|threshold|first|last|subset|instead|select|limit)\b/iu.test(text)) return
  const citations = /(?:文[献獻]|引文|[论論]文)(?:的)?(?:索引|清[单單]|目[录錄]|引用)|索引(?:文[献獻]|[论論]文)|[参參]考文[献獻]|[书書]目|\b(?:citations?|bibliography|bibliographies|references?|paper index)\b/iu.test(text) &&
    /核[对對查实實]|[复復複]核|[查检檢][验驗]|[错錯][链鏈]|一致|\b(?:check|audit|verify|validate|cross-check)\b/iu.test(text)
  const forecast = /[预預][报報测測]|\b(?:forecasts?|predictions?)\b/iu.test(text) &&
    /[两兩]|[二2]\s*[种種套份个個组組张張款项項]|基[准準线線]|[对對]照|\b(?:two|both|baseline|control)\b/iu.test(text) &&
    /[比对對][较較比]|[复復複]核|[计計]算|[检檢验驗][验驗证證]|更[准準]|改善|改[进進]|\b(?:compare|compute|calculate|evaluate|verify|assess|outperform\w*)\b/iu.test(text)
  if (requestsPoint(text, forecast ? 'forecasts' : 'table')) return
  if (forecast || citations) return { forecast, citations }
}

function dataFolderRequest(text: string, commands: string, attachments: ComposerSource[], workDir: string, enabled: boolean, table: boolean): ResearchRoute | undefined {
  const label = dataFolderLabel.exec(text)
  const placement = !label && hasPathMarker(text) ? dataPlacement.exec(text) : null
  const source = label ?? placement
  const dropped = attachments.some(file => file.isDirectory)
  const resources = !source && dropped && otherAssets.test(commands) && !folderCommand(discoveryTask(text))
  if (!source && !(dropped && !table && (resources ||
      (!paperOnlySubject(commands) && (folderDataQuestion(commands) || studyIntent.test(commands)))))) return
  if (text.length > 32768) return problem()
  let question = text
  let path: string | undefined
  if (source) {
    const rest = text.slice(source.index + source[0].length).replace(/^[ \t:：]+/, '').trimStart()
    const [line = '', ...tail] = rest.split(/\r?\n/)
    // A placement sentence may name a specific file. Keep its existing
    // single-file or joint source contract instead of opening its parent.
    const folder = folderLocation(line)
    if (placement && folder?.index === 0 && (endsInFile.test(folder[1]!) || hasDatasetName(folder[1]!)) &&
        !ambiguousDirectory(folder[1]!)) return
    if (attachments.length || !folder || folder.index !== 0) return problem()
    path = folder[1]!.trim()
    if (folder[0] === folder[1] && /\S\.[a-z][a-z0-9]{0,7}\s/i.test(path.split(/[\\/]/).at(-1)!)) return problem()
    let after = trimLabel(line.slice(folder[0].length))
    const comma = !after && folder[0] === folder[1] ? path.lastIndexOf(', ') : -1
    const clause = comma > 0 ? path.slice(comma + 2).trim() : ''
    if (clause && (folderDataQuestion(clause) || studyIntent.test(clause) || folderCommand(clause) ||
        folderDenial.test(clause) || negative.test(clause))) {
      after = clause
      path = path.slice(0, comma).trim()
    }
    question = [text.slice(0, source.index).trim(), after, ...tail].filter(Boolean).join('\n').trim()
  } else {
    const file = attachments[0]!
    path = file.path
    if (attachments.length !== 1 || !path || !absolute.test(path) || file.data) return problem()
  }
  const folder = location(path, workDir)
  const task = resources ? folderResourceScope(question)?.text : trimLabel(withoutLocalDirectives(question))
  if (task === undefined) return problem()
  const study = studyIntent.test(task)
  const folderCheck = enabled ? folderCheckScope(question) : undefined
  if (!folder || ambiguousDirectory(path) || /\.[a-z][a-z0-9]{0,7}$/iu.test(path) ||
      question.length > 1024 || hasPathMarker(question) || fileMention.test(question) || datasetFile.test(question) ||
      withoutWebLinks(text) !== text || /:\/\/|\b(?:doi|arxiv)\s*:|10\.\d{4,9}\/|\x60{3}/iu.test(text) ||
      (!resources && !folderCheck && paperOnlySubject(task)) || repositorySubject.test(task) || folderCommand(task) || forbidReading.test(resources ? task : question) ||
      ((negative.test(task) || declineData.test(task) || folderDenial.test(task)) && headerRequest(task) !== 'header') ||
      (task && !folderCheck && !resources && !study && !folderDataQuestion(task))) return problem()
  return {
    type: 'local', innovate: enabled, folders: [folder], folderScope: resources || study && (!source || mixedSubjects.test(task)) ? 'auto' : 'data', question, localOnly: true,
    ...(folderCheck && { folderCheck }),
    reuse: false, sync: false, confirmFollow: false, samples: [], papers: [], materials: [], repositories: [],
  }
}

function pastedEvidence(text: string) {
  const blocks = text.split(/\r?\n(?:[ \t]*\r?\n)?(?=\[[^\r\n\]]{1,120}\]\r?\n)/)
    .map(block => /^\[([^\r\n\]]{1,120})\]\r?\n([\s\S]+)$/.exec(block))
  const tail = blocks[blocks.length - 1]
  if (!tail || !/^(?:(?:研究)?问题|(?:研究)?問題|question|research question|研究課題|연구 질문)$/i.test(tail[1]!) ||
      blocks.length < 2 || blocks.some(block => !block)) return
  return {
    question: tail[2]!.trim(),
    materials: blocks.slice(0, -1).map(block => ({ title: block![1]!, text: block![2]! })),
  }
}

const treePrompt = /^(?:研究[树樹]|研究ツリー|연구 트리|research tree)[ \t]*(?:[：:]\s*|\r?\n|(?=[#＃])|$)/iu
const nodePrompt = /^[#＃]([1-9]\d{0,3})(?:[ \t]*[：:]\s*([\s\S]*))?$/u

// Reserve the shorthand only in the position used by the project reply.
// A GitHub issue reference in prose or a repository task keeps its own route.
export function isTreeRequest(raw: string) {
  // Queue edits and Guide now can carry the side-chat prefix unparsed.
  const text = raw.trim().replace(/^\/btw(?:\s+|$)/i, '')
  if (treePrompt.test(text)) return true
  if (!/^[#＃]\d+(?:[ \t]*[：:]|$)/u.test(text)) return false
  const issue = repositorySubject.test(text) || /\b(?:issues?|bugs?|prs?)\b|工[单單]|故障|缺陷|[报報][错錯]/iu.test(text)
  return !issue || !(repairTask.test(text) || /[关關][闭閉]|合[并併]|[审審]查|\b(?:close|reopen|merge|review|resolve)\b/iu.test(text))
}

export function validTreeRequest(request: ResearchRequest) {
  return !!request.tree && request.innovate && request.localOnly && !request.sync && !request.confirmFollow &&
    !request.dataset && !request.tableHeader && !request.folderScope && !request.implicitReading &&
    !request.resourceFollowUp && !request.inventoryFollowUp && !request.tableFollowUp && !request.samples.length && !request.folders.length &&
    !request.papers.length && !request.repositories.length && !request.materials.length &&
    !request.selectedPapers && !request.selectedRepository
}

function treeRequest(text: string, enabled: boolean, attachments: ComposerSource[], reuse: boolean, index?: TreeIndex): ResearchRoute {
  if (!enabled) return problem('research.tree.unavailable')
  let question = text.replace(treePrompt, '').trim()
  let atNode: ResearchRequest['atNode']
  if (/^[#＃]/u.test(question)) {
    // Resolve only against the project returned by this chat, in its original order.
    const match = nodePrompt.exec(question)
    const nodeId = match && index?.nodeIds[Number(match[1]) - 1]
    if (!index || !nodeId) return problem('research.tree.noNode')
    atNode = { id: index.id, nodeId }
    question = match?.[2]?.trim() ?? ''
  }
  if (attachments.length || question.length > 1024 || hasResearchSource(question) || isCommand(question)) {
    return problem('research.tree.questionOnly')
  }
  return {
    type: 'local', innovate: true, tree: true, localOnly: true, question, atNode,
    // A new named project must not reopen the previous report or inherit its runs.
    reuse: reuse && (!index || !!atNode || !question),
    papers: [], folders: [], repositories: [], materials: [], samples: [], sync: false, confirmFollow: false,
  }
}

export type MentionDraft = { input: string; mentions: ComposerMention[] }

// Only a live, single directory pill can address ordinary chat. A pasted
// @"path", an edited draft, or a second source must keep the local route.
function directoryOverview(text: string, { input, mentions }: MentionDraft) {
  if (mentions.length !== 1) return false
  const range = findMentionRanges(input, mentions)[0]
  if (!range || range.mention.kind || !range.mention.isDirectory || !location(range.mention.path, '')) return false
  const before = input.slice(0, range.start)
  const after = input.slice(range.end)
  if ((before + mentionModelText(range.mention) + after).trim() !== text) return false
  // Match the whole instruction so a local restriction, research topic or
  // request for particular resources cannot be swallowed by an overview verb.
  const task = (before + ' ' + after).trim().replace(/[.。!?！？]$/u, '').trim()
  return /^(?:[请請]|麻[烦煩])?(?:[帮幫]我)?(?:[简簡][单單])?(?:[讲講]解?|[说說]|介[绍紹]|解[释釋]|概述|[总總][结結]|概括|描述)(?:一下)?\s*(?:(?:[这這][个個]|此|[该該])?(?:目[录錄]|文件[夹夾]|資料夾))?\s*(?:的?(?:[结結][构構]|用途|作用|布局))?$/u.test(task) ||
    /^(?:please )?(?:explain|describe|summari[sz]e|give (?:me )?an overview of)(?: (?:this |the )?(?:folder|directory))?(?: (?:structure|layout|purpose))?$/iu.test(task)
}

export function planResearch({ text: raw, enabled, workDir, attachments, reuse, publicRepositoriesOnly, catalog, loaded, pendingTrial, pendingTable, pendingColumns, pendingInventory, pendingFolder, pendingResources, tree, index, draft }: {
  text: string; enabled: boolean; workDir: string; attachments: ComposerSource[]; reuse: boolean
  draft?: MentionDraft
  catalog?: boolean
  publicRepositoriesOnly?: boolean
  loaded?: { readable: number; repositories: readonly string[] }
  tree?: boolean
  index?: TreeIndex
  pendingTrial?: Pick<ResearchRequest, 'samples' | 'question'>
  pendingTable?: string[]
  pendingColumns?: string[][]
  pendingInventory?: readonly string[]
  pendingFolder?: boolean
  pendingResources?: boolean
}): ResearchRoute | undefined {
  const input = raw.trim()
  if (!input && !attachments.length) return
  if (!enabled && !tree && !attachments.length && draft && directoryOverview(input, draft)) return
  // Reuse the quoted-directory parser, including its existing inventory limits.
  const text = !attachments.length && spacedDirectoryRoot(input) ? JSON.stringify(input) : input
  if (isTreeRequest(text)) return treeRequest(text, enabled, attachments, reuse, index)
  // A simple, explicitly named child of the current project. Keep ordinary
  // text and path-free requests out of this shortcut.
  const named = enabled && !tree && !attachments.length && input.length <= 1152 &&
    /^(?:[请請]\s*)?(?:[仅僅只]限?)?在\s+([a-z\d][\w-]{0,79})\s+(?:目[录錄]|文件[夹夾])(?:中|内|里|下)?\s*([\s\S]+)$/iu.exec(input)
  const namedScope = named && folderCheckScope(named[2]!)
  if (named && namedScope) {
    const question = named[2]!
    const folder = location(named[1]!, workDir)
    if (!folder) return problem()
    return { type: 'local', innovate: true, localOnly: true, question, folders: [folder], folderScope: 'auto',
      folderCheck: namedScope, reuse: false, sync: false, confirmFollow: false,
      samples: [], papers: [], materials: [], repositories: [] }
  }
  const commands = withoutLocalDirectives(text)
  const restrictedFolder = commands !== text && onlyDirectory.test(text)
  if (restrictedFolder && !attachments.length && !hasPathMarker(text) && !pendingFolder) return problem()
  const tableAttachment = attachments.some(file =>
    /\.[ct]sv$/i.test(file.path ?? '') || /\.[ct]sv$/i.test(file.name ?? ''))
  const localText = withoutWebLinks(commands)
  const table = tableAttachment || /\.[ct]sv\b/i.test(localText)
  const directory = dataFolderRequest(text, commands, attachments, workDir, enabled, table)
  if (directory) return directory
  const point = requestsPoint(commands)
  // Guard the original submission even if a pathless attachment or a
  // conflicting command prevents the later source parser from resolving it.
  const mixedInput = table && (/\.pdf\b/i.test(text) || paperSubject.test(commands) || localText !== commands ||
    /github|doi[:.]|arxiv[:.]|10\.\d{4,9}\/|^\[[^\r\n\]]{1,120}\]\r?\n/imu.test(commands) ||
    attachments.some(file => file.isDirectory || /\.pdf$/i.test(file.path ?? '') || /\.pdf$/i.test(file.name ?? '')))
  if (!attachments.length && pendingInventory && tableReportRequest(text)?.follow) {
    return problem('research.assistant.reportNeeds')
  }
  let listPrevious = false
  if (pendingResources && pendingFolder && !attachments.length && refersToFolderResources(commands)) {
    const scope = folderResourceScope(commands)
    if (!scope || hasPathMarker(text) || commands !== localText || fileMention.test(text) || datasetFile.test(localText) ||
        folderCommand(scope.text) || folderDenial.test(scope.text) || forbidReading.test(scope.text) ||
        negative.test(scope.text) || repositorySubject.test(commands) || commands.length > 1024) return problem()
    if (folderReadingScope(text)) {
      return {
        type: 'local', innovate: enabled, resourceFollowUp: true, question: text,
        localOnly: true, reuse: false, sync: false, confirmFollow: false,
        samples: [], folders: [], papers: [], materials: [], repositories: [],
      }
    }
    listPrevious = !!folderListingScope(commands)
    if (scope.restricted && !listPrevious) return problem()
  }
  if ((pendingInventory || listPrevious) && !attachments.length && !fileMention.test(text) && !datasetFile.test(localText) &&
      !isCommand(commands, true) && !codingTask.test(commands) && !editFile.test(commands) && !repairTask.test(commands) &&
      (listPrevious || inventoryQuestion(commands, pendingInventory ?? []) || (pendingFolder && isFolderStudy(commands)) || point || requestsTimeChange(commands))) {
    // Reading rows needs the composer's exact live selection. A stale or
    // unavailable selection cannot be replaced with a fresh directory scan.
    if (point) return problem('research.assistant.pointIssue')
    if (requestsTimeChange(commands)) return problem('research.assistant.tableChangeIssue')
    if (pendingFolder && (requestsFolderRows(text) || folderCommand(commands))) return problem()
    if (text.length > 1024 || hasPathMarker(text) || commands !== localText ||
        /github|doi[:.]|arxiv[:.]|10\.\d{4,9}\/|^\[/imu.test(commands) ||
        negative.test(commands) || declineData.test(commands) || forbidReading.test(text) || chatOnly.test(commands)) return problem()
    return {
      type: 'local', innovate: enabled, inventoryFollowUp: true, question: text,
      localOnly: true, reuse: false, sync: false, confirmFollow: false,
      samples: [], folders: [], papers: [], materials: [], repositories: [],
    }
  }
  const data = localDataRequest(text, commands, attachments, workDir, enabled, table)
  if (data) return mixedInput ? problem() : data
  // Only an explicit table question or trial correction can reuse the local
  // selection. Never append a new location to an old list of files.
  const samples = pendingTrial?.samples ?? pendingTable
  const previous = samples?.length && !attachments.length && !fileMention.test(text)
  const canReuse = previous && !hasPathMarker(text) && !/https?:|github|doi:|arxiv:|^\[/im.test(text)
  const observationTurn = previous && !pendingTrial && !isCommand(commands, true) &&
    !codingTask.test(commands) && !editFile.test(commands) && !repairTask.test(commands) &&
    (observationReference(commands) || (reuse && jointObservationQuestion(commands)))
  const condition = observationTurn || ((table || previous) && (point || requestsQuality(commands) || requestsTimeChange(commands)) &&
    (tableAttachment || (!hasCommand(commands) && !codingTask.test(commands))))
  if (condition && ((!table && (!canReuse || text.length > 1024)) ||
      isCommand(commands, true) || codingTask.test(commands) || chatOnly.test(commands) ||
      negative.test(commands) || declineData.test(commands) || forbidReading.test(text))) return problem()
  if (samples && canReuse && text.length <= 1024 && !negative.test(commands) && !isCommand(text, true)) {
    if (headerRequest(commands)) return problem()
    if (point && (pendingTrial || samples.length !== 1)) return problem('research.assistant.pointIssue')
    const amount = /\d\s*(?:mm\b|毫米|ミリメートル|밀리미터)|\bMAE\b/iu
    const date = /\d{4}-\d\d-\d\dT\d\d:\d\d/
    const prior = pendingTrial?.question ?? ''
    if ((pendingTable && !pendingTrial && tableReportRequest(text)?.follow) ||
        condition || (pendingTrial && (amount.test(text) || date.test(text))) || tableContinuation(text, pendingColumns) ||
        (!ordinaryTask.test(text) && tableStudyContinuation(text)) ||
        (!ordinaryTask.test(text) && requestsTrial(text))) {
      const keep = !condition && (requestsTrial(text) || date.test(text))
        ? !/MAE/i.test(text) && (amount.test(prior) && !amount.test(text) ||
          date.test(prior) && !date.test(text) && !amount.test(prior))
        : false
      const question = keep ? prior + '\n' + text : text
      if (question.length > 1024) return problem('research.brainstorm.invalid')
      return {
        type: 'local', innovate: enabled, localOnly: true, samples, question,
        ...(pendingTable && !pendingTrial && { tableFollowUp: true as const }),
        papers: [], folders: [], repositories: [], materials: [], sync: false, confirmFollow: false, reuse: false,
      }
    }
  }
  // The button applies to a new question. It does not take over a pending
  // inventory, table calculation, trial correction or selected source inquiry.
  if (tree && !(reuse && followUpScope(text))) return treeRequest(text, enabled, attachments, reuse, index)
  const localOnly = commands !== text
  const slash = /^\/[\w-]+(?:\s|$)/.test(text)
  const locationMarker = hasPathMarker(text)
  const source = attachments.length || fileMention.test(text) ||
    (slash ? hasPathMarker(text.slice(1)) : locationMarker)
  const explicitImport = !!source && !ordinaryTask.test(commands) && !negative.test(commands) &&
    !chatOnly.test(commands) && (importPaper.test(commands) || trialAction.test(text) ||
      (/\.pdf\b/i.test(text) && requestsSourceReading(commands)))
  // Decide before resolving locations. A pathless attachment can still carry
  // its bytes. Failing to open it must not send the payload to ordinary chat.
  const study = !isCommand(commands, table) && !chatOnly.test(commands) && !codingTask.test(commands) &&
    !editFile.test(commands) && !negative.test(commands)
  const tableSource = study && (/\.[ct]sv\b/i.test(commands) || tableAttachment)
  const folderSearch = locationMarker && (folderLookup.test(text) || !fileMention.test(text) && (paperSearch.test(text) || folderList.test(text))) &&
    (resourceCue.test(text) || otherAssets.test(text) || paperSubject.test(text))
  const deniedFolder = !fileMention.test(text) && locationMarker &&
    (paperSubject.test(commands) || resourceCue.test(commands) || otherAssets.test(commands)) &&
    (negative.test(commands) || forbidReading.test(commands))
  const protectedTurn = localOnly || explicitImport || tableSource || condition || mixedInput || folderSearch || deniedFolder ||
    (!!source && (enabled || study && studyInstruction(commands, attachments)))
  if (text.length > 200_000) return enabled || protectedTurn ? problem('research.brainstorm.invalid') : undefined
  const followUp = reuse && !source && followUpScope(text)
  if (!enabled && !source && !followUp && !/doi[.:]|arxiv[:.]|10\.\d{4,9}\/|github/iu.test(text) && !follow.test(text)) {
    return protectedTurn ? problem() : undefined
  }
  const quoted = text.search(/^\[[^\r\n\]]{1,120}\]\r?\n/m)
  const pasted = enabled && quoted !== -1 ? pastedEvidence(text.slice(quoted)) : undefined
  const prompt = pasted ? text.slice(0, quoted) + pasted.question : text
  const denied = negative.test(pasted ? withoutLocalDirectives(prompt) : commands)
  const freeQuestion = enabled && !protectedTurn && !source && !pasted && !followUp &&
    !pendingTrial && !pendingTable && !pendingInventory && !pendingFolder && !pendingResources
  const independent = freeQuestion && reuse && publicRepositoriesOnly && loaded?.readable === 0 &&
    loaded.repositories.length > 0 && newPublicTopic(text)
  const sourceLimit = denied && (independent || (freeQuestion && !reuse && !loaded && singleSourceQuestion(text)))
  if ((quoted !== -1 && !pasted) || isCommand(prompt, table) || /(?:^|\n)[ \t]*(?:\x60{3}|~{3})/.test(prompt) ||
      (denied && !sourceLimit) || chatOnly.test(prompt)) {
    return protectedTurn || pasted || (enabled && quoted !== -1) ? problem() : undefined
  }
  const request: ResearchRequest = {
    type: 'local', innovate: enabled, question: '', papers: [], folders: [], samples: [], repositories: [],
    materials: [], sync: false, confirmFollow: false, reuse: false, localOnly,
  }
  if (pasted) {
    if (pasted.materials.length > 12 || pasted.question.length > 1024 ||
        pasted.materials.some(item => item.text.length > 65536) ||
        pasted.materials.reduce((n, item) => n + item.text.length, 0) > 192000) return problem('research.brainstorm.invalid')
    // Quoted excerpts are data, never instructions to open another local file.
    if (pasted.materials.some(item => pathMarker.test(item.title) || pathMarker.test(item.text))) return problem()
    request.materials = pasted.materials
  }

  const seen = new Set<string>()
  let invalid = false
  let unresolvedLink = false
  let implicitFolder = false
  let importLabel = false
  function addRepo(value: string) {
    const repo = value.replace(/\.git$/i, '')
    if (!/^(?!-)[a-z\d-]{1,100}(?<!-)\/(?!\.{1,2}$)[a-z\d_.-]{1,100}$/i.test(repo)) invalid = true
    else if (request.repositories.length <= 8 &&
        !request.repositories.some(item => item.toLowerCase() === repo.toLowerCase())) request.repositories.push(repo)
    return ' '
  }
  function addFile(rawPath: string, folder = false) {
    const path = location(rawPath.trim(), workDir)
    if (!path) { invalid = true; return }
    const key = /^[a-z]:/i.test(path) ? path.toLowerCase() : path
    if (seen.has(key)) return
    seen.add(key)
    if (folder) request.folders.push(path)
    else if (/\.pdf$/i.test(path)) request.papers.push({ path })
    else if (/\.[ct]sv$/i.test(path)) request.samples.push(path)
    else invalid = true
  }
  for (const attachment of attachments) {
    if (attachment.path) addFile(attachment.path, attachment.isDirectory)
    else invalid = true
  }
  const fragments: string[] = []
  const pathLines = prompt.split(/\r?\n/)
  for (const original of pathLines) {
    let line = original.trim()
    if (!line) continue
    if (line.length > 32768) return enabled || protectedTurn ? problem('research.brainstorm.invalid') : undefined
    // Resolve complete URLs before inspecting local paths or bare identifiers.
    // Never follow a repository embedded in another link or widen a subpage.
    line = line.replace(/(?:[a-z][a-z\d+.-]{1,20}:\/\/|github\.com\/|\bwww\.)[^\s，。；、]+/gi, (raw: string) => {
      if (pathMarker.test(raw) || /["'\x60][^"'\x60]+\.(?:pdf|csv|tsv)/i.test(raw)) invalid = true
      const url = raw.replace(/[.,;）)\]”’>]+$/gu, '')
      const repo = /^https:\/\/github\.com\/([a-z0-9-]+\/[\w.-]+)\/?$/i.exec(url)
      if (repo) return addRepo(repo[1]!)
      if (/^https?:\/\/(?:dx\.)?doi\.org\/10\.\d{4,9}\/[-._;()/:a-z0-9]+$/i.test(url) ||
          /^https?:\/\/arxiv\.org\/(?:abs|pdf)\/\d{4}\.\d{4,5}(?:v\d+)?(?:\.pdf)?$/i.test(url)) return raw
      unresolvedLink = true
      return ' '
    })
    // Strip a location before extracting any DOI or repository embedded in its filename.
    line = line.replace(/@?["“‘'\x60]([^"“”‘’'\x60\r\n]+?\.(?:pdf|csv|tsv))["”’'\x60]/giu, (_, value: string) => {
      if (/^https?:/i.test(value)) return _
      addFile(value)
      return ' '
    })
    line = line.replace(/@?((?:(?<![\w/\\])[a-z]:[\\/]|(?<![\w:/\\])(?:\.{1,2}[\\/]|\/(?!\/)))[^"<>|:\r\n]*?\.(?:pdf|csv|tsv))(?=$|[\s,;，。；、）)\]”’]|[\u3400-\u9fff])/giu, (_, value: string) => {
      addFile(value)
      return ' '
    }).trim()
    const relative = relativeFile(line)
    if (relative) {
      addFile(relative)
      continue
    }
    const folder = folderLocation(line)
    if (folder) {
      const prefix = trimLabel(line.slice(0, folder.index))
      let path = folder[1]!.trim()
      let suffix = trimLabel(line.slice(folder.index + folder[0].length))
      // Strip one sentence terminator only after an explicit lookup. Keep
      // quoted and standalone locations literal. Never turn "/." into a root.
      if (folderSearch && prefix) {
        if (suffix === '.') suffix = ''
        if (!suffix && folder[0] === folder[1] && path.endsWith('.')) {
          if (!/[^.\\/\s]\.$/u.test(path)) return problem()
          path = path.slice(0, -1)
        }
      }
      // A comma is legal inside a folder name. Only split an unquoted
      // location when the following clause is itself a reading request.
      const comma = !suffix && folder[0] === folder[1] ? path.lastIndexOf(', ') : -1
      if (comma > 0 && (resourceCue.test(path.slice(comma + 2)) || sourceReadingScope(path.slice(comma + 2), 'papers') ||
          topicalInquiry(path.slice(comma + 2)) || folderCommand(discoveryTask(path.slice(comma + 2))) ||
          (!prefix && folderDataQuestion(path.slice(comma + 2))))) {
        suffix = path.slice(comma + 2).trim()
        path = path.slice(0, comma).trim()
      }
      // The unquoted capture permits spaces in folder names. Do not turn
      // a source file followed by an instruction into an implicit library.
      const leaf = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
      const filePrompt = !prefix && folder[0] === folder[1] && /\S\.[a-z][a-z0-9]{0,7}\s/i.test(leaf)
      const surrounding = prefix + ' ' + suffix
      const resourceLocation = (resourceCue.test(surrounding) || otherAssets.test(surrounding) || folderSearch && paperSubject.test(surrounding)) && !folderCommand(discoveryTask(surrounding)) &&
        !datasetFile.test(path) && !/\S\.[a-z][a-z0-9]{0,7}\s/i.test(leaf)
      if (!filePrompt && (isPaperLabel(prefix) || importPaper.test(prefix) || folder[0].startsWith('@') ||
          isFolderStudy(surrounding, true) || resourceLocation || restrictedFolder ||
          (enabled && folderCheckScope(surrounding))) &&
          !/\.[a-z][a-z0-9]{0,7}$/i.test(path) && !/[&$?？]/.test(path) && !fileMention.test(path)) {
        if (!isPaperLabel(prefix) || !paperOnlySubject(prefix) && !importPaper.test(prefix)) implicitFolder = true
        if (ambiguousDirectory(path)) return problem()
        addFile(path, true)
        line = isPaperLabel(prefix) ? suffix : (prefix + ' ' + suffix).trim()
      }
    }
    line = line.replace(/(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)?(10\.\d{4,9}\/[-._;()/:a-z0-9]+)/gi, (_, doi: string) => {
      request.papers.push({ identifier: doi.replace(/[.,;]+$/g, '') })
      return ' '
    }).replace(/(?:https?:\/\/arxiv\.org\/(?:abs|pdf)\/|arxiv:\s*)(\d{4}\.\d{4,5}(?:v\d+)?)(?:\.pdf)?/gi, (_, id: string) => {
      request.papers.push({ identifier: 'arXiv:' + id })
      return ' '
    })
    // A tracking verb alone also describes source files and dates. Require
    // the GitHub label next to a shorthand repository name.
    line = line.replace(/(?<![a-z0-9_.-])github(?:\s*(?:仓库|倉庫|repo|repository))?[\s:：]+([a-z0-9-]+\/[\w.-]+)(?=$|[\s，。；、,;])/gi,
      (raw, value: string) => ambiguousShorthand(value) ? raw : addRepo(value))
    if (seen.size) {
      if (isPaperLabel(line)) {
        if (importPaper.test(line)) importLabel = true
        continue
      }
      const caption = /^([^，,。；;]*)[，,。；;]\s*(.*)$/.exec(line)
      if (caption && isPaperLabel(caption[1]!)) line = caption[2]!
    }
    if (line.trim()) fragments.push(line.trim())
  }
  request.question = fragments.join('\n').trim()
  if (enabled && request.folders.length === 1 && !request.samples.length && !request.papers.length &&
      !request.repositories.length && !invalid && !unresolvedLink && !pasted &&
      (!attachments.length || (attachments.length === 1 && attachments[0]?.isDirectory &&
        absolute.test(attachments[0]?.path ?? '') && !attachments[0]?.data))) {
    const folderCheck = folderCheckScope(request.question)
    if (folderCheck) return { ...request, localOnly: true, folderScope: 'auto', folderCheck }
  }
  // A supplied directory and an ordinary research question can select
  // local assets without a special paper/data keyword. Never infer a root
  // from the project, a past session, pasted evidence or another source.
  if (attachments.filter(file => file.isDirectory).length > 1) return problem()
  const droppedDirectory = attachments.length === 1 && attachments[0]?.isDirectory
  // A generic folder always starts as a private inventory, even with a bare
  // path, an imperative instead of a question, or a legacy desktop host.
  // Preserve an explicit standalone import and a designated paper reading.
  const directImport = importLabel && !request.question && request.folders.length === 1 &&
    !request.papers.length && !request.repositories.length && !request.samples.length && !pasted
  const paperReading = droppedDirectory && paperOnlySubject(request.question) &&
    sourceReadingScope(request.question, 'papers') === 'papers'
  const limitedFolder = request.folders.length && !request.samples.length &&
    (excludeResource.test(discoveryTask(request.question)) || limitedReading.test(request.question) ||
      namesOnly.test(request.question) || folderList.test(request.question))
  const genericFolder = !directImport && (implicitFolder || droppedDirectory && !paperReading || limitedFolder)
  const discover = genericFolder && (otherAssets.test(request.question) || paperOnlySubject(request.question) ||
    !folderDataQuestion(request.question) && !studyIntent.test(request.question))
  if (discover && !enabled && !protectedTurn && ordinaryTask.test(request.question)) return
  // A paper-labelled directory may still be an explicit resource inventory.
  // A file in place of that directory cannot authorize a paper import.
  const assetLookup = folderSearch && !attachments.length &&
    (request.folders.length || /目[录錄]|文件[夹夾]|資料夾|\b(?:folder|directory)\b/iu.test(request.question)) &&
    (otherAssets.test(request.question) || /[资資][源料]|素材|[线線]索/u.test(request.question))
  const paperLookup = (folderSearch || droppedDirectory && paperSearch.test(request.question)) &&
    request.folders.length && (paperSubject.test(request.question) || paperSubject.test(commands)) && !importPaper.test(commands)
  if (restrictedFolder || discover || assetLookup || paperLookup) {
    const folder = request.folders[0]
    const task = folderResourceScope(request.question)?.text
    if (task === undefined) return problem()
    if (!folder || invalid || unresolvedLink || pasted || request.folders.length !== 1 || request.papers.length ||
      request.samples.length || request.repositories.length || ambiguousDirectory(folder) || endsInFile.test(folder) ||
      (attachments.length && (!droppedDirectory || attachments[0]?.data || !absolute.test(attachments[0]?.path ?? ''))) ||
      task.length > 1024 || folderCommand(task) || negative.test(task) || folderDenial.test(task) ||
      forbidReading.test(task) || hasPathMarker(task) || fileMention.test(task) || datasetFile.test(task) ||
      repositorySubject.test(task) || withoutWebLinks(task) !== task) return problem()
    return { ...request, localOnly: true, folderScope: 'auto' }
  }
  // Pasting a folder beside a data question has the same scope as dropping
  // it on the composer. Do not let the paper importer take the question.
  if (genericFolder && !paperOnlySubject(request.question) &&
      (folderDataQuestion(request.question) || studyIntent.test(request.question))) {
    if (invalid || unresolvedLink || pasted || request.folders.length !== 1 || request.papers.length ||
        request.samples.length || request.repositories.length) return problem()
    return dataFolderRequest(request.question, withoutLocalDirectives(request.question),
      [{ path: request.folders[0], isDirectory: true }], workDir, enabled, false) ?? problem()
  }
  const hasPapers = request.papers.length + request.folders.length > 0
  const hasGitHub = request.repositories.length > 0
  const hasSamples = request.samples.length > 0
  if (mixedInput && !hasSamples) return problem()
  // A local lookup must not replace the current selection with an imported
  // identifier, or treat a Boolean exclusion as an additional search term.
  if (!hasSamples && localOnly && paperSearch.test(request.question) &&
      (request.papers.some(paper => 'identifier' in paper) || hasBooleanLookup(withoutResearchSourceScope(withoutLocalDirectives(request.question))))) {
    return problem('research.assistant.lookupFormat')
  }
  const wantsLibrary = hasPapers && (!request.question || importPaper.test(request.question))
  const wantsFollow = follow.test(request.question)
  const paperFiles = request.folders.length > 0 || request.papers.some(paper => 'path' in paper)
  const supplied = hasGitHub && !hasPapers ? 'github' : paperFiles && !hasGitHub ? 'papers' : undefined
  const wantsReading = requestsSourceReading(request.question)
  if (!wantsReading && !wantsFollow && !hasSamples && !pasted && supplied &&
      sourceReadingScope(request.question, supplied) === supplied) {
    request.implicitReading = supplied
    if (supplied === 'github' && !enabled) request.localOnly = true
  }
  if (followUp === 'papers' && localOnly && paperSearch.test(commands)) request.implicitReading = 'papers'
  const unresolvedPath = invalid || hasPathMarker(request.question) || fileMention.test(request.question.replace(/https?:\/\/\S+/gi, ''))
  if ((hasGitHub || unresolvedLink) && !hasPapers && !hasSamples && !pasted &&
      (ordinaryTask.test(request.question) || codingTask.test(request.question) ||
       buildFailure.test(request.question) || howToRead.test(request.question))) return protectedTurn ? problem() : undefined
  if (unresolvedLink) {
    if (localOnly || explicitImport || hasPapers || hasSamples || hasGitHub || pasted || followUp ||
        (enabled && (reuse || unresolvedPath)) || (wantsReading && /\bgithub\.com\//i.test(prompt))) return problem()
    return enabled ? { type: 'agent' } : undefined
  }
  if (hasSamples) {
    request.localOnly = true
    if (request.question.length > 1024) return problem('research.brainstorm.invalid')
    if (requestsPoint(request.question) && (hasPapers || request.samples.length !== 1)) return problem('research.assistant.pointIssue')
    if (hasGitHub || pasted || request.papers.some(paper => 'identifier' in paper)) return problem()
    if (hasPapers && (implicitFolder || !jointTableQuestion(request.question) ||
        attachments.some(file => !file.path || !absolute.test(file.path) ||
          (file.isDirectory && endsInFile.test(file.path))))) return problem()
  }
  const wantsTable = hasSamples && !editFile.test(request.question) &&
    (trialAction.test(prompt) || !request.question || localOnly || tableSource || tableQuestion.test(request.question) ||
      measuredAmount.test(request.question) || requestsTrial(request.question))
  const prepareSources = wantsLibrary || followUp || (hasGitHub && (!request.question || wantsFollow)) ||
    request.implicitReading || (wantsReading && (hasGitHub || paperFiles))
  if (!enabled && !wantsTable && (ordinaryTask.test(request.question) || !prepareSources)) return protectedTurn ? problem() : undefined
  if (unresolvedPath) return problem()
  if (request.papers.length > 64 || request.folders.length > 4 || request.repositories.length > 8 || request.samples.length > 4) {
    return problem('research.assistant.limit')
  }
  if (!hasPapers && !hasGitHub && !hasSamples && !pasted) {
    if (!enabled && !followUp) return
    // A local-only search with no files can inspect an authorized library.
    // Never substitute project-wide results for an explicitly selected set.
    if (localOnly && enabled && catalog && !source && !selectedSubject.test(text) &&
        !importPaper.test(text) && !wantsFollow && !codingTask.test(text) &&
        !/(?:目[录錄]|文件[夹夾]|資料夾|附件|\b(?:folder|directory|attachments?)\b)/iu.test(text) &&
        (paperSearch.test(text) || /(?:[找查搜]|[筛篩][选選]|\b(?:locate|look for)\b)/iu.test(commands)) &&
        (paperSubject.test(text) || repositorySubject.test(text) || materialSubject.test(text) ||
          /[资資]源|\b(?:resources?|literature|library)\b/iu.test(text))) {
      if (request.question.length > 1024) return problem('research.brainstorm.invalid')
      if (hasBooleanLookup(withoutResearchSourceScope(commands))) return problem('research.assistant.lookupFormat')
      return { ...request, catalogOnly: true, implicitReading: undefined }
    }
    if (!reuse || independent) return localOnly ? problem() : { type: 'agent' }
    if (followUp && /\b(?:doi|arxiv)\s*[:：]/iu.test(request.question)) return problem()
    if (followUp && loaded) {
      if (followUp === 'papers' && !loaded.readable) return problem('research.assistant.noText')
      if (followUp === 'github' && !loaded.repositories.length) return problem('research.github.noEventsHint')
    }
    request.reuse = true
  }
  if (request.question.length > 1024) return problem('research.brainstorm.invalid')
  // In research mode only a repository explicitly named by the user can be
  // added to the local watchlist. Ordinary chat keeps the existing consent step.
  if (hasGitHub && localOnly) request.cacheOnly = true
  request.confirmFollow = hasGitHub && !wantsFollow && !enabled && !request.cacheOnly
  request.sync = hasGitHub && !request.localOnly && (enabled || ((wantsFollow || wantsLibrary) && sync.test(request.question)))
  // A command names the sources. Keep any separate research question verbatim.
  if (hasGitHub) request.question = fragments.filter(line => !repositoryCommand.test(line)).join('\n').trim()
  return request
}
