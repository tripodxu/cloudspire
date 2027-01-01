import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createResearchFiles } from '../../../desktop/electron/services/researchFiles'
import { createSyntheticPdf, createWrappedTablePdf } from '../../../src/server/services/research/library/pdfFixture'

export const folderName = 'Field Notes'
export const reviewName = 'Surface wind'
export const scriptName = 'scripts/precipitation.py'
export const otherName = 'scripts/temperature.py'
export const paperName = 'papers/rainfall.pdf'

// Keep both the file contents and version bindings out of the initial HTML.
// The host checks the operation, path and expected stage for each read.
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
      readResearchTableResource: (...args) => call('table', ...args),
      readResearchPaper: () => call('unexpected'),
      readResearchFile: (...args) => call('paper', ...args),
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
  // A second folder deliberately mixes a bad index with usable numbers.
  // Only the model-free IPC readers can see it. Never serve arbitrary paths.
  const verification = join(project, reviewName)
  mkdirSync(verification)
  function readings(rows: string[], forecast = false) {
    return ['site,wind_speed,unit,level,statistic,valid_time' + (forecast ? ',init_time,available_at,decision_time' : ''),
      ...rows.map(row => row + ',m/s,10 m,instant,2023-06-18T12:00Z' +
        (forecast ? ',2023-06-18T00:00Z,2023-06-18T01:00Z,2023-06-18T06:00Z' : ''))].join('\n')
  }
  const tables = {
    'obs.csv': readings(['009,3', '003,1', '008,4']),
    'candidate.csv': readings(['008,3', '009,4', '003,1'], true),
    'baseline.csv': readings(['003,1', '008,6', '009,5'], true),
  }
  const documents = {
    'references.json': JSON.stringify([{ title: 'Offline wind index', doi: '10.5555/offline-index', file: 'methods.md' }]),
    'methods.md': '# Different work\nDOI: 10.5555/offline-body\n## Methods\nTest fixture.',
  }
  const names = Object.keys({ ...tables, ...documents }).sort()
  for (const [name, content] of Object.entries({ ...tables, ...documents })) {
    writeFileSync(join(verification, name), content)
  }
  const opened = new Set<string>()
  const versions = new Map<string, string>()
  let checked = 0
  const original = join(project, 'alpha.pdf')
  const paper = Buffer.from(createWrappedTablePdf())
  writeFileSync(original, paper, { flag: 'wx' })
  let paperReads = 0
  async function localCheck(args: unknown[]) {
    assert.ok(inventorySeen() && reads === 1)
    const [action, root, name, token] = args
    if (action === 'list') {
      assert.deepEqual(args, ['list', verification, 'citations'])
      assert.ok(++checked <= 2)
      const listing = await host.listResearchResources({ directory: root, scope: name })
      assert.ok(listing)
      assert.deepEqual(listing.resources.map(item => item.name).sort(), names)
      for (const item of listing.resources) {
        assert.ok(item.version && (checked === 1 || versions.get(item.name) === item.version))
        versions.set(item.name, item.version)
      }
      return Response.json(listing)
    }
    assert.ok(checked === 1 && typeof name === 'string' && names.includes(name) && !opened.has(name))
    const table = Object.hasOwn(tables, name)
    assert.deepEqual(args, [table ? 'table' : 'read', verification, name, versions.get(name)])
    const value = await host.readResearchResource({ directory: root, name, version: token, ...(table && { table: true }) })
    assert.ok(value && value.version === token && !value.truncated)
    opened.add(name)
    return Response.json(value)
  }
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
        if (args[0] === 'paper') {
          assert.deepEqual(args, ['paper', original])
          assert.ok(checked === 2 && opened.size === names.length)
          const file = await host.readResearchFile(original)
          assert.ok(file && file.data === paper.toString('base64'))
          paperReads++
          return Response.json(file)
        }
        if (args[1] === verification) return await localCheck(args)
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
      assert.equal(checked, 2)
      assert.deepEqual([...opened].sort(), names)
      assert.ok(paperReads > 0)
      for (const [name, body] of [[scriptName, line], [otherName, 'temperature = []']] as const) {
        assert.ok(!existsSync(join(directory, name.replace(/\.py$/, '.executed'))), 'A fixture script was executed')
        assert.equal(readFileSync(join(directory, name), 'utf8'), program(body))
      }
      return { offlineFixture: true, lists, reads, checked, boundFiles: opened.size, paperReads, rejected,
        versionMatched: true, excerptLine: 4, executionMarkers: 0 }
    },
  }
}
