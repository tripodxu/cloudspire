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
  'Strictly local. Compare precipitation forecasts.', 'Exclusively local. Assess precipitation.',
  'Run exclusively on-device. Assess rainfall.', '仅限内网，比较降水预报。', '保持离线，研究降水。',
  '请离线完成降水分析。', '严禁访问公网，核对降水。', '只允许在内网分析降水。',
])('keeps an explicit local restriction out of model chat and preserves it on reuse: %s', text => {
  expect(route(text)).toMatchObject({ type: 'error' })
  expect(route(text, true)).toMatchObject({ type: 'local', localOnly: true, reuse: true, sync: false })
})

it.each([
  '本机只读，查看', 'Strictly local. Review', 'Exclusively local. Review', 'Local-only. Review',
  'Intranet only. Review', '仅限内网，查看', '不得离开内网，查看', '全程离线，查看',
  '嚴格限於本機，查看', '请勿访问公网，查看',
])('uses only cached repository evidence under a local directive: %s', directive => {
  expect(route(directive + ' https://github.com/lab/climate')).toMatchObject({
    type: 'local', repositories: ['lab/climate'], localOnly: true, cacheOnly: true, sync: false,
  })
})

it('distinguishes offline methods and repository names from access restrictions', () => {
  for (const text of ['降水预报的离线评估如何设计？', '查找气温订正的离线算法。', '本地降水有何特征？',
    'Explain offline evaluation of precipitation forecasts.', 'Find offline algorithms for climate data.',
    'How do locally trained models perform on precipitation forecasts?',
    'Precipitation is not strictly local to this basin.', 'Precipitation is not exclusively local.',
    '内网站点的降水预报有什么特点？', '降水预测不限于内网。']) {
    expect(route(text), text).toEqual({ type: 'agent' })
  }
  expect(route('Review https://github.com/lab/local-read-only')).toMatchObject({ sync: true })
  expect(route('Review https://github.com/lab/strictly-local')).toMatchObject({ sync: true })
  expect(route('Review https://github.com/lab/intranet-only')).toMatchObject({ sync: true })
})
