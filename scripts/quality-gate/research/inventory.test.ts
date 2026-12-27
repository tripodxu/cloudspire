import { expect, test } from 'bun:test'
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeSandboxDirectory } from '../sandbox.js'
import { compareCommit, compareFiles, parseInventory } from './inventory.js'

test('keeps all source owners and detects extra, edited, missing, staged and invalid paths', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'inventory-')))
  const name = 'two owners.ts'
  const file = join(root, name)
  const hash = new Bun.CryptoHasher('sha256').update('value').digest('hex')
  const header = 'path\tgit\tsha256\tmethod\tsources\tintegrated\tperf\tui\tblob\n'
  const line = [name, 'M', hash, 'merge', '02:M:' + hash + ',06:M:' + hash, hash, hash, hash, 'b'.repeat(40)].join('\t')
  const perf = 'path\tgit\tsha256\tdecision\treason\n' + [name, 'M', hash, 'skip', 'scope'].join('\t')
  try {
    const { current, origins } = parseInventory(header + line, perf)
    expect(origins.map(tree => tree.size)).toEqual([0, 1, 0, 0, 0, 1, 1])
    const treeDiff = ':100644 100644 ' + 'a'.repeat(40) + ' ' + 'b'.repeat(40) + ' M\0' + name + '\0'
    expect(compareCommit(current, treeDiff)).toEqual([])
    expect(compareCommit(current, treeDiff.replace('b'.repeat(40), 'a'.repeat(40)))).toEqual(['blob ' + name])
    expect(compareCommit(current, treeDiff.replace(' M\0', ' A\0'))).toEqual(['status ' + name])
    expect(compareCommit(current, treeDiff.replace(name, 'unrelated.ts'))).toEqual(['extra unrelated.ts', 'missing ' + name])
    expect(() => compareCommit(current, treeDiff.replace(' 100644 ', ' 120000 '))).toThrow('mode')
    writeFileSync(file, 'value')
    const status = ' M ' + name + '\0'
    expect(compareFiles(root, current, status)).toEqual([])
    expect(compareFiles(root, current, status + '?? new.ts\0')).toEqual(['extra new.ts'])
    expect(compareFiles(root, current, '')).toEqual(['status ' + name])
    writeFileSync(file, 'changed')
    expect(compareFiles(root, current, status)).toEqual(['contents ' + name])
    expect(() => compareFiles(root, current, 'M  ' + name + '\0')).toThrow('Staged')
    expect(() => parseInventory(header + line + '\n' + line, perf)).toThrow('Repeated')
    expect(() => parseInventory(header + '../' + line, perf)).toThrow('Unexpected path')
  } finally {
    await removeSandboxDirectory(root)
  }
})
