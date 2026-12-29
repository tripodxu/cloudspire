import { expect, test } from 'bun:test'
import { createResearchRun } from '../../../../services/research/run.js'
import { resolveEvidence } from '../../../../services/research/evidence.js'
import { originalRange } from './textMatch.js'
import { createPaperSource, paperRef, type PaperReader } from './source.js'
import { paperSourceFixture } from './paperSource.fixture.js'

const signal = new AbortController().signal

test('suspect PDF notation needs a detached digit and a contiguous lowered subscript, never just a unit suffix', async () => {
  const key = { kind: 'paper' as const, scopeId: 's', sourceId: 'a', revision: 'r', unitId: 'u' }
  const read = async (base: string, suffix: string, y: number, height: number, gap = 0, method: 'text' | 'ocr' = 'text') => {
    const text = base + suffix
    const boxes = [
      { start: base.length - 1, end: base.length, x: 10, y: 10, width: 7, height: 10 },
      { start: base.length, end: text.length, x: 17 + gap, y, width: 8, height },
    ]
    const source = createPaperSource({
      scopeId: key.scopeId, grantId: 'grant', selected: [key], canRead: () => true,
      reader: {
        generation: () => 'g', inspect: () => ({ revision: key.revision, count: 1, incomplete: false }),
        scan: () => ({ rows: [], scanned: 0 }), read: () => ({ unitId: key.unitId, text, boxes, method }),
      },
    })
    const spans: { start: number; end: number }[] = []
    expect(await source.readUnit(key, signal, spans)).toEqual({ ...key, text })
    return spans
  }
  expect(await read('9', 'xy', 13, 7.5)).toEqual([{ start: 0, end: 3 }])
  for (const [base, suffix] of [['2', 'm'], ['850', 'hPa'], ['3', 'D']] as const) {
    expect(await read(base, suffix, 10, 10)).toEqual([])
  }
  expect(await read('850', 'hPa', 13, 7.5)).toEqual([])
  expect(await read('1.2', 'm', 13, 7.5)).toEqual([])
  expect(await read('x', 'ab', 13, 7.5)).toEqual([])
  expect(await read('9', 'xy', 7, 7.5)).toEqual([])
  expect(await read('9', 'xy', 22, 7.5)).toEqual([])
  expect(await read('9', 'xy', 13, 7.5, 4)).toEqual([])
  expect(await read('9', 'xy', 13, 7.5, 0, 'ocr')).toEqual([])
})

test('the public reader paginates equal passages, never substitutes missing pages or accepts a stale cursor', async () => {
  const f = paperSourceFixture()
  const old = f.source()
  expect(old.kind).toBe('paper')
  const first = await old.search(f.query, signal)
  const second = await old.search({ ...f.query, cursor: first.nextCursor }, signal)
  const third = await old.search({ ...f.query, cursor: second.nextCursor }, signal)
  expect([first, second, third].map(page => page.refs[0]?.unitId)).toEqual(['page.1.part.1', 'page.1.part.2', 'page.3.part.1'])
  expect(first.refs[0]!.digest).not.toBe(second.refs[0]!.digest)
  expect(third).toMatchObject({ incomplete: true })
  expect(third.nextCursor).toBeUndefined()
  const ref = first.refs[0]!
  expect(await resolveEvidence(f.scopeId, ref, old.readUnit, signal)).toEqual({ status: 'verified', ref, quote: '研究证据：方法 A；🧪' })
  expect(await resolveEvidence(f.scopeId, { ...ref, unitId: 'page.2.part.1' }, old.readUnit, signal)).toEqual({ status: 'unavailable' })
  expect(await resolveEvidence(f.scopeId, { ...ref, unitId: 'page.1.part.2' }, old.readUnit, signal)).toEqual({ status: 'stale' })
  expect(await resolveEvidence('other', ref, old.readUnit, signal)).toEqual({ status: 'unavailable' })
  await expect(old.search({ ...f.query, cursor: first.nextCursor, query: '方法' }, signal)).rejects.toThrow()
  f.revise()
  expect(await resolveEvidence(f.scopeId, ref, old.readUnit, signal)).toEqual({ status: 'unavailable' })
  const next = f.source()
  expect(await resolveEvidence(f.scopeId, ref, next.readUnit, signal)).toEqual({ status: 'stale' })
  await expect(next.search({ ...f.query, cursor: first.nextCursor }, signal)).rejects.toThrow()
  f.revoke()
  expect(await resolveEvidence(f.scopeId, ref, next.readUnit, signal)).toEqual({ status: 'unavailable' })
  await expect(next.search(f.query, signal)).rejects.toThrow()
})

