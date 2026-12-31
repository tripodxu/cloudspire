import { z } from 'zod/v4'
import { needsChineseTranslation, type ResearchLanguage } from '../../../../../src/shared/researchLanguage'
import { currentResearchRequest, readResearchIndex, stripResearchGuidance } from '../../../../../src/shared/researchRequest'
import type { ResearchIndex } from '../../../../../src/shared/researchIndex'
import type { UIMessage } from '@/types/chat'

type Call = Extract<UIMessage, { type: 'tool_use' }>
type Result = Extract<UIMessage, { type: 'tool_result' }>
const note = z.string().trim().min(2).max(600)
const objective = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,24}$/), question: note, alternative: note, test: note,
})
const accepted = z.object({ action: z.literal('plan'), status: z.literal('planned'), objectives: z.array(z.string()).max(8) })
const plan = z.object({ action: z.literal('plan'), objectives: z.array(objective).min(1).max(8) })
export type Objective = z.infer<typeof objective>
export function presentObjective(item: Objective, language: ResearchLanguage, translations?: ReadonlyMap<string, string>): Objective {
  const display = (text: string) =>
    needsChineseTranslation(text, language) ? translations?.get(text) || text : text
  return { id: item.id, question: display(item.question), alternative: display(item.alternative), test: display(item.test) }
}

export type StudyPath = {
  id: string
  question: string
  steps: { call: Call; result?: Result }[]
  objectives: Objective[]
  sourceIndex?: ResearchIndex
  awaiting?: boolean
}

function objectives(call: Call, result: Result) {
  if (result.isError || call.status === 'stopped') return
  const parsed = plan.safeParse(call.input)
  if (!parsed.success) return
  let data = result.content
  if (Array.isArray(data)) {
    if (data.length !== 1 || data[0]?.type !== 'text') return
    data = data[0].text
  }
  if (typeof data === 'string') {
    if (data.length > 32768) return
    try { data = JSON.parse(data) } catch { return }
  }
  const receipt = accepted.safeParse(data)
  const items = parsed.data.objectives
  if (!receipt.success || items.length !== receipt.data.objectives.length ||
      new Set(receipt.data.objectives).size !== items.length ||
      items.some((item, i) => item.id !== receipt.data.objectives[i])) return
  return items
}

// Read only this human research turn. Subagents, ordinary chat, unmatched
// results and the assistant's prose cannot create an accepted research plan.
export function studyPath(messages: readonly UIMessage[]): StudyPath | undefined {
  const start = messages.findLastIndex(item => item.type === 'user_text' && !item.pending && !item.optimisticQueued)
  const user = messages[start]
  if (user?.type !== 'user_text' || user.scheduledTask || user.teammateFrom || user.collaboration) return
  const raw = user.modelContent || user.content
  if (!currentResearchRequest(raw)) return
  const path: StudyPath = {
    id: user.id, question: stripResearchGuidance(user.content).content, steps: [], objectives: [],
    sourceIndex: readResearchIndex(raw), awaiting: user.awaitingReplay,
  }
  const byId = new Map<string, StudyPath['steps'][number]>()
  for (let i = start + 1; i < messages.length; i++) {
    const item = messages[i]!
    if (item.type === 'tool_use' && !item.parentToolUseId && item.toolName === 'ResearchStudy') {
      if (byId.has(item.toolUseId)) return
      const step = { call: item }
      path.steps.push(step)
      byId.set(item.toolUseId, step)
    } else if (item.type === 'tool_result' && !item.parentToolUseId) {
      const step = byId.get(item.toolUseId)
      if (!step) continue
      if (step.result) return
      step.result = item
      if (!path.objectives.length) path.objectives = objectives(step.call, item) ?? []
    }
  }
  return path
}
