import { expect, test } from 'bun:test'
import { hasResearchLiteral, researchConceptAliases, researchConcepts, researchTopics, withoutMeasurementSlash, withoutResearchSourceScope } from './researchTopics.js'

test('local concept matching expands only known subjects and keeps the original label first', () => {
  expect(researchConcepts('卫星降水')).toEqual(['precipitation', 'satellite'])
  expect(researchConceptAliases('precipitation').slice(0, 3)).toEqual(['precipitation', '降水', 'rainfall'])
  expect(researchConceptAliases('private-station-712')).toEqual([])
  expect(researchConcepts('SST estimates')).toEqual(['sea surface temperature'])
})

test('extracts transferable public concepts without sending a station, site, calendar, number or free-form question', () => {
  const climate = researchTopics('在内部站点 EAST932 于1992年更换设备后，干旱与土壤湿度的关系还稳定吗？')
  expect(climate).toMatchObject({ status: 'ready', paper: 'soil moisture drought' })
  expect(JSON.stringify(climate)).not.toMatch(/EAST|932|1992|内部|设备/u)
  const topic = researchTopics('What limits gridded radar precipitation nowcasting accuracy for QX_Private?')
  expect(topic.status).toBe('ready')
  if (topic.status !== 'ready') throw new Error('topic')
  expect(topic.paper).toMatch(/precipitation/)
  expect(topic.paper).toMatch(/nowcasting/)
  expect(topic.repository).toMatch(/nowcasting/)
  expect(topic.repository).not.toMatch(/accuracy|private|QX/i)
  expect(researchTopics('区域霾和水平能见度之间是否有偏差？').status).toBe('ready')
  expect(researchTopics('在沿海城市中海陆风会增强热岛效应吗？').status).toBe('ready')
})

test('an explicit measured rate leaves the public topic intact, without exporting its value', () => {
  const topic = researchTopics('如何检验短时强降水预报的漏报率？')
  expect(topic).toMatchObject({ status: 'ready', paper: 'extreme precipitation' })
  for (const rate of ['20 mm/h', '20mm/h', '20 毫米/小时', '２５．５毫米／小时', '2.4 mm/hr']) {
    expect(researchTopics('如何检验短时强降水预报对雨强超过' + rate + '事件的漏报率？'), rate).toEqual(topic)
  }
  expect(researchTopics('风速超过 5 m/s、降水超过 20 mm/h 时的变化？')).toEqual(researchTopics('风速与降水的变化？'))
  expect(researchTopics('Only papers on wind speed above 5 m/s.')).toMatchObject({
    status: 'ready', paper: 'wind speed', repository: undefined,
  })
})

test('a measured rate never overrides restrictions or turns a possible path into public search terms', () => {
  for (const input of [
    '仅本机研究 20 mm/h 降水', '风速 5 m/s，不联网', '风速 5 m/s，资料在 /mnt/reports',
    '降水强度 20 mm/h，见 https://example.org/rain', '降水 ./20mm/h', '风速 C:\\data\\5 m/s',
    '降水 \\\\server\\share\\20mm/h', '降水 20mm/h.pdf', '降水 archive-20mm/h',
    '降水“20 毫米/小时”', '降水 "run 20 mm/h data"', '风速 5 m/s，另看 abc/def',
    '降水 mm/h', '降水 20 mm/hz', '降水 20 kg/(m²·s)', '降水 20mm/h/subfolder',
    '降水 ./资料20毫米/小时', '降水 20 毫米/小时，API_KEY=example', '降水目录：20毫米/小时',
    '降水 C:20mm/h', '降水 20mm/h 这个文件夹', 'wind path: 5 m/s', '资料在 20毫米/小时，请分析降水',
  ]) expect(researchTopics(input).status, input).toBe('restricted')
})

test('the path detector projection preserves offsets and leaves ambiguous measurement paths untouched', () => {
  const question = '🌧️ 降水超过20毫米/小时，风速超过5 m/s 时？'
  const projection = withoutMeasurementSlash(question)
  expect(projection).toBe('🌧️ 降水超过20毫米 小时，风速超过5 m s 时？')
  expect(projection.length).toBe(question.length)
  expect(withoutMeasurementSlash('20 mm/h 的降水是否随台风路径变化？')).toBe('20 mm h 的降水是否随台风路径变化？')
  for (const input of ['降水 20 mm/h，见 ./case', '风速 5 m/s，见 C:\\data', '降水 https://example.org/20mm/h',
    '降水“20 毫米/小时”', '文件 "name 5 m/s data"', '降水 20mm/h.log', '研究 abc/def', '降水 20 kg/(m²·s)']) {
    expect(withoutMeasurementSlash(input), input).toBe(input)
  }
})

