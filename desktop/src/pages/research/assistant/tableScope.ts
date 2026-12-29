// Route incomplete declarations to the local parser too. Never infer an
// accepted code, normalize a literal flag or resolve a timestamp here.
const qualityField = /(?:[质質]控|[质質]量(?:控制|[标標][记記志]|[码碼]|[筛篩][选選]|[过過][滤濾])|品[质質](?:管理|[标標][记記志]|[码碼]|[筛篩][选選]|フラグ|コード|合格)|품질\s*(?:플래그|코드|필터)|(?:\b|_)(?:qc|qf|flag|quality)(?:[ _-]?(?:flag|code|control|filter))?s?\b)/iu
const restriction = /[只仅僅](?:看|取|留|[选選]|保留|接受|使用|[纳納]入)|[筛篩][选選]|[过過][滤濾]|清除|重置|取消|合格|通[过過]|允[许許]|のみ|だけ|解除|초기화|해제|만(?:\s|$)|\b(?:only|keep|include|accept|allow|filter|reset|clear|passed?|valid|good)\b/iu
const declaration = new RegExp(qualityField.source + String.raw`(?:[标標][志记記]|[码碼列])?\s*(?:[:：=<>≤≥≠!]|[为為是]|\b(?:is|in|equals?)\b)`, 'iu')

export function requestsQuality(text: string): boolean {
  return declaration.test(text) || (qualityField.test(text) && restriction.test(text))
}

const date = /\d{4}-\d{1,2}-\d{1,2}/u
const interval = /[从從]|起[止点點]|[终終][点點]|[变變]化|[变變]幅|[增降]幅|[时時]段|[时時]刻差|[→〜]|から|まで|부터|까지|\b(?:from|between|delta|change|endpoints?)\b/iu

export function requestsTimeChange(text: string): boolean {
  const first = date.exec(text)
  // A single trial end timestamp does not define an endpoint comparison.
  if (!first) return /(?:起止[时時]刻|[时時]段|[两兩][个個]?[时時]刻|[两兩]端[点點])(?:的)?(?:差[值分]|[变變]化)|\b(?:endpoint|time[- ]interval) (?:difference|change)\b/iu.test(text)
  const rest = text.slice(first.index + first[0].length)
  return interval.test(text) || date.test(rest) || /^(?:T[\d:Z+.-]*)?\s*(?:到|至|to\b)/iu.test(rest)
}
