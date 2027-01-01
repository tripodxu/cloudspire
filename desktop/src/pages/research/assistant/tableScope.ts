// Route incomplete declarations to the local parser too. Never infer an
// accepted code, normalize a literal flag or resolve a timestamp here.
const qualityField = /(?:[质質]控|[质質]量(?:控制|[标標][记記志]|[码碼]|[筛篩][选選]|[过過][滤濾])|品[质質](?:管理|[标標][记記志]|[码碼]|[筛篩][选選]|フラグ|コード|合格)|품질\s*(?:플래그|코드|필터)|(?:\b|_)(?:qc|qf|flag|quality)(?:[ _-]?(?:flag|code|control|filter))?s?\b)/iu
const restriction = /[只仅僅](?:看|取|留|[选選]|保留|接受|使用|[纳納]入)|[筛篩][选選]|[过過][滤濾]|清除|重置|取消|合格|通[过過]|允[许許]|のみ|だけ|解除|초기화|해제|만(?:\s|$)|\b(?:only|keep|include|accept|allow|filter|reset|clear|passed?|valid|good)\b/iu
const declaration = new RegExp(qualityField.source + String.raw`(?:[标標][志记記]|[码碼列])?\s*(?:[:：=<>≤≥≠!]|[为為是]|\b(?:is|in|equals?)\b)`, 'iu')

export function requestsQuality(text: string): boolean {
  return declaration.test(text) || (qualityField.test(text) && restriction.test(text))
}

const date = /\d{4}-\d{1,2}-\d{1,2}/u
export const exactStamp = /\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)/iu
// Identify malformed point requests as well as executable ones. An exact
// operation is parsed separately, only after a local table has been selected.
const pointLabel = /\d{4}-\d{1,2}-\d{1,2}(?:[T ]\d{1,2}:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)?)?/iu
const arithmetic = /[减減加乘]|除以|相除|之[差和比积積]|的和|[差比]值|模[长長]|方位角|[来來去]向|[东東北]向分量|[−×÷*^]|\s[-+/]\s|[\p{L}_]\s*\+\s*[\p{L}_]|\b(?:difference|subtract|minus|sum|plus|ratio|divide[ds]?|product|times|multiplied|multiply|magnitude|norm|bearing|azimuth|direction|hypot)\b/iu

export function requestsPoint(text: string, scope: 'table' | 'forecasts' = 'table') {
  const stamp = pointLabel.exec(text) ?? /(?:同一[时時]刻|\bsame (?:time|instant)\b|\d{1,2}:\d\d(?::\d\d)?)/iu.exec(text)
  if (!stamp || date.test(text.slice(stamp.index + stamp[0].length))) return false
  // A sign inside the zone or a date separator is never a data operator.
  const rest = text.slice(0, stamp.index) + ' ' + text.slice(stamp.index + stamp[0].length)
  // A dated score of two forecasts is still a whole-sample comparison.
  // Keep literal arithmetic in the point reader, including in a mixed request.
  return arithmetic.test(rest) || (scope === 'table' && !/(?:截至|截止|\bend(?:ing)?\b|終了|종료)/iu.test(rest) &&
    /比[较較]|[对對]比|平均|均值|[误誤]差|\b(?:compare|average|mean|mae|rmse)\b/iu.test(rest))
}

export function qualityColumn(name: string) {
  return qualityField.test(name)
}

const interval = /[从從]|起[止点點]|[终終][点點]|[变變]化|[变變]幅|[增降]幅|[时時]段|[时時]刻差|[→〜]|から|まで|부터|까지|\b(?:from|between|delta|change|endpoints?)\b/iu

export function requestsTimeChange(text: string): boolean {
  const first = date.exec(text)
  // A single trial end timestamp does not define an endpoint comparison.
  if (!first) return /(?:起止[时時]刻|[时時]段|[两兩][个個]?[时時]刻|[两兩]端[点點])(?:的)?(?:差[值分]|[变變]化)|\b(?:endpoint|time[- ]interval) (?:difference|change)\b/iu.test(text)
  const rest = text.slice(first.index + first[0].length)
  return interval.test(text) || date.test(rest) || /^(?:T[\d:Z+.-]*)?\s*(?:到|至|to\b)/iu.test(rest)
}
