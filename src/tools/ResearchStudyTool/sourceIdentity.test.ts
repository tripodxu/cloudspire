import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import type { Message } from '../../types/message.js'
import { collectStudyReceipts, verifiedReadBack } from './receipts.js'
import { studySources } from './sources.js'
import { runStudyAction } from './study.js'

const original = 'ref,model\n1,2\n3,6'
const corrected = 'ref,model\n1,2\n3,8'

function session() {
  const rows: unknown[] = [{ type: 'user', uuid: 'request', message: { content: 'Check the measurements.' } }]
  const history = () => collectStudyReceipts(rows as Message[])
  function record(name: string, input: object, content: string, toolUseResult?: object) {
    const id = String(rows.length)
    const use = { type: 'tool_use', id, name, input }
    const result = { type: 'tool_result', tool_use_id: id, content }
    rows.push({ type: 'assistant', uuid: 'a' + id, message: { content: [use] } },
      { type: 'user', uuid: 'r' + id, sourceToolAssistantUUID: 'a' + id, toolUseResult, message: { content: [result] } })
  }
  const run = (input: Parameters<typeof runStudyAction>[0]) => runStudyAction(input, rows as Message[])
  function checkpoint(input: Parameters<typeof runStudyAction>[0]) {
    const result = run(input)
    record('ResearchStudy', input, JSON.stringify(result), result)
    return result
  }
  const read = (filePath: string, content: string, startLine = 1) => {
    const lines = content.split('\n')
    const file = { filePath, content, startLine, numLines: lines.length, totalLines: 3 }
    record('Read', { file_path: filePath, offset: startLine },
      lines.map((line, i) => String(i + startLine) + '\t' + line).join('\n'), { type: 'text', file })
    return history().receipts.at(-1)!
  }
  function document(tool: string, text: string) {
    const name = 'data.csv'
    record(tool, { name }, JSON.stringify({
      name, sha256: createHash('sha256').update(text).digest('hex'), offset: 0, next: null, text,
    }))
    return history().receipts.at(-1)!.id
  }
  function score(source: string) {
    const result = checkpoint({ action: 'analyze', objective: 'a', source, columns: { reference: 'ref', estimate: 'model' } })
    expect(result.status).toBe('computed')
    return { id: result.id as string, metric: 'paired.mae' }
  }
  const review = (basis: ReturnType<typeof score>, check?: ReturnType<typeof score>) =>
    run({ action: 'review', assessments: [{ id: 'a', basis, check, claim: 'The model was evaluated.',
      verdict: check ? 'supported' : 'inconclusive', limitation: 'A further comparison is required.' }] })
  checkpoint({ action: 'plan', purpose: 'analysis', objectives: [
    { id: 'a', question: 'Do they agree?', test: 'Compare paired rows', alternative: 'Selection bias' },
  ] })
  return { record, history, read, document, score, review, inspect: () => run({ action: 'inspect' }) }
}

test('each version expires at its first conflicting read or write without exposing replay indices', () => {
  const s = session()
  const path = 'C:\\data\\A.csv', alias = 'c:/data/a.csv'
  const first = s.read(path, original)
  const repeat = s.read(alias, original)
  const fragment = s.read(alias, '3,8', 3)
  const second = s.read(path, corrected)
  const restored = s.read(alias, original)
  s.record('Write', { file_path: path, content: corrected }, 'Saved')
  const write = s.history().receipts.at(-1)!
  const current = s.read(path, corrected)
  const sources = studySources(s.history().receipts)
  for (const row of [first, repeat]) expect(sources.get(row.id)?.supersededAt).toBe(fragment.index)
  expect(sources.get(second.id)?.supersededAt).toBe(restored.index)
  expect(sources.get(restored.id)?.supersededAt).toBe(write.index)
  expect(sources.get(current.id)?.supersededAt).toBeUndefined()
  expect(JSON.stringify(s.inspect())).not.toContain('supersededAt')
})

test('repeated connector documents expire on the first changed bytes and never revive after restoration', () => {
  const s = session()
  const tool = 'mcp__north__read'
  const first = s.document(tool, original)
  const repeat = s.document(tool, original)
  const second = s.document(tool, corrected)
  s.document(tool, corrected)
  const restored = s.document(tool, original)
  const sources = studySources(s.history().receipts)
  for (const id of [first, repeat]) expect(sources.get(id)?.supersededAt).toBe(sources.get(second)!.index)
  expect(sources.get(second)?.supersededAt).toBe(sources.get(restored)!.index)
  expect(sources.get(restored)?.supersededAt).toBeUndefined()
})

