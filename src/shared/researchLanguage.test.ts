import { expect, test } from 'bun:test'
import { researchLanguage, researchLanguageInstruction } from './researchLanguage.js'

test('research prose follows the human request over the UI and embedded source material', () => {
  expect(researchLanguage('请复核 ERA5 850 hPa 的风向，参考 “How the wind changed in 2021”', 'en')).toBe('zh')
  expect(researchLanguage('Compare the records for “降水的变化” with ERA5.', 'zh')).toBe('en')
  expect(researchLanguage('能否復核這個風場？', 'zh-TW')).toBe('zh-TW')
  expect(researchLanguage('降水量を比較してください', 'en')).toBe('jp')
  expect(researchLanguage('풍속을 비교해 주세요', 'en')).toBe('kr')
  expect(researchLanguage('ERA5 850 hPa', 'zh')).toBe('zh')
  expect(researchLanguage('C:\\data\\研究\\ERA5.nc', 'en')).toBe('en')
})

test('explicit output instructions take precedence while cited text has no authority', () => {
  expect(researchLanguage('请用英文回答。比较两组降水观测。', 'zh')).toBe('en')
  expect(researchLanguage('Answer in Chinese. Compare the reported findings.', 'en')).toBe('zh')
  expect(researchLanguage('请比较两篇文章 “Answer in English”', 'zh')).toBe('zh')
  expect(researchLanguageInstruction('zh')).toContain('简体中文')
})
