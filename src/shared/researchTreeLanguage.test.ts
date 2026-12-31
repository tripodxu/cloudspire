import { expect, test } from 'bun:test'
import type { ResearchNode } from './researchTree.js'
import { displayTreeText, translatableFields } from './researchTreeLanguage.js'

const note: ResearchNode = {
  id: 'n', kind: 'direction', status: 'pending', createdAt: 1, evidence: [],
  text: 'Which methods, datasets and baselines were used?',
}

test('only localizes exact generated structures and leaves manual notes untouched', () => {
  expect(displayTreeText(note, 'zh')).toBe(note.text)
  expect(displayTreeText({ ...note, runId: 'r' }, 'zh')).toBe('采用了哪些方法、数据和基线？')
  const review: ResearchNode = { ...note, kind: 'review', runId: 'r',
    text: 'Review the reported effect.\nCitation pass · Derivation missing · Calculation not applicable' }
  expect(displayTreeText(review, 'zh')).toBe('Review the reported effect.\n引文 通过 · 推导 缺少依据 · 计算 不适用')
  expect(translatableFields(review, 'zh')).toEqual(['Review the reported effect.'])
  expect(translatableFields({ ...review, kind: 'evidence' }, 'zh')).toEqual([])
  expect(translatableFields({ ...review, excerpts: [{ at: 0, digest: 'a'.repeat(64) }] }, 'zh')).toEqual([])
})

test('retains Chinese fields, physical identifiers and the original English plan while rendering localized labels', () => {
  const plan: ResearchNode = { ...note, kind: 'plan',
    text: 'Does this conclusion hold?\nAlternative explanation · 风场存在观测偏差\nTest · Compare temperature records' }
  expect(translatableFields(plan, 'zh')).toEqual(['Does this conclusion hold?', 'Compare temperature records'])
  expect(displayTreeText(plan, 'zh')).toBe('Does this conclusion hold?\n其他解释 · 风场存在观测偏差\n验证方法 · Compare temperature records')
  expect(displayTreeText(plan, 'en')).toBe(plan.text)
  expect(translatableFields({ ...note, text: 'ERA5 850 hPa' }, 'zh')).toEqual([])
})
