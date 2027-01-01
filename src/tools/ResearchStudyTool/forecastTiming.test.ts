import { expect, test } from 'bun:test'
import { forecastTableTiming } from './measurementKeys.js'
import type { MeasurementSpec } from './measurements.js'
import { runStudyAction, studyInput } from './study.js'

const init = '2031-08-02T00:00Z'
const cutoff = '2031-08-02T02:00Z'
const later = '2031-08-02T03:00Z'
const end = '2031-08-02T06:00Z'
const available = {
  decision_time: cutoff, model_init_time: init, control_init_time: init,
  model_available_at: '2031-08-02T01:00Z', control_available_at: '2031-08-02T10:00+08:00',
}
const mismatch = { status: 'revise', issues: [{ code: 'coverage' }] }

type Message = Parameters<typeof runStudyAction>[1][number]

function session(event: boolean, interval = false, reference: 'observation' | 'analysis' = 'observation') {
  const messages = [{ type: 'user', uuid: 'human', message: { content: 'Compare both forecasts.' } }] as Message[]
  function record(name: string, input: object, output: object, content = JSON.stringify(output)) {
    const id = String(messages.length)
    messages.push(...[
      { uuid: 'a' + id, type: 'assistant', message: { content: [{ type: 'tool_use', name, id, input }] } },
      { uuid: 'r' + id, type: 'user', sourceToolAssistantUUID: 'a' + id, toolUseResult: output,
        message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } },
    ] as Message[])
  }
  const quantity = { variable: 'wind_speed', unit: 'm/s', statistic: interval ? 'mean' : 'instant' }
  const plan = { action: 'plan', purpose: 'analysis', objectives: [
    { id: 'a', question: 'Was wind forecast better?', test: 'Compare common sites', alternative: 'Later inputs',
      matchFields: true, ...(event && { event: { ...quantity, validTime: 'valid_time', durationHours: interval ? 3 : 0,
        threshold: 5, operator: 'gte', metric: 'csi' } }) },
  ] }
  record('ResearchStudy', plan, runStudyAction(studyInput.parse(plan), messages))
  function analyze(day: number, extra: Record<string, string>, first: Record<string, string>, keys = ['site'], secondSite = 'B') {
    const date = (stamp: string) => stamp.replaceAll('2031-08-02', '2031-08-0' + day)
    const rows = [
      ['site', 'valid_time', 'obs', 'model', 'control', ...Object.keys(extra)],
      ['A', end, '8', '7', '5', ...Object.keys(extra).map(key => first[key] ?? extra[key]!)],
      [secondSite, end, '2', day === 2 ? '1' : '0', '6', ...Object.values(extra)],
    ].map(row => date(row.join(',')))
    const filePath = '/fixtures/comparison-' + day + '.csv'
    record('Read', { file_path: filePath }, { type: 'text', file: {
      filePath, startLine: 1, numLines: rows.length, totalLines: rows.length, content: rows.join('\n'),
    } }, rows.map((line, i) => (i + 1) + '\t' + line).join('\n'))
    const receipts = runStudyAction({ action: 'inspect' }, messages).receipts as { id: string }[]
    const left = { ...quantity, kind: reference, end: date(end), ...(interval && { start: date(later) }),
      level: { type: 'height', value: 10, unit: 'm' }, space: { support: 'station', id: 'network' },
      coverage: { expected: 2, valid: 2 } }
    const input = { action: 'analyze', objective: 'a', source: receipts[0]!.id,
      columns: { reference: 'obs', estimate: 'model', baseline: 'control', keys },
      comparison: { left, right: { ...left, kind: 'forecast', issuedAt: date(init), leadHours: 6 } } }
    const result = runStudyAction(studyInput.parse(input), messages)
    record('ResearchStudy', input, result)
    return result
  }
  function review(second: Record<string, string>) {
    const metric = event ? 'event.delta.csi' : 'paired.mae'
    const a = analyze(2, available, available)
    const b = analyze(3, second, second)
    expect([a.status, b.status]).toEqual(['computed', 'computed'])
    return runStudyAction(studyInput.parse({ action: 'review', assessments: [
      { id: 'a', verdict: 'supported', claim: 'The forecast improved in the sampled windows.',
        basis: { id: a.id, metric }, check: { id: b.id, metric } },
    ] }), messages)
  }
  return { analyze, review }
}

