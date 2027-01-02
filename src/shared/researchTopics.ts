import { withoutLocalDirectives } from './researchLocal.js'

// The public index receives short subject headings, never a transcript. Match
// concepts independently so that unfamiliar combinations need no case rules.
// Prefer precise phrases over their components; preserve order within a tier.
const subjects = [
  'soil moisture|土壤湿度|土壤水分', 'land surface temperature|地表温度|地表气温',
  'sea surface temperature|海表温度|海温|海洋表面温度|sst', 'sea ice|海冰',
  'snow cover|积雪|snowpack|積雪|雪盖', 'snowmelt|融雪|雪融', 'glacier|冰川|冰河',
  'sea breeze|海陆风|海風|海风', 'urban heat island|城市热岛|热岛|熱島',
  'extreme precipitation|极端降水|極端降水|强降水|强降雨|极端降雨|暴雨|heavy rainfall|heavy precipitation',
  'tropical cyclone|tropical cyclones|台风|颱風|热带气旋|飓风|typhoon|hurricane',
  'extratropical cyclone|温带气旋|溫帶氣旋|extratropical cyclones',
  'cold front|冷锋|冷鋒|cold fronts', 'warm front|暖锋|暖鋒|warm fronts',
  'stationary front|静止锋|滞留锋|滯留鋒|stationary fronts|quasi stationary front',
  'meiyu|梅雨|mei yu', 'subtropical high|副热带高压|副熱帶高壓|副高|wpsh|wnpsh',
  'atmospheric blocking|大气阻塞|阻塞高压|阻塞高壓|blocking high', 'rossby wave|罗斯贝波|羅斯貝波|rossby waves',
  'jet stream|高空急流|西风急流|西風急流|急流|jet streams',
  'air sea interaction|海气相互作用|海氣相互作用|海气耦合|air sea interactions|air sea coupling',
  'madden julian oscillation|马登朱利安振荡|马登-朱利安振荡|mjo',
  'pacific decadal oscillation|太平洋年代际振荡|太平洋年代际涛动|pdo',
  'north atlantic oscillation|北大西洋涛动|北大西洋振荡|nao',
  'mesoscale convective system|中尺度对流系统|中尺度對流系統|mesoscale convective systems|mcs',
  'squall line|飑线|颮線|squall lines', 'supercell|超级单体|超級單體|supercells',
  'cold pool|冷池|cold pools', 'convective available potential energy|对流有效位能|对流可用位能|cape',
  'geopotential height|位势高度|位勢高度|geopotential heights',
  'potential vorticity|位涡|位渦|位势涡度|位勢渦度', 'vorticity|涡度|渦度',
  'vertical velocity|垂直速度|垂直运动|垂直運動|vertical motion',
  'moisture convergence|水汽辐合|水汽通量辐合|水汽輻合|moisture flux convergence',
  'rainfall intensity|雨强|雨強|降雨强度|降水强度|precipitation intensity|rainfall rate|rain rate',
  'atmospheric river|大气河|大氣河', 'low level jet|低空急流|低层急流',
  'boundary layer|边界层|邊界層|pbl', 'water vapor|水汽|water vapour',
  'moisture transport|水汽输送|水汽輸送', 'wind shear|风切变|風切變',
  'wind speed|风速|風速', 'wind direction|风向|風向', 'solar radiation|太阳辐射|太陽輻射',
  'cloud microphysics|云微物理|雲微物理', 'cloud feedback|云反馈|雲反饋',
  'air quality|空气质量|大气污染|空气污染|air pollution', 'dust storm|沙尘暴|沙塵暴',
  'thunderstorm|雷暴|雷雨|thunderstorms', 'lightning|闪电|闪击|雷电|閃電', 'hail|冰雹',
  'frost|霜冻|霜凍|初霜|早霜|晚霜|结霜', 'freezing rain|冻雨|凍雨', 'blizzard|暴风雪|暴雪',
  'snowfall|降雪', 'flash flood|山洪|暴涨洪水', 'storm surge|风暴潮|風暴潮',
  'tornado|龙卷|龍捲', 'convection|强对流|对流|對流|convective',
  'cyclone|气旋|氣旋', 'monsoon|季风|季風', 'cold wave|寒潮|冷浪',
  'heatwave|高温|热浪|熱浪|heat wave|heatwaves', 'drought|干旱|乾旱|droughts',
  'flood|洪涝|洪水|内涝|flooding|floods', 'evapotranspiration|蒸散|蒸发|evaporation',
  'precipitation|rainfall|降水|降雨|雨量|rain', 'temperature|气温|氣溫|温度|溫度',
  'warming|增温|增溫|升温|升溫|变暖|變暖', 'cooling|降温|降溫|冷却', 'feedback|反馈|反饋|回饋',
  'humidity|湿度|濕度', 'visibility|能见度|能見度', 'aerosol|气溶胶|氣溶膠|aerosols',
  'radiation|辐射|輻射|radiative', 'ozone|臭氧', 'clouds|云量|云层|云滴|云团|cloud',
  'fog|雾|霧', 'haze|霾', 'wind|风场|风力|阵风|大风|winds',
  'air pressure|气压|氣壓', 'turbulence|湍流|乱流', 'atmospheric circulation|大气环流|环流|環流',
  'teleconnection|遥相关|遙相關', 'enso|厄尔尼诺|拉尼娜|el nino|la nina',
  'ocean|海洋|海流', 'runoff|径流|徑流', 'climate change|气候变化|氣候變化|气候变暖',
  'extreme weather|极端天气|極端天氣|极端事件', 'weather prediction|气象预报|天气预报|数值预报|weather forecasting|nwp',
]

