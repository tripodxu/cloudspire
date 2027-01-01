// Keep identifiers literal. Station names, coordinate boxes, ranges, exclusions,
// aliases and incomplete lists cannot be translated into exact membership.
const label = /(?:[气氣]象|[观觀][测測]|[监監][测測]|[测測])?站[点點]?(?:[号號]|[编編][号號]|代[码碼])?|\b(?:stations?|sites?)(?:[ _-]+(?:ids?|codes?))?\b/giu
const repeatedLabel = new RegExp('^(?:' + label.source + String.raw`)\s*(?:[:=#为為]\s*)?`, 'iu')
const code = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}(?![\w+:/-]|\.[\w.])/u
const separator = /^\s*(?:(?:,\s*)?\band\b|、|,|和|[与與]|以及|及)\s*/iu
const measurement = /^(?:MAE|RMSE|MSE|BIAS|T|F\d{1,3}|[0-9]+(?:h|m|d|min|km|hPa|Pa|Z)|UTC|GMT|WIND|TEMPERATURE|PRECIPITATION|RAIN|TEMP|SPEED|ERRORS?|FORECASTS?|DATA|RECORDS?|SCORES?|ID|IDS|NAME)$/iu

function identifier(text: string) {
  const id = code.exec(text)?.[0]
  if (!id || measurement.test(id) || !(/\d/u.test(id) || /^[A-Z]{2,}$/u.test(id))) return
  // Keep duration and date expressions intact for the clock checks.
  if (/^\d{4}-\d/u.test(id) || /^\d{8}T?\d{0,6}Z?$/u.test(id) ||
      /^\s*(?:[年月日天米]|小[时時]|分[钟鐘]|\b(?:h|hrs?|hours?|m|minutes?|km|Pa|hPa|days?|UTC|GMT)\b)/iu.test(text.slice(id.length))) return
  return id
}

// Only an isolated grouping clause is metadata. A named area or spatial
// filter must survive parsing so it cannot turn into a full-network score.
export function withoutRegionGroup(text: string) {
  return text.replace(/(^|[,，。;；!！?？\n])\s*(?:[请請]?按(?:照)?[区區]域(?:分[组組]|整[组組]留出)|(?:please )?(?:group(?:ed)? by|leave out each) regions?[.]?)\s*(?=$|[,，。;；!！?？\n])/iu, '$1')
}

export function stationSelection(question: string) {
  const text = withoutRegionGroup(question.normalize('NFKC'))
  for (const match of text.matchAll(label)) {
    const first = match.index + match[0].length
    let rest = text.slice(first).replace(/^\s*(?:[:=#为為]\s*)?/u, '')
    let id = identifier(rest)
    if (!id) continue
    const ids: string[] = []
    while (id) {
      ids.push(id)
      rest = rest.slice(id.length)
      const join = separator.exec(rest)?.[0]
      if (!join) break
      const tail = rest.slice(join.length).replace(repeatedLabel, '')
      id = identifier(tail)
      if (!id) {
        if (join.trim() === ',' && /^\s*(?:[核复複查计計比]|(?:and\s+)?(?:check|verify|compare)\b)/iu.test(tail)) {
          rest = tail
          break
        }
        return
      }
      rest = tail
    }
    // An incomplete request must never silently shrink to the members
    // already recognized. The remaining scope still gets its own checks.
    if (new Set(ids).size !== ids.length ||
        /^\s*(?:[或至到及等、,~–—&+/]|[还還另]有|[a-z\d_]*\d|\b(?:and|or|to|through|except|excluding|plus|vs|versus|etc)\b)/iu.test(rest) ||
        /[区區]域|地[区區]|\b(?:region|area|except|excluding)\b/iu.test(rest)) return
    return { ids, rest: text.slice(0, match.index) + ' ' + rest }
  }
}

export function sameStations(selected?: readonly string[], requested?: readonly string[]) {
  if (!selected || !requested) return selected === requested
  const membership = new Set(selected)
  return membership.size === requested.length && requested.every(id => membership.has(id))
}
