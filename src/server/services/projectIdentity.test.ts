import { expect, test } from 'bun:test'
import * as path from 'node:path'
import { findExplicitProjectRoot, findNativeExplicitProjectRoot } from './projectIdentity.js'

test('Windows project roots match separators and case by components, choosing the nearest root', () => {
  const parent = 'D:/Github/obsidian'
  const child = `${parent}/projects/Tools/输入法`
  expect(findExplicitProjectRoot('d:\\github\\OBSIDIAN\\projects\\Tools\\输入法\\src', [parent, child], path.win32)).toBe(child)
  expect(findExplicitProjectRoot('D:/Github/obsidian-other/src', [parent], path.win32)).toBeNull()
  expect(findExplicitProjectRoot('E:/Github/obsidian/src', [parent], path.win32)).toBeNull()
})

test('registered Windows config keys recover physical drive and UNC spelling for history', () => {
  const root = 'D:\\Github\\Tools\\输入法'
  const keys = ['d:/github', 'd:/github/tools/输入法']
  expect(findNativeExplicitProjectRoot(root, keys, path.win32)).toBe(root)
  expect(findNativeExplicitProjectRoot(root + '\\src\\nested', keys, path.win32)).toBe(root)
  expect(findNativeExplicitProjectRoot('E:\\Github\\Tools\\输入法', keys, path.win32)).toBeNull()
  expect(findNativeExplicitProjectRoot('D:\\Github\\Tools\\输入法-other', keys.slice(1), path.win32)).toBeNull()
  const share = '\\\\Server\\Shared Folder\\Tools\\输入法'
  const uncKeys = ['//server/shared folder/tools/输入法']
  expect(findNativeExplicitProjectRoot(share + '\\src', uncKeys, path.win32)).toBe(share)
  expect(findNativeExplicitProjectRoot(share.replace('Server', 'Elsewhere'), uncKeys, path.win32)).toBeNull()
})

test('native POSIX project roots never merge case, separator or normalization variants', () => {
  const root = '/repo/Café'
  expect(findNativeExplicitProjectRoot(root + '/src', [root], path.posix)).toBe(root)
  for (const other of [root.toLowerCase(), root.normalize('NFD'), root + '\\src']) {
    expect(findNativeExplicitProjectRoot(other, [root], path.posix)).toBeNull()
  }
})
