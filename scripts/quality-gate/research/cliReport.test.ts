import { expect, test } from 'bun:test'
import { capture, differences, gate, summarize, turnDifferences, unexpectedImports, type Sample, type Wire } from './cliReport'
import { fixtureName } from './cliRuntime'

function request(side: string): Wire {
  return {
    model: 'mock-model', stream: true,
    metadata: { user_id: JSON.stringify({ device_id: side.repeat(4), session_id: 'same-session' }) },
    system: [{ type: 'text', text: 'x-anthropic-billing-header: cc_version=fixture; cch=' + side.repeat(5) + ';' },
      { type: 'text', text: 'Testing C:\\fixture\\' + side + '\\.claude' }],
    messages: [{ role: 'user', content: 'Preserve this text.' }],
    tools: [{ name: 'Read' }, { name: 'Grep' }],
  }
}

test('an incremental comparison stays opt-in, pinned and separate from the historical gate', async () => {
  const { comparisonArgs } = await import('./cli')
  const old = '137d22aef81f8be1f52b02f00799e8a86703d6c6'
  const increment = '1cbf360dadbd0dd53e0347eb04c7abe46cfbc38a'
  expect(comparisonArgs(['--smoke'])).toEqual({ baseline: old, full: false, chosen: ['retry'] })
  expect(comparisonArgs(['--full'])).toEqual({ baseline: old, full: true,
    chosen: ['ordinary', 'temporary', 'bare', 'tool', 'retry'] })
  expect(comparisonArgs(['--smoke', 'ordinary', '--against=1cbf360d'])).toEqual({
    baseline: increment, full: false, chosen: ['ordinary'],
  })
  for (const args of [
    ['--full', 'ordinary', '--against=1cbf360d'], ['--smoke', 'ordinary', '--against=HEAD'],
    ['--smoke', 'ordinary', '--against=1cbf360d', '--extra'], ['--smoke', 'invalid'],
  ]) expect(() => comparisonArgs(args)).toThrow()
})

test('reports the UTF-8 byte contributions of each wire tool in order without copying its contents', () => {
  const tool = { name: 'ResearchStudy', description: '核对来源', input_schema: { properties: { action: { enum: ['plan'] } } } }
  const row = capture({ ...request('a'), tools: [tool, { name: 'Read' }, tool] }, 'C:\\fixture\\a', 'main', 200, 8, 0)
  const expected = { name: tool.name, bytes: Buffer.byteLength(JSON.stringify(tool)),
    schemaBytes: Buffer.byteLength(JSON.stringify(tool.input_schema)), descriptionBytes: Buffer.byteLength(JSON.stringify(tool.description)) }
  expect(row.toolBytes).toEqual([expected, { name: 'Read', bytes: 15, schemaBytes: 0, descriptionBytes: 0 }, expected])
  expect(row.fields.tools.bytes).toBe(row.toolBytes.reduce((n, t) => n + t.bytes, 0) + 4)
  expect(JSON.stringify(row.toolBytes)).not.toContain('核对来源')
})

test('wire comparison ignores only paired homes, billing checksum and mock device IDs', () => {
  const a = request('a')
  const b = request('b')
  const left = capture(a, 'C:\\fixture\\a', 'main', 200, 8, 0)
  const compare = (body: Wire) => [capture(body, 'C:\\fixture\\b', 'main', 200, 9, 0)]
  expect(left.fields.body.raw).not.toBe(compare(b)[0]!.fields.body.raw)
  expect(differences([left], compare(b))).toEqual([])
  expect(differences([left], compare({ ...b, tools: b.tools!.toReversed() }))).toContain('0.tools')
  expect(differences([left], compare({ ...b, messages: [{ role: 'user', content: 'Preserve this text!' }] }))).toContain('0.messages')
  expect(differences([left], compare({ ...b, metadata: { user_id: '{"device_id":"bbbb","session_id":"diff-session"}' } })))
    .toContain('0.metadata')
  expect(differences([left], compare({ ...b, model: 'other-model' }))).toContain('0.body')
  expect(differences([left], [])).toHaveLength(1)
  const withCache = { ...b, tools: [{ name: 'Read', cache_control: { type: 'ephemeral' } }, { name: 'Grep' }] }
  expect(differences([left], compare(withCache))).toContain('0.cache')
  const sibling = (side: string) => capture({ ...request(side), messages: [
    { role: 'user', content: 'C:\\fixture\\' + side + '-other' },
  ] }, 'C:\\fixture\\' + side, 'main', 200, 9, 0)
  expect(differences([sibling('a')], [sibling('b')])).toContain('0.messages')
})

