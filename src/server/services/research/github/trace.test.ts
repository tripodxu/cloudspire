import { expect, test } from 'bun:test'
import { example, head, installTraceFixture, syncFixture, traceBlob as blob, traceTree as tree } from './github.fixture.js'
import { traceSource, type TraceInput } from './trace.js'
import type { View } from './operations.js'
import type { Target } from './types.js'

const path = 'configs/train.yaml'
const paper = 'arXiv:2407.01234v2'
const yaml = 'test:\n  rate: 0.6\ntrain:\n  rate: 0.01\n'
const readme = '# Experiment\n' + path + ': train.rate = 0.05\nhttps://arxiv.org/abs/2407.01234v1\n'

async function fixture(target: Target = { ...example, kind: 'project', detail: paper }) {
  const f = syncFixture(target)
  const { store, id, connection, state, control } = f
  await f.sync()
  const input = (): TraceInput => ({
    action: 'trace', subscriptionId: id, head: store.get(id).head!, generation: store.get(id).generation,
    online: true, path, parameter: 'train.rate',
  })
  const view = (): View => ({
    store, guard: () => control.signal.throwIfAborted(), selected: [store.get(id, true)], grantId: 'test',
    now: state.time, selection: { version: 1, github: true }, signal: control.signal,
  })
  const files = new Map([['README.md', readme], [path, yaml], ['src/main.py', 'if active:\n    step(temperature)\n']])
  const remote = installTraceFixture(state, files)
  state.requests.length = 0
  const trace = (values: Partial<TraceInput> = {}) => traceSource(view(), { ...input(), ...values }, connection)
  return { ...f, input, files, remote, trace, view }
}

test('pinned public software trace locates separate README and config lines, a preprint revision and only a reported run', async () => {
  const { store, id, files, trace, state, input, remote, sync } = await fixture()
  try {
    const original = store.get(id)
    const result = await trace({ runRevision: 'c'.repeat(40) })
    expect(result).toMatchObject({
      status: 'ok', head, repo: 'Lab/Example', repoId: 'R_35',
      source: { status: 'located', path, anchors: [{ line: 4, text: '  rate: 0.01',
        url: 'https://github.com/Lab/Example/blob/' + head + '/' + path + '#L4' }] },
      readme: { status: 'located', anchors: [{ line: 2, text: path + ': train.rate = 0.05' }] },
      comparison: { status: 'different-literals', parameter: 'train.rate', source: 0.01, readme: 0.05 },
      paper: { status: 'version-conflict', anchor: { line: 3 } },
      run: { status: 'version-conflict', verified: false }, history: { incomplete: true },
    })
    expect(state.requests.map(row => row.path)).toEqual([
      '/repos/lab/example', '/repos/lab/example/commits?per_page=1', '/repos/lab/example/git/trees/' + tree + '?recursive=1',
      '/repos/lab/example/git/blobs/' + blob(yaml).sha, '/repos/lab/example/git/blobs/' + blob(readme).sha,
    ])
    expect(store.get(id)).toEqual(original)
    expect(await trace({ runRevision: head, paper: '2407.01234v1' })).toMatchObject({
      run: { status: 'declared-match', verified: false }, paper: { status: 'mentioned' },
    })
    const previous = { source: result.source!.fingerprint, readme: result.readme!.fingerprint }
    const stamp = input()
    state.head = 'b'.repeat(40)
    expect(await trace()).toMatchObject({ status: 'stale' })
    state.override = undefined
    state.time += 10_000
    // Refresh only through the real sync path. Tracing must not write an event.
    await sync()
    state.override = remote
    files.set(path, 'train:\n  rate: 0.05\n')
    const stale = await trace(stamp)
    expect(stale.status).toBe('stale')
    expect(stale).not.toHaveProperty('source')
    expect(await trace({ previous })).toMatchObject({
      head: state.head, source: { previous: 'changed' }, readme: { previous: 'same' },
      comparison: { status: 'same-literal' },
    })
  } finally { store.close() }
})

