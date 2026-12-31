import { expect, test } from 'bun:test'
import { researchTopics } from './researchTopics.js'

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
