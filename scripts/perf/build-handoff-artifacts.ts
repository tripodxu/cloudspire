#!/usr/bin/env bun
/**
 * bun scripts/perf/build-handoff-artifacts.ts --out <fresh-dir>
 *   [--candidate-manifest <C.json> --baseline-manifest <B.json>] [--quick-result <run-dir>]
 * Without a candidate this produces source-only evidence. Before a new build
 * run candidate-source.ts and pin its head and uncommittedTreeDigest in C.json.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { cpus, release, totalmem } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { parse as parseYaml } from 'yaml'
import { sha256, snapshotCandidate } from './candidate-source'
import { runHotspotBenchmark } from './d5-hotspot-benchmark'
import { BASELINE_SOURCE_COMMIT, verifyWorkingTreeContracts } from './deep-contract'
import type { BuildManifest, GateOutcome, GateMetricRow } from './deep-quick'
import { measureBuild } from './packaged-build'
import type { TreeSummary } from './process-tree-sampler'

const GROUP_TO_FAMILY: Record<string, string> = {
  serverProfiles: 'F10',
  hostTunnel: 'F10',
  localSync: 'F08 F10 F14',
  publicAccess: 'F10',
  runtime: 'F10',
  app: 'F12 F15',
  commands: 'F01 F16',
  power: 'F09 F12',
  clipboard: 'F04 F12',
  files: 'F04 F13',
  events: 'F01 F12',
  webview: 'F04 F06',
  shell: 'F04 F12',
  pets: 'F13',
  usageWidget: 'F13',
  dialogs: 'F04 F12',
  updates: 'F15',
  notifications: 'F09 F12',
  window: 'F12',
  terminal: 'F05',
  preview: 'F06',
  browser: 'F06',
  browserUse: 'F07',
  appMode: 'F14 F15',
  adapters: 'F11',
  zoom: 'F12',
  appearance: 'F12 F13',
}

function csvCell(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replaceAll('"', '""')}"`
  return value
}

function git(args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim()
}

function getWindowsPowerPlan(): string {
  try {
    return execFileSync('powercfg', ['/getactivescheme'], { encoding: 'utf8' }).trim()
  } catch {
    return 'unknown'
  }
}

type Candidate = BuildManifest & { bunSidecarVersion?: string }
type Source = ReturnType<typeof snapshotCandidate>
type QuickRun = {
  baseline?: BuildManifest
  candidate?: Candidate
  outcomes: GateOutcome[]
  totalElapsedMs: number
  exitCode: number
  userStateMutations: string[]
  seed: number
}

const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
const writeJson = (path: string, value: unknown) =>
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' })

export function assertCandidateIdentity(source: Source, candidate: Pick<Candidate, 'commit' | 'uncommittedTreeDigest'>) {
  if (candidate.commit !== source.head || candidate.uncommittedTreeDigest !== source.uncommittedTreeDigest) {
    throw new Error('Source identity mismatch. Rebuild from the recorded candidate-source.ts snapshot.')
  }
}

function inventory(m: BuildManifest) {
  if (dirname(resolve(m.appExe)) !== resolve(m.installDir)) throw new Error('Wrong install directory for ' + m.label)
  const actual = measureBuild(m.appExe, m.commit, m.installer)
  if (actual.packageSha256 !== m.packageSha256 || actual.runtimeSha256 !== m.runtimeSha256) {
    throw new Error('Package or extracted runtime digest mismatch for ' + m.label)
  }
  const files = readdirSync(m.installDir, { recursive: true, withFileTypes: true }).filter(e => e.isFile())
  return {
    ...actual, installerBytes: statSync(m.installer).size, signed: m.signed,
    applicationFileCount: files.length,
    applicationFilesBytes: files.reduce((sum, e) => sum + statSync(join(e.parentPath, e.name)).size, 0),
  }
}

function copyPackage(dir: string, m: Candidate, quick: string) {
  const installer = basename(m.installer)
  const latest = join(dirname(m.installer), 'latest.yml')
  const update = parseYaml(readFileSync(latest, 'utf8'))
  const sha512 = createHash('sha512').update(readFileSync(m.installer)).digest('base64')
  if (update.path !== installer || update.sha512 !== sha512
    || !update.files?.some((f: { url: string; sha512: string; size: number }) =>
      f.url === installer && f.sha512 === sha512 && f.size === statSync(m.installer).size)) {
    throw new Error('latest.yml does not describe this candidate installer')
  }
  mkdirSync(dir)
  const sums = [m.installer, m.installer + '.blockmap', latest].map(file => {
    const target = join(dir, basename(file))
    copyFileSync(file, target)
    const hash = sha256(readFileSync(target))
    if (file === m.installer && hash !== m.packageSha256) throw new Error('Copied installer digest mismatch')
    return hash + '  ' + basename(file)
  })
  writeFileSync(join(dir, 'SHA256SUMS.txt'), [...sums, '# runtimeSha256: ' + m.runtimeSha256, ''].join('\n'))
  if (m.nsisDir) {
    const archive = join(m.nsisDir, '$PLUGINSDIR', 'app-64.7z')
    if (existsSync(archive)) {
      const list = execFileSync('C:\\Program Files\\7-Zip\\7z.exe', ['l', archive], { timeout: 15_000, maxBuffer: 16 * 1024 * 1024 })
      writeFileSync(join(dir, 'inner-7z-manifest.txt'), list)
    }
  }
  for (const [src, dest] of [
    ['q6-inventory-B/package-manifest.json', 'package-manifest-B.json'],
    ['q6-inventory-C/package-manifest.json', 'package-manifest-C.json'],
    ['q6-recovery.log', 'windows-storage-recovery.log'],
  ] as const) {
    if (existsSync(join(quick, src))) copyFileSync(join(quick, src), join(dir, dest))
  }
}

export function gateStatusRows(outcomes: GateOutcome[]) {
  return Array.from({ length: 8 }, (_, i) => {
    const gate = 'Q' + i
    const run = outcomes.find(o => o.gate === gate)
    return { gate, status: run?.status ?? 'not_run', elapsedMs: run?.elapsedMs ?? null,
      uncovered: run?.skippedOrUncovered ?? [], reason: run?.reason }
  })
}

type LaunchRun = {
  pair: number
  version: 'B' | 'C'
  result: { ok: boolean; windowVisibleMs: number; idleSummary?: TreeSummary | null }
}

// Carry the original measurement timestamp through to derived rows.
export function appendProcessMetrics(metrics: GateMetricRow[], launches: LaunchRun[]) {
  for (const { pair, version, result } of launches) {
    const measured = metrics.filter(r => r.gate === 'Q2' && r.version === version && r.pair === pair)
    const timestamp = measured[0]?.timestamp
    if (!timestamp) throw new Error('Unmatched Q2 launch')
    const append = (metric: string, processClass: string, value: number | undefined, unit: string, scenario: string) => {
      const previous = measured.find(row => row.metric === metric)
      if (previous) {
        if (previous.value !== (value ?? null)) throw new Error('Inconsistent Q2 metric: ' + metric)
        return
      }
      metrics.push({
        gate: 'Q2', pair, version, timestamp, processClass, metric, scenario, unit,
        value: value ?? null, assertionOk: result.ok && Number.isFinite(value),
        ...(value == null ? { missingReason: 'process-class-not-sampled' } : {}),
      })
    }
    append('windowVisibleMs', 'main', result.windowVisibleMs, 'ms', 'startup')
    const idleScenario = measured.find(r => r.metric === 'idleSteadyPrivateBytes')?.scenario ?? 'idle'
    for (const cls of ['main', 'renderer', 'service', 'other']) {
      append(cls + 'PrivatePeakBytes', cls, result.idleSummary?.byClassPeak[cls]?.privateBytes, 'bytes', idleScenario)
    }
  }
}

function metricsSummary(metrics: GateMetricRow[]) {
  const grouped = new Map<string, GateMetricRow[]>()
  for (const row of metrics) {
    if (row.version === 'compare') continue
    const key = [row.gate, row.scenario, row.metric, row.unit].join(' / ')
    if (!grouped.has(key)) grouped.set(key, [])
    grouped.get(key)!.push(row)
  }
  return Array.from(grouped, ([key, values]) => {
    const samples = (version: string) => values.filter(v => v.version === version).sort((a, b) => (a.pair ?? 0) - (b.pair ?? 0))
    const b = samples('B')
    const c = samples('C')
    if (!b.length || b.length !== c.length || b.some((v, i) => v.pair !== c[i]?.pair)
      || values.some(v => v.assertionOk === false || !Number.isFinite(v.value))) return '| ' + key + ' | — | — | 缺失或断言失败 |'
    const median = (rows: GateMetricRow[]) => {
      const nums = rows.map(r => r.value!).sort((a, b) => a - b)
      const mid = Math.floor(nums.length / 2)
      return nums.length % 2 ? nums[mid]! : (nums[mid - 1]! + nums[mid]!) / 2
    }
    const before = median(b)
    const after = median(c)
    const signs = new Set(b.map((v, i) => Math.sign(v.value! - c[i]!.value!)))
    const note = signs.size > 1 ? '（方向不一致）' : b.length === 1 ? '（单组）' : ''
    const pct = before === 0 ? '—' : ((before - after) / before * 100).toFixed(2) + '%'
    return '| ' + [key, before.toFixed(3), after.toFixed(3), pct + note].join(' | ') + ' |'
  })
}

function buildParity(contract: ReturnType<typeof verifyWorkingTreeContracts>) {
  const rows = [['UID', '功能族', '旧版入口', '平台条件', '候选实现', '正反用例', '证据', '状态', '未决风险']]
  // A signature or grouped test cannot prove a whole feature family's behavior.
  const families = [
    ['F01', 'Agent/工具/权限 (src/query.ts, toolExecution.ts, chatStore.ts)', '工具执行与权限拒绝'],
    ['F02', '模型与上下文 (src/constants/prompts.ts, src/server/proxy/)', '模型切换与超窗拒绝'],
    ['F03', '历史与工作区 (boundedSessionHistory.ts, sessionProjector.ts, localIndex/)', '游标顺序和超大行损坏'],
    ['F04', '文件与开发工具 (workspaceService.ts, workspaceContentStore.ts, workspaceDiffHighlight)', '目录恢复与冲突处理'],
    ['F05', '终端 (node-pty, desktop/electron/services/terminal.ts)', '终端重连与关闭'],
    ['F06', '浏览器与预览 (workspaceBrowser, preview, preview-agent.js)', '浏览器导航与预览失败恢复'],
    ['F07', 'Browser Use & Computer Use (agent-desktop.exe, browserUseBridge.ts)', '单次授权和全局关闭'],
    ['F08', 'MCP/插件/技能/市场 (src/server/api/{mcp,plugins,skills,market}.ts)', '工具发现与无效配置'],
    ['F09', '多 Agent 与后台 (teams, subagents, cronScheduler, idlePowerHost, mobilePushService)', '审批期间任务保活与防重放'],
    ['F10', '服务/远程/配对 (serverProfiles, hostTunnel, publicAccess, cloudflared, h5AccessService)', '端口切换和断线重连'],
    ['F11', '手机/平板与 IM (dist/m H5 + 8 IM adapters)', '移动端界面与 IM 附件边界'],
    ['F12', '桌面外壳 (tray, menu, window, zoom, notifications, launchAtLogin, appearance)', '桌面启动与初始化失败'],
    ['F13', '独立窗口与内容 (pets, usageWidget, themeDiy, Markdown, Mermaid, KaTeX, CodeViewer, Sharp)', '流式内容与离线渲染失败'],
    ['F14', '配置/账号与迁移 (managedSettingsService, persistenceMigrations, dataMigration, appMode)', '配置迁移和未知字段保留'],
    ['F15', '分发与更新 (NSIS Setup.exe, latest.yml, blockmap, recover-legacy-install-data.ps1, updater)', '安装升级与恢复旧数据'],
    ['F16', '非桌面入口 (CLI, SDK, standalone server, browserHost)', 'CLI 与无桌面宿主的 H5 回退'],
  ] as const
  for (const [uid, entry, cases] of families) {
    rows.push([uid, uid, entry, '按平台核验', entry, cases, 'gates.md', 'inconclusive', '需独立核销运行时行为'])
  }
  const status = contract.diff.ok ? 'passed' : 'inconclusive'
  const append = (uid: string, family: string, entry: string, platform: string) =>
    rows.push([uid, family, entry, platform, entry, '基点接口、类型与可选性比对', 'contract.json', status, '仅静态合同'])
  for (const m of contract.candidateHost.methods) {
    append('DH-' + m.path, GROUP_TO_FAMILY[m.group] ?? 'F12',
      'DesktopHost.' + m.path + (m.optional ? '?' : '') + ' ' + m.signature, m.groupOptional ? '按平台' : 'DesktopHost')
  }
  for (const field of contract.candidateHost.nonMethodLeafFields) {
    append('DH-FIELD-' + field.path, 'F12', 'DesktopHost.' + field.path + (field.optional ? '?' : '') + ' ' + field.typeText, 'DesktopHost')
  }
  for (const [type, channels] of [
    ['INVOKE', contract.candidateIpc.invokeChannels],
    ['EVENT', contract.candidateIpc.eventChannels],
    ['INTERNAL', contract.candidateIpc.internalChannels],
  ] as const) {
    for (const [key, channel] of Object.entries(channels)) append('IPC-' + type + '-' + key, 'F12', key + ' (' + channel + ')', 'Electron')
  }
  return rows
}

function makeD5Evidence(result: Awaited<ReturnType<typeof runHotspotBenchmark>>) {
  const { nativeLineScan32MiB: scan, transcriptReducer10k: reducer, boundedHistory: history } = result.benchmarks
  const rows = [
    ['line-scan', 'forwardGiBps', scan.forwardGiBps, 'GiB/s'],
    ['line-scan', 'reverseGiBps', scan.reverseGiBps, 'GiB/s'],
    ['transcript-reducer-10k', 'legacyBatchedMs', reducer.legacyBatchedMs, 'ms'],
    ['transcript-reducer-10k', 'statefulSessionMs', reducer.statefulSessionMs, 'ms'],
    ['history-tail', 'warmTailPageMedianMs', history.warmTailPageMedianMs, 'ms'],
    ['history-10mib', 'oversized10MiBInspectMs', history.oversized10MiBInspectMs, 'ms'],
    ['history-10mib', 'oversizedReadbackMs', history.oversizedReadbackMs, 'ms'],
    ['history-10mib', 'oversizedRecordsDetected', history.oversizedRecordsDetected, 'count'],
    ['history-10mib', 'readbackBytes', history.readback.bytes, 'bytes'],
  ] as const
  return {
    metrics: rows.map(([scenario, metric, value, unit]) => ({
      gate: 'D5', scenario, version: 'C', timestamp: result.timestamp, processClass: 'benchmark',
      metric, value, unit, assertionOk: true,
    })),
    summary: [
      '## D5 本地 TypeScript 微基准',
      '',
      '同一版本两种调用方式。未测 Rust、跨语言开销或跨版本收益。',
      '',
      '| 场景 | 指标 | 数值 | 单位 |',
      '| --- | --- | ---: | --- |',
      ...rows.map(row => '| ' + row.join(' | ') + ' |'),
      '',
      '投影与 ' + reducer.locators + ' 个定位记录逐字节一致，耗时比 ' + reducer.speedupRatio + '×。',
      '大记录分 ' + history.readback.chunks + ' 块读回，SHA-256 为 ' + history.readback.sha256 + '。',
    ].join('\n'),
  }
}

export function assertQuickIdentity(run: QuickRun, baseline: BuildManifest, candidate: Candidate) {
  for (const [measured, expected] of [[run.baseline, baseline], [run.candidate, candidate]] as const) {
    if (!measured || measured.commit !== expected.commit || measured.packageSha256 !== expected.packageSha256
      || measured.runtimeSha256 !== expected.runtimeSha256 || measured.uncommittedTreeDigest !== expected.uncommittedTreeDigest) {
      throw new Error('Unbound or stale quick-result. Rerun the gates for the current build.')
    }
  }
}

async function main() {
  const { values: args } = parseArgs({ options: {
    out: { type: 'string' }, 'candidate-manifest': { type: 'string' },
    'baseline-manifest': { type: 'string' }, 'quick-result': { type: 'string' },
  } })
  if (!args.out) throw new Error('--out <fresh-dir> is required')
  const out = resolve(args.out)
  const quick = join(out, 'quick-result')
  const packageDir = join(out, 'package')
  if (existsSync(out) && readdirSync(out).some(entry => entry !== 'quick-result')) {
    throw new Error('Refusing to overwrite an existing handoff')
  }
  const quickSrc = resolve(args['quick-result'] ?? quick)
  if (args['quick-result'] && !existsSync(join(quickSrc, 'gates.json'))) throw new Error('Missing gates.json')
  if (quickSrc !== quick && (existsSync(quick) || !relative(quickSrc, out).startsWith('..'))) {
    throw new Error('Use a separate output directory for the handoff')
  }
  const source = snapshotCandidate()
  const candidate = args['candidate-manifest'] ? readJson<Candidate>(args['candidate-manifest']) : null
  const baseline = candidate ? readJson<BuildManifest>(args['baseline-manifest'] ?? 'artifacts/deep/input/B.json') : null
  const run = existsSync(join(quickSrc, 'gates.json')) ? readJson<QuickRun>(join(quickSrc, 'gates.json')) : null
  if (candidate) assertCandidateIdentity(source, candidate)
  if (run) {
    if (!candidate || !baseline) throw new Error('Require --candidate-manifest to bind the quick run')
    assertQuickIdentity(run, baseline, candidate)
  }
  const b = baseline && inventory(baseline)
  const c = candidate && inventory(candidate)
  if (b && c && (b.packageSha256 === c.packageSha256 || b.runtimeSha256 === c.runtimeSha256)) {
    throw new Error('Baseline and candidate must be distinct')
  }
  const contract = verifyWorkingTreeContracts(BASELINE_SOURCE_COMMIT)
  const rows = buildParity(contract)
  const d5 = await runHotspotBenchmark()
  const d5Evidence = makeD5Evidence(d5)
  const gates = gateStatusRows(run?.outcomes ?? [])
  const metrics: GateMetricRow[] = run
    ? readFileSync(join(quickSrc, 'metrics.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))
    : []
  if (run?.outcomes.some(o => o.gate === 'Q2' && o.status === 'passed') && !existsSync(join(quickSrc, 'q2-runs.json'))) {
    throw new Error('Missing raw Q2 launch records')
  }
  if (run?.outcomes.some(o => o.gate === 'Q2') && existsSync(join(quickSrc, 'q2-runs.json'))) {
    appendProcessMetrics(metrics, readJson<LaunchRun[]>(join(quickSrc, 'q2-runs.json')))
  }
  const quickMarkdown = run ? readFileSync(join(quickSrc, 'gates.md'), 'utf8') : ''
  if (source.uncommittedTreeDigest !== snapshotCandidate().uncommittedTreeDigest) throw new Error('Source changed during generation')
  mkdirSync(out, { recursive: true })
  if (run && quickSrc !== quick) cpSync(quickSrc, quick, { recursive: true, errorOnExist: true, force: false })
  const historical = {
    commit: 'd60676b04145c465399f163c1dbc0d4b919bf542',
    installerBytes: 230430180, packageSha256: 'cb90a25c43c4623ecb6128c83cba4a99d36b63932892443de111215eaa668096',
    applicationFilesBytes: 876146911, evidence: 'frozen historical reference, not remeasured',
  }
  if (candidate && b && c) {
    copyPackage(packageDir, candidate, quick)
    const improvement = (before: number, after: number) => (before - after) / before * 100
    writeJson(join(packageDir, 'inventory-compare.json'), {
      A: historical, B: b, C: { ...c, uncommittedTreeDigest: source.uncommittedTreeDigest, bunSidecarVersion: candidate.bunSidecarVersion },
      deltas: {
        BtoC_installerBytes: c.installerBytes - b.installerBytes,
        BtoC_installerPct: improvement(b.installerBytes, c.installerBytes),
        BtoC_appFilesBytes: c.applicationFilesBytes - b.applicationFilesBytes,
        BtoC_appFilesPct: improvement(b.applicationFilesBytes, c.applicationFilesBytes),
        AtoC_installerBytes: c.installerBytes - historical.installerBytes,
        AtoC_installerPct: improvement(historical.installerBytes, c.installerBytes),
        AtoC_appFilesBytes: c.applicationFilesBytes - historical.applicationFilesBytes,
        AtoC_appFilesPct: improvement(historical.applicationFilesBytes, c.applicationFilesBytes),
      },
    })
  }
  writeJson(join(out, 'source.json'), source)
  writeJson(join(out, 'contract.json'), contract)
  writeJson(join(out, 'd5.json'), d5)
  writeFileSync(join(out, 'parity.csv'), rows.map(r => r.map(csvCell).join(',')).join('\n') + '\n')
  writeFileSync(join(out, 'metrics.jsonl'), [...metrics, ...d5Evidence.metrics].map(r => JSON.stringify(r)).join('\n') + '\n')
  const gateTable = [
    '| 项目 | 状态 | 耗时 ms | 未覆盖 |',
    '| --- | --- | ---: | --- |',
    ...gates.map(g => '| ' + [g.gate, g.status, g.elapsedMs ?? '—', [g.reason, ...g.uncovered].filter(Boolean).join('、')].join(' | ') + ' |'),
  ].join('\n')
  writeFileSync(join(out, 'gates.md'), ['# 短测覆盖', gateTable, quickMarkdown, d5Evidence.summary, '未导入同版远端 CI。'].join('\n\n'))
  const branch = git(['branch', '--show-current'])
  const manifest = {
    schemaVersion: 2,
    generatedAt: new Date().toISOString(),
    branch,
    scope: candidate ? 'package' : 'source-only',
    references: {
      A_original_096: historical,
      B_balanced_opt: b,
      H_source_baseline: { commit: BASELINE_SOURCE_COMMIT, typesBlobSha: contract.baselineHost.blobSha, channelsBlobSha: contract.baselineIpc.blobSha },
      C_candidate: {
        baseCommit: source.head, committed: source.files.length === 0, uncommittedTreeDigest: source.uncommittedTreeDigest,
        sourceManifest: 'source.json', changedFiles: source.files.map(f => f.path),
        ...(candidate && c ? { ...c, installer: 'package/' + basename(candidate.installer), hostKind: candidate.hostKind,
          bunSidecarVersion: candidate.bunSidecarVersion } : {}),
      },
    },
    hostEnvironment: {
      platform: process.platform, arch: process.arch, osRelease: release(), cpuModel: cpus()[0]?.model,
      logicalCores: cpus().length, totalMemoryBytes: totalmem(), powerPlan: getWindowsPowerPlan(), runnerBun: Bun.version,
    },
    fixtures: { history10000: readJson('artifacts/perf/fixtures/history-10000.jsonl.manifest.json') },
    quickGateRun: { gates, seed: run?.seed, totalElapsedMs: run?.totalElapsedMs, exitCode: run?.exitCode, userStateMutations: run?.userStateMutations },
    d5Microbenchmark: d5,
  }
  const handoff = [
    '# cloudspire 深度重构候选',
    '',
    candidate ? '含已复算摘要的安装包和运行目录记录。' : '本次仅核验源码，未绑定安装包或打包测试。',
    '分支 ' + branch + '，基点 ' + source.head + '，工作区摘要 ' + source.uncommittedTreeDigest + '。',
    'source.json 按基点与工作区覆盖层计算，包含未跟踪文件和删除项，标出了已知的用户改动。',
    '',
    '## 验证范围',
    '',
    '静态合同检查 ' + (contract.ok ? 'passed' : 'failed') + '。parity.csv 共 ' + (rows.length - 1) + ' 项。F01–F16 仍需逐项核销。',
    '短测总耗时为 ' + (run ? run.totalElapsedMs + ' ms' : '未运行') + '。具体命令和结果见 gates.md。',
    '',
    gateTable,
    '',
    '## B 与 C 配对数据',
    '',
    '收益按 (B − C) / B × 100% 计算。单组或方向不一致时不能确认稳定收益。',
    '',
    '| 指标 | B 中位数 | C 中位数 | 收益 |',
    '| --- | ---: | ---: | --- |',
    ...metricsSummary(metrics),
    '',
    ...(b && c ? [
      '安装包从 ' + b.installerBytes + ' B 变为 ' + c.installerBytes + ' B，差值 ' + ((c.installerBytes - b.installerBytes) / 1024).toFixed(2) + ' KiB。',
      'B 安装包 SHA-256 为 ' + b.packageSha256 + '，C 为 ' + c.packageSha256 + '。',
      '解包文件从 ' + b.applicationFilesBytes + ' B 变为 ' + c.applicationFilesBytes + ' B。离线依赖和安装回退须核对 Q6 原始断言。',
      '',
    ] : []),
    d5Evidence.summary,
    '',
    '## 复现与回退',
    '',
    '使用 bun --no-env-file scripts/perf/candidate-source.ts 核对源码，用 bun --no-env-file scripts/perf/d5-hotspot-benchmark.ts 复测热点。',
    'D3 对同一版本规约器比较分批物化和保留会话状态两种调用方式。D5、D6 继续采用 TypeScript 和 Electron。',
    '短测不涵盖长期稳定性。未核销项保留旧默认，遇到回退时使用 B 包和原数据副本复核。此报告未授权切换或发布。',
  ]
  writeFileSync(join(out, 'handoff.md'), handoff.join('\n') + '\n')
  writeJson(join(out, 'manifest.json'), manifest)
  console.log('Handoff written to ' + out)
  if (!contract.ok || run?.exitCode || run?.userStateMutations?.length) process.exitCode = 1
}

if (import.meta.main) await main()
