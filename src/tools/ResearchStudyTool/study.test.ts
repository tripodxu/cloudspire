import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import type { Message } from '../../types/message.js'
import { studyInput, runStudyAction } from './study.js'
import { ResearchStudyTool } from './ResearchStudyTool.js'
import { fileStep } from './fileStep.js'
import { collectStudyReceipts } from './receipts.js'

const plan = { action: 'plan', purpose: 'analysis', objectives: [
  { id: 'a', question: 'Is this transferable?', test: 'Test held-out data', alternative: 'Temporal leakage' },
] }
const review = (changes: object = {}) => ({ action: 'review', assessments: [
  { id: 'a', claim: 'The baseline was stronger.', verdict: 'refuted', ...changes },
] })
const field = { variable: 'wind_speed', unit: 'm/s', statistic: 'instant', end: '2024-03-02T12:00Z',
  level: { type: 'height', value: 10, unit: 'm' }, space: { support: 'station', id: 'S' },
  coverage: { valid: 2, expected: 2 } }
const compare = (right = {}) => ({ action: 'compare', objective: 'a',
  comparison: { left: field, right: { ...field, ...right } } })
const text = 'ref,model,baseline\n1,2,1\n3,6,1'
const data = (name: string, body = text) => JSON.stringify({
  name, sha256: createHash('sha256').update(body).digest('hex'), offset: 0, next: null, text: body,
})
function session() {
  const rows: unknown[] = [{ uuid: 'human', type: 'user', message: { content: 'Investigate this question.' } }]
  function record(tool: string, input: object, content: string, error = false, details?: object) {
    const id = String(rows.length)
    rows.push({ uuid: 'a' + id, type: 'assistant', message: { content: [{ type: 'tool_use', name: tool, id, input }] } },
      { uuid: 'r' + id, type: 'user', sourceToolAssistantUUID: 'a' + id, toolUseResult: details,
        message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error: error }] } })
  }
  const run = (input: object) => {
    const out = runStudyAction(studyInput.parse(input), rows as Message[])
    record('ResearchStudy', input, JSON.stringify(out), false, out)
    return out
  }
  const inspect = () => run({ action: 'inspect' }) as { receipts: { id: string }[] }
  const last = () => inspect().receipts[0]!.id
  const tool = (name: string, input: object, quote: string, failed = false) => {
    record(name, input, quote, failed)
    return { id: last(), quote }
  }
  const readScript = (filePath: string, content: string) => {
    record('Read', { file_path: filePath }, '1\t' + content, false, { type: 'text',
      file: { filePath, startLine: 1, numLines: 1, totalLines: 1, content } })
    return last()
  }
  const command = (value: string, quote: string, details = {}) => {
    record('Bash', { command: value }, quote, false, { interrupted: false, stdout: quote, stderr: '', ...details })
    return { id: last(), quote }
  }
  const calculate = (quote: string, name = 'estimate') => {
    const file = '/analysis/' + name + '.py'
    readScript(file, 'from analysis import ' + name + ' as method; method()')
    return command('python3 ' + file, quote)
  }
  return { rows, record, run, inspect, last, tool, readScript, command, calculate }
}

test('program labels accept Unicode locally without publishing JS-only validation flags to providers', () => {
  const definition = { code: '日平均 = mean(x)', label: '日平均' }
  const input = (label: string) => review({ basis: { id: 'f'.repeat(24), quote: '日平均=10.5', definition: { ...definition, label } } })
  expect(studyInput.safeParse(input('日平均')).success).toBe(true)
  expect(studyInput.safeParse(input('x\ny')).success).toBe(false)
  // The wire schema has no JavaScript /u flag. Keep property escapes in
  // local validation, even when the provider also validates tool inputs.
  expect(JSON.stringify(ResearchStudyTool.inputJSONSchema)).not.toContain('\\\\p{')
})

test('one bounded main-turn scope, ordinary provider schema and no raw content, even on a failed inspection', () => {
  const s = session()
  expect(ResearchStudyTool.inputJSONSchema).toMatchObject({
    type: 'object', required: ['action'],
    properties: {
      source: { pattern: '^[a-f0-9]{24}$' },
      comparison: { type: 'object', required: expect.arrayContaining(['left', 'right']) },
      alsoFor: { type: 'array', maxItems: 7 },
    },
  })
  expect(ResearchStudyTool.isReadOnly({ action: 'inspect' })).toBe(true)
  expect(ResearchStudyTool.isConcurrencySafe({ action: 'inspect' })).toBe(false)
  expect(runStudyAction({ action: 'inspect' }, [])).toMatchObject({ status: 'unavailable' })
  expect(runStudyAction({ action: 'inspect' }, s.rows as Message[], 'child')).toMatchObject({ status: 'unavailable' })
  expect(studyInput.safeParse({ action: 'inspect', command: 'anything' }).success).toBe(false)
  expect(s.run(review())).toMatchObject({ status: 'revise' })
  expect(s.run({ ...plan, objectives: [...plan.objectives, ...plan.objectives] })).toMatchObject({ status: 'revise' })
  expect(s.run(plan)).toMatchObject({ status: 'planned' })
  expect(s.run({ ...plan, purpose: 'design' })).toMatchObject({ status: 'revise' })
  s.record('Bash', { command: 'private input' }, 'private text', true)
  expect(s.inspect()).toMatchObject({ status: 'working', receipts: [{ state: 'failed', usable: false }] })
  expect(JSON.stringify(s.inspect())).not.toContain('private')
  s.rows.push({ type: 'user', uuid: 'next', message: { content: 'A different question' } })
  expect(s.inspect()).toMatchObject({ status: 'idle', receipts: [] })
})

test('numeric guidance follows a requested file up to writing, leaving readback, refusals and delivery intact', () => {
  const hint = (s: ReturnType<typeof session>, remaining = 4) => {
    const history = collectStudyReceipts(s.rows as Message[])
    return fileStep(history, [{ name: 'Read' }, { name: 'Write' }],
      { remaining, recovering: false, discardedWrite: false })?.message
  }
  const chat = session()
  expect(chat.run(plan).delivery).toBeUndefined()
  expect(hint(chat)).toBeUndefined()

  const script = session()
  const planned = script.run({ ...plan, deliverable: 'program' })
  for (const prompt of [planned.delivery, hint(script)]) {
    expect(prompt).toMatch(/unique label/i)
    expect(prompt).toMatch(/source.+variable.+operation.+unit.+sample.+window.+denominator/i)
  }
  expect(hint(script, 1)).toBeUndefined()
  script.record('Write', { file_path: '/private/example.py', content: 'pass' }, 'Denied', true)
  expect(hint(script)).toContain('Do not repeat')
  expect(hint(script)).not.toMatch(/unique label|private/)

  const report = session()
  const output = report.run({ ...plan, deliverable: 'document' })
  for (const prompt of [output.delivery, hint(report)]) {
    expect(prompt).toMatch(/threshold.+exact count/i)
    expect(prompt).toMatch(/bound.+bias direction/i)
  }
  report.record('Write', { file_path: '/private/report.md', content: 'Pending' }, 'Saved')
  expect(hint(report)).toContain('Read back')
  expect(hint(report)).not.toMatch(/threshold|private/)
})

test('a linked program prompts a check of metric definitions without attributing counts to a pass flag', async () => {
  const s = session()
  s.run(plan)
  const basis = s.calculate('screen_pass=True, accepted=3/4')
  const check = s.tool('Read', { file_path: '/private/other' }, 'Independent observation')
  const result = s.run(review({ basis, check }))
  expect(result.status).toBe('reviewed')
  for (const prompt of [await ResearchStudyTool.prompt(), result.next]) {
    expect(prompt).toMatch(/trace.+label.+calculation/i)
    expect(prompt).toMatch(/threshold.+exact count/i)
    expect(prompt).toMatch(/bound.+bias direction/i)
    expect(prompt).not.toMatch(/screen_pass|3\/4|private\/other/)
  }
  const unlinked = s.run(review({ verdict: 'inconclusive', basis: check, limitation: 'Missing a repeat.' }))
  expect(unlinked.status).toBe('partial')
  expect(unlinked.next).toMatch(/partial.+unresolved/i)
  expect(result.next).not.toMatch(/review is partial/i)
  expect(result.next).toMatch(/magnitude.+measured/i)
  expect(unlinked.next).not.toMatch(/threshold.+exact count/i)
})

test('a reported metric locates one exact output line and its own unchanged program, without echoing either', () => {
  const s = session()
  s.run(plan)
  const program = '/private/run.py'
  const code = 'positive_days = sum(v > 0 for v in hourly_means)'
  const content = ['from helpers import hourly_means', code, 'print("positive_days", positive_days)'].join('\n')
  s.record('Read', { file_path: program }, content.split('\n').map((v, i) => (i + 1) + '\t' + v).join('\n'),
    false, { type: 'text', file: { filePath: program, numLines: 3, totalLines: 3, startLine: 1, content } })
  const script = s.last()
  const output = s.command('python ' + program, 'dry_days=4/8\npositive_days=4/6')
  const basis = { id: output.id, quote: 'positive_days=4/6', definition: { label: 'positive_days', code } }
  const assess = (b: object) => s.run(review({ basis: b, verdict: 'inconclusive', limitation: 'No independent check.' }))
  const result = assess(basis)
  expect(result).toMatchObject({ status: 'partial', assessments: [{ links: [
    { id: output.id, programRead: script, outputLine: 2, definition: { status: 'located', line: 2, endLine: 2 } },
  ] }] })
  expect(JSON.stringify(result)).not.toMatch(/positive_days|hourly_means|private|4\/6/)
  for (const bad of [
    { quote: 'dry_days=4/8' }, { quote: 'positive_days=4' }, { quote: output.quote },
    { definition: { label: 'days', code } }, { definition: { label: 'positive_days', code: 'positive_days = 4' } },
    { id: script, quote: code }, { metric: 'positive_days' },
  ]) {
    expect(assess({ ...basis, ...bad })).toMatchObject({ status: 'revise' })
  }
  s.readScript(program, 'print("new calculation")')
  expect(assess(basis)).toMatchObject({ status: 'revise' })
})

