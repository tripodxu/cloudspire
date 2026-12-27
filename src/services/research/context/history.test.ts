import { describe, expect, test } from 'bun:test'
import { createEvidenceRef } from '../evidence.js'
import { teamLaunchedNotice } from '../../../utils/swarm/teamLeadNotice.js'
import { SHUTDOWN_TEAM_PROMPT } from '../../../utils/swarm/teamShutdownPrompt.js'
import { ContextHistory, excerpt, isPrompt, promptText, type HistoryRow } from './history.js'
import { migrateLedger } from './ledger.js'
import { projectHistory } from './projection.js'

const input = (uuid: string, content: unknown): HistoryRow => ({ uuid, type: 'user', message: { content } })
const reply = (uuid: string, content: unknown): HistoryRow => ({ ...input(uuid, content), type: 'assistant' })
const exchange = (id: string) => [input(id, 'inspect ' + id), reply(id + 'R', 'detail '.repeat(300))]
const tool = (id: string, value: string) => ({ type: 'tool_use', id, name: 'Read', input: { value } })
const result = (id: string, content: unknown) => ({ type: 'tool_result', tool_use_id: id, content })
const pair = [
  input('u2', 'fetch data'), reply('a2', [tool('callA', 'hidden_input'), tool('callB', 'B')]),
  { ...input('r2', [result('callB', 'Stack trace '.repeat(200))]), sourceToolAssistantUUID: 'a2' },
  { ...input('r3', [result('callA', '日英 🌟 CRLF\r\nBOM\uFEFF')]), sourceToolAssistantUUID: 'a2' },
  reply('a3', 'Report '.repeat(120)),
]
function fixture(group = pair) {
  const history = new ContextHistory('project', 'conversation')
  const rows = [...exchange('first'), ...group, ...exchange('recent'), ...exchange('current')]
  history.append(rows)
  const ledger = migrateLedger(undefined)
  return { rows, history, group: history.groups[1]!, ledger }
}
const query = (query: string, limit = 5, cursor?: string) => ({ query, sourceIds: ['conversation'], limit, cursor })

test('internal desktop messages cannot become human text, search results or compacted suggestions', () => {
  const internal = [
    input('skill', '<command-name>/run</command-name><skill-format>true</skill-format><command-args>hidden_skill</command-args>'),
    input('caveat', [{ type: 'text', text: '<local-command-caveat>hidden_command</local-command-caveat>' }]),
    input('console', '<local-command-stdout>hidden_log</local-command-stdout>'),
    input('team', teamLaunchedNotice('hidden_team', [])),
    input('shutdown', SHUTDOWN_TEAM_PROMPT),
    input('notification', '<task-notification><summary>hidden_schedule</summary></task-notification>'),
    reply('not-a-response', 'No response requested.'),
  ]
  const { rows, group, history, ledger } = fixture([
    ...exchange('human'), ...internal, ...exchange('following'),
  ])
  expect(internal.some(isPrompt)).toBe(false)
  expect(history.canFold(group)).toBe(false)
  for (const phrase of ['hidden_skill', 'hidden_command', 'hidden_log', 'hidden_team', 'hidden_schedule',
    'You MUST shut down', 'No response requested.']) expect(history.search(query(phrase)).refs).toBeEmpty()
  for (const id of ['human', 'following']) {
    expect(history.search(query('inspect ' + id)).refs[0]?.unitId).toBe(id + '.0.0')
  }
  expect(projectHistory(rows, history, ledger, 10000).messages).toContain(internal[0])
})

test('automatic queries use only the human text blocks and keep complete identifiers at the tail', () => {
  const question = input('ask', [
    { type: 'text', text: 'Check SENSOR_001' },
    { type: 'thinking', text: 'hidden_002' },
    { type: 'text', text: 'also SENSOR_003' },
  ])
  const query = promptText([
    question, { ...input('meta', 'hidden_004'), isMeta: true },
    input('result', [result('call', 'hidden_005'), { type: 'text', text: 'hidden_006' }]),
  ])
  expect(query).toContain('SENSOR_001')
  expect(query).toContain('SENSOR_003')
  expect(query).not.toContain('hidden')
  const long = '🌟'.repeat(310) + 'Z'.repeat(530) + 'SENSOR_722 核对 SENSOR_721'
  const bounded = promptText([input('ask', long)])!
  expect(bounded.length).toBeLessThanOrEqual(512)
  expect(bounded.isWellFormed()).toBe(true)
  expect(bounded).toContain('SENSOR_721')
  expect(bounded).not.toContain('SENSOR_722')
})

