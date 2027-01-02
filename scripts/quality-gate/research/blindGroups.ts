import { groups, type Batch } from './blindProtocol'

type Outcome = {
  id: string
  answerable: boolean
  results: { passed: boolean, goals: { valid: boolean, reservation: boolean }[] }[]
}

type Cluster = { id: string, tasks: number, change: number, goals: number }

// An overlap through any task (including an unanswerable one) joins the
// same weather process, material, region or paper family transitively.
function clusterOutcomes(batch: Batch, tasks: Outcome[]) {
  const parent = tasks.map((_, i) => i)
  const seen = new Map<string, number>()
  function root(i: number) {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!
      i = parent[i]!
    }
    return i
  }
  batch.plan.heldout.forEach((task, i) => {
    for (const key of groups(task)) {
      const j = seen.get(key)
      if (j === undefined) seen.set(key, i)
      else parent[root(j)] = root(i)
    }
  })
  const clusters = new Map<number, Cluster>()
  const valid = (s: Outcome['results'][number]) => s.goals.filter(g => !g.reservation && g.valid).length
  tasks.forEach(({ id, answerable, results }, i) => {
    const key = root(i)
    const block = clusters.get(key) ?? { id, tasks: 0, change: 0, goals: 0 }
    if (id < block.id) block.id = id
    clusters.set(key, block)
    if (!answerable) return
    block.tasks++
    block.change += Number(results[1]!.passed) - Number(results[0]!.passed)
    block.goals += valid(results[1]!) - valid(results[0]!)
  })
  return [...clusters.values()]
}

// Sample whole paired clusters. Preserve task weighting for unequal sizes,
// and never depend on randomized review tickets or the runtime's RNG.
function interval(blocks: Cluster[], minimum: number, complete: boolean) {
  if (!complete) return { status: 'incomplete' } as const
  if (blocks.length < Math.max(10, minimum)) return { status: 'few' } as const
  const draws = 1000
  if (blocks.length * draws > 5_000_000) return { status: 'budget' } as const
  const ordered = blocks.slice().sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  const samples: number[] = []
  const seed = 1
  let random = seed
  for (let i = 0; i < draws; i++) {
    let change = 0, count = 0
    for (let j = 0; j < ordered.length; j++) {
      random ^= random << 13
      random ^= random >>> 17
      random ^= random << 5
      const block = ordered[Math.floor((random >>> 0) / 0x100000000 * ordered.length)]!
      change += block.change
      count += block.tasks
    }
    samples.push(change / count)
  }
  samples.sort((a, b) => a - b)
  return { status: 'estimated', draws, seed,
    low: samples[Math.ceil(draws * 0.025) - 1]!, high: samples[Math.ceil(draws * 0.975) - 1]! } as const
}

export function compareGroups(batch: Batch, outcomes: Outcome[], complete: boolean) {
  const clusters = clusterOutcomes(batch, outcomes)
  const blocks = clusters.filter(block => block.tasks)
  let tasks = 0, change = 0, goalDelta = 0
  for (const block of blocks) {
    tasks += block.tasks
    change += block.change
    goalDelta += block.goals
  }
  const withoutOne = blocks.length > 1
    ? { min: Infinity, max: -Infinity, minGoalDelta: Infinity, maxGoalDelta: -Infinity } : null
  if (withoutOne) {
    for (const block of blocks) {
      const difference = (change - block.change) / (tasks - block.tasks)
      withoutOne.min = Math.min(withoutOne.min, difference)
      withoutOne.max = Math.max(withoutOne.max, difference)
      withoutOne.minGoalDelta = Math.min(withoutOne.minGoalDelta, goalDelta - block.goals)
      withoutOne.maxGoalDelta = Math.max(withoutOne.maxGoalDelta, goalDelta - block.goals)
    }
  }
  return { clusters: clusters.length, transfer: {
    tasks, groups: blocks.length, difference: tasks ? change / tasks : null, goalDelta, withoutOne,
    interval: interval(blocks, batch.plan.minimumGroups, complete),
  } }
}
