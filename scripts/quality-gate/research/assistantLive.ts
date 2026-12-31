#!/usr/bin/env bun
// Manual only. Folder discovery is confined to a disposable offline copy.
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../../pr/test-environment'
import { createResearchFiles } from '../../../desktop/electron/services/researchFiles'
import { zh } from '../../../desktop/src/i18n/locales/zh'
import { planResearch, sourceReadingScope } from '../../../desktop/src/pages/research/assistant/intent'
import { prepareStudy } from '../../../desktop/src/pages/research/assistant/study'
import type { BoundModel } from '../../../src/server/services/research/brainstorm/inference'

const root = resolve(import.meta.dir, '../../..')
const documents = [
  ['Xiao-2023-HESS-4563.pdf', '1c68fc90697560cf884c1657ae9b6bda9abcf3c39d9031032baa042b69c95ef6'],
  ['Li-2023-HESS-1033.pdf', 'a80a799920046a9e4e79d8c2d63b58aac573aa7b6aa7f7e2e1b5adad211e72f9'],
] as const
const usage = 'Use --local for offline direct-file checks, --local-folder for isolated offline folder discovery (exit 2 if a paper lacks directed hits), or --allow-live for up to two saved-provider calls on direct files only. Only the two published, digest-checked HESS PDFs in artifacts/Zhengzhou-720 are accepted.'

export function assistantMode(args: string[]) {
  if (!args.length || args.length === 1 && args[0] === '--help') return 'help'
  if (args.length !== 1) return 'invalid'
  switch (args[0]) {
    case '--local-folder': return 'folder'
    case '--local': return 'local'
    case '--allow-live': return 'live'
    default: return 'invalid'
  }
}

function requireCondition(value: unknown, message: string): asserts value {
  if (!value) throw new CheckFailed(message)
}
class CheckFailed extends Error {}