const methods = [
  'nowcasting|临近预报|临近预警|短临|臨近預報|nowcast',
  'radar reflectivity|雷达反射率|雷达反射因子|雷達反射率',
  'weather radar|天气雷达|气象雷达|多普勒雷达', 'radar|雷达|雷達',
  'satellite|卫星|衛星', 'remote sensing|遥感|遙感',
  'data assimilation|资料同化|数据同化|同化', 'bias correction|偏差订正|偏差校正|bias adjustment',
  'ensemble forecast|集合预报|集合預報', 'downscaling|降尺度', 'reanalysis|再分析',
  'era5', 'wrf', 'cmip6', 'cmip5', 'gpm', 'imerg', 'goes', 'modis', 'ecmwf',
  'weather station|气象站|观测站|站点观测', 'radiosonde|探空', 'lidar|激光雷达',
  'machine learning|机器学习|機器學習', 'deep learning|深度学习|深度學習',
  'forecast verification|预报检验|预报评估|forecast evaluation', 'event attribution|事件归因|气候归因',
  'sensitivity analysis|敏感性分析', 'uncertainty quantification|不确定性量化', 'ensemble spread|集合离散度',
  'regional climate model|区域气候模式|rcm', 'large eddy simulation|大涡模拟|大渦模擬',
]

const disciplines = ['meteorology|气象|氣象', 'climate|气候|氣候|climatic', 'hydrology|水文', 'atmosphere|大气|大氣|atmospheric']

function headings(lines: string[]) {
  return lines.map(line => {
    const variants = line.split('|')
    const [term] = variants
    const aliases = variants.map(alias => /^[a-z0-9]/u.test(alias)
      ? '(?<![a-z0-9_])' + alias.replace(/ /gu, '[ ‐‑–-]') + '(?![a-z0-9_])' : alias)
    return { term: term!, variants, pattern: new RegExp(aliases.join('|'), 'giu') }
  })
}

const specific = headings([...subjects, ...methods])
const methodTerms = new Set(specific.slice(subjects.length).map(row => row.term))
const fallback = headings(disciplines)
const localTerms = new Map([...specific, ...fallback].map(row => [row.term, row.variants]))

export function researchConceptAliases(term: string): string[] {
  const [name, ...others] = localTerms.get(term) ?? []
  if (!name) return []
  const chinese = others.find(t => /\p{Script=Han}/u.test(t))
  const english = others.find(t => /^[a-z]/u.test(t))
  return [...new Set([name, ...(chinese ? [chinese] : []), ...(english ? [english] : []), ...others])]
}

// An abbreviation can also be a name, an English word or a software API.
// Public lookup needs another subject or a second distinct initialism.
const ambiguous = /^(?:cape|mcs|pdo|nao|goes)$/iu
const general = new Set(['feedback', 'machine learning', 'deep learning', 'sensitivity analysis', 'uncertainty quantification'])

// Repositories often use initialisms. Keep the full name when there is
// no second topic for context, and always use full headings for papers.
function repositoryQuery(headings: string[]) {
  if (headings.length < 2) return headings.join(' ')
  return headings.map(term => localTerms.get(term)?.find(alias =>
    /^(?:sst|mjo|pdo|nao|mcs|cape)$/u.test(alias))?.toUpperCase() ?? term).join(' ')
}

