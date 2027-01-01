import { expect, it } from 'vitest'
import { isSelectionQuestion } from './selectionQuestion'

it.each([
  '只根据我提供的论文，图 2 的降水率单位是 mm/h 吗？',
  '表中约 1/2 的样本和 3 m/s 的阈值是否对应？',
  'Does the forcing use W/m² or K/day?',
  '图 2 中 A: 3mm/h 和 B: 2毫米/小时代表什么？',
  'Are the trends 0.5°C/decade or 2.5K/decade?',
  'Compare 0.25 kg/m2/s with the reported value.',
  '/paper-library Compare Table 2 and the text',
  'How does 10.5194/hess-29-4585-2025 define retention?',
])('keeps legitimate selected-paper questions intact: %s', value => {
  expect(isSelectionQuestion(value)).toBe(true)
})

it.each([
  '/btw compare the two estimates', '/init', 'Look at C:\\work\\source.txt', '请参考Ｄ：／文档／表.xlsx',
  'Compare to secret/site.nc or /mnt/cache', 'Do not send this, local only',
  '只在本机核对选集图 2', '请核对资料.xlsx里这一列', 'Check a.pdf', 'file:///p',
  '资料保密，仅检查分母', 'private data, compare the table', 'No model calls, check this article',
  '请勿将数据传出，核对表 3', '资料不出本机，检查图号', '不得使用在线模型，复查表 1',
  'No cloud calls, review Table 1', 'Keep data local. Check Figure 2',
  'Do not send this externally', 'Don’t share this with a provider', '请不要外发这部分资料。',
  '0.25 kg/m2/s/site', '10.1234/report.pdf', 'Q:folder', 'Q:20mm/h',
  'see 1/2/site', '/paper-library /btw read it', 'private\u200b/file', 'Check lab/mm/h',
])('keeps commands, local-only work and file references out of a selection: %s', value => {
  expect(isSelectionQuestion(value)).toBe(false)
})
