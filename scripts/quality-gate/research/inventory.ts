/**
 * Read-only verification of the review snapshot. No index update or patch application.
 * The manifest intentionally cannot contain its own digest.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { candidateRoot, RESEARCH_BASE } from './baseline.js'

const guide = 'plans/research-agent/handoff/'
const inventory = guide + '07-files.tsv'
const performance = guide + '07-perf-selection.tsv'
const sources = ['research-agent', 'research-02-context', 'research-03-insights',
  'research-04-library', 'research-05-github', 'research-06-brainstorm', 'perf-next-wave']
type Item = { status: 'A' | 'M'; hash: string; blob?: string }
type Tree = Map<string, Item>

function add(tree: Tree, name: string, status: string, hash: string, self = false) {
  if (!name || name.includes('\\') || name.includes(':') || name.split('/').some(p => !p || p === '..' || p === '.' || p === '.git')) {
    throw Error('Unexpected path in manifest')
  }
  if (status !== 'M' && status !== 'A') throw Error('Unexpected status at ' + name)
  if (tree.has(name)) throw Error('Repeated entry at ' + name)
  if (!(self && name === inventory && hash === '-') && !/^[a-f\d]{64}$/.test(hash)) {
    throw Error('Missing SHA-256 at ' + name)
  }
  tree.set(name, { status, hash })
}

function rows(input: string, columns: string[]) {
  const [header, ...lines] = input.trimEnd().split(/\r?\n/)
  assert.equal(header, columns.join('\t'), 'Unexpected inventory header')
  return lines.map(line => {
    const parts = line.split('\t')
    assert.equal(parts.length, columns.length, 'Unexpected manifest columns')
    return parts
  })
}

export function parseInventory(content: string, perf: string) {
  const current: Tree = new Map()
  const origins: Tree[] = sources.map(() => new Map())
  const files = rows(content, ['path', 'git', 'sha256', 'method', 'sources', 'integrated', 'perf', 'ui', 'blob'])
  for (const [name, status, hash, , owners, , , , blob] of files) {
    add(current, name!, status!, hash!, true)
    if (name !== inventory && !/^[0-9a-f]{40}$/.test(blob!)) throw Error('Invalid blob at ' + name)
    current.get(name!)!.blob = blob!
    if (owners === '-') continue
    for (const owner of owners!.split(',')) {
      const match = /^0([1-6]):([AM]):([a-f0-9]{64})$/.exec(owner)
      if (!match) throw Error('Invalid source at ' + name)
      add(origins[Number(match[1]) - 1]!, name!, match[2]!, match[3]!)
    }
  }
  for (const [name, status, hash, decision] of rows(perf, ['path', 'git', 'sha256', 'decision', 'reason'])) {
    add(origins.at(-1)!, name!, status!, hash!)
    if (decision !== 'skip') assert.ok(current.has(name!), 'Selected performance path missing ' + name)
  }
  return { current, origins }
}

function git(root: string, ...args: string[]) {
  return execFileSync('git', ['--no-optional-locks', ...args], {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  })
}

export function compareFiles(root: string, expected: Tree, status: string) {
  const actual = new Map<string, string>()
  for (const row of status.split('\0')) {
    if (!row) continue
    const state = row.slice(0, 3)
    if (state !== ' M ' && state !== '?? ') throw Error('Staged, removed or renamed file ' + row)
    actual.set(row.slice(3), state === ' M ' ? 'M' : 'A')
  }
  const differences = []
  for (const [name, item] of expected) {
    if (actual.get(name) !== item.status) {
      differences.push('status ' + name)
      continue
    }
    if (item.hash === '-') continue
    const path = resolve(root, name)
    assert.ok(lstatSync(path).isFile() && realpathSync(path) === path, 'Not a regular file ' + name)
    if (createHash('sha256').update(readFileSync(path)).digest('hex') !== item.hash) differences.push('contents ' + name)
  }
  for (const name of actual.keys()) if (!expected.has(name)) differences.push('extra ' + name)
  return differences
}

function check(tree: string, expected: Tree, common: string) {
  const root = realpathSync(tree)
  assert.equal(realpathSync(git(root, 'rev-parse', '--show-toplevel').trim()), root)
  assert.equal(realpathSync(git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim()), common)
  assert.equal(git(root, 'rev-parse', 'HEAD').trim(), RESEARCH_BASE)
  const status = git(root, 'status', '--porcelain=v1', '--untracked-files=all', '-z')
  const differences = compareFiles(root, expected, status)
  console.log(root, expected.size, 'paths,', differences.length, 'differences')
  if (differences.length) {
    console.error(differences.join('\n'))
    process.exitCode = 1
  }
}

// Use Git objects after integration. Raw disk bytes vary with core.autocrlf.
// -z preserves names with spaces, and --no-renames keeps status explicit.
export function compareCommit(expected: Tree, raw: string) {
  const remaining = new Set(expected.keys())
  const differences = []
  const rows = raw.split('\0')
  assert.equal(rows.pop(), '', 'Expected NUL terminated diff')
  for (let i = 0; i < rows.length; i += 2) {
    const [before, mode, , blob, status] = rows[i]!.split(' ')
    const name = rows[i + 1]!
    if (!name || ![':000000', ':100644', ':100755'].includes(before!) ||
        !['100644', '100755'].includes(mode!) || (status !== 'M' && status !== 'A')) {
      throw Error('Unexpected Git mode or change at ' + name)
    }
    const entry = expected.get(name)
    if (!entry || !remaining.delete(name)) differences.push('extra ' + name)
    else if (entry.status !== status) differences.push('status ' + name)
    else if (name !== inventory && entry.blob !== blob) differences.push('blob ' + name)
  }
  for (const path of remaining) differences.push('missing ' + path)
  return differences
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const committed = args[0] === '--committed'
  const ref = args[1] ?? 'HEAD'
  if (committed ? args.length > 2 || (ref !== 'HEAD' && !/^[0-9a-f]{40}$/.test(ref))
    : args.length > 1 || (args.length > 0 && args[0] !== '--sources')) {
    throw Error('Usage: inventory.ts [--sources | --committed [full-commit-id]]')
  }
  const load = (file: string) => committed ? git(candidateRoot, 'show', ref + ':' + file)
    : readFileSync(join(candidateRoot, file), 'utf8')
  const { current, origins } = parseInventory(load(inventory), load(performance))
  assert.ok(current.has(inventory) && current.has(performance))
  if (committed) {
    const raw = git(candidateRoot, 'diff', '--raw', '--no-abbrev', '--no-renames', '-z', RESEARCH_BASE, ref)
    const differences = compareCommit(current, raw)
    console.log(ref, current.size, 'commit paths,', differences.length, 'differences')
    if (differences.length) {
      console.error(differences.join('\n'))
      process.exitCode = 1
    }
  } else {
    const common = realpathSync(git(candidateRoot, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim())
    check(candidateRoot, current, common)
    if (args[0] === '--sources') {
      sources.forEach((source, index) => check(resolve(candidateRoot, '..', source), origins[index]!, common))
    }
  }
}