test('only the selected regular file inside a scoped directory can supply a line', async () => {
  const { state, store, files, trace, remote } = await fixture({ ...example, kind: 'directory', detail: 'src' })
  try {
    for (const path of ['other/file.py', 'srcx/no', 'src/../secrets', 'src%2fprivate']) {
      await expect(trace({ path })).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(state.requests).toHaveLength(0)
    files.set('src/second.py', 'line 1\nline 2')
    const lookup = await trace({ path: undefined, parameter: undefined })
    expect(lookup).toMatchObject({ status: 'not-read', candidates: ['src/main.py', 'src/second.py'] })
    expect(JSON.stringify(lookup)).not.toContain('README')
    expect(state.requests.some(row => row.path.includes('/git/blobs/'))).toBe(false)
    const code = await trace({ path: 'src/main.py', parameter: 'temperature' })
    expect(code).toMatchObject({ status: 'ok', source: { anchors: [{ line: 2, text: '    step(temperature)' }] } })
    expect(state.requests[1]!.path).toContain('path=src')
    expect(code.run?.status).toBe('unreported')
    expect(await trace({ path: 'src/main.py', parameter: 'miss' })).toMatchObject({ status: 'no-match' })
    state.override = url => url.pathname.includes('/git/trees/') ? Response.json({ sha: tree, truncated: false,
      tree: [{ type: 'blob', mode: '120000', path: 'src/main.py', sha: blob('outside').sha }] }) : remote(url)
    expect(await trace({ path: 'src/main.py' })).toMatchObject({ status: 'no-match' })
  } finally { store.close() }
})

test('reusing a repository name, altered contents, incomplete trees or limited access cannot produce a confirmed line', async () => {
  const { store, state, trace, control, remote } = await fixture()
  try {
    const original = state.repository.node_id
    state.repository.node_id = 'R_other'
    expect(await trace()).toMatchObject({ status: 'access-failed' })
    expect(state.requests).toHaveLength(1)
    state.repository.node_id = original
    state.override = url => url.pathname.includes('/git/trees/') ? Response.json({ sha: tree, truncated: true, tree: [] }) : remote(url)
    expect(await trace()).toMatchObject({ status: 'partial' })
    state.override = url => url.pathname.includes('/git/blobs/') ? Response.json({ ...blob('wrong'), sha: blob(yaml).sha }) : remote(url)
    expect(await trace()).toMatchObject({ status: 'partial' })
    state.override = () => new Response(null, { status: 403 })
    expect(await trace()).toMatchObject({ status: 'access-failed' })
    state.override = () => new Response(null, { status: 429, headers: { 'Retry-After': '60' } })
    expect(await trace()).toMatchObject({ status: 'limited', retryAt: state.time + 60_000 })
    const count = state.requests.length
    expect(await trace()).toMatchObject({ status: 'limited' })
    expect(state.requests.length).toEqual(count)
    control.abort()
    await expect(trace()).rejects.toMatchObject({ name: 'AbortError' })
  } finally { store.close() }
})

test('same-name settings in different scopes, duplicate keys, quoted text and discarded evidence do not prove a conflict', async () => {
  const { store, trace, files } = await fixture()
  try {
    for (const text of ['configs/test.yaml: train.rate = 0.5', 'train.rate = 0.5', 'rate = 0.5', 'test.rate = 0.5',
      readme + '\n' + path + ': train.rate = 0.7', 'the rate is 0.4']) {
      files.set('README.md', text)
      expect((await trace()).comparison?.status, text).toBe('unresolved')
    }
    files.set('README.md', readme)
    for (const text of ['train:\n  rate: 1\n  rate: 2', 'train:\n  rate: "0.01"', 'test:\n  rate: 0.01',
      'train:\n  rate: ${INTERPOLATION}', 'train:\n  rate: 0.01\n---\ntrain:\n  rate: 0.2']) {
      files.set(path, text)
      expect((await trace()).comparison?.status, text).toBe('unresolved')
    }
    files.set(path, 'train:\n  rate: 0.01\n# Bearer private_content')
    const withheld = await trace()
    expect(withheld.status).toBe('partial')
    expect(JSON.stringify(withheld)).not.toContain('private_content')
    expect(JSON.stringify(withheld)).not.toContain('rate: 0.01')
  } finally { store.close() }
})

test('a shorthand document example is a locatable lead, not a contradictory declared default', async () => {
  const { store, trace, files } = await fixture()
  try {
    files.set('README.md', 'Example settings\nFor example use ' + '\x60rate=1.5\x60 and \x60depth=4\x60.\n')
    const first = await trace()
    expect(first).toMatchObject({
      status: 'ok', source: { anchors: [{ line: 4 }] },
      readme: { anchors: [{ line: 2 }], match: 'short-name' }, comparison: { status: 'unresolved' },
    })
    const previous = { source: first.source!.fingerprint, readme: first.readme!.fingerprint }
    files.set('README.md', 'For example, try rate=1.6')
    files.set(path, '# unrelated comment\n' + yaml)
    expect(await trace({ previous })).toMatchObject({
      source: { previous: 'same', anchors: [{ line: 5 }] }, readme: { previous: 'changed' },
    })
  } finally { store.close() }
})

test('incomplete documentation and revision disagreements leave current implementation evidence scoped', async () => {
  const { store, trace, files, state, remote } = await fixture()
  try {
    const first = await trace({ paper: '2407.01234v1' })
    expect(first.paper).toMatchObject({ status: 'mentioned', project: paper, association: 'version-conflict' })
    for (const value of ['1e-999', '1.00000000000000000000000004', '9007199254740993']) {
      files.set(path, 'train:\n  rate: ' + value)
      files.set('README.md', path + ': train.rate = ' + value)
      expect((await trace()).comparison?.status).toBe('unresolved')
    }
    files.set(path, yaml)
    files.set('README.md', readme)
    state.override = url => url.pathname.endsWith('/git/blobs/' + blob(readme).sha)
      ? new Response(null, { status: 429 }) : remote(url)
    const result = await trace({ previous: { source: first.source!.fingerprint, readme: first.readme!.fingerprint } })
    expect(result).toMatchObject({
      status: 'ok', source: { status: 'located' }, documentationGap: { status: 'limited' },
      recheck: { source: 'same', readme: 'limited' },
    })
    expect(result.readme).toBeUndefined()
  } finally { store.close() }
})

test('ambiguous preprint versions and disappeared settings do not carry forward the earlier claim', async () => {
  const { store, trace, files } = await fixture()
  try {
    const first = await trace({ paper: '2407.01234' })
    expect(first.paper).toMatchObject({ status: 'version-unconfirmed', association: 'version-unconfirmed' })
    const previous = { source: first.source!.fingerprint, readme: first.readme!.fingerprint }
    files.set(path, 'test:\n  rate: 0.01')
    files.set('README.md', readme + '\nRevised version ' + paper)
    const result = await trace({ previous })
    expect(result).toMatchObject({
      source: { status: 'no-match', previous: 'unavailable' }, readme: { previous: 'same' },
      comparison: { status: 'unresolved' }, paper: { status: 'version-unconfirmed', candidates: [
        { id: 'arXiv:2407.01234v1' }, { id: paper },
      ] },
    })
  } finally { store.close() }
})

test('README punctuation, Markdown emphasis and resolver parameters preserve edition conflicts', async () => {
  const { store, trace, files } = await fixture()
  const prior = 'arXiv:2407.01234v1'
  try {
    for (const earlier of [prior + '。', '**' + prior + '**', '__' + prior + '__',
      'https://arxiv.org/abs/2407.01234v1，初版。', 'https://doi.org/10.48550/arXiv.2407.01234v1?download=1']) {
      files.set('README.md', paper + '，旧版 ' + earlier)
      const result = await trace()
      expect(result.paper, earlier).toMatchObject({ status: 'version-unconfirmed', candidates: [
        { id: paper, anchor: { line: 1 } }, { id: prior, anchor: { line: 1 } },
      ] })
    }
    files.set('README.md', [
      '**' + paper + '**', 'https://doi.org/10.48550/arXiv.2407.01234v2#ref',
      'https://example.test/?ref=10.48550/arXiv.2407.01234v1', prior + 'not-a-version', 'data_' + prior,
    ].join('\n'))
    expect((await trace()).paper).toMatchObject({ status: 'mentioned', observed: paper,
      anchor: { line: 1, text: '**' + paper + '**' } })
  } finally { store.close() }
})

test('a long README line can establish version ambiguity without becoming a citation', async () => {
  const { store, trace, files } = await fixture()
  const long = 'Supplementary material '.repeat(24) + paper
  const earlier = 'arXiv:2407.01234v1'
  try {
    for (const lines of [[earlier, long], [long, earlier]]) {
      files.set('README.md', lines.join('\n'))
      for (const expected of [paper, earlier]) {
        const result = await trace({ paper: expected })
        expect(result.paper).toMatchObject({ status: 'version-unconfirmed', incomplete: true,
          candidates: [{ id: earlier, anchor: { text: earlier, line: lines.indexOf(earlier) + 1 } }] })
        expect(JSON.stringify(result)).not.toContain('Supplementary material')
      }
    }
    files.set('README.md', long)
    expect((await trace()).paper?.status).toBe('partial')
    files.set('README.md', long + '\n' + paper)
    expect((await trace()).paper).toMatchObject({ status: 'mentioned', anchor: { line: 2 } })
  } finally { store.close() }
})

test('withdraws disappeared files independently without treating an incomplete tree or missing cache as a deletion', async () => {
  const { store, trace, files, state, remote, sync } = await fixture()
  try {
    const first = await trace()
    const previous = { source: first.source!.fingerprint, readme: first.readme!.fingerprint }
    state.head = 'c'.repeat(40)
    state.override = undefined
    state.time += 10_000
    await sync()
    state.override = remote
    files.delete(path)
    const deleted = await trace({ previous })
    expect(deleted).toMatchObject({
      status: 'no-match', recheck: { source: 'missing', readme: 'same' }, comparison: { status: 'unresolved' },
    })
    expect(deleted.source).toBeUndefined()
    expect(JSON.stringify(deleted)).not.toContain('0.01')
    files.set(path, 'train:\n  rate: 0.12\n')
    files.delete('README.md')
    const revised = await trace({ previous })
    expect(revised).toMatchObject({
      status: 'ok', recheck: { source: 'changed', readme: 'missing' }, paper: { status: 'not-read' },
    })
    expect(revised.readme).toBeUndefined()
    state.override = url => url.pathname.includes('/git/trees/') ? Response.json({ sha: tree, truncated: true, tree: [] }) : remote(url)
    expect(await trace({ previous })).toMatchObject({ recheck: { source: 'partial', readme: 'partial' } })
    state.requests.length = 0
    const cached = await trace({ previous: { source: previous.source }, online: false })
    expect(cached.recheck).toEqual({ source: 'not-checked' })
    expect(await trace({ previous, head })).toMatchObject({ recheck: { source: 'stale', readme: 'stale' } })
    expect(state.requests).toHaveLength(0)
  } finally { store.close() }
})

test('a rejected blob cannot erase the other recheck or trigger a further request after throttling', async () => {
  const { store, trace, files, state, remote } = await fixture()
  try {
    const first = await trace()
    const previous = { source: first.source!.fingerprint, readme: first.readme!.fingerprint }
    files.set(path, yaml + '# Bearer private_content')
    const blocked = await trace({ previous })
    expect(blocked).toMatchObject({
      status: 'partial', reason: 'redacted', recheck: { source: 'partial', readme: 'same' },
      comparison: { status: 'unresolved' },
    })
    expect(blocked.source).toBeUndefined()
    expect(JSON.stringify(blocked)).not.toContain('private_content')
    files.set(path, yaml)
    state.requests.length = 0
    state.override = url => url.pathname.endsWith('/git/blobs/' + blob(yaml).sha)
      ? new Response(null, { status: 429, headers: { 'Retry-After': '60' } }) : remote(url)
    const failed = await trace({ previous })
    expect(failed).toMatchObject({
      status: 'limited', retryAt: state.time + 60_000, recheck: { source: 'limited', readme: 'not-checked' },
    })
    expect(failed.readme).toBeUndefined()
    expect(state.requests).toHaveLength(4)
    expect((await trace({ previous })).status).toBe('limited')
    expect(state.requests).toHaveLength(4)
  } finally { store.close() }
})

test('when a key loses its unambiguous setting the same text cannot renew a configuration citation', async () => {
  const { store, trace, files } = await fixture()
  try {
    files.set(path, 'rate: 0.01\n')
    files.set('README.md', path + ': rate = 0.05')
    const first = await trace({ parameter: 'rate' })
    expect(first.source?.match).toBe('config')
    files.set(path, 'rate: 0.01\ninvalid: [\n')
    const result = await trace({ parameter: 'rate', previous: {
      source: first.source!.fingerprint, readme: first.readme!.fingerprint,
    } })
    expect(result).toMatchObject({
      source: { match: 'term', previous: 'changed' }, comparison: { status: 'unresolved' },
      recheck: { source: 'changed', readme: 'same' },
    })
  } finally { store.close() }
})

test('Markdown quoting may surround an exact assignment but must not join distinct tokens', async () => {
  const { store, trace, files } = await fixture()
  try {
    files.set('README.md', '`' + path + '`: `train.rate` = `0.05`')
    expect((await trace()).comparison?.status).toBe('different-literals')
    files.set('README.md', path + ': train.rate = `0`.05')
    expect((await trace()).comparison?.status).toBe('unresolved')
  } finally { store.close() }
})

test('source discovery pages safely and never upgrades a truncated candidate list into a negative', async () => {
  const { store, trace, files } = await fixture()
  try {
    files.clear()
    for (let i = 0; i < 17; i++) files.set('code/phase' + i + '.py', 'import numpy')
    const first = await trace({ path: undefined, parameter: undefined })
    expect(first).toMatchObject({ next: 12, more: true, status: 'not-read' })
    const rest = await trace({ path: undefined, parameter: undefined, offset: first.next })
    expect(rest.more).toBeFalse()
    expect([...first.candidates!, ...rest.candidates!]).toEqual([...files.keys()])
    expect((await trace({ path: 'code/phase16.py', parameter: 'numpy' })).source?.anchors[0]?.line).toEqual(1)
  } finally { store.close() }
})

test('cached patches are candidate paths only and cannot stand in for current source text', async () => {
  const f = await fixture({ ...example, kind: 'repository' })
  try {
    expect(await f.trace({ online: false, path: 'src/api.ts' })).toMatchObject({ status: 'not-read' })
    expect(await f.trace({ online: false, path: undefined })).toMatchObject({ status: 'not-read', candidates: ['src/api.ts'] })
    expect(f.state.requests).toHaveLength(0)
    expect(await traceSource(f.view(), f.input())).toMatchObject({ status: 'not-checked' })
    expect(f.state.requests).toHaveLength(0)
  } finally { f.store.close() }
})
