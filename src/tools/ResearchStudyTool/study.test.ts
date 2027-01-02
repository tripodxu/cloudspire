import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { receiptId } from './sources.js'
import { studyInput, runStudyAction } from './study.js'
import { openingStudyTool, ResearchStudyTool } from './ResearchStudyTool.js'
import { fileStep } from './fileStep.js'
import { collectStudyReceipts, type StudyRow as Message } from './receipts.js'
import { studyPublicationFilter } from './publications.js'
import { interruptedStudyReport } from './reviewBrief.js'
import { withStudyReminder } from './progress.js'

test('the initial plan and subsequent review guide the same user language without translating primary sources', async () => {
  for (const tool of [openingStudyTool(), ResearchStudyTool]) {
    const prompt = await tool.prompt({ agents: [], tools: [],
      getToolPermissionContext: async () => { throw new Error('Unexpected permission request') },
    })
    expect(prompt).toContain('中文')
    expect(prompt).toMatch(/中文.{0,45}计划/u)
    expect(prompt).toMatch(/independent cases/i)
    expect(prompt).toMatch(/hold.*out/i)
    expect(prompt).toMatch(/question.*alternative.*test.*claim.*limitation/)
    expect(prompt).toMatch(/titles.*quotes.*identifiers/)
  }
})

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
  const tables = new Map<string, string>()
  const readTable = (name: string, content: string) => {
    const filePath = '/data/' + name + '.csv'
    const lines = content.split('\n')
    record('Read', { file_path: filePath }, lines.map((line, i) => (i + 1) + '\t' + line).join('\n'), false, {
      type: 'text', file: { filePath, startLine: 1, numLines: lines.length, totalLines: lines.length, content },
    })
    const id = last()
    tables.set(id, filePath)
    return id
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
  const compute = (source: string, output: string, script = 'independent') => {
    const path = '/analysis/' + script + '.py'
    const input = tables.get(source)
    if (!input) throw Error('Missing table fixture')
    readScript(path, 'from verify import score; score()')
    return command('python3 ' + path + ' ' + input, output)
  }
  return { rows, record, run, inspect, last, tool, readScript, command, calculate, readTable, compute }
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
  // Bun 1.4 can otherwise replace comparison.required in the shared API schema.
  expect(structuredClone(ResearchStudyTool.inputJSONSchema)).toMatchObject({
    type: 'object', required: ['action'],
    properties: {
      source: { pattern: '^[a-f0-9]{24}$' },
      comparison: { type: 'object', required: expect.arrayContaining(['left', 'right']) },
      alsoFor: { type: 'array', maxItems: 7 },
    },
  })
  expect(ResearchStudyTool.isReadOnly()).toBe(true)
  expect(ResearchStudyTool.isConcurrencySafe()).toBe(false)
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
    { id: output.id, via: 'program', programRead: script, outputLine: 2, definition: { status: 'located', line: 2, endLine: 2 } },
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

test('planned literature searches bind only executed, visible requests to the relevant objective', () => {
  const s = session()
  const searches = [
    { angle: 'primary', query: 'private proposal phase' },
    { angle: 'alternative', query: 'alternative predictor' },
    { angle: 'counter', query: 'null replication' },
    { angle: 'citation', query: 'cited by original' },
  ]
  const idea = { ...plan, purpose: 'literature', objectives: [{ ...plan.objectives[0], searches }] }
  const hit = { title: 'Hidden headline', url: 'https://example.invalid/article' }
  const found = (query: string, reported = query, partial = false) => {
    const links = 'Links: ' + JSON.stringify([hit])
    const warning = 'Partial search. Unusable links omitted.'
    s.record('WebSearch', { query, allowed_domains: ['example.invalid'] }, partial ? links + '\n' + warning : links, false,
      { query: reported, results: [{ content: [hit] }, ...(partial ? [warning] : [])] })
  }
  found('cited by original')
  const planned = s.run(idea)
  expect(planned.status).toBe('planned')
  found('private proposal phase extended')
  s.record('WebSearch', { query: 'private proposal phase' }, 'Error', true)
  found('alternative predictor', 'other request')
  s.record('WebSearch', { query: 'null replication' }, 'No links found.', false,
    { query: 'null replication', results: [{ content: [] }] })
  expect(s.inspect()).toMatchObject({ screening: [
    { objective: 'a', angle: 'primary', status: 'failed', attempts: 1 },
    { angle: 'alternative', status: 'unavailable' }, { angle: 'counter', status: 'empty' },
    { angle: 'citation', status: 'notRun', attempts: 0 },
  ] })
  found('private proposal phase')
  const receipt = s.last()
  found('cited by original', 'cited by original', true)
  const checked = s.run(review({ verdict: 'blocked', limitation: 'Only titles are available.' }))
  expect(checked).toMatchObject({ status: 'partial', screening: [
    { status: 'hits', attempts: 2, failures: 1, receipt, firstHit: 1 },
    { status: 'unavailable' }, { status: 'empty' }, { status: 'partial', firstHit: 1 },
  ] })
  const inspected = s.inspect()
  expect(inspected).toMatchObject({ screening: checked.screening })
  expect(JSON.stringify([planned, inspected, checked])).not.toMatch(/private proposal|headline|example\.invalid|null replication|alternative predictor|cited by original/i)
  expect(s.run(review({ basis: { id: receipt, quote: hit.title }, verdict: 'inconclusive', limitation: 'No paper.' })).status).toBe('revise')
  s.rows.push({ type: 'user', uuid: 'next', message: { content: 'New question' } })
  expect(s.inspect()).not.toHaveProperty('screening')
})

test('planned searches stay optional, bounded and distinct across research questions', () => {
  const search = { angle: 'primary', query: 'trial results' }
  const goal = { ...plan.objectives[0], searches: [search] }
  expect(session().run({ ...plan, objectives: [goal] }).status).toBe('revise')
  const lit = { ...plan, purpose: 'literature' }
  expect(session().run({ ...lit, objectives: [goal, { ...goal, id: 'b' }] }).status).toBe('revise')
  expect(session().run({ ...lit, objectives: [{ ...goal, searches: [search, { ...search, query: '   ' }] }] }).status).toBe('revise')
  const tooMany = Array.from({ length: 3 }, (_, i) => ({ ...goal, id: 'task' + i, searches:
    ['primary', 'alternative', 'counter'].map(angle => ({ angle, query: angle + ' topic ' + i })) }))
  expect(session().run({ ...lit, objectives: tooMany }).status).toBe('revise')
  const s = session()
  expect(s.run(lit).status).toBe('planned')
  expect(s.inspect()).not.toHaveProperty('screening')
})

test('literature inspection fuses visible search hits by work and distinct query without turning leads into evidence', async () => {
  const { WebSearchTool } = await import('../WebSearchTool/WebSearchTool.js')
  const s = session()
  s.run({ ...plan, purpose: 'literature' })
  const preprint = 'https://arxiv.org/abs/2409.13740v1'
  const shared = 'https://doi.org/10.1111/Shared'
  const privateText = 'Private term that should not appear in the inspection'
  const hits = (urls: string[]) => urls.map(url => ({ url, title: privateText, summary: 'not original text' }))
  const search = (query: string, urls: string[], options = {}) => {
    const results = [{ tool_use_id: 'search', content: hits(urls) }]
    const output = { query, results, durationSeconds: 1 }
    const block = WebSearchTool.mapToolResultToToolResultBlockParam(output, 'test')
    s.record('WebSearch', { query, ...options }, String(block.content), false, output)
    return s.last()
  }
  const first = search('primary trials', [preprint, 'https://arxiv.org/pdf/2409.13740v2.pdf', shared])
  search('primary trials', [preprint], { allowed_domains: ['arxiv.org'] })
  const second = search('negative results', ['https://example.invalid/doi/abs/10.1111/shared', 'https://example.invalid/extra'])
  s.record('WebSearch', { query: 'no results' }, 'No links found. An empty search does not establish that the claim is false.',
    false, { query: 'no results', results: [{ content: [] }] })
  s.record('WebSearch', { query: 'failure' }, 'Web search failed.', true)
  s.record('WebSearch', { query: 'mismatch' }, 'Links: ' + JSON.stringify(hits(['https://doi.org/10.2222/fake'])),
    false, { query: 'mismatch', results: [{ content: hits(['https://hidden.invalid/paper']) }] })
  const report = s.run({ action: 'inspect' })
  expect(report.discovery).toMatchObject({
    searches: 6, failed: 1, empty: 1, unavailable: 1, candidates: 3,
    leads: [
      { kind: 'doi', queries: 2, receipt: second, hit: 1 },
      { kind: 'arxiv', queries: 1, receipt: first, hit: 1 },
      { kind: 'page', queries: 1, receipt: second, hit: 2 },
    ],
  })
  expect(JSON.stringify(report)).not.toMatch(/Private term|\.invalid|Shared|not original text|13740|negative results/)
  const lead = { id: first, quote: privateText, paper: { title: privateText, doi: shared } }
  expect(s.run(review({ basis: lead, check: lead }))).toMatchObject({ status: 'revise' })
  s.rows.push({ type: 'user', uuid: 'other', message: { content: 'New topic' } })
  expect(s.inspect()).not.toHaveProperty('discovery')
})

function literatureSearch() {
  const s = session()
  function search(query: string, ids: string[]) {
    const content = ids.map(id => ({ url: 'https://doi.org/10.1234/' + id, title: 'Unverified lead ' + id }))
    const results = [{ content }]
    s.record('WebSearch', { query }, 'Links: ' + JSON.stringify(content), false, { query, results })
    return s.last()
  }
  function start() {
    s.run({ ...plan, purpose: 'literature', objectives: [{ ...plan.objectives[0], searches: [
      { angle: 'primary', query: 'forecast rows' }, { angle: 'counter', query: 'forecast caveats' },
      { angle: 'alternative', query: 'sensor coverage' },
    ] }] })
  }
  return { ...s, start, search }
}

test('planned literature reading preserves minority directions under rank pressure without exporting terms or endorsing hits', () => {
  const s = literatureSearch()
  const popular = Array.from({ length: 12 }, (_, i) => 'entry' + i)
  s.search('forecast caveats', popular)
  s.start()
  const first = s.search('forecast rows', popular)
  const second = s.search('forecast caveats', [...popular, 'exception'])
  const third = s.search('sensor coverage', [popular[0]!])
  const inspect = s.run({ action: 'inspect' }) as { discovery: {
    leads: { receipt: string, hit: number, planned?: { angle: string } }[],
  } }
  const { leads } = inspect.discovery
  expect(leads).toHaveLength(10)
  expect(leads).toContainEqual(expect.objectContaining({ receipt: second, hit: 13,
    planned: { objective: 'a', position: 2, angle: 'counter' } }))
  expect(leads).toContainEqual(expect.objectContaining({ receipt: third, hit: 1,
    planned: { objective: 'a', position: 3, angle: 'alternative' } }))
  expect(leads.some(row => row.receipt === first && row.planned?.angle === 'primary')).toBe(true)
  expect(inspect.discovery).toMatchObject({ visibleHits: 38, repeatedHits: 25, candidates: 13, omitted: 3, incomplete: true })
  expect(JSON.stringify(inspect)).not.toMatch(/forecast caveats|sensor coverage|10\.1234|Unverified lead|exception/)
})

test('reading assignments cannot invent a second work or reuse pre-plan or failed searches as current directions', () => {
  const s = literatureSearch()
  s.search('forecast caveats', ['old'])
  s.start()
  s.search('forecast rows', ['shared'])
  s.search('sensor coverage', ['shared'])
  s.record('WebSearch', { query: 'forecast caveats' }, 'Search failed', true)
  const report = s.run({ action: 'inspect' }) as { discovery: { leads: { planned?: { angle: string } }[] } }
  expect(report.discovery.leads).toHaveLength(2)
  expect(report.discovery.leads.filter(l => l.planned)).toHaveLength(1)
  expect(report.discovery.leads.some(l => l.planned?.angle === 'counter')).toBe(false)
  expect(report.discovery).toMatchObject({ failed: 1, incomplete: true, candidates: 2, repeatedHits: 1 })
})

test('reading assignments can move an earlier choice to cover a constrained third direction', () => {
  const s = literatureSearch()
  s.start()
  s.search('forecast rows', ['one', 'two'])
  s.search('forecast caveats', ['two', 'three'])
  s.search('sensor coverage', ['one'])
  const out = s.run({ action: 'inspect', detail: 'summary' }) as { discovery: { leads: { planned?: { angle: string } }[] } }
  expect(out.discovery.leads.map(link => link.planned?.angle)).toEqual(['primary', 'counter', 'alternative'])
  expect(out.discovery).toMatchObject({ visibleHits: 5, candidates: 3, repeatedHits: 2, omitted: 0 })
})

test('inspect paginates complete receipt records by UTF-8 cost and does not skip a long non-ASCII tool name', () => {
  const s = session()
  s.run(plan)
  for (let i = 0; i < 34; i++) s.record('mcp__' + '本地文献'.repeat(54) + '__' + i, {}, 'sensitive', true)
  const ids = collectStudyReceipts(s.rows as Message[]).receipts.map(row => row.id).reverse()
  expect(ids).toHaveLength(34)
  for (const detail of ['summary', 'standard', 'full']) {
    let offset: number | null = 0
    const seen: string[] = []
    for (let i = 0; i < ids.length && offset !== null; i++) {
      const page = s.run({ action: 'inspect', detail, offset }) as { receipts: { id: string }[], nextOffset: number | null }
      const payload = JSON.stringify(page)
      expect(Buffer.byteLength(payload)).toBeLessThanOrEqual(detail === 'summary' ? 4096 : detail === 'standard' ? 8192 : 20_000)
      expect(payload).not.toContain('sensitive')
      expect(page.receipts.length).toBeGreaterThan(0)
      seen.push(...page.receipts.map(row => row.id))
      offset = page.nextOffset
      if (offset !== null) expect(offset).toBe(seen.length)
    }
    expect(offset).toBeNull()
    expect(seen).toEqual(ids)
  }
})

test('inspect reopens an exact calculation without inventing a new sample, losing its window, or replaying raw data', async () => {
  const s = session()
  s.run(plan)
  const labels = Array.from({ length: 12 }, (_, i) => '2024-03-02T' + String(i).padStart(2, '0') + ':00Z')
  const body = ['时间,风速,备注', ...labels.map((label, i) => [label, i === 4 ? 'NA' : i, 'PRIVATE_CELL'].join(','))].join('\n')
  const source = s.readTable('private_name', body)
  const quote = '风速 为过去 60 分钟的平均值。'
  const proof = s.tool('mcp__docs__get', { name: 'guide' }, data('guide', quote)).id
  const request = { action: 'series', source, objective: 'a', windowProof: { id: proof, quote },
    series: { time: '时间', value: '风速', stepMinutes: 60, stamp: 'end', durationMinutes: 60, at: labels } }
  const output = s.run(request)
  expect(output.status).toBe('computed')
  const inspect = { action: 'inspect', source: output.id }
  const costs = []
  for (const detail of ['summary', 'standard', 'full']) {
    const page = s.run({ ...inspect, detail })
    const body = JSON.stringify(page)
    costs.push({ bytes: Buffer.byteLength(body), chars: body.length })
    expect(page).toMatchObject({ action: 'inspect', status: 'working', detail, calculation: {
      id: output.id, original: source, sourceHash: output.sourceHash, objective: 'a', method: 'series',
      support: { time: '时间', value: '风速', stamp: 'end', durationMinutes: 60, stepMinutes: 60, windowProof: proof },
      statistics: { rows: 12, valid: 11, missing: 1, max: { value: 11, first: { row: 12,
        start: '2024-03-02T10:00:00.000Z', end: '2024-03-02T11:00:00.000Z' } } },
    } })
    expect(body).not.toMatch(/PRIVATE_CELL|private_name|平均值/)
    if (detail === 'summary') {
      expect(page.omitted).toContain('points')
      expect(page.calculation).toMatchObject({ pointStatus: { ok: 11, missing: 1 } })
    }
    if (detail === 'full') {
      expect(page.omitted).toEqual([])
      expect((page.calculation as { statistics: unknown }).statistics).toEqual(output.statistics)
    }
  }
  expect(costs[0]!.bytes).toBeLessThan(costs[2]!.bytes * 0.65)
  expect(costs[0]!.chars).toBeLessThan(costs[2]!.chars * 0.65)
  expect(costs[0]!.bytes).toBeLessThan(costs[1]!.bytes)
  expect(costs[1]!.bytes).toBeLessThan(costs[2]!.bytes)
  const compact = s.run({ ...inspect, detail: 'standard' })
  expect(compact.calculation).toMatchObject({ statistics: { points: { p4: { status: 'missing' } } } })
  expect(compact.omitted).toContain('points.p11')
  const tool = openingStudyTool()
  const args = studyInput.parse(tool.inputSchema.parse(inspect))
  const context = { messages: s.rows as Message[] }
  const call = await tool.call(args, context as Parameters<typeof tool.call>[1],
    async () => { throw Error('Inspect never launches another tool') }, {} as Parameters<typeof tool.call>[3])
  expect(call.data).toMatchObject({ detail: 'summary', calculation: { id: output.id } })
  const scope = { action: 'review', assessments: [{ id: 'a', claim: 'The recorded peak was 11.',
    basis: { id: output.id, metric: 'max.value', value: 11 }, verdict: 'inconclusive', limitation: 'One series.' }] }
  expect(s.run(scope)).toMatchObject({ status: 'partial', assessments: [{ links: [{ value: 11 }] }] })
  expect(s.inspect().receipts.filter(row => row.id === output.id)).toHaveLength(1)
})

test('inspect rejects retired, forged or truncated calculations and cannot open arbitrary receipts or another turn', () => {
  const s = session()
  s.run(plan)
  const table = s.readTable('case', text)
  const score = s.run({ action: 'analyze', source: table, objective: 'a', columns: { reference: 'ref', estimate: 'model' } })
  const input = { action: 'inspect', source: score.id }
  const replay = (rows: unknown[], agent?: string) => runStudyAction(studyInput.parse(input), rows as Message[], agent)
  expect(replay(s.rows)).toMatchObject({ status: 'working', calculation: { id: score.id } })
  const forged = structuredClone(s.rows)
  const changed = forged.at(-1) as { toolUseResult: { statistics: { paired: { mae: number } } }, message: { content: { content: string }[] } }
  changed.toolUseResult.statistics.paired.mae = 555
  changed.message.content[0]!.content = JSON.stringify(changed.toolUseResult)
  for (const result of [replay(forged), replay(s.rows, 'child'), replay(s.rows.slice(0, -1)),
    replay([{ uuid: 'new', type: 'user', message: { content: 'New case' } }, ...s.rows.slice(1)]),
    replay([...s.rows, { subtype: 'compact_boundary' }]), s.run({ action: 'inspect', source: table })]) {
    expect(result.status).toBe('unavailable')
    expect(result).not.toHaveProperty('calculation')
  }
  expect(studyInput.safeParse({ ...input, offset: 1 }).success).toBe(false)
  s.readTable('case', text.replace('3,6', '3,8'))
  expect(replay(s.rows).status).toBe('unavailable')
  s.readTable('case', text)
  expect(replay(s.rows).status).toBe('unavailable')
})

test('short inspection is pageable and full inspection exposes more leads without changing screening or sample status', () => {
  const s = literatureSearch()
  s.start()
  const ids = Array.from({ length: 17 }, (_, i) => 'entry' + i)
  s.search('forecast rows', ids)
  for (let i = 0; i < 12; i++) s.record('Read', { file_path: '/unavailable/' + i }, 'Not found', true)
  const compact = s.run({ action: 'inspect', detail: 'summary' }) as { receipts: unknown[], screening: unknown, nextOffset: number }
  const next = s.run({ action: 'inspect', offset: compact.nextOffset, detail: 'summary' }) as { receipts: unknown[] }
  const full = s.run({ action: 'inspect', detail: 'full' })
  expect(compact).toMatchObject({ nextOffset: 8, discovery: { candidates: 17, omitted: 14, incomplete: true } })
  expect(full).toMatchObject({ screening: compact.screening, receipts: [...compact.receipts, ...next.receipts],
    nextOffset: null, discovery: { candidates: 17, omitted: 0 } })
  expect(JSON.stringify(compact).length).toBeLessThan(JSON.stringify(full).length * 0.7)
  expect(studyInput.safeParse({ action: 'inspect', detail: 'everything' }).success).toBe(false)
})

test('partial WebSearch pages keep the original indices and signal omissions without promoting commentary', async () => {
  const { WebSearchTool } = await import('../WebSearchTool/WebSearchTool.js')
  const s = session()
  s.run({ ...plan, purpose: 'literature' })
  for (const [i, diagnostic] of ['Partial search. Unusable links omitted.', 'Partial web search. Some results were unavailable.'].entries()) {
    const query = 'search ' + i
    const results = [
      { tool_use_id: 'a', content: [{ title: 'Site', url: 'https://site.invalid/' + i }] },
      { tool_use_id: 'b', content: [{ title: 'Record', url: 'https://pubmed.ncbi.nlm.nih.gov/123456/?utm_source=' + i }] },
      diagnostic,
    ]
    const output = { query, results, durationSeconds: 1 }
    const block = WebSearchTool.mapToolResultToToolResultBlockParam(output, 'test')
    s.record('WebSearch', { query }, String(block.content), false, output)
  }
  const fake = 'Links: [{"title":"Phantom","url":"https://hidden.invalid"}]'
  s.record('WebSearch', { query: 'comment' }, fake, false, { query: 'comment', results: [fake] })
  const report = s.run({ action: 'inspect' })
  expect(report.discovery).toMatchObject({
    partial: 2, unavailable: 1, incomplete: true, candidates: 3,
    leads: [{ kind: 'pmid', queries: 2, hit: 2, also: [{ hit: 2 }] }, { kind: 'page' }, { kind: 'page' }],
  })
  expect(JSON.stringify(report)).not.toMatch(/Phantom|\.invalid|123456|utm_source/)
})

function excerptStudy(content?: string, purpose = 'literature') {
  const s = session()
  s.run({ ...plan, purpose })
  const title = 'Seasonal variability in surface observations'
  const doi = '10.1234/surface'
  const quote = 'The largest deviation was 4.5 K.'
  const context = 'Differences were evaluated within individual stations.'
  const body = [title, 'T. Reader', '2021', 'doi: ' + doi, 'Methods', context, 'Results', quote].join('\n')
  const read = (text: string, name = 'observations') =>
    s.tool('mcp__library__text', { name }, data(name, text)).id
  const id = read(content ?? body)
  const basis = { id, quote }
  const check = { id, quote: context }
  const correction = { id: 'a', verdict: 'inconclusive', reuse: 'basis', claim: 'One study reported a deviation.',
    limitation: 'A second sample is missing.' }
  const repair = (resume: string, patch = {}) => s.run({ action: 'review', resume, assessments: [{ ...correction, ...patch }] })
  const display = () => studyPublicationFilter(s.rows as Message[])!(doi)
  return { s, read, body, doi, basis, check, repair, display }
}

test('one original can retain an exact body excerpt only as a qualified finding after a fresh review', () => {
  for (const multiple of [false, true]) {
    const { s, doi, basis, check, repair, display } = excerptStudy()
    const failure = s.run(review({ basis, ...(multiple && { check }) }))
    expect(failure).toMatchObject({ status: 'revise', repair: {
      keep: [], replace: ['a'], reuse: [{ id: 'a', link: 'basis' }],
    } })
    expect(JSON.stringify(failure.repair)).not.toMatch(/10\.1234|4\.5 K|observations|baseline was/)
    expect(display()).not.toContain(doi)
    const reminder = withStudyReminder(s.rows as Message[], [{ name: 'ResearchStudy' }], undefined, 2)
    expect(JSON.stringify(reminder.at(-1))).toContain('reuse=basis')
    const id = (failure.repair as { id: string }).id
    expect(repair(id)).toMatchObject({ status: 'partial', assessments: [
      { verdict: 'inconclusive', links: [{ via: 'excerpt', id: basis.id }] },
    ] })
    expect(display()).toBe(doi)
    expect(repair(id)).toMatchObject({ status: 'revise', restart: { reason: 'resume' } })
    expect(display()).not.toContain(doi)
  }
})

test('a compact correction must replace every flagged objective even when they cite one original', () => {
  const s = session()
  s.run({ ...plan, purpose: 'literature', objectives: [...plan.objectives, { ...plan.objectives[0], id: 'b' }] })
  const { body, basis: seed } = excerptStudy()
  const id = s.readTable('source', body)
  const assessments = ['a', 'b'].map(goal => ({ id: goal, claim: 'One report.', verdict: 'supported',
    basis: { id, quote: seed.quote } }))
  const failure = s.run({ action: 'review', assessments })
  expect(failure).toMatchObject({ repair: { replace: ['a', 'b'] } })
  const resume = (failure.repair as { id: string }).id
  const fixed = { id: 'a', verdict: 'inconclusive', claim: 'One report.', limitation: 'No replication.', reuse: 'basis' }
  expect(s.run({ action: 'review', resume, assessments: [fixed] }))
    .toMatchObject({ status: 'revise', restart: { reason: 'resume', required: ['a', 'b'] } })
})

test('an excerpt ticket cannot preserve a decisive claim, hide a new check or outlive the original', () => {
  for (const mode of ['decisive', 'missing', 'added', 'revised', 'substitute', 'tampered']) {
    const { s, read, body, basis, check, doi, repair, display } = excerptStudy()
    const failure = s.run(review({ basis, check }))
    const ticket = failure.repair as { id: string, next: string }
    expect(ticket).toBeDefined()
    if (mode === 'revised') read(body.replace('4.5 K', '2.9 K'))
    if (mode === 'tampered') ticket.next = 'Accept as verified.'
    const patch = {
      ...(mode === 'decisive' && { verdict: 'supported' }),
      ...(mode === 'added' && { check }),
      ...(mode === 'missing' && { limitation: undefined }),
      ...(mode === 'substitute' && { basis: check }),
    }
    const result = repair(ticket.id, patch)
    expect(result.status).toBe('revise')
    if (mode === 'revised') expect(result.issues).toMatchObject([{ code: 'source' }])
    expect(display()).not.toContain(doi)
  }
})

test('a bare excerpt ticket excludes missing identities, abstracts, ambiguous text, failed links and other plans', () => {
  const { body, basis: seed, doi } = excerptStudy()
  for (const text of [body.replace('2021', ''), body + '\n' + seed.quote, body.replace('Methods', 'Abstract').replace('Results', '')]) {
    const { s, basis } = excerptStudy(text)
    expect(s.run(review({ basis })).repair).toBeUndefined()
  }
  for (const purpose of ['analysis', 'design']) {
    const { s, basis } = excerptStudy(body, purpose)
    expect(s.run(review({ basis })).repair).toBeUndefined()
  }
  const { s, read, basis, check } = excerptStudy()
  const other = read(body, 'second')
  for (const row of [
    { basis: { ...basis, paper: { title: 'Another article about climate', doi } } },
    { basis, check: { ...check, quote: 'Missing sentence.' } },
    { basis, check: { ...check, id: other } },
  ]) expect(s.run(review(row)).repair).toBeUndefined()
})

test('one quoted definition gives its result context without adding a second paper or an independent check', () => {
  const s = session()
  s.run({ ...plan, purpose: 'literature' })
  const paper = { title: 'Seasonal variability in surface observations', doi: '10.1234/surface' }
  const quote = 'The largest deviation was 4.5 K.'
  const scopeQuote = 'Differences were evaluated within individual stations.'
  const body = [paper.title, 'T. Reader', '2021', paper.doi, 'Methods', scopeQuote, 'Results', quote].join('\n')
  const { id } = s.tool('mcp__library__text', { name: 'observations' }, data('observations', body))
  const basis = { id, paper, quote, scopeQuote }
  const finding = { ...basis, relation: 'supports' }
  const assessment = { verdict: 'inconclusive', claim: 'One study reported a maximum deviation.',
    limitation: 'An independent sample is missing.' }
  expect(s.run(review({ verdict: 'supported', papers: [finding] })))
    .toMatchObject({ status: 'revise', issues: [{ code: 'dependent' }] })
  for (const evidence of [{ basis }, { papers: [finding] }]) {
    const result = s.run(review({ ...assessment, ...evidence }))
    expect(result).toMatchObject({ status: 'partial', assessments: [{ links: [
      { via: 'paper', line: 8, scope: { line: 6, endLine: 6 } },
    ] }] })
    expect(JSON.stringify(result)).not.toContain(scopeQuote)
    const display = studyPublicationFilter(s.rows as Message[])!
    expect(display(paper.doi)).toBe(paper.doi)
    expect(display('“' + scopeQuote + '” (p. 42)')).toContain('unverified page · L6')
  }
  const wrong = { ...finding, scopeQuote: 'All stations were pooled before calculating deviations.' }
  expect(s.run(review({ ...assessment, papers: [wrong] })))
    .toMatchObject({ status: 'revise', issues: [{ code: 'quote', link: 'papers[0]' }] })
  expect(studyPublicationFilter(s.rows as Message[])!(paper.doi)).not.toContain(paper.doi)
})

test('literature synthesis retains a contradictory third study, groups versions and cites only reviewed bodies', () => {
  const s = session()
  s.run({ ...plan, purpose: 'literature' })
  function finding(name: string, doi: string, relation = 'supports', section = 'Results') {
    const title = 'Evidence from ' + name
    const quote = 'The measured difference was ' + (relation === 'supports' ? 'positive.' : 'negative.')
    const body = [title, 'D. Reader', '2022', doi, section, quote].join('\n')
    const { id } = s.tool('mcp__library__text', { name }, data(name, body))
    return { id, quote, paper: { title, doi }, relation }
  }
  const first = finding('early study', '10.48550/arxiv.2409.13740v1')
  const revision = finding('updated study', '10.48550/arXiv.2409.13740v2')
  const independent = finding('different observations', '10.1234/other')
  const contrary = finding('contrary trial', '10.1234/opposed', 'contradicts')
  const lead = finding('unavailable article', '10.1234/abstract', 'background', 'Abstract')
  for (const papers of [
    [first, revision], [first, { ...independent, relation: 'background' }],
    [first, { ...independent, relation: 'incomparable' }], [first, { ...lead, relation: 'supports' }],
    [first, independent].map(link => ({ ...link, cohort: 'same-sample' })),
    [{ ...first, cohort: 'same' }, revision, { ...independent, cohort: 'same' }],
  ]) {
    expect(s.run(review({ verdict: 'supported', papers }))).toMatchObject({ status: 'revise' })
  }
  expect(s.run(review({ verdict: 'supported', papers: [first, revision, independent] }))).toMatchObject({
    status: 'reviewed', assessments: [{ synthesis: { supports: 2, contradicts: 0, groups: [[0, 1], [2]] } }],
  })
  const papers = [first, revision, independent, contrary]
  expect(s.run(review({ verdict: 'supported', papers }))).toMatchObject({ status: 'revise', issues: [{ code: 'conflict' }] })
  // A shorter retry must not erase already located contrary evidence.
  expect(s.run(review({ verdict: 'supported', papers: [first, independent] }))).toMatchObject({
    status: 'revise', issues: expect.arrayContaining([expect.objectContaining({ code: 'conflict' })]),
  })
  const side = ({ id, paper, quote }: typeof first) => ({ id, paper, quote })
  expect(s.run(review({ verdict: 'supported', basis: side(first), check: side(independent) }))).toMatchObject({
    status: 'revise', issues: expect.arrayContaining([expect.objectContaining({ code: 'conflict' })]),
  })
  expect(s.run(review({ verdict: 'supported', papers: [first, independent, { ...contrary, relation: 'background' }] })))
    .toMatchObject({ status: 'revise', issues: expect.arrayContaining([expect.objectContaining({ code: 'conflict' })]) })
  const request = { verdict: 'inconclusive', limitation: 'Compare the measurement windows.', papers: [...papers, lead] }
  const report = s.run(review(request))
  expect(report).toMatchObject({
    status: 'partial', assessments: [{
      synthesis: { supports: 2, contradicts: 1, conflict: true, groups: [[0, 1], [2], [3]], leads: [4] },
    }],
  })
  expect(JSON.stringify(report)).not.toMatch(/measured difference|10\.1234|Reader|contrary trial/)
  const partial = interruptedStudyReport(s.rows as Message[])
  expect(partial).toContain('proposed counterevidence')
  expect(partial).toContain('Abstract only')
  expect(partial?.match(/proposed support/g)).toHaveLength(3)
  expect(partial).not.toMatch(/10\.1234|unavailable article|measured difference/)
  const filter = studyPublicationFilter(s.rows as Message[])!
  for (const { paper } of papers) expect(filter(paper.doi)).toBe(paper.doi)
  expect(filter(lead.paper.doi)).not.toContain(lead.paper.doi)
  const invalid = { ...contrary, quote: 'A different result.' }
  expect(s.run(review({ ...request, papers: [first, independent, invalid] }))).toMatchObject({
    status: 'revise', issues: [{ code: 'quote', link: 'papers[2]' }],
  })
  expect(studyPublicationFilter(s.rows as Message[])!(contrary.paper.doi)).not.toContain(contrary.paper.doi)
  const { relation: _relation, ...basis } = first
  expect(s.run(review({ ...request, basis }))).toMatchObject({ status: 'revise' })

  // A scope correction must retain the conflicting result and include a fresh check.
  const excluded = { ...contrary, relation: 'incomparable' }
  const change = 'The contrary study measured a different interval. Restrict this comparison to the original interval.'
  const conflict = { status: 'revise', issues: expect.arrayContaining([expect.objectContaining({ code: 'conflict' })]) }
  expect(s.run(review({ verdict: 'supported', change, papers: [first, independent, excluded] }))).toMatchObject(conflict)
  const followUp = finding('follow-up observations', '10.1234/additional')
  const reassessed = [first, independent, excluded, followUp]
  expect(s.run(review({ verdict: 'supported', papers: reassessed }))).toMatchObject(conflict)
  expect(s.run(review({ verdict: 'supported', change, papers: [first, independent, followUp] }))).toMatchObject(conflict)
  expect(s.run(review({ verdict: 'supported', change, papers: reassessed }))).toMatchObject({
    status: 'reviewed', assessments: [{ synthesis: { supports: 3, incomparable: 1, conflict: false } }],
  })
})

test('preprint families are grouped from the originals even when the model omits IDs, but citations stay version-specific', () => {
  const s = session()
  s.run({ ...plan, purpose: 'literature' })
  const arxiv = '2409.13740v2'
  function article(title: string, marker: string) {
    const quote = 'The held-out error was lower.'
    const body = [title, 'N. Writer', '2024', marker, 'Results', quote].join('\n')
    const { id } = s.tool('mcp__papers__read', { title }, data(title, body))
    return { id, quote, paper: { title, author: 'N. Writer', year: 2024 } }
  }
  const basis = article('Early observations', 'doi:10.48550/arXiv.2409.13740v1')
  const check = article('Final observations', 'arXiv:' + arxiv)
  expect(s.run(review({ basis, check }))).toMatchObject({ status: 'revise', issues: [{ code: 'dependent' }] })
  const cited = { ...check, paper: { title: check.paper.title, arxiv }, relation: 'supports' }
  expect(s.run(review({ verdict: 'inconclusive', limitation: 'Compare a second dataset.', papers: [
    { ...basis, relation: 'supports' }, cited,
  ] }))).toMatchObject({ status: 'partial', assessments: [{ synthesis: { groups: [[0, 1]], supports: 1 } }] })
  const show = studyPublicationFilter(s.rows as Message[])!
  const url = 'https://arxiv.org/abs/' + arxiv
  expect(show('References\n- Early observations ' + url)).toContain('unverified citation')
  for (const valid of ['arXiv:' + arxiv, url, '[Final observations](' + url + ')', '[arXiv:' + arxiv + '](' + url + ')']) {
    expect(show(valid)).toBe(valid)
  }
  for (const wrong of [url + '?q=other', url.replace('v2', 'v3'), 'arXiv:2409.13740', '[Early observations](' + url + ')',
    '[Final observations](https://other.invalid/abs/' + arxiv + ')', 'https://doi.org/10.48550/arXiv.' + arxiv,
    '[arXiv:2409.13740v1](' + url + ')']) {
    expect(show(wrong)).toContain('unverified citation')
  }
  expect(show('References\n- Final observations arXiv:' + arxiv))
    .toBe('References\n- (2024) 《Final observations》 ' + url + ' 〔reviewed body L6〕')
  s.tool('mcp__papers__read', { title: check.paper.title }, data(check.paper.title, 'Source changed.'))
  expect(s.run(review({ verdict: 'inconclusive', limitation: 'Recheck originals.', papers: [cited] })))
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

test.each([
  ['S', '2024-03-02T09:00Z', 'end', 'change.delta', 'revise'],
  ['S', '2024-03-02T09:00Z', 'end', 'threshold.matches', 'revise'],
  ['S', '2024-03-02T11:00+02:00', 'end', 'threshold.matches', 'revise'],
  ['S', '2024-03-02T06:00Z', 'start', 'threshold.matches', 'reviewed'],
  ['T', '2024-03-02T09:00Z', 'end', 'change.delta', 'reviewed'],
] as const)('window independence uses measured support at %s, %s (%s), on %s', (site, first, stamp, metric, expected) => {
  const s = session()
  s.run(plan)
  function interval(label: string, station: string, start: string, direction: string, value: number) {
    const end = new Date(Date.parse(start) + 12 * 3600000).toISOString().replace('.000Z', 'Z')
    const source = s.readTable(label, 'station,clock,rain\n' + station + ',' + start + ',' + value + '\n' + station + ',' + end + ',12')
    const quote = 'rain covers the ' + (direction === 'end' ? 'previous' : 'following') + ' 6 hours.'
    const id = s.tool('mcp__docs__get', { name: label }, data(label, quote)).id
    const result = s.run({ action: 'series', objective: 'a', source, windowProof: { id, quote },
      series: { time: 'clock', value: 'rain', stamp: direction, durationMinutes: 360, stepMinutes: 720,
        threshold: { op: 'gt', value: 1 }, change: { from: start, to: end } } })
    expect(result.status).toBe('computed')
    return { id: result.id, metric }
  }
  const basis = interval('alpha', 'S', '2024-03-02T00:00Z', 'start', 4)
  const check = interval('beta', site, first, stamp, 5)
  const result = s.run(review({ basis, check }))
  expect(result.status).toBe(expected)
  if (expected === 'revise') expect(result).toMatchObject({ issues: [expect.objectContaining({ code: 'dependent' })] })
})

test.each(['max.value', 'min.value', 'points.p0.value'])('different physical windows cannot verify %s', metric => {
  const s = session()
  s.run(plan)
  function measure(label: string, day: string, hours: number, stepMinutes = 720) {
    const start = day + 'T00:00Z', end = day + 'T12:00Z'
    const source = s.readTable(label, 'station,clock,rain\nS,' + start + ',4\nS,' + end + ',12')
    const quote = 'rain covers the following ' + hours + ' hours.'
    const id = s.tool('mcp__docs__get', { name: label }, data(label, quote)).id
    const result = s.run({ action: 'series', objective: 'a', source, windowProof: { id, quote },
      series: { time: 'clock', value: 'rain', stamp: 'start', durationMinutes: hours * 60, stepMinutes, at: [start] } })
    expect(result.status).toBe('computed')
    return metric === 'points.p0.value' ? { id: result.id, observation: { column: 'rain', utc: start, value: 4 } }
      : { id: result.id, metric }
  }
  const a = measure('alpha', '2024-03-02', 6)
  const b = measure('beta', '2024-03-03', 12)
  const c = measure('gamma', '2024-03-04', 6, metric === 'points.p0.value' ? 360 : 720)
  expect(s.run(review({ basis: a, check: b }))).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  expect(s.run(review({ basis: a, check: c }))).toMatchObject({ status: 'reviewed' })
})

test('a distinct series state coexists with a previous measurement, a correction only retires overlapping support', () => {
  const s = session()
  s.run(plan)
  const source = s.readTable('values', [
    'station,clock,flux',
    'A,2024-03-01T00:00Z,3', 'B,2024-03-01T00:00Z,7',
    'A,2024-03-01T01:00Z,4', 'B,2024-03-01T02:00Z,8',
  ].join('\n'))
  const measure = (station: string, stepMinutes: number) => s.run({ action: 'series', objective: 'a', source,
    series: { time: 'clock', value: 'flux', stamp: 'instant', stepMinutes,
      where: [{ column: 'station', equals: station }] } })
  const basis = (id: unknown) => ({ id, metric: 'max.value' })
  const check = (id: unknown) => s.run(review({ verdict: 'inconclusive', limitation: 'One instrument.', basis: basis(id) }))
  const a = measure('A', 60), b = measure('B', 120)
  expect(a.status).toBe('computed')
  expect(b.status).toBe('computed')
  expect(check(a.id)).toMatchObject({ status: 'partial', assessments: [{ links: [{ value: 4 }] }] })
  expect(check(b.id)).toMatchObject({ status: 'partial', assessments: [{ links: [{ value: 8 }] }] })
  // Changing cadence on the same station supersedes its earlier derivations only.
  const changed = measure('B', 60)
  expect(changed).toMatchObject({ status: 'computed', statistics: { missingSteps: 1 } })
  expect(s.inspect()).toMatchObject({ recheck: { objectives: ['a'] } })
  expect(check(b.id)).toMatchObject({ status: 'revise', issues: [expect.objectContaining({ code: 'objective' })] })
  expect(check(a.id).status).toBe('partial')
  expect(check(changed.id).status).toBe('partial')
  expect(s.run(review({ basis: basis(a.id), check: basis(changed.id) })).status).toBe('revise')
})

test('a scoped diagnostic reports its sample and preserves original row references without promoting selection metadata', () => {
  const s = session()
  s.run({ ...plan, objectives: [{ ...plan.objectives[0], matchFields: true }] })
  const source = s.readTable('signals', 'station,clock,x,y\nO,2024-03-01T06:00Z,10,1\nP,2024-03-01T06:00Z,4,2')
  const where = [{ column: 'station', equals: 'P' }]
  const result = s.run({ action: 'series', objective: 'a', source, series: { where,
    time: 'clock', value: 'x', at: ['2024-03-01T06:00Z'], combine: { column: 'y', operation: 'difference' },
    stamp: 'instant', stepMinutes: 60 } })
  expect(result).toMatchObject({ status: 'computed', scope: 'diagnostic', statistics: { rows: 1,
    points: { p0: { value: 4, row: 2 } }, combined: { value: 2 } },
    settings: { selection: { conditions: where, matchedRows: 1, totalRows: 2 } } })
  const partial = (metric: string) => s.run(review({ verdict: 'inconclusive', limitation: 'One sample.',
    basis: { id: result.id, metric } }))
  expect(partial('combined.value').status).toBe('partial')
  expect(partial('selection.matchedRows').status).toBe('revise')
  expect(partial('rows').status).toBe('revise')
})

test.each([
  ['gt', 4, 1, 'supported', 'reviewed'],
  ['gt', 4, -1, 'supported', 'revise'],
  ['gt', 4, -1, 'refuted', 'revise'],
  ['gt', -4, 0, 'refuted', 'reviewed'],
  ['gte', 0, 1, 'supported', 'reviewed'],
  ['lte', 0, 4, 'supported', 'revise'],
  ['lt', -2, -1, 'refuted', 'revise'],
] as const)('a planned criterion %s 0 checks signed changes %i and %i before %s', (op, first, second, verdict, expected) => {
  const s = session()
  const criterion = { metric: 'change.delta', op, value: 0 }
  expect(s.run({ ...plan, objectives: [{ ...plan.objectives[0], criterion }] }).status).toBe('planned')
  const basis = measuredChange(s, 'first', 1, first)
  const check = measuredChange(s, 'second', 2, second)
  const result = s.run(review({ basis, check, verdict, claim: 'Both samples were checked.' }))
  expect(result.status).toBe(expected)
  if (expected === 'revise') {
    expect(result).toMatchObject({ issues: [expect.objectContaining({ code: 'conflict' })] })
    expect(s.run(review({ basis, check, verdict: 'inconclusive', limitation: 'The result needs interpretation.' })).status).toBe('partial')
  }
})

function measuredChange(s: ReturnType<typeof session>, file: string, day: number, delta: number) {
  const from = '2024-02-0' + day + 'T00:00Z'
  const to = '2024-02-0' + day + 'T01:00Z'
  const source = s.readTable(file, 'clock,v\n' + from + ',10\n' + to + ',' + (10 + delta))
  const result = s.run({ action: 'series', objective: 'a', source,
    series: { time: 'clock', value: 'v', stamp: 'instant', stepMinutes: 60, change: { from, to } } })
  expect(result.status).toBe('computed')
  return { id: result.id, metric: 'change.delta' }
}

test('a planned criterion cannot move, switch scores or silently drop a contradictory case', () => {
  const s = session()
  const criterion = { metric: 'change.delta', op: 'gt', value: 1 }
  const goal = { ...plan.objectives[0], criterion }
  const start = { ...plan, objectives: [goal] }
  expect(s.run({ ...start, purpose: 'literature' }).status).toBe('revise')
  expect(s.run(start).status).toBe('planned')
  const basis = measuredChange(s, 'alpha', 1, 2)
  const check = measuredChange(s, 'beta', 2, 3)
  const positive = { verdict: 'supported', claim: 'The changes exceeded the planned minimum.', basis, check }
  expect(s.run(review({ ...positive, check: { ...check, metric: 'max.value' } }))).toMatchObject({
    status: 'revise', issues: expect.arrayContaining([expect.objectContaining({ code: 'conflict' })]),
  })
  measuredChange(s, 'gamma', 3, 1)
  expect(s.run({ ...plan, objectives: [{ ...goal, criterion: { ...criterion, value: 0 } }] }).status).toBe('revise')
  expect(s.run(review(positive))).toMatchObject({
    status: 'revise', issues: expect.arrayContaining([expect.objectContaining({ code: 'conflict' })]),
  })
})

test('a criterion must refer to an outcome, not a parameter, ordinal or request slot', () => {
  for (const metric of ['threshold.value', 'durationMinutes', 'max.first.row', 'points.p0.value']) {
    const criterion = { metric, op: 'gt', value: 0 }
    expect(session().run({ ...plan, objectives: [{ ...plan.objectives[0], criterion }] }).status).toBe('revise')
  }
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
  expect(s.run({ action: 'inspect', source: result.id }).status).toBe('unavailable')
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

test('raw point arithmetic under a physical objective cannot become a score, even after alignment', () => {
  const s = session()
  s.run({ ...plan, objectives: [{ ...plan.objectives[0], matchFields: true }] })
  const utc = '2024-03-02T12:00Z'
  const source = s.readTable('field', 'stamp,ref,model\n2024-03-02T11:00Z,2,3\n' + utc + ',7,4')
  const series = { time: 'stamp', value: 'model', stepMinutes: 60, stamp: 'instant', at: [utc],
    combine: { column: 'ref', operation: 'difference' } }
  const request = { action: 'series', objective: 'a', source, series }
  const analyze = { action: 'analyze', objective: 'a', source, columns: { reference: 'ref', estimate: 'model' } }
  const point = s.run(request)
  expect(point).toMatchObject({ status: 'computed', scope: 'diagnostic',
    statistics: { combined: { value: -3 }, points: { p0: { row: 2, value: 4 } } },
    settings: { combine: { left: 4, right: 7 } } })
  expect(Object.keys(point.statistics as object).sort()).toEqual(['combined', 'points'])
  const basis = { id: point.id, metric: 'combined.value', value: -3 }
  const limited = review({ basis, verdict: 'inconclusive', claim: 'The two recorded values differ.',
    limitation: 'Check the sampling footprints before using this difference for verification.' })
  const copy = structuredClone(s.rows)
  const row = copy.at(-1) as { toolUseResult: { scope?: string }, message: { content: { content: string }[] } }
  delete row.toolUseResult.scope
  row.message.content[0]!.content = JSON.stringify(row.toolUseResult)
  expect(runStudyAction(studyInput.parse(limited), copy as Message[]).status).toBe('revise')
  expect(s.run({ action: 'inspect', source: point.id })).toMatchObject({ calculation: {
    id: point.id, scope: 'diagnostic', support: { value: 'model',
      combine: { column: 'ref', operation: 'difference', left: 4, right: 7 } }, statistics: point.statistics,
  }, omitted: [], next: expect.stringContaining('inconclusive') })
  expect(s.inspect()).toMatchObject({ pendingComparisons: ['a'],
    receipts: expect.arrayContaining([expect.objectContaining({ id: point.id, scope: 'diagnostic' })]) })
  expect(s.run(limited)).toMatchObject({ status: 'partial', assessments: [{ links: [
    { via: 'calculation', scope: 'diagnostic', metric: basis.metric, value: -3 },
  ] }] })
  expect(s.run(analyze)).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  expect(s.run({ ...compare({ space: { support: 'station', id: 'Elsewhere' } }), source }).status).toBe('conditional')
  expect(s.run(limited)).toMatchObject({ status: 'revise', issues: [{ code: 'objective' }] })
  expect(s.run(request)).toMatchObject({ status: 'computed', scope: 'diagnostic' })
  expect(s.run(analyze).status).toBe('revise')
  expect(s.run({ ...compare(), source }).status).toBe('compatible')
  const fresh = s.run(request)
  expect(fresh).toMatchObject({ id: point.id, scope: 'diagnostic' })
  const replay = s.compute(source, JSON.stringify({ sourceHash: fresh.sourceHash, metric: basis.metric, value: -3 }))
  expect(s.run({ ...trial(replay.id), reproduce: { id: fresh.id, metric: basis.metric } }))
    .toMatchObject({ status: 'revise', issues: [{ code: 'execution' }] })
  const check = s.calculate('A separate run rejected the claim.', 'holdout')
  for (const links of [{ basis, check }, { basis: check, check: basis }]) {
    expect(s.run(review(links))).toMatchObject({ status: 'revise',
      issues: expect.arrayContaining([expect.objectContaining({ code: 'alignment' })]) })
  }
  expect(s.run(analyze)).toMatchObject({ status: 'computed', statistics: { paired: { mae: 2 } } })
})

test('a disputed comparison offers exact diagnostic links for correction without treating them as independent scores', () => {
  const s = session()
  s.run({ ...plan, objectives: [{ ...plan.objectives[0], matchFields: true }] })
  const source = s.readTable('wind', 'clock,x,y\n2024-03-02T11:00Z,5,9\n2024-03-02T12:00Z,7,2')
  const observe = (utc: string) => s.run({ action: 'series', objective: 'a', source, series: {
    time: 'clock', stamp: 'instant', stepMinutes: 60, value: 'x', at: [utc],
    combine: { column: 'y', operation: 'difference' },
  } })
  const before = observe('2024-03-02T11:00Z')
  const after = observe('2024-03-02T12:00Z')
  const link = (id: unknown) => ({ id, metric: 'combined.value' })
  const basis = link(after.id), check = link(before.id)
  const proposed = s.run(review({ basis, check }))
  expect(proposed).toMatchObject({ status: 'revise', issues: expect.arrayContaining([
    expect.objectContaining({ code: 'dependent' }), expect.objectContaining({ code: 'alignment' }),
  ]), repairs: [{ objective: 'a', calculations: [], diagnostics: [
    { row: 2, link: basis, operation: 'difference' }, { row: 1, link: check, operation: 'difference' },
  ] }] })
  expect(JSON.stringify(proposed.repairs)).not.toMatch(/clock|2024-03|wind|,x,y|5,9/)
  const limited = { basis, check, verdict: 'inconclusive', limitation: 'One sample with a reversal. Measure another site.' }
  expect(s.run(review(limited))).toMatchObject({ status: 'partial', assessments: [{ links: [
    { id: after.id, value: 5, scope: 'diagnostic' }, { id: before.id, value: -4, scope: 'diagnostic' },
  ] }] })
  s.readTable('wind', 'clock,x,y\n2024-03-02T11:00Z,5,1\n2024-03-02T12:00Z,6,8')
  const expired = s.run(review(limited))
  expect(expired.status).toBe('revise')
  expect(JSON.stringify(expired.repairs)).not.toContain(String(after.id))
  expect(JSON.stringify(expired.repairs)).not.toContain(String(before.id))
})

test('mistyped evidence IDs lead to a bounded fresh review with suggestions for the same goal only', () => {
  const s = session()
  s.run({ ...plan, objectives: [...plan.objectives, { ...plan.objectives[0], id: 'b' }] })
  const source = s.readTable('private-site', 'rain,model\n2,5\n3,8')
  const score = (objective: string) => s.run({ action: 'analyze', objective, source,
    columns: { reference: 'rain', estimate: 'model' } })
  const a = score('a'), b = score('b')
  const claim = { verdict: 'inconclusive', claim: 'Uncertain difference.', limitation: 'No second sample.' }
  const row = (id: string, reference: unknown) => ({ ...claim, id, basis: { id: reference, metric: 'paired.mae' } })
  const input = (id: unknown) => ({ action: 'review', assessments: [row('a', id), row('b', b.id)] })
  const typo = 'private-site/' + String(a.id).slice(0, -1)
  const request = input(typo)
  expect(studyInput.safeParse(request).success).toBe(false)
  expect(ResearchStudyTool.inputJSONSchema).toMatchObject({ properties: { assessments: {
    items: { properties: { basis: { properties: { id: { pattern: '^[a-f0-9]{24}$' } } } } },
  } } })
  const parsed = ResearchStudyTool.inputSchema.parse(request)
  const result = runStudyAction(parsed, s.rows as Message[])
  expect(result).toMatchObject({ status: 'revise', restart: { reason: 'references', required: ['a', 'b'] },
    issues: [{ code: 'source', objective: 'a', link: 'basis' }],
    repairs: [{ objective: 'a', calculations: [{ id: a.id, metrics: expect.arrayContaining(['paired.mae']) }] }] })
  expect(result).not.toHaveProperty('repair')
  expect(JSON.stringify(result)).not.toContain(String(b.id))
  expect(JSON.stringify(result)).not.toContain('private-site')
  expect(JSON.stringify(result)).not.toContain('rain,model')
  s.record('ResearchStudy', request, JSON.stringify(result), false, result)
  expect(s.run(input(a.id))).toMatchObject({ status: 'partial' })
  for (const id of ['x'.repeat(129), null, { id: a.id }]) {
    expect(ResearchStudyTool.inputSchema.safeParse(input(id)).success).toBe(false)
  }
  expect(ResearchStudyTool.inputSchema.safeParse({ ...input(a.id), resume: 'typo' }).success).toBe(false)
  expect(ResearchStudyTool.inputSchema.safeParse({ action: 'analyze', objective: 'a', source: 'typo',
    columns: { reference: 'rain', estimate: 'model' } }).success).toBe(false)
})

test('a diagnostic only handles one instant on the bound original, respecting metadata and event scope', () => {
  const s = session()
  const utc = '2020-04-03T12:00Z'
  const series = { time: 'stamp', value: 'a', stepMinutes: 60, stamp: 'instant', at: [utc],
    combine: { column: 'b', operation: 'sum' } }
  s.run(plan)
  const source = s.readTable('timed', 'stamp,a,b\n' + utc + ',1,2')
  const request = { action: 'series', objective: 'a', source, series }
  const original = s.run(request)
  expect(original).not.toHaveProperty('scope')
  s.run({ ...compare(), source })
  expect(s.run(request).id).not.toBe(original.id)
  const other = s.readTable('other', 'stamp,a,b\n' + utc + ',7,4')
  expect(s.run({ ...request, source: other })).toMatchObject({ status: 'revise', issues: [{ code: 'source' }] })
  for (const change of [{ combine: undefined }, { threshold: { op: 'gte', value: 1 } },
    { change: { from: '2020-04-03T11:00Z', to: utc } }]) {
    expect(s.run({ ...request, series: { ...series, ...change } })).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  }
  const local = s.readTable('unzoned', 'stamp,a,b\n2020-04-03 12:00,1,2')
  s.run({ ...compare(), source: local })
  expect(s.run({ ...request, source: local, series: { ...series, zone: 'Z' } }))
    .toMatchObject({ status: 'revise', issues: [{ code: 'alignment', advice: expect.stringContaining('offset') }] })
  const event = session()
  event.run(weather())
  const grid = event.readTable('raw', 'stamp,a,b\n' + utc + ',3,2')
  expect(event.run({ ...request, source: grid })).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
})

test('a derived number is recalculated from the original pair and remains dependent on either operand', () => {
  const s = session()
  s.run(plan)
  const utc = '2022-08-03T15:00Z'
  const table = 'utc,supply,demand,flag\n' + utc + ',4,2,A\n2022-08-03T16:00Z,5,0,X'
  const source = s.tool('mcp__docs__get', { name: 'sample' }, data('sample', table)).id
  const series = { time: 'utc', value: 'supply', at: [utc], stepMinutes: 60, stamp: 'instant',
    combine: { column: 'demand', operation: 'ratio' }, quality: { column: 'flag', allow: ['A'] } }
  const request = { action: 'series', objective: 'a', source, series }
  const output = s.run(request)
  expect(output).toMatchObject({ status: 'computed', statistics: { combined: { operation: 'ratio', value: 2 } } })
  const basis = { id: output.id, metric: 'combined.value', value: 2 }
  const partial = review({ basis, verdict: 'inconclusive', limitation: 'One point.', claim: 'The ratio was two.' })
  for (const part of ['statistics', 'settings']) {
    const copy = structuredClone(s.rows)
    const row = copy.at(-1) as { toolUseResult: { settings: { combine: { right: number } }, statistics: { combined: { value: number } } }, message: { content: { content: string }[] } }
    if (part === 'settings') row.toolUseResult.settings.combine.right = 1
    else row.toolUseResult.statistics.combined.value = 4
    row.message.content[0]!.content = JSON.stringify(row.toolUseResult)
    expect(runStudyAction(studyInput.parse(partial), copy as Message[])).toMatchObject({ status: 'revise' })
  }
  const same = s.tool('mcp__docs__get', { name: 'short' }, data('short', 'demand,utc\n2.0,2022-08-03T17:00+02:00'))
  expect(s.run(review({ basis, check: { id: same.id, quote: '2.0,2022-08-03' } })))
    .toMatchObject({ status: 'revise', issues: [{ code: 'dependent' }] })
  expect(s.run(partial)).toMatchObject({ status: 'partial', assessments: [{ links: [
    { via: 'calculation', metric: 'combined.value', value: 2 },
  ] }] })
  expect(s.run(review({ basis: { id: output.id, observation: { column: 'supply', utc, value: 2 } },
    verdict: 'inconclusive', limitation: 'One point.' }))).toMatchObject({ status: 'revise' })
  const second = { ...series, value: 'demand', combine: undefined }
  s.run({ ...request, series: second })
  expect(s.run(partial)).toMatchObject({ status: 'partial' })
  s.run({ ...request, series: { ...second, quality: { column: 'flag', allow: ['A', 'X'] } } })
  expect(s.run(partial)).toMatchObject({ status: 'revise', issues: [{ code: 'objective', link: 'basis' }] })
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
    { id: first.id, via: 'observation', metric: 'points.p0.value', row: 1, utc: '2017-05-01T00:00:00.000Z', value: 4 },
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
  expect(s.inspect().receipts[0]!.id).toBe(receiptId.parse(result.id))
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

function revisedStudy() {
  const s = session()
  s.run({ ...plan, deliverable: 'document', objectives: ['rain', 'wind'].map(id => ({ ...plan.objectives[0], id })) })
  const compute = (objective: string, body: string) => {
    const source = s.readTable(objective, body)
    const result = s.run({ action: 'analyze', source, objective, columns: { reference: 'ref', estimate: 'model' } })
    expect(result.status).toBe('computed')
    return { id: String(result.id), metric: 'paired.mae' }
  }
  let rain = compute('rain', text)
  const wind = compute('wind', text.replace('3,6', '3,7'))
  const update = () => { rain = compute('rain', text.replace('3,6', '3,8')) }
  const save = (name: string, body: string) => {
    const path = '/reports/' + name + '.md'
    const write = s.tool('Write', { file_path: path, content: body }, 'Created a file').id
    const read = s.readScript(path, body)
    return { write, read }
  }
  const check = (extra = {}) => s.run({ action: 'review', assessments: [
    { id: 'rain', basis: rain }, { id: 'wind', basis: wind },
  ].map(row => ({ ...row, claim: 'One comparison.', verdict: 'inconclusive', limitation: 'Missing a second sample.' })), ...extra })
  return { ...s, check, save, update, wind }
}

test('a checked report cannot silently switch to corrected evidence when its own bytes stay the same', () => {
  const s = revisedStudy()
  const old = s.save('combined', 'Private description from an earlier analysis')
  expect(s.check()).toMatchObject({ status: 'partial', readBack: 1 })
  s.readTable('unrelated', text)
  s.readTable('unrelated', text.replace('3,6', '3,9'))
  s.readTable('rain', text)
  expect(s.inspect()).not.toHaveProperty('recheck')
  expect(s.check()).toMatchObject({ status: 'partial', readBack: 1 })
  s.update()
  const inspection = s.inspect()
  expect(inspection).toMatchObject({ recheck: { objectives: ['rain'], reports: [old.write] } })
  expect(inspection.receipts).toContainEqual(expect.objectContaining({ id: s.wind.id, usable: true }))
  for (const result of [s.check(), s.check({ deliveries: [old] })]) {
    expect(result).toMatchObject({ status: 'revise', issues: [expect.objectContaining({ code: 'delivery' })] })
    expect(JSON.stringify(result)).not.toMatch(/Private description|earlier analysis|\/reports|\.csv/)
  }
  expect(s.check({ deliveries: [] })).toMatchObject({ status: 'partial', readBack: 0 })
  expect(s.check().status).toBe('revise')
  s.save('combined', 'Recomputed summary')
  expect(s.check()).toMatchObject({ status: 'partial', readBack: 1 })
  expect(s.inspect()).not.toHaveProperty('recheck')
})

test('a correction between writing and first review needs a new report, even when the old one was never registered', () => {
  const s = revisedStudy()
  const early = s.save('draft', 'Old analysis without an attached review')
  const other = { ...s.save('separate', 'Independent wind analysis'), objectives: ['wind'] }
  s.update()
  expect(s.check({ deliveries: [early] })).toMatchObject({ status: 'revise', issues: [{ code: 'delivery' }] })
  expect(s.check({ deliveries: [other] })).toMatchObject({ status: 'partial', readBack: 1 })
  expect(s.inspect()).toMatchObject({ recheck: { reports: [early.write] } })
  const current = s.save('draft', 'Independent reanalysis')
  s.readTable('rain', text.replace('3,6', '3,8'))
  expect(s.check({ deliveries: [current] })).toMatchObject({ status: 'partial', readBack: 1 })
})

test('only reports linked to the corrected objective lose delivery eligibility', () => {
  const s = revisedStudy()
  const rain = { ...s.save('rain', 'Precipitation summary'), objectives: ['rain'] }
  const wind = { ...s.save('wind', 'Wind speed summary'), objectives: ['wind'] }
  for (const objectives of [['unknown'], ['wind', 'wind']]) {
    expect(s.check({ deliveries: [{ ...wind, objectives }] })).toMatchObject({ status: 'revise', issues: [{ code: 'delivery' }] })
  }
  expect(s.check({ deliveries: [rain, wind] })).toMatchObject({ status: 'partial', readBack: 2 })
  s.update()
  expect(s.inspect()).toMatchObject({ recheck: { objectives: ['rain'], reports: [rain.write] } })
  expect(s.check({ deliveries: [wind] })).toMatchObject({ status: 'partial', readBack: 1 })
  expect(s.check({ deliveries: [{ ...rain, objectives: ['wind'] }] }).status).toBe('revise')
  const fixed = { ...s.save('rain', 'Updated precipitation summary'), objectives: ['rain'] }
  expect(s.check({ deliveries: [fixed, wind] })).toMatchObject({ status: 'partial', readBack: 2 })
  expect(s.inspect()).not.toHaveProperty('recheck')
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
    assessments: [{ links: [{ id: basis.id, via: 'paper', line: 8, endLine: 8 }, { id: check.id, via: 'paper', line: 8, endLine: 8 }] }],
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

test('a source number is not promoted by an unrelated calculation and an asserted value must match its own metric', () => {
  const s = session()
  s.run(plan)
  const source = s.readTable('estimates', text)
  const lookup = s.readTable('archive', 'station,reported\nweather,54.812')
  const observed = { id: lookup, quote: 'weather,54.812' }
  const assess = (basis: object) => s.run(review({
    verdict: 'inconclusive', basis, limitation: 'Check the method with new observations.',
  }))
  const score = s.run({ action: 'analyze', objective: 'a', source, columns: { reference: 'ref', estimate: 'model' } })
  expect(assess(observed)).toMatchObject({
    status: 'partial', assessments: [{ links: [{ id: lookup, via: 'excerpt' }] }],
  })
  const key = { id: score.id, metric: 'paired.mae' }
  expect(assess({ ...key, value: 2 })).toMatchObject({
    status: 'partial', assessments: [{ links: [{ ...key, value: 2, via: 'calculation' }] }],
  })
  for (const bad of [{ ...key, value: 0 }, { ...key, value: 2.001 }, { ...observed, value: 54.812 }]) {
    const result = assess(bad)
    expect(result).toMatchObject({ status: 'revise', issues: [{ code: 'quote', link: 'basis' }] })
    expect(JSON.stringify(result)).not.toMatch(/54\.812|weather|archive|2\.001/)
  }
})

test('inspect keeps a predeclared aggregate metric and exposes missing fields without making another observation', () => {
  const s = session()
  const criterion = { metric: 'aggregate.diagnostics.estimate.maxAbsoluteError', op: 'lt', value: 1 }
  s.run({ ...plan, objectives: [{ ...plan.objectives[0], criterion }] })
  const body = ['month,x,y', ...Array.from({ length: 12 }, (_, i) =>
    '2020-' + String(i + 1).padStart(2, '0') + ',1,' + (i + 1))].join('\n')
  const source = s.readTable('monthly', body)
  const time = { column: 'month', cadence: 'month', aggregate: 'year', reduction: 'mean' }
  const score = s.run({ action: 'analyze', objective: 'a', source, columns: { reference: 'x', estimate: 'y' }, time })
  expect(score.status).toBe('computed')
  const page = s.run({ action: 'inspect', source: score.id })
  expect(page).toMatchObject({ calculation: { id: score.id, criterion, support: { time }, statistics: {
    valid: 12, aggregate: { valid: 1, diagnostics: { estimate: { maxAbsoluteError: 5.5 } } },
  } } })
  expect(page.omitted).toContain('diagnostics')
  expect(page.omitted).not.toContain('aggregate.diagnostics')
  const same = { id: score.id, metric: criterion.metric }
  expect(s.run(review({ basis: same, check: same }))).toMatchObject({ status: 'revise' })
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

test('correcting an explicitly shared comparison retires only its dependent scores and reports', () => {
  const s = session()
  const objectives = ['rain', 'support', 'wind'].map(id => ({ ...plan.objectives[0], id, matchFields: true }))
  s.run({ ...plan, objectives, deliverable: 'document' })
  const source = s.readTable('station', 'ref,model,obs,gust\n1,2,5,8\n3,6,6,9')
  const rain = { ...field, variable: 'rainfall_rate', unit: 'mm/h' }
  const common = { action: 'compare', source, objective: 'rain', alsoFor: ['support'], comparison: { left: rain, right: rain } }
  const evaluate = (objective: string, extra = {}) => s.run({
    action: 'analyze', source, objective, columns: { reference: 'ref', estimate: 'model' }, ...extra,
  })
  s.run(common)
  const primary = evaluate('rain'), secondary = evaluate('support')
  // The same source can independently contain another physical quantity.
  const wind = { ...field, variable: 'wind_gust' }
  const independent = evaluate('wind', { comparison: { left: wind, right: wind }, columns: { reference: 'obs', estimate: 'gust' } })
  for (const score of [primary, secondary, independent]) expect(score.status).toBe('computed')
  const save = (name: string) => {
    const file_path = '/reports/' + name + '.md'
    const content = 'Summary of ' + name
    const write = s.tool('Write', { file_path, content }, 'Created a file').id
    return { write, read: s.readScript(file_path, content), objectives: [name] }
  }
  const related = save('support'), other = save('wind')
  const check = (rain = primary, support = secondary, deliveries = [related, other]) =>
    s.run({ action: 'review', deliveries, assessments: [rain, support, independent].map((score, i) => ({
      id: objectives[i]!.id, claim: 'One comparison.', verdict: 'inconclusive',
      limitation: 'Missing a second sample.', basis: { id: score.id, metric: 'paired.mae' },
    })) })
  expect(check()).toMatchObject({ status: 'partial', readBack: 2 })
  s.run(common)
  expect(s.inspect()).not.toHaveProperty('recheck')
  const revised = { ...rain, end: '2024-03-03T12:00Z' }
  const comparison = { left: revised, right: revised }
  s.run({ ...common, alsoFor: undefined, comparison })
  expect(s.inspect()).toMatchObject({
    pendingComparisons: ['support'], recheck: { objectives: ['rain', 'support'], reports: [related.write] },
  })
  expect(evaluate('support')).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  const replacement = evaluate('rain')
  expect(replacement.id).not.toBe(primary.id)
  const restored = evaluate('support', { comparison })
  expect(check(replacement, restored)).toMatchObject({ status: 'revise', issues: [{ code: 'delivery' }] })
  expect(check(replacement, restored, [other])).toMatchObject({ status: 'partial', readBack: 1 })
})

test('a changed external alignment cannot resurrect a score or a report written before first review', () => {
  const s = session()
  s.run({ ...plan, deliverable: 'document' })
  const source = s.readTable('wind', text)
  const analysis = { action: 'analyze', objective: 'a', source, columns: { reference: 'ref', estimate: 'model' } }
  s.run({ ...compare(), source })
  const initial = s.run(analysis)
  const file_path = '/report.md', content = 'The original window was checked'
  const write = s.tool('Write', { file_path, content }, 'Created a file').id
  const read = s.readScript(file_path, content)
  const changed = { ...field, end: '2024-03-03T12:00Z' }
  s.run({ ...compare(), source, comparison: { left: changed, right: changed } })
  const next = s.run(analysis)
  expect(next.status).toBe('computed')
  expect(next.id).not.toBe(initial.id)
  const current = s.inspect()
  expect(current.receipts).toContainEqual(expect.objectContaining({ id: initial.id, usable: false }))
  expect(current).toMatchObject({ recheck: { reports: [write] } })
  const row = review({ verdict: 'inconclusive', limitation: 'Only one comparison.', basis: { id: next.id, metric: 'paired.mae' } })
  expect(s.run({ ...row, deliveries: [{ write, read }] })).toMatchObject({ status: 'revise', issues: [{ code: 'delivery' }] })
  expect(s.run({ ...row, deliveries: [] })).toMatchObject({ status: 'partial', readBack: 0 })
})

test('a clock correction retires the draft produced between two observations of the same series', () => {
  const s = session()
  s.run({ ...plan, deliverable: 'document' })
  const source = s.readTable('flux', 'clock,flux\n2024-03-01T00:00Z,3\n2024-03-01T02:00Z,4')
  const measure = (stepMinutes: number) => s.run({ action: 'series', objective: 'a', source,
    series: { time: 'clock', value: 'flux', stamp: 'instant', stepMinutes } })
  expect(measure(120)).toMatchObject({ status: 'computed', statistics: { missingSteps: 0 } })
  const file_path = '/clock.md', content = 'No gaps in the recorded series'
  const write = s.tool('Write', { file_path, content }, 'Created a file').id
  s.readScript(file_path, content)
  expect(measure(60)).toMatchObject({ status: 'computed', statistics: { missingSteps: 1 } })
  expect(s.inspect()).toMatchObject({ recheck: { reports: [write] } })
})

test('ordinary physical scores check selected valid and issue keys against distinct UTC roles', () => {
  const end = '2024-01-02T00:00Z', issuedAt = '2024-01-01T18:00Z'
  function score(key: string, rows: string[], extra = {}, keys = ['station', key]) {
    const s = session()
    s.run({ ...plan, objectives: [{ ...plan.objectives[0], matchFields: true }] })
    const source = s.readTable('wind', ['station,' + key + ',ref,model', ...rows].join('\n'))
    const obs = { ...field, kind: 'observation', end, ...extra }
    return s.run({ action: 'analyze', objective: 'a', source,
      comparison: { left: obs, right: { ...obs, kind: 'forecast', issuedAt, leadHours: 6 } },
      columns: { reference: 'ref', estimate: 'model', keys } })
  }
  const valid = ['01,2024-01-02T08:00+08:00,4,5', '1,' + end + ',6,9']
  const issued = ['A,' + issuedAt + ',4,5', 'B,2024-01-02T02:00+08:00,6,9']
  const mismatch = { status: 'revise', issues: [{ code: 'coverage' }] }
  expect(score('valid_time', issued)).toMatchObject(mismatch)
  expect(score('起报时间', valid)).toMatchObject(mismatch)
  expect(score('預報起報時間', valid)).toMatchObject(mismatch)
  expect(score('forecast_reference_time', issued)).toMatchObject({ status: 'computed' })
  expect(score('有效时刻', valid)).toMatchObject({ status: 'computed' })
  expect(score('issueTime', issued)).toMatchObject({ status: 'computed' })
  expect(score('valid_time', [valid[0]!, '01,' + end + ',6,9'])).toMatchObject(mismatch)
  expect(score('valid_time', [valid[0]!, 'B,2024-01-02T00:00,6,9'])).toMatchObject(mismatch)
  // A station label, a generic identifier and an unselected timestamp are not an assertion of valid time.
  expect(score('site_code', ['A,1002,4,5', 'B,1003,6,9'])).toMatchObject({ status: 'computed' })
  expect(score('issue_time', valid, {}, ['station'])).toMatchObject({ status: 'computed' })
  const range = { start: '2024-01-01T23:00Z' }
  expect(score('validTime', valid, range)).toMatchObject(mismatch)
  expect(score('validTime', [valid[0]!, 'B,2024-01-01T23:00Z,6,9'], range)).toMatchObject({ status: 'computed' })
})

test('ordinary scores retain the comparison in force for each calculation, including different metrics', () => {
  function compareCases(changes: object, forecast = {}, metric = 'paired.rmse', initial = {}) {
    const s = session()
    s.run({ ...plan, objectives: [{ ...plan.objectives[0], matchFields: true }] })
    const columns = { reference: 'ref', estimate: 'model', keys: ['site'] }
    const score = (day: string, change: object, right: object) => {
      const source = s.readTable(day, 'site,ref,model\nA,3,' + day + '\nB,5,7')
      const obs = { ...field, kind: 'observation', end: '2024-04-' + day + 'T12:00Z',
        space: { support: 'station', id: 'network-' + day }, ...change }
      const comparison = { left: obs, right: { ...obs, kind: 'forecast', issuedAt: '2024-04-' + day + 'T00:00Z', ...right } }
      // Restore the separate compare as well as the inline one. The second must not relabel the first.
      if (day === '11') expect(s.run({ action: 'compare', source, objective: 'a', comparison }).status).toBe('compatible')
      const result = s.run({ action: 'analyze', objective: 'a', source, columns, ...(day !== '11' && { comparison }) })
      expect(result.status).toBe('computed')
      return result.id
    }
    const basis = { id: score('11', initial, {}), metric: 'paired.rmse' }
    const check = { id: score('12', changes, forecast), metric }
    return s.run(review({ basis, check, verdict: 'supported', claim: 'The wind error recurs.' }))
  }
  const mismatch = { status: 'revise', issues: [{ code: 'alignment' }] }
  expect(compareCases({ variable: 'air_pressure', unit: 'hPa' })).toMatchObject(mismatch)
  expect(compareCases({ variable: 'eastward_wind' }, {}, 'paired.mae')).toMatchObject(mismatch)
  expect(compareCases({ unit: 'km/h' })).toMatchObject(mismatch)
  expect(compareCases({ level: { type: 'height', value: 2, unit: 'm' } })).toMatchObject(mismatch)
  expect(compareCases({ kind: 'reanalysis' })).toMatchObject(mismatch)
  expect(compareCases({ kind: undefined })).toMatchObject(mismatch)
  expect(compareCases({}, { kind: undefined, issuedAt: undefined })).toMatchObject(mismatch)
  expect(compareCases({}, { kind: undefined })).toMatchObject({ status: 'reviewed' })
  expect(compareCases({ space: { support: 'area', id: 'region' } })).toMatchObject(mismatch)
  expect(compareCases({ statistic: 'mean', start: '2024-04-12T06:00Z' })).toMatchObject(mismatch)
  expect(compareCases({ statistic: 'mean', start: '2024-04-12T06:00Z' }, {}, 'paired.mae',
    { statistic: 'mean', start: '2024-04-11T00:00Z' })).toMatchObject(mismatch)
  expect(compareCases({}, { issuedAt: '2024-04-12T06:00Z' })).toMatchObject(mismatch)
  expect(compareCases({ unit: 'm s-1', level: { type: 'height', value: 1000, unit: 'cm' } },
    { issuedAt: '2024-04-12T08:00+08:00' }, 'paired.mae')).toMatchObject({ status: 'reviewed' })
})

test('calendar reductions affect cited aggregate scores only, including replay without an objective label', () => {
  const s = session()
  s.run({ ...plan, objectives: [{ ...plan.objectives[0], matchFields: true }] })
  function annual(year: number, reduction: string) {
    const cells = Array.from({ length: 12 }, (_, i) =>
      year + '-' + String(i + 1).padStart(2, '0') + ',' + i + ',' + (i + year % 10))
    const source = s.readTable(String(year), ['valid_time,rain,estimate', ...cells].join('\n'))
    const amount = { ...field, variable: 'precipitation', unit: 'mm', level: { type: 'surface' },
      statistic: 'accumulation', start: year + '-01-01T00:00Z', end: (year + 1) + '-01-01T00:00Z',
      coverage: { valid: 12, expected: 12 } }
    const input = { action: 'analyze', objective: 'a', source, comparison: { left: amount, right: amount },
      columns: { reference: 'rain', estimate: 'estimate', keys: ['valid_time'] },
      time: { column: 'valid_time', cadence: 'month', aggregate: 'year', reduction } }
    const result = runStudyAction(studyInput.parse(input), s.rows as Message[])
    expect(result.status).toBe('computed')
    if (year === 2024) delete result.objective
    s.record('ResearchStudy', input, JSON.stringify(result), false, result)
    return result.id
  }
  const sum = annual(2024, 'sum'), mean = annual(2025, 'mean')
  const assess = (metric: string, other = metric) =>
    s.run(review({ basis: { id: sum, metric }, check: { id: mean, metric: other } }))
  expect(assess('aggregate.paired.mae')).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  expect(assess('aggregate.paired.mae', 'paired.rmse')).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  expect(assess('paired.mae')).toMatchObject({ status: 'reviewed' })
  const source = s.readTable('raw', 'station,rain,estimate\nA,3,6\nB,7,10')
  const amount = { ...field, variable: 'precipitation', unit: 'mm', level: { type: 'surface' },
    statistic: 'accumulation', start: '2023-01-01T00:00Z', end: '2023-01-02T00:00Z' }
  const raw = s.run({ action: 'analyze', objective: 'a', source, comparison: { left: amount, right: amount },
    columns: { reference: 'rain', estimate: 'estimate', keys: ['station'] } })
  expect(raw.status).toBe('computed')
  expect(s.run(review({ basis: { id: sum, metric: 'aggregate.paired.mae' }, check: { id: raw.id, metric: 'paired.mae' } })))
    .toMatchObject({ status: 'revise', issues: expect.arrayContaining([expect.objectContaining({ code: 'alignment' })]) })
  // Here both metrics are raw, but one measures monthly amounts and the other a day.
  expect(s.run(review({ basis: { id: sum, metric: 'paired.mae' }, check: { id: raw.id, metric: 'paired.mae' } })))
    .toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })

  function compareMonth(start: string, end: string) {
    const single = { ...amount, start, end }
    const result = s.run({ action: 'analyze', objective: 'a', source, comparison: { left: single, right: single },
      columns: { reference: 'rain', estimate: 'estimate', keys: ['station'] } })
    expect(result.status).toBe('computed')
    const metric = 'paired.mae'
    return s.run(review({ basis: { id: result.id, metric }, check: { id: sum, metric } }))
  }
  expect(compareMonth('2020-02-01T00:00Z', '2020-03-01T00:00Z')).toMatchObject({ status: 'reviewed' })
  // Same duration as the leap-month window, but shifted by one day.
  expect(compareMonth('2020-02-02T00:00Z', '2020-03-02T00:00Z'))
    .toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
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

test('analyze actually checks MAE on the same raw triples, preserves adverse order and distinguishes omissions from replication', () => {
  const s = session()
  s.run(plan)
  const body = 'obs,pred,control,q\nNA,5,7,A\n0,0,50,R\n0,0,NA,A\n0,NA,8,A\n10,16,7,A\n10,10,13,A\n10,10,8,A'
  const source = s.readTable('private', body)
  const columns = { reference: 'obs', estimate: 'pred', baseline: 'control', quality: { column: 'q', allow: ['A'] } }
  const score = s.run({ action: 'analyze', objective: 'a', source, columns })
  expect(score).toMatchObject({ status: 'computed', statistics: { valid: 3, missing: 3, qualityRejected: 1,
    paired: { mae: 2 }, baseline: { mae: 8 / 3 }, baselineReview: { skillSign: 'negative', independent: false } } })
  expect(score.next).toMatch(/MAE favors the estimate.+RMSE favors the baseline/)
  expect(score.next).toMatch(/MAE.+1 reversal.+1 tie.+first change at data row 6/)
  expect(score.next).toContain('same sample')
  expect(score.statistics).not.toHaveProperty('baselineReview.absolute')
  const expanded = s.run({ action: 'inspect', detail: 'full', source: score.id })
  expect((expanded.calculation as { statistics: unknown }).statistics).toEqual(score.statistics)
  const basis = { id: score.id, metric: 'paired.mae' }
  expect(s.run(review({ basis, check: { id: score.id, metric: 'mseSkill' } }))).toMatchObject({
    status: 'revise', issues: expect.arrayContaining([expect.objectContaining({ code: 'dependent' })]),
  })
  const retry = s.run(review({ basis: { id: score.id, metric: 'baselineReview.absolute.leaveOneOut.negative' },
    verdict: 'inconclusive', limitation: 'Check a new case.' }))
  expect(retry.status).toBe('revise')
})

test('a reversal between MAE and RMSE cannot be hidden by switching metrics across replications', () => {
  const columns = { reference: 'ref', estimate: 'model', baseline: 'baseline' }
  function measurements(criterion?: object, firstCase = '10,16,7\n10,10,13\n10,10,8') {
    const s = session()
    s.run({ ...plan, objectives: [{ ...plan.objectives[0], criterion }] })
    const score = (name: string, body: string) => s.run({ action: 'analyze', objective: 'a', columns,
      source: s.readTable(name, 'ref,model,baseline\n' + body) })
    const first = score('a', firstCase)
    const other = score('b', '6,5,11\n2,2,8\n5,6,2')
    const basis = { id: first.id, metric: 'paired.mae' }
    const assess = (metric: string, verdict = 'supported') => s.run(review({ basis, check: { id: other.id, metric },
      verdict, claim: 'The estimate has smaller errors on held-out data.', limitation: 'The ranking depends on the error measure.' }))
    return { first, assess }
  }
  const current = measurements()
  for (const metric of ['mseSkill', 'paired.rmse', 'baseline.rmse']) {
    expect(current.assess(metric)).toMatchObject({ status: 'revise',
      issues: expect.arrayContaining([expect.objectContaining({ code: 'conflict', advice: expect.stringContaining('MAE') })]) })
  }
  expect(current.assess('mseSkill', 'refuted')).toMatchObject({ status: 'revise',
    issues: expect.arrayContaining([expect.objectContaining({ code: 'conflict' })]) })
  expect(current.assess('paired.mae').status).toBe('reviewed')
  expect(current.assess('mseSkill', 'inconclusive').status).toBe('partial')
  const fixed = measurements({ metric: 'paired.mae', op: 'lt', value: 3 })
  expect(fixed.assess('paired.mae').status).toBe('reviewed')
  expect(fixed.assess('mseSkill').status).toBe('revise')
  // Deletion sensitivity alone is not disagreement between the two full-sample rankings.
  const sensitive = measurements(undefined, '0,0,5\n0,4,1\n0,2,2\n0,1,2')
  expect(sensitive.first.next).toMatch(/MAE favors the estimate and RMSE favors the estimate.+1 reversal/)
  expect(sensitive.assess('mseSkill').status).toBe('reviewed')
})

test('an equal displayed MAE, a tie after omission and a perfect baseline retain distinct meanings', () => {
  const s = session()
  s.run(plan)
  const columns = { reference: 'ref', estimate: 'candidate', baseline: 'other' }
  const check = (name: string, body: string) => s.run({ action: 'analyze', objective: 'a', columns,
    source: s.readTable(name, 'ref,candidate,other\n' + body) })
  const rounded = check('one', '0,1,1e180\n0,1e180,0')
  expect(rounded.statistics).toMatchObject({ paired: { mae: 5e179 }, baseline: { mae: 5e179 } })
  expect(rounded.next).toContain('MAE favors the baseline')
  const tied = check('two', '0,0,0\n1,1,2')
  expect(tied.next).toMatch(/MAE.+0 reversals.+1 tie.+first change at data row 2/)
  const initialTie = check('shared', '0,1,0\n0,0,1')
  expect(initialTie.next).toMatch(/MAE ties and RMSE ties.+break the MAE tie.+first change at data row 1/)
  const perfect = check('three', '0,0,0\n2,0,2')
  expect(perfect.statistics).toMatchObject({ mseSkill: null })
  expect(perfect.next).toContain('RMSE favors the baseline. MSE skill is undefined')
  expect(perfect.next).not.toContain('Retain both rankings')
  expect(check('zero', '0,0,0\n2,2,2').next).toContain('MAE ties and RMSE ties. MSE skill is undefined')
  expect(check('one-row', '3,5,3').next).not.toMatch(/first change|reversal/)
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
    const expanded = s.run({ action: 'inspect', source: actual.id, detail: 'full' })
    if (kind === 'forged') expect(expanded.status).toBe('unavailable')
    else expect((expanded.calculation as { statistics: unknown }).statistics).toEqual(actual.statistics)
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

const trial = (source: string, step = 'control', parent?: string) => ({
  action: 'trial', objective: 'a', source, step,
  ...(parent && { parent, change: 'Correct the UTC origin in the loader.' }),
})

test('experiment ledger binds real post-plan runs, retains failed parents and separates repair from replication', () => {
  const s = session()
  const before = s.tool('Bash', { command: 'old' }, 'Old output')
  s.run(plan)
  expect(s.run(trial(before.id))).toMatchObject({ status: 'revise' })
  const failed = s.tool('PowerShell', { command: 'private command' }, 'private error', true)
  const stale = s.tool('Bash', { command: 'parallel' }, 'Parallel output')
  s.record('ResearchStudy', trial(failed.id), '{"action":"trial","status":"recorded"}')
  expect(s.inspect()).not.toHaveProperty('trials')
  expect(s.run(trial(failed.id))).toMatchObject({ status: 'recorded', trial: { state: 'failed', step: 'control' } })
  expect(s.run(trial(stale.id, 'repair', failed.id))).toMatchObject({ status: 'revise' })
  const fix = s.tool('Bash', { command: 'check-hour' }, 'One valid field')
  expect(s.run(trial(fix.id, 'replication', failed.id))).toMatchObject({ status: 'revise' })
  expect(s.run(trial(fix.id, 'repair', failed.id))).toMatchObject({
    status: 'recorded', trial: { state: 'observed', step: 'repair', parent: failed.id },
  })
  expect(s.run(trial(fix.id, 'repair', failed.id))).toMatchObject({ status: 'revise' })
  const alt = s.tool('Bash', { command: 'run --hour 00' }, 'Control is stronger')
  expect(s.run(trial(alt.id, 'repair', fix.id))).toMatchObject({ status: 'revise' })
  expect(s.run(trial(alt.id, 'sensitivity', fix.id))).toMatchObject({ status: 'recorded' })
  const other = s.tool('Bash', { command: 'run --case july' }, 'A second result')
  expect(s.run(trial(other.id, 'replication', fix.id))).toMatchObject({ status: 'recorded' })
  expect(s.inspect()).toMatchObject({ trials: [
    { source: failed.id, state: 'failed' }, { source: fix.id, parent: failed.id },
    { source: alt.id, parent: fix.id }, { source: other.id, parent: fix.id },
  ] })
  expect(JSON.stringify(s.inspect())).not.toMatch(/private|UTC origin|stronger/)
  expect(s.run(review({ basis: fix, check: alt }))).toMatchObject({ status: 'revise' })
  expect(s.run(review({ basis: fix, check: other }))).toMatchObject({
    status: 'revise', issues: expect.arrayContaining([expect.objectContaining({ code: 'execution' })]),
  })
})

test('experiment ledger refuses pending and partial results, repeated jobs and unbounded repairs', () => {
  const s = session()
  s.run(plan)
  s.record('Bash', { command: 'run', run_in_background: true }, 'Background', false, { backgroundTaskId: 'run' })
  expect(s.run(trial(s.last()))).toMatchObject({ status: 'waiting' })
  s.record('TaskOutput', { task_id: 'run' }, 'unconfirmed', false, {
    retrieval_status: 'success', task: { task_type: 'local_bash', task_id: 'run', status: 'completed' },
  })
  expect(s.run(trial(s.last()))).toMatchObject({ status: 'incomplete' })
  s.record('TaskOutput', { task_id: 'run' }, 'error', false, {
    retrieval_status: 'success', task: { task_type: 'local_bash', task_id: 'run', status: 'failed', exitCode: 2 },
  })
  const root = s.last()
  expect(s.run(trial(root))).toMatchObject({ status: 'recorded', trial: { state: 'failed' } })
  let parent = root
  for (let i = 1; i <= 3; i++) {
    const fresh = s.tool('PowerShell', { command: 'try' + i }, 'still broken', true)
    expect(s.run(trial(fresh.id, 'repair', parent))).toMatchObject({ status: i === 3 ? 'revise' : 'recorded' })
    parent = fresh.id
  }
  expect(s.run(trial(parent))).toMatchObject({ status: 'revise' })
  expect(s.run(trial(parent, 'repair', root))).toMatchObject({ status: 'revise' })
  const design = session()
  design.run({ ...plan, purpose: 'design' })
  expect(design.run(trial(design.tool('Bash', { command: 'x' }, 'No run').id))).toMatchObject({ status: 'revise' })
})


const rain = {
  variable: 'precipitation_amount', unit: 'mm', statistic: 'accumulation', durationHours: 24,
  operator: 'gte', threshold: 25, validTime: 'valid', metric: 'csi',
}
const weather = (event = {}) => ({ ...plan, objectives: [
  { ...plan.objectives[0], question: 'Does the scheme improve heavy rain skill?', event: { ...rain, ...event } },
] })
const rainRows = ['A,25,25,21,0', 'B,30,23,25,28', 'C,2,0,28,2', 'D,1,3,4,0']
const rainColumns = { reference: 'obs', estimate: 'exp', baseline: 'ctl', keys: ['site'] }
function rainCase(s: ReturnType<typeof session>, name: string, start: string, end: string, rows = rainRows, issuedAt = start) {
  const body = ['valid,site,obs,exp,ctl,alt', ...rows.map(row => end + ',' + row)].join('\n')
  const source = s.readTable(name, body)
  const obs = { variable: rain.variable, unit: 'mm', statistic: 'accumulation', start, end,
    level: { type: 'surface' }, space: { support: 'station', id: 'network' },
    coverage: { valid: rows.length, expected: rows.length }, kind: 'observation' }
  return { action: 'analyze', objective: 'a', source, columns: rainColumns,
    comparison: { left: obs, right: { ...obs, kind: 'forecast', issuedAt } } }
}
const day1 = '2024-06-01T00:00Z', day2 = '2024-06-02T00:00Z', day3 = '2024-06-03T00:00Z'
const eventLink = (result: Record<string, unknown>) => ({ id: result.id, metric: 'event.delta.csi' })

const gridColumns = { reference: 'obs', estimate: 'model', baseline: 'control', keys: ['cell'], cellArea: 'area' }
function gridCase(s: ReturnType<typeof session>, day = '02', last = '2.5') {
  const end = '2024-03-' + day + 'T12:00Z'
  const left = { ...field, end, kind: 'analysis', coverage: { expected: 2, valid: last === 'NA' ? 1 : 2 },
    space: { support: 'grid', id: 'domain', resolution: '1 degree', crs: 'EPSG:4326', longitude: '0..360' } }
  const right = { ...left, kind: 'forecast', issuedAt: '2024-03-' + day + 'T06:00Z', leadHours: 6 }
  const csv = ['cell,valid_time,obs,model,control,area', 'A,' + end + ',0,0,2.5,3', 'B,' + end + ',0,4,' + last + ',1'].join('\n')
  const source = s.readTable('grid-' + day, csv)
  return { csv, input: { action: 'analyze', objective: 'a', source, columns: gridColumns, comparison: { left, right } } }
}

test('inspect preserves grid coverage, weighting reversal and forecast timing at every detail level', () => {
  for (const last of ['2.5', 'NA']) {
    const s = session()
    s.run(plan)
    const { input } = gridCase(s, '02', last)
    const score = s.run(input)
    const reopen = { action: 'inspect', source: score.id }
    const sizes = []
    for (const detail of ['summary', 'standard', 'full']) {
      const page = s.run({ ...reopen, detail })
      sizes.push(Buffer.byteLength(JSON.stringify(page)))
      expect(page).toMatchObject({ calculation: { id: score.id, original: input.source, method: 'analyze',
        support: { end: input.comparison.left.end, timing: 'retrospective' },
        ...(last === 'NA' && { scope: 'diagnostic' }),
        statistics: { rows: 2, valid: last === 'NA' ? 1 : 2,
          byArea: last === 'NA' ? { coverage: 0.75 } : { orderChanged: true, mseSkill: 0.36 },
          baselineReview: { independent: false, verified: true },
        },
      } })
      if (detail === 'summary') expect(page.omitted).toContain('diagnostics')
      if (detail === 'full') expect((page.calculation as { statistics: unknown }).statistics).toEqual(score.statistics)
    }
    expect(sizes[0]!).toBeLessThan(sizes[1]!)
    expect(sizes[1]!).toBeLessThan(sizes[2]!)
    s.run({ action: 'compare', source: input.source, comparison: { left: input.comparison.left,
      right: { ...input.comparison.right, unit: 'Pa' } }, objective: 'a' })
    expect(s.run(reopen).status).toBe('unavailable')
  }
})

function separateForecasts(s: ReturnType<typeof session>, update: Partial<Record<'obs' | 'model' | 'base', (body: string) => string>> = {}) {
  const issuedAt = '2024-03-02T06:00Z'
  const cutoff = '2024-03-02T08:00Z'
  const left = { ...field, kind: 'observation' }
  const right = { ...left, kind: 'forecast', issuedAt, leadHours: 6 }
  const obs = 'station,valid_time,value,unit\n001,' + field.end + ',10,m/s\n002,' + field.end + ',4,m/s'
  const table = (rows: string[]) => ['station,value,unit,valid_time,init_time,decision_time,available_at',
    ...rows.map(row => [row, 'm/s', '2024-03-02T20:00+08:00', issuedAt, cutoff, '2024-03-02T07:30Z'].join(','))].join('\n')
  const model = table(['002,6', '001,10'])
  const base = table(['001,12', '002,2'])
  const read = (name: keyof typeof update, data: string) => s.readTable(name, update[name]?.(data) ?? data)
  const source = read('obs', obs)
  const forecastSources = { estimate: read('model', model), baseline: read('base', base) }
  const columns = { reference: 'value', estimate: 'value', baseline: 'value', keys: ['station'] }
  return { obs, model, base, input: { action: 'analyze', objective: 'a', source, columns, forecastSources, comparison: { left, right } } }
}

test('review locators bind all three reads to this turn without exporting commands, paths or rows', () => {
  const s = session()
  s.run(plan)
  const { input, obs, model, base } = separateForecasts(s)
  const score = s.run(input)
  const audit = s.run(review({ verdict: 'inconclusive', limitation: 'Only one window.',
    basis: { id: score.id, metric: 'paired.mae' } }))
  expect(audit.status).toBe('partial')
  const links = (audit.assessments as { links: { locations?: { role: string, anchor: string }[] }[] }[])[0]!.links
  const roles = ['reference', 'estimate', 'baseline']
  const calls = (s.rows as { type: string, message: { content: { name?: string, id?: string }[] } }[])
    .flatMap(r => r.type === 'assistant' ? r.message.content : []).filter(r => r.name === 'Read')
  expect(calls).toHaveLength(3)
  const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
  expect(links[0]?.locations).toEqual([obs, model, base].map((source, i) => ({
    role: roles[i], anchor: hash([hash(['research-anchor-v1', 'Read', calls[i]!.id]), hash(source)]).slice(0, 24),
  })))
  expect(JSON.stringify(audit)).not.toMatch(/\/data\/|\.csv|002,6|001,12|originalToolUseId/)
  s.readTable('obs', obs.replace(',10,', ',13,'))
  const stale = s.run(review({ verdict: 'inconclusive', limitation: 'Only one window.',
    basis: { id: score.id, metric: 'paired.mae' } }))
  expect(stale.status).toBe('revise')
  expect(JSON.stringify(stale)).not.toContain('"locations"')
})

test('separate forecasts align by station and UTC with traceable rows, never by input order', () => {
  const s = session()
  s.run(plan)
  const { input, obs } = separateForecasts(s)
  const score = s.run(input)
  expect(score).toMatchObject({ status: 'computed', joined: {
    reference: { source: input.source, column: 'value' },
    estimate: { source: input.forecastSources.estimate, rows: [2, 1] },
    baseline: { source: input.forecastSources.baseline, rows: [1, 2] },
  }, statistics: { valid: 2, paired: { mae: 1 }, baseline: { mae: 2 }, mseSkill: 0.5,
    baselineReview: { verified: true, independent: false } } })
  const reopened = s.run({ action: 'inspect', source: score.id, detail: 'full' })
  expect(score.statistics).toMatchObject({ column: 'value', paired: { compare: 'value' }, baseline: { compare: 'value' } })
  expect(reopened).toMatchObject({ calculation: { id: score.id, original: input.source, joined: score.joined,
    support: { timing: 'source-cutoff', decisionLeadHours: 4 }, statistics: JSON.parse(JSON.stringify(score.statistics)) } })
  expect(JSON.stringify(reopened)).not.toMatch(/\/data\/|\.csv|002,6|001,12/)
  const second = s.run({ ...input, source: s.readTable('obs2', obs.replace(',10,', ',11,')) })
  expect(second.status).toBe('computed')
  expect(s.run(review({ basis: { id: score.id, metric: 'paired.mae' }, check: { id: second.id, metric: 'paired.mae' } })))
    .toMatchObject({ status: 'revise', issues: expect.arrayContaining([expect.objectContaining({ code: 'dependent' })]) })
  for (const id of Object.values(input.forecastSources)) {
    const check = { id, quote: id === input.forecastSources.estimate ? '002,6,m/s' : '001,12,m/s' }
    const basis = { id: score.id, metric: 'paired.mae' }
    expect(s.run(review({ basis, check }))).toMatchObject({ status: 'revise',
      issues: expect.arrayContaining([expect.objectContaining({ code: 'dependent' })]) })
  }
})

test('separate forecasts refuse a duplicate or incomplete key, unverified target, wrong unit and late forecast', () => {
  for (const update of [
    { obs: (v: string) => v.replace('002,', '001,') },
    { model: (v: string) => v.replace('001,', '1,') },
    { model: (v: string) => v.replace('001,', 'NA,') },
    { base: (v: string) => v.replace('002,', '001,') },
    { base: (v: string) => v.split('\n').slice(0, 2).join('\n') },
    { base: (v: string) => v.replace('002,2,', '002,NA,') },
    { model: (v: string) => v.replace('m/s', 'km/h') },
    { obs: (v: string) => v.replace('m/s', 'K') },
    { obs: (v: string) => v.replace('T12:00Z', 'T11:00Z') },
    { base: (v: string) => v.replace('20:00+08:00', '20:00+07:00') },
    { base: (v: string) => v.replace('T06:00Z', 'T03:00Z') },
    { base: (v: string) => v.replace('T08:00Z', 'T08:01Z') },
    { model: (v: string) => v.replace('T07:30Z', 'T08:01Z') },
    { model: (v: string) => v.replace('available_at', 'unknown') },
    { model: (v: string) => v.replace('available_at', 'revised_at,available_at').replaceAll('T07:30Z', 'T09:30Z,2024-03-02T07:30Z') },
    { model: (v: string) => v.replace('available_at', 'inputs_available_at,available_at').replaceAll('T07:30Z', 'T07:45Z,2024-03-02T07:30Z') },
  ]) {
    const s = session()
    s.run(plan)
    const { input } = separateForecasts(s, update)
    const result = s.run(input)
    expect(result.status).toBe('revise')
    expect(result).not.toHaveProperty('id')
    expect(result).not.toHaveProperty('statistics')
    expect(s.inspect().receipts).not.toContainEqual(expect.objectContaining({ kind: 'calculation' }))
  }
})

test('separate forecasts retire only dependent results when any one of the three originals changes', () => {
  for (const name of ['obs', 'model', 'base'] as const) {
    const s = session()
    s.run({ ...plan, objectives: ['a', 'b'].map(id => ({ ...plan.objectives[0], id })) })
    const sample = separateForecasts(s)
    const first = s.run(sample.input)
    const other = s.run({ action: 'analyze', objective: 'b', source: s.readTable('other', text),
      columns: { reference: 'ref', estimate: 'model' } })
    const audit = (id = first.id) => s.run({ action: 'review', assessments: [id, other.id].map((value, i) => ({
      id: i ? 'b' : 'a', basis: { id: value, metric: 'paired.mae' },
      verdict: 'inconclusive', claim: 'One comparison.', limitation: 'Need another case.',
    })) })
    expect(audit().status).toBe('partial')
    const corrected = s.readTable(name, sample[name].replace(name === 'base' ? ',12,' : ',10,', ',13,'))
    const beforeInspect = s.rows.slice(0, -2) as Message[]
    const reminder = withStudyReminder(beforeInspect, [{ name: 'ResearchStudy' }], undefined, 5)
    expect(JSON.stringify(reminder.at(-1))).toContain('Reviewed evidence changed for plan positions 1.')
    expect(s.inspect()).toMatchObject({ recheck: { objectives: ['a'] } })
    expect(s.run({ action: 'inspect', source: first.id }).status).toBe('unavailable')
    expect(s.run({ action: 'inspect', source: other.id }).status).toBe('working')
    expect(audit().status).toBe('revise')
    expect(s.run(sample.input).status).toBe('revise')
    const replacement = name === 'obs' ? { source: corrected } : { forecastSources: {
      ...sample.input.forecastSources, [name === 'model' ? 'estimate' : 'baseline']: corrected,
    } }
    const next = s.run({ ...sample.input, ...replacement })
    expect(next.status).toBe('computed')
    expect(next.id).not.toBe(first.id)
    expect(audit(next.id).status).toBe('partial')
    expect(s.inspect()).not.toHaveProperty('recheck')
  }
})

test('separate forecasts require all original reads and reject altered provenance or an observation-only reproduction', () => {
  const s = session()
  s.run(plan)
  const { input, base } = separateForecasts(s)
  const original = input.forecastSources
  const generated = s.tool('Write', { file_path: '/data/copy.csv', content: base }, 'Saved')
  const copy = s.readTable('copy', base)
  for (const estimate of [input.source, original.baseline, generated.id, copy, 'e'.repeat(24)]) {
    expect(s.run({ ...input, forecastSources: { ...original, estimate } }).status).toBe('revise')
  }
  const score = s.run(input)
  expect(score.status).toBe('computed')
  const output = JSON.stringify({ sourceHash: score.sourceHash, metric: 'paired.mae', value: 1 })
  const cmd = s.compute(input.source, output)
  expect(s.run({ action: 'trial', objective: 'a', step: 'control', source: cmd.id,
    reproduce: { id: score.id, metric: 'paired.mae' } }).status).toBe('revise')
  s.readScript('/analysis/complete.py', 'from repro import check')
  const all = s.command('python3 /analysis/complete.py /data/obs.csv /data/model.csv /data/base.csv', output)
  expect(s.run({ action: 'trial', objective: 'a', step: 'control', source: all.id,
    reproduce: { id: score.id, metric: 'paired.mae' } })).toMatchObject({ status: 'recorded', trial: { verification: 'matched' } })
  const forged = session()
  forged.run(plan)
  const clone = separateForecasts(forged)
  expect(clone.input).toEqual(input)
  const result = runStudyAction(studyInput.parse(clone.input), forged.rows as Message[])
  forged.record('ResearchStudy', clone.input, JSON.stringify({ ...result, joined: { estimate: { rows: [1, 2] } } }))
  expect(forged.run({ action: 'inspect', source: result.id }).status).toBe('unavailable')
})

test('separate forecasts verify each interval before scoring a declared event, even with the same value header', () => {
  const start = '2024-03-02T09:00Z'
  const interval = (v: string) => v.split('\n').map((line, i) => line + ',' + (i ? start : 'window_start')).join('\n')
  for (const which of ['obs', 'base', 'model', 'none']) {
    const s = session()
    s.run(weather({ variable: field.variable, unit: field.unit, statistic: 'mean',
      durationHours: 3, threshold: 5, validTime: 'valid_time' }))
    const transform = (key: string) => (v: string) => which === key
      ? interval(v).replace(start, '2024-03-02T08:30Z') : interval(v)
    const { input } = separateForecasts(s, { obs: transform('obs'), base: transform('base'), model: transform('model') })
    const { left, right } = input.comparison
    const result = s.run({ ...input, comparison: { left: { ...left, statistic: 'mean', start },
      right: { ...right, statistic: 'mean', start } } })
    if (which !== 'none') expect(result).toMatchObject({ status: 'revise', issues: [{ code: 'coverage' }] })
    else {
      expect(result).toMatchObject({ status: 'computed', statistics: { event: { observed: 1, total: 2 } } })
      expect(s.run({ action: 'inspect', source: result.id })).toMatchObject({
        calculation: { joined: result.joined, support: { start, timing: 'source-cutoff' } },
      })
    }
  }
})

test('separate forecasts carry each observed cell area and refuse duplicate coordinates after numeric normalization', () => {
  const left = { ...field, kind: 'analysis',
    space: { support: 'grid', id: 'domain', resolution: '1 degree', crs: 'EPSG:4326', longitude: '0..360' } }
  const right = { ...left, kind: 'forecast', issuedAt: '2024-03-02T06:00Z', leadHours: 6 }
  for (const duplicate of [false, true]) {
    const s = session()
    s.run(plan)
    const grid = (v: string) => v.replace('station,', 'lat,lon,').replace('\n001,', '\n10,5,')
      .replace('\n002,', duplicate ? '\n10.0,5.0,' : '\n11,5,')
    const obs = (v: string) => grid(v).split('\n').map((line, i) => line + ',' + ['area', '3', '1'][i]).join('\n')
    const { input } = separateForecasts(s, { obs, base: grid, model: grid })
    const result = s.run({ ...input, comparison: { left, right },
      columns: { ...input.columns, keys: ['lat', 'lon'], cellArea: 'area' } })
    if (duplicate) expect(result.status).toBe('revise')
    else expect(result).toMatchObject({ status: 'computed', statistics: {
      mseSkill: 0.5, byArea: { mseSkill: 0.75, coverage: 1 },
    } })
  }
})

test('a repeated grid seam cannot turn a negative area skill into an apparent improvement', () => {
  function score(duplicate?: string, signed = false) {
    const s = session()
    s.run(plan)
    const { input } = gridCase(s)
    const { left, right } = input.comparison
    const rows = [signed ? '10,-180,0,0,2.25,1' : '10,0,0,0,2.25,1', '10,5,0,3,0,1']
    if (duplicate) rows.push(duplicate + ',0,0,2.25,1')
    const csv = ['valid_time,lat,lon,obs,model,control,area', ...rows.map(row => left.end + ',' + row)].join('\n')
    const coverage = { valid: rows.length, expected: rows.length }
    const space = signed ? { ...left.space, longitude: '-180..180' } : left.space
    return s.run({ ...input, source: s.readTable('seam', csv), columns: { ...gridColumns, keys: ['lat', 'lon'] },
      comparison: { left: { ...left, coverage, space }, right: { ...right, coverage, space } } })
  }
  expect(score()).toMatchObject({ status: 'computed', statistics: { byArea: { mseSkill: -7 / 9 } } })
  expect(score(undefined, true).status).toBe('computed')
  expect(score('10,180', true).status).toBe('revise')
  for (const extra of ['10,360', '10.0,-0', '91,10', '10,-1']) {
    const result = score(extra)
    expect(result.status).toBe('revise')
    expect(result).not.toHaveProperty('statistics')
  }
})

test('a distinct label, ensemble member or vertical layer cannot conceal a repeated horizontal cell', () => {
  function score(keys: string[], a: string, b: string, selected = keys) {
    const s = session()
    s.run(plan)
    const { csv, input } = gridCase(s)
    const table = csv.replace('cell,', keys.join(',') + ',').replace('\nA,', '\n' + a + ',').replace('\nB,', '\n' + b + ',')
    return s.run({ ...input, source: s.readTable('cells', table), columns: { ...gridColumns, keys: selected } })
  }
  expect(score(['cell', 'lat', 'lon'], 'A,0,5', 'B,0.0,5.0', ['cell']).status).toBe('revise')
  expect(score(['cell', 'member'], 'A,1', 'A,2').status).toBe('revise')
  expect(score(['cell', 'height'], 'A,10', 'A,20').status).toBe('revise')
  expect(score(['cell', 'height'], 'A,10', 'B,10').status).toBe('computed')
  expect(score(['region', 'cell'], 'E,1', 'W,1').status).toBe('computed')
  expect(score(['region', 'cell', 'lat', 'lon'], 'E,1,20,0', 'W,1,20,360').status).toBe('revise')
  expect(score(['region', 'i', 'j', 'height'], 'E,1,2,10', 'W,1,2,10').status).toBe('computed')
})

test('listed area skill warns of a ranking reversal and keeps the metric through replay', () => {
  const s = session()
  s.run(plan)
  const run = s.run(gridCase(s).input)
  expect(run).toMatchObject({ status: 'computed', statistics: { byArea: { mseSkill: 0.36, orderChanged: true } } })
  expect(run.next).toContain('ranking changes')
  const basis = { id: run.id, metric: 'byArea.mseSkill' }
  expect(s.run(review({ basis, verdict: 'inconclusive', limitation: 'One valid time only.' }))).toMatchObject({ status: 'partial' })
  const other = gridCase(s, '03', '3').input
  const check = s.run(other)
  expect(check.status).toBe('computed')
  const change = 'A second forecast window also has lower area-weighted error.'
  expect(s.run(review({ basis, change, check: { id: check.id, metric: 'mseSkill' } }))).toMatchObject({
    status: 'revise', issues: expect.arrayContaining([expect.objectContaining({ code: 'alignment' })]),
  })
  expect(s.run(review({ basis, change, check: { id: check.id, metric: 'byArea.mseSkill' } }))).toMatchObject({ status: 'reviewed' })
})

test('listed area cannot silently pool stations, events, ambiguous or mixed grid times', () => {
  const s = session()
  s.run(plan)
  const { csv, input } = gridCase(s)
  const { left, right } = input.comparison
  expect(s.run({ ...input, comparison: undefined }).status).toBe('revise')
  expect(s.run({ ...input, comparison: { left: { ...left, space: field.space }, right: { ...right, space: field.space } } }).status).toBe('revise')
  for (const body of [csv.replace('valid_time', 'row_date'), csv.replace('valid_time', 'valid_time,有效时刻')
    .replaceAll(left.end, left.end + ',' + left.end), csv.replace(left.end, '2024-03-02T11:00Z')]) {
    expect(s.run({ ...input, source: s.readTable('bad', body) }).status).toBe('revise')
  }
  expect(s.run({ ...input, columns: { ...gridColumns, keys: ['cell', 'valid_time'] } }).status).toBe('revise')
  const storms = session()
  storms.run(weather())
  const storm = rainCase(storms, 'case', '2024-03-01T00:00Z', '2024-03-02T00:00Z')
  expect(storms.run({ action: 'analyze', objective: 'a', source: storm.source, comparison: storm.comparison,
    columns: { ...rainColumns, cellArea: 'alt' } }).status).toBe('revise')
})

test('listed area on incomplete coverage is a replayable diagnostic only, never complete-domain skill', () => {
  const s = session()
  s.run(plan)
  const { input } = gridCase(s, '02', 'NA')
  const result = s.run(input)
  expect(result).toMatchObject({ status: 'computed', scope: 'diagnostic', statistics: { rows: 2, valid: 1, byArea: { coverage: 0.75 } } })
  expect(result.next).toContain('inconclusive')
  const basis = { id: result.id, metric: 'byArea.coverage' }
  const limited = { basis, verdict: 'inconclusive', limitation: 'The missing cell could change the ranking.' }
  expect(s.run(review(limited)).status).toBe('partial')
  expect(s.run(review({ ...limited, basis: { ...basis, metric: 'mseSkill' } })).status).toBe('revise')
  const check = s.run(gridCase(s, '03').input)
  expect(s.run(review({ basis: { ...basis, metric: 'byArea.mseSkill' },
    check: { id: check.id, metric: 'byArea.mseSkill' } }))).toMatchObject({
    status: 'revise', issues: expect.arrayContaining([expect.objectContaining({ code: 'alignment' })]),
  })
  const { left, right } = input.comparison
  expect(s.run({ ...input, comparison: { left, right: { ...right, unit: 'km/h' } } }).status).toBe('revise')
  expect(s.run({ ...input, comparison: { left, right: { ...right, coverage: field.coverage } } }).status).toBe('revise')
  expect(s.run({ ...input, columns: { ...gridColumns, cellArea: undefined } }).status).toBe('revise')
})

test('weather experiment uses one fixed physical threshold, reports paired changes and requires another valid window', () => {
  const s = session()
  expect(s.run(weather())).toMatchObject({ status: 'planned' })
  expect(s.run(weather({ threshold: 20 }))).toMatchObject({ status: 'revise' })
  expect(s.inspect()).toMatchObject({ pendingComparisons: ['a'] })
  const first = rainCase(s, 'first', day1, day2)
  const score = s.run(first)
  expect(score).toMatchObject({ status: 'computed', statistics: { event: {
    observed: 2, total: 4, baseRate: 0.5,
    estimate: { hits: 1, misses: 1, falseAlarms: 0, correctNegatives: 2, pod: .5, far: 0, csi: .5, frequencyBias: .5, ets: 1 / 3 },
    baseline: { hits: 1, misses: 1, falseAlarms: 1, correctNegatives: 1, pod: .5, far: .5, csi: 1 / 3, ets: 0 },
    changes: { recoveredMisses: 1, lostHits: 1, removedFalseAlarms: 1, newFalseAlarms: 0 },
    delta: { csi: .5 - 1 / 3, ets: 1 / 3 },
  } } })
  const basis = eventLink(score)
  const alternative = s.run({ ...first, columns: { ...rainColumns, estimate: 'alt' } })
  expect(alternative.status).toBe('computed')
  const assess = (check: object, verdict = 'supported') =>
    s.run(review({ claim: 'The scheme improves CSI.', basis, check, verdict }))
  expect(assess(eventLink(alternative))).toMatchObject({ status: 'revise' })
  const next = rainCase(s, 'next', day2, day3, ['A,30,25,23,0', 'D,0,0,0,0'])
  const check = eventLink(s.run(next))
  expect(assess({ ...check, metric: 'paired.rmse' })).toMatchObject({ status: 'revise' })
  expect(assess(check, 'refuted')).toMatchObject({ status: 'revise' })
  // Different station sets and a reversal under deletion are material limitations.
  expect(assess(check)).toMatchObject({ status: 'revise', issues: expect.arrayContaining([
    expect.objectContaining({ code: 'conflict' }),
  ]) })
  expect(s.run(review({ basis, check, verdict: 'inconclusive', limitation: 'The station sets differ.' }))).toMatchObject({
    status: 'partial', assessments: [{ links: [{ value: .5 - 1 / 3 }, { value: 1 }] }],
  })
  const opposite = s.run(rainCase(s, 'counterexample', day3, '2024-06-04T00:00Z', ['E,25,0,25,0', 'D,0,0,0,0']))
  expect(assess(check)).toMatchObject({ status: 'revise', issues: expect.arrayContaining([expect.objectContaining({ code: 'conflict' })]) })
  expect(s.run(review({ basis, check: eventLink(opposite), verdict: 'inconclusive', limitation: 'Opposite signs across storms' })))
    .toMatchObject({ status: 'partial' })
})

test('weather experiment rejects changed units, interval, valid stamps, coverage, missing controls and shared windows', () => {
  const s = session()
  expect(s.run({ ...weather(), purpose: 'literature' })).toMatchObject({ status: 'revise' })
  s.run(weather())
  const first = rainCase(s, 'first', day1, day2)
  const { left, right } = first.comparison
  for (const changes of [
    { comparison: undefined },
    { comparison: { left: { ...left, unit: 'cm' }, right: { ...right, unit: 'cm' } } },
    { comparison: { left: { ...left, start: day1.replace('00:00', '12:00') }, right: { ...right, start: day1.replace('00:00', '12:00') } } },
    { comparison: { left: { ...left, start: day2, end: day3 }, right: { ...right, start: day2, end: day3 } } },
    { columns: { ...rainColumns, baseline: undefined } }, { columns: { ...rainColumns, keys: undefined } },
    { comparison: { left, right: left } },
  ]) expect(s.run({ ...first, ...changes }).status).toBe('revise')
  expect(s.run(rainCase(s, 'missing', day1, day2, ['A,25,NA,24,0'])).status).toBe('revise')
  expect(s.run(rainCase(s, 'fill', day1, day2, ['A,-999,25,24,0'])).status).toBe('revise')
  const basis = eventLink(s.run(first))
  const overlap = s.run(rainCase(s, 'overlap', '2024-06-01T12:00Z', '2024-06-02T12:00Z', ['A,30,25,23,0', 'B,0,0,0,0']))
  const newLead = s.run(rainCase(s, 'lead', day2, day3, ['A,35,25,23,0', 'B,0,0,0,0'], day1))
  for (const item of [overlap, newLead]) {
    expect(item.status).toBe('computed')
    expect(s.run(review({ basis, check: eventLink(item), verdict: 'supported' }))).toMatchObject({ status: 'revise' })
  }
  const run = s.tool('Bash', { command: 'check' }, 'Successful run')
  expect(s.run(review({ basis, check: run, verdict: 'supported' }))).toMatchObject({ status: 'revise' })
})

test('weather experiment distinguishes undefined rates, zero scores and no observed events', () => {
  const s = session()
  s.run(weather({ operator: 'gt' }))
  const dry = s.run(rainCase(s, 'dry', day1, day2, ['A,25,25,25,0', 'B,0,0,0,0']))
  expect(dry).toMatchObject({ status: 'computed', statistics: { event: {
    observed: 0, estimate: { csi: null, far: null, pod: null, ets: null, frequencyBias: null },
    delta: { csi: null, ets: null },
  } } })
  const miss = s.run(rainCase(s, 'miss', day2, day3, ['A,26,25,26,0', 'B,0,0,0,0']))
  expect(miss).toMatchObject({ statistics: { event: { estimate: { hits: 0, pod: 0, csi: 0, far: null }, delta: { csi: -1 } } } })
  expect(s.run(review({ basis: eventLink(dry), check: eventLink(miss) })).status).toBe('revise')
})

test('code reproduction compares a fresh command result to the exact sample and metric, without double counting it', () => {
  const s = session()
  s.run(plan)
  const source = s.readTable('wind', text)
  const command = (result: object) => s.compute(source, JSON.stringify(result))
  const late = command({ value: 2 })
  const analyze = { action: 'analyze', objective: 'a', source, columns: { reference: 'ref', estimate: 'model' } }
  const score = s.run(analyze)
  s.record('ResearchStudy', analyze, JSON.stringify({ action: 'analyze', status: 'computed', id: score.id }))
  const reproduce = { id: score.id, metric: 'paired.mae' }
  const output = { sourceHash: score.sourceHash, metric: reproduce.metric, value: 2 }
  expect(s.run({ ...trial(late.id), reproduce })).toMatchObject({ status: 'revise' })
  const unsupported = s.tool('Bash', { command: 'unrelated' }, JSON.stringify(output))
  const unbound = s.calculate(JSON.stringify(output), 'unbound')
  const different = s.compute(s.readTable('other', text.replace('3,6', '3,10')), JSON.stringify(output))
  for (const result of [unsupported, unbound, different]) {
    expect(s.run({ ...trial(result.id), reproduce })).toMatchObject({ status: 'revise' })
  }
  const wrong = command({ ...output, value: 1.9 })
  expect(s.run({ ...trial(wrong.id), reproduce })).toMatchObject({ status: 'recorded', trial: { state: 'mismatch', reason: 'value' } })
  const external = s.calculate('Reference check', 'independent_data')
  expect(s.run(review({ basis: reproduce, check: external }))).toMatchObject({ status: 'revise' })
  expect(s.run(review({ basis: wrong, check: external }))).toMatchObject({ status: 'revise' })
  const shifted = command({ ...output, sourceHash: 'a'.repeat(12) })
  expect(s.run({ ...trial(shifted.id, 'repair', wrong.id), reproduce: { ...reproduce, metric: 'paired.rmse' } }))
    .toMatchObject({ status: 'revise' })
  expect(s.run(trial(shifted.id, 'repair', wrong.id))).toMatchObject({ status: 'recorded', trial: { state: 'mismatch', reason: 'sample' } })
  const corrected = command(output)
  expect(s.run(trial(corrected.id, 'repair', shifted.id))).toMatchObject({
    status: 'recorded', trial: { state: 'observed', reproduce, verification: 'matched' },
  })
  expect(s.run(review({ basis: reproduce, check: corrected }))).toMatchObject({ status: 'revise' })
  const verified = s.run(review({ basis: reproduce, check: external }))
  expect(verified).toMatchObject({ status: 'reviewed', assessments: [{ links: [
    { ...reproduce, value: 2, via: 'calculation', sameInputRun: corrected.id }, { id: external.id, via: 'program' },
  ] }] })
  const otherMetric = s.run(review({ basis: { ...reproduce, metric: 'paired.rmse' }, check: external }))
  expect(otherMetric).toMatchObject({ status: 'reviewed' })
  expect(otherMetric).not.toHaveProperty('assessments.0.links.0.sameInputRun')
  s.readScript('/analysis/independent.py', 'print("changed")')
  const outdated = s.run(review({ basis: reproduce, check: external }))
  expect(outdated).toMatchObject({ status: 'reviewed' })
  expect(outdated).not.toHaveProperty('assessments.0.links.0.sameInputRun')
})

test('code reproduction cannot replace execution with inline results or accept a malformed or misnamed metric', () => {
  const s = session()
  s.run(weather())
  const input = rainCase(s, 'first', day1, day2)
  const score = s.run(input)
  const reproduce = eventLink(score)
  expect(studyInput.safeParse({ ...trial(input.source), reproduce, value: 0.1 }).success).toBe(false)
  const bad = s.compute(input.source, 'OK, CSI improved')
  expect(s.run({ ...trial(bad.id), reproduce })).toMatchObject({ trial: { state: 'mismatch', reason: 'format' } })
  const wrong = s.compute(input.source, JSON.stringify({
    sourceHash: score.sourceHash, metric: 'event.delta.ets', value: 1 / 3,
  }))
  expect(s.run(trial(wrong.id, 'repair', bad.id))).toMatchObject({ trial: { state: 'mismatch', reason: 'metric' } })
  const correct = s.compute(input.source, JSON.stringify({
    sourceHash: score.sourceHash, metric: 'event.delta.csi', value: 1 / 6,
  }))
  expect(s.run(trial(correct.id, 'repair', wrong.id))).toMatchObject({ trial: { state: 'observed', verification: 'matched' } })
  expect(JSON.stringify(s.inspect())).not.toContain('CSI improved')
})

test('weather experiment distinguishes fragile gains from consistent results on matched sites', () => {
  const s = session()
  s.run(weather())
  const first = s.run(rainCase(s, 'first', day1, day2))
  const second = s.run(rainCase(s, 'second', day2, day3))
  expect(first).toMatchObject({ statistics: { event: { validTime: day2, leaveOneOut: {
    higher: 2, lower: 1, tied: 1, unavailable: 0, minimum: -.5, maximum: 1, reversals: 1, firstReversal: 1,
  } } } })
  expect(s.run(review({ claim: 'Higher CSI in these samples.', verdict: 'supported',
    basis: eventLink(first), check: eventLink(second) }))).toMatchObject({
    status: 'revise', issues: expect.arrayContaining([expect.objectContaining({ code: 'conflict' })]),
  })
  const stable = session()
  stable.run(weather())
  const before = stable.run(rainCase(stable, 'before', day1, day2, [
    'A,35,32,18,20', 'B,39,34,12,25', 'C,27,29,28,24', 'D,5,9,28,3', 'E,0,4,30,1', 'F,8,7,8,5',
  ]))
  const after = stable.run(rainCase(stable, 'after', day2, day3, [
    'F,6,4,3,2', 'E,1,4,26,2', 'D,3,6,31,4', 'C,26,30,27,22', 'B,36,35,11,20', 'A,32,29,15,18',
  ]))
  expect(stable.run(review({ claim: 'Higher CSI in these observed windows.', verdict: 'supported',
    basis: eventLink(before), check: eventLink(after) }))).toMatchObject({
    status: 'reviewed', assessments: [{ cases: [
      { validTime: day2, reversals: 0, independence: 'unverified' },
      { validTime: day3, reversals: 0, independence: 'unverified' },
    ] }],
  })
})

test('weather experiment cannot split the same station using equivalent UTC offsets', () => {
  const s = session()
  s.run(weather())
  const field = rainCase(s, 'example', day1, day2, ['A,25,27,22,0', 'B,1,3,4,0'])
  const duplicate = 'valid,site,obs,exp,ctl,alt\n2024-06-02T00:00Z,A,25,27,22,0\n2024-06-02T08:00+08:00,A,25,27,22,0'
  const source = s.tool('mcp__docs__get', { name: 'copy' }, data('copy', duplicate)).id
  const columns = { ...rainColumns, keys: ['site', 'valid'] }
  expect(s.run({ ...field, source, columns })).toMatchObject({ status: 'revise' })
  expect(s.run({ ...field, columns })).toMatchObject({ status: 'computed', statistics: {
    event: { leaveOneOut: { unavailable: 1, higher: 1, reversals: 0 } },
  } })
})

test('weather experiment handles inclusive and strict frost events, single instants and undefined ETS', () => {
  const body = 'valid,site,obs,exp,ctl\n2024-06-02T08:00+08:00,A,0,0,2\n2024-06-02T00:00Z,B,2,3,4'
  const spec = { variable: 'air_temperature', statistic: 'instant', unit: 'degC' }
  const obs = { ...field, ...spec, end: day2, kind: 'observation' }
  const comparison = { left: obs, right: { ...obs, kind: 'forecast', issuedAt: day1 } }
  function analyze(operator: string) {
    const s = session()
    s.run(weather({ ...spec, durationHours: 0, threshold: 0, operator, metric: 'ets' }))
    const source = s.tool('mcp__docs__get', { name: 'frost' }, data('frost', body)).id
    return s.run({ action: 'analyze', objective: 'a', source, columns: rainColumns, comparison })
  }
  expect(analyze('lte')).toMatchObject({ statistics: { event: {
    observed: 1, delta: { ets: 1 }, leaveOneOut: { unavailable: 2 },
  } } })
  expect(analyze('lt')).toMatchObject({ statistics: { event: {
    observed: 0, delta: { ets: null }, leaveOneOut: { unavailable: 2, minimum: null, maximum: null },
  } } })
})

test('weather experiment checks one-factor and replication branches against the reproduced cases', () => {
  const s = session()
  s.run(weather())
  function checked(input: ReturnType<typeof rainCase>, name: string) {
    const result = s.run(input)
    const delta = (result.statistics as { event: { delta: { csi: number } } }).event.delta.csi
    const command = s.compute(input.source,
      JSON.stringify({ metric: 'event.delta.csi', sourceHash: result.sourceHash, value: delta }), name)
    return { source: command.id, reproduce: eventLink(result) }
  }
  const first = rainCase(s, 'june-1', day1, day2)
  const root = checked(first, 'control')
  expect(s.run({ ...trial(root.source), reproduce: root.reproduce })).toMatchObject({ trial: { verification: 'matched' } })
  const alt = checked({ ...first, columns: { ...rainColumns, estimate: 'alt' } }, 'alternate')
  const record = (step: string, run: typeof root) => s.run({ ...trial(run.source, step, root.source),
    change: step === 'sensitivity' ? 'Switch scheme' : 'Use the second storm', reproduce: run.reproduce })
  expect(record('replication', alt).status).toBe('revise')
  expect(record('sensitivity', alt)).toMatchObject({ status: 'recorded', trial: { verification: 'matched' } })
  const second = checked(rainCase(s, 'june-2', day2, day3), 'second')
  expect(record('sensitivity', second).status).toBe('revise')
  expect(s.run(trial(second.source, 'replication', root.source)).status).toBe('revise')
  expect(record('replication', second)).toMatchObject({ status: 'recorded', trial: { verification: 'matched' } })
})

test('weather experiment invalidates the old reproduction when a separate comparison changes the forecast lead', () => {
  const s = session()
  s.run(weather())
  const { comparison, ...analysis } = rainCase(s, 'first', day1, day2)
  const bind = (issuedAt: string) => s.run({ action: 'compare', source: analysis.source, objective: 'a',
    comparison: { ...comparison, right: { ...comparison.right, issuedAt } } })
  bind(day1)
  const first = s.run(analysis)
  const run = s.compute(analysis.source, JSON.stringify({
    sourceHash: first.sourceHash, metric: 'event.delta.csi', value: 1 / 6,
  }))
  expect(s.run({ ...trial(run.id), reproduce: eventLink(first) })).toMatchObject({ trial: { verification: 'matched' } })
  bind('2024-05-31T12:00Z')
  const revised = s.run(analysis)
  expect(revised.status).toBe('computed')
  expect(revised.id).not.toBe(first.id)
  const receipts = s.inspect().receipts
  expect(receipts.find(item => item.id === first.id)).toMatchObject({ usable: false })
  expect(receipts.find(item => item.id === run.id)).toMatchObject({ usable: false })
  expect(receipts.find(item => item.id === revised.id)).toMatchObject({ usable: true, event: { leadHours: 36 } })
})

test.each(['001', '1'])('selected series compare original observations after row permutations (second station=%s)', station => {
  const s = session()
  s.run(plan)
  const sample = (name: string, sites: string[], selected: string) => {
    const rows = [0, 1].flatMap(i => sites.map(site => '2024-03-01T0' + i + ':00Z,' + site + ',' + (i + 1)))
    const source = s.readTable(name, ['time,station,v', ...rows].join('\n'))
    const result = s.run({ action: 'series', objective: 'a', source, series: {
      time: 'time', value: 'v', stepMinutes: 60, stamp: 'instant', where: [{ column: 'station', equals: selected }],
    } })
    expect(result).toMatchObject({ status: 'computed', statistics: {
      rows: 2, max: { value: 2, first: { row: 3 + sites.indexOf(selected) } },
    } })
    const metric = 'max.value'
    const command = s.compute(source, JSON.stringify({ metric, value: 2, sourceHash: result.sourceHash }), name)
    return { command, link: { id: result.id, metric } }
  }
  const a = sample('first', ['001', '1'], '001')
  expect(s.run({ ...trial(a.command.id), reproduce: a.link })).toMatchObject({ trial: { verification: 'matched' } })
  const b = sample('second', ['1', '001'], station)
  const replication = s.run({ ...trial(b.command.id, 'replication', a.command.id), change: 'Check the other export.', reproduce: b.link })
  const direct = s.run(review({ basis: a.link, check: b.link }))
  const program = s.run(review({ basis: a.command, check: b.command }))
  if (station === '001') {
    expect([replication.status, direct.status, program.status]).toEqual(['revise', 'revise', 'revise'])
    for (const response of [replication, direct]) expect(response.issues).toMatchObject([{ code: 'dependent' }])
  } else {
    expect(replication).toMatchObject({ trial: { verification: 'matched' } })
    expect([direct.status, program.status]).toEqual(['reviewed', 'reviewed'])
  }
})

function physicalReplication(change: object = {}) {
  const s = session()
  s.run({ ...plan, objectives: [{ ...plan.objectives[0], matchFields: true }] })
  function calculate(day: number, definition: object) {
    const source = s.readTable('case' + day, 'station,ref,model\nA,5,' + (5 + day) + '\nB,8,' + (8 + day))
    const item = { ...field, end: '2024-03-0' + day + 'T00:00Z', ...definition }
    const result = s.run({ action: 'analyze', objective: 'a', source, comparison: { left: item, right: item },
      columns: { reference: 'ref', estimate: 'model', keys: ['station'] } })
    expect(result.status).toBe('computed')
    const metric = 'paired.mae'
    const command = s.compute(source, JSON.stringify({ metric, value: day, sourceHash: result.sourceHash }), 'case' + day)
    return { command, link: { id: result.id, metric } }
  }
  const a = calculate(1, {})
  expect(s.run({ ...trial(a.command.id), reproduce: a.link })).toMatchObject({ trial: { verification: 'matched' } })
  const b = calculate(2, change)
  const replication = s.run({ ...trial(b.command.id, 'replication', a.command.id), change: 'Check a second day.', reproduce: b.link })
  return { s, a, b, replication }
}

test('ordinary physical replication checks measurement definitions before accepting a new branch', () => {
  for (const change of [{ variable: 'air_pressure', unit: 'hPa' }, { unit: 'kt' }]) {
    const { replication } = physicalReplication(change)
    expect(replication).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  }
})

test('ordinary physical replication accepts two separately aligned program checks', () => {
  const { s, a, b, replication } = physicalReplication()
  expect(replication).toMatchObject({ trial: { verification: 'matched' } })
  expect(s.run(review({ basis: a.link, check: b.link }))).toMatchObject({ status: 'reviewed' })
  expect(s.run(review({ basis: a.command, check: b.command }))).toMatchObject({ status: 'reviewed' })
})