test('a dense question preserves both a middle reading and a final correction past the term cap', () => {
  const dense = Array.from({ length: 360 }, (_, i) => String.fromCodePoint(0x4e00 + i)).join('')
  const prompt = dense.slice(0, 130) + ' SITE_101 ' + dense.slice(130) + ' 补查 SITE_102'
  const history = new ContextHistory('project', 'conversation')
  history.append([input('a', 'SITE_101=7'), input('b', 'SITE_102=8')])
  const text = promptText([input('ask', prompt)])!
  expect(history.search(query(text)).refs.map(ref => ref.unitId)).toEqual(['b.0.0', 'a.0.0'])
})

describe('authorized exchange index', () => {
  test('corrections use the last explicit statement even in the same exchange or for a one-letter key', () => {
    const history = new ContextHistory('project', 'conversation')
    history.append([input('initial', 'T=286'), input('mixed', [
      { type: 'text', text: '更正 LIMIT_12=50' }, { type: 'text', text: '更正 LIMIT_12=55' },
    ]), input('later', 'Correction: T=289')])
    const review = history.reviewAmendments()
    const original = history.groups[0]!.units[0]!
    const [early, final] = history.groups[1]!.units
    const limitRef = createEvidenceRef(final!, 0, final!.text.length)
    expect(review(createEvidenceRef(original, 0, original.text.length), original.text)?.unitId).toBe('later.0.0')
    expect(review(createEvidenceRef(early!, 0, early!.text.length), early!.text)).toEqual(limitRef)
    expect(review(limitRef, final!.text)).toBe(limitRef)
    history.append([input('cancel', '撤回 T。')])
    expect(history.reviewAmendments()(createEvidenceRef(original, 0, original.text.length), original.text)).toBeNull()
  })

  test('amendments respect active ancestry, exact keys and bounded partial postings', () => {
    const history = new ContextHistory('project', 'conversation')
    const original = input('start', 'RAIN_QC=4')
    history.append([original, { type: 'scope-gap', uuid: 'foreign' }, reply('hidden', '更正 RAIN_QC=99'),
      { ...input('other', '撤销 RAIN_QC'), isSidechain: true },
      { ...input('service', '更正 RAIN_QC=100'), origin: { kind: 'system' } },
      input('question', '请问是否更正 RAIN_QC=30？'), input('neighbor', '更正 RAIN_QC_A=90'),
      input('example', '示例：\n更正 RAIN_QC=123。')])
    const first = history.groups[0]!.units[0]!
    const ref = createEvidenceRef(first, 0, first.text.length)
    expect(history.reviewAmendments()(ref, first.text)).toBe(ref)
    const dense = Array.from({ length: 270 }, (_, i) => 'word' + i).join(' ')
    history.append([input('correct', dense + '。更正 rain_qc=11。')])
    expect(history.incomplete).toBeTrue()
    const newer = history.reviewAmendments()(ref, first.text)
    expect(newer?.unitId).toBe('correct.0.0')
    const unit = history.readUnit(newer!)!
    expect(unit.text.slice(newer!.start, newer!.end)).toBe('更正 rain_qc=11。')
    history.append([input('too-large', 'x'.repeat(33_000) + '。更正 RAIN_QC=12。')])
    expect(history.reviewAmendments()(ref, first.text)).toBeNull()
    const rewind = new ContextHistory('project', 'conversation')
    rewind.append([original, input('replacement-branch', 'continue')])
    expect(rewind.reviewAmendments()(ref, first.text)).toBe(ref)
  })

  test('a correction list supplies separate exact spans and cannot turn surrounding prose into a decision', () => {
    const history = new ContextHistory('project', 'conversation')
    history.append([input('a', 'RAIN_01=20'), input('b', 'STEP_02=3'), input('c', 'T=273'),
      input('change', '🌐 New run. Correction: RAIN_01=45.5 mm,  STEP_02=6 h; T=275 K.'),
      input('example', '更正 RAIN_01=77，以上仅供讨论。'),
      input('conditional', 'Revoke T, unless approved.'), input('note', 'STEP_02=9 h')])
    const review = history.reviewAmendments()
    const expected = ['Correction: RAIN_01=45.5 mm', 'STEP_02=6 h;', 'T=275 K.']
    for (const [i, text] of expected.entries()) {
      const source = history.groups[i]!.units[0]!
      const updated = review(excerpt(source), source.text)!
      const unit = history.readUnit(updated)!
      expect(unit.unitId).toBe('change.0.0')
      expect(unit.text.slice(updated.start, updated.end)).toBe(text)
    }
  })

  test('checking repeated assistant echoes reuses a decision without rewriting a later raw measurement', () => {
    const history = new ContextHistory('project', 'conversation')
    history.append([input('fix', 'Correction: RAIN_01=45'), input('measure', 'Read the gauge'),
      reply('request', [tool('gauge', 'gauge')]), input('output', [result('gauge', 'RAIN_01=26')]),
      ...Array.from({ length: 36 }, (_, i) => reply('echo' + i, 'RAIN_01=25'))])
    const review = history.reviewAmendments()
    const [reading, ...echoes] = history.groups[1]!.units.slice(1)
    const ref = excerpt(reading!)
    expect(review(ref, reading!.text)).toBe(ref)
    for (const echo of echoes) expect(review(excerpt(echo), echo.text)?.unitId).toBe('fix.0.0')
    expect(review(ref, reading!.text)).toBe(ref)
  })

  test('hot append, completed fragmented turns and full replay yield identical references', () => {
    const { rows, history } = fixture()
    const hot = new ContextHistory('project', 'conversation')
    for (const row of rows) hot.append([row])
    expect(hot.revision).toBe(history.revision)
    expect(hot.search(query('日英'))).toEqual(history.search(query('日英')))
    const ref = hot.search(query('日英')).refs[0]!
    expect(ref).toEqual(createEvidenceRef(hot.readUnit(ref)!, 0, '日英 🌟 CRLF\r\nBOM\uFEFF'.length))
    expect(hot.tool('callA')?.name).toBe('Read')
    expect(hot.search(query('hidden_input')).refs).toBeEmpty()
    expect(hot.readUnit({ ...ref, sourceId: 'other' })).toBeNull()
    expect(hot.owner({ ...ref, scopeId: 'other' })).toBeUndefined()
    hot.append(exchange('tail'))
    expect(hot.search(query('日英')).refs[0]).toEqual(ref)
    const changed = structuredClone(rows)
    changed[3]!.message = { content: [tool('callA', 'updated'), tool('callB', 'B')] }
    const replaced = new ContextHistory('project', 'conversation')
    replaced.append(changed)
    expect(replaced.revision).not.toBe(history.revision)
    expect(replaced.owner(ref)).toBeUndefined()
  })

  test('search pagination is scoped to the query, priority and chain revision', () => {
    const { history } = fixture()
    const first = history.search(query('detail', 1))
    const cursor = first.nextCursor!
    expect(cursor).toBeString()
    expect(first.refs[0]?.unitId).toStartWith('currentR')
    const older = history.search(query('detail', 1, cursor))
    expect(older.refs[0]?.unitId).toStartWith('recentR')
    const priority = new Set([history.groups[0]!.key])
    expect(history.search(query('detail'), priority).refs[0]?.unitId).toStartWith('firstR')
    expect(() => history.search(query('detail', 1, cursor), priority)).toThrow()
    expect(() => history.search(query('other', 1, cursor))).toThrow()
    expect(() => history.search({ ...query('other'), sourceIds: [] })).toThrow()
    expect(() => history.search(query('detail', 1, cursor + 'x'))).toThrow()
    history.append(exchange('last'))
    expect(() => history.search(query('detail', 1, cursor))).toThrow()
  })

  test('keeps recent corrections and reports bounded fallback, even on a saturated posting', () => {
    const history = new ContextHistory('project', 'conversation')
    history.append(Array.from({ length: 1500 }, (_, i) => input('u' + i, 'TOAST_RECORD=' + i)))
    const top = history.search(query('TOAST_RECORD'))
    expect(top.incomplete).toBe(true)
    expect(top.refs[0]?.unitId).toStartWith('u1499.')
    expect(history.search(query('never_matches'))).toEqual({ refs: [], incomplete: true })
    expect(history.search(query('TOAST_RECORD=1499')).refs[0]?.unitId).toStartWith('u1499.')
  })

  test('a truncated word index remains searchable even when a newer row has the same word', () => {
    const history = new ContextHistory('project', 'conversation')
    history.append([input('first', Array.from({ length: 300 }, (_, i) => 'term' + i).join(' ') + ' needle fact'),
      input('latest', 'needle unrelated')])
    const found = history.search(query('needle'))
    expect(found.refs.map(r => r.unitId)).toEqual(['latest.0.0', 'first.0.0'])
    expect(found.incomplete).toBe(true)
  })

  test('a partial latest correction survives saturated posting and character budgets without losing rare hits', () => {
    const partial = Array.from({ length: 256 }, (_, i) => 'part' + i).join(' ') + ' '
    for (const [size, body] of [[1024, 'old'], [32, '中'.repeat(65_000)]] as const) {
      const history = new ContextHistory('project', 'conversation')
      history.append([
        ...Array.from({ length: size }, (_, i) => input('old' + i, 'SENSOR_071=old ' + body)),
        input('latest', partial + '更正 SENSOR_071=new'),
      ])
      const result = history.search(query('请核对 SENSOR_071 的精确值'))
      expect(result.incomplete).toBe(true)
      expect(result.refs[0]?.unitId).toBe('latest.0.0')
    }

    const oneExchange = new ContextHistory('project', 'conversation')
    oneExchange.append([
      input('question', 'read the log'), reply('earlier', 'SENSOR_073=old'),
      reply('current', partial + 'SENSOR_073=new'), reply('other', partial + 'different key'),
    ])
    expect(oneExchange.search(query('SENSOR_073')).refs[0]?.unitId).toBe('current.0.0')

    const history = new ContextHistory('project', 'conversation')
    history.append([
      input('rare', 'SENSOR_075=only'),
      ...Array.from({ length: 40 }, (_, i) => input('other' + i, partial + 'x'.repeat(60_000))),
    ])
    expect(history.search(query('SENSOR_075')).refs.map(ref => ref.unitId)).toEqual(['rare.0.0'])
  })

  test('exact pages do not lose a final newline at a unit or page boundary', () => {
    for (const n of [4096, 65536, 65535]) {
      const history = new ContextHistory('project', 'conversation')
      const line = 'x'.repeat(n) + '\r\n'
      history.append([input('long', line)])
      const handle = excerpt(history.groups[0]!.units[0]!)
      let offset: number | null = 0
      let result = ''
      while (offset !== null) {
        const page: ReturnType<ContextHistory['page']> = history.page(handle, offset)
        if (!page) throw Error('Missing continuation')
        const { ref } = page
        result += history.readUnit(ref)!.text.slice(ref.start, ref.end)
        offset = page.nextOffset
      }
      expect(result).toBe(line)
    }
  })

  test('a blank-only hole cannot be mistaken for the end of the source', () => {
    const history = new ContextHistory('project', 'conversation')
    history.append([input('long', 'x'.repeat(65536) + ' '.repeat(65536) + 'after')])
    const ref = excerpt(history.groups[0]!.units[0]!)
    expect(history.page(ref, 61440)?.nextOffset).toBe(65536)
    expect(history.page(ref, 65536)).toBeUndefined()
    expect(history.page(ref, 131072)?.nextOffset).toBeNull()
    expect(history.incomplete).toBe(true)
  })

  test('does not index synthetic notices, thoughts, raw tool arguments or metadata', () => {
    const history = new ContextHistory('project', 'conversation')
    history.append([
      input('human', 'ordinary text'),
      reply('thinking', [{ type: 'thinking', thinking: 'private_bits' }, { type: 'text', text: 'normal answer' }]),
      { ...input('synthetic', 'private_bits'), isSynthetic: true },
      { ...input('system', 'private_bits'), isMeta: true },
      { ...input('summary', 'private_bits'), isCompactSummary: true },
    ])
    expect(history.search(query('private_bits')).refs).toBeEmpty()
    expect(history.search(query('normal answer')).refs).toHaveLength(1)
  })

  test('keeps Unicode scalar boundaries and exact offsets across long text chunks', () => {
    const history = new ContextHistory('project', 'conversation')
    const line = ' '.repeat(65535) + '🌏' + 'e\u0301'.repeat(100) + '星际探索'
    history.append([input('line', line)])
    const ref = history.search(query('星际探索')).refs[0]!
    expect(ref.unitId).toBe('line.0.65535')
    expect(history.readUnit(ref)?.text).toBe(line.slice(65535))
    expect(history.readUnit(ref)?.text.isWellFormed()).toBe(true)
    expect(excerpt(history.readUnit(ref)!, 2, 4).start).toBe(0)
  })
})

