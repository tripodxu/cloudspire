import { expect, test } from 'bun:test'
import { hasResearchLiteral, researchConceptAliases, researchConcepts, researchTopics, withoutResearchSourceScope } from './researchTopics.js'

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