test('a changed or repeated program passage cannot explain a different run or a second output label', () => {
  const s = session()
  s.run(plan)
  const code = 'rate = mean(values)'
  s.readScript('/data/v1.py', code)
  s.readScript('/data/v2.py', code + '; ' + code)
  s.readScript('/data/v3.py', 'rate = median(values)')
  for (const [name, quote] of [['v2', 'rate=20%'], ['v3', 'rate=20%'], ['v1', 'rate=20%, rate=50%']] as const) {
    const basis = { ...s.command('python /data/' + name + '.py', quote), definition: { label: 'rate', code } }
    expect(s.run(review({ basis, verdict: 'inconclusive', limitation: 'Unknown provenance.' })))
      .toMatchObject({ status: 'revise' })
  }
  const actual = s.command('python /data/v1.py', 'rate=20%')
  const incomplete = { ...actual, quote: 'rate=20' }
  expect(s.run(review({ basis: incomplete, verdict: 'inconclusive', limitation: 'Not independently confirmed.' })))
    .toMatchObject({ status: 'revise' })
})

test('analysis distinguishes completed commands from direct runs of an inspected program', () => {
  const s = session()
  s.run({ ...plan, deliverable: 'program' })
  const check = s.tool('Read', { file_path: '/data/sensor' }, 'Independent instrument record')
  const path = '/private/assessment.py'
  const line = 'python3 -I -B ' + path
  const content = 'from evaluation import calculate; calculate()'
  const early = s.command(line, 'Too early to match a file')
  s.record('Write', { file_path: path, content }, 'Created a file')
  const unread = s.command(line, 'File never checked')
  s.readScript(path, 'different contents')
  const mismatch = s.command(line, 'Text differs from the saved program')
  const script = s.readScript(path, content)
  const unlinked = [
    s.command('pwd', 'A directory'),
    s.command('echo outcome', 'A positive result'),
    s.command('python3 /other/assessment.py', 'A different program'),
    s.command(line, 'Inconsistent result', { stdout: 'different output' }),
    s.tool('Bash', { command: line }, 'Missing completion metadata'),
    early, unread, mismatch,
  ]
  for (const basis of unlinked) {
    const result = s.run(review({ basis, check }))
    expect(result).toMatchObject({ status: 'revise', issues: expect.arrayContaining([expect.objectContaining({ code: 'execution' })]) })
    expect(JSON.stringify(result)).not.toContain('private')
  }
  const basis = s.command(line, 'Measured score = 0.41')
  const inspection = s.inspect()
  expect(inspection.receipts[0]).toMatchObject({ id: basis.id, programRead: script })
  expect(JSON.stringify(inspection)).not.toMatch(/private|evaluation|python3|assessment\.py/)
  expect(s.run(review({ basis, check }))).toMatchObject({ status: 'reviewed' })
  const repeated = s.command(line + ' --test', 'A second result of 0.5')
  expect(s.run(review({ basis, check: repeated }))).toMatchObject({ status: 'revise', issues: [{ code: 'dependent' }] })
  expect(s.run(review({ basis, check: unlinked[1] }))).toMatchObject({ status: 'revise' })
  s.record('Write', { file_path: path, content: 'corrected()' }, 'Replaced the program')
  expect(s.run(review({ basis, check }))).toMatchObject({ status: 'revise' })
  expect(JSON.stringify(s.inspect())).not.toContain('programRead')
  s.readScript(path, 'corrected()')
  expect(s.run(review({ basis, check }))).toMatchObject({ status: 'revise' })
  const corrected = s.command(line, 'New result is 0.35')
  expect(s.run(review({ basis: corrected, check }))).toMatchObject({ status: 'reviewed' })
})

test('different programs cannot use the same observations as an independent check', () => {
  const s = session()
  s.run(plan)
  const sample = '/data/held out.csv'
  const content = 'Independent instrument record'
  const measured = s.readScript(sample, content)
  s.readScript('/data/copy.csv', content)
  s.readScript('/data/separate.csv', 'Separate instrument record')
  s.readScript('/work/main.py', 'main_method()')
  s.readScript('/work/alt.py', 'second_method()')
  const basis = s.command('python /work/main.py --input "' + sample + '"', 'First analysis returned 5')
  const repeat = (args: string) => s.command('python3 /work/alt.py ' + args, 'Second analysis returned 6')
  const dependent = { status: 'revise', issues: expect.arrayContaining([expect.objectContaining({ code: 'dependent' })]) }
  for (const check of [{ id: measured, quote: content }, repeat('"' + sample + '"'),
    repeat('--file=/data/copy.csv'), repeat(''), repeat('/data/not-observed.csv')]) {
    expect(s.run(review({ basis, check }))).toMatchObject(dependent)
  }
  s.record('Bash', { command: 'python /work/alt.py "/data/held out.csv"', run_in_background: true }, 'started',
    false, { backgroundTaskId: 'analysis' })
  const output = 'Another estimate is 4'
  s.record('TaskOutput', { task_id: 'analysis' }, '<output>\n' + output + '\n</output>', false,
    { retrieval_status: 'success', task: { task_id: 'analysis', task_type: 'local_bash', status: 'completed', output, exitCode: 0 } })
  expect(s.run(review({ basis, check: { id: s.last(), quote: output } }))).toMatchObject(dependent)
  const check = repeat('--sensor=/data/separate.csv')
  expect(s.run(review({ basis, check }))).toMatchObject({ status: 'reviewed' })
  expect(JSON.stringify(s.inspect())).not.toMatch(/data\/|--sensor|argumentFiles|fileKey/)
  s.readScript(sample, 'Revised instrument record')
  expect(s.run(review({ basis, check }))).toMatchObject({ status: 'revise' })
})

test('Windows path spelling cannot make a script independent of the observations it consumed', () => {
  const s = session()
  s.run(plan)
  const quote = 'Observations at the reference site'
  const id = s.readScript('D:\\Measurements\\Sensor.csv', quote)
  s.readScript('C:\\run.py', 'calculate()')
  const result = 'Forecast error was 3.7'
  s.record('PowerShell', { command: 'py C:\\run.py d:/measurements/sensor.csv' }, result, false,
    { interrupted: false, stdout: result, stderr: '' })
  const basis = { id: s.last(), quote: result }
  expect(s.inspect().receipts[0]).toMatchObject({ programRead: expect.any(String) })
  expect(s.run(review({ basis, check: { id, quote } }))).toMatchObject({ status: 'revise', issues: [{ code: 'dependent' }] })
})

test('a background analysis needs a successful output for the original launch, prior read and unchanged script', () => {
  const s = session()
  s.run(plan)
  const path = '/analysis/run.py'
  const check = s.tool('Read', { file_path: '/sensor' }, 'Independent instrument record')
  const launch = (job: string) => {
    s.record('Bash', { command: 'python3 ' + path, run_in_background: true }, 'started', false,
      { backgroundTaskId: job, interrupted: false })
    return { id: s.last(), quote: 'started' }
  }
  const poll = (job: string, exitCode = 0, output = 'score = 0.5') => {
    s.record('TaskOutput', { task_id: job }, '<output>\nscore = 0.5\n</output>', false,
      { retrieval_status: 'success', task: { task_id: job, task_type: 'local_bash', status: 'completed', output, exitCode } })
    return { id: s.last(), quote: 'score = 0.5' }
  }
  launch('early')
  const read = s.readScript(path, 'from estimation import score')
  for (const basis of [poll('early'), launch('running'), launch('failed'), poll('failed', 2), launch('mismatch'), poll('mismatch', 0, 'other')]) {
    expect(s.run(review({ basis, check }))).toMatchObject({ status: 'revise' })
  }
  const basis = poll('running')
  expect(s.inspect().receipts[0]).toMatchObject({ programRead: read })
  expect(s.run(review({ basis, check }))).toMatchObject({ status: 'reviewed' })
  s.readScript(path, 'from updated import score')
  expect(s.run(review({ basis, check }))).toMatchObject({ status: 'revise' })
})

test('an unverified repeat retires the prior execution without erasing history or other parameter groups', () => {
  for (const failure of ['error', 'exit', 'pending', 'hidden', 'mismatch']) {
    const s = session()
    s.run({ ...plan, deliverable: 'program' })
    const check = s.tool('Read', { file_path: '/sensor' }, 'Independent instrument record')
    const path = '/analysis/count.py'
    const command = 'python3 ' + path
    const content = 'print(count())'
    s.record('Write', { file_path: path, content }, 'Saved')
    const script = s.readScript(path, content)
    const basis = s.command(command, 'Count is 12')
    const control = s.command(command + ' --control', 'Control count is 10')
    expect(s.run(review({ basis, check })).status).toBe('reviewed')
    if (failure === 'error') s.record('Bash', { command }, 'Private refusal', true)
    if (failure === 'exit') s.command(command, 'Stopped early', { exitCode: 1 })
    if (failure === 'pending') s.record('Bash', { command, run_in_background: true }, 'Started',
      false, { backgroundTaskId: 'job' })
    if (failure === 'hidden') s.command(command, '<persisted-output>\nPreview only\n</persisted-output>')
    if (failure === 'mismatch') s.command(command, 'Count is 13', { stdout: 'Different output' })
    const old = s.inspect().receipts.find(row => row.id === basis.id)
    expect(old).toMatchObject({ state: 'ok', usable: false })
    expect(old).not.toHaveProperty('programRead')
    const rejected = s.run(review({ basis, check }))
    expect(rejected).toMatchObject({ status: 'revise', issues: expect.arrayContaining([expect.objectContaining({ code: 'source' })]) })
    expect(JSON.stringify(rejected)).not.toMatch(/Private|count\.py|Count is/)
    expect(s.run(review({ basis, verdict: 'inconclusive', limitation: 'No completed repeat.' })).status).toBe('revise')
    expect(s.run(review({ basis: control, check })).status).toBe('reviewed')
    if (failure === 'pending') {
      const task = { task_id: 'job', task_type: 'local_bash' }
      s.record('TaskOutput', { task_id: 'job' }, 'Running', false,
        { retrieval_status: 'not_ready', task: { ...task, status: 'running' } })
      expect(s.run(review({ basis, check })).status).toBe('revise')
      const output = 'Count is 14'
      s.record('TaskOutput', { task_id: 'job' }, '<output>\n' + output + '\n</output>', false,
        { retrieval_status: 'success', task: { ...task, status: 'completed', output, exitCode: 0 } })
      const latest = { id: s.last(), quote: output }
      expect(s.inspect().receipts.find(row => row.id === basis.id)).toMatchObject({ usable: true, programRead: script })
      expect(s.run(review({ basis, check })).status).toBe('reviewed')
      expect(s.run(review({ basis: latest, check })).status).toBe('reviewed')
      continue
    }
    const fresh = s.command(command, 'Count is 14')
    expect(s.inspect().receipts[0]).toMatchObject({ usable: true, programRead: script })
    expect(s.run(review({ basis: fresh, check })).status).toBe('reviewed')
    expect(s.run(review({ basis, check })).status).toBe('revise')
  }
})

