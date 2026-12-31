import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createResearchFiles } from '../../../desktop/electron/services/researchFiles'
import { createSyntheticPdf } from '../../../src/server/services/research/library/pdfFixture'

export const folderName = 'Field Notes'
export const scriptName = 'scripts/precipitation.py'
export const otherName = 'scripts/temperature.py'
export const paperName = 'papers/rainfall.pdf'

// Keep both the file contents and version bindings out of the initial HTML.
// Only the two explicit host operations can reach the temporary fixture.
export function folderFiles(route: string) {
  assert.match(route, /^\/research-folder-[a-f0-9-]{36}$/)
  return `(() => {
    const call = async (...args) => {
      const response = await fetch(${JSON.stringify(route)}, {
        method: 'POST', redirect: 'error', credentials: 'omit', body: JSON.stringify(args)
      })
      if (!response.ok) throw Error('Unexpected local folder operation')
      return response.json()
    }
    return {
      listResearchResources: (...args) => call('list', ...args),
      readResearchResource: (...args) => call('read', ...args),
      readResearchPaper: () => call('unexpected'),
      readResearchFile: () => call('unexpected'),
      listResearchPapers: () => call('unexpected'),
      listResearchData: () => call('unexpected')
    }
  })()`
}

// Offline engineering fixture. Run the real desktop file service against
// an isolated directory, never a path chosen by the browser or a model.
export function createFolderProbe(project: string, beforeList: () => Promise<void>, inventorySeen: () => boolean) {
  const directory = join(project, folderName)
  mkdirSync(directory)
  mkdirSync(join(directory, 'scripts'))
  mkdirSync(join(directory, 'papers'))
  const line = 'precipitation = []  # offline sample ' + crypto.randomUUID().slice(0, 8)
  const program = (body: string) =>
    ['# Offline preview fixture', 'from pathlib import Path', 'Path(__file__).with_suffix(".executed").touch()', body, ''].join('\n')
  writeFileSync(join(directory, scriptName), program(line))
  writeFileSync(join(directory, otherName), program('temperature = []'))
  writeFileSync(join(directory, paperName), createSyntheticPdf([['Offline fixture']], { title: 'Rainfall fixture', author: 'Synthetic' }))

  const host = createResearchFiles(() => true)
  const route = '/research-folder-' + crypto.randomUUID()
  let version: string | undefined
  let lists = 0
  let reads = 0
  let rejected = 0
  return {
    route, line,
    async receive(request: Request) {
      try {
        const url = new URL(request.url)
        assert.ok(request.method === 'POST' && url.pathname === route && !url.search && !request.headers.has('authorization'))
        const body = await request.text()
        assert.ok(body.length < 4096)
        const args = JSON.parse(body)
        assert.ok(Array.isArray(args))
        if (args[0] === 'list') {
          assert.deepEqual(args, ['list', directory])
          assert.equal(++lists, 1)
          await beforeList()
          const listing = await host.listResearchResources(directory)
          assert.ok(listing)
          assert.deepEqual(listing.resources.map(row => row.name).sort(), [paperName, scriptName, otherName])
          version = listing.resources.find(row => row.name === scriptName)?.version
          assert.ok(version)
          return Response.json(listing)
        }
        assert.ok(version && inventorySeen())
        assert.deepEqual(args, ['read', directory, scriptName, version])
        assert.equal(++reads, 1)
        const preview = await host.readResearchResource({ directory, name: scriptName, version })
        assert.ok(preview && preview.version === version && preview.text.split('\n')[3] === line)
        return Response.json(preview)
      } catch {
        rejected++
        return new Response(null, { status: 403 })
      }
    },
    verify() {
      assert.deepEqual({ lists, reads, rejected }, { lists: 1, reads: 1, rejected: 0 })
      for (const [name, body] of [[scriptName, line], [otherName, 'temperature = []']] as const) {
        assert.ok(!existsSync(join(directory, name.replace(/\.py$/, '.executed'))), 'A fixture script was executed')
        assert.equal(readFileSync(join(directory, name), 'utf8'), program(body))
      }
      return { offlineFixture: true, lists, reads, rejected, versionMatched: true, excerptLine: 4, executionMarkers: 0 }
    },
  }
}