function score(extra: Record<string, string>, event = false, interval = false, keys = ['site'], secondSite = 'B') {
  return session(event, interval).analyze(2, extra, available, keys, secondSite)
}

test('review compares the same decision horizon after replay, not just nominal forecast lead', () => {
  for (const event of [false, true]) {
    expect(session(event).review(available)).toMatchObject({ status: 'reviewed' })
    for (const clocks of [{ ...available, decision_time: later }, {}]) {
      const result = session(event).review(clocks)
      expect(result.status).toBe('revise')
      expect(JSON.stringify(result.issues)).toContain('decision')
    }
  }
})

test('a complete read cannot count a late control as available, even if both declared leads agree', () => {
  for (const event of [false, true]) {
    expect(score({ ...available, control_available_at: later }, event)).toMatchObject(mismatch)
    expect(score({ ...available, model_inputs_available_at: later }, event)).toMatchObject(mismatch)
    expect(score({ ...available, control_revised_at: later }, event)).toMatchObject(mismatch)
  }
})

test('only source-backed clocks can qualify the cutoff, not declarations or the observed target arrival', () => {
  const result = score({ ...available, obs_available_at: '2031-08-02T09:00Z', ignored_available_at: later }, true)
  expect(result.status).toBe('computed')
  expect(result.next).toContain('Source cutoff checked')
  expect(score({ decision_time: cutoff })).toMatchObject(mismatch)
  for (const clock of ['', 'NA', '2031-08-02T02:00', '2031-08-02T02:00-00:00']) {
    expect(score({ ...available, model_available_at: clock })).toMatchObject(mismatch)
  }
  expect(score({ ...available, decision_time: later })).toMatchObject(mismatch)
  expect(score({ ...available, model_available_at: '2031-08-01T23:59Z' })).toMatchObject(mismatch)
})

test('bound window, cycle and lead metadata cannot be dropped by selecting station keys alone', () => {
  for (const event of [false, true]) {
    expect(score({ model_init_time: later }, event)).toMatchObject(mismatch)
    expect(score({ control_lead_hours: '3' }, event)).toMatchObject(mismatch)
    expect(score({ control_valid_time: later }, event)).toMatchObject(mismatch)
    expect(score({ model_window_start: init, control_window_end: end }, event, true)).toMatchObject(mismatch)
  }
})

test('untimed archives remain usable for hindcasts and unrelated timestamps stay unbound', () => {
  for (const event of [false, true]) {
    const result = score({ issue_time: later, ignored_init_time: later, model_lead_hours: '6' }, event)
    expect(result.status).toBe('computed')
    expect(result.next).toContain('Retrospective only')
  }
})

test('an explicit target column carries the same window as the forecast, even when observations arrive later', () => {
  const mean = { ...available, model_window_start: later, control_window_start: later, obs_available_at: end }
  expect(score(mean, true, true)).toMatchObject({ status: 'computed' })
  expect(score({ ...mean, obs_window_start: init }, true, true)).toMatchObject(mismatch)
  expect(score({ ...available, obs_valid_time: later })).toMatchObject(mismatch)
  expect(score({ ...available, control_issue_time: init })).toMatchObject(mismatch)
  expect(score({ ...available, forecast_cutoff: cutoff })).toMatchObject(mismatch)
  expect(score({ ...available, model_revised_at: '2031-08-01T22:00Z' })).toMatchObject(mismatch)
})

