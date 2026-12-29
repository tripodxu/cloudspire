import { isRecallPrompt, parts } from '../../services/research/context/history.js'
import type { Message } from '../../types/message.js'
import { createUserMessage } from '../../utils/messages.js'
import { collectStudyReceipts, STUDY_TOOL_NAME } from './receipts.js'
import { studySources, usable } from './sources.js'

function hasStudyCall(rows: Message[]) {
  for (let i = rows.length - 1; i >= 0 && rows.length - i <= 4096; i--) {
    const row = rows[i]!
    if (isRecallPrompt(row)) return false
    if (row.type === 'assistant' && parts(row).some(block => block.type === 'tool_use' && block.name === STUDY_TOOL_NAME)) return true
  }
  return false
}

// Per-request only. No additional model call, transcript entry, cost override
// or prompt content from tools. A projected/revoked context must be left alone.
export function withStudyReminder(
  rows: Message[], tools: readonly { name: string }[], agentId?: string, remaining?: number,
) {
  if (agentId || !tools.some(tool => tool.name === STUDY_TOOL_NAME) || !hasStudyCall(rows)) return rows
  const { available, checkpoints, receipts, truncated } = collectStudyReceipts(rows)
  if (!available || !checkpoints.some(({ result }) => (result as { status?: string }).status === 'planned')) return rows
  const latest = checkpoints.at(-1)!
  const { status } = latest.result as { status?: string }
  if (remaining !== 1 && (status === 'reviewed' || status === 'partial')) return rows
  const recent = [...studySources(receipts.filter(r => r.index > latest.index).slice(-8)).values()]
    .map(row => [row.id, row.kind, row.sourceHash, usable(row) ? 'usable' : row.state === 'ok' ? 'context only' : row.state]
      .filter(Boolean).join(' '))
  const text = [
    'Active ResearchStudy. Keep each step short. Do not repeat raw data.',
    recent.length && 'New receipts in order: ' + recent.join(', ') + '.',
    truncated && 'Incomplete evidence window. Do not claim full coverage.',
    (status === 'revise' || status === 'incompatible' || status === 'incomplete' || status === 'conditional') &&
      'Address the issues, repair and rerun if possible. Otherwise qualify or mark blocked.',
    remaining && remaining > 1 && String(remaining) + ' model turns left including this one. Reserve one for delivery.',
    remaining && remaining <= 3 && 'Finish now with short, separate calls. Keep only essential findings, limitations and reproducible steps. Avoid long reasoning and code dumps.',
    remaining === 1 ? 'Give a concise final answer now. Use only results already obtained. Distinguish measured results, outstanding gaps and the latest review status. Never imply a failed or missing review passed.'
      : remaining === 2 ? 'This is the last opportunity to review. Stop expanding the analysis. Review all objectives now, using inconclusive or blocked with limitations when independent evidence is missing.'
      : 'Use inspect if needed. Call review before delivery. Cite only located sources, never guessed bibliographic details.',
  ].filter(Boolean).join(' ')
  return [...rows, createUserMessage({ isMeta: true, content: '<system-reminder>\n' + text + '\n</system-reminder>' })]
}
