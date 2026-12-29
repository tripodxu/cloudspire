import { expect, spyOn, test } from 'bun:test'
import * as fs from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../../pr/test-environment'
import { createStudySandbox } from './studySandbox'
import { parseStudyArgs, runStudy } from './studySession'

function lockedStudy() {
  const { home, cleanup } = createStudySandbox()
  const warnings: string[] = []
  const waits: number[] = []
  let busy = true
  const original = fs.rmSync
  const remove = spyOn(fs, 'rmSync').mockImplementation((dir, options) => {
    if (dir === home && busy) throw Object.assign(Error('EBUSY: fixture cwd'), { code: 'EBUSY' })
    original(dir, options)
  })
  return {
    home, warnings, waits,
    release() { busy = false },
    clean: (resume?: () => void) => cleanup(message => warnings.push(message), async ms => {
      waits.push(ms)
      resume?.()
    }),
    dispose() {
      remove.mockRestore()
      removeTestSandbox(home, 'study-fixture')
    },
  }
}

test('a lingering child cwd can be released between attempts without a warning', async () => {
  const fixture = lockedStudy()
  try {
    fs.mkdirSync(join(fixture.home, 'project'))
    await fixture.clean(() => fixture.release())
    expect(fixture.waits).toHaveLength(1)
    expect(fs.existsSync(fixture.home)).toBe(false)
    expect(fixture.warnings).toEqual([])
    await fixture.clean()
    expect(fixture.waits).toHaveLength(1)
    expect(fixture.warnings).toEqual([])
  } finally { fixture.dispose() }
})

test('a directory substituted at the same path during backoff remains untouched', async () => {
  const outside = createStudySandbox()
  const fixture = lockedStudy()
  const moved = join(outside.home, 'moved')
  const marker = join(fixture.home, 'keep')
  try {
    await fixture.clean(() => {
      fs.renameSync(fixture.home, moved)
      fs.mkdirSync(fixture.home)
      fs.writeFileSync(marker, 'other directory')
      fixture.release()
    })
    expect(fs.readFileSync(marker, 'utf8')).toBe('other directory')
    expect(fixture.warnings).toHaveLength(1)
    expect(fixture.warnings[0]).toContain('changed')
  } finally {
    fixture.dispose()
    await outside.cleanup()
  }
})

test('a persistent lock is bounded and reported once, without throwing over the study result', async () => {
  const fixture = lockedStudy()
  try {
    await fixture.clean()
    expect(fixture.waits.length).toBeGreaterThan(0)
    expect(fixture.waits.reduce((sum, value) => sum + value, 0)).toBeLessThanOrEqual(3100)
    expect(fixture.warnings).toHaveLength(1)
    expect(fixture.warnings[0]).toContain(fixture.home)
    expect(fixture.warnings[0]).toContain('EBUSY')
  } finally { fixture.dispose() }
})

test.if(process.platform === 'win32')('Windows releases the project directory after a child using it exits', async () => {
  const { home, cleanup } = createStudySandbox()
  const cwd = join(home, 'project')
  fs.mkdirSync(cwd)
  const child = Bun.spawn([process.execPath, '--no-env-file', '-e', 'console.log(process.cwd()); await Bun.stdin.text()'], {
    cwd, env: createSandboxedTestEnvironment(home), stdin: 'pipe', stdout: 'pipe', stderr: 'ignore',
  })
  function release() {
    if (child.exitCode === null) child.stdin.end()
    return child.exited
  }
  const waits: number[] = []
  const warnings: string[] = []
  try {
    const ready = await child.stdout.getReader().read()
    expect(relative(cwd, new TextDecoder().decode(ready.value).trim())).toBe('')
    expect(child.exitCode).toBeNull()
    await cleanup(message => warnings.push(message), async ms => {
      waits.push(ms)
      await release()
    })
    expect(waits.length).toBeGreaterThan(0)
    expect(child.exitCode).toBe(0)
    expect(warnings).toEqual([])
    expect(fs.existsSync(home)).toBe(false)
  } finally {
    await release()
    removeTestSandbox(home, 'study-fixture')
  }
})

test('failed activation cleans only the private sandbox and preserves the original failure', async () => {
  const fixture = createStudySandbox()
  const input = join(fixture.home, 'input')
  const question = join(fixture.home, 'question.txt')
  const out = join(fixture.home, 'output')
  try {
    fs.mkdirSync(input)
    fs.writeFileSync(question, 'Compare these columns.')
    fs.writeFileSync(join(input, 'table.csv'), 'a,b\n1,2\n')
    const options = parseStudyArgs(['--input', input, '--question', question, '--out', out, '--allow-live'])
    let sandbox = ''
    await expect(runStudy(options, async path => {
      sandbox = dirname(path)
      throw Error('fixture activation failed')
    })).rejects.toThrow('fixture activation failed')
    expect(sandbox).not.toBe('')
    expect(fs.existsSync(sandbox)).toBe(false)
    expect(fs.existsSync(join(out, 'prompt.txt'))).toBe(true)
    expect(fs.existsSync(question)).toBe(true)
  } finally { await fixture.cleanup() }
})
