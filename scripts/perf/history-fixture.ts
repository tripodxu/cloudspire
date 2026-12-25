/**
 * Deterministic synthetic Claude-Code transcript fixtures for the offline
 * performance harness (W0).
 *
 * Everything is derived from the numeric seed, never from a real chat export.
 * The same seed and message count produce byte-identical output, so baseline
 * and candidate runs share exactly the same input.
 *
 *   bun run scripts/perf/history-fixture.ts --out artifacts/perf/fixtures --seed 96 --messages 10000,100000
 */
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

export const HISTORY_FIXTURE_GENERATOR = 'cloudspire-history-fixture'
export const HISTORY_FIXTURE_GENERATOR_VERSION = 2
export const DEFAULT_FIXTURE_SEED = 96

export type HistoryFixtureOptions = {
  messages: number
  seed: number
}

export type HistoryFixtureManifest = {
  generator: string
  generatorVersion: number
  seed: number
  requestedMessages: number
  records: number
  conversationMessages: number
  userMessages: number
  assistantMessages: number
  toolCallCount: number
  toolResultCount: number
  imageBlockCount: number
  bytes: number
  sha256: string
  expectedIdsDigest: string
  expectedIds: string[]
  expectedCheckpointUserIds: string[]
  expectedCheckpointIdsDigest: string
  firstMessageId: string
  lastMessageId: string
  mockResponses: {
    firstAssistantPreview: string
    lastAssistantPreview: string
  }
}

export type HistoryFixtureResult = {
  path: string
  manifestPath: string
  manifest: HistoryFixtureManifest
}

function seededDigest(seed: number, label: string): string {
  return createHash('sha256').update(`cloudspire-history-fixture:${seed}:${label}`).digest('hex')
}

function seededInt(seed: number, label: string, modulo: number): number {
  return Number.parseInt(seededDigest(seed, label).slice(0, 8), 16) % modulo
}

function isoAt(index: number): string {
  // Deterministic monotonically increasing timestamps starting 2026-01-01T00:00:00Z.
  const base = Date.UTC(2026, 0, 1, 0, 0, 0)
  return new Date(base + index * 1500).toISOString()
}

const CODE_SAMPLES = [
  '```ts\nexport function sum(values: number[]): number {\n  return values.reduce((total, value) => total + value, 0)\n}\n```',
  '```python\ndef fib(n: int) -> int:\n    a, b = 0, 1\n    for _ in range(n):\n        a, b = b, a + b\n    return a\n```',
  '```rust\nfn main() {\n    let values: Vec<i32> = (0..10).collect();\n    println!("{:?}", values);\n}\n```',
]
const CHINESE_SAMPLES = [
  '请检查这个目录的配置，并说明每个文件的作用。',
  '帮我梳理一下本地索引构建的流程，重点看增量更新与恢复逻辑。',
  '这个测试失败是否和 Windows 路径分隔符有关？请给出最小复现。',
  '把刚才的改动整理成一份清单，并标注回退方式。',
  '这段流式输出会在切换标签后继续吗？需要验证重连和后台通知。',
]
const TOOL_NAMES = ['Read', 'Grep', 'Glob', 'Bash', 'Edit']
// 1x1 transparent PNG, small enough to keep fixtures compact while still
// exercising image-block decoding and attachment preview paths.
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

type WriteResult = { done: true } | { done: false; drain: Promise<void> }

function createSessionId(seed: number): string {
  const hex = seededDigest(seed, 'session')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join('-')
}

