import { expect, test, spyOn } from 'bun:test'
import { getEmptyToolPermissionContext, type ToolUseContext } from '../../Tool.js'
import * as search from '../../utils/ripgrep.js'
// Glob's UI reads GrepTool eagerly. Load the pair in registry order in isolated tests.
import '../GlobTool/GlobTool.js'
import { GrepTool } from './GrepTool.js'

const context = {
  abortController: new AbortController(),
  getAppState: () => ({ toolPermissionContext: getEmptyToolPermissionContext() }),
} as unknown as ToolUseContext

test('a single-file rg count without a filename contributes to the page summary', async () => {
  const rg = spyOn(search, 'ripGrep').mockResolvedValue(['17'])
  try {
    const input = { pattern: 'rain', path: 'weather.txt', output_mode: 'count' as const }
    const result = await GrepTool.call(input, context)
    expect(result.data).toMatchObject({ content: '17', numMatches: 17, numFiles: 1 })
    const next = await GrepTool.call({ ...input, offset: 1 }, context)
    expect(next.data).toMatchObject({ content: '', numMatches: 0, numFiles: 0 })
    rg.mockResolvedValue(['file:name:3', '4x', '0', 'missing:', '12.5', 'x:7oops'])
    const mixed = await GrepTool.call(input, context)
    expect(mixed.data).toMatchObject({ numMatches: 3, numFiles: 1 })
  } finally {
    rg.mockRestore()
  }
})

test('content and count distinguish a complete page from a truncated one after empty lines', async () => {
  const lines = 'a:1\r\n\r\nb:2\nc:3\nd:4\n'
  const rg = spyOn(search, 'ripGrep').mockImplementation(async (_args, _path, _signal, page) =>
    search.splitRipgrepOutput(lines, page))
  try {
    const input = { pattern: 'test', offset: 1, head_limit: 2 }
    const content = await GrepTool.call({ ...input, output_mode: 'content' }, context)
    expect(content.data).toMatchObject({ content: 'b:2\nc:3', numLines: 2, appliedLimit: 2, appliedOffset: 1 })
    const count = await GrepTool.call({ ...input, output_mode: 'count', offset: 2 }, context)
    expect(count.data).toMatchObject({ content: 'c:3\nd:4', numFiles: 2, numMatches: 7, appliedOffset: 2 })
    expect(count.data.appliedLimit).toBeUndefined()
    const all = await GrepTool.call({ ...input, output_mode: 'content', head_limit: 0 }, context)
    expect(all.data).toMatchObject({ mode: 'content', content: 'b:2\nc:3\nd:4' })
    expect(all.data.appliedLimit).toBeUndefined()
  } finally {
    rg.mockRestore()
  }
})

test('file matches outside the initial page still participate in global sorting', async () => {
  const rg = spyOn(search, 'ripGrep').mockImplementation(async (_args, _path, _signal, page) =>
    search.splitRipgrepOutput('z.test\ny.test\nx.test\na.test\n', page))
  try {
    // Test mode orders by filename, regardless of file modification times.
    const result = await GrepTool.call({ pattern: 'test', head_limit: 1 }, context)
    expect(result.data).toMatchObject({ filenames: ['a.test'], numFiles: 1, appliedLimit: 1 })
  } finally {
    rg.mockRestore()
  }
})
