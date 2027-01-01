import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DesktopHost } from '../../../desktop/src/lib/desktopHost/types'
import { parse } from './desktop'
import { createFolderProbe, folderFiles, folderName, otherName, paperName, reviewName, scriptName } from './desktopFolder'
import { shell } from './desktopShell'

test('the offline folder run is a standalone opt-in desktop scenario', () => {
  expect(parse(['--assistant-folder'])).toBe('assistant-folder')
  expect(() => parse(['--assistant-folder', '--assistant'])).toThrow()
  expect(() => parse(['--full', '--only', 'assistant-folder'])).toThrow()
})

// Execute the exact browser bridge with an in-process Request adapter. No
// browser, listener, local user profile or external service is involved.
async function exercise(check: (context: {
  directory: string
  files: DesktopHost['files']
  pdf: string
  probe: ReturnType<typeof createFolderProbe>
  read: (name?: string, binding?: string) => Promise<unknown>
  verifySources: () => Promise<void>
  displayed: () => void
}) => Promise<void>) {
  const project = mkdtempSync(join(tmpdir(), 'cloudspire-folder-'))
  try {
    let planning = false
    let inventory = false
    const probe = createFolderProbe(project, async () => { planning = true }, () => inventory)
    const directory = join(project, folderName)
    const folderBridge = folderFiles(probe.route)
    const page = shell('<script type="module" src="/src/main.tsx"></script>',
      'fixture-session', 'http://127.0.0.1:1', 'fixture-only', undefined, { folderBridge })
    expect(page).not.toContain(probe.line)
    expect(page).not.toContain(directory)
    expect(page).toContain(folderBridge)
    const adapter = (url: string, init: RequestInit) => probe.receive(new Request('http://127.0.0.1:1' + url, init))
    const files = new Function('fetch', 'return ' + folderBridge)(adapter) as DesktopHost['files']
    const listing = await files.listResearchResources!(directory)
    expect(planning).toBe(true)
    expect(listing?.resources.map(row => row.name).sort()).toEqual([paperName, scriptName, otherName])
    const version = listing!.resources.find(row => row.name === scriptName)!.version!
    expect(version).toMatch(/^[a-f0-9]{64}$/)
    const read = (name = scriptName, binding = version) => files.readResearchResource!(directory, name, binding)
    const review = join(project, reviewName)
    const pdf = join(project, 'alpha.pdf')
    async function verifySources() {
      const list = await files.listResearchResources!(review, 'citations')
      expect(list?.resources).toHaveLength(5)
      for (const { name, version } of list!.resources) {
        const item = name.endsWith('.csv')
          ? await files.readResearchTableResource!(review, name, version!)
          : await files.readResearchResource!(review, name, version!)
        expect(item).toMatchObject({ version, truncated: false })
      }
      expect(await files.listResearchResources!(review, 'citations')).toEqual(list)
      expect(page).not.toContain(pdf)
      const paper = await files.readResearchFile(pdf)
      expect(paper?.name).toBe('alpha.pdf')
      expect(paper?.data).toBe(readFileSync(pdf).toString('base64'))
      expect(page).not.toContain(paper!.data)
    }
    await check({ directory, files, pdf, probe, read, verifySources, displayed: () => { inventory = true } })
  } finally {
    rmSync(project, { recursive: true, force: true })
  }
}

test('only the selected version is excerpted once, with no script execution or fixed answer', () =>
  exercise(async ({ probe, read, displayed, verifySources }) => {
    displayed()
    expect(await read()).toMatchObject({ text: expect.stringContaining('\n' + probe.line + '\n') })
    await verifySources()
    expect(probe.verify()).toMatchObject({ lists: 1, reads: 1, checked: 2, boundFiles: 5, paperReads: 1, rejected: 0, executionMarkers: 0 })
    await expect(read()).rejects.toThrow()
    expect(probe.verify).toThrow()
  }))

test('a valid listing still cannot silently preview content before the inventory is shown', () =>
  exercise(async ({ probe, read }) => {
    await expect(read()).rejects.toThrow()
    expect(probe.verify).toThrow()
  }))

test('wrong file, wrong binding and a replaced file all fail the offline run', () =>
  exercise(async ({ directory, probe, read, displayed }) => {
    displayed()
    await expect(read(otherName)).rejects.toThrow()
    await expect(read(scriptName, '0'.repeat(64))).rejects.toThrow()
    writeFileSync(join(directory, scriptName), '# changed since listing\n')
    await expect(read()).rejects.toThrow()
    expect(probe.verify).toThrow()
  }))

test('the paper bridge cannot read early, switch paths or serve changed bytes', () =>
  exercise(async ({ directory, files, pdf, read, displayed, verifySources }) => {
    await expect(files.readResearchFile(pdf)).rejects.toThrow()
    displayed()
    await read()
    await verifySources()
    await expect(files.readResearchFile(join(directory, paperName))).rejects.toThrow()
    writeFileSync(pdf, readFileSync(join(directory, paperName)))
    await expect(files.readResearchFile(pdf)).rejects.toThrow()
  }))

test('an unrelated provider request or execution marker invalidates a correct preview', () =>
  exercise(async ({ directory, probe, read, displayed, verifySources }) => {
    displayed()
    await read()
    await verifySources()
    const marker = join(directory, 'scripts/precipitation.executed')
    writeFileSync(marker, '')
    expect(probe.verify).toThrow('executed')
    rmSync(marker)
    const unexpected = new Request('http://127.0.0.1:1/v1/messages', { method: 'POST' })
    expect((await probe.receive(unexpected)).status).toBe(403)
    expect(probe.verify).toThrow()
  }))
