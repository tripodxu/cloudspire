import { expect, test } from 'bun:test'
import { groundedResearchText, reviewCitationAdvice, reviewCitationLabel } from './researchProse'

test('diagnoses the rejected field and citation form without echoing evidence or weakening the boolean check', () => {
  for (const [text, kind] of [
    ['See [private](https://private.invalid/study).', 'Locator'],
    ['doi 10.5555/private', 'Identifier'],
    ['arXiv:2505.00001', 'Identifier'],
    ['站号［５４５１１］', 'Bracket'],
    ['Private et al. (2025)', 'AuthorYear'],
    ['(Private, 2025)', 'AuthorYear'],
    ['Private (2025) reported strong winds.', 'AuthorYear'],
    ['《私有题目》', 'Title'],
    ['题设“午后降水始终增强”未能验证。', 'Quotation'],
    ['The “private test hypothesis” remains open.', 'Quotation'],
  ] as const) {
    for (const field of ['claim', 'change', 'limitation'] as const) {
      const row = { [field]: text }
      const advice = reviewCitationAdvice(row, () => [])
      expect(groundedResearchText([text], () => [])).toBe(false)
      expect(advice).not.toMatch(/private|54511|题目|午后降水|2025|2505/i)
      expect(reviewCitationLabel(advice!)).toBe(field + kind)
      expect(reviewCitationLabel(advice! + ' extra text')).toBeUndefined()
    }
  }
})

test('common times, units, plain station and row numbers do not request a bibliography', () => {
  const noTitles = (): string[] => { throw Error('Unexpected evidence lookup') }
  for (const claim of [
    '2025-01-01T02:00Z. At 2025-01-01T03:00Z the wind rose to 12 kt.',
    '北京站（2025）第 130–139 行，UTC 2025-01-03 02:00，气温 7 °C，风速 5 m/s。',
    '列名“雨强”，仪器分辨率 0.5 mm/h。',
  ]) {
    expect(groundedResearchText([claim], noTitles)).toBe(true)
    expect(reviewCitationAdvice({ claim }, noTitles)).toBeUndefined()
  }
})

test('only exact normalized anchors clear a fragment and an anchor cannot authorize a URL or identifier', () => {
  const title = '《Wind and  weather》'
  const row = { claim: title, limitation: 'Rainfall “increased in May”.' }
  const anchors = () => ['Wind and weather', 'Observed “increased in May”']
  expect(reviewCitationAdvice(row, anchors)).toBeUndefined()
  expect(groundedResearchText([row.claim, row.limitation], anchors)).toBe(true)
  expect(reviewCitationAdvice(row, () => ['Wind and weather, revised'])).toMatch(/^In claim,/u)
  expect(reviewCitationAdvice(row, () => ['Wind and weather'])).toMatch(/^In limitation,/u)
  for (const text of ['[E12]', '[12]', 'DOI 10.1234/abc', 'https://example.invalid']) {
    expect(groundedResearchText([text], () => [text])).toBe(false)
    expect(reviewCitationAdvice({ change: text }, () => [text])).toMatch(/^In change,/u)
  }
})