test('selection, scope and in-flight revocation are enforced by the port before the caller receives any text', async () => {
  const f = paperSourceFixture()
  const { scopeId, sourceId } = f
  const ref = (await f.source().search(f.query, signal)).refs[0]!
  const { unitId, revision } = ref
  let reads = 0
  let authorized = true
  let inspect = 0
  const reader: PaperReader = {
    generation: () => 'fixture',
    async inspect() {
      inspect++
      await Promise.resolve()
      authorized = false
      return { revision, count: 1, incomplete: false }
    },
    read() { reads++; return { unitId, text: 'secret' } },
    scan() { reads++; return { rows: [], scanned: 1 } },
  }
  const paper = createPaperSource({ reader, grantId: 'test', scopeId, selected: [{ sourceId, revision }], canRead: () => authorized })
  const run = createResearchRun({ signal, scopeId, selection: { version: 1, papers: true, brainstorm: true }, sources: { paper } })
  expect(await run.search('brainstorm', 'paper', { ...f.query, sourceIds: [sourceId, 'unselected'] })).toEqual({ status: 'unavailable' })
  expect(await paper.readUnit({ scopeId: 'other', sourceId, kind: 'paper', revision, unitId }, signal)).toBeNull()
  expect(inspect).toBe(0)
  expect(await run.search('papers', 'paper', f.query)).toEqual({ status: 'unavailable' })
  authorized = true
  expect(await run.resolve('brainstorm', ref)).toEqual({ status: 'unavailable' })
  expect(inspect).toBe(2)
  expect(reads).toBe(0)
})

test('NFKC expansion and long UTF-16 snippets preserve the exact original, including a surrogate at the window edge', () => {
  for (const [text, phrase, hit] of [
    ['研究🧪ﬁrst', 'FIRST', 'ﬁrst'], ['A e\u0301中', 'É', 'e\u0301'], ['EX中文ＡＢＣ', 'abc', 'ＡＢＣ'],
    ['🧪ﬁrst  Ａ\r\n  eﬀect 中', 'a effect', 'Ａ\r\n  eﬀect'],
    ['🧪\n中 \n 文\n测\t试', '中文测 试', '中 \n 文\n测\t试'],
    ['甲\r\n乙\n丙', '乙\n丙', '乙\n丙'], ['甲\r\n乙\n丙', '乙丙', '乙\n丙'],
    ['h  𠀀\n𠀁\n表', '𠀁表', '𠀁\n表'], ['項\n目の\n結果', '項目の結果', '項\n目の\n結果'],
    ['e\u0301\t   value\n 100%', 'É VALUE', 'e\u0301\t   value'],
    ['🧪ﬁrst: retriev-\r\n  al across', 'Retrieval', 'retriev-\r\n  al'],
    ['🧪ﬁrst: retriev-\r\n  al across', 'AL ACROSS', 'al across'],
    ['self-\nattention', 'SELF-ATTENTION', 'self-\nattention'],
    ['self-\nattention', 'SELF-', 'self-'],
    ['a dis\u00adcretionary break', 'discretionary', 'dis\u00adcretionary'],
    ['govern\u00ad\nment', 'government', 'govern\u00ad\nment'],
    ['pré‐\ntraitement', 'PRÉTRAITEMENT', 'pré‐\ntraitement'],
  ] as const) {
    const range = originalRange(text, phrase)
    expect(range && text.slice(...range)).toBe(hit)
  }
  expect(originalRange('e', 'missing')).toBeNull()
  expect(originalRange('re-sign', 'resign')).toBeNull()
  expect(originalRange('a -\nb', 'ab')).toBeNull()
  expect(originalRange('13-\n21', '1321')).toBeNull()
  expect(originalRange('any', '\u00ad')).toBeNull()
  const text = 'a'.repeat(4095) + '🧪' + 'z'.repeat(300)
  const unit = { text, kind: 'paper' as const, scopeId: 'a', revision: 'r', sourceId: 'b', unitId: 'page.1.part.1' }
  const full = paperRef(unit)
  expect(full.end).toBe(4095)
  const quote = paperRef(unit, originalRange(text, '🧪')!)
  expect(text.slice(quote.start, quote.end)).toContain('🧪')
})