export async function generateHistoryFixture(
  options: HistoryFixtureOptions,
  outputPath: string,
): Promise<HistoryFixtureResult> {
  if (!Number.isSafeInteger(options.messages) || options.messages < 2) {
    throw new Error('messages must be a safe integer of at least 2')
  }
  if (!Number.isSafeInteger(options.seed) || options.seed < 0) {
    throw new Error('seed must be a non-negative safe integer')
  }
  const sessionId = createSessionId(options.seed)
  const cwd = `C:\\perf-fixture-${options.seed}\\workspace`
  const hash = createHash('sha256')
  const stream = createWriteStream(outputPath, { encoding: 'utf8' })
  let streamError: Error | null = null
  stream.on('error', error => { streamError = error as Error })
  let bytes = 0
  let records = 0
  let userMessages = 0
  let assistantMessages = 0
  let toolCallCount = 0
  let toolResultCount = 0
  let imageBlockCount = 0
  const expectedIds: string[] = []
  const expectedCheckpointUserIds: string[] = []
  let firstAssistantPreview = ''
  let lastAssistantPreview = ''
  let previousId: string | null = null
  let pendingToolUse: { id: string; name: string; input: Record<string, unknown> } | null = null

  const write = async (line: string) => {
    if (streamError) throw streamError
    bytes += Buffer.byteLength(line, 'utf8')
    if (!stream.write(line)) {
      await new Promise<void>(done => stream.once('drain', done))
    }
    hash.update(line)
  }

  for (let index = 0; index < options.messages; index++) {
    const label = `message:${index}`
    const isUser = index % 2 === 0
    const uuid = `${isUser ? 'u' : 'a'}-${seededDigest(options.seed, label).slice(0, 16)}`
    const parentUuid = previousId
    previousId = uuid
    const timestamp = isoAt(index)
    expectedIds.push(uuid)
    records++

    if (isUser) {
      userMessages++
      if (!pendingToolUse) expectedCheckpointUserIds.push(uuid)
      let content: unknown
      if (pendingToolUse) {
        const { id, name } = pendingToolUse
        const outputSize = 64 + seededInt(options.seed, `${label}:out`, 400)
        const output = `tool ${name} result ${'x'.repeat(outputSize)}`
        const toolResult = {
          type: 'tool_result',
          tool_use_id: id,
          content: output,
        }
        toolResultCount++
        const blocks: unknown[] = [toolResult]
        const wantsImage = seededInt(options.seed, `${label}:img`, 37) === 0
        if (wantsImage) {
          blocks.push({
            type: 'image',
            source: { type: 'base64', media_type: 'image/png', data: TINY_PNG_BASE64 },
          })
          imageBlockCount++
        }
        content = blocks
        pendingToolUse = null
      } else {
        const sample = CHINESE_SAMPLES[seededInt(options.seed, `${label}:text`, CHINESE_SAMPLES.length)]!
        const wantsCode = seededInt(options.seed, `${label}:code`, 5) === 0
        content = wantsCode
          ? `${sample}\n\n${CODE_SAMPLES[seededInt(options.seed, `${label}:code-sample`, CODE_SAMPLES.length)]}`
          : `${sample} (#${index}, seed ${options.seed})`
      }
      const record = {
        parentUuid,
        isSidechain: false,
        userType: 'external',
        cwd,
        sessionId,
        version: '0.9.6',
        gitBranch: '',
        type: 'user',
        message: { role: 'user', content },
        uuid,
        timestamp,
      }
      await write(`${JSON.stringify(record)}\n`)
      continue
    }

    assistantMessages++
    const textSample = CHINESE_SAMPLES[seededInt(options.seed, `${label}:reply`, CHINESE_SAMPLES.length)]!
    const reply = `收到，已处理第 ${index} 条请求：${textSample}`
    const blocks: unknown[] = [{ type: 'text', text: reply }]
    const wantsTool = seededInt(options.seed, `${label}:tool`, 3) === 0
    if (wantsTool) {
      const toolName = TOOL_NAMES[seededInt(options.seed, `${label}:tool-name`, TOOL_NAMES.length)]!
      const toolId = `toolu_${seededDigest(options.seed, `${label}:tool-id`).slice(0, 20)}`
      const input =
        toolName === 'Bash'
          ? { command: `echo fixture-${index}`, description: 'Fixture command' }
          : toolName === 'Edit'
            ? { file_path: `${cwd}\\src\\fixture-${index}.ts`, old_string: 'a', new_string: 'b' }
            : { file_path: `${cwd}\\src\\fixture-${index}.ts` }
      blocks.push({ type: 'tool_use', id: toolId, name: toolName, input })
      pendingToolUse = { id: toolId, name: toolName, input }
      toolCallCount++
    } else if (seededInt(options.seed, `${label}:long`, 53) === 0) {
      // Occasionally emit an intentionally long single line to exercise line
      // splitting, truncation previews and UTF-8 boundary handling.
      blocks.push({ type: 'text', text: `长行样本：${'测'.repeat(2048)}` })
    }
    const preview = reply.slice(0, 80)
    if (!firstAssistantPreview) firstAssistantPreview = preview
    lastAssistantPreview = preview
    const record = {
      parentUuid,
      isSidechain: false,
      userType: 'external',
      cwd,
      sessionId,
      version: '0.9.6',
      gitBranch: '',
      type: 'assistant',
      message: {
        id: `msg_${seededDigest(options.seed, `${label}:msg`).slice(0, 16)}`,
        type: 'message',
        role: 'assistant',
        model: 'claude-synthetic-benchmark',
        content: blocks,
        stop_reason: wantsTool ? 'tool_use' : 'end_turn',
        usage: { input_tokens: 16, output_tokens: 24 },
      },
      uuid,
      timestamp,
    }
    await write(`${JSON.stringify(record)}\n`)
  }

  await new Promise<void>((done, reject) => {
    stream.once('error', reject)
    stream.end(done)
  })
  const sha256 = hash.digest('hex')
  const expectedIdsDigest = createHash('sha256').update(expectedIds.join('\n')).digest('hex')
  const manifest: HistoryFixtureManifest = {
    generator: HISTORY_FIXTURE_GENERATOR,
    generatorVersion: HISTORY_FIXTURE_GENERATOR_VERSION,
    seed: options.seed,
    requestedMessages: options.messages,
    records,
    conversationMessages: userMessages + assistantMessages,
    userMessages,
    assistantMessages,
    toolCallCount,
    toolResultCount,
    imageBlockCount,
    bytes,
    sha256,
    expectedIdsDigest,
    expectedIds,
    expectedCheckpointUserIds,
    expectedCheckpointIdsDigest: createHash('sha256').update(expectedCheckpointUserIds.join('\n')).digest('hex'),
    firstMessageId: expectedIds[0]!,
    lastMessageId: expectedIds[expectedIds.length - 1]!,
    mockResponses: { firstAssistantPreview, lastAssistantPreview },
  }
  const manifestPath = `${outputPath}.manifest.json`
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
  return { path: outputPath, manifestPath, manifest }
}

