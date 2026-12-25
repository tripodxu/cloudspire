#!/usr/bin/env bun
/**
 * D0 / Q1 deterministic contract extractor and semantic comparator.
 *
 * Uses the repository's own TypeScript compiler (`desktop/node_modules/typescript`)
 * to parse `DesktopHost` (including nested groups/methods/optionality/signatures)
 * and `ELECTRON_IPC_CHANNELS` directly from frozen `git show <sha>:<path>` blobs
 * and compare them against the working tree / candidate revision.
 *
 * Also inventories server API, WS, CLI, SDK, desktop routes, locales, IM adapters,
 * and provides a noise-normalizing semantic event comparator with counterexample
 * support.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import type tsNamespace from 'typescript'

const require = createRequire(import.meta.url)
const ts = require(resolve('desktop/node_modules/typescript/lib/typescript.js')) as typeof tsNamespace

export const BASELINE_SOURCE_COMMIT = 'd38d80ec42a7e39967fe01ddc45e1dcb1ff6cbc0'

export type HostMethodSpec = {
  group: string
  groupOptional: boolean
  path: string
  optional: boolean
  parameters: string
  returnType: string
  signature: string
  isEventSubscription: boolean
}

export type HostLeafFieldSpec = {
  path: string
  optional: boolean
  typeText: string
}

export type DesktopHostContractSnapshot = {
  sourceRef: string
  blobSha?: string
  groups: Array<{ name: string; optional: boolean; methodCount: number }>
  methods: HostMethodSpec[]
  nonMethodLeafFields: HostLeafFieldSpec[]
  capabilities: string[]
  hostKinds: string[]
}

export type IpcChannelSnapshot = {
  sourceRef: string
  blobSha?: string
  invokeChannels: Record<string, string>
  eventChannels: Record<string, string>
  internalChannels: Record<string, string>
}

export type RepoSurfaceInventory = {
  sourceRef: string
  serverApiModules: string[]
  sdkModules: string[]
  localeFiles: string[]
  localeKeyCounts: Record<string, number>
  adapterDirs: string[]
  desktopPages: string[]
  wsClientMessageTypes: string[]
  wsServerMessageTypes: string[]
}

export type ContractDiffResult = {
  ok: boolean
  errors: string[]
  warnings: string[]
  summary: {
    baselineGroups: number
    candidateGroups: number
    baselineMethods: number
    candidateMethods: number
    baselineLeafFields: number
    candidateLeafFields: number
    baselineCapabilities: number
    candidateCapabilities: number
    baselineInvokeChannels: number
    candidateInvokeChannels: number
    baselineEventChannels: number
    candidateEventChannels: number
    baselineInternalChannels: number
    candidateInternalChannels: number
    missingMethods: string[]
    addedMethods: string[]
    changedMethods: string[]
    missingChannels: string[]
    leakedInternalChannels: string[]
  }
}

export function readGitBlob(ref: string, repoPath: string, cwd = process.cwd()): { content: string; blobSha: string } {
  const normalized = repoPath.replaceAll('\\', '/')
  const tree = spawnSync('git', ['ls-tree', ref, normalized], { cwd, encoding: 'utf8' })
  if (tree.status !== 0 || !tree.stdout.trim()) {
    throw new Error(`Unable to resolve git blob ${ref}:${normalized}: ${tree.stderr.trim()}`)
  }
  const match = tree.stdout.trim().match(/^\d+\s+blob\s+([0-9a-f]{40})\t/i)
  const blobSha = match?.[1] ?? ''
  const show = spawnSync('git', ['show', `${ref}:${normalized}`], { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  if (show.status !== 0) {
    throw new Error(`Unable to read git blob ${ref}:${normalized}: ${show.stderr.trim()}`)
  }
  return { content: show.stdout, blobSha }
}

function normalizeTypeWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function propertyNameText(name: tsNamespace.PropertyName): string {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text
  }
  return name.getText()
}

export function extractDesktopHostContract(
  sourceText: string,
  sourceRef: string,
  blobSha?: string,
): DesktopHostContractSnapshot {
  const sf = ts.createSourceFile('types.ts', sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const methods: HostMethodSpec[] = []
  const nonMethodLeafFields: HostLeafFieldSpec[] = []
  const groups: Array<{ name: string; optional: boolean; methodCount: number }> = []
  const capabilities: string[] = []
  const hostKinds: string[] = []

  const extractStringUnion = (typeNode: tsNamespace.TypeNode | undefined, target: string[]) => {
    if (!typeNode) return
    if (ts.isUnionTypeNode(typeNode)) {
      for (const member of typeNode.types) {
        if (ts.isLiteralTypeNode(member) && ts.isStringLiteral(member.literal)) {
          target.push(member.literal.text)
        }
      }
    } else if (ts.isLiteralTypeNode(typeNode) && ts.isStringLiteral(typeNode.literal)) {
      target.push(typeNode.literal.text)
    }
  }

  const walkTypeLiteral = (
    groupName: string,
    groupOptional: boolean,
    prefix: string,
    node: tsNamespace.TypeLiteralNode,
  ): number => {
    let count = 0
    for (const member of node.members) {
      if (ts.isMethodSignature(member)) {
        const name = propertyNameText(member.name)
        const fullPath = prefix ? `${prefix}.${name}` : name
        const optional = Boolean(member.questionToken)
        const params = member.parameters.map(p => normalizeTypeWhitespace(p.getText(sf))).join(', ')
        const ret = member.type ? normalizeTypeWhitespace(member.type.getText(sf)) : 'unknown'
        const typeParams = member.typeParameters?.length
          ? `<${member.typeParameters.map(tp => normalizeTypeWhitespace(tp.getText(sf))).join(', ')}>`
          : ''
        const signature = `${typeParams}(${params}) => ${ret}`
        methods.push({
          group: groupName,
          groupOptional,
          path: fullPath,
          optional,
          parameters: params,
          returnType: ret,
          signature,
          isEventSubscription: ret.includes('DesktopHostUnlisten'),
        })
        count += 1
      } else if (ts.isPropertySignature(member)) {
        const name = propertyNameText(member.name)
        const fullPath = prefix ? `${prefix}.${name}` : name
        const optional = Boolean(member.questionToken)
        if (member.type && ts.isTypeLiteralNode(member.type)) {
          count += walkTypeLiteral(groupName, groupOptional, fullPath, member.type)
        } else {
          nonMethodLeafFields.push({
            path: fullPath,
            optional,
            typeText: member.type ? normalizeTypeWhitespace(member.type.getText(sf)) : 'unknown',
          })
        }
      }
    }
    return count
  }

  for (const stmt of sf.statements) {
    if (!ts.isTypeAliasDeclaration(stmt)) continue
    if (stmt.name.text === 'DesktopHostCapability') {
      extractStringUnion(stmt.type, capabilities)
    } else if (stmt.name.text === 'DesktopHostKind') {
      extractStringUnion(stmt.type, hostKinds)
    } else if (stmt.name.text === 'DesktopHost' && ts.isTypeLiteralNode(stmt.type)) {
      for (const member of stmt.type.members) {
        if (!ts.isPropertySignature(member)) continue
        const name = propertyNameText(member.name)
        const optional = Boolean(member.questionToken)
        if (member.type && ts.isTypeLiteralNode(member.type)) {
          const methodCount = walkTypeLiteral(name, optional, name, member.type)
          groups.push({ name, optional, methodCount })
        } else {
          nonMethodLeafFields.push({
            path: name,
            optional,
            typeText: member.type ? normalizeTypeWhitespace(member.type.getText(sf)) : 'unknown',
          })
        }
      }
    }
  }

  return {
    sourceRef,
    blobSha,
    groups,
    methods,
    nonMethodLeafFields,
    capabilities,
    hostKinds,
  }
}

export function extractIpcChannels(
  sourceText: string,
  sourceRef: string,
  blobSha?: string,
): IpcChannelSnapshot {
  const sf = ts.createSourceFile('channels.ts', sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const invokeChannels: Record<string, string> = {}
  const eventChannels: Record<string, string> = {}
  const internalChannels: Record<string, string> = {}

  const extractObject = (expr: tsNamespace.Expression | undefined, target: Record<string, string>) => {
    if (!expr) return
    const unwrapped = ts.isAsExpression(expr) ? expr.expression : expr
    if (!ts.isObjectLiteralExpression(unwrapped)) return
    for (const prop of unwrapped.properties) {
      if (ts.isPropertyAssignment(prop) && ts.isStringLiteral(prop.initializer)) {
        target[propertyNameText(prop.name)] = prop.initializer.text
      }
    }
  }

  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name)) continue
      if (decl.name.text === 'ELECTRON_IPC_CHANNELS') extractObject(decl.initializer, invokeChannels)
      else if (decl.name.text === 'ELECTRON_EVENT_CHANNELS') extractObject(decl.initializer, eventChannels)
      else if (decl.name.text === 'ELECTRON_INTERNAL_CHANNELS') extractObject(decl.initializer, internalChannels)
    }
  }

  return {
    sourceRef,
    blobSha,
    invokeChannels,
    eventChannels,
    internalChannels,
  }
}

export function findLeakedInternalChannels(
  internalChannels: Record<string, string>,
  rendererFacingSources: Array<{ path: string; content: string }>,
): string[] {
  const leaked: string[] = []
  for (const [key, value] of Object.entries(internalChannels)) {
    for (const source of rendererFacingSources) {
      if (source.content.includes(value) || source.content.includes(`ELECTRON_INTERNAL_CHANNELS.${key}`)) {
        leaked.push(`${source.path}:${key}=${value}`)
      }
    }
  }
  return leaked
}

export function compareContracts(
  baselineHost: DesktopHostContractSnapshot,
  candidateHost: DesktopHostContractSnapshot,
  baselineIpc: IpcChannelSnapshot,
  candidateIpc: IpcChannelSnapshot,
  options: {
    rendererFacingSources?: Array<{ path: string; content: string }>
  } = {},
): ContractDiffResult {
  const errors: string[] = []
  const warnings: string[] = []
  const missingMethods: string[] = []
  const addedMethods: string[] = []
  const changedMethods: string[] = []
  const missingChannels: string[] = []

  const baselineByPath = new Map(baselineHost.methods.map(m => [m.path, m]))
  const candidateByPath = new Map(candidateHost.methods.map(m => [m.path, m]))

  for (const [path, baseMethod] of baselineByPath) {
    const cand = candidateByPath.get(path)
    if (!cand) {
      missingMethods.push(path)
      errors.push(`Missing DesktopHost method: ${path}`)
      continue
    }
    if (!baseMethod.optional && cand.optional) {
      changedMethods.push(`${path}: required -> optional`)
      errors.push(`DesktopHost method weakened from required to optional: ${path}`)
    }
    if (!baseMethod.groupOptional && cand.groupOptional) {
      changedMethods.push(`${path}: group required -> optional`)
      errors.push(`DesktopHost group weakened from required to optional: ${baseMethod.group}`)
    }
    if (baseMethod.signature !== cand.signature) {
      changedMethods.push(`${path}: ${baseMethod.signature} -> ${cand.signature}`)
      errors.push(`DesktopHost method signature changed for ${path}: baseline=${baseMethod.signature} candidate=${cand.signature}`)
    }
  }
  for (const path of candidateByPath.keys()) {
    if (!baselineByPath.has(path)) {
      addedMethods.push(path)
      warnings.push(`Added DesktopHost method: ${path}`)
    }
  }

  const baseLeaves = new Map(baselineHost.nonMethodLeafFields.map(f => [f.path, f]))
  const candLeaves = new Map(candidateHost.nonMethodLeafFields.map(f => [f.path, f]))
  for (const [path, field] of baseLeaves) {
    const cand = candLeaves.get(path)
    if (!cand) {
      errors.push(`Missing DesktopHost non-method field: ${path}`)
    } else if (!field.optional && cand.optional) {
      errors.push(`DesktopHost field weakened from required to optional: ${path}`)
    }
  }

  for (const cap of baselineHost.capabilities) {
    if (!candidateHost.capabilities.includes(cap)) {
      errors.push(`Missing DesktopHostCapability: ${cap}`)
    }
  }
  for (const kind of baselineHost.hostKinds) {
    if (!candidateHost.hostKinds.includes(kind)) {
      errors.push(`Missing DesktopHostKind: ${kind}`)
    }
  }

  const checkChannelMap = (label: string, base: Record<string, string>, cand: Record<string, string>) => {
    for (const [key, val] of Object.entries(base)) {
      if (!(key in cand)) {
        missingChannels.push(`${label}.${key}`)
        errors.push(`Missing ${label} channel: ${key} (${val})`)
      } else if (cand[key] !== val) {
        errors.push(`Changed ${label} channel value for ${key}: ${val} -> ${cand[key]}`)
      }
    }
  }
  checkChannelMap('ELECTRON_IPC_CHANNELS', baselineIpc.invokeChannels, candidateIpc.invokeChannels)
  checkChannelMap('ELECTRON_EVENT_CHANNELS', baselineIpc.eventChannels, candidateIpc.eventChannels)
  checkChannelMap('ELECTRON_INTERNAL_CHANNELS', baselineIpc.internalChannels, candidateIpc.internalChannels)

  const leakedInternalChannels = options.rendererFacingSources
    ? findLeakedInternalChannels(candidateIpc.internalChannels, options.rendererFacingSources)
    : []
  for (const leak of leakedInternalChannels) {
    errors.push(`Internal IPC channel exposed to renderer-facing code: ${leak}`)
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    summary: {
      baselineGroups: baselineHost.groups.length,
      candidateGroups: candidateHost.groups.length,
      baselineMethods: baselineHost.methods.length,
      candidateMethods: candidateHost.methods.length,
      baselineLeafFields: baselineHost.nonMethodLeafFields.length,
      candidateLeafFields: candidateHost.nonMethodLeafFields.length,
      baselineCapabilities: baselineHost.capabilities.length,
      candidateCapabilities: candidateHost.capabilities.length,
      baselineInvokeChannels: Object.keys(baselineIpc.invokeChannels).length,
      candidateInvokeChannels: Object.keys(candidateIpc.invokeChannels).length,
      baselineEventChannels: Object.keys(baselineIpc.eventChannels).length,
      candidateEventChannels: Object.keys(candidateIpc.eventChannels).length,
      baselineInternalChannels: Object.keys(baselineIpc.internalChannels).length,
      candidateInternalChannels: Object.keys(candidateIpc.internalChannels).length,
      missingMethods,
      addedMethods,
      changedMethods,
      missingChannels,
      leakedInternalChannels,
    },
  }
}

export function extractLocaleKeys(sourceText: string): string[] {
  const sf = ts.createSourceFile('locale.ts', sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const keys: string[] = []
  const walkObj = (obj: tsNamespace.ObjectLiteralExpression, prefix: string) => {
    for (const prop of obj.properties) {
      if (!ts.isPropertyAssignment(prop)) continue
      const key = propertyNameText(prop.name)
      const full = prefix ? `${prefix}.${key}` : key
      if (ts.isObjectLiteralExpression(prop.initializer)) {
        walkObj(prop.initializer, full)
      } else {
        keys.push(full)
      }
    }
  }
  const visit = (node: tsNamespace.Node) => {
    if (ts.isExportAssignment(node)) {
      const expr = ts.isAsExpression(node.expression) ? node.expression.expression : node.expression
      if (ts.isObjectLiteralExpression(expr)) walkObj(expr, '')
    } else if (ts.isVariableDeclaration(node) && node.initializer) {
      const expr = ts.isAsExpression(node.initializer) ? node.initializer.expression : node.initializer
      if (ts.isObjectLiteralExpression(expr) && keys.length === 0) walkObj(expr, '')
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return keys.sort()
}

export function inspectLocaleParity(localesDir: string, requiredLocales = ['en', 'jp', 'kr', 'zh', 'zh-TW']): {
  ok: boolean
  errors: string[]
  counts: Record<string, number>
} {
  const errors: string[] = []
  const counts: Record<string, number> = {}
  const keySets = new Map<string, Set<string>>()
  for (const locale of requiredLocales) {
    const filePath = join(localesDir, `${locale}.ts`)
    if (!existsSync(filePath)) {
      errors.push(`Missing required locale file: ${locale}.ts`)
      continue
    }
    const keys = extractLocaleKeys(readFileSync(filePath, 'utf8'))
    counts[locale] = keys.length
    if (keys.length === 0) errors.push(`Locale file ${locale}.ts exported 0 keys`)
    keySets.set(locale, new Set(keys))
  }
  const baseKeys = keySets.get('en')
  if (baseKeys) {
    for (const [locale, set] of keySets) {
      if (locale === 'en') continue
      const missing = [...baseKeys].filter(k => !set.has(k))
      if (missing.length > 0) {
        errors.push(`Locale ${locale}.ts is missing ${missing.length} key(s) present in en.ts: ${missing.slice(0, 5).join(', ')}`)
      }
    }
  }
  return { ok: errors.length === 0, errors, counts }
}

export function inventoryWorkspaceSurfaces(rootDir = process.cwd()): RepoSurfaceInventory {
  const listTsFiles = (dir: string) =>
    existsSync(dir)
      ? readdirSync(dir)
          .filter(name => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
          .sort()
      : []

  const serverApiModules = listTsFiles(join(rootDir, 'src/server/api'))
  const sdkModules = listTsFiles(join(rootDir, 'src/entrypoints/sdk'))
  const localesDir = join(rootDir, 'desktop/src/i18n/locales')
  const localeFiles = listTsFiles(localesDir)
  const localeParity = inspectLocaleParity(localesDir)
  const adaptersRoot = join(rootDir, 'adapters')
  const adapterDirs = existsSync(adaptersRoot)
    ? readdirSync(adaptersRoot, { withFileTypes: true })
        .filter(d => d.isDirectory() && d.name !== 'common' && d.name !== 'node_modules')
        .map(d => d.name)
        .sort()
    : []
  const desktopPages = [
    ...listTsFiles(join(rootDir, 'desktop/src/pages')),
    ...listTsFiles(join(rootDir, 'desktop/src/pages/settings')).map(f => `settings/${f}`),
  ].sort()

  const extractUnionTypes = (filePath: string, typeName: string): string[] => {
    if (!existsSync(filePath)) return []
    const sf = ts.createSourceFile('events.ts', readFileSync(filePath, 'utf8'), ts.ScriptTarget.Latest, true)
    const types: string[] = []
    for (const stmt of sf.statements) {
      if (ts.isTypeAliasDeclaration(stmt) && stmt.name.text === typeName && ts.isUnionTypeNode(stmt.type)) {
        for (const member of stmt.type.types) {
          if (ts.isTypeLiteralNode(member)) {
            for (const prop of member.members) {
              if (
                ts.isPropertySignature(prop) &&
                propertyNameText(prop.name) === 'type' &&
                prop.type &&
                ts.isLiteralTypeNode(prop.type) &&
                ts.isStringLiteral(prop.type.literal)
              ) {
                types.push(prop.type.literal.text)
              }
            }
          }
        }
      }
    }
    return [...new Set(types)].sort()
  }

  const eventsFile = join(rootDir, 'src/server/ws/events.ts')
  return {
    sourceRef: 'working-tree',
    serverApiModules,
    sdkModules,
    localeFiles,
    localeKeyCounts: localeParity.counts,
    adapterDirs,
    desktopPages,
    wsClientMessageTypes: extractUnionTypes(eventsFile, 'ClientMessage'),
    wsServerMessageTypes: extractUnionTypes(eventsFile, 'ServerMessage'),
  }
}

// ---------------------------------------------------------------------------
// Semantic Event Stream Normalizer & Comparator (D0)
// ---------------------------------------------------------------------------

export type SemanticEvent = {
  type: string
  role?: string
  id?: string
  toolUseId?: string
  toolName?: string
  target?: string
  content?: string
  error?: string
  permissionDecision?: string
  usage?: { inputTokens?: number; outputTokens?: number }
  sideEffectCount?: number
  meta?: Record<string, unknown>
}

export type NormalizedSemanticTranscript = {
  events: Array<Record<string, unknown>>
  toolExecutions: Record<string, number>
  terminalEvents: string[]
  contentDigest: string
}

const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const EPHEMERAL_URL_RE = /\b(https?|wss?):\/\/(127\.0\.0\.1|localhost):\d+/gi
const ISO_TS_RE = /\b20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\b/g

export function normalizeSemanticTranscript(
  events: readonly SemanticEvent[],
  options: { tempDirs?: readonly string[] } = {},
): NormalizedSemanticTranscript {
  const idMap = new Map<string, string>()
  const mapId = (raw: string | undefined, prefix: string): string | undefined => {
    if (!raw) return undefined
    const existing = idMap.get(raw)
    if (existing) return existing
    const next = `${prefix}_${idMap.size + 1}`
    idMap.set(raw, next)
    return next
  }

  const normalizeText = (value: string | undefined): string | undefined => {
    if (value === undefined) return undefined
    let out = value
    for (const dir of options.tempDirs ?? []) {
      if (dir) {
        out = out.replaceAll(dir, '<TMP_DIR>')
        out = out.replaceAll(dir.replaceAll('\\', '/'), '<TMP_DIR>')
      }
    }
    out = out.replace(EPHEMERAL_URL_RE, '$1://$2:<PORT>')
    out = out.replace(ISO_TS_RE, '<TIMESTAMP>')
    out = out.replace(UUID_RE, match => mapId(match.toLowerCase(), 'uuid')!)
    return out
  }

  const toolExecutions: Record<string, number> = {}
  const terminalEvents: string[] = []
  const normalizedEvents: Array<Record<string, unknown>> = []

  for (const event of events) {
    const record: Record<string, unknown> = { type: event.type }
    if (event.role !== undefined) record.role = event.role
    if (event.id !== undefined) record.id = mapId(event.id, 'id')
    if (event.toolUseId !== undefined) record.toolUseId = mapId(event.toolUseId, 'tool')
    if (event.toolName !== undefined) record.toolName = event.toolName
    if (event.target !== undefined) record.target = normalizeText(event.target)
    if (event.content !== undefined) record.content = normalizeText(event.content)
    if (event.error !== undefined) record.error = normalizeText(event.error)
    if (event.permissionDecision !== undefined) record.permissionDecision = event.permissionDecision
    if (event.usage !== undefined) record.usage = event.usage
    if (event.sideEffectCount !== undefined) record.sideEffectCount = event.sideEffectCount

    if (event.type === 'tool_executed' || event.type === 'tool_result') {
      const key = `${event.toolName ?? 'unknown'}:${record.toolUseId ?? 'none'}`
      toolExecutions[key] = (toolExecutions[key] ?? 0) + (event.sideEffectCount ?? 1)
    }
    if (event.type === 'message_complete' || event.type === 'turn_complete' || event.type === 'done' || event.type === 'cancelled') {
      terminalEvents.push(event.type)
    }
    normalizedEvents.push(record)
  }

  const contentDigest = createHash('sha256')
    .update(JSON.stringify({ events: normalizedEvents, toolExecutions, terminalEvents }))
    .digest('hex')

  return {
    events: normalizedEvents,
    toolExecutions,
    terminalEvents,
    contentDigest,
  }
}

export function compareSemanticTranscripts(
  expected: NormalizedSemanticTranscript,
  actual: NormalizedSemanticTranscript,
): { ok: boolean; diffs: string[] } {
  const diffs: string[] = []
  if (expected.terminalEvents.join(',') !== actual.terminalEvents.join(',')) {
    diffs.push(
      `Terminal event sequence mismatch: expected=[${expected.terminalEvents.join(',')}] actual=[${actual.terminalEvents.join(',')}]`,
    )
  }
  const allTools = new Set([...Object.keys(expected.toolExecutions), ...Object.keys(actual.toolExecutions)])
  for (const key of allTools) {
    const expCount = expected.toolExecutions[key] ?? 0
    const actCount = actual.toolExecutions[key] ?? 0
    if (expCount !== actCount) {
      diffs.push(`Tool execution count mismatch for ${key}: expected=${expCount} actual=${actCount}`)
    }
  }
  const maxLen = Math.max(expected.events.length, actual.events.length)
  for (let i = 0; i < maxLen; i++) {
    const exp = expected.events[i]
    const act = actual.events[i]
    if (!exp) {
      diffs.push(`Unexpected extra event at index ${i}: ${JSON.stringify(act)}`)
      break
    }
    if (!act) {
      diffs.push(`Missing expected event at index ${i}: ${JSON.stringify(exp)}`)
      break
    }
    if (JSON.stringify(exp) !== JSON.stringify(act)) {
      diffs.push(`Event mismatch at index ${i}: expected=${JSON.stringify(exp)} actual=${JSON.stringify(act)}`)
      break
    }
  }
  if (diffs.length === 0 && expected.contentDigest !== actual.contentDigest) {
    diffs.push(`Content digest mismatch: expected=${expected.contentDigest} actual=${actual.contentDigest}`)
  }
  return { ok: diffs.length === 0, diffs }
}

/**
 * Verify working tree contracts against the frozen H baseline commit.
 */
