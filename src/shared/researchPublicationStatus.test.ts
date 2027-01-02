import { expect, test } from 'bun:test'
import { publicationNotice } from './researchPublicationStatus.js'

test('printed withdrawal notices outrank corrections on the same copy', () => {
  for (const text of ['[RETRACTED] Estimating rainfall', 'Title: Withdrawn: Estimating rainfall',
    '降水统计【已撤稿】', 'Estimating rainfall (RETRACTED)', '文章狀態：已撤回',
    'This preprint has been withdrawn by the authors.', '本文已撤稿。']) {
    expect(publicationNotice('\n' + text + '\nResults\n...'), text).toEqual({ kind: 'withdrawn', line: 2 })
  }
  expect(publicationNotice('Rain estimates\r\nStatus: Corrected\r\n[WITHDRAWN]\r\nMethods'))
    .toEqual({ kind: 'withdrawn', line: 3 })
  expect(publicationNotice('Corrigendum: Rain estimates')).toEqual({ kind: 'correction', line: 1 })
})

test('scientific discussion and bibliographies cannot assign editorial status to a study', () => {
  for (const title of ['Why research is retracted', 'Retraction rates in meteorology', 'Corrected station measurements',
    'A corrected precipitation estimate', '撤稿现象调查', 'This paper has not been retracted.', 'Author: John Corrected']) {
    expect(publicationNotice(title), title).toBeUndefined()
  }
  for (const section of ['## Abstract', '1. Introduction', '参考文献', 'Results: summary', 'Methods', 'References']) {
    expect(publicationNotice('Original paper\n' + section + '\nThis article has been retracted.'), section).toBeUndefined()
  }
  expect(publicationNotice('Study\n' + '\n'.repeat(24) + 'Status: Retracted')).toBeUndefined()
  expect(publicationNotice('Study\n' + ' '.repeat(4071) + 'Status: Retracted by another publication')).toBeUndefined()
})
