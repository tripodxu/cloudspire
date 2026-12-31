import { withoutLocalDirectives } from './researchLocal.js'

// The public index receives short subject headings, never a transcript. Match
// concepts independently so that unfamiliar combinations need no case rules.
// Prefer precise phrases over their components; preserve order within a tier.
const subjects = [
  'soil moisture|土壤湿度|土壤水分', 'land surface temperature|地表温度|地表气温',
  'sea surface temperature|海表温度|海温|海洋表面温度|sst', 'sea ice|海冰',
  'snow cover|积雪|積雪|雪盖', 'snowmelt|融雪|雪融', 'glacier|冰川|冰河',
  'sea breeze|海陆风|海風|海风', 'urban heat island|城市热岛|热岛|熱島',
  'extreme precipitation|极端降水|極端降水|强降水|暴雨|heavy rainfall|heavy precipitation',
  'tropical cyclone|tropical cyclones|台风|颱風|热带气旋|飓风|typhoon|hurricane',
  'atmospheric river|大气河|大氣河', 'low level jet|低空急流|低层急流',
  'boundary layer|边界层|邊界層|pbl', 'water vapor|水汽|water vapour',
  'moisture transport|水汽输送|水汽輸送', 'wind shear|风切变|風切變',
  'wind speed|风速|風速', 'wind direction|风向|風向', 'solar radiation|太阳辐射|太陽輻射',
  'cloud microphysics|云微物理|雲微物理', 'cloud feedback|云反馈|雲反饋',
  'air quality|空气质量|大气污染|空气污染|air pollution', 'dust storm|沙尘暴|沙塵暴',
  'thunderstorm|雷暴|雷雨', 'lightning|闪电|闪击|雷电|閃電', 'hail|冰雹',
  'tornado|龙卷|龍捲', 'convection|强对流|对流|對流|convective',
  'cyclone|气旋|氣旋', 'monsoon|季风|季風', 'cold wave|寒潮|冷浪',
  'heatwave|高温|热浪|熱浪|heat wave|heatwaves', 'drought|干旱|乾旱|droughts',
  'flood|洪涝|洪水|内涝|flooding|floods', 'evapotranspiration|蒸散|蒸发|evaporation',
  'precipitation|rainfall|降水|降雨|雨量|降雪|snowfall|rain', 'temperature|气温|氣溫|温度|增温|升温|warming',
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
  'weather radar|天气雷达|气象雷达|多普勒雷达', 'radar|雷达|雷達',
  'satellite|卫星|衛星', 'remote sensing|遥感|遙感',
  'data assimilation|资料同化|数据同化|同化', 'bias correction|偏差订正|偏差校正|bias adjustment',
  'ensemble forecast|集合预报|集合預報', 'downscaling|降尺度', 'reanalysis|再分析',
  'era5', 'wrf', 'cmip6', 'cmip5', 'gpm', 'imerg', 'goes', 'modis', 'ecmwf',
  'weather station|气象站|观测站|站点观测', 'radiosonde|探空', 'lidar|激光雷达',
  'machine learning|机器学习|機器學習', 'deep learning|深度学习|深度學習',
  'forecast verification|预报检验|预报评估|forecast evaluation', 'event attribution|事件归因|气候归因',
]

const disciplines = ['meteorology|气象|氣象', 'climate|气候|氣候|climatic', 'hydrology|水文', 'atmosphere|大气|大氣|atmospheric']

function headings(lines: string[]) {
  return lines.map(line => {
    const [term] = line.split('|')
    const aliases = line.split('|').map(alias => /^[a-z0-9]/u.test(alias)
      ? '(?<![a-z0-9_])' + alias.replace(/ /gu, '[ -]') + '(?![a-z0-9_])' : alias)
    return { term: term!, pattern: new RegExp(aliases.join('|'), 'iu') }
  })
}

const fields = headings(subjects)
const tools = headings(methods)
const fallback = headings(disciplines)