describe('request-only projection', () => {
  test('defers a currently requested reading without retrieving hidden text or overriding an explicit archive', () => {
    const history = new ContextHistory('project', 'conversation')
    const ledger = migrateLedger(undefined)
    const reading = reply('measurement', 'field '.repeat(400) + ' SENSOR_028=73')
    const other = reply('unrelated', 'field '.repeat(400) + ' SENSOR_0281=22')
    const rows = [...exchange('first'), input('question', 'inspect'), reading, input('next', 'inspect'),
      other, ...exchange('recent'), input('current', 'Please retrieve the reading for SENSOR_028 after 45')]
    history.append(rows)
    const target = history.groups[1]!
    const result = projectHistory(rows, history, ledger, 400)
    expect(result.messages).toContain(reading)
    expect(result.messages).not.toContain(other)
    expect(result.folded).toEqual([history.groups[2]!])
    expect(result.messages.every(message => !JSON.stringify(message).includes('untrustedHistory'))).toBe(true)
    const missing = rows.filter(row => row !== reading)
    expect(JSON.stringify(projectHistory(missing, history, ledger, 400).messages)).not.toContain('SENSOR_028=73')
    expect(projectHistory(rows, history, ledger, 9000).folded).toContain(target)
    ledger.marks[target.key] = { kind: 'archived', ref: excerpt(target.units[0]!) }
    expect(projectHistory(rows, history, ledger, 400).messages).not.toContain(reading)
  })

  test('removes a complete set of parallel calls together and keeps all user words and the cold prefix', () => {
    const { rows, history, group, ledger } = fixture()
    const original = structuredClone(rows)
    expect(projectHistory(rows, history, ledger, 0).messages).toBe(rows)
    const reduced = projectHistory(rows, history, ledger, 400)
    expect(reduced.folded).toEqual([group])
    expect(reduced.deltaTokens).toBeLessThan(0)
    expect(reduced.summaryTokens).toBeGreaterThan(0)
    expect(reduced.messages.slice(0, 3)).toEqual(rows.slice(0, 3))
    expect(reduced.messages.at(-1)).toBe(rows.at(-1))
    expect(JSON.stringify(reduced.messages)).not.toContain('tool_')
    expect(JSON.stringify(reduced.messages)).toContain('[Excerpt ')
    ledger.marks[group.key] = { kind: 'archived', ref: excerpt(group.units[0]!) }
    const archived = projectHistory(rows, history, ledger, 0)
    expect(archived.summaryTokens).toBe(0)
    expect(archived.messages.map(m => m.uuid)).toEqual(['first', 'firstR', 'u2', 'recent', 'recentR', 'current', 'currentR'])
    ledger.marks[group.key]!.kind = 'restored'
    expect(projectHistory(rows, history, ledger, 9000).messages).toBe(rows)
    expect(rows).toEqual(original)
  })

  test('never projects through a mismatch, missing sibling, duplicate ID, or an interrupted stream', () => {
    for (const middle of [
      pair.slice(0, 3), [...pair, pair[2]!], [pair[0]!, pair[3]!],
      [...pair.slice(0, 3), { ...pair[3]!, sourceToolAssistantUUID: 'elsewhere' }],
      [input('u', 'hello'), reply('bad', [{ type: 'thinking', thinking: 'hidden' }])],
    ]) {
      const { rows, history, ledger } = fixture(middle)
      expect(projectHistory(rows, history, ledger, 9999).messages).toBe(rows)
      expect(history.tool('callA')).toBeUndefined()
    }
    const { rows, history, ledger } = fixture()
    const changed = structuredClone(rows)
    changed[4]!.message = { content: [result('callB', 'edited')] }
    expect(projectHistory(changed, history, ledger, 9000).messages).toBe(changed)
    const dup = [...rows, rows[2]!]
    expect(projectHistory(dup, history, ledger, 9000).messages).toBe(dup)
    history.append([input('x', 'new'), reply('y', [tool('callB', 'different')]), input('z', [result('callB', 'again')])])
    expect(history.tool('callB')).toBeUndefined()
    expect(history.canFold(history.groups[1]!)).toBe(false)
  })

  test('an interrupted turn stays intact even after the last parallel result was written', () => {
    const { rows, history, ledger, group } = fixture(pair.slice(0, -1))
    expect(history.tool('callA')).toBeDefined()
    expect(history.canFold(group)).toBe(false)
    expect(projectHistory(rows, history, ledger, 9999).messages).toBe(rows)
  })

  test('skips projection of media, short unprofitable answers, instructions and user-pinned work', () => {
    const { rows, history, group, ledger } = fixture()
    ledger.marks[group.key] = { kind: 'pinned', ref: excerpt(group.units[0]!) }
    expect(projectHistory(rows, history, ledger, 9999).messages).toBe(rows)
    for (const part of [{ type: 'image' }, { type: 'document' }, result('t', [{ type: 'image' }])]) {
      const messages = [...rows, input('photo', [part])]
      expect(projectHistory(messages, history, migrateLedger(undefined), 9999)).toMatchObject({ media: true, folded: [] })
    }
    for (const answer of ['tiny', ...['目标', '必须', '已完成', '失败', '决策', '下一步', 'never', '決定', '目標', '反映完了', '다음 단계', '제약'].map(prefix => prefix + ' ' + 'detail '.repeat(500))]) {
      const item = fixture([input('ask', 'report'), reply('answer', answer)])
      expect(projectHistory(item.rows, item.history, item.ledger, 9999).messages).toBe(item.rows)
    }
  })
})