export function parseHistoryFixtureArgs(argv: string[]) {
  let out = 'artifacts/perf/fixtures'
  let seed = DEFAULT_FIXTURE_SEED
  let sizes = [10000]
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '--out') out = argv[++index] ?? out
    else if (arg === '--seed') seed = Number(argv[++index])
    else if (arg === '--messages') {
      sizes = (argv[++index] ?? '').split(',').map(value => Number(value.trim()))
    } else throw new Error(`Unknown argument: ${arg}`)
  }
  if (!Number.isFinite(seed)) throw new Error('--seed must be a number')
  if (sizes.some(size => !Number.isSafeInteger(size) || size < 2)) {
    throw new Error('--messages must be a comma separated list of integers >= 2')
  }
  return { out: resolve(out), seed, sizes }
}

export async function main(argv: string[] = process.argv.slice(2)) {
  const options = parseHistoryFixtureArgs(argv)
  await mkdir(options.out, { recursive: true })
  const results: Array<{ file: string; manifest: string; sha256: string; bytes: number; records: number }> = []
  for (const size of options.sizes) {
    const target = join(options.out, `history-${size}.jsonl`)
    const result = await generateHistoryFixture({ messages: size, seed: options.seed }, target)
    results.push({
      file: target,
      manifest: result.manifestPath,
      sha256: result.manifest.sha256,
      bytes: result.manifest.bytes,
      records: result.manifest.records,
    })
  }
  process.stdout.write(`${JSON.stringify({ seed: options.seed, fixtures: results }, null, 2)}\n`)
}

if (import.meta.main) {
  main().catch(error => {
    process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}