test('two identical launches in one assistant row require separate completions, not repeated polls', () => {
  for (const background of [false, true]) {
    const s = session()
    s.run(plan)
    const command = 'python3 /analysis/count.py'
    const check = s.tool('Read', { file_path: '/sensor' }, 'Independent instrument record')
    s.readScript('/analysis/count.py', 'print(count())')
    const basis = s.command(command, 'Count is 12')
    const output = 'Count is 13'
    const jobs = [{ id: 'pending', pending: true }, { id: 'other', pending: background }]
    s.rows.push({ type: 'assistant', uuid: 'batch', message: { content: jobs.map(({ id, pending }) => ({
      type: 'tool_use', id, name: 'Bash', input: { command, run_in_background: pending },
    })) } })
    for (const { id, pending } of jobs) s.rows.push({
      type: 'user', uuid: 'result-' + id, sourceToolAssistantUUID: 'batch',
      toolUseResult: pending ? { backgroundTaskId: id } : { interrupted: false, stdout: output },
      message: { content: [{ type: 'tool_result', tool_use_id: id, content: pending ? 'Started' : output }] },
    })
    const poll = (task_id: string) => s.record('TaskOutput', { task_id }, '<output>\n' + output + '\n</output>', false,
      { retrieval_status: 'success', task: { task_id, task_type: 'local_bash', status: 'completed', output, exitCode: 0 } })
    if (background) {
      poll('other')
      poll('other')
    }
    const items = s.inspect().receipts
    expect(items[0]).toMatchObject({ usable: true })
    expect(items.find(row => row.id === basis.id)).toMatchObject({ usable: false })
    expect(s.run(review({ basis, check })).status).toBe('revise')
    poll('pending')
    const complete = s.inspect().receipts
    expect(complete.find(row => row.id === basis.id)).toMatchObject({ usable: true })
    expect(complete.some(row => 'launchKey' in row)).toBe(false)
    expect(s.run(review({ basis, check })).status).toBe('reviewed')
  }
})

test('a late TaskOutput cannot revive an old execution or retire a newer verified run', () => {
  const s = session()
  s.run(plan)
  const check = s.tool('Read', { file_path: '/sensor' }, 'Independent instrument record')
  const script = s.readScript('/analysis/count.py', 'print(count())')
  const launch = (task_id: string) => s.record('Bash',
    { command: 'python3 /analysis/count.py', run_in_background: true }, 'Started', false, { backgroundTaskId: task_id })
  function poll(task_id: string, output: string, exitCode = 0) {
    s.record('TaskOutput', { task_id }, '<output>\n' + output + '\n</output>', false,
      { retrieval_status: 'success', task: { task_id, task_type: 'local_bash', status: 'completed', output, exitCode } })
    return { id: s.last(), quote: output }
  }
  launch('first')
  const basis = poll('first', 'Count is 12')
  expect(s.run(review({ basis, check })).status).toBe('reviewed')
  launch('second')
  expect(s.run(review({ basis, check })).status).toBe('revise')
  poll('second', 'Stopped early', 2)
  const stale = poll('first', 'Count is 12')
  expect(s.inspect().receipts[0]).toMatchObject({ usable: false })
  expect(s.run(review({ basis: stale, check })).status).toBe('revise')
  launch('fresh')
  const fresh = poll('fresh', 'Count is 15')
  poll('second', 'Stopped early', 2)
  expect(s.inspect().receipts.find(row => row.id === fresh.id)).toMatchObject({ usable: true, programRead: script })
  expect(s.run(review({ basis: fresh, check })).status).toBe('reviewed')
  s.readScript('/analysis/count.py', 'print(count())')
  const repeated = poll('first', 'Count is 12')
  expect(s.inspect().receipts[0]).toMatchObject({ usable: false })
  expect(s.run(review({ basis: repeated, verdict: 'inconclusive', limitation: 'Only a previous output.' })))
    .toMatchObject({ status: 'revise', issues: [{ code: 'source' }] })
})

test('execution cannot be replaced by a script, a stale result, a failed job, a second read or an identical rerun', () => {
  const s = session()
  const before = s.calculate('old run before planning', 'old')
  s.run(plan)
  const check = s.tool('Read', { file_path: 'independent' }, 'Independent instrument record')
  for (const basis of [before, check,
    s.tool('Bash', { command: 'test' }, 'job failed', true),
    s.tool('Read', { file_path: 'article' }, 'A different measurement'),
    s.tool('WebSearch', {}, 'A plausible abstract'),
    s.tool('Write', { file_path: 'file' }, 'Code saved to file')]) {
    expect(s.run(review({ basis, check }))).toMatchObject({ status: 'revise' })
  }
  const basis = s.calculate('paired error was 2.3')
  for (const other of [s.command('python3 /analysis/estimate.py', 'different output'),
    s.calculate(basis.quote, 'different')]) {
    expect(s.run(review({ basis, check: other }))).toMatchObject({ status: 'revise' })
  }
  const out = s.run(review({ basis, check }))
  expect(out).toMatchObject({ status: 'reviewed', blocked: 0 })
  expect(JSON.stringify(out)).not.toContain(check.quote)
  expect(s.run(review({ basis, check, verdict: 'supported' }))).toMatchObject({ status: 'revise' })
  expect(s.run(review({ basis, check, verdict: 'supported', change: 'Reinterpreted' }))).toMatchObject({ status: 'revise' })
  const repeat = s.calculate('Recomputed on common mask', 'corrected')
  expect(s.run(review({ basis: repeat, check, verdict: 'supported', change: 'Rebuilt mask' }))).toMatchObject({ status: 'reviewed' })
})

test('a broken review structure restores the exact planned IDs without carrying stale claims or unplanned names', () => {
  const s = session()
  s.run({ ...plan, objectives: [...plan.objectives, { ...plan.objectives[0], id: 'b' }] })
  const a = { id: 'a', verdict: 'blocked', claim: 'private result', limitation: 'Need observations' }
  const invalid = s.run({ action: 'review', assessments: [a, a, { ...a, id: 'private_id' }] })
  expect(invalid).toMatchObject({ status: 'revise', issues: [{ code: 'objective' }],
    restart: { reason: 'objectives', required: ['a', 'b'], missing: ['b'], duplicate: ['a'], unexpected: 1 } })
  expect(JSON.stringify(invalid)).not.toContain('private')
  expect(invalid).not.toHaveProperty('repair')
  const stale = s.run({ action: 'review', resume: 'b'.repeat(24), assessments: [a] })
  expect(stale).toMatchObject({ status: 'revise', restart: { reason: 'resume', required: ['a', 'b'] } })
  expect(stale).not.toHaveProperty('repair')
  expect(stale).not.toHaveProperty('assessments')
  expect(s.run({ action: 'review', assessments: [a, { ...a, id: 'b' }] }))
    .toMatchObject({ status: 'partial', blocked: 2 })
})

test('all objectives remain accounted for and a blocked or inconclusive study stays explicitly partial', () => {
  const s = session()
  s.run({ ...plan, objectives: [...plan.objectives, { ...plan.objectives[0], id: 'b' }] })
  const a = { id: 'a', verdict: 'blocked', claim: 'No data', limitation: 'Need independent coverage' }
  const b = { id: 'b', verdict: 'inconclusive', claim: 'Signal unresolved', limitation: 'Wide intervals' }
  for (const assessments of [[a], [a, a], [a, { ...b, id: 'c' }], [a, { ...b, limitation: undefined }]]) {
    expect(s.run({ action: 'review', assessments })).toMatchObject({ status: 'revise' })
  }
  expect(s.run({ action: 'review', assessments: [a, b] })).toMatchObject({ status: 'partial', blocked: 1 })
})

test('a failed alignment forces correction before scoring and a dependent calculation cannot cross-check itself', () => {
  const s = session()
  s.run({ ...plan, objectives: [{ ...plan.objectives[0], matchFields: true }] })
  const source = s.tool('mcp__docs__get', { name: 'input.csv' }, data('input.csv')).id
  const analyze = { action: 'analyze', source, objective: 'a',
    columns: { reference: 'ref', estimate: 'model', baseline: 'baseline' } }
  expect(s.run(analyze)).toMatchObject({ status: 'revise' })
  expect(s.run(compare({ unit: 'K' }))).toMatchObject({ status: 'incompatible' })
  expect(s.run(analyze)).toMatchObject({ status: 'revise' })
  expect(s.run(compare())).toMatchObject({ status: 'compatible' })
  const out = s.run(analyze)
  expect(out).toMatchObject({ status: 'computed', statistics: { valid: 2, mseSkill: -1.5 } })
  expect(out.statistics).not.toHaveProperty('pairReview')
  expect(out.statistics).toMatchObject({ baselineReview: { scope: 'raw', verified: true, independent: false,
    pairedRows: 2, worsened: 2, leaveOneOut: { negative: 1, undefinedCount: 1, firstChangedRow: 2 } } })
  const basis = { id: s.last(), quote: '"mseSkill":-1.5' }
  expect(s.run(review({ basis, check: { id: source, quote: 'ref,model,baseline' } }))).toMatchObject({ status: 'revise' })
  const check = s.tool('Read', { file_path: 'holdout' }, 'Another sample gave a negative skill score')
  expect(s.run(review({ basis, check }))).toMatchObject({ status: 'reviewed' })
  s.run(compare({ unit: 'Pa' }))
  expect(s.run(review({ basis, check }))).toMatchObject({ status: 'revise' })
})