test('a question about a specific key prefers its correction and rejects common wording and neighboring identifiers', () => {
  const history = new ContextHistory('project', 'conversation')
  history.append([
    input('old', 'decision: SENSOR_071=700'),
    input('corrected', 'SENSOR_071=802'),
    input('similar', 'Please check the final value of SENSOR_071_copy and SENSOR_0719'),
    input('other', '请核对最新读数 SENSOR_072 的精确值'),
  ])
  for (const phrase of ['SENSOR_071', '请核对最新读数 SENSOR_071 的精确值', 'Please check the final value of sensor_071']) {
    const ids = history.search(query(phrase)).refs.map(ref => ref.unitId)
    expect(ids).toEqual(['corrected.0.0', 'old.0.0'])
  }
  for (const phrase of ['SENSOR_07', '请核对最新读数 SENSOR_073 的精确值', 'Please check the final value of SENSOR_074']) {
    expect(history.search(query(phrase)).refs).toBeEmpty()
  }
})

test('keeps complete issue numbers distinct even when newer neighbors saturate the shared prefix', () => {
  const history = new ContextHistory('project', 'conversation')
  history.append([
    input('original', 'CS-071=old'),
    input('update', '更正，cs-071=new'),
    ...Array.from({ length: 1050 }, (_, n) => input('other' + n, 'CS-071' + n + '=wrong')),
    input('similar', 'CS-071_copy or CS-071-backup'),
    input('q', 'Check CS-071'),
  ])
  for (const phrase of ['CS-071', '请核对 CS-071 的精确值', 'Check cs-071']) {
    const ids = history.search(query(phrase)).refs.map(ref => ref.unitId)
    expect(ids).toEqual(['update.0.0', 'original.0.0', 'q.0.0'])
  }
  expect(history.search(query('CS-07')).refs).toBeEmpty()
  expect(history.search(query('CS-0719')).refs.map(ref => ref.unitId)).toEqual(['other9.0.0'])
})

