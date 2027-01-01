import { expect, it } from 'vitest'
import { planResearch } from './intent'

const route = (text: string, reuse = false) => planResearch({
  text, enabled: true, catalog: true, workDir: 'D:/workspace', attachments: [], reuse,
})

it.each([
  '只读本地，检验暴雨预报。', '只读取本地资料，检验暴雨预报。', '本机只读，比较台风预报误差。',
  '仅访问本地，检验暴雨预报。', '请仅根据本地文件核对降水预报误差。', '离线核对降水预报。',
  '我只需要本地分析暴雨预报。', '请全程离线研究降水。', 'Run locally only. Check precipitation.',
  'Local read-only. Compare precipitation forecasts.', 'Use local data only to check precipitation.',
  'Read only from local files and compare precipitation forecasts.',
])('keeps an explicit local restriction out of model chat and preserves it on reuse: %s', text => {
  expect(route(text)).toMatchObject({ type: 'error' })
  expect(route(text, true)).toMatchObject({ type: 'local', localOnly: true, reuse: true, sync: false })
})

it('uses only cached repository evidence under a read-only local directive', () => {
  expect(route('本机只读，查看 https://github.com/lab/climate')).toMatchObject({
    type: 'local', repositories: ['lab/climate'], localOnly: true, cacheOnly: true, sync: false,
  })
})

it('distinguishes offline methods and repository names from access restrictions', () => {
  for (const text of ['降水预报的离线评估如何设计？', '查找气温订正的离线算法。', '本地降水有何特征？',
    'Explain offline evaluation of precipitation forecasts.', 'Find offline algorithms for climate data.',
    'How do locally trained models perform on precipitation forecasts?']) {
    expect(route(text), text).toEqual({ type: 'agent' })
  }
  expect(route('Review https://github.com/lab/local-read-only')).toMatchObject({ sync: true })
})
