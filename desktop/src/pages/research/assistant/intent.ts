import type { TranslationKey } from '@/i18n'
import type { RunInput } from '@/pages/research/brainstorm/client'

export type ComposerSource = { path?: string; name?: string; data?: string; isDirectory?: boolean }
export type PaperInput = { path: string } | { identifier: string }
export type ResearchRequest = {
  type: 'local'
  innovate: boolean
  reuse: boolean
  question: string
  papers: PaperInput[]
  folders: string[]
  repositories: string[]
  samples: string[]
  materials: RunInput['materials']
  sync: boolean
  confirmFollow: boolean
  localOnly: boolean
}
export type ResearchRoute = ResearchRequest | { type: 'agent' } | { type: 'error'; key: TranslationKey }

const importPaper = /入库|入庫|导入|匯入|(?:加入|添加到?|保存到?)文[献獻][库庫]|取り込|가져오|\b(?:import|add to (?:the |my )?library)\b/iu
const importPrefix = /^(?:(?:请|請)?(?:帮我|幫我)?(?:导入|匯入)|(?:please\s+)?import\b)\s*/iu
const ordinaryTask = /翻[译譯]|[检檢]查|修改|修[复復]|重命名|重构|调试|[编編][辑輯]|翻訳|번역|\b(?:translate|check|modify|fix|edit|rename|debug|refactor)\b/iu
const command = /^(?:\/[\w-]+(?:[ \t]|$)|(?:git|bun|node|npm|pnpm|yarn|python\d*|cd|cp|mv|rm|cat|echo|ls|rg|const|let|var)\s|[\w.]+\s*=\s*["'\x60])/im
const paperLabel = /^(?:(?:我的|这篇|这份|这些|這篇|這份|這些)?(?:文献|文獻|论文|論文|文章|附件|PDF|文件|资料|資料|논문|papers?)\s*)?(?:所在)?(?:位置|路径|路徑|目录|目錄|文件夹|資料夾|フォルダ|폴더|folder|directory|path)?\s*(?:位于|位於|在|是|为|為|如下|is|at)?$/iu
const follow = /追踪|追蹤|跟踪|跟蹤|订阅|訂閱|关注|關注|追跡|フォロー|구독|팔로우|\b(?:follow|subscribe|track|watch)\b/iu
const sync = /同步|拉取|更新|最新|调研|調研|分析|調べ|同期|동기화|\b(?:sync|latest|fetch|review|analy[sz]e)\b/iu
const trialAction = /复算|重算|本[机機地](?:试算|試算|计算|計算)|再計算|재계산|\blocal trial\b/i
const negative = /(?:不要|不用|不需要|勿|禁止|停止|取消|不许)[^，。；,\n]{0,32}(?:导入|匯入|打开|打開|读取|讀取|入库|分析|使用|关注|订阅|跟踪|追踪|同步|上[传傳]|[发發]给|[发發]送|分享|外[传傳发發]|[传傳]给|计算|复算|调用)|删除|刪除|しない|하지\s*마|\b(?:(?:don['’]t|do not|never|stop)\b[^.,\n]{0,48}\b(?:import|open|read|use|share|send|upload|follow|subscribe|track|watch|sync|analyze|call|compute)\w*|unfollow|unsubscribe|remove|delete)\b/iu
const repositoryCommand = /^(?:请|請|帮我|幫我|追踪|追蹤|跟踪|跟蹤|订阅|訂閱|关注|關注|同步|更新|拉取|并|並|和|仓库|倉庫|追跡|フォロー|同期|구독|팔로우|동기화|\b(?:github|please|follow|subscribe|track|watch|sync|fetch|and|repository|repo)\b|[\s:：，,。；;.])+$/iu
const localDirectives = [
  /(?:请|請)?(?:帮我|幫我)?(?:仅|僅|只)(?:限|在)?(?:本[机機地]|离线|離線)(?:处理|處理)?|(?:^|[\s，。；;：:,])(?:请|請)?(?:帮我|幫我)?在?本[机機地](?:处理|處理|试算|試算|计算|計算)|不出域|ローカルのみ|로컬에서만/gu,
  /(?:不(?:要|得|用|允许|需要)?|禁止|请勿|勿)\s*(?:上[传傳]|[联連][网網]|[调調]用(?:大|外部)?模型)/gu,
  /(?:不(?:要|得|用|允许|需要)?|禁止|请勿|勿)\s*(?:把|将|將)?[^，。；,\n]{0,24}?[发發传傳提交](?:送|交)?[给給到至](?:外部|远程|雲端|云端)?(?:大?模型|AI|API)/giu,
  /\b(?:local[ -]only|offline[ -]only|(?:do not|don['’]t|never)\s+(?:upload|share|go online|(?:send|call|use)\b[^.,\n]{0,48}\b(?:model|llm|api)))\b/giu,
]
const absolute = /^(?:[a-z]:[\\/]|\/(?!\/))/i
const pathMarker = /(?<![\w/\\])[a-z]:[\\/]|(?<![\w:/\\])(?:[~.][\\/]|\.{2}[\\/]|\/(?!\/))|\\\\|file:\/\//i
const endsInFile = /\.(?:pdf|csv|tsv)$/i
const fileMention = /\.(?:pdf|csv|tsv)\b/i
const problem = (key: TranslationKey = 'research.assistant.pathError'): ResearchRoute => ({ type: 'error', key })

function trimLabel(value: string) {
  return value.trim().replace(/^[，,。；;：:]+|[，,。；;：:]+$/gu, '').trim()
}

function withoutLocalDirectives(value: string) {
  return localDirectives.reduce((text, rule) => text.replace(rule, ' '), value)
}

// Prompt optimization sends the draft verbatim to a separate endpoint. It
// must not get a local path, pasted evidence, or an offline-only request.
export function hasResearchSource(text: string) {
  return fileMention.test(text) || pathMarker.test(text) ||
    /^\[[^\r\n\]]{1,120}\]\r?\n/m.test(text) || withoutLocalDirectives(text) !== text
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

function relativeFile(line: string) {
  if (!endsInFile.test(line) || ordinaryTask.test(line)) return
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

export function planResearch({ text: raw, enabled, workDir, attachments, reuse, pendingTrial }: {
  text: string; enabled: boolean; workDir: string; attachments: ComposerSource[]; reuse: boolean
  pendingTrial?: Pick<ResearchRequest, 'samples' | 'question'>
}): ResearchRoute | undefined {
  const text = raw.trim()
  if (!text && !attachments.length) return
  // Only a missing trial condition keeps the previous file selection. Treat
  // new locations as a fresh turn, never append them to the previous sample.
  if (pendingTrial?.samples.length && !attachments.length && !fileMention.test(text) &&
      !pathMarker.test(text) && !/https?:|github|doi:|arxiv:|^\[/im.test(text) &&
      !negative.test(text) && !command.test(text) && text.length <= 1024) {
    const amount = /\d\s*(?:mm\b|毫米|ミリメートル|밀리미터)|\bMAE\b/iu
    const date = /\d{4}-\d\d-\d\dT\d\d:\d\d/
    const prior = pendingTrial.question
    if (amount.test(text) || date.test(text)) {
      const keep = !/MAE/i.test(text) && (amount.test(prior) && !amount.test(text) ||
        date.test(prior) && !date.test(text) && !amount.test(prior))
      const question = keep ? prior + '\n' + text : text
      if (question.length > 1024) return problem('research.brainstorm.invalid')
      return {
        type: 'local', innovate: enabled, localOnly: true, samples: pendingTrial.samples, question,
        papers: [], folders: [], repositories: [], materials: [], sync: false, confirmFollow: false, reuse: false,
      }
    }
  }
  const commands = withoutLocalDirectives(text)
  const localOnly = commands !== text
  const slash = /^\/[\w-]+(?:\s|$)/.test(text)
  const source = attachments.length || fileMention.test(text) ||
    pathMarker.test(slash ? text.slice(1) : text)
  const explicitImport = !!source && !ordinaryTask.test(commands) && !negative.test(commands) &&
    (importPaper.test(commands) || trialAction.test(text))
  const protectedTurn = localOnly || explicitImport || (enabled && !!source)
  if (text.length > 200_000) return enabled || protectedTurn ? problem('research.brainstorm.invalid') : undefined
  if (!enabled && !source && !/doi[.:]|arxiv[:.]|10\.\d{4,9}\/|github/iu.test(text) && !follow.test(text)) {
    return protectedTurn ? problem() : undefined
  }
  const quoted = text.search(/^\[[^\r\n\]]{1,120}\]\r?\n/m)
  const pasted = enabled && quoted !== -1 ? pastedEvidence(text.slice(quoted)) : undefined
  const prompt = pasted ? text.slice(0, quoted) + pasted.question : text
  if ((quoted !== -1 && !pasted) || command.test(prompt) || /(?:^|\n)[ \t]*(?:\x60{3}|~{3})/.test(prompt) ||
      negative.test(pasted ? withoutLocalDirectives(prompt) : commands)) {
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
    // A URL query or fragment can itself contain a plausible local path.
    for (const [url] of line.matchAll(/(?:https?|file):\/\/[^\s，。；]+/gi)) {
      if (pathMarker.test(url) || /["'\x60][^"'\x60]+\.(?:pdf|csv|tsv)/i.test(url)) return protectedTurn ? problem() : undefined
    }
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
    const folder = /@?["“‘'\x60]((?:[a-z]:[\\/]|\/(?!\/)|\.[\\/])[^"”’'\x60<>|:]+)["”’'\x60]/i.exec(line)
      ?? /@?((?:(?<![\w/\\])[a-z]:[\\/]|(?<![\w:/\\])(?:\/(?!\/)|\.[\\/]))[^"”’'\x60<>|:，。；;]+)(?=$|[，。；])/i.exec(line)
    if (folder) {
      const prefix = trimLabel(line.slice(0, folder.index))
      const path = folder[1]!.trim()
      if ((isPaperLabel(prefix) || importPaper.test(prefix) || folder[0].startsWith('@')) &&
          !/\.[a-z][a-z0-9]{0,7}$/i.test(path) && !/[&$?？]/.test(path) && !fileMention.test(path)) {
        addFile(path, true)
        const suffix = trimLabel(line.slice(folder.index + folder[0].length))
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
    const addRepo = (value: string) => {
      const repo = value.replace(/\.git$/i, '')
      if (repo.split('/').some(part => !part || part === '.' || part === '..')) invalid = true
      else if (request.repositories.length <= 8 &&
          !request.repositories.some(item => item.toLowerCase() === repo.toLowerCase())) request.repositories.push(repo)
      return ' '
    }
    line = line.replace(/https:\/\/github\.com\/([a-z0-9-]+\/[\w.-]+)\/?(?=$|[\s，。；、,;）)])/gi,
      (_, value: string) => addRepo(value))
    // A tracking verb alone also describes source files and dates. Require
    // the GitHub label next to a shorthand repository name.
    line = line.replace(/(?<![a-z0-9_.-])github(?:\s*(?:仓库|倉庫|repo|repository))?[\s:：]+([a-z0-9-]+\/[\w.-]+)(?=$|[\s，。；、,;])/gi,
      (_, value: string) => addRepo(value))
    if (seen.size) {
      if (isPaperLabel(line)) continue
      const caption = /^([^，,。；;]*)[，,。；;]\s*(.*)$/.exec(line)
      if (caption && isPaperLabel(caption[1]!)) line = caption[2]!
    }
    if (line.trim()) fragments.push(line.trim())
  }
  request.question = fragments.join('\n').trim()
  const hasPapers = request.papers.length + request.folders.length > 0
  const hasGitHub = request.repositories.length > 0
  const hasSamples = request.samples.length > 0
  const wantsLibrary = hasPapers && (!request.question || importPaper.test(request.question))
  const wantsFollow = follow.test(request.question)
  const wantsTrial = hasSamples && trialAction.test(prompt)
  if (!enabled && !wantsTrial && (ordinaryTask.test(request.question) ||
      (!wantsLibrary && !(hasGitHub && (!request.question || wantsFollow))))) return protectedTurn ? problem() : undefined
  if (invalid || pathMarker.test(request.question) || fileMention.test(request.question.replace(/https?:\/\/\S+/gi, '')) ||
      (hasSamples && (hasPapers || hasGitHub || pasted))) return problem()
  if (request.papers.length > 64 || request.folders.length > 4 || request.repositories.length > 8 || request.samples.length > 4) {
    return problem('research.assistant.limit')
  }
  if (!hasPapers && !hasGitHub && !hasSamples && !pasted) {
    if (!enabled) return
    if (!reuse) return localOnly ? problem() : { type: 'agent' }
    request.reuse = true
  }
  if (request.question.length > 1024) return problem('research.brainstorm.invalid')
  request.confirmFollow = hasGitHub && !wantsFollow
  request.sync = hasGitHub && !localOnly && (enabled || sync.test(request.question))
  // A command names the sources. Keep any separate research question verbatim.
  if (hasGitHub) request.question = fragments.filter(line => !repositoryCommand.test(line)).join('\n').trim()
  return request
}
