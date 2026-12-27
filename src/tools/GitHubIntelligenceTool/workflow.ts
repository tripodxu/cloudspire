// Only this bundled source is run. User content crosses the VM boundary as JSON args.
// The host re-reads each authorized revision before the tool verifies the returned quote.
export const GITHUB_REVIEW_SCRIPT = `export const meta = {
  name: 'github-weekly-review',
  description: 'Compare verified GitHub changes from the selected seven-day sample.',
  phases: [{ title: 'Group evidence' }, { title: 'Compare projects' }]
}

phase('Group evidence')
const seen = new Set()
const projects = new Map()
const evidence = []
for (const { repoId, ...event } of args.events.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id))) {
  if (seen.has(event.id)) continue
  seen.add(event.id)
  const index = evidence.push(event) - 1
  // Keep node IDs local. A historic name can belong to a different repository now.
  const key = repoId ? 'id:' + repoId : 'name:' + event.repo.toLowerCase()
  if (!projects.has(key)) projects.set(key, { repo: event.repo, events: [], labels: new Map() })
  const project = projects.get(key)
  project.events.push(index)
  for (const label of event.labels) {
    if (!project.labels.has(label)) project.labels.set(label, [])
    project.labels.get(label).push(index)
  }
}

phase('Compare projects')
const comparisons = []
for (const { repo, events, labels } of projects.values()) {
  comparisons.push({
    repo,
    eventIndexes: events,
    changes: Array.from(labels, ([label, evidenceIndexes]) => ({ label, evidenceIndexes })),
    releases: events.filter(i => evidence[i].kind === 'release'),
    implementation: events.filter(i => ['commit', 'file', 'pr', 'comparison'].includes(evidence[i].kind)),
    needsReview: events.filter(i => evidence[i].labels.some(label =>
      ['breaking', 'security', 'truncated', 'binary', 'diverged', 'removed', 'unlisted'].includes(label))),
  })
}

return {
  windowDays: 7, incomplete: args.incomplete, unverified: args.unverified,
  comparisons, evidence,
}
`
