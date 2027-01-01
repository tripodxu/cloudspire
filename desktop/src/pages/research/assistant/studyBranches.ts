import type { TranslationKey } from '@/i18n'
import type { StudyDecision, StudyTrial } from './studyPath'

// Each parent is an earlier entry in this turn, or the objective's plan when
// omitted. Only fixed labels and a bounded repair ordinal reach the writer.
export type StudyBranch = {
  objective: string
  parent?: number
  kind: 'case' | 'knowledge' | 'counterexample' | 'correction'
  labels: TranslationKey[]
  repair?: number
}

type Goal = {
  pending?: number
  review?: number
  revisions: number
  reviews: number
  outcomes: Set<string>
  trials: Map<string, number>
}

// Project validated receipts in their original order. Rebuilding the same
// prefix after a reconnect produces the same branches, even when a whole
// review, withdrawal and replacement arrive in one chat-store update.
export class StudyBranches {
  readonly notes: StudyBranch[] = []
  private goals = new Map<string, Goal>()

  private goal(id: string) {
    let goal = this.goals.get(id)
    if (!goal) {
      goal = { revisions: 0, reviews: 0, outcomes: new Set(), trials: new Map() }
      this.goals.set(id, goal)
    }
    return goal
  }

  trial(trial: StudyTrial, label: TranslationKey) {
    const { objective } = trial
    const { trials } = this.goal(objective)
    const parent = trial.parent ? trials.get(trial.parent) : undefined
    if (trials.size >= 8 || trials.has(trial.source) ||
        (trial.step === 'control' ? trials.size > 0 : typeof parent !== 'number')) return
    if (trial.step === 'repair' && (parent === undefined || trial.repairs !== (this.notes[parent]!.repair ?? 0) + 1)) return
    const labels: TranslationKey[] = [`research.proof.${trial.step}`, label]
    if (trial.state === 'mismatch' && trial.reason) labels.push(`research.proof.${trial.reason}`)
    trials.set(trial.source, this.notes.length)
    this.notes.push({ objective, parent, kind: 'case', labels,
      ...(trial.repairs && { repair: trial.repairs }) })
  }

  revise(objective: string, codes: (string | undefined)[]) {
    const goal = this.goal(objective)
    const labels: TranslationKey[] = ['research.plan.revise']
    const conflict = codes.includes('conflict')
    if (conflict) labels.push('research.plan.conflict')
    if (codes.includes('dependent')) labels.push('research.plan.dependent')
    if (codes.includes('alignment')) labels.push('study.compare')
    if (codes.includes('unlinked')) labels.push('research.plan.noLinks')
    if (codes.some(code => code === 'source' || code === 'identity' || code === 'quote')) labels.push('study.inspect')
    if (goal.revisions >= 2 || (goal.pending !== undefined &&
        this.notes[goal.pending]!.labels.join() === labels.join())) return
    goal.revisions++
    goal.pending = this.notes.push({ objective, parent: goal.pending,
      kind: conflict ? 'counterexample' : 'knowledge', labels }) - 1
  }

  reviewed(objective: string, decision: StudyDecision) {
    const goal = this.goal(objective)
    const { verdict, method, conflict, shared, opposing } = decision
    const kind = opposing || verdict === 'refuted' ? 'counterexample' : verdict === 'supported' ? 'case' : 'knowledge'
    const labels: TranslationKey[] = [`research.plan.${verdict}`]
    if (method) labels.push(method)
    if (conflict) labels.push('research.plan.conflict')
    if (shared) labels.push('research.plan.shared')
    // A repaired review repeats retained rows. Never count those as a new
    // check. Leave space for a first contrary result despite repeated reviews.
    const prior = goal.review === undefined ? undefined : this.notes[goal.review]
    if (goal.pending === undefined && prior?.kind === kind && prior.labels.join() === labels.join()) return
    const outcome = conflict ? 'conflict' : opposing && verdict !== 'refuted' ? 'opposing' : verdict
    if (goal.reviews >= 8 && goal.outcomes.has(outcome)) {
      goal.review = undefined
      goal.pending = undefined
      return
    }
    goal.reviews++
    goal.outcomes.add(outcome)
    goal.review = this.notes.push({ objective, parent: goal.pending, kind, labels }) - 1
    goal.pending = undefined
  }

  withdraw(objective: string) {
    const goal = this.goal(objective)
    if (goal.review === undefined) return
    // A correction retires its entire parent subtree on the server. The
    // parent must be this exact assessment, never the plan or another goal.
    goal.pending = this.notes.push({ objective, parent: goal.review,
      kind: 'correction', labels: ['research.plan.recheck'] }) - 1
    goal.review = undefined
  }

  recomputed(objective: string) {
    const goal = this.goal(objective)
    if (goal.pending === undefined || this.notes[goal.pending]!.kind !== 'correction') return
    goal.pending = this.notes.push({ objective, parent: goal.pending,
      kind: 'case', labels: ['research.plan.recomputed'] }) - 1
  }
}
