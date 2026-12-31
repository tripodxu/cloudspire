import { beforeEach, expect, test, vi } from 'vitest'
import type { LocalResearchResource } from '@/lib/desktopHost/researchResources'
import { discoverFolder } from './folderDiscovery'

const list = vi.fn()
const files: { listResearchResources?: typeof list } = {}
vi.mock('@/lib/desktopHost', () => ({ getDesktopHost: () => ({ files }) }))
vi.mock('./sources', () => ({ AssistantSourceError: class extends Error {} }))

function inventory(resources: LocalResearchResource[], truncated = false) {
  return { resources, coverage: { scanned: resources.length + 5, directories: 3, candidates: resources.length, skipped: 1, truncated } }
}
const paper = (name: string, title?: string): LocalResearchResource => ({ name, kind: 'paper', size: 1024, title })
const table = (name: string): LocalResearchResource => ({ name, kind: 'table', size: 880 })
const signal = new AbortController().signal

beforeEach(() => {
  list.mockReset()
  files.listResearchResources = list
})

test('ranks all candidates by the question and safe metadata, including late numeric PDF names and negative findings', async () => {
  list.mockResolvedValue(inventory([
    ...Array.from({ length: 30 }, (_, i) => paper('articles/' + i + '.pdf', 'Unrelated topic')),
    ...Array.from({ length: 9 }, (_, i) => table('examples/' + i + '.csv')),
    paper('资料/99.pdf', 'Radar rainfall uncertainty'),
    { ...paper('资料/98.pdf'), keywords: ['radar'] },
    { name: 'src/method.py', kind: 'code', size: 144, title: 'Radar processing' },
    { name: 'failed/negative_results.md', kind: 'analysis', size: 218, title: '降水估计失效' },
    { name: 'README.md', kind: 'note', size: 134, title: '资料目录' },
    table('stations/Radar.csv'),
    { name: 'climate/input.nc', kind: 'dataset', size: 420 },
  ]))
  const result = await discoverFolder('D:\\资料库', '请检查 radar rainfall 对降水估计的影响', signal)
  expect(list).toHaveBeenCalledExactlyOnceWith('D:\\资料库')
  expect(result?.papers[0]).toEqual({ path: 'D:\\资料库\\资料\\99.pdf' })
  expect(result?.papers.some(item => item.path.endsWith('98.pdf'))).toBe(true)
  expect(result?.paths[0]).toBe('D:\\资料库\\stations\\Radar.csv')
  expect(result?.tablesOnly).toBe(true)
  expect(result?.more).toBe(true)
  expect(result?.coverage.candidates).toBe(46)
  expect(result?.resources).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'analysis', name: 'failed/negative_results.md', matched: expect.arrayContaining(['降水']) }),
    expect.objectContaining({ kind: 'code', matched: ['radar'] }),
    expect.objectContaining({ kind: 'note' }),
  ]))
  expect(JSON.stringify(result?.resources)).not.toContain('D:')
})

test('reports limits, keeps duplicate basenames in separate folders, and never treats notes as tables', async () => {
  list.mockResolvedValueOnce(inventory([{ kind: 'code', name: 'model.py', size: 128 }]))
  expect(await discoverFolder('/work', 'model', signal)).toMatchObject({ paths: [], papers: [], tablesOnly: false, more: false })
  list.mockResolvedValueOnce(inventory([table('b/x.tsv'), table('a/x.tsv')], true))
  expect(await discoverFolder('/work/', 'compare', signal)).toMatchObject({
    paths: ['/work/a/x.tsv', '/work/b/x.tsv'], tablesOnly: true, more: true, coverage: { truncated: true },
  })
  list.mockResolvedValueOnce(inventory([
    ...Array.from({ length: 20 }, (_, i) => paper(i + '.pdf')),
    ...Array.from({ length: 10 }, (_, i) => table(i + '.csv')),
  ]))
  const broad = await discoverFolder('/work', 'inventory', signal)
  expect(broad?.papers).toHaveLength(8)
  expect(broad?.paths).toHaveLength(4)
  expect(broad?.more).toBe(true)
})

test('common question words do not outweigh an explicit topic and year', async () => {
  list.mockResolvedValue(inventory([
    paper('library/001.pdf', 'Accounting for inputs in the existing models'),
    paper('library/2018.pdf', 'Storm dynamics'),
  ]))
  const result = await discoverFolder('/work', 'Find papers on storm in 2018', signal)
  expect(result?.resources).toEqual([expect.objectContaining({ name: 'library/2018.pdf', matched: ['storm', '2018'] })])
})

