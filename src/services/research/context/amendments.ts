// Compare exact identifiers, never substrings of a station or experiment ID.
// A value in a reading can be superseded, but cannot itself rewrite history.
export function* assignmentKeys(text: string) {
  for (const match of text.matchAll(/(?:^|[^a-z0-9_.-])([a-z_][a-z0-9_-]{0,63})\s*=(?![=>])\s*[^\s=,;?!，、；。？！]+/gi)) {
    yield match[1]!.toLowerCase()
  }
}

export type Amendment = { withdrawn: boolean; block: number; start: number; end: number }
type Directive = 'correct' | 'withdraw'

const correction = /^(?:(?:请|請)?(?:更正|纠正|糾正|修正)|(?:please\s+)?(?:correct(?:ion)?|revise)\b)\s*[:：]?\s*/i
const withdrawal = /^(?:(?:请|請)?(?:撤销|撤銷|撤回|作废|作廢|废止|取消)|(?:please\s+)?(?:revoke|withdraw|retract|invalidate|cancel)\b)\s*[:：]?\s*/i
const retracted = /^([a-z_][a-z0-9_-]{0,63})\s*(?:已?作废|已?作廢|已撤销|已撤回)[。！;；]?$/i
const bareKey = /^([a-z_][a-z0-9_-]{0,63})[.。!！;；]?$/i
// Allow a separate unit only after a numeric value. Free prose following
// an assignment does not make the statement a lasting decision.
const assignment = /^([a-z_][a-z0-9_-]{0,63})\s*=\s*(?:[^\s=,;?!，、；。？！]+|[+-]?(?:\d+(?:\.\d+)?|\.\d+)\s+(?:[cmk]?m(?:\/(?:s|h))?|h?Pa|K|°C|degC|%|h|min|s))[.。!！;；]?$/i
const hypothetical = /示例|例子|例如|比如|原文|引用|如果|除非|若|假[设設定如]|是否|请问|請問|\b(?:if|unless|provided|suppose|assume|assuming|hypothetical|examples?|quotes?|whether)\b/i
const closing: Record<string, string> = {
  '```': '```', '~~~': '~~~', '`': '`', '"': '"', "'": "'", '“': '”', '‘': '’', '「': '」', '『': '』',
}

// Only a standalone directive by a human can supersede an earlier exchange.
// An unqualified assignment applies to its own prompt, not to later turns.
export function amendments(blocks: readonly (string | undefined)[], current: boolean) {
  const result = new Map<string, Amendment>()
  let delimiter: string | undefined
  let announced: Directive | undefined
  let afterColon = false
  for (const [block, raw] of blocks.entries()) {
    if (!raw) continue
    // A period followed by whitespace or the end can finish an English
    // directive. Keep decimal points and the original UTF-16 coordinates.
    for (const part of raw.matchAll(/(?:[^。；;！\r\n.]|\.(?=\S))+(?:[。；;！]|\.(?=\s|$))?/gu)) {
      const text = part[0].trim()
      const continuation: Directive | undefined = announced
      const quoted = afterColon || !!delimiter
      announced = undefined
      afterColon = /[:：]$/.test(text) && (!current || hypothetical.test(text))
      // Quoted passages and fenced examples can span sentences and blocks.
      for (const [mark] of text.matchAll(/```|~~~|[`"“”‘’「」『』]|(?<!\w)'|'(?!\w)/g)) {
        delimiter = mark === delimiter ? undefined : delimiter ?? closing[mark]
      }
      if (quoted || delimiter || !text || /^(?: {4}|\t)/.test(part[0]) || /[?？`"'“”‘’「」『』<>]/.test(text)) continue
      if (hypothetical.test(text)) continue
      const prefix = text.match(correction)?.[0]
      const cancel = text.match(withdrawal)?.[0]
      const body = text.slice(prefix?.length ?? cancel?.length ?? 0)
      if (prefix && /^(?:[这這此该該本上前][\p{Script=Han}]{0,12})?[.。:：]?$/u.test(body)) {
        announced = 'correct'
        afterColon = false
        continue
      }
      const start = part.index + part[0].length - part[0].trimStart().length
      const end = start + text.length
      const directive: Directive | undefined = prefix ? 'correct' : cancel ? 'withdraw' : continuation
      if (directive) {
        // A later withdrawal of one sibling must not leak through another
        // key's replacement. Each citation stays at its original offsets.
        const withdrawn = directive === 'withdraw'
        const entries: [string, Amendment][] = []
        let offset = end - body.length
        for (const item of body.split(/[,，、]/u)) {
          const value = item.trim()
          const key = (value.match(assignment) ?? (withdrawn ? value.match(bareKey) : null))?.[1]
          if (!key) {
            // A withdrawal may include an explanation after the named key.
            // A correction list must consist entirely of assignments.
            if (!withdrawn) entries.length = 0
            break
          }
          const from = entries.length ? offset + item.length - item.trimStart().length : start
          const to = offset + item.trimEnd().length
          entries.push([key.toLowerCase(), { withdrawn: withdrawn || to - from > 512, block, start: from, end: to }])
          offset += item.length + 1
        }
        for (const [key, span] of entries) result.set(key, span)
        if (entries.length && /[;；]$/.test(text)) announced = directive
      } else {
        const key = text.match(retracted)?.[1]
        if (key) result.set(key.toLowerCase(), { withdrawn: true, block, start, end })
      }
      // A working value in prose or a list shadows this turn only.
      if (current) for (const id of assignmentKeys(text)) {
        if (!result.has(id)) result.set(id, { withdrawn: false, block, start, end })
      }
    }
  }
  return result
}
