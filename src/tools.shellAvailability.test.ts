import { afterAll, describe, expect, test } from 'bun:test'
import { getEmptyToolPermissionContext } from './Tool.js'
import { tryFindGitBashPath } from './utils/windowsPaths.js'

const originalGitBashPath = process.env.CLAUDE_CODE_GIT_BASH_PATH
const originalSimple = process.env.CLAUDE_CODE_SIMPLE

function clearGitBashPathCache(): void {
  const memoizedTryFindGitBashPath =
    tryFindGitBashPath as typeof tryFindGitBashPath & {
      cache: { clear(): void }
    }
  memoizedTryFindGitBashPath.cache.clear()
}

afterAll(() => {
  if (originalGitBashPath === undefined) {
    delete process.env.CLAUDE_CODE_GIT_BASH_PATH
  } else {
    process.env.CLAUDE_CODE_GIT_BASH_PATH = originalGitBashPath
  }

  if (originalSimple === undefined) delete process.env.CLAUDE_CODE_SIMPLE
  else process.env.CLAUDE_CODE_SIMPLE = originalSimple
  clearGitBashPathCache()
})

test('bare research checks must be explicitly selected and still obey deny rules', async () => {
  const { getTools } = await import('./tools.js')
  const previous = process.env.CLAUDE_CODE_SIMPLE
  try {
    process.env.CLAUDE_CODE_SIMPLE = '1'
    const context = getEmptyToolPermissionContext()
    expect(getTools(context).some(tool => tool.name === 'ResearchStudy')).toBe(false)
    const cli = { ...context, alwaysAllowRules: { cliArg: ['ResearchStudy'] } }
    expect(getTools(cli).some(tool => tool.name === 'ResearchStudy')).toBe(true)
    expect(getTools({ ...cli, alwaysDenyRules: cli.alwaysAllowRules }).some(tool => tool.name === 'ResearchStudy')).toBe(false)
  } finally {
    if (previous === undefined) delete process.env.CLAUDE_CODE_SIMPLE
    else process.env.CLAUDE_CODE_SIMPLE = previous
  }
})

describe('Windows shell tool exposure', () => {
  test('substitutes PowerShell for Bash when Git Bash is unavailable', async () => {
    if (process.platform !== 'win32') return

    process.env.CLAUDE_CODE_GIT_BASH_PATH =
      'C:\\missing-git-bash\\bash.exe'
    clearGitBashPathCache()
    const { getAllBaseTools, getTools } = await import('./tools.js')

    const baseToolNames = getAllBaseTools().map(tool => tool.name)
    expect(baseToolNames).toContain('PowerShell')
    expect(baseToolNames).not.toContain('Bash')

    process.env.CLAUDE_CODE_SIMPLE = '1'
    const simpleToolNames = getTools(getEmptyToolPermissionContext()).map(
      tool => tool.name,
    )
    expect(simpleToolNames).toEqual(['PowerShell', 'Read', 'Edit'])
  })
})