test('separates intentional topic filtering, unranked leads and actual scan or display limits', async () => {
  const rows = [paper('rainfall.pdf'), paper('wind.pdf'), { kind: 'code' as const, name: 'ocean.py', size: 40 }]
  list.mockResolvedValueOnce(inventory(rows))
  const filtered = await discoverFolder('/work', '查找与降水相关的论文和脚本', signal)
  expect(filtered?.coverage).toMatchObject({ candidates: 3, truncated: false })
  expect(filtered?.resources).toEqual([
    expect.objectContaining({ name: 'rainfall.pdf', matched: ['rainfall'] }),
    expect.objectContaining({ name: 'ocean.py', fallback: true, matched: [] }),
  ])
  list.mockResolvedValueOnce(inventory(rows, true))
  expect((await discoverFolder('/work', '查找与降水相关的论文和脚本', signal))?.coverage.truncated).toBe(true)
  list.mockResolvedValueOnce(inventory(Array.from({ length: 9 }, (_, i) => paper('rainfall_' + i + '.pdf'))))
  expect((await discoverFolder('/work', 'rainfall papers', signal))?.coverage.truncated).toBe(true)
})

test('matches bilingual topics in original titles and filenames without rewarding repeated aliases or substrings', async () => {
  list.mockResolvedValue(inventory([
    paper('a.pdf', 'Assistant training metrics'), paper('b.pdf', 'SST and sea surface temperature'),
    paper('z.pdf', 'Rainfall and SSt'), table('a/assistant_training.csv'), table('b/SST_monthly.csv'),
    table('z/SST_rainfall.csv'),
  ]))
  const result = await discoverFolder('/work', '分析海表温度与降水', signal)
  expect(result?.papers.map(row => row.path)).toEqual(['/work/z.pdf', '/work/b.pdf'])
  expect(result?.paths).toEqual(['/work/z/SST_rainfall.csv', '/work/b/SST_monthly.csv'])
  expect(result?.resources.find(row => row.name === 'b.pdf')?.matched).toHaveLength(1)
  expect(result?.resources[0]?.title).toBe('Rainfall and SSt')
  expect(list).toHaveBeenCalledExactlyOnceWith('/work')
})

test('matches Chinese labels from English topics and keeps quoted terms literal', async () => {
  list.mockResolvedValue(inventory([
    paper('a.pdf', 'Assistant training metrics'), paper('b.pdf', '降雨观测'),
    paper('c.pdf', '海温与降水'), paper('d.pdf', 'Rainfall series'),
    table('a/temperature.csv'), table('b/海表温度_降水.csv'),
  ]))
  const result = await discoverFolder('/work', 'SSt and rainfall', signal)
  expect(result?.papers[0]?.path).toBe('/work/c.pdf')
  expect(result?.papers.map(row => row.path)).not.toContain('/work/a.pdf')
  expect(result?.paths).toEqual(['/work/b/海表温度_降水.csv'])
  const exact = await discoverFolder('/work', '分析海表温度与“rainfall”', signal)
  expect(exact?.papers).toEqual([{ path: '/work/d.pdf' }])
})

test('rejects path substitutions, hidden resources, invalid limits and Windows case aliases before any read', async () => {
  for (const name of ['../x.pdf', 'a/../x.pdf', '/private.pdf', 'a/./paper.pdf', 'c:/lab/paper.pdf', 'node_modules/x.pdf',
    'NUL.pdf', 'x.pdf:stream.pdf', 'other\\x.pdf', '.keys/a.pdf', 'SOURCE~1/a.pdf', 'dir./x.pdf', 'a/b/c/d/e/x.pdf']) {
    list.mockResolvedValueOnce(inventory([paper(name)]))
    await expect(discoverFolder('D:/work', 'study', signal)).rejects.toThrow()
  }
  for (const response of [
    inventory([paper('Dir/x.pdf'), paper('dir/X.pdf')]), inventory([paper('wrong.csv')]),
    inventory([{ ...paper('a.pdf'), size: 0 }]), { ...inventory([]), coverage: { scanned: 99999 } }, null,
  ]) {
    list.mockResolvedValueOnce(response)
    await expect(discoverFolder('D:/work', 'study', signal)).rejects.toThrow()
  }
  list.mockClear()
  await expect(discoverFolder('D:/work/../other', 'study', signal)).rejects.toThrow()
  expect(list).not.toHaveBeenCalled()
})

test('distinguishes old hosts from a failed discovery and drops access when aborted mid-scan', async () => {
  delete files.listResearchResources
  await expect(discoverFolder('/work', 'study', signal)).resolves.toBeNull()
  files.listResearchResources = list
  const control = new AbortController()
  list.mockImplementation(async () => {
    control.abort()
    return inventory([paper('a.pdf')])
  })
  await expect(discoverFolder('/work', 'study', control.signal)).rejects.toMatchObject({ name: 'AbortError' })
})

test('limits the host scan itself to data when requested and rejects an overly broad reply', async () => {
  list.mockResolvedValueOnce(inventory([table('nested/data.csv')])).mockResolvedValueOnce(inventory([paper('x.pdf')]))
  expect(await discoverFolder('/work', 'data', signal, 'data')).toMatchObject({ paths: ['/work/nested/data.csv'] })
  expect(list).toHaveBeenCalledExactlyOnceWith('/work', 'data')
  await expect(discoverFolder('/work', 'data', signal, 'data')).rejects.toThrow()
})
