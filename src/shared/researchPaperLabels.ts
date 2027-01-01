// Read user and PDF labels with exactly the same number and panel rules.
export type Label = { kind: 'figure' | 'table'; number: string; panel?: string; start: number; end: number }
export function printedLabels(text: string, limit = 2) {
  const pattern = /(\b(?:fig(?:ure)?\.?|table)|图|表)\s{0,12}([a-z]?[0-9０-９]{1,6}(?:\.\d{1,5}){0,3}|[IVXLCDM]{1,10})(?:[（(]([a-z])[)）]|([a-z]))?(?![a-z0-9０-９])/giu
  const result: Label[] = []
  for (const match of text.matchAll(pattern)) {
    const kind = /^(?:表|table)$/iu.test(match[1]!) ? 'table' : 'figure'
    const number = match[2]!.normalize('NFKC').toUpperCase()
    const panel = (match[3] ?? match[4])?.toLowerCase()
    result.push({ kind, number, ...(panel && { panel }), start: match.index, end: match.index + match[0].length })
    if (result.length >= limit) break
  }
  return result
}