test('a timestamped inventory distinguishes the documented measurement window, observed labels, missing rows and gaps', () => {
  const s = session()
  s.run(plan)
  const csv = 'stamp,flux\n2021-01-01 03:00,2\n2021-01-01 05:00,NA\n2021-01-01 09:00,7'
  const source = s.tool('mcp__docs__get', { name: 'site' }, data('site', csv)).id
  const zone = 'The stamp column uses UTC.'
  const window = 'The flux observation covers the following 60 minutes.'
  const details = s.tool('mcp__docs__get', { name: 'guide' }, data('guide', zone + '\n' + window)).id
  const series = { value: 'flux', time: 'stamp', zone: 'Z', stepMinutes: 120, stamp: 'start', durationMinutes: 60, threshold: { op: 'gt', value: 5 } }
  const input = { action: 'series', objective: 'a', source, series,
    zoneProof: { id: details, quote: zone }, windowProof: { id: details, quote: window } }
  const result = s.run(input)
  expect(result).toMatchObject({ status: 'computed', statistics: {
    rows: 3, valid: 2, missing: 1, gaps: 1, missingSteps: 1, max: { value: 7 },
    threshold: { matches: 1, first: { row: 3, start: '2021-01-01T09:00:00.000Z', end: '2021-01-01T10:00:00.000Z' } },
  } })
  expect(JSON.stringify(result)).not.toContain('The flux observation')
  const basis = { id: result.id, metric: 'threshold.matches' }
  const limited = { verdict: 'inconclusive', limitation: 'Only one observation site.', basis }
  expect(s.run(review(limited))).toMatchObject({ status: 'partial', assessments: [{ links: [{ value: 1 }] }] })
  for (const metric of ['stepMinutes', 'durationMinutes', 'threshold.value']) {
    expect(s.run(review({ ...limited, basis: { id: result.id, metric } }))).toMatchObject({ status: 'revise', issues: [{ code: 'quote' }] })
  }
  const circular = s.run(review({ basis, check: input.windowProof }))
  expect(circular).toMatchObject({ status: 'revise', issues: [{ code: 'dependent' }, { code: 'reversal' }] })
  const independent = s.calculate('A separate sensor recorded no matches.', 'new_sensor')
  expect(s.run(review({ basis, check: independent, change: 'Checked another sensor with complete coverage.' })))
    .toMatchObject({ status: 'reviewed' })
  const corrected = s.run({ ...input, series: { ...series, stamp: 'instant', durationMinutes: undefined }, windowProof: undefined })
  expect(corrected).toMatchObject({ status: 'computed' })
  expect(s.run(review(limited))).toMatchObject({ status: 'revise', issues: [{ code: 'objective' }] })
})

test('time series cannot guess time zones, turn arbitrary rows into documentation or replace a paired measurement', () => {
  const s = session()
  s.run(plan)
  const read = (name: string, text: string) => s.tool('mcp__docs__get', { name }, data(name, text)).id
  const csv = 'clock,total\n2021-02-01 00:00,4\n2021-02-01 01:00,6'
  const source = read('sensor', csv)
  const zone = 'clock labels are in UTC.'
  const window = 'total is an amount over the previous hour.'
  const guide = read('guide', zone + '\n' + window)
  const series = { time: 'clock', value: 'total', zone: 'Z', stepMinutes: 60, stamp: 'end', durationMinutes: 60 }
  const input = { action: 'series', objective: 'a', series, source,
    zoneProof: { id: guide, quote: zone }, windowProof: { id: guide, quote: window } }
  for (const bad of [
    { zoneProof: undefined }, { windowProof: undefined }, { zoneProof: input.windowProof }, { windowProof: input.zoneProof },
    { zoneProof: { id: source, quote: 'clock,total' } }, { windowProof: { id: source, quote: 'clock,total' } },
    { series: { ...series, zone: '+03:00' } }, { series: { ...series, stamp: 'start' } },
    { zoneProof: { id: guide, quote: 'clock labels are in UTC+3.' } },
    { zoneProof: s.tool('Bash', { command: 'echo' }, zone) },
  ]) {
    const result = s.run({ ...input, ...bad })
    expect(result).toMatchObject({ status: 'revise' })
    expect(result).not.toHaveProperty('id')
  }
  expect(s.run(input)).toMatchObject({ status: 'computed' })
  s.run(compare())
  expect(s.run(input)).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  const fields = session()
  fields.run({ ...plan, objectives: [{ ...plan.objectives[0], matchFields: true }] })
  expect(fields.run(input)).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
})

test('explicit-offset single-field records stay traceable to the original rows and cannot claim a finer event time', () => {
  const s = session()
  s.run(plan)
  const csv = 'value,label\n8,2022-01-01T09:00+08:00\n4,2022-01-01T12:00+08:00'
  const source = s.tool('mcp__docs__get', { name: 'sensors' }, data('sensors', csv)).id
  const series = { time: 'label', value: 'value', stepMinutes: 180, stamp: 'instant' }
  const result = s.run({ action: 'series', objective: 'a', series, source })
  expect(result).toMatchObject({ status: 'computed', statistics: {
    min: { first: { row: 2, utc: '2022-01-01T04:00:00.000Z' } }, max: { first: { row: 1 } },
  } })
  expect(result.next).toMatch(/observed/i)
  const basis = { id: result.id, metric: 'min.value' }
  const check = { id: source, quote: '4,2022-01-01T12:00+08:00' }
  expect(s.run(review({ basis, check }))).toMatchObject({ status: 'revise', issues: [{ code: 'dependent' }] })
  const prior = s.rows.find(row => JSON.stringify(row).includes('"status":"computed"')) as { toolUseResult: { statistics: { min: { value: number } } } }
  prior.toolUseResult.statistics.min.value = 3
  expect(s.run(review({ basis, verdict: 'inconclusive', limitation: 'Verify the source.' }))).toMatchObject({ status: 'revise' })
})

test('a cited point binds its source column, UTC instant, value and row in the reconstructed calculation', () => {
  const s = session()
  s.run(plan)
  const csv = 'time,primary,alternate,quality\n2017-05-01T00:00Z,4,5,G\n2017-05-01T00:15Z,,3,G\n2017-05-01T00:30Z,5,6,X\n2017-05-01T01:00Z,7,7,G'
  const source = s.tool('mcp__docs__get', { name: 'records' }, data('records', csv)).id
  const at = ['00:00', '00:15', '00:30', '00:45', '01:00'].map(t => '2017-05-01T' + t + 'Z')
  const query = (value: string, times = at, allow = ['G']) => s.run({ action: 'series', objective: 'a', source,
    series: { time: 'time', value, stepMinutes: 15, stamp: 'instant', at: times, quality: { column: 'quality', allow } } })
  const first = query('primary'), other = query('alternate')
  const cite = { id: first.id, observation: { column: 'primary', utc: '2017-05-01T02:00+02:00', value: 4 } }
  const testPoint = (basis: object) => s.run(review({ basis, claim: 'A reading was located.',
    verdict: 'inconclusive', limitation: 'Only one sample.' }))
  expect(testPoint(cite)).toMatchObject({ status: 'partial', assessments: [{ links: [
    { id: first.id, metric: 'points.p0.value', row: 1, utc: '2017-05-01T00:00:00.000Z', value: 4 },
  ] }] })
  for (const observation of [
    { ...cite.observation, value: 5 },
    { column: 'alternate', utc: at[4], value: 7 },
    { column: 'Primary', utc: at[0], value: 4 },
    ...at.slice(1).map(utc => ({ ...cite.observation, utc })),
    { ...cite.observation, utc: at[2], value: 5 },
    { ...cite.observation, utc: '2017-05-01T00:00-00:00' },
  ]) {
    const result = testPoint({ id: first.id, observation })
    expect(result).toMatchObject({ status: 'revise', issues: [{ code: 'quote', link: 'basis' }] })
    expect(JSON.stringify(result)).not.toMatch(/primary|alternate|points\.p\d+\.(?:value|row)/)
  }
  for (const change of [
    { ...cite, id: source }, { ...cite, id: other.id }, { ...cite, metric: 'min.value' },
    { ...cite, quote: 'source text' }, { id: first.id, metric: 'points.p0.value' },
    { id: first.id, quote: '"value":7' },
  ]) expect(testPoint(change)).toMatchObject({ status: 'revise' })
  const check = { id: other.id, observation: { column: 'alternate', utc: at[0], value: 5 } }
  expect(testPoint(check)).toMatchObject({ status: 'partial' })
  expect(s.run(review({ basis: cite, check }))).toMatchObject({
    status: 'revise', issues: [{ code: 'dependent' }, { code: 'reversal' }],
  })
  const copied = { ...cite, observation: { ...cite.observation, utc: '2017-05-01T00:00:00.000Z' } }
  expect(testPoint(copied)).toMatchObject({ status: 'partial' })
  query('primary', [at[4]!])
  expect(testPoint(cite)).toMatchObject({ status: 'partial' })
  query('primary', at, ['G', 'X'])
  expect(testPoint(cite)).toMatchObject({ status: 'revise' })
  expect(testPoint(check)).toMatchObject({ status: 'partial' })
})

test('only observed differences are reviewable and another interval cannot supply an absent endpoint', () => {
  const s = session()
  s.run(plan)
  const csv = 'speed,time,flag\n9,2023-01-01T10:00Z,A\n3,2023-01-01T10:30Z,D\n5,2023-01-01T11:00Z,A'
  const source = s.tool('mcp__docs__get', { name: 'site' }, data('site', csv)).id
  const change = (to: string, allow = ['A']) => s.run({ action: 'series', objective: 'a', source, series: {
    time: 'time', value: 'speed', stepMinutes: 30, stamp: 'instant', quality: { column: 'flag', allow },
    change: { from: '2023-01-01T10:00Z', to },
  } })
  const valid = change('2023-01-01T11:00Z')
  const rejected = change('2023-01-01T10:30Z')
  const absent = change('2023-01-01T11:30Z')
  const assess = (id: unknown) => s.run(review({ claim: 'The end value was lower.', verdict: 'inconclusive',
    limitation: 'No independent data.', basis: { id, metric: 'change.delta' } }))
  expect(assess(absent.id)).toMatchObject({ status: 'revise' })
  expect(assess(rejected.id)).toMatchObject({ status: 'revise' })
  expect(assess(valid.id)).toMatchObject({ status: 'partial', assessments: [{ links: [{ value: -4 }] }] })
  const corrected = change('2023-01-01T10:30Z', ['A', 'D'])
  expect(assess(valid.id)).toMatchObject({ status: 'revise' })
  expect(assess(corrected.id)).toMatchObject({ status: 'partial', assessments: [{ links: [{ value: -6 }] }] })
})

