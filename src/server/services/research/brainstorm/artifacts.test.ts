import { expect, test } from 'bun:test'
import { resolveResearchSelection } from '../../../../shared/research.js'
import { createArtifacts, researchQueries } from './artifacts.js'

const lead = '请对比夏季暴雨过程和山地平原差异，解释城市及下游流域每个观测站的降水误差，最后核查'
const question = lead + ' ERA5-Land IMERG V07 FSS'

function materials(...texts: string[]) {
  const selection = resolveResearchSelection({ version: 1, brainstorm: true })
  return createArtifacts('scope', texts.map((text, i) => ({ text, title: 'Study ' + i })),
    selection, new AbortController().signal)
}

test('a long mixed-language question retains product, version, metric and topic within eight queries', () => {
  const queries = researchQueries(question)
  expect(queries).toHaveLength(8)
  for (const key of ['era5-land', 'imerg v07', 'fss', '暴雨']) expect(queries).toContain(key)
  const mixed = researchQueries('“Exact Case”「优先原词」' + lead + 'Ｓｍａｐ-L4与GPM v2.1及crps指标')
  expect(mixed.slice(0, 2)).toEqual(['Exact Case', '优先原词'])
  for (const key of ['smap-l4', 'gpm v2.1', 'crps']) expect(mixed).toContain(key)
  expect(mixed.length).toBeLessThanOrEqual(8)
})

test('artifact hits keep their exact original offsets and reject other releases and embedded lookalikes', async () => {
  const lines = ['📍无关记录', '格点ＥＲＡ５-Land产品', '卫星IMERG  v07数据', '邻域FSS评分', '夏季暴雨']
  const text = lines.join('\r\n')
  const archive = materials(text, 'IMERG V06\n另一产品 V07\nIMERG V070\nXERA5-Land\nFSSextra')
  const { hits, coverage } = await archive.search(researchQueries(question))
  expect(hits.map(hit => hit.quote).sort()).toEqual(lines.slice(1).sort())
  expect(coverage).toMatchObject({ verified: 4, gaps: [] })
  for (const { ref, quote } of hits) {
    expect(text.slice(ref.start, ref.end)).toBe(quote)
    expect(await archive.original(ref)).toBe(text)
  }
})

test('ordinary queries retain topic order, phrase boost and round-robin ranking across sources', async () => {
  const queries = researchQueries('Does delta encoding reduce transfer time on archive chunks?')
  expect(queries).toEqual(['delta', 'encoding', 'reduce', 'transfer', 'time', 'archive', 'chunks'])
  const archive = materials('encoding\ndelta encoding\ndelta other encoding', 'delta')
  const { hits } = await archive.search(researchQueries('delta encoding'))
  expect(hits.map(hit => hit.quote)).toEqual(['delta encoding', 'delta', 'delta other encoding', 'encoding'])
  const quoted = Array.from({ length: 9 }, (_, i) => 'Exact ' + i)
  expect(researchQueries(quoted.map(term => '"' + term + '"').join(' ') + question)).toEqual(quoted.slice(0, 8))
})

test('an unversioned product still finds releases and short questions keep their original order', async () => {
  const queries = researchQueries('请比较夏季暴雨与 IMERG')
  const { hits } = await materials('IMERG V06\nIMERG V07').search(queries)
  expect(hits.map(hit => hit.quote)).toEqual(['IMERG V06', 'IMERG V07'])
  expect(queries).toEqual(['比较', '夏季', '暴雨', 'imerg'])
})

test('ordinary English prose does not crowd identifiers out of mixed questions', () => {
  const queries = researchQueries('研究 global station density average rainfall collection model 的差异，' + question)
  for (const key of ['era5-land', 'imerg v07', 'fss']) expect(queries).toContain(key)
})

test('a standalone dataset and release remain one query even without Chinese topic words', async () => {
  const queries = researchQueries('IMERG V07')
  expect(queries).toEqual(['imerg v07'])
  const records = materials('IMERG V07\nIMERG V070\nIMERG V07.1\nIMERG V06\nOther V07')
  const { hits } = await records.search(queries)
  expect(hits.map(hit => hit.quote)).toEqual(['IMERG V07'])
})

test('unquoted identifiers near the end of an English research question survive the same cap', () => {
  const queries = researchQueries('Investigate summer rainfall forecasts near coastal plains during severe storms using ERA5-Land IMERG V07 FSS')
  expect(queries).toHaveLength(8)
  for (const key of ['era5-land', 'imerg v07', 'fss', 'rainfall']) expect(queries).toContain(key)
})

test('standalone scientific abbreviations do not pick up unrelated embedded names', async () => {
  for (const key of ['FSS', 'IMERG', 'CRPS', 'IBTrACS', 'RMSE']) {
    const archive = materials('Results for ' + key + '.\n' + key + 'extra\nold' + key)
    const { hits } = await archive.search(researchQueries(key))
    expect(hits.map(hit => hit.quote)).toEqual(['Results for ' + key + '.'])
  }
})

test('a full page of repeated statements cannot hide a later distinct result in the same material', async () => {
  const repeated = 'FSS improved for the control'
  const opposite = 'FSS did not improve for the control'
  const text = [...Array<string>(60).fill(repeated), opposite].join('\n')
  const archive = materials(text, 'FSS other source')
  const { hits, coverage } = await archive.search(['FSS'])
  expect(coverage).toEqual({ kind: 'artifact', pages: 4, verified: 48, gaps: ['limit'] })
  expect(hits.slice(0, 3).map(hit => hit.quote)).toEqual([repeated, 'FSS other source', opposite])
  expect(new Set(hits.map(hit => hit.ref.digest)).size).toBe(48)
  expect(await archive.original(hits[2]!.ref)).toBe(text)
})

test('case-sensitive measurements are distinct even if their search views agree', async () => {
  const first = 'Power 1 mW'
  const second = 'Power 1 MW'
  const text = [...Array<string>(55).fill(first), second].join('\n')
  const { hits } = await materials(text).search(['power'])
  expect(hits.slice(0, 2).map(hit => hit.quote)).toEqual([first, second])
  const small = await materials([first, first, second].join('\n')).search(['power'])
  expect(small.hits.map(hit => hit.quote)).toEqual([first, first, second])
})

test('duplicates from other sources do not displace distinct passages that fit the cap', async () => {
  const titles = Array.from({ length: 40 }, (_, i) => 'FSS observation ' + i)
  const repeated = Array<string>(30).fill('FSS repeated').join('\n')
  const { hits } = await materials(repeated, titles.join('\n'), repeated).search(['FSS'])
  expect(hits.filter(hit => hit.quote.startsWith('FSS observation'))).toHaveLength(titles.length)
  expect(new Set(hits.map(hit => hit.ref.sourceId)).size).toBe(3)
})
