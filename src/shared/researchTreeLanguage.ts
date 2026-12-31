import { z } from 'zod/v4'
import { researchIdSchema as id } from './research.js'
import {
  needsChineseTranslation, researchCheckLabels, researchDirections, type ResearchLanguage,
} from './researchLanguage.js'
import type { ResearchNode } from './researchTree.js'

export const treeTranslation = z.strictObject({
  nodeId: id, expectedRevision: z.int().positive(), modelId: id, language: z.enum(['zh', 'zh-TW']), confirm: z.literal(true),
})
export type TreeTranslation = z.infer<typeof treeTranslation>
export const translatedNode = z.strictObject({ nodeId: id, text: z.string().min(1).max(6000) })

// Match the complete historical formatter, never arbitrary terms in the prose.
function localChecks(line: string, language: ResearchLanguage) {
  const parts = line.split(' · ')
  if (parts.length !== 3) return
  const from = researchCheckLabels.en
  const to = researchCheckLabels[language]
  const labels = parts.map((part, i) => {
    const status = from.findIndex((word, index) => index >= 3 && part === from[i] + ' ' + word)
    return status < 0 ? undefined : to[i] + ' ' + to[status]
  })
  if (labels.every(Boolean)) return labels.join(' · ')
}

const planLabels = {
  en: ['Alternative explanation', 'Test'], zh: ['其他解释', '验证方法'], 'zh-TW': ['其他解釋', '驗證方法'],
} as const

// Only generated labels are localized here. Model translations are supplied
// separately; this function never mutates a node or its original evidence.
export function displayTreeText(node: ResearchNode, language: ResearchLanguage, prose = (text: string) => text) {
  const { text, kind } = node
  if (!text || (language !== 'zh' && language !== 'zh-TW') || node.excerpts?.length ||
      node.ticketId || kind === 'evidence' || kind === 'experiment') return text
  if (kind === 'direction' && node.runId) {
    const index = researchDirections.en.findIndex(value => value === text)
    if (index >= 0) return researchDirections[language][index]!
  }
  const lines = text.split('\n')
  const labels = kind === 'plan' && lines.length === 3 && Object.values(planLabels).find(pair =>
    pair.every((label, i) => lines[i + 1]!.startsWith(label + ' · ')))
  return lines.map((line, i) => {
    if (kind === 'review' && node.runId && i === lines.length - 1 && i > 0) {
      const checks = localChecks(line, language)
      if (checks) return checks
    }
    const prefix = labels && i > 0 ? planLabels[language][i - 1] + ' · ' : ''
    const content = labels && i > 0 ? line.slice(labels[i - 1]!.length + 3) : line
    return prefix + (needsChineseTranslation(content, language) ? prose(content) : content)
  }).join('\n')
}

export function translatableFields(node: ResearchNode, language: ResearchLanguage) {
  const fields: string[] = []
  displayTreeText(node, language, text => { fields.push(text); return text })
  return fields
}