test('a positive lead cannot turn another forecast into the verifying observation in either scoring path', () => {
  for (const event of [false, true]) {
    for (const timing of [available, {}]) {
      expect(score({ ...timing, obs_lead_hours: '6' }, event)).toMatchObject(mismatch)
      expect(score({ ...timing, obs_init_time: init }, event)).toMatchObject(mismatch)
      expect(score({ ...timing, obs_lead_hours: '0', obs_available_at: '2031-08-02T09:00Z',
        other_lead_hours: '6' }, event).status).toBe('computed')
    }
    const same = { ...available, obs_init_time: '2031-08-02T14:00+08:00', obs_lead_hours: '0', obs_available_at: end }
    expect(session(event, false, 'analysis').analyze(2, same, same).status).toBe('computed')
    expect(session(event, false, 'analysis').analyze(2, same, { ...same, obs_init_time: init })).toMatchObject(mismatch)
  }
})

test('a zero-lead analysis needs its own valid instant even in a multi-time hindcast', () => {
  const left: MeasurementSpec['left'] = { variable: 'temperature', unit: 'K', statistic: 'instant',
    start: later, end, kind: 'analysis' }
  const pair: MeasurementSpec = { left, right: { ...left, kind: 'forecast', issuedAt: init } }
  const columns = { reference: 'ana', estimate: 'fc' }
  const check = (stamp: string, lead: string) => forecastTableTiming([
    'valid_time,ana,fc,ana_init_time,ana_lead_hours,ana_available_at',
    [later, 278, 280, stamp, lead, end].join(','), [end, 279, 281, end, 0, end].join(','),
  ].join('\n'), columns, pair)
  expect(check('2031-08-02T11:00+08:00', '0.0')).toEqual({ timing: 'retrospective' })
  expect(check(end, '0')).toHaveProperty('issue')
  for (const lead of ['1', '-1', '', 'unknown']) expect(check(later, lead)).toHaveProperty('issue')
})

test('product metadata cannot be used as a site identity in a single-window event', () => {
  const sameInit = { ...available, model_init_time: '2031-08-02T08:00+08:00' }
  expect(score(sameInit, true, false, ['model_init_time', 'site'])).toMatchObject({ status: 'computed' })
  expect(score(sameInit, true, false, ['model_init_time', 'site'], 'A')).toMatchObject({ status: 'revise' })
})

test('a time series checks each row lead against its own target, not the last timestamp in the range', () => {
  const left: MeasurementSpec['left'] = { variable: 'temperature', unit: 'K', statistic: 'instant',
    start: later, end, kind: 'observation' }
  const pair: MeasurementSpec = { left, right: { ...left, kind: 'forecast', issuedAt: init } }
  const columns = { reference: 'obs', estimate: 'fc', keys: ['valid_time'] }
  const check = (lead: number) => forecastTableTiming([
    'valid_time,obs,fc,fc_valid_time,fc_lead_hours',
    [later, 278, 280, later, lead].join(','), [end, 279, 281, end, 6].join(','),
  ].join('\n'), columns, pair)
  expect(check(3)).toEqual({ timing: 'retrospective' })
  expect(check(6)).toHaveProperty('issue')
})

test('an arrival column cannot replace the valid target or conceal an undeclared forecast cycle', () => {
  const left: MeasurementSpec['left'] = { variable: 'temperature', unit: 'K', statistic: 'instant', end, kind: 'observation' }
  const pair: MeasurementSpec = { left, right: { ...left, kind: 'forecast', issuedAt: init } }
  const columns = { reference: 'obs', estimate: 'fc', keys: ['site'] }
  const text = ['site,valid_time,obs,fc,decision_time,obs_available_at,fc_init_time,fc_available_at',
    ['A', later, 278, 280, cutoff, end, init, cutoff].join(',')].join('\n')
  expect(forecastTableTiming(text, columns, pair, 'obs_available_at')).toHaveProperty('issue')
  expect(forecastTableTiming(text, columns, pair)).toHaveProperty('issue')
  expect(forecastTableTiming(text, columns, { left, right: left })).toHaveProperty('issue')
  expect(forecastTableTiming(text.replace('fc_init_time', 'unrelated_init_time'), columns, { left, right: left }))
    .toBeUndefined()
})