async function run(live: boolean) {
  const started = Date.now()
  const config = live ? process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude') : undefined
  const home = mkdtempSync(join(tmpdir(), 'cloudspire-paper-path-'))
  const workDir = join(home, 'project')
  const original = { ...process.env }
  const env = createSandboxedTestEnvironment(home, {
    CLOUDSPIRE_SKIP_DOTENV: '1', CLOUDSPIRE_DISABLE_TERMINAL_SHELL_ENV: '1',
    CLOUDSPIRE_LOCAL_ACCESS_TOKEN: crypto.randomUUID(),
    DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    CLAUDE_CODE_LOCAL_SKIP_REMOTE_PREFETCH: '1', DISABLE_AUTOUPDATER: '1',
  })
  const control = new AbortController()
  const { signal } = control
  let phase = 'isolation'
  try {
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, env)
    mkdirSync(workDir)
    const { resolveResearchSelection } = await import('../../../src/shared/research')
    const { sessionService } = await import('../../../src/server/services/sessionService')
    const { paperHost } = await import('../../../src/server/services/research/library/host')
    const { importPaper, importSchema } = await import('../../../src/server/services/research/library/ingest')
    const { resolveWithAnchor } = await import('../../../src/server/services/research/library/reading')
    const { projectForSession } = await import('../../../src/server/services/research/brainstorm/project')
    const { runInput } = await import('../../../src/server/services/research/brainstorm/contracts')
    const { createBrainstormHost, desktopSources } = await import('../../../src/server/services/research/brainstorm/host')
    const { migrationMaintenance } = await import('../../../src/server/migrationMaintenance')
    const { getClaudeConfigHomeDir } = await import('../../../src/utils/envUtils')
    requireCondition(getClaudeConfigHomeDir() === env.CLAUDE_CONFIG_DIR && getClaudeConfigHomeDir() !== config, 'State was not isolated')
    phase = 'public inputs'
    const paths = documents.map(([name]) => join(root, 'artifacts', 'Zhengzhou-720', name))
    const request = planResearch({ text: paths.join('\n'), workDir, attachments: [], enabled: true, reuse: false })
    requireCondition(request?.type === 'local' && request.innovate && request.papers.length === 2 &&
      !request.question && !request.materials.length && !request.repositories.length, 'Path-only routing failed')
    const files = createResearchFiles(() => true)
    const { sessionId } = await sessionService.createSession(workDir)
    const enable = { expectedRevision: 'off', value: true, requestId: crypto.randomUUID() }
    const library = await paperHost.select(sessionId, { ...enable, module: 'papers' })
    await paperHost.watch(sessionId, library.revision, signal).getReader().read()
    const op = await paperHost.access(sessionId, library.revision, signal, true)
    const picks = []
    const sizes: number[] = []
    try {
      for (const [index, input] of request.papers.entries()) {
        const [name, sha] = documents[index]!
        requireCondition('path' in input && paths[index] === input.path, 'Unexpected file path')
        const file = await files.readResearchFile(input.path)
        requireCondition(file && file.name === name &&
          createHash('sha256').update(Buffer.from(file.data, 'base64')).digest('hex') === sha,
        'Missing or changed public PDF. Check the demonstration materials.')
        const result = await importPaper(op, importSchema.parse({
          requestId: crypto.randomUUID(), pdf: { storage: 'managed', ...file },
        }))
        const item = result.items[0]!
        const entry = op.store.require(item.id, item.revision)
        const source = entry.attachments.find(a => a.sourceId === item.sourceId && a.fingerprint === sha)
        requireCondition(source?.count, 'No readable text')
        sizes.push(source.count)
        picks.push({ id: item.id, revision: item.revision, sourceId: source.sourceId, sourceRevision: source.revision })
      }
      paperHost.choose(sessionId, op, picks, crypto.randomUUID())
    } finally { op.store.close() }
    phase = 'local reading'
    const { handlePapersApi } = await import('../../../src/server/api/research/papers')
    const { readPaperEvidence } = await import('../../../desktop/src/pages/research/assistant/paperReading')
    const offline = planResearch({
      text: ['请对比这些论文的方法和结果', ...paths].join('\n'), workDir, attachments: [], enabled: false, reuse: false,
    })
    requireCondition(offline?.type === 'local' && !offline.innovate && offline.papers.length === picks.length &&
      sourceReadingScope(offline.question) === 'papers', 'Offline reading intent failed')
    // Dispatch the same local-only routes without opening a socket or sharing
    // text with a model. Only locations, not the licensed passages, are logged.
    const reading = await readPaperEvidence({
      signal,
      async post<T>(action: string, data: unknown) {
        requireCondition(['overview', 'locate', 'review'].includes(action), 'Unexpected paper reading request')
        const url = new URL('http://127.0.0.1/api/research/papers/' + action)
        url.searchParams.set('sessionId', sessionId)
        url.searchParams.set('revision', library.revision)
        const response = await handlePapersApi(new Request(url, {
          method: 'POST', signal, body: JSON.stringify(data),
          headers: { Authorization: 'Bearer ' + env.CLOUDSPIRE_LOCAL_ACCESS_TOKEN, 'Content-Type': 'application/json' },
        }), url, url.pathname.split('/').filter(Boolean), { requestKind: 'local-trusted' })
        requireCondition(response.ok, 'Paper reading ' + action + ' failed (' + response.status + ')')
        return await response.json() as T
      },
    }, picks, documents.map(([name]) => name))
    const locations = reading.papers.map(paper => paper.items.map(({ page, paragraph, section, ocr }) =>
      ({ page, paragraph, section, ocr })))
    requireCondition(locations.length === documents.length && locations.every(items => items.length), 'Incomplete paper overview')
    console.log(JSON.stringify({ localPassages: locations, incomplete: reading.incomplete }))
    const stages: string[] = []
    const replies: Array<{ stage: string; length: number; structured: boolean; metered: boolean }> = []
    let model: BoundModel | undefined
    let target
    if (config) {
      phase = 'active saved provider'
      // Only the approved live process can read the selected provider. Its
      // credentials stay in memory, outside reports, sandboxes and prompts.
      const { loadProviderIndex } = await import('../providerTargets')
      const { activeId } = loadProviderIndex(config)
      const { readSavedProviderRuntime } = await import('../../../src/server/services/providerRuntimeEnv')
      const { bindModel } = await import('../../../src/server/services/research/brainstorm/provider')
      const provider = activeId && readSavedProviderRuntime(config, activeId)?.provider
      requireCondition(provider && provider.models.main, 'No active saved API model')
      const current = () => !signal.aborted && loadProviderIndex(config).activeId === activeId
      const bound = bindModel(provider, provider.models.main, current)
      requireCondition(bound, 'Active model does not support metered research')
      target = { provider: provider.name, model: provider.models.main.replace(/\[(?:1|2)m\]/gi, '') }
      model = {
        ...bound,
        async prepare(payload) {
          requireCondition(![...paths, ...documents.map(([name]) => name), home, sessionId].some(value =>
            payload.content.includes(value) || payload.content.includes(JSON.stringify(value).slice(1, -1))),
          'Local location or identifier would leave the project')
          const prepared = await bound.prepare(payload)
          if (!prepared) return null
          return {
            ...prepared,
            async send(abort) {
              requireCondition(stages.length < 2, 'Live budget exceeded')
              stages.push(payload.stage)
              console.log('Live call ' + stages.length + ' / 2 · ' + payload.stage)
              const reply = await prepared.send(abort)
              let structured = false
              try { structured = !!JSON.parse(reply.text) } catch { /* never log raw provider responses */ }
              replies.push({ stage: payload.stage, structured, length: reply.text.length, metered: !!reply.usage })
              return reply
            },
          }
        },
      }
    }
    phase = 'research and verification'
    const study = createBrainstormHost({
      home: ':memory:',
      project: async () => ({ ...await projectForSession(sessionId), model,
        selection: resolveResearchSelection({ version: 1, papers: true, brainstorm: true }) }),
      sources: project => desktopSources(project.selection),
    })
    try {
      const selection = await study.select(sessionId, { ...enable, module: 'brainstorm' }, () => true, signal)
      const binding = { sessionId, revision: selection.revision }
      // The real client consumes heartbeats throughout a slow provider call.
      // An unread stream is deliberately revoked by the host.
      const events = study.watch(binding, signal).getReader()
      const first = await events.read()
      requireCondition(!first.done && JSON.parse(new TextDecoder().decode(first.value)).type === 'ready', 'Study not ready')
      const listening = (async () => {
        for (;;) {
          const event = await events.read()
          if (event.done) return
          if (new TextDecoder().decode(event.value).trim()) {
            control.abort()
            return
          }
        }
      })().catch(() => control.abort())
      const api = await study.open(binding, signal)
      const input = runInput.parse(prepareStudy(request, 'zh', selection, { picks, readable: 2 }, undefined, target,
        zh['research.assistant.paperQuestion']))
      requireCondition(!!input.model === live && input.paperOverview && !input.materials.length, 'Incorrect default study')
      const { runId } = await api.create(input)
      await migrationMaintenance.drain()
      const result = await api.get(runId)
      phase = 'source verification'
      const report = result.report
      const verified = []
      const reader = await paperHost.access(sessionId, library.revision, signal)
      try {
        for (const { ref, quote } of report?.evidence ?? []) {
          const original = await api.verify(runId, ref.digest)
          const location = await resolveWithAnchor(reader, ref)
          const index = picks.findIndex(pick => pick.sourceId === ref.sourceId && pick.sourceRevision === ref.revision)
          requireCondition(index >= 0 && original.quote === quote && location.status === 'verified' &&
            location.quote === quote && location.anchor.page > 0, 'Source mismatch')
          verified.push({ name: documents[index]![0], page: location.anchor.page, digest: ref.digest })
        }
      } finally { reader.store.close() }
      const candidates = report?.candidates ?? []
      const critiques = candidates.flatMap(candidate => candidate.critiques).length
      const summary = {
        mode: live ? 'live' : 'local', elapsedMs: Date.now() - started, units: sizes, status: result.status,
        reasons: result.reasons, stages, replies, usage: result.usage,
        verified: verified.length, documents: new Set(verified.map(row => row.name)).size,
        hypotheses: candidates.length, critiques,
      }
      console.log(JSON.stringify(summary))
      if (live) {
        const dir = join(root, 'artifacts', 'research-live')
        mkdirSync(dir, { recursive: true })
        const name = 'paper-path-' + started + '.json'
        writeFileSync(join(dir, name), JSON.stringify({
          ...summary, question: input.question, sources: verified, candidates,
        }, null, 2) + '\n', { flag: 'wx' })
        console.log('Local evidence · artifacts/research-live/' + name)
      }
      requireCondition(result.status === 'completed' && verified.length && summary.documents === 2, 'Incomplete evidence')
      if (live) requireCondition(stages.join(',') === 'propose,challenge' && candidates.length && critiques &&
        replies.length === 2 && replies.every(reply => reply.metered), 'Incomplete live proposal or review')
      else requireCondition(!result.usage.modelCalls && !stages.length, 'Unexpected model call')
      await events.cancel()
      await listening
    } finally {
      study.closeAll()
      paperHost.revoke(sessionId)
      await migrationMaintenance.drain()
    }
  } catch (error) {
    console.error(error instanceof CheckFailed ? error.message : 'Check failed during ' + phase)
    process.exitCode = 1
  } finally {
    control.abort()
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, original)
    removeTestSandbox(home, 'research-assistant')
  }
}

if (import.meta.main) {
  const mode = assistantMode(process.argv.slice(2))
  if (mode === 'folder') {
    const { runAssistantFolder } = await import('./assistantFolder')
    await runAssistantFolder(documents)
  } else if (mode === 'live' || mode === 'local') await run(mode === 'live')
  else {
    console.log(usage)
    if (mode === 'invalid') process.exitCode = 1
  }
}
