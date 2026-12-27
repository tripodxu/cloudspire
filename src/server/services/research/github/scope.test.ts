import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../../../../../scripts/pr/test-environment.js'
import { getClaudeConfigHomeDir } from '../../../../utils/envUtils.js'
import { databasePath } from './database.js'
import { bindSessionProject, GitHubGrant } from './scope.js'

test('live worktree changes, detached updates and replacement invalidate the original project capability', async () => {
  const saved = { ...process.env }
  const home = mkdtempSync(join(tmpdir(), 'github-scope-'))
  try {
    const env = createSandboxedTestEnvironment(home)
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, env)
    const filePath = join(home, 'parent.jsonl')
    writeFileSync(filePath, '{}\n')
    const one = join(home, 'one')
    const two = join(home, 'two')
    mkdirSync(one)
    mkdirSync(two)
    let live = ''
    let workDir = one
    const launch = async () => ({ workDir, filePath, projectDir: 'synthetic', customTitle: null, transcriptMessageCount: 0 })
    const bind = () => bindSessionProject(launch, () => live)
    const project = await bind()
    const dir = realpathSync(one)
    const metadata = statSync(dir, { bigint: true })
    const fingerprint = (fields: string[]) => createHash('sha256').update(JSON.stringify(fields)).digest('hex')
    const key = 'project-' + fingerprint([
      process.platform === 'win32' ? dir.toLowerCase() : dir, String(metadata.dev), String(metadata.ino),
    ])
    expect(project.projectKey).toEqual(key)
    expect(project.scopeId).toEqual(fingerprint([getClaudeConfigHomeDir(), key]))
    const owner = { ...project, host: 'github.com', visibility: 'public' as const, principal: 'anonymous' }
    expect(databasePath(owner)).toInclude(join(key, 'github'))
    expect(() => databasePath({ ...owner, scopeId: 'wrong' })).toThrow()
    const grant = new GitHubGrant('parent', project, () => true)
    await grant.renew()
    live = two
    expect(project.current()).toBeFalse()
    expect(() => grant.guard()).toThrow()
    expect(grant.controller.signal.aborted).toBeTrue()
    const moved = await bind()
    expect(moved.scopeId).not.toEqual(project.scopeId)
    // The live directory wins even if the still-open file has not changed yet.
    expect(await moved.renew!()).toBeTrue()
    live = ''
    workDir = two
    const detached = new GitHubGrant('parent', project, () => true)
    await expect(detached.renew()).rejects.toThrow()
    expect(detached.controller.signal.aborted).toBeTrue()
    renameSync(filePath, filePath + '.old')
    writeFileSync(filePath, '{}\n')
    expect(moved.current()).toBeFalse()
    expect((await bind()).current()).toBeTrue()
  } finally {
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, saved)
    removeTestSandbox(home, 'github-scope')
  }
})
