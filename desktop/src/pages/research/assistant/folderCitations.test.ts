import { beforeEach, expect, it, vi } from 'vitest'
import { resourceKind } from '@/lib/desktopHost/researchResources'
import type { FolderDiscovery } from './folderDiscovery'
import { checkFolderCitations } from './folderCitations'

const preview = vi.fn()
vi.mock('@/lib/desktopHost', () => ({ getDesktopHost: () => ({ files: { readResearchResource: preview } }) }))

const directory = 'D:\\weather'
const signal = new AbortController().signal
const title = 'Storm intensity'
const doi = '10.5555/storm'
const text = (header: string) => header + '\n## Methods\nTen stations were selected.'
const record = { title, doi, file: 'article.md' }

function selection(files: Record<string, string>): FolderDiscovery {
  const names = Object.keys(files)
  const resources = names.map(name => ({ name, kind: resourceKind(name)!, size: files[name]!.length, matched: [] }))
  const versions = new Map(names.map((name, index) => [name, index.toString(16).padStart(64, 'a')]))
  preview.mockImplementation(async (root: string, name: string, version: string) =>
    root === directory && versions.get(name) === version ? { version, text: files[name], truncated: false } : null)
  return { paths: [], papers: [], versions, directed: false, queries: [], tablesOnly: false, more: false, resources,
    coverage: { directories: 1, scanned: names.length, candidates: names.length, skipped: 0, truncated: false } }
}

beforeEach(() => { preview.mockReset() })

it('separates identity from publication notices without treating body text or cited works as a header', async () => {
  const found = selection({
    'index.json': JSON.stringify(['article.md', 'corrected.md', 'methods.md', 'old.md'].map(file => ({ ...record, file }))),
    'article.md': text(title + '\n' + doi + '\nPublication status: Retracted'),
    'corrected.md': text(title + '\n文章状态：已更正\n' + doi),
    'methods.md': text(title + '\n' + doi) + '\nReferences\n[RETRACTED] Other article.',
    'old.md': text(title + '\n' + doi + '\nStatus: Corrected\nThis article has been withdrawn.'),
  })
  const rows = await checkFolderCitations(directory, found, signal)
  expect(rows.map(row => row.status)).toEqual(['match', 'match', 'match', 'match'])
  expect(rows.map(row => row.original?.notice)).toEqual([
    { kind: 'withdrawn', line: 3 }, { kind: 'correction', line: 2 }, undefined, { kind: 'withdrawn', line: 4 },
  ])
})

it('resolves a listed sibling of a nested index without opening same-name papers elsewhere', async () => {
  const found = selection({
    'article.md': text(title + '\n' + doi),
    'archive/index.json': JSON.stringify(record),
    'archive/article.md': text('Rainfall rates\n10.5555/rates'),
  })
  expect(await checkFolderCitations(directory, found, signal)).toMatchObject([
    { status: 'conflict', original: { name: 'archive/article.md' } },
  ])
  expect(preview.mock.calls.map(args => args[1])).toEqual(['archive/index.json', 'archive/article.md'])
})

it('retains both printed identities on a wrong link and never treats a missing paper as a match', async () => {
  const found = selection({
    'index.json': JSON.stringify([record, { ...record, file: 'absent.txt' }, { ...record, title: 'Other study' }]),
    'article.md': text('\n# Other study\nDOI: 10.5555/other'),
    'private-notes.txt': 'Unrelated notes',
  })
  expect(await checkFolderCitations(directory, found, signal)).toEqual([
    { index: 'index.json', entry: 1, status: 'conflict', claimed: { title, doi },
      original: { name: 'article.md', line: 2, title: 'Other study', doi: '10.5555/other' } },
    { index: 'index.json', entry: 2, status: 'missing', claimed: { title, doi } },
    { index: 'index.json', entry: 3, status: 'conflict', claimed: { title: 'Other study', doi },
      original: { name: 'article.md', line: 2, title: 'Other study', doi: '10.5555/other' } },
  ])
  expect(preview.mock.calls.map(args => args[1])).toEqual(['index.json', 'article.md'])
})