test('limits discovery to the requested sources and uses narrower questions for follow-up', () => {
  expect(researchTopics('只找论文，积雪融化的影响有几种解释？')).toMatchObject({ status: 'ready', repository: undefined })
  expect(researchTopics('仅找开源仓库，研究高温和人群暴露')).toMatchObject({ status: 'ready', paper: undefined })
  expect(researchTopics('请用中文总结研究局限，别查新资料').status).toBe('restricted')
  expect(researchTopics('请排版这段文字').status).toBe('unscoped')
  expect(researchTopics('Use only the provided files to study radiation bias').status).toBe('restricted')
  expect(researchTopics('评估强对流预报，公开检索词：mesoscale convective system').status).toBe('ready')
})

test('source selection is not a literal term or an unintended negation in the local catalog', () => {
  expect(hasResearchLiteral('查找“台风”')).toBe(true)
  expect(hasResearchLiteral("don't use GitHub")).toBe(false)
  expect(withoutResearchSourceScope('Use only papers on wind, do not use GitHub')).not.toMatch(/papers|github|not/i)
  expect(withoutResearchSourceScope('不查 GitHub，检索“no papers”与“强降雨”')).toContain('“no papers”与“强降雨”')
  expect(researchTopics('不查 GitHub，检索“no papers”与“强降雨”')).toMatchObject({ status: 'ready', repository: undefined })
})

test('respects source choices even without the word only and never reopens a forbidden channel', () => {
  for (const text of ['只用论文，分析季风', '仅检索公开文献，季风', '研究季风，不查 GitHub', 'Study the monsoon, skip code search']) {
    expect(researchTopics(text), text).toMatchObject({ status: 'ready', paper: 'monsoon', repository: undefined })
  }
  for (const text of ['研究土壤湿度，仅搜索 GitHub 仓库', '研究土壤湿度，不找文献', 'Study soil moisture, no papers']) {
    expect(researchTopics(text), text).toMatchObject({ status: 'ready', repository: 'soil moisture', paper: undefined })
  }
  for (const text of ['研究海温，仅用本机', '仅限本地研究干旱', '研究降水，不找文献，不查 GitHub',
    'Do not use the internet to study storms', 'Use only local observations to study fog', '降水分析，数据不要出域']) {
    expect(researchTopics(text).status, text).toBe('restricted')
  }
})

test('composes research variables and methods without narrowing a second pass to an unrelated generality', () => {
  expect(researchTopics('干旱条件下森林蒸散如何影响增温反馈？')).toMatchObject({
    status: 'ready', paper: expect.stringContaining('warming'), followUp: expect.stringContaining('drought'),
  })
  expect(researchTopics('研究低空急流和早霜的关系，如何估计不确定性？')).toMatchObject({
    status: 'ready', paper: expect.stringContaining('frost'), followUp: expect.stringContaining('uncertainty'),
  })
  const disambiguated = researchTopics('研究云反馈与降水的关系')
  expect(disambiguated).toMatchObject({ status: 'ready', paper: 'cloud feedback precipitation' })
})

test('never searches online from a private source, code block, self-quoted guidance or explicit restriction', () => {
  for (const input of [
    '只查这个目录，分析卫星数据', '仅本机分析雷达', '降水再分析，不联网',
    '不要对外发送任何内容，评估地表气温', '无需外部检索，用已有数据复核风速',
    'How do we assess rainfall with no internet?', 'Use only these files to study drought',
    'Local only. Analyze precipitation.', 'Do not search the web for radar data',
    'C:\\Case\\wind.csv 研究低空风速', 'Visit https://example.org to check precipitation',
    '请研究温度\n[PRIVATE]\nstation identifier', 'Study humidity using /mnt/inputs',
    'Rainfall, user@example.net', 'API_KEY=abcdef temperature',
    '<research-brainstorm-request>wind speed</research-brainstorm-request>',
  ]) expect(researchTopics(input).status, input).toBe('restricted')
})