test('a revised Windows original retires its older scores across drive and UNC aliases', () => {
  for (const [first, alias] of [
    ['C:\\Data\\A.csv', 'c:/data/a.csv'],
    ['D:/data/A.csv', 'D:\\DATA\\old\\..\\a.csv'],
    ['\\\\Host\\Share\\A.csv', '\\\\HOST/share/./a.csv'],
  ] as const) {
    const s = session()
    const score = s.score(s.read(first, original).id)
    s.read(alias, original)
    expect(s.review(score).status).toBe('partial')
    const current = s.read(alias, corrected)
    expect(s.review(score).status).toBe('revise')
    const fresh = s.score(current.id)
    expect(s.review(fresh).status).toBe('partial')
    s.read(first, original)
    expect(s.review(fresh).status).toBe('revise')
    expect(s.review(score).status).toBe('revise')
  }
})

test('case-sensitive paths and different shares keep independent revisions', () => {
  for (const [first, second] of [
    ['/data/A.csv', '/data/a.csv'], ['//host/share/A.csv', '//host/share/a.csv'],
    ['\\\\?\\C:\\data\\A.csv', '\\\\?\\C:\\data\\a.csv'],
    ['\\\\wsl$\\Ubuntu\\Data\\A.csv', '\\\\wsl$\\Ubuntu\\Data\\a.csv'],
    ['\\\\wsl.localhost\\Ubuntu\\Data\\A.csv', '\\\\wsl.localhost\\Ubuntu\\Data\\a.csv'],
    ['\\\\host\\share1\\A.csv', '\\\\host\\share2\\A.csv'],
  ] as const) {
    const s = session()
    const score = s.score(s.read(first, original).id)
    s.read(second, corrected)
    expect(s.review(score).status).toBe('partial')
  }
  const s = session()
  const score = s.score(s.read('/data/A.csv', original).id)
  s.read('/data/./A.csv', corrected)
  expect(s.review(score).status).toBe('revise')
})

test('aliases can withdraw evidence but never establish a native write verification', () => {
  const s = session()
  const path = 'C:\\data\\A.csv', alias = 'c:/data/a.csv'
  const score = s.score(s.read(path, original).id)
  s.read(alias, '3,8', 3)
  expect(s.review(score).status).toBe('revise')
  s.record('Write', { file_path: path, content: corrected }, 'Saved')
  const write = s.history().receipts.at(-1)!
  const read = s.read(alias, corrected)
  expect(read.generated).toBe(true)
  expect(read.writtenBy).toBeUndefined()
  expect(verifiedReadBack(write, read)).toBe(false)
  expect(verifiedReadBack(write, s.read(path, corrected))).toBe(true)
  s.record('Write', { file_path: alias, content: corrected }, 'Saved')
  expect(verifiedReadBack(write, s.read(path, corrected))).toBe(false)
})

test('a different spelling cannot confirm an execution and a corrected argument retires the old run', () => {
  const s = session()
  const script = 'C:\\work\\fit.py'
  const argument = 'C:\\work\\data.csv'
  const code = 'import sys\nfrom fit import score\nprint(score(sys.argv[1]))'
  const launch = () => {
    s.record('PowerShell', { command: 'python ' + script + ' ' + argument }, 'score = 2',
      { interrupted: false, stdout: 'score = 2', stderr: '' })
    return s.history().receipts.at(-1)!.id
  }
  const sources = () => studySources(s.history().receipts)
  s.read(argument, original)
  s.read('c:/work/FIT.py', code)
  const unconfirmed = launch()
  expect(sources().get(unconfirmed)?.programRead).toBeUndefined()
  const scriptRead = s.read(script, code)
  const run = launch()
  expect(sources().get(run)?.programRead).toBe(scriptRead.id)
  s.read('c:/work/./DATA.csv', corrected)
  expect(sources().get(run)?.superseded).toBe(true)
  expect(sources().get(scriptRead.id)?.superseded).toBeUndefined()
})

test('revising a same-named connector document only retires its own calculations', () => {
  const s = session()
  const north = s.score(s.document('mcp__north__read', original))
  const south = s.score(s.document('mcp__south__read', corrected))
  expect(s.review(north).status).toBe('partial')
  expect(s.review(south).status).toBe('partial')
  const copy = s.score(s.document('mcp__north__fetch', corrected))
  expect(s.review(north).status).toBe('revise')
  expect(s.review(south).status).toBe('partial')
  expect(s.review(copy, south)).toMatchObject({ status: 'revise', issues: [{ code: 'dependent' }] })
})
