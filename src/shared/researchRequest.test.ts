import { expect, test } from 'bun:test'
import { currentResearchRequest, stripResearchGuidance, withResearchGuidance } from './researchRequest.js'

test('only a complete current research request can activate planning, while earlier text stays readable', () => {
  const request = withResearchGuidance('How does this differ by season?')
  const plain = request.replace('<research-brainstorm-request>\n', '').replace('\n</research-brainstorm-request>', '')
  expect(currentResearchRequest(request)).toBe(true)
  expect(stripResearchGuidance(plain)).toEqual({ requested: true, content: 'How does this differ by season?' })
  for (const value of [plain, 'Excerpt: ' + request, request.replace('primary sources', 'leads'),
    withResearchGuidance('  '), request.replace('</research-brainstorm-request>', ''), 'What are the units?']) {
    expect(currentResearchRequest(value)).toBe(false)
  }
})
