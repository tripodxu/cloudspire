import { type HistoryRow, isRecallPrompt, parts } from '../../services/research/context/history.js'
import type { PaperToolInput } from './input.js'

export type Row = HistoryRow & { sourceToolUseID?: string, isVirtual?: boolean, isVisibleInTranscriptOnly?: boolean }

function records(text: string) {
  // Leave record bodies unchanged, including comments and field boundaries.
  return text.replace(/\r\n?/gu, '\n').replace(/\n[ \t\n]*/gu, (gap, offset: number, body: string) => {
    const start = offset + gap.length
    return body[start] === '@' || /^TY\s+-/iu.test(body.slice(start, start + 16)) ? '\n' : gap
  }).trim()
}

function containsIdentifier(text: string, id: string) {
  for (let i = text.indexOf(id); i >= 0; i = text.indexOf(id, i + 1)) {
    if (i > 0 && !/[\s:：,，、;；([{<（【'"`]/u.test(text[i - 1]!)) continue
    const end = i + id.length
    if (end === text.length || /[\s，、；。！？)\]}>）】'"`]/u.test(text[end]!) ||
        (/[.,;!?]/u.test(text[end]!) && (end + 1 === text.length || /\s/u.test(text[end + 1]!)))) return true
  }
  return false
}

export function currentPaperPrompt(rows: readonly Row[]) {
  for (let i = rows.length - 1; i >= Math.max(0, rows.length - 4096); i--) {
    const row = rows[i]!
    if (row.type === 'system' && row.subtype === 'compact_boundary') break
    if (row.type !== 'user') continue
    if (row.isCompactSummary) break
    if (!isDirectPaperPrompt(row)) continue
    return row
  }
}

export function isDirectPaperPrompt(row: Row) {
  return !row.isVirtual && !row.isVisibleInTranscriptOnly && !row.sourceToolAssistantUUID && !row.sourceToolUseID &&
    row.toolUseResult === undefined && isRecallPrompt(row)
}

// An approval permits the write. It does not make model-generated metadata
// user-supplied. Check provenance locally, without sending chat to the host.
export function suppliedBibliography(rows: readonly Row[], request: Extract<PaperToolInput, { action: 'import' }>) {
  const row = currentPaperPrompt(rows)
  if (!row) return false
  const text = records(parts(row).filter(b => b.type === 'text').map(b => b.text).join('\n'))
  const input = records(request.input)
  if (request.format === 'identifier' || (request.format === 'auto' && !/^(?:[@%[{]|TY\s+-)/iu.test(input))) {
    const ids = input.split('\n').map(s => s.trim()).filter(Boolean)
    return ids.length <= 1000 && ids.every(id => containsIdentifier(text, id))
  }
  return text.includes(input)
}
