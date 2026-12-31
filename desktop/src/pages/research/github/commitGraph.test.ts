import { expect, it } from 'vitest'
import type { HistoryCommit } from '@/pages/research/github/client'
import { commitGraph } from '@/pages/research/github/commitGraph'

function node(sha: string, parents?: string[]): HistoryCommit {
  return { sha, parents, repo: 'org/rain', title: sha, message: sha, at: 123, truncated: false }
}

it('draws two real parent lanes, carries the untaken lane and rejoins the shared ancestor despite skewed clocks', () => {
  const graph = commitGraph([
    node('root', []), node('merge', ['main', 'branch']), node('main', ['root']), node('branch', ['root']),
  ])!
  expect(graph.width).toBe(2)
  expect(graph.rows.map(row => row.commit.sha)).toEqual(['merge', 'main', 'branch', 'root'])
  expect(graph.rows[0]!.parents).toEqual([{ from: 0, to: 0, color: 0 }, { from: 0, to: 1, color: 1 }])
  expect(graph.rows[1]!.through).toEqual([{ from: 1, to: 1, color: 1 }])
  expect(graph.rows[2]!.parents).toEqual([{ from: 1, to: 0, color: 0 }])
  expect(graph.rows[3]!).toMatchObject({ incoming: true, parents: [], through: [], outside: 0 })
})

it('does not link consecutive unrelated commits or invent ancestry for an old observation', () => {
  const graph = commitGraph([node('a', ['outside']), node('b'), node('c', [])])!
  expect(graph.rows.map(row => [row.parents.length, row.outside, row.incoming])).toEqual([
    [0, 1, false], [0, 0, false], [0, 0, false],
  ])
  expect(graph.rows[1]!.commit.parents).toBeUndefined()
  expect(graph.rows[2]!.commit.parents).toEqual([])
  expect(commitGraph([])).toEqual({ rows: [], width: 1 })
})

it('refuses duplicate or cyclic histories', () => {
  expect(commitGraph([node('a'), node('a', [])])).toBeUndefined()
  expect(commitGraph([node('a', ['b', 'b'])])).toBeUndefined()
  expect(commitGraph([node('a', ['b']), node('b', ['a'])])).toBeUndefined()
})

it('retains the exact parent of every visible edge across interleaved lanes, joins and octopus merges', () => {
  for (let offset = 0; offset < 8; offset++) {
    const commits = Array.from({ length: 40 }, (_, i) => node(String(i),
      [...new Set([i + 1 + offset % 3, i + (i * 7 + offset) % 9 + 1, i + 17])].map(String)))
    const graph = commitGraph([...commits.slice(offset + 7), ...commits.slice(0, offset + 7)])!
    for (const [position, row] of graph.rows.entries()) {
      const actual = row.parents.map(edge => {
        let lane = edge.to
        for (const below of graph.rows.slice(position + 1)) {
          if (below.lane === lane) return below.commit.sha
          lane = below.through.find(link => link.from === lane)!.to
        }
        throw new Error('A visible edge has no endpoint')
      })
      expect(actual).toEqual(row.commit.parents?.filter(sha => Number(sha) < 40))
    }
  }
})