test('timing anchors bind exact field names, offsets, durations and visible values even after replay', () => {
  const s = session()
  s.run(plan)
  const read = (name: string, text: string) => s.tool('mcp__docs__get', { name }, data(name, text)).id
  const source = read('obs', '时标,风速(m/s)\n2024-05-02 01:00,2\n2024-05-02 01:30,3')
  const zone = '时标采用 UTC+08:00。'
  const window = '风速(m/s) 为过去 30 分钟平均值。'
  const ref = read('metadata', zone + '\n' + window)
  const base = { value: '风速(m/s)', time: '时标', stamp: 'end', durationMinutes: 30, stepMinutes: 30, zone: '+08:00' }
  const input = { action: 'series', source, series: base, objective: 'a',
    zoneProof: { id: ref, quote: zone }, windowProof: { id: ref, quote: window } }
  for (const zone of ['Z', '+07:00', '-08:00']) expect(s.run({ ...input, series: { ...base, zone } }).status).toBe('revise')
  for (const durationMinutes of [60, 45]) expect(s.run({ ...input, series: { ...base, durationMinutes } }).status).toBe('revise')
  const mixed = '时标采用 UTC+08:00 或 UTC+09:00。'
  expect(s.run({ ...input, zoneProof: { id: read('mixed', mixed), quote: mixed } }).status).toBe('revise')
  const negated = '风速(m/s) 并非过去 30 分钟均值。'
  expect(s.run({ ...input, windowProof: { id: read('other', negated), quote: negated } }).status).toBe('revise')
  const result = s.run(input)
  expect(result).toMatchObject({ status: 'computed', statistics: { first: {
    start: '2024-05-01T16:30:00.000Z', end: '2024-05-01T17:00:00.000Z',
  } } })
  s.record('ResearchStudy', input, JSON.stringify({ action: 'series', status: 'computed', id: result.id, settings: result.settings }))
  expect(s.inspect().receipts[0]!.id).toBe(result.id)
})

test('repairing one assessment rechecks the entire plan without copying successful findings back into the model request', () => {
  const s = session()
  s.run({ ...plan, purpose: 'design', objectives: [...plan.objectives, { ...plan.objectives[0], id: 'b' }] })
  const basis = s.tool('Read', { file_path: 'method' }, 'Original method description')
  const kept = { id: 'a', verdict: 'inconclusive', claim: 'A private finding', basis, limitation: 'Missing intervention.' }
  const correction = { id: 'b', verdict: 'blocked', claim: 'Missing values', limitation: 'Collect independent observations.' }
  const failed = s.run({ action: 'review', assessments: [kept, { ...correction, limitation: undefined }] })
  expect(failed).toMatchObject({ status: 'revise', repair: { keep: ['a'], replace: ['b'] } })
  expect(JSON.stringify(failed)).not.toContain('private finding')
  const resume = (failed.repair as { id: string }).id
  s.run({ action: 'inspect' })
  const repeated = s.run({ action: 'review', resume, assessments: [{ ...correction, basis: { id: 'a'.repeat(24), quote: 'missing entry' } }] })
  expect(repeated).toMatchObject({ status: 'revise', repair: { keep: ['a'], replace: ['b'] } })
  const latest = (repeated.repair as { id: string }).id
  expect(latest).not.toBe(resume)
  const fixed = s.run({ action: 'review', resume: latest, assessments: [correction] })
  expect(fixed).toMatchObject({ status: 'partial', assessments: [
    { id: 'a', verdict: 'inconclusive', links: [{ id: basis.id }] }, { id: 'b', verdict: 'blocked' },
  ] })
  expect(s.run({ action: 'review', resume: latest, assessments: [correction] })).toMatchObject({ status: 'revise' })
  expect(s.run({ action: 'review', assessments: [correction] })).toMatchObject({ status: 'revise' })
})

function repairSession() {
  const s = session()
  s.run({ ...plan, objectives: [...plan.objectives, { ...plan.objectives[0], id: 'b' }] })
  const kept = { id: 'a', verdict: 'blocked', claim: 'No samples.', limitation: 'Need a sample.' }
  const update = { ...kept, id: 'b' }
  const issue = () => s.run({ action: 'review', assessments: [kept, { ...update, limitation: undefined }] })
  const patch = (result: Record<string, unknown>) => ({
    action: 'review', resume: (result.repair as { id: string }).id, assessments: [update],
  })
  return { ...s, issue, patch }
}

test('a failed review consumes the old repair even when the failed request is not a checkpoint', () => {
  for (const kind of ['error', 'unparseable', 'mismatch', 'missing', 'missing-tail', 'late']) {
    const s = repairSession()
    const old = s.patch(s.issue())
    const late = kind === 'late' && s.rows.pop()
    const result = { action: 'review', status: 'revise' }
    s.record('ResearchStudy', { action: 'review', assessments: [] },
      kind === 'unparseable' ? 'private error' : JSON.stringify(result), kind === 'error' || kind === 'late',
      kind === 'mismatch' ? { ...result, status: 'partial' } : result)
    if (late) s.rows.push(late)
    if (kind.startsWith('missing')) s.rows.pop()
    if (kind !== 'missing-tail') s.inspect()
    const rejected = s.run(old)
    expect(rejected).toMatchObject({ status: 'revise', restart: { reason: 'resume', required: ['a', 'b'] } })
    expect(JSON.stringify(rejected)).not.toMatch(/private error|No samples/)
    const fresh = s.patch(s.issue())
    expect(s.run(fresh).status).toBe('partial')
  }
})

test('an in-flight repair does not revoke itself or conceal a preceding failed review', () => {
  for (const state of ['current', 'failed', 'other']) {
    const s = repairSession()
    const patch = s.patch(s.issue())
    if (state === 'failed') s.record('ResearchStudy', { action: 'review', assessments: [] }, 'invalid', true)
    s.record('ResearchStudy', state === 'other' ? { ...patch, resume: 'e'.repeat(24) } : patch, '')
    s.rows.pop()
    const current = runStudyAction(studyInput.parse(patch), s.rows as Message[])
    expect(current.status).toBe(state === 'current' ? 'partial' : 'revise')
  }
})

test('repair validity follows launch order, historical boundaries and an intact review window', async () => {
  const { fullReview, review: schema } = await import('./review.js')
  const s = repairSession()
  s.record('ResearchStudy', { action: 'review', assessments: [] }, 'failed early', true)
  const delayed = s.rows.pop()
  const patch = s.patch(s.issue())
  s.rows.push(delayed)
  const before = s.rows.length
  expect(s.run(patch).status).toBe('partial')
  s.record('ResearchStudy', { action: 'review', assessments: [] }, 'failed later', true)
  const history = collectStudyReceipts(s.rows as Message[])
  const replay = fullReview(history, schema.parse(patch), before)
  expect(replay?.assessments.map(item => item.id)).toEqual(['a', 'b'])
  const fresh = s.patch(s.issue())
  s.record('Read', { file_path: '/large' }, 'x'.repeat(128 * 1024 + 1))
  expect(s.run(fresh)).toMatchObject({ status: 'revise', restart: { reason: 'resume' } })
})

test('review repair never crosses a prompt, accepts unknown or repeated ids, loses deliveries, or carries an expired comparison', () => {
  const s = session()
  s.run({ ...plan, objectives: [...plan.objectives, { ...plan.objectives[0], id: 'b' }] })
  const source = s.tool('mcp__docs__get', { name: 'input' }, data('input')).id
  const score = s.run({ action: 'analyze', objective: 'a', source, columns: { reference: 'ref', estimate: 'model' } })
  const kept = { id: 'a', verdict: 'inconclusive', claim: 'One sample', basis: { id: score.id, metric: 'mean' }, limitation: 'No independent test.' }
  const b = { id: 'b', verdict: 'blocked', claim: 'No evidence', limitation: 'Obtain a second sample.' }
  const bad = { action: 'review', assessments: [kept, { ...b, limitation: undefined }] }
  const issue = s.run(bad)
  const resume = (issue.repair as { id: string }).id
  const send = (assessments: object[], extra = {}, rows = s.rows) =>
    runStudyAction(studyInput.parse({ action: 'review', resume, assessments, ...extra }), rows as Message[])
  expect(send([b]).status).toBe('partial')
  expect(send([b], { resume: 'a'.repeat(24) }).status).toBe('revise')
  expect(send([b], {}, [{ ...(s.rows[0] as object), uuid: 'other' }, ...s.rows.slice(1)]).status).toBe('revise')
  expect(send([b, b]).status).toBe('revise')
  expect(send([{ ...b, id: 'c' }]).status).toBe('revise')
  expect(send([b], { deliveries: [] }).status).toBe('revise')
  const tampered = structuredClone(s.rows)
  const row = tampered.at(-1) as { toolUseResult: { repair: { id: string } } }
  row.toolUseResult.repair.id = '1'.repeat(24)
  expect(send([b], {}, tampered).status).toBe('revise')
  s.run(compare())
  expect(send([b])).toMatchObject({ status: 'revise', issues: expect.arrayContaining([expect.objectContaining({ code: 'objective', objective: 'a' })]) })
  const unverified = s.run({ ...bad, deliveries: [{ write: '0'.repeat(24), read: '1'.repeat(24) }] })
  expect(unverified).not.toHaveProperty('repair')
})

test('replacing an observed file invalidates retained evidence and scores even during a one-row repair', () => {
  const s = session()
  s.run({ ...plan, objectives: [...plan.objectives, { ...plan.objectives[0], id: 'b' }] })
  const read = (body: string) => s.tool('mcp__docs__get', { name: 'input' }, data('input', body)).id
  const source = read(text)
  const analyze = { action: 'analyze', objective: 'a', source, columns: { reference: 'ref', estimate: 'model' } }
  const score = s.run(analyze)
  const kept = { id: 'a', verdict: 'inconclusive', claim: 'One sample', basis: { id: score.id, metric: 'mean' }, limitation: 'No independent test.' }
  const b = { id: 'b', verdict: 'blocked', claim: 'No evidence', limitation: 'Obtain a second sample.' }
  const issue = s.run({ action: 'review', assessments: [kept, { ...b, limitation: undefined }] })
  const resume = (issue.repair as { id: string }).id
  const send = () => runStudyAction(studyInput.parse({ action: 'review', resume, assessments: [b] }), s.rows as Message[])
  read(text)
  expect(send().status).toBe('partial')
  const current = read(text.replace('3,6', '3,8'))
  expect(send()).toMatchObject({ status: 'revise', issues: [expect.objectContaining({ code: 'source', objective: 'a' })] })
  expect(s.run(analyze)).toMatchObject({ status: 'revise' })
  expect(s.run({ ...analyze, source: current })).toMatchObject({ status: 'computed' })
  read(text)
  expect(send().status).toBe('revise')
  expect(s.run({ action: 'review', assessments: [{ ...kept, basis: { id: source, quote: 'ref,model,baseline' } }, b] }))
    .toMatchObject({ status: 'revise' })
})

