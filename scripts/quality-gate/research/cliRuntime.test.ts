import { expect, mock, spyOn, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeSandboxDirectory } from '../sandbox'
import { disk, startLane } from './cliRuntime'
import { createSandboxedTestEnvironment } from '../../pr/test-environment'
import { candidateRoot, researchEvidenceDirectory } from './baseline'

test('reusing a CLI evidence file keeps the first report and declines the run before exporting a baseline', async () => {
  const parent = await researchEvidenceDirectory()
  const root = await mkdtemp(join(parent, 'research-cli-report-'))
  try {
    const file = join(root, 'cli-bare.json')
    await writeFile(file, 'original measurement')
    const run = Bun.spawn([process.execPath, '--no-env-file', join(import.meta.dir, 'cli.ts'), '--smoke', 'bare'], {
      cwd: candidateRoot,
      env: createSandboxedTestEnvironment(join(root, 'home'), { CLOUDSPIRE_RESEARCH_EVIDENCE: root }),
      stdin: 'ignore', stdout: 'ignore', stderr: 'pipe',
    })
    const [code, err] = await Promise.all([run.exited, new Response(run.stderr).text()])
    expect(code).not.toBe(0)
    expect(err).toContain('Choose a fresh CLI evidence directory')
    expect(await readFile(file, 'utf8')).toBe('original measurement')
  } finally {
    await removeSandboxDirectory(root)
  }
})

test('a synchronous CLI spawn failure closes the loopback fixture before rejecting', async () => {
  const root = await mkdtemp(join(tmpdir(), 'research-cli-start-'))
  const failure = new Error('synthetic spawn failure')
  let closed = false
  const stop = mock(async () => {
    await Bun.sleep(0)
    closed = true
  })
  const serve = spyOn(Bun, 'serve').mockReturnValue({ port: 12345, stop } as unknown as ReturnType<typeof Bun.serve>)
  const spawn = spyOn(Bun, 'spawn').mockImplementation(() => { throw failure })
  try {
    const launch = async () => startLane(root, join(root, 'profile'), root, 'ordinary', false)
    await expect(launch()).rejects.toBe(failure)
    expect(stop).toHaveBeenCalledTimes(1)
    expect(stop).toHaveBeenCalledWith(true)
    expect(closed).toBeTrue()
  } finally {
    spawn.mockRestore()
    serve.mockRestore()
    await removeSandboxDirectory(root)
  }
})

test('disk evidence separates ordinary writes from research state without paths, keys or values', async () => {
  const root = await mkdtemp(join(tmpdir(), 'research-cli-disk-'))
  try {
    const privateName = 'do-not-export-private-name'
    const secret = 'do-not-export-secret'
    const text = JSON.stringify({ type: 'user', message: '你好', slug: privateName, contextScope: secret,
      [privateName]: secret }) + '\r\n'
    const unknown = JSON.stringify({ type: privateName, cwd: root }) + '\n'
    const invalid = secret + '\n'
    const transcript = text + unknown + invalid
    await mkdir(join(root, 'transpiler'))
    await mkdir(join(root, 'research-' + privateName))
    await writeFile(join(root, 'transpiler', privateName), 'abcd')
    await writeFile(join(root, privateName + '.jsonl'), transcript)
    await writeFile(join(root, 'settings.json'), JSON.stringify({ [privateName]: secret }))
    await writeFile(join(root, 'research-' + privateName, 'ledger.json'), '[]')
    await writeFile(join(root, privateName + '.sqlite-wal'), '123')
    await writeFile(join(root, privateName), secret)
    const result = disk(root)
    expect(result.research).toEqual(['directory'])
    expect(result.indexBytes).toBe(3)
    expect(result.categories).toMatchObject({
      transpiler: { files: 1, bytes: 4 }, research: { files: 1, bytes: 2 }, index: { files: 1, bytes: 3 },
      jsonl: { files: 1, bytes: Buffer.byteLength(transcript) }, settings: { files: 1 }, other: { files: 1 },
    })
    expect(Object.values(result.categories).reduce((n, item) => n + item.bytes, 0)).toBe(result.bytes)
    expect(result.records).toMatchObject({
      user: {
        count: 1, bytes: Buffer.byteLength(text), keys: 5,
        valueBytes: { message: 8, slug: privateName.length + 2, contextScope: secret.length + 2 },
      },
      other: { count: 1, bytes: Buffer.byteLength(unknown) },
      malformed: { count: 1, bytes: Buffer.byteLength(invalid) },
    })
    for (const value of [privateName, secret, root, '你好']) expect(JSON.stringify(result)).not.toContain(value)
  } finally {
    await removeSandboxDirectory(root)
  }
})
