import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { LiveContext } from '../agent-flow/live'
import type { MockReply, MockRequest } from './scriptedModel'

export const studyTrigger = 'MOCK_RESEARCH_STUDY '
const prefix = 'toolu_study_'
const template = 'Protocol (working copy)'
const intro = 'Protocol  \n'
const limits = 'One independent split. Transfer remains untested.\n'
const program = 'console.log("study_check:" + (6 * 7))'
const windows = process.platform === 'win32'
const shell = windows ? 'PowerShell' : 'Bash'
const location = windows ? '(Get-Location).Path' : 'pwd'
// Only the owner of the disposable workspace supplies a command. Never
// construct one from a prompt, a tool result or a generated file.
const programs = new Map<string, { path: string, command: string }>()
type Result = { tool_use_id?: string; is_error?: boolean; content?: unknown }
type Receipt = { id: string; tool: string; usable: boolean; complete?: boolean }

function text(result: Result) {
  const value = result.content
  return Array.isArray(value) ? value.map(block => block.text ?? '').join('\n') : String(value ?? '')
}

function response(rows: Result[], key: string) {
  const result = rows.find(row => row.tool_use_id === prefix + key)
  if (!result || result.is_error) return
  // The CLI can append a reminder after the tool's single JSON line.
  try { return JSON.parse(text(result).split(/\n+<system-reminder>/u, 1)[0]!) } catch { return }
}

function studyResults(request: MockRequest) {
  return (request.messages ?? []).flatMap(m => m.role === 'user' && Array.isArray(m.content)
    ? m.content.filter(block => block.type === 'tool_result' && block.tool_use_id?.startsWith(prefix)) : [])
}

export function studySynthesis(request: MockRequest) {
  const review = response(studyResults(request), 'synthesis')
  return review?.action === 'review' && review.status === 'partial' ? review : undefined
}

export function studyStep(request: MockRequest, key: string) {
  const rows = studyResults(request)
  const result = rows.find(row => row.tool_use_id === prefix + key)
  if (result && !result.is_error) return { text: text(result), data: response(rows, key) }
}

