import type { Locale, TranslationKey } from '@/i18n'
import type { Kind, RunInput, SelectionView } from '@/pages/research/brainstorm/client'
import { researchSourceScope } from '../../../../../src/shared/researchTopics'
import type { ResearchRequest } from './intent'

type Papers = { readable: number; picks: NonNullable<SelectionView['papers']>['expectedPicks'] }
type GitHub = { publicOnly: boolean; ids: string[] }
export type ResearchTarget = { provider: string; model: string }

export class StudyInputError extends Error {
  constructor(readonly key: TranslationKey) { super(key) }
}

function changed(): never { throw new StudyInputError('research.brainstorm.changed') }

// Select only the revisions returned for this user turn. Earlier imports in
// the same library or other subscriptions must never widen the request.
export function prepareStudy(
  request: ResearchRequest, language: Locale, selection: SelectionView, papers: Papers | undefined,
  github: GitHub | undefined, target: ResearchTarget | undefined, defaultQuestion: string,
): RunInput {
  const scope = researchSourceScope(request.question)
  // Reused excerpts have no reliable paper or repository identity. A new
  // source restriction cannot safely be applied to those earlier excerpts.
  const materials = request.reuse && (!scope.papers || !scope.repositories) ? [] : request.materials
  const chosen: RunInput['chosen'] = { online: false }
  const kinds: Kind[] = []
  if (scope.papers && papers?.readable) {
    const picks = selection.papers?.expectedPicks
    if (!selection.selection.papers || !picks || picks.length !== papers.picks.length ||
      picks.some((item, i) => {
        const expected = papers.picks[i]!
        return item.id !== expected.id || item.revision !== expected.revision ||
          item.sourceId !== expected.sourceId || item.sourceRevision !== expected.sourceRevision
      })) changed()
    chosen.papers = selection.papers
    kinds.push('paper')
  }
  if (scope.repositories && github?.ids.length) {
    const grant = selection.github
    if (!selection.selection.github || !grant || !github.publicOnly || github.ids.some(id =>
      !grant.subscriptions.some(sub => !sub.private && sub.id === id))) changed()
    chosen.github = { revision: grant.revision, epoch: grant.epoch, sourceIds: github.ids }
    kinds.push('github')
  }
  if (materials.length) kinds.push('artifact')
  if (!kinds.length) throw new StudyInputError('research.assistant.noText')
  const model = request.localOnly ? undefined : selection.model
  if (model && (!target || !model.label.startsWith(target.provider + ' · ' + target.model + ' · '))) {
    throw new StudyInputError('research.assistant.modelChanged')
  }
  const question = request.question || defaultQuestion
  return {
    requestId: crypto.randomUUID(), language, question, strategy: 'batch', chosen,
    ...chosen.papers && { paperOverview: true },
    ...chosen.github && { githubOverview: true },
    materials,
    budget: { calls: model ? 2 : 0, tokens: model ? 65536 : 0, concurrency: 1, seconds: 300 },
    ...model && { model: { id: model.id, kinds, allowPrivate: false } },
  }
}