test('the first projected hit maps to whole original graphemes even if a later occurrence is byte-identical', () => {
  const prefix = 'evidence\u0301 ' + 'x'.repeat(400) + ' '
  expect(originalRange('e\u0301', 'e')).toBeNull()
  expect(originalRange(prefix + 'evidence', 'evidence')).toEqual([prefix.length, prefix.length + 8])
  for (const [text, query, hit] of [
    ['ﬁrst before first', 'first', 'ﬁrst'],
    ['检\n索后检索', '检索', '检\n索'],
    ['re-\ntrieval and retrieval', 'retrieval', 're-\ntrieval'],
    ['RETRIEVAL and re-\ntrieval', 'retrieval', 'RETRIEVAL'],
    ['👩‍🔬 contributed', '👩', '👩‍🔬'],
    ['A' + 'X'.repeat(60000) + ' e\u0301 ﬁrst', 'é first', 'e\u0301 ﬁrst'],
    ['\u0130βeta', 'βeta', 'βeta'],
    ['Aa\u0338bc', 'aa', 'Aa\u0338'],
  ] as const) {
    const range = originalRange(text, query)
    expect(range && text.slice(...range)).toEqual(hit)
  }
})

test('a capped injectable scan can resume after unquotable matches even when it reports the whole source scanned', async () => {
  const { scopeId, sourceId, query } = paperSourceFixture()
  const long = 'A' + '\u00ad'.repeat(4100) + 'B'
  const rows = [long, long, 'AB one', 'AB two'].map((body, ordinal) => ({ ordinal, unitId: 'u' + ordinal, body }))
  const reader: PaperReader = {
    generation: () => 'snapshot',
    async inspect() { return { revision: 'rev', count: rows.length, incomplete: false } },
    scan(_, _query, from, limit) { return { rows: rows.slice(from, from + limit), scanned: rows.length } },
    read: () => null,
  }
  const source = createPaperSource({ reader, grantId: 'test', scopeId, selected: [{ sourceId, revision: 'rev' }], canRead: () => true })
  const search = (cursor?: string) => source.search({ ...query, query: 'AB', limit: 1, cursor }, signal)
  const first = await search()
  expect(first).toMatchObject({ refs: [], incomplete: true })
  expect(first.nextCursor).toBeTruthy()
  const second = await search(first.nextCursor)
  expect(second.refs.map(ref => ref.unitId)).toEqual(['u2'])
  const last = await search(second.nextCursor)
  expect(last.refs.map(ref => ref.unitId)).toEqual(['u3'])
  expect(last.nextCursor).toBeUndefined()
})

test('evidence skips overlong occurrences within one unit including overlaps and compatibility glyphs', async () => {
  const { scopeId, sourceId, query } = paperSourceFixture()
  const gap = '\u00ad'.repeat(4300)
  for (const [body, phrase, expected] of [
    ['A' + gap + 'BABAB', 'abab', 'ABAB'],
    ['ﬁ' + gap + 'nd and ﬁnd', 'find', 'ﬁnd'],
    ['re' + gap + 'trieve and retrie-\nve', 'retrieve', 'retrie-\nve'],
    ['中' + '\n'.repeat(4300) + '文，中文', '中文', '中文'],
    ['x' + '\u0338'.repeat(4300) + ' x', 'x', 'x'],
  ] as const) {
    const reader: PaperReader = {
      generation: () => 'current',
      inspect: () => ({ revision: 'rev', count: 1, incomplete: false }),
      scan: () => ({ rows: [{ body, ordinal: 0, unitId: 'one' }], scanned: 1 }),
      read: () => null,
    }
    const source = createPaperSource({ reader, grantId: 'test', scopeId, selected: [{ sourceId, revision: 'rev' }], canRead: () => true })
    const result = await source.search({ ...query, query: phrase, limit: 1 }, signal)
    expect(result.refs).toHaveLength(1)
    const { start, end } = result.refs[0]!
    expect(body.slice(start, end)).toContain(expected)
    expect(end - start).toBeLessThanOrEqual(320)
  }
})