// One real main turn. The script can only learn receipt IDs through inspect
// and analyze on the wire. It has no access to the study implementation.
export function researchStudyReply(request: MockRequest, prompt: string, includeControl = false): MockReply {
  const rows = studyResults(request)
  const done: MockReply = { kind: 'message', stopReason: 'end_turn', content: [
    { type: 'text', text: 'Study fixture complete. See DOI: 10.5555/unverified-fixture.' },
  ] }
  const seen = (key: string) => rows.some(row => row.tool_use_id === prefix + key)
  const fields = request.tools?.find(tool => tool.name === 'ResearchStudy')?.input_schema?.properties
  const call = (key: string, input: Record<string, unknown>, name = 'ResearchStudy'): MockReply => {
    // Check the advertised wire actions on each real request, including the
    // first request of a new turn following a complete study.
    if (name === 'ResearchStudy' && fields && (!fields.action?.enum?.includes(input.action) ||
        ((input.action === 'plan' || key === 'fresh') && (fields.assessments || fields.columns)))) return done
    return { kind: 'message', stopReason: 'tool_use', content: [{ type: 'tool_use', id: prefix + key, name, input }] }
  }
  if (rows.some(r => r.is_error)) return done
  if (!request.tools?.some(tool => tool.name === 'ResearchStudy') && !seen('discover')) {
    return request.tools?.some(tool => tool.name === 'ToolSearch')
      ? call('discover', { query: 'select:ResearchStudy' }, 'ToolSearch') : done
  }
  const spec = prompt.slice(studyTrigger.length)
  if (spec === 'fresh') return seen('fresh') ? done : call('fresh', { action: 'inspect' })
  const [first, second, destination, draftSource] = JSON.parse(spec)
  if (destination === 'weather') {
    const event = { variable: 'precipitation_amount', unit: 'mm', statistic: 'accumulation', durationHours: 24,
      validTime: 'valid', operator: 'gte', threshold: 25, metric: 'csi' }
    if (!seen('rain_plan')) return call('rain_plan', { action: 'plan', purpose: 'analysis', objectives: [
      { id: 'rain', question: 'Does the scheme improve CSI?', test: 'Check two storms', alternative: 'Regime dependence', event },
    ] })
    const ids: string[] = []
    for (const [i, path] of [first, second].entries()) {
      const key = 'rain_' + i
      if (!seen(key)) return call(key, { file_path: path }, 'Read')
      if (!seen(key + '_ids')) return call(key + '_ids', { action: 'inspect' })
      const reads = response(rows, key + '_ids')?.receipts?.filter((item: Receipt) => item.tool === 'Read')
      if (reads?.length !== i + 1 || !reads[0].usable || !reads[0].complete) return done
      if (!seen(key + '_score')) {
        const start = '2024-07-0' + (i + 1) + 'T00:00Z'
        const left = { variable: event.variable, unit: event.unit, statistic: event.statistic, start,
          end: '2024-07-0' + (i + 2) + 'T00:00Z', kind: 'observation', level: { type: 'surface' },
          space: { support: 'station', id: 'network' }, coverage: { valid: 3, expected: 3 } }
        return call(key + '_score', { action: 'analyze', objective: 'rain', source: reads[0].id,
          columns: { reference: 'obs', estimate: 'scheme', baseline: 'control', keys: ['site'] },
          comparison: { left, right: { ...left, kind: 'forecast', issuedAt: start } } })
      }
      const score = response(rows, key + '_score')
      if (score?.status !== 'computed') return done
      ids.push(score.id)
    }
    const metric = 'event.delta.csi'
    const claim = { id: 'rain', claim: 'The scheme improves CSI across storms.',
      basis: { id: ids[0], metric }, check: { id: ids[1], metric } }
    if (!seen('rain_claim')) return call('rain_claim', { action: 'review', assessments: [{ ...claim, verdict: 'supported' }] })
    if (!seen('rain_review')) return call('rain_review', { action: 'review', assessments: [
      { ...claim, verdict: 'inconclusive', limitation: 'Opposite score differences across storms.' },
    ] })
    return done
  }
  if (destination === 'literature') {
    if (!seen('paper_plan')) return call('paper_plan', { action: 'plan', purpose: 'literature', objectives: [
      { id: 'gain', question: 'Is there a gain?', test: 'Compare estimates', alternative: 'Site effects',
        searches: [{ angle: 'counter', query: 'site replication null findings' }] },
      ...(includeControl ? [{ id: 'north', question: 'Is the northern gain reproducible?',
        test: 'Look for a northern replication', alternative: 'One sample only' }] : []),
    ] })
    if (!seen('positive')) return call('positive', { file_path: first }, 'Read')
    if (!seen('negative')) return call('negative', { file_path: second }, 'Read')
    if (!seen('screen')) return call('screen', { action: 'inspect' })
    const [negative, positive] = response(rows, 'screen')?.receipts?.filter((r: Receipt) =>
      r.tool === 'Read' && r.complete && r.usable) ?? []
    if (!positive || !negative) return done
    const northern = { id: positive.id, paper: { title: 'Northern sample', doi: '10.5555/north' }, quote: 'The gain was positive.' }
    if (!seen('synthesis')) return call('synthesis', { action: 'review', assessments: [{
      id: 'gain', claim: 'The estimate improves at both sites.', verdict: 'inconclusive', limitation: 'Match the sites before pooling.',
      papers: [
        { ...northern, relation: 'supports' },
        { id: negative.id, paper: { title: 'Southern sample', arxiv: '2410.00001v1' }, quote: 'The gain was negative.', relation: 'contradicts' },
      ],
    }, ...(includeControl ? [{
      id: 'north', claim: 'The northern gain is reproducible.', verdict: 'inconclusive',
      limitation: 'Only one northern sample was available.',
      basis: northern,
    }] : [])] })
    return { kind: 'message', stopReason: 'end_turn', content: [
      { type: 'text', text: 'Study fixture complete. Results conflict across sites. DOI: 10.5555/north. See arXiv:2410.00001v1. DOI: 10.5555/unverified-fixture.' },
    ] }
  }
  if (!seen('plan')) return call('plan', {
    action: 'plan', purpose: 'analysis', objectives: [
      { id: 'fit', question: 'Is the estimate better?', test: 'Compare MSE on two splits', alternative: 'Missing pairs' },
      { id: 'transfer', question: 'Will this transfer?', test: 'Check another site', alternative: 'Site effects' },
    ],
  })
  const original = (key: string) => response(rows, key)?.receipts?.find((r: Receipt) => r.tool === 'Read' && r.complete && r.usable)?.id
  const quality = { column: 'flag', allow: ['01'] }
  const analyze = (key: string, source?: string) => source ? call(key, {
    action: 'analyze', source, objective: 'fit', columns: {
      reference: 'obs', estimate: 'estimate', baseline: 'control', ...(key === 'score' && { quality }),
    },
  }) : done
  if (!seen('first')) return call('first', { file_path: first }, 'Read')
  if (!seen('inspect')) return call('inspect', { action: 'inspect' })
  const source = original('inspect')
  if (!seen('score')) return analyze('score', source)
  const score = response(rows, 'score')
  if (score?.status !== 'computed') return done
  if (!seen('change')) return call('change', { action: 'series', objective: 'fit', source, series: {
    value: 'obs', time: 'valid', quality, stepMinutes: 30, stamp: 'instant',
    at: ['2020-10-30T00:30Z', '2020-10-30T01:00Z', '2020-10-30T01:30Z'],
    change: { from: '2020-10-30T00:00:00Z', to: '2020-10-30T10:00:00+08:00' },
  } })
  const basis = { id: score.id, quote: '"mseSkill":' + score.statistics.mseSkill }
  type Check = { id: string } & ({ quote: string } | { metric: string } | { observation: { column: string, utc: string, value: number } })
  const linked = response(rows, 'commands')?.receipts?.find((row: { programRead?: string }) => row.programRead)
  const review = (key: string, check: Check) => call(key, {
    action: 'review', assessments: [
      { id: 'fit', claim: 'The estimate beats the control on both splits.', verdict: 'refuted', basis, check },
      { id: 'transfer', claim: 'Transfer has not been tested.', verdict: 'blocked', limitation: 'Need a second site.',
        ...(linked && { basis: { id: linked.id, quote: 'study_check:42', definition: { label: 'study_check', code: program } } }),
      },
    ],
  })
  const series = response(rows, 'change')
  if (!series?.statistics?.points) return done
  if (!seen('dependent')) return review('dependent', { id: series.id,
    observation: { column: 'obs', utc: series.statistics.points.p0.utc, value: 4 },
  })
  if (!seen('second')) return call('second', { file_path: second }, 'Read')
  if (!seen('recheck')) return call('recheck', { action: 'inspect' })
  if (!seen('holdout')) return analyze('holdout', original('recheck'))
  const holdout = response(rows, 'holdout')
  if (holdout?.status !== 'computed') return done
  if (destination) {
    if (!seen('template')) return call('template', { file_path: draftSource }, 'Read')
    if (!seen('inspectTemplate')) return call('inspectTemplate', { action: 'inspect' })
    const start = response(rows, 'draft')
    const end = response(rows, 'append')
    if (!seen('draft')) {
      if (!fields?.action?.enum?.includes('stage') || !fields.edits) return done
      const source = original('inspectTemplate')
      if (!source) return done
      return call('draft', { action: 'stage', file_path: destination, source,
        edits: [{ old_string: '(working copy)', new_string: ' \n' }] })
    }
    if (!start?.id || start?.saved !== false) return done
    if (!seen('append')) return call('append', { action: 'stage', file_path: destination, text: limits, after: start.id })
    if (!end?.id || end?.saved !== false) return done
    if (!seen('commit')) {
      if (!request.tools?.some(tool => tool.name === 'Write' && tool.input_schema?.properties?.study_draft)) return done
      return call('commit', { file_path: destination, study_draft: end.id }, 'Write')
    }
    if (!seen('readBack')) return call('readBack', { file_path: destination }, 'Read')
  }
  const fixture = programs.get(spec)
  if (fixture) {
    const read = rows.find(row => row.tool_use_id === prefix + 'program')
    if (!read) return call('program', { file_path: fixture.path }, 'Read')
    if (text(read).split(/\n+<system-reminder>/u, 1)[0]!.replace(/^ *1[\t→]/, '') !== program) return done
    if (!seen('location')) return call('location', { command: location }, shell)
    if (!seen('run')) return call('run', { command: fixture.command }, shell)
    if (!seen('commands')) return call('commands', { action: 'inspect' })
  }
  if (!seen('misquote')) return review('misquote', { id: holdout.id, quote: basis.quote })
  if (!seen('mistyped')) return review('mistyped', { id: holdout.sourceHash, metric: 'mseSkill' })
  const correction = response(rows, 'mistyped')
  if (correction?.restart?.reason !== 'references') return done
  const candidates = correction.repairs?.find((item: { objective: string }) => item.objective === 'fit')
    ?.calculations?.filter((calc: { sourceHash: string, metrics?: string[] }) =>
      calc.sourceHash === holdout.sourceHash && calc.metrics?.includes('mseSkill'))
  if (!seen('review') && candidates?.length === 1) return review('review', { id: candidates[0].id, metric: 'mseSkill' })
  return done
}

