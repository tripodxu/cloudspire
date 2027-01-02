import { expect, test } from 'bun:test'
import { withResearchGuidance, withResearchIndex } from '../../shared/researchRequest.js'
import { sourceGuidance } from './sourceGuidance.js'

test('a citation direction is a lead, never evidence of agreement or permission to repeat a failed request', () => {
  const seed = { title: 'Untrusted seed string', doi: '10.5555/fog', source: 'crossref' as const, matches: [0, 1] }
  const paper = { title: 'Untrusted citation string', doi: '10.5555/other', source: 'semanticscholar' as const,
    direction: 'citation' as const, matches: [] }
  const index = {
    searches: [{ query: 'fog', status: 'ok' as const }, { query: 'fog mechanism', status: 'ok' as const }],
    github: { status: 'excluded' as const }, repositories: [],
  }
  const prompt = withResearchGuidance('What explains fog?')
  const success = sourceGuidance(withResearchIndex(prompt, {
    ...index, papers: [seed, paper], trail: { seed: seed.doi, status: 'ok' },
  }))
  expect(success).toContain('citation direction')
  expect(success).not.toMatch(/Untrusted|10\.5555/)
  const limited = sourceGuidance(withResearchIndex(prompt, {
    ...index, papers: [seed], trail: { seed: seed.doi, status: 'rate' },
  }))
  expect(limited).toContain('citation coverage')
  expect(limited).not.toMatch(/Untrusted|10\.5555/)
  expect(sourceGuidance(withResearchIndex(withResearchGuidance('仅本机，检查雾。'), {
    ...index, papers: [seed, paper], trail: { seed: seed.doi, status: 'ok' },
  }))).not.toContain('citation direction')
})
