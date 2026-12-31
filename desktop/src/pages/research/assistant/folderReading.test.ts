import { beforeEach, expect, it, vi } from 'vitest'
import { discoverFolder, focusFolder, listedResources } from './folderDiscovery'
import { readFolderSelection } from './folderReading'
import { folderReadingScope, planResearch } from './intent'

const list = vi.fn()
const preview = vi.fn()
vi.mock('@/lib/desktopHost', () => ({
  getDesktopHost: () => ({ files: { listResearchResources: list, readResearchResource: preview } }),
}))
vi.mock('./sources', () => ({ AssistantSourceError: class extends Error {} }))

const root = 'D:\\climate'
const signal = new AbortController().signal
const resources = [
  { name: 'rainfall.pdf', kind: 'paper', size: 120, version: 'a'.repeat(64) },
  { name: 'rainfall.py', kind: 'code', size: 35, version: 'b'.repeat(64) },
  { name: 'rainfall.md', kind: 'note', size: 60, version: 'c'.repeat(64) },
]
const coverage = { directories: 1, candidates: 3, scanned: 3, skipped: 0, truncated: false }
const route = (text: string, current = false) => planResearch({
  text, enabled: true, workDir: 'D:/workspace', attachments: [], reuse: false,
  ...(current && { pendingFolder: true, pendingResources: true, pendingInventory: [] }),
})

beforeEach(() => {
  list.mockReset().mockResolvedValue({ resources, coverage })
  preview.mockReset().mockImplementation(async (_: string, name: string, version: string) =>
    ({ text: 'rainfall = observed', truncated: false, version, name }))
})

it.each([
  ['只读降水论文，不看脚本', '请只读刚才找到的降水论文，不看脚本', ['rainfall.pdf']],
  ['阅读降水脚本，排除论文', '请读刚才的降水脚本，排除论文', ['rainfall.py']],
  ['读取降水资料，跳过代码和笔记', '读取刚才的降水资料，跳过代码和笔记', ['rainfall.pdf']],
  ['Read rainfall papers, not scripts', 'Read the rainfall papers you found, not scripts', ['rainfall.pdf']],
  ['Read rainfall scripts, except papers', 'Read those rainfall scripts, except papers', ['rainfall.py']],
  ['Read rainfall materials excluding scripts', 'Read those rainfall materials excluding scripts', ['rainfall.md', 'rainfall.pdf']],
  ['降水论文和脚本，只读论文', '刚才找到的降水论文和脚本，只读论文', ['rainfall.pdf']],
  ['Of the rainfall papers and scripts, read only the scripts', 'Of the rainfall papers and scripts you found, read only the scripts', ['rainfall.py']],
  ['只读降水论文，不看脚本', '只读降水论文，不看脚本', ['rainfall.pdf']],
  ['Read only rainfall scripts', 'Read only rainfall scripts', ['rainfall.py']],
  ['读降水资料，脚本除外', '读刚才的降水资料，脚本除外', ['rainfall.md', 'rainfall.pdf']],
  ['读降水资料，不含论文和脚本', '读这些降水资料，不含论文和脚本', ['rainfall.md']],
  ['Read rainfall materials apart from scripts', 'Read those rainfall materials, scripts excluded', ['rainfall.md', 'rainfall.pdf']],
  ['Read rainfall papers rather than scripts', 'Read those rainfall papers rather than scripts', ['rainfall.pdf']],
] as const)('keeps a file-type exclusion on both initial and later reads: %s', async (initial, follow, names) => {
  for (const later of [false, true]) {
    preview.mockClear()
    const question = later ? follow : initial
    const plan = route(later ? follow : root + '\n' + initial, later)
    expect(plan).toMatchObject({ type: 'local', localOnly: true, question,
      ...(later ? { resourceFollowUp: true } : { folderScope: 'auto', folders: [root] }) })
    const scope = folderReadingScope(question, true)
    expect(scope).toBeDefined()
    const inventory = (await discoverFolder(root, later ? '' : initial, signal))!
    if (!later) expect(inventory.resources.map(item => item.name).sort()).toEqual(names)
    const found = later ? focusFolder(inventory, follow) : inventory
    const result = await readFolderSelection({ directory: root, found, folder: { entries: [], more: false } }, scope!, signal)
    const opened = [...result.papers.map(item => 'path' in item ? item.path.split('\\').pop() : 'identifier'),
      ...preview.mock.calls.map(call => call[1])]
    expect(opened.sort()).toEqual(names)
    for (const [, name, version] of preview.mock.calls) {
      expect(version).toBe(resources.find(row => row.name === name)?.version)
    }
  }
})

it.each([
  '读刚才找到的论文，排除论文', '读刚才找到的资料，排除论文和脚本和报告',
  '读刚才的论文，排除部分脚本', '读刚才的脚本，不看某些文件', '读它们，跳过上次那篇',
  'Read the papers you found, except papers', 'Read those papers except the confidential ones',
  'Read those, excluding old files', 'Skip the scripts you found', '只读论文，不看某些文件',
  '全都不读', '不看脚本', '跳过脚本', 'Do not read anything', 'Skip scripts',
  '读刚才的资料，不碰未发表的脚本', '读刚才的资料，部分论文除外',
  'Read those resources leaving out some scripts', 'Read all but the scripts you found',
  '只读脚本，排除公开部分',
])('keeps an empty or unclear exclusion out of ordinary chat: %s', question => {
  expect(route(question, true)).toMatchObject({ type: 'error' })
  expect(folderReadingScope(question, true)).toBeUndefined()
  expect(preview).not.toHaveBeenCalled()
})

it.each([
  '请列出刚才找到的分析降水异常的论文', '请只读刚才的降水论文标题',
  'List the papers you found that explain rainfall', 'Read only the titles of those rainfall papers',
])('never treats a title or list as permission to open a file: %s', question => {
  expect(route(question, true)).toMatchObject({ type: 'local', inventoryFollowUp: true, localOnly: true })
  expect(folderReadingScope(question, true)).toBeUndefined()
})

it.each(['只阅读降水论文，忽略报告', '只读降水论文，不看脚本', 'Read only rainfall papers'])(
  'keeps an explicitly limited folder read out of the paper importer: %s', text => {
    const dropped = planResearch({ text, enabled: true, workDir: 'D:/workspace', reuse: false,
      attachments: [{ path: root, isDirectory: true }] })
    for (const routeFound of [dropped, route('论文目录：' + root + '\n' + text)]) {
      expect(routeFound).toMatchObject({ type: 'local', folderScope: 'auto', localOnly: true, folders: [root] })
    }
  },
)

it('a filtered listing grants no read and cannot substitute an excluded or unversioned file', async () => {
  const inventory = (await discoverFolder(root, '', signal))!
  const listing = '只列出刚才的降水论文，不看脚本'
  expect(route(listing, true)).toMatchObject({ type: 'local', inventoryFollowUp: true, localOnly: true })
  expect(folderReadingScope(listing, true)).toBeUndefined()
  const found = listedResources(inventory, listing)!
  expect(found.resources.map(item => item.name)).toEqual(['rainfall.pdf'])
  found.versions.delete('rainfall.pdf')
  const scope = folderReadingScope('读它们')!
  const read = () => readFolderSelection({ directory: root, found, folder: { entries: [], more: false } }, scope, signal)
  expect(await read()).toMatchObject({ papers: [], reading: { unavailable: 1, items: [] } })
  found.resources = []
  expect(await read()).toMatchObject({ papers: [], reading: { unmatched: true, items: [] } })
  expect(preview).not.toHaveBeenCalled()
  expect(list).toHaveBeenCalledTimes(1)
})
