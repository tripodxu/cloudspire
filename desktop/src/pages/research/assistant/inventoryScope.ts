// Keep an inventory question attached to the visible, read-only result.
// Match a literal field, never a pattern supplied by the file, and avoid
// taking a short identifier from the middle of another identifier.
const token = /[a-z0-9_]/i
function mentionsField(text: string, field: string) {
  const name = field.toLowerCase()
  if (!name) return false
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
    if (token.test(name[0]!) && token.test(text[at - 1] ?? '')) continue
    if (token.test(name[name.length - 1]!) && token.test(text[at + name.length] ?? '')) continue
    // Do not take English articles or prepositions for a short field label.
    if (/^(?:a|an|the|of|in|to|on|by|is|it)$/.test(name) && /^\s+[a-z]/.test(text.slice(at + name.length))) continue
    return true
  }
  return false
}

const subject = /(?:[这這那](?:[个個份张張些组組批])?|[刚剛]才|上述|上面|[当當]前|已[选選])的?\s*(?:文件|[档檔]案|[数數][据據](?:集)?|清[单單]|[变變]量|[维維]度|[观觀][测測]|表(?:[头頭格]|(?!示))|字段|[栏欄]位|列)|\b(?:this|these|that|those|current|previous|selected|above)\s+(?:files?|data(?:sets?)?|inventor(?:y|ies)|headers?|tables?|columns?|fields?|dimensions?|variables?)\b|この(?:ファイル|変数|データ)|이\s*(?:파일|변수|데이터)/iu
const structure = /[单單]位|[维維]度|[变變]量|字段|列名|[几幾哪]列|[栏欄]位|表[头頭]|[时時][间間]|[范範][围圍]|覆[盖蓋]|坐[标標]|[历曆]法|缺[测測失]|均[值方]|平均|比[较較]|[统統][计計]|[数數]值|值是|偏[高低]|[异異]常|[计計]算|[质質]量|[质質]控|\b(?:units?|variables?|dimensions?|coordinates?|columns?|fields?|headers?|metadata|values?|available|cover(?:age)?|range|calendar|missing|mean|average|compare|calculate|statistics?|quality)\b|単位|次元|変数|단위|차원|변수/iu
const shortQuery = /^(?:[还還]?有(?:哪些|多少|[几幾])[个個]?|[请請]?(?:列[出举舉]|查看|[显顯]示))?(?:[时時][间間](?:[范範][围圍]|[轴軸])|[变變]量|[维維]度|表[头頭]|列名?|字段|[单單]位)(?:呢|有哪些|是什[么麼])?[?？。!！]?$|^(?:(?:what|which)(?: is| are)? (?:the )?|how many |show (?:the )?|list )?(?:time range|time coverage|variables|dimensions|columns|headers|units)(?: are available)?[?.!]?$/iu

export function inventoryQuestion(text: string, fields: readonly string[]) {
  const question = text.trim().toLowerCase()
  if (subject.test(question) || shortQuery.test(question)) return true
  const asks = structure.test(question)
  return fields.some(name => (asks || question === name.toLowerCase() || /[a-z][_\d]/i.test(name)) &&
    mentionsField(question, name))
}

// Keep all fields accessible, with original ordering inside both groups.
export function inventoryGroups<T>(
  rows: T[], limit: number, names: readonly (string | { name: string })[], question?: string,
) {
  const text = question?.toLowerCase()
  if (text) {
    const matches = names.map(field => mentionsField(text, typeof field === 'string' ? field : field.name))
    if (matches.some(Boolean)) return {
      shown: rows.filter((_, i) => matches[i]),
      rest: rows.filter((_, i) => !matches[i]),
    }
  }
  return { shown: rows.slice(0, limit), rest: rows.slice(limit) }
}
