import { beforeEach, expect, test, vi } from 'vitest'
import { folderPaperName, listFolderData, readFolder } from './folderInventory'

const header = vi.fn()
const list = vi.fn()
vi.mock('@/lib/desktopHost', () => ({ getDesktopHost: () => ({ files: { readResearchTableHeader: header, listResearchData: list } }) }))
vi.mock('./sources', () => ({ AssistantSourceError: class extends Error {} }))
const signal = new AbortController().signal

beforeEach(() => {
  header.mockReset().mockResolvedValue('time,value')
  list.mockReset()
})

test('uses validated relative paper names and never leaks a different folder or a Windows alias', () => {
  expect(folderPaperName('D:\\Lab', 'd:/lab/observations/a.pdf')).toBe('observations/a.pdf')
  expect(folderPaperName('/data', '/data/papers/a.pdf')).toBe('papers/a.pdf')
  for (const path of ['D:/Lab2/x.pdf', 'D:/Lab/../x.pdf', 'D:/Lab/.hidden/x.pdf', 'D:/Lab/LABORA~1/x.pdf',
    'D:/Lab/COM1.pdf', 'D:/Lab/x.csv', 'D:/Lab/x.pdf:alternate.pdf']) {
    expect(() => folderPaperName('D:/Lab', path)).toThrow()
  }
})

test('disambiguates same-name tables but preserves the original identity of a single follow-up table', async () => {
  const rows = await readFolder(['/work/A/obs.csv', '/work/B/obs.csv'], false, signal, '/work')
  expect(rows.entries.map(row => row.name)).toEqual(['A/obs.csv', 'B/obs.csv'])
  const single = await readFolder(['/work/A/obs.csv'], false, signal, '/work')
  expect(single.entries[0]?.name).toBe('obs.csv')
})

test('validates the entire selection before reading, while the legacy data listing stays top-level only', async () => {
  await expect(readFolder(['/work/obs.csv', '/others/obs.csv'], false, signal, '/work')).rejects.toThrow()
  await expect(readFolder(['D:/work/obs.csv', 'd:/work/Obs.csv'], false, signal, 'D:/work')).rejects.toThrow()
  list.mockResolvedValue(['/work/nested/obs.csv'])
  await expect(listFolderData('/work', signal)).rejects.toThrow()
  expect(header).not.toHaveBeenCalled()
})