test('a failed stream and a retry count as two distinct inputs and only one measured response', () => {
  const body = request('a')
  const reply = { kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text: 'ok' }] } as const
  const send = (code: number) => capture(body, 'C:\\fixture\\a', code === 200 ? 'retry' : 'main', code, 1, 0,
    code === 200 ? { ...reply, content: [...reply.content] } : undefined)
  const sample = { n: 0, phase: 'cold', requests: [send(500), send(200)], elapsedMs: 500 } as Sample
  const result = summarize([sample])
  expect(result).toMatchObject({
    requests: 2, phases: { main: 1, retry: 1 }, estimatedInput: 2 * Math.ceil(JSON.stringify(body).length / 4),
    estimatedOutput: Math.ceil(JSON.stringify(reply.content).length / 4),
    mockUsage: { input: 12, output: 8, missing: 1 }, hot: { elapsedMs: null },
  })
  expect(gate([sample], [sample])).toBeNull()
})

test('CLI performance requires full paired samples with warmup and retains the slow tail', () => {
  const samples = (ms: number) => Array.from({ length: 61 }, (_, n) =>
    ({ n, phase: n === 0 ? 'cold' : n <= 10 ? 'warmup' : 'measured', firstRequestMs: 3, firstTextMs: 7, elapsedMs: n === 60 ? 6000 : ms }) as Sample)
  const a = samples(10)
  expect(gate(a, a.slice(0, 60))).toBeNull()
  expect(gate(a, a.slice(1))).toBeNull()
  expect(gate(a, [...a.slice(0, 60), a[59]!])).toBeNull()
  expect(gate(a, [...a.slice(0, 60), { ...a[60]!, elapsedMs: NaN }])).toBeNull()
  expect(gate(a, samples(12))).toMatchObject({ passed: true, elapsedMs: { baseline: { max: 6000, n: 50, p95: 10 } } })
  expect(gate(a, samples(12.01))?.passed).toBe(false)
  expect(gate(samples(200), samples(206))).toMatchObject({ passed: true, elapsedMs: { limitMs: 6 } })
  expect(gate(a, a.map(row => ({ ...row, firstTextMs: 9.01 })))).toMatchObject({
    passed: false, firstTextMs: { passed: false }, firstRequestMs: { passed: true },
  })
  expect(gate(a, a.map(row => ({ ...row, firstRequestMs: 5.1 })))?.passed).toBe(false)
  expect(gate(a, a.map(row => ({ ...row, firstRequestMs: NaN })))).toBeNull()
  expect(new Set(a.map(row => fixtureName(row.n))).size).toBe(61)
})

test('compares foreground calls per turn and permits only the dormant gate modules', () => {
  const call = capture(request('a'), 'C:\\fixture\\a', 'main', 200, 8, 0)
  const first = { n: 0, requests: [call], firstTextFrame: 'delta' } as Sample
  const second = { ...first, n: 1 }
  expect(turnDifferences([first, second], [first, second])).toEqual([])
  expect(turnDifferences([first, second], [
    { ...first, requests: [call, call] }, { ...second, requests: [] },
  ])).toHaveLength(2)
  expect(turnDifferences([first], [{ ...first, firstTextFrame: 'assistant' }])).toHaveLength(1)
  const imports = [
    'src/tools/GitHubIntelligenceTool/gate.ts', 'src/tools/ResearchLibraryTool/gate.ts',
    'src/tools/GitHubIntelligenceTool/dispatch.ts', 'src/services/research/context/control.ts',
    'src/tools/ResearchBrainstormTool/ResearchBrainstormTool.ts',
  ]
  expect(unexpectedImports({ loaded: imports } as Sample['probe'])).toEqual(imports.slice(2))
})