it('compares structured TXT and Markdown entries with printed Chinese titles and exact preprint versions', async () => {
  const found = selection({
    '参考文献.txt': '题名：降水预报\nDOI：https://doi.org/10.5555/RAIN\n文件：雨.txt',
    '雨.txt': text('降 水 预 报\n10.5555/rain'),
    'references.md': 'Title: Storm intensity\narXiv: 2402.12345v2\nFile: draft.md\n\n' +
      'Title: Storm intensity\narXiv: 2402.12345v1\nFile: draft.md',
    'draft.md': text('# Storm intensity\nhttps://arxiv.org/abs/2402.12345v2'),
    'papers.json': JSON.stringify({ title, doi: '10.48550/arXiv.2402.12345v1', arxiv: '2402.12345', file: 'draft.md' }),
  })
  expect(await checkFolderCitations(directory, found, signal)).toMatchObject([
    { status: 'match', claimed: { title: '降水预报', doi: '10.5555/rain' } },
    { status: 'match', original: { arxiv: '2402.12345v2' } },
    { status: 'conflict', claimed: { arxiv: '2402.12345v1' } },
    { status: 'conflict', claimed: { doi: '10.48550/arxiv.2402.12345v1' } },
  ])
})

it('requires a shared identifier without a file and does not merge abbreviated titles or guess between editions', async () => {
  const index = JSON.stringify({ title, doi })
  const files = { 'papers.json': index, 'article.md': text('STORM\n10.5555/storm') }
  expect(await checkFolderCitations(directory, selection(files), signal)).toMatchObject([{ status: 'conflict' }])
  expect(await checkFolderCitations(directory, selection({ ...files, 'paper.txt': text(title + '\n' + doi) }), signal))
    .toMatchObject([{ status: 'unavailable' }])
  expect(await checkFolderCitations(directory, selection({ 'papers.json': index, 'paper.txt': text(title + '\n10.5555/other') }), signal))
    .toMatchObject([{ status: 'missing' }])
})

it.each(['../article.md', 'D:\\other\\article.md', 'api-key.txt', 'methods.py', 'secrets/article.md', 'index.json'])(
  'ignores unsafe references to %s even in a tampered list', async file => {
    const found = selection({ [file]: text(title + '\n' + doi), 'index.json': JSON.stringify({ ...record, file }) })
    expect(await checkFolderCitations(directory, found, signal)).toMatchObject([{ status: 'unavailable' }])
    expect(preview.mock.calls.map(args => args[1])).toEqual(['index.json'])
  },
)

it('never reads fallback papers, unrelated documents, or a file after an aborted catalogue read', async () => {
  const found = selection({ 'index.json': JSON.stringify(record), 'article.md': text(title + '\n' + doi) })
  found.directed = true
  found.resources[0]!.matched = ['index']
  found.resources[1]!.fallback = true
  expect(await checkFolderCitations(directory, found, signal)).toMatchObject([{ status: 'missing' }])
  expect(preview).toHaveBeenCalledTimes(1)
  const controller = new AbortController()
  preview.mockImplementationOnce(() => {
    controller.abort()
    return Promise.resolve(null)
  })
  await expect(checkFolderCitations(directory, found, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  expect(preview).toHaveBeenCalledTimes(2)
  const noIndex = selection({ 'article.md': text(title + '\n' + doi) })
  expect(await checkFolderCitations(directory, noIndex, signal)).toEqual([])
  expect(preview).toHaveBeenCalledTimes(2)
})

it('cannot infer printed identity from citations, multiple IDs, an absent body or changed bytes', async () => {
  for (const source of [text(title) + '\nReferences\n' + doi, text(title + '\n' + doi + '\n10.5555/other'), title + '\n' + doi]) {
    const found = selection({ 'index.json': JSON.stringify(record), 'article.md': source })
    expect(await checkFolderCitations(directory, found, signal)).toMatchObject([{ status: 'unavailable' }])
  }
  const found = selection({ 'index.json': JSON.stringify(record), 'article.md': text(title + '\n' + doi) })
  for (const changed of [{ version: 'f'.repeat(64) }, { truncated: true }]) {
    preview.mockResolvedValueOnce({ version: found.versions.get('index.json'), truncated: false, text: JSON.stringify(record) })
      .mockResolvedValueOnce({ version: found.versions.get('article.md'), truncated: false, text: text(title + '\n' + doi), ...changed })
    expect(await checkFolderCitations(directory, found, signal)).toMatchObject([{ status: 'unavailable' }])
  }
  found.versions.delete('article.md')
  expect(await checkFolderCitations(directory, found, signal)).toMatchObject([{ status: 'unavailable' }])
})