function concepts(text: string, candidates: typeof specific, publicLookup = false) {
  const spans: { term: string; from: number; to: number; short: boolean }[] = []
  for (const { term, pattern } of candidates) {
    let match
    while ((match = pattern.exec(text))) {
      const short = publicLookup && ambiguous.test(match[0])
      if (short && match[0] !== match[0].toUpperCase()) continue
      spans.push({ term, from: match.index, to: match.index + match[0].length, short })
    }
  }
  if (!spans.length) return []
  // Suppress a constituent only at its own location. In “SST and air
  // temperature” the second temperature is an independent variable.
  const seen = new Set<string>()
  const initials = new Set<string>()
  let grounded = false
  let end = -1
  for (const hit of spans.sort((a, b) => a.from - b.from || b.to - a.to)) {
    if (hit.to <= end) continue
    end = hit.to
    seen.add(hit.term)
    if (hit.short) initials.add(hit.term)
    else if (!general.has(hit.term)) grounded = true
  }
  if (publicLookup && !grounded && initials.size < 2) return []
  return candidates.filter(item => seen.has(item.term)).map(item => item.term)
}

// Canonical headings for matching translated filenames and catalog metadata.
// Local text is only matched against known concepts, never returned verbatim.
export function researchConcepts(text: string): string[] {
  const value = text.normalize('NFKC')
  const named = concepts(value, specific)
  return named.length ? named : concepts(value, fallback)
}

// A verification request may name an event or a second physical quantity
// alongside a search method. Do not drop the event merely because its
// broader constituent (e.g. precipitation) also has a dictionary entry.
export function researchSubjects(text: string): string[] {
  return concepts(text.normalize('NFKC'), specific).filter(term =>
    (!methodTerms.has(term) && !general.has(term) && term !== 'weather prediction') ||
    term === 'radar reflectivity' || term === 'ensemble spread')
}

