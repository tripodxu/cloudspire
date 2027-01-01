import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { hash } from './cliReport'
import { answers, freeze, normalize, pair, requireThat, snapshot, type Batch } from './blindProtocol'
import { evaluate, reveal } from './blindScore'

const usage = `Offline reviewer commands. Use a clean evaluation directory outside both candidate workspaces.
bun --no-env-file scripts/quality-gate/research/blind.ts
  input BASE_DRY.json CANDIDATE_DRY.json NEW_INPUT.json
  freeze PLAN.json NEW_FROZEN.json
  normalize STUDY_DIR ORIGIN.json NEW_RUN.json
  pair FROZEN.json NEW_BATCH_DIR [RUN.json ...]
  reveal BATCH_DIR FIRST.json
  score BATCH_DIR AUDIT.json NEW_REPORT.json`

function read(path: string) {
  const stat = lstatSync(path)
  requireThat(stat.isFile() && stat.size <= 64 * 1024 * 1024, 'invalid file')
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(path))
}
const json = (path: string) => JSON.parse(read(path).replace(/^\uFEFF/, ''))
const digest = (value: unknown) => hash(JSON.stringify(value))
function write(path: string, value: unknown) {
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
}
function seal(path: string, data: unknown) {
  write(path, { sha256: digest(data), data })
}
function checked(path: string) {
  const { sha256, data } = json(path)
  requireThat(sha256 === digest(data), 'evaluation record was edited')
  return data
}

export function main(args: string[]) {
  const [command, a = '', b = '', c = ''] = args
  if (command === 'input' && args.length === 4) {
    const before = json(a), after = json(b)
    requireThat(before.status === 'dry-run' && after.status === 'dry-run', 'expected two dry runs')
    return write(c, snapshot(before, after))
  }
  if (command === 'freeze' && args.length === 3) return seal(b, freeze(json(a)))
  if (command === 'normalize' && args.length === 4) {
    return seal(c, normalize(json(join(a, 'summary.json')), read(join(a, 'answer.md')), json(b)))
  }
  if (command === 'pair' && args.length >= 3) {
    const plan = freeze(checked(a))
    const batch = pair(plan, args.slice(3).map(checked))
    mkdirSync(b, { mode: 0o700 })
    seal(join(b, 'private.json'), batch)
    return write(join(b, 'answers.json'), answers(batch))
  }
  if ((command === 'reveal' && args.length === 3) || (command === 'score' && args.length === 4)) {
    const batch: Batch = checked(join(a, 'private.json'))
    const binding = digest(batch)
    requireThat(digest(json(join(a, 'answers.json'))) === digest(answers(batch)), 'edited blind answers')
    const locked = join(a, 'locked.json')
    if (command === 'reveal') {
      const { first, receipts } = reveal(batch, json(b))
      seal(locked, { binding, first })
      return write(join(a, 'receipts.json'), receipts)
    }
    const lockedReview = checked(locked)
    requireThat(lockedReview.binding === binding, 'unrelated assessment')
    const { first, receipts } = reveal(batch, lockedReview.first)
    requireThat(digest(json(join(a, 'receipts.json'))) === digest(receipts), 'edited receipts')
    const audit = json(b)
    return write(c, { protocol: digest(batch.plan), binding, first: digest(first), audit: digest(audit),
      ...evaluate(batch, first, audit) })
  }
  throw Error(usage)
}

if (import.meta.main) {
  if (process.argv.length < 3 || process.argv[2] === '--help') console.log(usage)
  else {
    try { main(process.argv.slice(2)) }
    catch (error) {
      // Never print rejected input, full paths, receipts or private target values.
      const reason = error instanceof Error && error.name === 'Error' && !('code' in error)
        ? error.message : 'Invalid input, missing file or existing output.'
      console.error(reason)
      process.exitCode = 1
    }
  }
}
