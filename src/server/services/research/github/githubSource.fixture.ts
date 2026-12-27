import { createEvidenceRef } from '../../../../services/research/evidence.js'
import type { ResearchQuery, ResearchUnit } from '../../../../shared/research.js'
import { materialize } from './domain.js'
import { createGitHubSource } from './source.js'
import type { Subscription } from './types.js'

/** Offline port for the shared 04/05/06 contract. No database, account or network. */
export function githubSourceFixture(scopeId = 'shared-research') {
  const sub: Subscription = {
    id: 'selected.github', generation: 1, active: true, frozen: false, repo: 'fixture/source', repoId: 'R2',
    target: { kind: 'release', value: 'fixture/source' }, head: null,
    lastSuccess: null, lastAttempt: 20, gaps: ['rate'],
  }
  const events = [1, 2, 3].map(index => materialize({
    kind: 'release', repo: 'fixture/source', repoId: 'R2', entity: 'release:' + index, title: 'v' + index,
    text: 'Graph retrieval 📚 研究', url: 'https://github.com/fixture/source/releases/tag/v' + index,
    at: 100 - index, labels: ['feature'],
  }, sub.id, 110))
  let active = true
  let replaced = false
  const source = () => createGitHubSource({
    scopeId, grantId: 'approved.github', selected: [sub],
    canRead: () => active,
    reader: {
      get: () => sub,
      event: (_, id) => {
        const event = events.find(e => e.id === id)
        return event && event !== events[2] ? replaced ? { ...event, revision: 'replaced' } : event : null
      },
      events: (_, { query, offset = 0, limit }) => events.filter(e => e.text.includes(query ?? '')).slice(offset, offset + limit),
    },
  })
  const query: ResearchQuery = { query: 'retrieval', sourceIds: [sub.id], limit: 1 }
  const units = events.map<ResearchUnit>(e => ({
    scopeId, kind: 'github', sourceId: sub.id, unitId: e.id, revision: e.revision, text: e.text,
  }))
  return {
    source, query, units, refs: units.map(u => createEvidenceRef(u, 0, u.text.length)),
    revise() {
      replaced = true
      sub.generation++
    },
    revoke() { active = false },
  }
}