// Mask only the separator of an unquoted numeric rate for source detection.
// Never use this projection as a question, a search term or a path. A second
// unexplained slash makes the whole input ambiguous, including mixed paths.
const rate = /(?:^|[\s\p{Script=Han}，。；、：！？,;:!?（(=≥≤≈±])[0-9０-９]{1,8}(?:[.．][0-9０-９]{1,8})?[\p{Zs}\t]*(?:(?:mm|cm|km|m)[/／](?:s|min|h|hr|day|d)|(?:毫米|厘米|千米|公里|米)[/／](?:秒|分[钟鐘]|小[时時]|日|天))(?=$|[\s\p{Script=Han}，。；、：！？,;:!?）)]|\.(?=\s|$))/giu
const quotedSlash = /["'“‘「『\x60][^"'“”‘’「」『』\x60\r\n]*[/／]/u
const locationCue = /(?:^|[^\w])[a-z][:：]|目[录錄]|文件|資料夾|[资資]料(?:都)?(?:放)?在|(?:路[径徑]|\bpath)\s*[:：]|\b(?:folder|directory|files?|filename)\b/iu

export function withoutMeasurementSlash(text: string): string {
  if (!/[/／]/u.test(text) || quotedSlash.test(text) || locationCue.test(text)) return text
  const masked = text.replace(rate, value => value.replace(/[/／]/u, ' '))
  return /[/／\\＼]/u.test(masked) ? text : masked
}

const privateSource = /(?:https?|file):|[/\\@]|\p{Cf}|[<>\x60]|\[[^\]\n]+\]\s*\n|\b(?:password|passwd|token|api[_ -]?key|secret|bearer)\b|(?:^|\s)[\w.-]+\.(?:csv|nc4?|grib2?|tiff?|pdf|py|parquet)\b/iu
const restricted = /(?:别|不|勿|禁止|无需|无需再|無需|不用|不要|请勿|請勿)\s*(?:再|去|做|用|查找?)?(?:在)?(?:公开|外部|网上|对外|联网|外网|上网|新资料|文献检索|搜索|检索|联网搜索|查询外部)|(?:仅|只)(?:用|查|看|在|读|根据|基于|使用)(?:我提供的?|所给|已有|给定|现有|手头|以下|本地|附件)|保密|涉密|不公开|不外传|\b(?:offline|confidential|private data|strictly local|(?:do not|don['’]t|never|no|without) (?:use |perform |run |do )?(?:external|public|online|internet|web|search|look up|new sources))\b/iu
// These preferences govern the local catalog and public lookups alike. They
// narrow existing grants; a source preference never authorizes a connection.
function sourceRules(zh: string, en: string) {
  const action = '(?:查找?|找|看|[检檢]索|搜[索尋]?|要|[读讀]|使用|用|参考|[访訪][问問])?\\s*(?:公开的?|公開的?)?'
  const target = '(?:' + zh + '|\\b(?:' + en + ')\\b)'
  const only = new RegExp('(?:只|仅|僅)限?\\s*' + action + target +
    '|\\b(?:(?:' + en + ') only|only (?:(?:find|use|search(?: for)?|read) )?(?:' + en + '))\\b', 'iu')
  const skip = new RegExp('(?:不(?:要|用|必|需要|允许)?|[别別]|勿|禁止|[无無]需|跳[过過]|排除)\\s*' + action + target +
    '|\\b(?:skip|ignore|exclude|no|without|do not|don[’\']t|never) (?:(?:find|use|search(?: for)?|read|check) )?(?:' + en + ')\\b', 'iu')
  return { only, skip }
}

const documents = sourceRules('[论論]文|文[献獻]|文章', 'papers?|literature|articles?')
const software = sourceRules('(?:[开開]源)?(?:github|代[码碼]|[仓倉][库庫])', 'github|code|repos?|repositor(?:y|ies)')

// Keep quoted search terms intact when discarding source selectors locally.
const selector = new RegExp([documents.skip, software.skip, documents.only, software.only]
  .map(rule => rule.source).join('|'), 'giu')
const literal = /("[^"\n]{1,96}"|“[^”\n]{1,96}”|「[^」\n]{1,96}」|\x60[^\x60\n]{1,96}\x60|(?<!\w)'[^'\n]{1,96}'(?!\w))/gu

export function hasResearchLiteral(question: string) {
  return question.normalize('NFKC').search(literal) >= 0
}

export function withoutResearchSourceScope(question: string) {
  return question.normalize('NFKC').split(literal)
    .map((part, i) => i % 2 ? part : part.replace(selector, ' ')).join('')
}

export function researchSourceScope(question: string) {
  const text = question.normalize('NFKC').replace(literal, ' ').toLowerCase().replace(/\s+/gu, ' ')
  return {
    papers: !software.only.test(text) && !documents.skip.test(text),
    repositories: !documents.only.test(text) && !software.skip.test(text),
  }
}

// A second public index is optional, even with an active paper grant. Do
// not expand a source restriction, a keyword-only search or a private study.
// This check only narrows discovery. It never makes a question public.
export function allowsCitationTrail(question: string) {
  const text = question.normalize('NFKC').replace(/\s+/gu, ' ')
  return !/(?:[仅僅只]|限[于於定]|保密|私[有密人]|[内內]部|排除|禁止|跳[过過]|[无無]需|不(?:再|必|用|要|[许許]|准|可|允[许許]|得|追|[扩擴]|[发發]|向)|[别別勿]|[网網]站|站[点點]限定)|\b(?:only|solely|exclusively|restricted|private|internal|exclude|except|skip|without|avoid|never|no|not|don['’]t|site)\b/iu.test(text) &&
    !/(?:crossref|arxiv|openalex|semanticscholar|semantic scholar|pubmed|google scholar|web of science|scopus|知网|万方)/iu.test(text)
}

export type ResearchTopics =
  | { status: 'unscoped' | 'restricted' }
  | { status: 'ready'; paper?: string; repository?: string; followUp?: string }

export function researchTopics(question: string): ResearchTopics {
  if (question.length > 8192 || withoutLocalDirectives(question) !== question ||
      privateSource.test(withoutMeasurementSlash(question)) || restricted.test(question)) return { status: 'restricted' }
  const text = question.normalize('NFKC')
  if (privateSource.test(withoutMeasurementSlash(text)) || restricted.test(text) || withoutLocalDirectives(text) !== text) return { status: 'restricted' }
  const { papers, repositories } = researchSourceScope(text)
  if (!papers && !repositories) return { status: 'restricted' }
  // An opt-in keyword field can describe topics beyond the seed vocabulary.
  // Delimit the *whole* field and never take words from filenames or payloads.
  const explicit = /(?:^|[，,;；\n])\s*(?:公开检索词|公開檢索詞|public keywords?)\s*:\s*([\p{L}\p{M} -]{2,84})(?=$|[，,;；\n。])/iu.exec(text)?.[1]?.trim()
  const named = concepts(text, specific, true)
  const topics = named.filter(term => !methodTerms.has(term))
  const method = named.filter(term => methodTerms.has(term))
  if (!topics.length && !method.length) topics.push(...concepts(text, fallback))
  if (!topics.length && !method.length && !explicit) return { status: 'unscoped' }
  const primary = explicit ?? [...topics.slice(0, method.length ? 2 : 3), ...method].slice(0, 3).join(' ')
  const code = explicit ?? repositoryQuery([...method, ...topics].slice(0, 2))
  const subject = explicit ?? [...topics, ...method].slice(0, 2).join(' ')
  const angle = /(?:偏差|不确定|局限|敏感|稳健|bias|robust|uncertain)/iu.test(text)
    ? 'uncertainty' : /(?:机制|机理|原因|归因|mechanism|caus)/iu.test(text) ? 'mechanism' : 'evaluation'
  return {
    status: 'ready',
    paper: papers ? primary : undefined,
    repository: repositories ? code : undefined,
    followUp: papers ? subject + ' ' + angle : undefined,
  }
}