export function verifyWorkingTreeContracts(baselineCommit = BASELINE_SOURCE_COMMIT, rootDir = process.cwd()) {
  const baseHostBlob = readGitBlob(baselineCommit, 'desktop/src/lib/desktopHost/types.ts', rootDir)
  const baseIpcBlob = readGitBlob(baselineCommit, 'desktop/electron/ipc/channels.ts', rootDir)
  const candHostText = readFileSync(join(rootDir, 'desktop/src/lib/desktopHost/types.ts'), 'utf8')
  const candIpcText = readFileSync(join(rootDir, 'desktop/electron/ipc/channels.ts'), 'utf8')

  const baselineHost = extractDesktopHostContract(baseHostBlob.content, baselineCommit, baseHostBlob.blobSha)
  const candidateHost = extractDesktopHostContract(candHostText, 'working-tree')
  const baselineIpc = extractIpcChannels(baseIpcBlob.content, baselineCommit, baseIpcBlob.blobSha)
  const candidateIpc = extractIpcChannels(candIpcText, 'working-tree')

  const rendererFacingSources = [
    'desktop/electron/preload.ts',
    'desktop/src/lib/desktopHost/electronHost.ts',
    'desktop/src/lib/desktopHost/browserHost.ts',
  ]
    .filter(rel => existsSync(join(rootDir, rel)))
    .map(rel => ({ path: rel, content: readFileSync(join(rootDir, rel), 'utf8') }))

  const diff = compareContracts(baselineHost, candidateHost, baselineIpc, candidateIpc, { rendererFacingSources })
  const locales = inspectLocaleParity(join(rootDir, 'desktop/src/i18n/locales'))
  const surfaces = inventoryWorkspaceSurfaces(rootDir)

  return {
    ok: diff.ok && locales.ok,
    baselineHost,
    candidateHost,
    baselineIpc,
    candidateIpc,
    diff,
    locales,
    surfaces,
  }
}

if (import.meta.main) {
  const result = verifyWorkingTreeContracts()
  process.stdout.write(`${JSON.stringify({
    ok: result.ok,
    baselineBlobs: {
      types: result.baselineHost.blobSha,
      channels: result.baselineIpc.blobSha,
    },
    summary: result.diff.summary,
    locales: result.locales,
    surfaces: {
      serverApiModules: result.surfaces.serverApiModules.length,
      sdkModules: result.surfaces.sdkModules.length,
      localeFiles: result.surfaces.localeFiles.length,
      adapterDirs: result.surfaces.adapterDirs.length,
      desktopPages: result.surfaces.desktopPages.length,
      wsClientMessageTypes: result.surfaces.wsClientMessageTypes.length,
      wsServerMessageTypes: result.surfaces.wsServerMessageTypes.length,
    },
    errors: [...result.diff.errors, ...result.locales.errors],
  }, null, 2)}\n`)
  if (!result.ok) process.exitCode = 1
}