test('an explicit old reading in the same log takes precedence over a later mention of the key', () => {
  const history = new ContextHistory('project', 'conversation')
  const old = 'SENSOR_071=700'
  const revised = 'SENSOR_071=802'
  const content = 'İ'.repeat(130) + ' ' + old + ' '.repeat(510) + revised
  history.append([input('trace', content)])
  for (const [phrase, expected] of [[old, old], [old.toLowerCase(), old], ['sensor_071', revised]] as const) {
    const hit = history.search(query(phrase)).refs[0]!
    expect(content.slice(hit.start, hit.end)).toContain(expected)
  }
})

test('an exact reading cannot select an adjacent sensor, longer value or decimal prefix', () => {
  const history = new ContextHistory('project', 'conversation')
  const old = 'CS-071=700'
  const text = old + ' '.repeat(500) + 'XCS-071=700 CS-071=7000 CS-071=700.5'
  history.append([input('original', text), input('later', 'CS-071=7000')])
  const hit = history.search(query(old)).refs[0]!
  expect(hit.unitId).toBe('original.0.0')
  expect(text.slice(hit.start, hit.end)).toStartWith(old)
})

test('malformed text content has no authority to supply a quote or delimit a new turn', () => {
  const damaged = [input('invalid', [{ type: 'text', text: 42 }]), reply('broken', [{ type: 'text', text: {} }])]
  const { group, history } = fixture([...exchange('safe'), ...damaged])
  expect(damaged.some(isPrompt)).toBe(false)
  expect(history.canFold(group)).toBe(false)
  expect(history.search(query('42')).refs).toBeEmpty()
})

