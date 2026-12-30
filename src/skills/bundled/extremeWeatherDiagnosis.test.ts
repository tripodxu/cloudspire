import { expect, test } from 'bun:test'
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { clearBundledSkills } from '../bundledSkills.js'
import { getInitializedBundledSkills } from './index.js'

test('the weather skill ships its complete kit and extracts it once, on first use', async () => {
  clearBundledSkills()
  const name = 'extreme-weather-diagnosis'
  const matches = getInitializedBundledSkills().filter(cmd => cmd.name === name)
  expect(matches).toHaveLength(1)
  const [skill] = matches
  if (skill?.type !== 'prompt' || !skill.skillRoot) throw Error('Expected a bundled skill with files')
  const root = skill.skillRoot
  expect(skill).toMatchObject({ source: 'bundled', userInvocable: true, disableModelInvocation: false })
  expect(existsSync(root)).toBe(false)
  try {
    const requests = ['Verify an observed storm.', 'Check the unit conversion.']
    const prompts = await Promise.all(requests.map(q => skill.getPromptForCommand(q, {} as never)))
    for (const [i, blocks] of prompts.entries()) {
      const first = blocks[0]
      if (first?.type !== 'text') throw Error('Missing skill instructions')
      expect(first.text).toStartWith('Base directory for this skill: ' + root)
      expect(first.text).toContain('scripts/selfcheck_wx_common.py')
      expect(first.text).toContain(requests[i]!)
      expect(first.text).not.toContain(requests[1 - i]!)
    }
    const source = join(import.meta.dir, name)
    const files = readdirSync(source, { recursive: true, withFileTypes: true })
      .filter(item => item.isFile() && /\.(md|py)$/.test(item.name))
    expect(files.filter(file => file.name.endsWith('.py'))).toHaveLength(5)
    expect(files.filter(file => file.name.endsWith('.md'))).toHaveLength(8)
    for (const file of files) {
      const full = join(file.parentPath, file.name)
      const dest = join(root, full.slice(source.length + 1))
      expect(readFileSync(dest, 'utf8')).toBe(readFileSync(full, 'utf8'))
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
    clearBundledSkills()
  }
})
