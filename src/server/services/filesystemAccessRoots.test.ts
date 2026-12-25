import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  canonicalizeFilesystemAccessPath,
  canonicalizeFilesystemAccessPathWithCache,
  clearFilesystemAccessRootsForTests,
  isWithinRegisteredFilesystemRoot,
  listRegisteredFilesystemRoots,
  registerChangedFileAccessRoot,
  registerChangedFileAccessRoots,
  registerCanonicalFilesystemAccessRoot,
} from './filesystemAccessRoots.js'

describe('registerChangedFileAccessRoot', () => {
  beforeEach(() => clearFilesystemAccessRootsForTests())
  afterEach(() => clearFilesystemAccessRootsForTests())

  it('registers an already verified canonical root without repeating native I/O', () => {
    const realpath = spyOn(fs, 'realpathSync').mockImplementation(() => { throw new Error('Unexpected main-thread realpath') })
    try {
      registerCanonicalFilesystemAccessRoot('/verified/project')
      expect(realpath).not.toHaveBeenCalled()
    } finally { realpath.mockRestore() }
    expect(isWithinRegisteredFilesystemRoot('/verified/project/file.txt')).toBe(true)
    expect(isWithinRegisteredFilesystemRoot('/verified/other/file.txt')).toBe(false)
  })

  it('registers the containing dir of a changed file outside the workdir', () => {
    registerChangedFileAccessRoot('/elsewhere/proj/todo.html', '/work/dir')
    expect(isWithinRegisteredFilesystemRoot('/elsewhere/proj/todo.html')).toBe(true)
    // sibling assets in the same dir become previewable too (html needs its css/js)
    expect(isWithinRegisteredFilesystemRoot('/elsewhere/proj/style.css')).toBe(true)
    // an unrelated dir stays denied
    expect(isWithinRegisteredFilesystemRoot('/elsewhere/other/secret.txt')).toBe(false)
  })

  it('skips files already inside the workdir (already previewable)', () => {
    registerChangedFileAccessRoot('/work/dir/sub/page.html', '/work/dir')
    expect(isWithinRegisteredFilesystemRoot('/work/dir/sub/page.html')).toBe(false)
  })

  it('registers when no workdir context is given', () => {
    registerChangedFileAccessRoot('/scratch/a/b.html', null)
    expect(isWithinRegisteredFilesystemRoot('/scratch/a/b.html')).toBe(true)
  })

  it('ignores empty / nullish input', () => {
    registerChangedFileAccessRoot('', '/work/dir')
    registerChangedFileAccessRoot(null, '/work/dir')
    registerChangedFileAccessRoot(undefined, '/work/dir')
    expect(isWithinRegisteredFilesystemRoot('/anything')).toBe(false)
  })

  it('cached canonicalization matches fresh resolution for missing descendants and existing paths', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'access-roots-cache-'))
    try {
      const existingDir = path.join(tempDir, 'existing', 'src')
      fs.mkdirSync(existingDir, { recursive: true })
      const existingFile = path.join(existingDir, 'present.ts')
      fs.writeFileSync(existingFile, 'export {}\n')
      const candidates = [
        existingFile,
        path.join(existingDir, 'missing-a.ts'),
        path.join(existingDir, 'missing-b.ts'),
        path.join(existingDir, 'deep', 'missing-c.ts'),
        path.join(tempDir, 'absent', 'deep', 'missing-d.ts'),
        path.join(existingDir, 'missing-a.ts'),
      ]
      const cache = new Map<string, string>()
      for (const candidate of candidates) {
        expect(canonicalizeFilesystemAccessPathWithCache(candidate, cache))
          .toBe(canonicalizeFilesystemAccessPath(candidate))
      }
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('registers a batch of changed files with the same roots as individual calls', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'access-roots-batch-'))
    try {
      const workDir = path.join(tempDir, 'work')
      const outsideDir = path.join(tempDir, 'outside', 'src')
      const otherDir = path.join(tempDir, 'outside', 'other')
      fs.mkdirSync(path.join(workDir, 'src'), { recursive: true })
      fs.mkdirSync(outsideDir, { recursive: true })
      fs.mkdirSync(otherDir, { recursive: true })
      const entries = [
        ...Array.from({ length: 20 }, (_, index) => ({
          filePath: path.join(outsideDir, `file-${index}.ts`),
          workDir,
        })),
        { filePath: path.join(workDir, 'src', 'inside.ts'), workDir },
        { filePath: path.join(otherDir, 'standalone.txt'), workDir: null },
        { filePath: null, workDir },
      ]

      for (const entry of entries) registerChangedFileAccessRoot(entry.filePath, entry.workDir)
      const individualRoots = [...listRegisteredFilesystemRoots()].sort()
      clearFilesystemAccessRootsForTests()

      registerChangedFileAccessRoots(entries)
      expect([...listRegisteredFilesystemRoots()].sort()).toEqual(individualRoots)
      expect(isWithinRegisteredFilesystemRoot(path.join(outsideDir, 'sibling.css'))).toBe(true)
      expect(isWithinRegisteredFilesystemRoot(path.join(otherDir, 'standalone.txt'))).toBe(true)
      expect(isWithinRegisteredFilesystemRoot(path.join(workDir, 'src', 'inside.ts'))).toBe(false)
      expect(isWithinRegisteredFilesystemRoot(path.join(tempDir, 'outside', 'secret.txt'))).toBe(false)
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })
})