export async function runResearchStudy(ctx: LiveContext, readResults: () => Result[]) {
  const files = [join(ctx.workRoot, 'study-first.csv'), join(ctx.workRoot, 'study-check.csv')]
  files.push(join(ctx.workRoot, 'study-protocol.md'), join(ctx.workRoot, 'study-working-copy.md'))
  const spec = JSON.stringify(files)
  const path = join(ctx.workRoot, 'study-check.js')
  assert.ok([process.execPath, path].every(value => /^[\p{L}\p{M}\p{N} ._:/\\+-]+$/u.test(value)),
    'The research fixture needs literal executable and script paths')
  const command = (windows ? '& ' : '') + "'" + process.execPath + "' '" + path + "'"
  const papers = [join(ctx.workRoot, 'study-north.txt'), join(ctx.workRoot, 'study-south.txt')]
  const storms = [join(ctx.workRoot, 'storm-a.csv'), join(ctx.workRoot, 'storm-b.csv')]
  const socket = await ctx.openSocket(await ctx.createSession())
  async function turn(spec: string) {
    const start = socket.messages.length
    const since = readResults().length
    socket.send({ type: 'user_message', content: studyTrigger + spec })
    let end = await socket.waitFor(frame => ['message_complete', 'error', 'permission_request'].includes(frame.type),
      ctx.stepTimeoutMs, 'main conversation study completes', start)
    if (programs.has(spec)) {
      assert.equal(end.type, 'permission_request', 'Staging must lead to an ordinary Write approval')
      assert.equal(end.toolName, 'Write')
      assert.deepEqual(end.input, { file_path: files[2], content: intro + limits })
      assert.ok(!existsSync(files[2]!), 'No part of a draft can be written before approval')
      socket.send({ type: 'permission_response', requestId: end.requestId, allowed: true, rule: 'agent-flow-live' })
      const pending = new Set([location, command])
      while (end.type === 'permission_request') {
        end = await socket.waitFor(frame => ['message_complete', 'error', 'permission_request'].includes(frame.type),
          ctx.stepTimeoutMs, 'review follows the approved research write', socket.messages.indexOf(end, start) + 1)
        if (end.type !== 'permission_request') break
        assert.equal(end.toolName, shell)
        const requested = (end.input as { command?: string })?.command
        assert.ok(requested && pending.delete(requested), 'Unexpected or repeated study command approval')
        assert.deepEqual(end.input, { command: requested })
        assert.equal(readFileSync(path, 'utf8'), program)
        socket.send({ type: 'permission_response', requestId: end.requestId, allowed: true })
      }
    }
    assert.equal(end.type, 'message_complete')
    const visible = socket.messages.slice(start).filter(msg => msg.type === 'content_delta')
      .map(msg => String(msg.text ?? '')).join('')
    assert.match(visible, /Study fixture complete/)
    if (spec === 'fresh') assert.match(visible, /10\.5555\/unverified-fixture/)
    else {
      assert.doesNotMatch(visible, /10\.5555\/unverified-fixture/)
      assert.match(visible, /unverified citation/)
      if (spec.includes('"literature"')) {
        assert.match(visible, /10\.5555\/north/)
        assert.match(visible, /arXiv:2410\.00001v1/)
      }
    }
    const rows = readResults().slice(since).filter(row => row.tool_use_id?.startsWith(prefix))
    for (const row of rows) assert.ok(!row.is_error, row.tool_use_id + ': ' + text(row).slice(0, 250))
    return rows
  }
  try {
    writeFileSync(files[0]!, [
      'obs,estimate,control,flag,valid',
      '1,2,3,01,2020-10-30T00:00:00Z',
      '4,NA,8,01,2020-10-30T00:30:00Z',
      '100,0,1,1,2020-10-30T01:30:00Z',
      '5,7,5,01,2020-10-30T02:00:00Z',
    ].join('\n'))
    // The last two rows keep the skill at -3. Symmetric decimal forecasts
    // must count as a tie even when subtraction in binary would favor one.
    writeFileSync(files[1]!, 'obs,estimate,control\n4,6,5\n6,8,5\n0.2,0.3,0.1\n0.6,0.8,0.55')
    writeFileSync(files[3]!, template, { flag: 'wx' })
    writeFileSync(path, program, { flag: 'wx' })
    programs.set(spec, { path, command })
    ctx.pinRuntime(socket)
    const rows = await turn(spec)
    const get = (key: string) => response(rows, key)
    assert.equal(get('plan')?.status, 'planned')
    assert.deepEqual(get('inspect')?.objectives, ['fit', 'transfer'])
    const source = get('inspect').receipts.find((r: Receipt) => r.tool === 'Read')
    assert.ok(source?.complete && source.usable, 'Read must supply a complete original')
    assert.match(source.id, /^[a-f0-9]{24}$/)
    assert.equal(get('score')?.status, 'computed')
    const { rows: count, valid, missing, qualityRejected, mseSkill } = get('score').statistics
    assert.deepEqual([count, valid, missing, qualityRejected, mseSkill], [4, 2, 1, 1, -0.25])
    const sensitivity = get('score').statistics.baselineReview
    assert.equal(sensitivity.verified, true)
    assert.equal(sensitivity.independent, false)
    assert.deepEqual([sensitivity.improved, sensitivity.tied, sensitivity.worsened], [1, 0, 1])
    assert.deepEqual(sensitivity.leaveOneOut,
      { positive: 1, negative: 0, zero: 0, undefinedCount: 1, firstChangedRow: 1 })
    const { change, points } = get('change').statistics
    assert.deepEqual(points.p0, { row: 2, utc: '2020-10-30T00:30:00.000Z', status: 'ok', value: 4 })
    assert.deepEqual(points.p1, { utc: '2020-10-30T01:00:00.000Z', status: 'absent' })
    assert.deepEqual(points.p2, { row: 3, utc: '2020-10-30T01:30:00.000Z', status: 'qualityRejected' })
    assert.equal(change.status, 'computed')
    assert.deepEqual([change.from.row, change.to.row, change.elapsedMinutes, change.delta], [1, 4, 120, 4])
    assert.deepEqual(change.interior, { gaps: 1, missingSteps: 1, qualityRejected: 1, missing: 0 })
    assert.equal(get('dependent')?.status, 'revise')
    assert.match(get('dependent').issues[0].advice, /independent/)
    const reads = get('recheck').receipts.filter((r: Receipt) => r.tool === 'Read' && r.usable && r.complete)
    assert.equal(reads.length, 2)
    assert.notEqual(reads[0].id, source.id)
    assert.equal(reads[1].id, source.id)
    assert.equal(get('holdout')?.statistics.mseSkill, -3)
    const holdout = get('holdout').statistics.baselineReview
    assert.deepEqual([holdout.verified, holdout.improved, holdout.tied, holdout.worsened], [true, 0, 1, 3])
    assert.equal(get('misquote')?.status, 'revise')
    const issue = get('misquote').issues[0]
    assert.deepEqual([issue.code, issue.objective, issue.link], ['quote', 'fit', 'check'])
    assert.match(issue.advice, /verbatim/)
    const correction = get('mistyped')
    assert.equal(correction?.status, 'revise')
    assert.deepEqual(correction.restart, { reason: 'references', required: ['fit', 'transfer'] })
    assert.equal(correction.repair, undefined)
    assert.doesNotMatch(JSON.stringify(correction), /study_check|obs,estimate,control/)
    assert.equal(get('draft')?.saved, false)
    assert.equal(get('draft')?.bytes, Buffer.byteLength(intro))
    assert.equal(readFileSync(files[3]!, 'utf8'), template)
    assert.equal(get('append')?.parts, 2)
    assert.equal(readFileSync(files[2]!, 'utf8'), intro + limits)
    assert.match(text(rows.find(row => row.tool_use_id === prefix + 'readBack')!), /Transfer remains untested/)
    const inspected = get('commands')
    assert.equal(inspected?.status, 'working')
    const hash = createHash('sha256').update(program).digest('hex').slice(0, 12)
    const script = inspected.receipts.find((r: Receipt & { sourceHash?: string }) => r.tool === 'Read' && r.sourceHash === hash)
    assert.ok(script?.complete && script.usable, 'The program must have a complete original Read')
    assert.match(script.id, /^[a-f0-9]{24}$/)
    const commands = inspected.receipts.filter((r: { kind: string }) => r.kind === 'command')
    assert.equal(commands.length, 2)
    const [run, ordinary] = commands // inspect returns newest first
    assert.deepEqual([ordinary.tool, ordinary.state, run.tool, run.state], [shell, 'ok', shell, 'ok'])
    assert.ok(!('programRead' in ordinary), 'Printing the directory must not count as a program run')
    assert.equal(run.programRead, script.id)
    assert.match(text(rows.find(row => row.tool_use_id === prefix + 'run')!), /^study_check:42(?:\s|$)/)
    const review = get('review')
    assert.equal(review?.status, 'partial')
    assert.match(review.next, /review is partial.+unresolved/i)
    assert.equal(review.blocked, 1)
    assert.equal(review.readBack, 1, 'The approved Write and independent full Read should verify one file')
    const [fit, transfer] = review.assessments
    assert.deepEqual([fit.id, fit.verdict, transfer.id, transfer.verdict], ['fit', 'refuted', 'transfer', 'blocked'])
    const [located] = transfer.links
    assert.equal(located.via, 'program')
    assert.deepEqual([located.id, located.programRead, located.outputLine], [run.id, script.id, 1])
    assert.deepEqual(located.definition, { status: 'located', line: 1, endLine: 1 })
    assert.doesNotMatch(JSON.stringify(review), /study_check|console\.log/)
    assert.deepEqual(fit.links.map((link: { id: string }) => link.id), [get('score').id, get('holdout').id])
    assert.notEqual(get('score').id, get('holdout').id)
    assert.deepEqual([fit.links[1].metric, fit.links[1].value], ['mseSkill', -3])
    assert.doesNotMatch(JSON.stringify(review), /obs,estimate,control|"mseSkill":/)
    writeFileSync(papers[0]!, 'Northern sample\n10.5555/north\nResults\nThe gain was positive.')
    writeFileSync(papers[1]!, 'Southern sample\narXiv:2410.00001v1\nResults\nThe gain was negative.')
    const study = await turn(JSON.stringify([...papers, 'literature']))
    const synthesis = response(study, 'synthesis')
    assert.equal(synthesis?.status, 'partial')
    const unrun = [{ objective: 'gain', angle: 'counter', position: 1, status: 'notRun', attempts: 0, failures: 0 }]
    assert.deepEqual(response(study, 'screen')?.screening, unrun)
    assert.deepEqual(synthesis.screening, unrun)
    assert.doesNotMatch(JSON.stringify([response(study, 'screen'), synthesis]), /site replication null findings/)
    assert.equal(synthesis.assessments[0].synthesis.conflict, true)
    assert.deepEqual(synthesis.assessments[0].links.map((link: { via: string }) => link.via), ['paper', 'paper'])
    assert.deepEqual(synthesis.assessments[0].synthesis.groups, [[0], [1]])
    assert.doesNotMatch(JSON.stringify(synthesis), /The gain was|Northern sample|Southern sample/)
    for (const [i, path] of storms.entries()) {
      const rows = [i ? 'A,25,24,30' : 'A,25,25,24', 'B,6,6,6', 'C,0,0,0']
      writeFileSync(path, ['valid,site,obs,scheme,control', ...rows.map(row => '2024-07-0' + (i + 2) + 'T00:00Z,' + row)].join('\n'))
    }
    const weather = await turn(JSON.stringify([...storms, 'weather']))
    assert.equal(response(weather, 'rain_0_score')?.statistics.event.delta.csi, 1)
    assert.equal(response(weather, 'rain_1_score')?.statistics.event.changes.lostHits, 1)
    assert.equal(response(weather, 'rain_claim')?.status, 'revise')
    const rain = response(weather, 'rain_review')
    assert.equal(rain?.status, 'partial')
    assert.deepEqual(rain.assessments[0].links.map((link: { via: string }) => link.via), ['calculation', 'calculation'])
    assert.deepEqual(rain.assessments[0].links.map((link: { value: number }) => link.value), [1, -1])
    const fresh = response(await turn('fresh'), 'fresh')
    assert.equal(fresh?.status, 'idle')
    assert.deepEqual(fresh.receipts, [])
  } finally {
    if (programs.delete(spec)) rmSync(path, { force: true })
    socket.close()
    for (const path of [...files, ...papers, ...storms]) rmSync(path, { force: true })
  }
}
