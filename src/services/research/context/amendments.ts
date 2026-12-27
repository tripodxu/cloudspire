// Compare exact identifiers, never substrings of a station or experiment ID.
// A value in a reading can be superseded, but cannot itself rewrite history.
export function* assignmentKeys(text: string) {
  for (const match of text.matchAll(/(?:^|[^a-z0-9_.-])([a-z_][a-z0-9_-]{0,63})\s*=(?![=>])\s*[^\s=,;?!，、；。？！]+/gi)) {
    yield match[1]!.toLowerCase()
  }
}

export type Amendment = { withdrawn: boolean; block: number; start: number; end: number }

const correction = /^(?:(?:请|請)?(?:更正|纠正|糾正|修正)|(?:please\s+)?(?:correct(?:ion)?|revise)\b)\s*[:：]?\s*/i
const withdrawal = /^(?:(?:请|請)?(?:撤销|撤銷|撤回|作废|作廢|废止|取消)|(?:please\s+)?(?:revoke|withdraw|retract|invalidate|cancel)\b)\s*[:：]?\s*([a-z_][a-z0-9_-]{0,63})(?=\s*(?:$|[=,!;，。！；]|\.$))/i
const retracted = /^([a-z_][a-z0-9_-]{0,63})\s*(?:已?作废|已?作廢|已撤销|已撤回)[。！;；]?$/i
const assignment = /^([a-z_][a-z0-9_-]{0,63})\s*=\s*[^\s=,;?!，、；。？！]+[。!！;；]?$/i
const hypothetical = /示例|例子|例如|比如|原文|引用|如果|假[设設定如]|是否|请问|請問|\b(?:if|suppose|assume|assuming|hypothetical|examples?|quotes?|whether)\b/i
const closing: Record<string, string> = {
  '```': '```', '~~~': '~~~', '`': '`', '"': '"', "'": "'", '“': '”', '‘': '’', '「': '」', '『': '』',
}

// Only a standalone directive by a human can supersede an earlier exchange.
// An unqualified assignment applies to its own prompt, not to later turns.
export function amendments(blocks: readonly (string | undefined)[], current: boolean) {
  const result = new Map<string, Amendment>()
  let delimiter: string | undefined
  let announced = false
  let afterColon = false
  for (const [block, raw] of blocks.entries()) {
    if (!raw) continue
    // A period followed by whitespace or the end can finish an English
    // directive. Keep decimal points and the original UTF-16 coordinates.
    for (const part of raw.matchAll(/(?:[^。；;！\r\n.]|\.(?=\S))+(?:[。；;！]|\.(?=\s|$))?/gu)) {
      const text = part[0].trim()
      const continuation = announced
      const quoted = afterColon || !!delimiter
      announced = false
      afterColon = /[:：]$/.test(text) && (!current || hypothetical.test(text))
      // Quoted passages and fenced examples can span sentences and blocks.
      for (const [mark] of text.matchAll(/```|~~~|[`"“”‘’「」『』]|(?<!\w)'|'(?!\w)/g)) {
        delimiter = mark === delimiter ? undefined : delimiter ?? closing[mark]
      }
      if (quoted || delimiter || !text || /^(?: {4}|\t)/.test(part[0]) || /[?？`"'“”‘’「」『』<>]/.test(text)) continue
      const prefix = text.match(correction)?.[0]
      const body = text.slice(prefix?.length ?? 0)
      if (prefix && /^(?:[这這此该該本上前][\p{Script=Han}]{0,12})?[.。:：]?$/u.test(body)) {
        announced = true
        afterColon = false
        continue
      }
      const cancel = text.match(withdrawal) ?? text.match(retracted)
      const change = prefix || continuation ? body.match(assignment) : null
      const key = (cancel?.[1] ?? change?.[1])?.toLowerCase()
      const start = part.index + part[0].length - part[0].trimStart().length
      const span = { withdrawn: !!cancel || text.length > 512, block, start, end: start + text.length }
      if (key) result.set(key, span)
      // A working value in prose or a list shadows this turn only.
      if (current && !hypothetical.test(text)) for (const id of assignmentKeys(text)) result.set(id, span)
    }
  }
  return result
}