test('a raw pair recheck is part of its own calculation, never an independent result', () => {
  const s = session()
  s.run(plan)
  const body = 'k,x,y\nA,0,2\nB,NA,6\nC,1,5\nD,8,7\nE,3,-999\nF,4,2\nG,5,2'
  const source = s.tool('mcp__docs__get', { name: 'input' }, data('input', body)).id
  const input = { action: 'analyze', objective: 'a', source,
    columns: { reference: 'x', estimate: 'y', keys: ['k'], missing: [-999] } }
  const out = s.run(input)
  // Bun 1.4 can replace the matched value with its asymmetric matcher.
  // Keep the original tool result intact for the receipt replay below.
  expect(structuredClone(out)).toMatchObject({ status: 'computed', statistics: { pairReview: {
    verified: true, scope: 'raw', independent: false, pairedRows: 5, excludedRows: 2, signRobustness: 'sensitive',
    firstHalf: { count: 2, bias: 3, mae: 3 }, secondHalf: { count: 3, bias: -2, mae: 2 },
    tolerance: expect.stringContaining(String(16 * Number.EPSILON)),
  } } })
  expect(JSON.stringify(out)).not.toContain('A,0,2')
  expect(s.inspect().receipts.filter(row => row.id !== source)).toEqual([expect.objectContaining({ id: out.id })])
  const basis = { id: out.id, metric: 'pairReview.firstHalf.bias' }
  const check = { id: out.id, metric: 'pairReview.secondHalf.bias' }
  expect(s.run(review({ basis, check }))).toMatchObject({ status: 'revise', issues: [{ code: 'dependent' }] })
  const open = { verdict: 'inconclusive', limitation: 'Only one sample is available.' }
  expect(s.run(review({ ...open, basis }))).toMatchObject({ status: 'partial', assessments: [{
    links: [{ ...basis, value: 3 }],
  }] })
  for (const metric of ['pairReview.verified', 'pairReview.scope', 'pairReview.tolerance', 'pairReview.independent',
    'pairReview.signRobustness', 'pairReview.firstHalf.rmse', 'paired.firstHalf.bias']) {
    const invalid = s.run(review({ ...open, basis: { id: out.id, metric } }))
    expect(invalid).toMatchObject({ status: 'revise', issues: [{ code: 'quote' }],
      repairs: [{ calculations: [{ id: out.id, metrics: expect.arrayContaining(['pairReview.secondHalf.bias']) }] }] })
    expect(JSON.stringify(invalid.repairs)).not.toContain(metric)
  }
  s.run({ ...compare(), source })
  const stale = s.run(review({ ...open, basis }))
  expect(stale).toMatchObject({ status: 'revise', issues: [{ code: 'objective' }],
    repairs: [{ objective: 'a', calculations: [] }] })
})

test('disagreement from nested cancellation fails closed without issuing a calculation', () => {
  const s = session()
  s.run(plan)
  // The compensated estimate and bias sums can lose the tiny term when
  // adding 1 to the correction, then cancelling the two larger scales.
  const body = 'x,y\n0,1e100\n0,1e-200\n0,1\n0,-1e100\n0,-1'
  const source = s.tool('mcp__docs__get', { name: 'raw' }, data('raw', body)).id
  const out = s.run({ action: 'analyze', objective: 'a', source, columns: { reference: 'x', estimate: 'y' } })
  expect(out).toMatchObject({ status: 'revise', issues: [{ code: 'table', advice: expect.stringContaining('bias') }] })
  expect(out).not.toHaveProperty('id')
  expect(out).not.toHaveProperty('statistics')
  expect(JSON.stringify(out)).not.toContain('1e100')
  expect(s.inspect().receipts).toEqual([expect.objectContaining({ id: source })])
})

test('history replay rejects a modified nested recheck even when the main statistics match', () => {
  const s = session()
  s.run(plan)
  const body = 'x,y\n1,2\n2,3\n3,4\n4,5'
  const source = s.tool('mcp__docs__get', { name: 'sample' }, data('sample', body)).id
  const input = { action: 'analyze', objective: 'a', source, columns: { reference: 'x', estimate: 'y' } }
  const forged = runStudyAction(studyInput.parse(input), s.rows as Message[])
  const stats = forged.statistics as { pairReview: { firstHalf: { bias: number } } }
  stats.pairReview.firstHalf.bias = 99
  s.record('ResearchStudy', input, JSON.stringify(forged), false, forged)
  const result = s.run(review({ basis: { id: forged.id, metric: 'pairReview.firstHalf.bias' },
    verdict: 'inconclusive', limitation: 'Need other evidence.' }))
  expect(result).toMatchObject({ status: 'revise', issues: [{ code: 'source' }], repairs: [{ calculations: [] }] })
})

test('nested pair metrics respect the repair budget across a full plan', () => {
  const s = session()
  const objectives = Array.from({ length: 8 }, (_, index) => ({ ...plan.objectives[0], id: 'target' + index }))
  s.run({ ...plan, objectives })
  const body = ['date,x,y', ...Array.from({ length: 12 }, (_, i) =>
    '2000-' + String(i + 1).padStart(2, '0') + ',' + i + ',' + (i + 1))].join('\n')
  const source = s.tool('mcp__docs__get', { name: 'sample' }, data('sample', body)).id
  const assessments = objectives.map(({ id }) => {
    const score = s.run({ action: 'analyze', objective: id, source, columns: { reference: 'x', estimate: 'y' },
      time: { column: 'date', cadence: 'month', aggregate: 'year', reduction: 'mean' } })
    return { id, claim: 'Unclear', verdict: 'inconclusive', limitation: 'One cycle.',
      basis: { id: score.id, metric: 'aggregate.pairReview.secondHalf.bias' } }
  })
  const result = s.run({ action: 'review', assessments })
  expect(result).toMatchObject({ status: 'revise', repairs: assessments.map(({ id, basis }) =>
    ({ objective: id, calculations: [{ id: basis.id }] })) })
  expect(JSON.stringify(result).length).toBeLessThan(ResearchStudyTool.maxResultSizeChars)
})

test('review finds current verified native files without asking for delivery ids or counting duplicate reads', () => {
  const s = session()
  const read = (filePath: string, content: string) => s.record('Read', { file_path: filePath }, '1\t' + content,
    false, { type: 'text', file: { filePath, startLine: 1, numLines: 1, totalLines: 1, content } })
  const save = (path: string, content: string) => s.record('Write', { file_path: path, content }, 'Created a file')
  const result = (count: number) => {
    const response = s.run(review({ verdict: 'blocked', limitation: 'Missing a held-out sample.' }))
    expect(response).toMatchObject({ status: 'partial', blocked: 1, readBack: count })
    expect(JSON.stringify(response)).not.toContain('secret')
  }
  save('older', 'secret before plan')
  read('older', 'secret before plan')
  s.run({ ...plan, deliverable: 'document' })
  save('secret', 'first version')
  result(0)
  read('secret', 'first version')
  read('secret', 'first version')
  result(1)
  save('another', 'second version')
  read('another', 'second version')
  result(2)
  read('secret', 'external change')
  result(1)
  save('another', 'corrected version')
  result(0)
  read('another', 'corrected version')
  result(1)
})

test('a same-path replacement or missing write content cannot verify a native delivery', () => {
  for (const supplied of [{ content: 'original file' }, {}]) {
    const s = session()
    s.run({ ...plan, deliverable: 'document' })
    const write = s.tool('Write', { file_path: 'report', ...supplied }, 'Created a file').id
    const body = 'private replacement'
    s.record('Read', { file_path: 'report' }, '1\t' + body, false, { type: 'text',
      file: { filePath: 'report', startLine: 1, numLines: 1, totalLines: 1, content: body } })
    const read = s.last()
    const result = s.run({ ...review({ verdict: 'blocked', limitation: 'Another season is required' }),
      deliveries: [{ write, read }] })
    expect(result).toMatchObject({ status: 'revise', issues: [{ code: 'delivery' }] })
    expect(JSON.stringify(result)).not.toMatch(/private replacement|original file/)
  }
})

test('only a later matching read can check a written deliverable, and later edits invalidate it', () => {
  const s = session()
  s.run(plan)
  const basis = s.calculate('Model error = 1')
  const check = s.tool('Read', { file_path: 'second' }, 'Independent test')
  const write = s.tool('Write', { file_path: 'report', content: 'Validation report' }, 'Created a file').id
  const input = (read: string) => ({ ...review({ basis, check }), deliveries: [{ write, read }] })
  expect(s.run(input(check.id))).toMatchObject({ status: 'revise' })
  s.record('Read', { file_path: 'report' }, '1\tValidation report', false, { type: 'text',
    file: { filePath: 'report', startLine: 1, numLines: 1, totalLines: 1, content: 'Validation report' } })
  const read = s.last()
  expect(s.run(input(read))).toMatchObject({ status: 'reviewed', readBack: 1 })
  s.record('Edit', { file_path: 'report' }, 'Permission denied', true)
  expect(s.run(input(read))).toMatchObject({ status: 'reviewed', readBack: 1 })
  s.record('Edit', { file_path: 'report' }, 'New content')
  expect(s.run(input(read))).toMatchObject({ status: 'revise' })
})

test('one correction identifies both an invalid metric and the wrong or superseded calculation', () => {
  const s = session()
  s.run({ ...plan, objectives: [...plan.objectives, { ...plan.objectives[0], id: 'b' }] })
  const source = s.tool('mcp__docs__get', { name: 'input.csv' }, data('input.csv')).id
  const analyze = { action: 'analyze', source, objective: 'a', columns: { reference: 'ref', estimate: 'model' } }
  const first = s.run(analyze)
  const second = s.run({ ...analyze, objective: 'b' })
  const open = { verdict: 'inconclusive', claim: 'Unclear', limitation: 'Missing independent check.' }
  const reviewBoth = (basis?: object) => s.run({ action: 'review', assessments: [
    { ...open, id: 'a', basis: { id: first.id, metric: 'paired.mae' } },
    { ...open, id: 'b', ...(basis ? { basis } : { verdict: 'blocked' }) },
  ] })
  const invalid = { id: first.id, metric: 'private.invalid' }
  const mixed = reviewBoth(invalid)
  expect(mixed).toMatchObject({ status: 'revise', issues: expect.arrayContaining([
    expect.objectContaining({ code: 'quote', objective: 'b', link: 'basis' }),
    expect.objectContaining({ code: 'objective', objective: 'b', link: 'basis', advice: expect.stringContaining('another objective') }),
  ]) })
  expect(JSON.stringify(mixed)).not.toContain(invalid.metric)
  expect(JSON.stringify(mixed)).not.toContain('ref,model')
  expect(mixed.repairs).toMatchObject([{ objective: 'b', calculations: [
    { id: second.id, metrics: expect.arrayContaining(['paired.rmse', 'ordering.discordant']) },
  ] }])
  expect(JSON.stringify(mixed.repairs)).not.toContain(String(first.id))
  expect(JSON.stringify(mixed.repairs)).not.toContain('baseline.mae')
  expect(reviewBoth({ id: second.id, metric: 'paired.rmse' })).toMatchObject({ status: 'partial' })

  s.run({ ...compare(), objective: 'b', source })
  const stale = reviewBoth({ ...invalid, id: second.id })
  expect(stale).toMatchObject({ status: 'revise', issues: expect.arrayContaining([
    expect.objectContaining({ code: 'quote' }),
    expect.objectContaining({ code: 'objective', advice: expect.stringContaining('superseded') }),
  ]), repairs: [{ objective: 'b', calculations: [] }] })
  expect(reviewBoth({ id: second.id, metric: 'paired.rmse' })).toMatchObject({ status: 'revise' })
  expect(reviewBoth()).toMatchObject({ status: 'partial', blocked: 1 })
})

