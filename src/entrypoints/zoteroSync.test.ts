import { expect, test } from 'bun:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { importRecords } from '../server/services/research/library/ingest.js'
import { PaperStore } from '../server/services/research/library/storage.js'
import { runZoteroSync } from './zoteroSync.js'

const args = ['--library', 'users/321', '--collection', 'TEST5678']
const key = 'fixture_zotero_api_key'

test('shipped CLI path shows sync help without configuration, then fails closed without credentials', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'zotero-entry-'))
  try {
    const run = (...options: string[]) => Bun.spawnSync([
      process.execPath, '--no-env-file', join(import.meta.dir, 'cli.tsx'), 'zotero-sync', ...options,
    ], {
      cwd, timeout: 10_000, env: { HOME: cwd, USERPROFILE: cwd, CLAUDE_CONFIG_DIR: cwd,
        SYSTEMROOT: process.env.SYSTEMROOT, PATH: process.env.PATH, CI: '1' },
    })
    const help = run('--help')
    expect(help.exitCode).toBe(0)
    expect(help.stdout.toString()).toContain('pull|preview|apply')
    const pull = run('pull', ...args, '--out', 'collection.json')
    expect(pull.exitCode).toBe(1)
    expect(pull.stderr.toString()).toContain('missing-or-invalid-key')
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})

test('command output imports twice through PaperLibrary without duplicates and cannot clobber a prior export', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'zotero-pull-'))
  const store = new PaperStore({ home: cwd, scopeId: 'isolated', create: true })
  try {
    const log: string[] = []
    const out = (line: string) => log.push(line)
    const command = (...options: string[]) => runZoteroSync(['pull', ...args, ...options], {
      cwd, env: { CLOUDSPIRE_ZOTERO_API_KEY: key }, stdout: out, stderr: out,
      transport: async path => {
        const url = new URL(path)
        if (url.pathname === '/keys/current') return Response.json({ userID: 321, access: { user: { library: true } } })
        if (url.pathname.endsWith('/TEST5678')) return Response.json({ key: 'TEST5678', version: 2 })
        const headers = { 'Last-Modified-Version': '7', 'Total-Results': '1' }
        if (url.searchParams.get('format') === 'versions') return Response.json({ XYZU2345: 5 }, { headers })
        return Response.json([{ key: 'XYZU2345', version: 5, data: {
          itemType: 'preprint', title: 'Temperature study', extra: 'arXiv: 2306.12345v2', tags: [],
          collections: ['TEST5678'], note: 'private note', creators: [{ creatorType: 'author', name: 'Team' }],
        } }], { headers })
      },
    })
    expect(await command('--out', 'delta.json')).toBe(0)
    const input = await readFile(join(cwd, 'delta.json'), 'utf8')
    expect(input).not.toContain('private note')
    expect(input).not.toContain(key)
    const op = { store, actor: 'owner', signal: new AbortController().signal,
      external: async (): Promise<Uint8Array> => { throw Error('Unexpected PDF') }, check() {} }
    const load = (requestId: string) => importRecords(op, { input, format: 'zotero', requestId }).items[0]!
    const original = load('first')
    expect(original.outcome).toBe('created')
    expect(load('again')).toMatchObject({ id: original.id, outcome: 'unchanged', revision: original.revision })
    expect(store.count()).toBe(1)
    expect(store.require(original.id).citation).toMatchObject({ title: 'Temperature study', arxiv: '2306.12345v2' })
    expect(await command('--after', 'delta.json', '--out', 'delta.json')).toBe(1)
    expect(await readFile(join(cwd, 'delta.json'), 'utf8')).toBe(input)
    expect(await command('--after', 'delta.json', '--out', 'second.json')).toBe(0)
    expect(JSON.parse(log.at(-1)!)).toMatchObject({ status: 'unchanged', count: 0 })
    expect(log.join('')).not.toContain(key)
  } finally {
    store.close()
    await rm(cwd, { recursive: true, force: true })
  }
})

test('offline guards reject credentials in arguments, an unconfirmed write or escaping output before transport', async () => {
  let calls = 0
  const errors: string[] = []
  const cwd = await mkdtemp(join(tmpdir(), 'zotero-guard-'))
  try {
    for (const argv of [['pull', '--out', '../escape.json'], ['apply', '--input', 'missing.json'],
      ['preview', '--api-key', key], ['pull', '--out', 'papers.json', '--approve', key]]) {
      const code = await runZoteroSync([...argv, ...args], { cwd, env: { CLOUDSPIRE_ZOTERO_API_KEY: key },
        stderr: message => errors.push(message), transport: async () => { calls++; throw Error(key) } })
      expect(code).toBe(1)
    }
    expect(errors.join('')).not.toContain(key)
    expect(calls).toBe(0)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})
