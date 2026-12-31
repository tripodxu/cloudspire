import type { HistoryCommit } from '@/pages/research/github/client'

type Lane = { sha: string; color: number }
type Link = { from: number; to: number; color: number }
export type CommitRow = {
  commit: HistoryCommit
  lane: number
  color: number
  incoming: boolean
  through: Link[]
  parents: Link[]
  outside: number
}

// Committer clocks can be skewed. Respect the page order whenever possible,
// but never draw a parent above one of its children in the visible history.
function ordered(commits: HistoryCommit[]) {
  const children = new Map(commits.map(row => [row.sha, 0]))
  if (children.size !== commits.length) return
  for (const row of commits) {
    if (row.parents && new Set(row.parents).size !== row.parents.length) return
    for (const sha of row.parents ?? []) {
      if (children.has(sha)) children.set(sha, children.get(sha)! + 1)
    }
  }
  const result: HistoryCommit[] = []
  // Pages are bounded at 40 commits. A stable scan avoids time-based edges.
  while (children.size) {
    const next = commits.find(row => children.get(row.sha) === 0)
    if (!next) return
    result.push(next)
    children.delete(next.sha)
    for (const sha of next.parents ?? []) {
      if (children.has(sha)) children.set(sha, children.get(sha)! - 1)
    }
  }
  return result
}

export function commitGraph(commits: HistoryCommit[]) {
  const order = ordered(commits)
  if (!order) return
  const visible = new Set(order.map(row => row.sha))
  const rows: CommitRow[] = []
  let lanes: Lane[] = []
  let width = 1
  let nextColor = 0
  for (const commit of order) {
    const index = lanes.findIndex(line => line.sha === commit.sha)
    const lane = index < 0 ? lanes.length : index
    const color = lanes[lane]?.color ?? nextColor++
    const next = lanes.filter(line => line.sha !== commit.sha)
    const parents = commit.parents ?? []
    const targets = parents.filter(sha => visible.has(sha))
    // Continue the first parent on the current track. Additional parents
    // fork to adjacent tracks until another child meets that same SHA.
    let insert = lane
    for (const sha of targets) {
      if (!next.some(line => line.sha === sha)) {
        next.splice(insert++, 0, { sha, color: sha === parents[0] ? color : nextColor++ })
      }
    }
    const position = new Map(next.map((line, i) => [line.sha, i]))
    const through = lanes.flatMap((line, from) => from === lane ? [] : [{
      from, to: position.get(line.sha)!, color: line.color,
    }])
    const edges = targets.map(sha => {
      const to = position.get(sha)!
      return { from: lane, to, color: next[to]!.color }
    })
    rows.push({ commit, lane, color, incoming: index >= 0, through, parents: edges, outside: parents.length - targets.length })
    width = Math.max(width, lane + 1, next.length)
    lanes = next
  }
  return { rows, width }
}