test('calculation repairs list only finite paths for the actual temporal scale', () => {
  const s = session()
  s.run(plan)
  const rows = Array.from({ length: 12 }, (_, i) => '2001-' + String(i + 1).padStart(2, '0') + ',10,' + i)
  const body = 't,observation,estimate\n' + rows.join('\n')
  const source = s.tool('mcp__docs__get', { name: 'test.csv' }, data('test.csv', body)).id
  const score = s.run({ action: 'analyze', source, objective: 'a', columns: { reference: 'observation', estimate: 'estimate', keys: ['t'] },
    time: { column: 't', cadence: 'month', aggregate: 'year', reduction: 'mean' } })
  expect(score).toMatchObject({ status: 'computed', statistics: {
    pairReview: { pairedRows: 12, firstHalf: { count: 6 } }, aggregate: { valid: 1 },
  } })
  expect(score.statistics).not.toHaveProperty('aggregate.pairReview')
  const bad = s.run(review({ verdict: 'inconclusive', limitation: 'One cycle only.',
    basis: { id: score.id, metric: 'aggregate.diagnostics.estimate.pearson' } }))
  expect(bad).toMatchObject({ status: 'revise', repairs: [{ objective: 'a', calculations: [
    { id: score.id, metrics: expect.arrayContaining(['paired.mae', 'aggregate.paired.mae', 'aggregate.ordering.discordant', 'pairReview.firstHalf.count']) },
  ] }] })
  expect(JSON.stringify(bad.repairs)).not.toContain('pearson')
  expect(JSON.stringify(bad.repairs)).not.toContain('uniqueKeys')
  expect(JSON.stringify(bad.repairs)).not.toContain('aggregate.pairReview')
})

test('calculated evidence is scoped to one objective and a repeated calculation cannot reverse a verdict', () => {
  const s = session()
  s.run({ ...plan, objectives: [...plan.objectives, { ...plan.objectives[0], id: 'b' }] })
  const source = s.tool('mcp__docs__get', { name: 'input.csv' }, data('input.csv')).id
  const analyze = { action: 'analyze', source, objective: 'a', columns: { reference: 'ref', estimate: 'model' } }
  const first = s.run(analyze)
  const check = s.tool('Read', { file_path: 'holdout' }, 'Another sample gave a negative skill score')
  const a = { id: 'a', claim: 'Baseline was stronger.', verdict: 'supported', basis: { id: first.id, quote: '"mae":2' }, check }
  const b = { id: 'b', claim: 'Cannot tell', verdict: 'blocked', limitation: 'No independent replication.' }
  const both = (x: object, y: object) => s.run({ action: 'review', assessments: [x, y] })
  expect(both(a, { ...a, id: 'b' })).toMatchObject({ status: 'revise' })
  expect(both(a, b)).toMatchObject({ status: 'partial' })
  s.run(analyze)
  expect(both({ ...a, verdict: 'refuted', change: 'New run' }, b)).toMatchObject({ status: 'revise' })
})

test('distinct files for one paper, including a changed version label, cannot act as independent studies', () => {
  const s = session()
  s.run({ ...plan, purpose: 'literature' })
  function article(path: string, title: string, doi: string, quote: string) {
    const body = [title, 'Q. Researcher', '2020', doi, 'Abstract', 'A summary only', 'Introduction', quote].join('\n')
    const id = s.tool('mcp__library__text', { name: path }, data(path, body)).id
    return { id, quote, paper: { title, doi } }
  }
  const basis = article('study', 'Uncertainty in observations', '10.1234/example', 'Changes are consistent with noise.')
  const repeat = article('other', 'Updated uncertainty in observations', '10.1234/EXAMPLE', 'Updated estimates are smaller.')
  const copy = article('copy', basis.paper.title, '10.1234/copy', 'Other notes for the same study.')
  const check = article('external', 'Assessing sensitivity', '10.1234/independent', 'Measurements have analytic errors.')
  for (const item of [repeat, copy, { ...check, paper: undefined }, { ...check, quote: 'A summary only' }]) {
    expect(s.run(review({ basis, check: item }))).toMatchObject({ status: 'revise' })
  }
  const reviewed = s.run(review({ basis, check }))
  expect(reviewed).toMatchObject({ status: 'reviewed',
    assessments: [{ links: [{ id: basis.id, line: 8, endLine: 8 }, { id: check.id, line: 8, endLine: 8 }] }],
  })
  expect(reviewed.next).toContain('receipt lines')
  for (const claim of ['See 10.0123/forged', '《Imaginary research》', 'Falsetto et al. (1999)']) {
    expect(s.run(review({ basis, check, claim }))).toMatchObject({ status: 'revise' })
  }
})

test('no accidental verification of observed number prefixes or slices of generated output', () => {
  const s = session()
  s.run(plan)
  const basis = s.calculate('Measured bias: -12.3456')
  const check = s.tool('Read', { file_path: 'second' }, 'Independent test')
  for (const quote of ['Measured bias: -1', 'Measured bias: -12', '12.3456']) {
    expect(s.run(review({ basis: { ...basis, quote }, check }))).toMatchObject({ status: 'revise' })
  }
  const write = s.tool('Write', { file_path: 'rest' }, 'Created a file').id
  const read = s.tool('Read', { file_path: 'rest', offset: 3 }, '3\tFooter').id
  expect(s.run({ ...review({ basis, check }), deliveries: [{ write, read }] })).toMatchObject({ status: 'revise' })
})

test('metric references recover full precision and reject nulls, invalid paths and text masquerading as measurements', () => {
  const s = session()
  s.run(plan)
  const body = ['month,x,y', ...Array.from({ length: 12 }, (_, i) =>
    '2020-' + String(i + 1).padStart(2, '0') + ',1,' + (i + 1))].join('\n')
  const source = s.tool('mcp__docs__get', { name: 'series.csv' }, data('series.csv', body)).id
  const hash = createHash('sha256').update(body).digest('hex').slice(0, 12)
  expect(s.inspect()).toMatchObject({ receipts: [{ id: source, sourceHash: hash }] })
  const analysis = { action: 'analyze', objective: 'a', source, columns: { reference: 'x', estimate: 'y' },
    time: { column: 'month', cadence: 'month', aggregate: 'year', reduction: 'mean' } }
  const score = s.run(analysis)
  expect(score).toMatchObject({ status: 'computed', sourceHash: hash, statistics: {
    valid: 12, aggregate: { valid: 1, paired: { mae: 5.5 } },
  } })
  const basis = { id: score.id, metric: 'aggregate.paired.mae' }
  const check = s.tool('Read', { file_path: 'new' }, 'An additional verification source')
  expect(s.run(review({ basis, check }))).toMatchObject({ status: 'reviewed', assessments: [{
    links: [{ metric: 'aggregate.paired.mae', value: 5.5 }, { id: check.id }],
  }] })
  for (const metric of ['column', 'aggregate.diagnostics.estimate.pearson', 'new.value', 'constructor', 'valueOf']) {
    expect(s.run(review({ basis: { ...basis, metric }, check }))).toMatchObject({ status: 'revise' })
  }
  expect(s.run(review({ basis: { id: source, metric: 'valid' }, check }))).toMatchObject({ status: 'revise' })
  expect(s.run({ ...analysis, columns: { reference: 'x', estimate: 'x' } })).toMatchObject({ issues: [{ code: 'table' }] })
})

test('multiple objectives can explicitly share alignment for exactly one original table', () => {
  const s = session()
  const objectives = ['a', 'b', 'c'].map(id => ({ ...plan.objectives[0], id, matchFields: true }))
  s.run({ ...plan, objectives })
  const source = s.tool('mcp__docs__get', { name: 'observations' }, data('observations')).id
  const other = s.tool('mcp__docs__get', { name: 'remote' }, data('remote', text + '\n')).id
  const score = { action: 'analyze', objective: 'b', source, columns: { reference: 'ref', estimate: 'model' } }
  for (const input of [{ alsoFor: ['b'] }, { source, alsoFor: ['missing'] }, { source, alsoFor: ['a'] }]) {
    expect(s.run({ ...compare(), ...input })).toMatchObject({ status: 'revise' })
  }
  expect(s.run({ ...compare(), source, alsoFor: ['b'] })).toMatchObject({ status: 'compatible', objectives: ['a', 'b'] })
  expect(s.run(score)).toMatchObject({ status: 'computed' })
  expect(s.run({ ...score, source: other })).toMatchObject({ status: 'revise', issues: [{ code: 'source' }] })
  expect(s.run({ ...score, objective: 'c' })).toMatchObject({ status: 'revise', issues: [{ code: 'alignment', objective: 'c' }] })
  expect(s.run({ action: 'inspect' })).toMatchObject({ pendingComparisons: ['c'] })
})

