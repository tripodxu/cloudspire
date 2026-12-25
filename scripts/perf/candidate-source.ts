#!/usr/bin/env bun
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readlinkSync } from 'node:fs'
import { join } from 'node:path'

export const sha256 = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex')

// A base commit plus the exact on-disk overlay. A deletion is different from
// an empty file. Hash link targets as text rather than following them.
export function snapshotOverlay(root: string, head: string, tracked: string[], untracked: string[]) {
  const additions = new Set(untracked)
  const files = [...new Set([...tracked, ...untracked])].sort().map(path => {
    const absolute = join(root, path)
    const stat = lstatSync(absolute, { throwIfNoEntry: false })
    if (!stat && additions.has(path)) throw new Error('Untracked file disappeared: ' + path)
    if (stat && !stat.isSymbolicLink() && !stat.isFile()) throw new Error('Unsupported source path: ' + path)
    return {
      path,
      state: !stat ? 'deleted' : additions.has(path) ? 'untracked' : 'tracked',
      type: !stat ? null : stat.isSymbolicLink() ? 'link' : 'file',
      mode: stat ? stat.mode & 0o777 : null,
      sha256: stat ? sha256(stat.isSymbolicLink() ? readlinkSync(absolute) : readFileSync(absolute)) : null,
      existingUserChange: path === '.github/FUNDING.yml'
        || path === 'desktop/src-tauri/resources/preview-agent.js'
        || /^plans\/[^/]+\.md$/.test(path),
    }
  })
  const snapshot = { schemaVersion: 1, head, files }
  return { ...snapshot, uncommittedTreeDigest: sha256(JSON.stringify(snapshot)) }
}

export function snapshotCandidate(root = process.cwd()) {
  const git = (...args: string[]) => execFileSync('git', args, {
    cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 15_000,
  })
  return snapshotOverlay(root, git('rev-parse', 'HEAD').trim(),
    git('diff', '--no-ext-diff', '--no-renames', '--name-only', '-z', 'HEAD', '--').split('\0').filter(Boolean),
    git('ls-files', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean))
}

if (import.meta.main) console.log(JSON.stringify(snapshotCandidate(), null, 2))
