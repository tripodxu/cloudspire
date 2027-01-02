import { expect, test } from 'bun:test'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { clearBundledSkills, getBundledSkills, registerBundledSkill } from './bundledSkills.js'

test('catalog discovery skips reference payloads and concurrent invocations share a single extraction', async () => {
  let reads = 0
  const name = 'lazy-skill-files'
  clearBundledSkills()
  try {
    registerBundledSkill({
      name, description: 'Visible before loading the references',
      files() {
        reads++
        return { 'refs/input.md': 'per-process content' }
      },
      async getPromptForCommand(args) {
        return [{ type: 'text', text: args }]
      },
    })
    const [command] = getBundledSkills()
    expect(command?.description).toBe('Visible before loading the references')
    expect(reads).toBe(0)
    if (command?.type !== 'prompt' || !command.skillRoot) throw Error('Expected an extractable skill')
    const root = command.skillRoot
    expect(existsSync(root)).toBe(false)
    try {
      const requests = ['first', 'second']
      const responses = await Promise.all(requests.map(arg => command.getPromptForCommand(arg, {} as never)))
      expect(reads).toBe(1)
      expect(readFileSync(join(root, 'refs', 'input.md'), 'utf8')).toBe('per-process content')
      for (const [index, blocks] of responses.entries()) {
        expect(blocks).toEqual([{ type: 'text', text: `Base directory for this skill: ${root}\n\n${requests[index]}` }])
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  } finally {
    clearBundledSkills()
  }
})

test('an unavailable lazy payload never grants a base directory or hides the command prompt', async () => {
  clearBundledSkills()
  try {
    for (const [index, files] of [
      () => ({}),
      () => { throw Error('payload unavailable') },
    ].entries()) {
      registerBundledSkill({
        name: 'unavailable-skill-' + index, description: 'Built-in prompt', files,
        async getPromptForCommand() { return [{ type: 'text', text: 'Instructions only' }] },
      })
    }
    for (const command of getBundledSkills()) {
      if (command.type !== 'prompt' || !command.skillRoot) throw Error('Expected an extractable skill')
      expect(await command.getPromptForCommand('', {} as never)).toEqual([{ type: 'text', text: 'Instructions only' }])
      expect(existsSync(command.skillRoot)).toBe(false)
    }
  } finally {
    clearBundledSkills()
  }
})