test('independently aligned tables support one objective without stale scores or a false reversal', () => {
  const s = session()
  s.run({ ...plan, objectives: [{ ...plan.objectives[0], matchFields: true }] })
  const original = s.tool('mcp__docs__get', { name: 'one' }, data('one')).id
  const separate = s.tool('mcp__docs__get', { name: 'two' }, data('two', text.replace('1,2,1', '7,9,6').replace('3,6,1', '2,8,9'))).id
  const score = (source: string, right = {}) => s.run({
    action: 'analyze', objective: 'a', source, comparison: compare(right).comparison,
    columns: { reference: 'ref', estimate: 'model' },
  })
  const first = score(original), second = score(separate)
  const proof = { basis: { id: first.id, metric: 'paired.rmse' }, check: { id: second.id, metric: 'paired.rmse' } }
  expect(s.run(review(proof))).toMatchObject({ status: 'reviewed' })
  const receipts = () => s.inspect().receipts.filter((r: { id: string }) => [first.id, second.id].includes(r.id))
  expect(receipts()).toMatchObject([
    { id: second.id, objective: 'a', sourceHash: second.sourceHash, usable: true },
    { id: first.id, objective: 'a', sourceHash: first.sourceHash, usable: true },
  ])
  expect(score(original, { unit: 'K' }).status).toBe('revise')
  expect(receipts()).toMatchObject([{ usable: true }, { usable: false }])
  // A further valid check on a different table cannot clear the failed one.
  score(separate)
  expect(s.run(review(proof))).toMatchObject({ status: 'revise' })
  expect(score(original).id).toBe(first.id)
  expect(s.run(review(proof))).toMatchObject({ status: 'reviewed' })
  expect(s.run(review({ ...proof, verdict: 'supported', change: 'Repeated identically' })))
    .toMatchObject({ status: 'revise', issues: [{ code: 'reversal' }] })
  const copy = s.tool('mcp__docs__get', { name: 'copy' }, data('copy')).id
  const replay = score(copy)
  expect(s.run(review({ ...proof, basis: { ...proof.basis, id: replay.id }, verdict: 'supported', change: 'Read again' })))
    .toMatchObject({ status: 'revise', issues: [{ code: 'reversal' }] })
  s.run(compare())
  expect(receipts()).toMatchObject([{ usable: false }, { usable: false }])
})

test('a failed paired check identifies the broken link without echoing its text', () => {
  const s = session()
  s.run(plan)
  const basis = s.calculate('A measurement was completed')
  const check = s.tool('Read', { file_path: 'independent' }, 'This observation is different')
  const result = s.run(review({ basis, check: { ...check, quote: 'Private fabricated quotation' } }))
  expect(result).toMatchObject({ status: 'revise', issues: [{ code: 'quote', link: 'check' }] })
  expect(JSON.stringify(result)).not.toContain('Private')
})

test('a single aligned calculation and its review use the same metadata and actual coverage', () => {
  const s = session()
  s.run({ ...plan, objectives: [{ ...plan.objectives[0], matchFields: true }] })
  const source = s.tool('mcp__docs__get', { name: 'file' }, data('file')).id
  const score = { action: 'analyze', objective: 'a', source, columns: { reference: 'ref', estimate: 'model' } }
  const invalid = s.run({ ...score, comparison: compare({ unit: 'K' }).comparison })
  expect(invalid).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  const bad = { ...field, coverage: { valid: 3, expected: 3 } }
  expect(s.run({ ...score, comparison: { left: bad, right: bad } })).toMatchObject({ issues: [{ code: 'coverage' }] })
  const result = s.run({ ...score, comparison: compare().comparison })
  expect(result).toMatchObject({ status: 'computed' })
  const check = s.tool('Read', { file_path: 'alternative' }, 'Independent source of evidence.')
  const basis = { id: result.id, metric: 'paired.rmse' }
  expect(s.run(review({ basis, check }))).toMatchObject({ status: 'reviewed' })
  s.run({ ...score, comparison: compare({ unit: 'K' }).comparison })
  expect(s.run(review({ basis, check }))).toMatchObject({ status: 'revise' })
  s.run(compare({ unit: 'km/h' }))
  expect(s.run(review({ basis, check }))).toMatchObject({ status: 'revise' })
})

test('non-empirical tasks cannot erase unresolved comparisons or print arbitrary citations in limitations', () => {
  const s = session()
  s.run({ ...plan, purpose: 'design' })
  const basis = s.tool('Read', { file_path: 'paper' }, 'The method can be applied here')
  const check = s.tool('Read', { file_path: 'holdout' }, 'Another dataset offers a cross-check')
  expect(s.run(review({ basis, check, limitation: 'doi:10.1234/bad' }))).toMatchObject({ status: 'revise' })
  expect(s.run(compare({ level: { type: 'height', unit: 'm', value: 2 } }))).toMatchObject({ status: 'incompatible' })
  expect(s.run(review({ basis, check }))).toMatchObject({ status: 'revise' })
})

test('a complete calendar in training cannot support a different declared holdout, including a shared comparison', () => {
  const s = session()
  const objectives = ['a', 'b'].map(id => ({ ...plan.objectives[0], id, matchFields: true }))
  s.run({ ...plan, objectives })
  const table = ['date,x,y', ...Array.from({ length: 12 }, (_, i) =>
    '2022-' + String(i + 1).padStart(2, '0') + ',1,2')].join('\n')
  const source = s.tool('mcp__docs__get', { name: 'series' }, data('series', table)).id
  const validation = { start: '2024-01-01T00:00Z', end: '2025-01-01T00:00Z' }
  const target = { ...field, ...validation, statistic: 'mean', coverage: { valid: 12, expected: 12 } }
  const comparison = { left: target, right: target, validation, training: { start: '2021-01-01T00:00Z', end: validation.start } }
  const analysis = { action: 'analyze', objective: 'a', source, columns: { reference: 'x', estimate: 'y' },
    time: { column: 'date', cadence: 'month', aggregate: 'year', reduction: 'mean' } }
  expect(s.run({ action: 'compare', objective: 'a', source, comparison, alsoFor: ['b'] })).toMatchObject({ status: 'compatible' })
  for (const input of [analysis, { ...analysis, objective: 'b' }, { ...analysis, comparison }]) {
    const result = s.run(input)
    expect(result).toMatchObject({ status: 'revise', issues: [{ code: 'coverage' }] })
    expect(result).not.toHaveProperty('statistics')
  }
  const aligned = { ...target, start: '2022-01-01T00:00Z', end: '2023-01-01T00:00Z' }
  expect(s.run({ ...analysis, comparison: { left: aligned, right: aligned } })).toMatchObject({ status: 'computed' })
})

test('point stamps describe observed instants, never interval amounts or means', () => {
  const s = session()
  s.run(plan)
  const table = ['t,x,y', ...Array.from({ length: 24 }, (_, i) =>
    '2024-03-01T' + String(i).padStart(2, '0') + ':00Z,1,2')].join('\n')
  const source = s.tool('mcp__docs__get', { name: 'hourly' }, data('hourly', table)).id
  const point = { ...field, coverage: { valid: 24, expected: 24 }, start: '2024-03-01T00:00Z', end: '2024-03-01T23:00Z' }
  const totals = { ...point, variable: 'mass_exchange', unit: 'kg/m2', statistic: 'accumulation', end: '2024-03-02T00:00Z' }
  const analyze = (item: object, stamp: string, reduction = 'mean') => s.run({
    action: 'analyze', objective: 'a', source, columns: { reference: 'x', estimate: 'y' },
    comparison: { left: item, right: item }, time: { column: 't', cadence: 'hour', aggregate: 'day', reduction, stamp },
  })
  expect(analyze(totals, 'instant', 'sum')).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  expect(analyze(totals, 'start', 'sum')).toMatchObject({ status: 'computed' })
  expect(analyze(point, 'instant')).toMatchObject({ status: 'computed' })
  expect(analyze(point, 'start')).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  expect(analyze({ ...point, start: undefined }, 'instant')).toMatchObject({ status: 'revise', issues: [{ code: 'coverage' }] })
})

test('a score and its reformatted or projected input are not independent evidence', () => {
  const s = session()
  s.run(plan)
  const original = 'site,ref,model,extra\n001,1,2,first\n002,3,4,second\n003,5,6,third'
  const read = (name: string, body: string) => s.tool('mcp__docs__get', { name }, data(name, body)).id
  const score = (source: string) => s.run({ action: 'analyze', objective: 'a', source,
    columns: { reference: 'ref', estimate: 'model', keys: ['site'] } })
  const analysis = score(read('original', original))
  const basis = { id: analysis.id, metric: 'paired.mae' }
  const mirror = 'model,site,ref\n+6,003,5e0\n2.0,001,1'
  for (const [name, copy] of [['eol', original + '\n'], ['reverse', mirror], ['projection', 'site,ref\n003,5.0\n001,1']] as const) {
    const id = read(name, copy)
    const check = { id, quote: copy.split('\n')[1] }
    expect(s.run(review({ basis, check }))).toMatchObject({ status: 'revise', issues: [{ code: 'dependent' }] })
    if (name === 'projection') continue
    const secondary = score(id)
    expect(secondary).toMatchObject({ status: 'computed', sourceHash: createHash('sha256').update(copy).digest('hex').slice(0, 12) })
    expect(secondary.sourceHash).not.toBe(analysis.sourceHash)
    expect(s.run(review({ basis, check: { id: secondary.id, metric: 'mean' } })))
      .toMatchObject({ status: 'revise', issues: [{ code: 'dependent' }] })
  }
  const other = score(read('independent', 'site,ref,model\n001,2,0\n002,4,1'))
  expect(s.run(review({ basis, check: { id: other.id, metric: 'paired.mae' } }))).toMatchObject({ status: 'reviewed' })
})

test('baseline sensitivity is citable only after exact replay of the recorded raw scores', () => {
  for (const kind of ['current', 'legacy', 'forged']) {
    const s = session()
    s.run(plan)
    const source = s.tool('mcp__docs__get', { name: 'scores' }, data('scores')).id
    const input = { action: 'analyze', objective: 'a', source, columns: {
      reference: 'ref', estimate: 'model', baseline: 'baseline',
    } }
    const actual = runStudyAction(studyInput.parse(input), s.rows as Message[])
    const stats = actual.statistics as { baselineReview?: { worsened: number } }
    expect(stats.baselineReview?.worsened).toBe(2)
    if (kind === 'legacy') delete stats.baselineReview
    if (kind === 'forged') stats.baselineReview!.worsened = 0
    s.record('ResearchStudy', input, JSON.stringify(actual), false, actual)
    const assess = (metric: string) => s.run(review({ verdict: 'inconclusive', basis: { id: actual.id, metric },
      limitation: 'Need a different sample.' }))
    expect(assess('mseSkill').status).toBe(kind === 'forged' ? 'revise' : 'partial')
    expect(assess('baselineReview.leaveOneOut.undefinedCount').status).toBe(kind === 'current' ? 'partial' : 'revise')
    expect(assess('baselineReview.verified').status).toBe('revise')
    if (kind === 'current') {
      expect(s.run(review({ basis: { id: actual.id, metric: 'baselineReview.improved' },
        check: { id: actual.id, metric: 'baselineReview.worsened' } }))).toMatchObject({
        status: 'revise', issues: expect.arrayContaining([expect.objectContaining({ code: 'dependent' })]),
      })
    }
  }
})
