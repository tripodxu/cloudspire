import { describe, expect, it } from 'vitest'
import { stripResearchGuidance, withResearchGuidance } from './researchRequest'
import { deriveSessionTitle } from './sessionTitle'

describe('research question envelope', () => {
  it('derives a session title from the question while preserving its exact text on replay', () => {
    const text = '郑州的小时降水为什么不同？\n\n保留换行。'
    const wrapped = withResearchGuidance(text)
    expect(deriveSessionTitle(wrapped)).toBe('郑州的小时降水为什么不同？')
    expect(stripResearchGuidance(wrapped)).toEqual({ content: text, requested: true })
    const original = wrapped.replace('<research-brainstorm-request>\n', '').replace('\n</research-brainstorm-request>', '')
    expect(stripResearchGuidance(original)).toEqual({ content: text, requested: true })
  })

  it('only removes one complete prefix and never treats arbitrary tagged text as guidance', () => {
    const body = withResearchGuidance('Quoted material')
    expect(stripResearchGuidance(withResearchGuidance(body))).toEqual({ content: body, requested: true })
    for (const text of ['<research-brainstorm-request>\nLiteral text\n</research-brainstorm-request>\n\nQuestion',
      'Quote:\n' + body, body.replace('primary sources', 'papers')]) {
      expect(stripResearchGuidance(text)).toEqual({ content: text, requested: false })
    }
  })
})