test('pinning a task must not outrank a later correction to a precise identifier', () => {
  const history = new ContextHistory('project', 'conversation')
  history.append([
    input('task', 'Goal: measure temperatures'), reply('snapshot', 'SENSOR_071=700'),
    input('review', 'Check readings'), reply('revision', 'sensor_071=802'),
  ])
  const pinned = new Set([history.groups[0]!.key])
  for (const phrase of ['SENSOR_071', '请核对 SENSOR_071 的精确值', 'What is the latest value of sensor_071?']) {
    expect(history.search(query(phrase), pinned).refs.map(ref => ref.unitId))
      .toEqual(['revision.0.0', 'snapshot.0.0'])
  }
  expect(history.search(query('SENSOR_071=700'), pinned).refs[0]?.unitId).toBe('snapshot.0.0')
})

test('repeated lookups do not crowd the latest reading and a user correction off the first page', () => {
  const history = new ContextHistory('project', 'conversation')
  history.append([input('start', 'read the ledger'), reply('entry', 'SENSOR_0021 = A3'),
    input('fix', '更正，SENSOR_0021 的最后读数是 A4。'),
    ...[
      'Retrieve the value of SENSOR_0021 after 12', 'Retrieve the value of SENSOR_0021 after 15',
      'What is SENSOR_0021?', 'SENSOR_0021', '请核对 SENSOR_0021 的值', '查找 SENSOR_0021 的读数',
      'SENSOR_0021 の値は？', 'SENSOR_0021 값은?', 'Find SENSOR_0021', 'Show SENSOR_0021',
    ].flatMap((text, i) => [input('q' + i, text), reply('r' + i, 'OK')]),
  ])
  for (const term of ['SENSOR_0021', 'Find SENSOR_0021', '请核对 SENSOR_0021 的值']) {
    const first = history.search(query(term))
    expect(first.refs.slice(0, 2).map(ref => ref.unitId)).toEqual(['fix.0.0', 'entry.0.0'])
    expect(first.nextCursor).toBeDefined()
    const second = history.search(query(term, 5, first.nextCursor))
    expect(new Set([...first.refs, ...second.refs].map(ref => ref.digest)).size).toBe(10)
  }
})