function concepts(text: string, candidates: typeof fields) {
  const seen: { term: string; from: number; to: number }[] = []
  for (const { term, pattern } of candidates) {
    const match = pattern.exec(text)
    if (!match) continue
    const from = match.index
    const to = from + match[0].length
    if (!seen.some(item => item.from <= from && item.to >= to)) seen.push({ term, from, to })
  }
  return seen.map(item => item.term)
}

const privateSource = /(?:https?|file):|[/\\@]|\p{Cf}|[<>\x60]|\[[^\]\n]+\]\s*\n|\b(?:password|passwd|token|api[_ -]?key|secret|bearer)\b|(?:^|\s)[\w.-]+\.(?:csv|nc4?|grib2?|tiff?|pdf|py|parquet)\b/iu
const restricted = /(?:别|不|勿|禁止|无需|无需再|無需|不用|不要|请勿|請勿)\s*(?:再|去|做|用|查找?)?(?:在)?(?:公开|外部|网上|对外|联网|外网|上网|新资料|文献检索|搜索|检索|联网搜索|查询外部)|(?:仅|只)(?:用|查|看|在|读|根据|基于|使用)(?:我提供的?|所给|已有|给定|现有|手头|以下|本地|附件)|保密|涉密|不公开|不外传|\b(?:offline|confidential|private data|strictly local|(?:do not|don['’]t|never|no|without) (?:use |perform |run |do )?(?:external|public|online|internet|web|search|look up|new sources))\b/iu
const paperOnly = /(?:只|仅|僅)(?:查|找|看|检索|搜索|要|搜)?(?:论文|文献|文章)|\b(?:papers?|literature|articles?) only\b|\bonly (?:find |search )?(?:papers?|literature|articles?)\b/iu
const repoOnly = /(?:只|仅|僅)(?:查|找|看|检索|搜索|要|搜)?(?:开源)?(?:github|代码|仓库)|\b(?:github|code|repositories) only\b|\bonly (?:find |search )?(?:github|code|repositories)\b/iu

export type ResearchTopics =
  | { status: 'unscoped' | 'restricted' }
  | { status: 'ready'; paper?: string; repository?: string; followUp?: string }

export function researchTopics(question: string): ResearchTopics {
  if (question.length > 8192 || withoutLocalDirectives(question) !== question ||
      privateSource.test(question) || restricted.test(question)) return { status: 'restricted' }
  const text = question.normalize('NFKC')
  if (privateSource.test(text) || restricted.test(text) || withoutLocalDirectives(text) !== text) return { status: 'restricted' }
  const paper = paperOnly.test(text)
  const repo = repoOnly.test(text)
  if (paper && repo) return { status: 'restricted' }
  // An opt-in keyword field can describe topics beyond the seed vocabulary.
  // Delimit the *whole* field and never take words from filenames or payloads.
  const explicit = /(?:^|[，,;；\n])\s*(?:公开检索词|公開檢索詞|public keywords?)\s*:\s*([\p{L}\p{M} -]{2,84})(?=$|[，,;；\n。])/iu.exec(text)?.[1]?.trim()
  const topics = concepts(text, fields)
  const method = concepts(text, tools)
  if (!topics.length && !method.length) topics.push(...concepts(text, fallback))
  if (!topics.length && !method.length && !explicit) return { status: 'unscoped' }
  const primary = explicit ?? [...topics.slice(0, 2), ...method].slice(0, 3).join(' ')
  const code = explicit ?? (method.length ? [...method.slice(0, 2), ...topics] : topics).slice(0, 2).join(' ')
  const subject = explicit ?? topics[0] ?? method[0]!
  const angle = /(?:偏差|不确定|局限|敏感|稳健|bias|robust|uncertain)/iu.test(text)
    ? 'uncertainty' : /(?:机制|机理|原因|归因|mechanism|caus)/iu.test(text) ? 'mechanism' : 'evaluation'
  return {
    status: 'ready',
    paper: repo ? undefined : primary,
    repository: paper ? undefined : code,
    followUp: repo ? undefined : subject + ' ' + angle,
  }
}
