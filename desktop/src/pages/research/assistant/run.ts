import type { Locale, TranslationKey } from '@/i18n'
import { t } from '@/i18n'
import { getDesktopHost } from '@/lib/desktopHost'
import type { ResearchDatasetMetadata } from '@/lib/desktopHost/researchDataset'
import {
  BrainstormClient, messageFor, type RunInput, type RunView, type SelectionView,
} from '@/pages/research/brainstorm/client'
import { AssistantSourceError, openAssistantGitHub, openAssistantPapers, type AssistantPaperInput } from './sources'
import { folderPaperName, headerVersion, listFolderData, readFolder, readInventory, type FolderInventory } from './folderInventory'
import { discoverFolder, focusFolder, listedResources } from './folderDiscovery'
import { readFolderSelection, type FolderSelection } from './folderReading'
import type { FolderReview, FolderReviewMemory } from './folderReview'
import { headerPair } from './localTable'
import { AssistantTrialError, prepareAssistantTrials, summarizeTables, tableReportSource, tableVersion, type LocalTable, type TableMemory } from './trials'
import {
  folderCheckScope, folderReadingScope, openTableStudy, paperSearch, requestsFigureStudy, requestsFolderRows,
  requestsTrial, sourceReadingScope, tableReportRequest, validTreeRequest, type ResearchRequest,
} from './intent'
import { requestsPoint, requestsQuality, requestsTimeChange } from './tableScope'
import type { PaperReading } from './paperReading'
import { paperFigureQueries, type PaperFigureResult } from './paperFigureEvidence'
import { researchSourceScope } from '../../../../../src/shared/researchTopics'
import { comparisonPassages, paperLookupTerms } from './passageMatch'
import type { RepositoryReading } from './repositoryReading'
import { prepareStudy, StudyInputError, type ResearchTarget } from './study'
import type { ResearchWorkspace } from './workspace'
import { ResearchRecord } from './researchRecord'

type Papers = Awaited<ReturnType<typeof openAssistantPapers>>
type GitHub = Awaited<ReturnType<typeof openAssistantGitHub>>
type FolderTable = Extract<FolderInventory['entries'][number], { kind: 'table' }>
type Proposal = { source: FolderTable; reference: string; estimate: string; headerVersion?: string }
export type Loaded = {
  titles: string[]
  readable: number
  repositories: string[]
  inserted?: number
  incomplete: boolean
}
export type BoundRun = {
  view: RunView
  label?: string
  model?: RunInput['model']
}
export type Progress = {
  stage: 'reading' | 'github' | 'starting' | 'working' | 'ready'
  loaded?: Loaded
  runs: BoundRun[]
  tables?: LocalTable[]
  folder?: FolderInventory
  folderReview?: FolderReview
  local?: Awaited<ReturnType<ResearchWorkspace['discoverLocal']>>
  folderStudy?: { proposal: Proposal, tableVersion: string }
  tableHeader?: { name: string; fields: string[] }
  dataset?: { name: string; metadata: ResearchDatasetMetadata }
  paperReading?: PaperReading
  figures?: PaperFigureResult
  repositoryReading?: RepositoryReading[]
  error?: TranslationKey
  recordError?: TranslationKey
  model?: string
}

export function assistantError(error: unknown) {
  return error instanceof AssistantSourceError || error instanceof AssistantTrialError || error instanceof StudyInputError
    ? error.key : messageFor(error)
}
function changed(): never { throw new AssistantSourceError('research.brainstorm.changed') }

async function resolvePapers(request: ResearchRequest, signal: AbortSignal, dataAvailable = false) {
  const papers = [...request.papers]
  const paths = new Set(papers.flatMap(item => 'path' in item ? [item.path] : []))
  for (const folder of request.folders) {
    signal.throwIfAborted()
    const files = await getDesktopHost().files.listResearchPapers(folder)
    signal.throwIfAborted()
    if (!files || (!files.length && !dataAvailable)) {
      throw new AssistantSourceError(request.folderScope === 'auto'
        ? 'research.assistant.emptySourceFolder' : 'research.assistant.emptyFolder')
    }
    for (const path of files) {
      if (paths.has(path)) continue
      paths.add(path)
      papers.push({ path })
    }
    if (papers.length > 64) throw new AssistantSourceError('research.assistant.limit')
  }
  return papers
}

function waitForProgress(signal: AbortSignal) {
  return new Promise<void>(resolve => {
    const timer = setTimeout(done, 550)
    function done() {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    if (signal.aborted) done()
    else signal.addEventListener('abort', done, { once: true })
  })
}

/** A single live source selection, owned by one local project tab. No transcripts or settings. */
export class ResearchSession {
  private readonly controller = new AbortController()
  private readonly tables: TableMemory = new Map()
  private readonly checked: FolderReviewMemory = {}
  private paperOverview?: BoundRun
  private release?: Promise<void>
  private papers?: Papers
  private folderEdition?: string
  private github?: GitHub
  private loaded?: Loaded
  private excerpts: RunInput['materials'] = []
  private localOnly = false
  private folderSelection?: string[]
  private resources?: FolderSelection
  private proposal?: Proposal
  private mixed?: { folder: FolderInventory, papers: ResearchRequest['papers'] }
  private results: BoundRun[] = []
  client?: BrainstormClient
  selection?: SelectionView
  private record?: ResearchRecord
  private recordError?: TranslationKey
  private unsubscribe?: () => void
  private running = false
  constructor(private readonly id: string, private readonly onLost: () => void, private workspace?: ResearchWorkspace) {}

  joinWorkspace(workspace: ResearchWorkspace) {
    if (!this.closed && !this.client) this.workspace = workspace
  }

  // Keep paths out of rendered progress. A follow-up uses the selected
  // files, never a fresh enumeration of a directory that may have changed.
  get folderTables() { return this.folderSelection?.slice() }
  get hasFolderSelection() { return !!this.resources && !this.closed }
  get folderHypothesis() { return this.proposal }
  get treeIndex() { return this.record?.current }

  async recordResults(runs: BoundRun[], question?: string) {
    const client = this.client
    if (!client || this.selection?.treeVersion !== 1 || this.closed) return
    this.record ??= new ResearchRecord(client, this.controller.signal)
    try {
      await this.record.record(runs.map(run => run.view), question)
      this.recordError = undefined
    } catch (error) {
      this.controller.signal.throwIfAborted()
      // An expired tree revision must not hide an otherwise valid report.
      this.recordError = messageFor(error)
    }
    return this.recordError
  }

  // Use the latest in-session review on the next tree request. A result from
  // another run or a stale tab cannot replace the current selection.
  acceptReview(view: RunView) {
    const item = this.results.find(run => run.view.runId === view.runId)
    if (!item || this.closed || view.status !== 'completed' || view.revision <= item.view.revision ||
      !this.client?.current(view.runId)) return
    const reviewed = { ...item, view }
    if (this.paperOverview === item) this.paperOverview = reviewed
    this.results = this.results.map(run => run === item ? reviewed : run)
    return this.results
  }

  get closed() { return this.controller.signal.aborted }
  get restricted() { return this.localOnly }
  get paperReader() { return this.closed ? undefined : this.papers?.reader }
  // A readable PDF, pasted excerpt or private folder can also be reusable.
  // Only the repository client can attest that every linked source is public.
  get publicRepositoriesOnly() {
    return this.reusable && !this.localOnly && this.github?.publicOnly === true && !this.papers && !this.excerpts.length
  }
  get reusable() { return !this.closed && !this.mixed && !this.resources && !!(this.papers?.readable || this.github?.ids.length || this.excerpts.length) }

  private lost = () => {
    if (this.closed) return
    void this.close()
    this.onLost()
  }

  close() {
    if (!this.release) {
      this.controller.abort()
      this.folderSelection = undefined
      this.resources = undefined
      this.folderEdition = undefined
      this.proposal = undefined
      this.mixed = undefined
      this.tables.clear()
      this.checked.previous = undefined
      this.paperOverview = undefined
      this.release = this.dispose()
    }
    return this.release
  }

  private async dispose() {
    this.unsubscribe?.()
    if (this.client && this.workspace) await this.workspace.detach(this.client, this.running)
    else await this.client?.close()
    await this.github?.close()
    await this.papers?.close()
    this.excerpts = []
    this.results = []
    this.loaded = this.selection = this.papers = this.github = this.client = undefined
  }

  async openEvent(item: RepositoryReading['items'][number]) {
    if (!this.github || !item.url || this.closed) changed()
    // Revalidate against the currently authorized, local activity feed.
    const current = await this.github.readEvidence()
    if (this.closed || !current.some(row => row.items.some(entry =>
      entry.url === item.url && entry.text === item.text && entry.date === item.date))) changed()
    await getDesktopHost().shell.open(item.url)
  }

  private async connect() {
    const signal = this.controller.signal
    signal.throwIfAborted()
    if (!this.client) {
      if (this.workspace) {
        const study = await this.workspace.connect(!!(this.papers || this.github), this.lost, signal)
        this.client = study.client
        this.selection = study.selection
      } else {
        this.client = new BrainstormClient(this.id, this.lost)
        this.selection = await this.client.enable()
      }
      signal.throwIfAborted()
      if (this.selection.sessionId !== this.id) changed()
      this.unsubscribe = this.client.onSourceLoss(notice => {
        if (notice?.kind === 'github' && (!this.github ||
            (notice.sourceId && !this.github.ids.includes(notice.sourceId)))) return
        if (notice?.kind === 'paper' && !this.papers) return
        if (notice?.kind === 'run' && !this.results.some(run => notice.runs.includes(run.view.runId))) return
        this.lost()
      })
    }
    if (!this.selection || this.client.closed) changed()
    return { client: this.client, selection: this.selection }
  }

  private async openFolderPapers(inputs: AssistantPaperInput[]) {
    const { signal } = this.controller
    const key = JSON.stringify(inputs)
    if (this.papers && key !== this.folderEdition) {
      // The user narrowed or changed the selection in this same snapshot.
      // A verified old grant is still the wrong grant for the new question.
      const old = this.papers
      this.papers = this.loaded = this.paperOverview = undefined
      this.results = []
      await old.close()
      signal.throwIfAborted()
    }
    if (this.papers) await this.papers.verifyOriginals().catch(changed)
    else this.papers = await openAssistantPapers(this.id, inputs, signal, this.lost)
    signal.throwIfAborted()
    this.folderEdition = key
    return this.papers
  }

  private async checkFolderPapers(proposal: Proposal, papers: ResearchRequest['papers']) {
    const { signal } = this.controller
    const originals = await this.openFolderPapers(papers)
    const { titles, readable, versions } = originals
    const loaded: Loaded = { titles, readable, repositories: [], incomplete: false }
    if (!readable) return { loaded }
    // readEvidence also verifies the exact managed editions and anchors.
    const reading = await originals.readEvidence().catch(changed)
    signal.throwIfAborted()
    if (reading.papers.length !== versions.length || reading.papers.some((paper, index) =>
      paper.title !== titles[index] || (paper.items.length && !versions[index]))) changed()
    return { loaded, paperReading: comparisonPassages(reading, versions, proposal) }
  }

  async run(
    request: ResearchRequest, language: Locale, target: ResearchTarget | undefined,
    report: (value: Progress) => void, listing?: string,
  ) {
    const signal = this.controller.signal
    const runs: BoundRun[] = []
    let tables: LocalTable[] | undefined
    let folder: FolderInventory | undefined
    let paperReading: PaperReading | undefined
    let figures: PaperFigureResult | undefined
    const update = (stage: Progress['stage'], model?: string) => {
      signal.throwIfAborted()
      report({ stage, loaded: this.loaded, runs: [...runs], model,
        ...(this.recordError && { recordError: this.recordError }),
        ...(stage === 'ready' && folder && { folder }),
        ...(stage === 'ready' && tables && { tables }),
        ...(stage === 'ready' && figures && { figures }),
        ...(stage === 'ready' && paperReading && { paperReading }) })
    }
    signal.throwIfAborted()
    if (request.tree || request.atNode) {
      if (!validTreeRequest(request) || (request.reuse && !this.reusable)) changed()
      update('starting')
      const { selection } = await this.connect()
      signal.throwIfAborted()
      if (selection.treeVersion !== 1) changed()
      if (request.reuse) runs.push(...this.results)
      if (request.question && !request.atNode && !this.treeIndex) await this.recordResults(runs, request.question)
      return update('ready')
    }
    // A generic folder never grants permission to send originals, even if
    // an older composer omitted the local-only flag or the host lacks IPC.
    this.localOnly ||= request.localOnly || !!request.folderScope
    if (request.catalogOnly) {
      if (!this.workspace || !request.innovate || !request.localOnly || request.reuse ||
          request.sync || request.confirmFollow || request.selectedPapers || request.selectedRepository ||
          request.dataset || request.tableHeader || request.papers.length || request.repositories.length ||
          request.samples.length || request.folders.length || request.materials.length) changed()
      update('reading')
      const local = await this.workspace.discoverLocal(request.question, signal)
      signal.throwIfAborted()
      return report({ stage: 'ready', runs: [], local })
    }
    const inventory = request.dataset ?? request.tableHeader
    if (inventory) {
      if (!request.localOnly || request.reuse || request.sync || request.tableFollowUp || request.folderScope || request.papers.length ||
          (request.dataset && request.tableHeader) ||
          request.samples.length || request.folders.length || request.repositories.length || request.materials.length) changed()
      update('reading')
      const item = await readInventory(inventory, !!request.tableHeader, signal)
      signal.throwIfAborted()
      return report({ stage: 'ready', runs, ...item })
    }
    const reading = request.resourceFollowUp || request.folderScope === 'auto'
      ? folderReadingScope(request.question, request.innovate) : undefined
    if (request.resourceFollowUp) {
      if (!reading || !this.resources || !request.localOnly) changed()
      // The previous titles do not describe the new selection, even while it loads.
      this.loaded = undefined
      update('reading')
      folder = this.resources.folder
    }
    if (request.folderScope) {
      if (request.folders.length !== 1 || request.reuse || request.sync || request.confirmFollow ||
          request.inventoryFollowUp || request.tableFollowUp || request.samples.length || request.papers.length ||
          request.repositories.length || request.materials.length || (request.folderScope === 'data' && !request.localOnly)) changed()
      update('reading')
      const root = request.folders[0]!
      if (request.folderCheck) {
        const scope = folderCheckScope(request.question)
        if (!scope || !request.innovate || !request.localOnly || request.resourceFollowUp ||
            scope.forecast !== request.folderCheck.forecast || scope.citations !== request.folderCheck.citations) changed()
        const { reviewFolder } = await import('./folderReview')
        const folderReview = await reviewFolder(root, scope, request.question, signal, this.checked)
        signal.throwIfAborted()
        return report({ stage: 'ready', runs, folderReview })
      }
      const found = await discoverFolder(root, request.question, signal, request.folderScope)
      const { paths, more, tablesOnly } = found ?? await listFolderData(root, signal)
      const papers = found ? found.papers.map(({ path }) => {
        const name = folderPaperName(root, path)
        const version = found.versions.get(name)
        // The legacy direct-file API cannot enforce a discovery version.
        // Keep an unavailable paper listed, but never open it by path alone.
        return version ? { path, resource: { directory: root, name, version } } : undefined
      }).filter(item => item !== undefined)
        : request.folderScope === 'auto' ? await resolvePapers(request, signal, !!paths.length) : []
      signal.throwIfAborted()
      if (!found && !paths.length && !papers.length) throw new AssistantSourceError('research.assistant.emptyDataFolder')
      if (requestsPoint(request.question) && (!tablesOnly || paths.length !== 1 || more || papers.length ||
          !requestsFolderRows(request.question))) throw new AssistantSourceError('research.assistant.pointIssue')
      if (!found && !paths.length && papers.length) {
        // A legacy listing has names but no version proofs. Never silently
        // replace an inventory with a direct library import.
        folder = { entries: [], more, paperNames: papers.map(item =>
          'path' in item ? folderPaperName(root, item.path) : changed()) }
        return update('ready')
      }
      if (found) {
        folder = { entries: [], more, resources: found.resources, coverage: found.coverage }
        // Search alone stops at the listing. Explicit reading below binds to
        // these versions, never to a second enumeration of the directory.
        if (request.folderScope === 'auto') this.resources = { directory: root, found, folder }
        if (!reading && !paths.length) return update('ready')
      }
      request = { ...request, papers, folders: [], folderScope: undefined, localOnly: this.localOnly }
      // A directory is an inventory, not permission to load every table.
      // A calculation needs an explicit request and the entire selection.
      const rows = tablesOnly && requestsFolderRows(request.question) && !(found && more)
      if (rows && !papers.length) {
        if (more) throw new AssistantSourceError('research.assistant.limit')
        this.folderSelection = paths
        request.samples = paths
      } else if (paths.length) {
        const paperNames = papers.map(item => 'path' in item ? folderPaperName(root, item.path) : changed())
        folder = { ...folder, ...await readFolder(paths, more, signal, root) }
        signal.throwIfAborted()
        if (paperNames.length) {
          folder.paperNames = paperNames
          this.mixed = { folder, papers }
          request.papers = []
        }
        if (!more && folder.entries.every(item => item.kind === 'table')) {
          this.folderSelection = paths
          // Keep the exact visible entry. Do not select between tables or
          // attribute a header-derived proposal to an unopened paper.
          const source = folder.entries[0]
          if (paths.length === 1 && source && !source.quoted) {
            const pair = headerPair(source.fields)
            if (pair) {
              const version = this.mixed ? await headerVersion(source) : undefined
              signal.throwIfAborted()
              this.proposal = { source, ...pair, ...(version && { headerVersion: version }) }
            }
          }
        }
        if (this.resources) this.resources.folder = folder
        if (rows && this.folderSelection) {
          request.samples = this.folderSelection
          folder = undefined
        } else if (!reading || !this.resources) return update('ready')
      }
    }
    if (reading && this.resources && folder) {
      // A read commits the last visible list as the scope for later reads.
      // A topic within that list is still free to change between turns.
      if (listing) {
        const current = listedResources(this.resources.found, listing) ?? changed()
        folder = { entries: [], resources: current.resources, coverage: current.coverage, more: current.more }
        this.resources = { directory: this.resources.directory, found: current, folder }
        // The original table selection and mixed study predate the filter.
        this.folderSelection = undefined
        this.proposal = undefined
        this.mixed = undefined
      }
      const current = this.resources.found
      const found = request.resourceFollowUp ? focusFolder(current, request.question) : current
      const result = await readFolderSelection({ ...this.resources, found }, reading, signal)
      signal.throwIfAborted()
      folder = { ...folder, reading: result.reading }
      if (!result.papers.length) return update('ready')
      const originals = await this.openFolderPapers(result.papers)
      const { titles, readable } = originals
      this.loaded = { titles, readable, repositories: [], incomplete: false }
      if (!readable) return update('ready')
      const { queries } = found
      paperReading = await originals.readEvidence(queries.length ? queries : undefined)
      signal.throwIfAborted()
      if (!request.innovate || !paperReading.papers.some(row => row.items.length)) return update('ready')
      // The validated local reading and its paper selection can use the
      // existing offline brainstorm. Never forward preview text or paths.
      request = { ...request, papers: [], localOnly: true }
    }
    const selectsPapers = !!(request.papers.length || request.folders.length)
    if (request.samples.length && (request.sync || request.reuse || request.confirmFollow ||
        request.repositories.length || request.materials.length || (selectsPapers && !request.localOnly) ||
        request.papers.some(item => 'identifier' in item))) changed()
    if (request.tableFollowUp) {
      // The first computation after an inventory must use the exact paths
      // listed in that snapshot. Keep any already-open paper editions bound.
      const selected = this.tables.size ? [...this.tables.keys()] : this.folderSelection
      if (selectsPapers || !request.localOnly || !selected || selected.length !== request.samples.length ||
          request.samples.some((path, index) => path !== selected[index])) changed()
    } else if (!folder?.reading) {
      this.tables.clear()
      this.paperOverview = undefined
    }
    const study = this.mixed && openTableStudy(request.question)
    // Mentioning a metric while proposing a hypothesis is not permission
    // to read the observations. Keep unresolved modifiers at the inventory.
    if (!folder?.reading && this.mixed && (study || /假[设設]|\bhypothes[ie]s\b/iu.test(request.question)) &&
        (study !== 'verify' || !this.proposal || !requestsFolderRows(request.question))) {
      return report({ stage: 'ready', runs, folder: this.mixed.folder })
    }
    const joint = selectsPapers || (request.tableFollowUp && !!this.papers && !this.mixed)
    const delivery = tableReportRequest(request.question)
    if (delivery?.follow && request.samples.length && (joint || !request.tableFollowUp ||
        request.samples.some(path => !this.tables.get(path)?.comparison))) {
      throw new AssistantTrialError('research.assistant.reportNeeds')
    }
    const point = !!request.samples.length && requestsPoint(request.question)
    if (point && (joint || request.samples.length !== 1)) throw new AssistantSourceError('research.assistant.pointIssue')
    const trial = request.samples.length && requestsTrial(request.question)
    // A threshold trial cannot apply row filters, endpoint comparisons or
    // numeric fill codes. Keep those rules available for a corrected follow-up.
    if (request.samples.length && (this.mixed || joint || point || !trial || requestsQuality(request.question) || requestsTimeChange(request.question) ||
        [...this.tables.values()].some(row => row.missingValues?.length || row.quality))) {
      update('reading')
      tables = await summarizeTables(request.samples, request.question, signal, this.tables)
      signal.throwIfAborted()
      if ((request.tableFollowUp || this.mixed) && this.proposal) {
        // A file can change between a header lookup and the first permitted
        // row read. Never report results for a silently substituted pair.
        const { name, fields } = this.proposal.source
        const [table] = tables
        if (tables.length !== 1 || !table || table.name !== name || table.columns.length !== fields.length ||
            table.columns.some((column, index) => column.name !== fields[index])) changed()
        if (!this.mixed) this.proposal = undefined
      }
      if (!joint) {
        // Each report is a separate comparison, never pooled across files.
        if (delivery) for (const [index, table] of tables.entries()) {
          table.report = tableReportSource(this.tables, request.samples[index]!, table, signal)
        }
        const pair = tables[0]?.pair
        if (this.mixed && study === 'verify' && this.proposal && pair?.review?.verified && pair.statistics.paired) {
          const { proposal } = this
          const record = this.tables.get(request.samples[0]!)
          if (!record || pair.reference !== proposal.reference || pair.estimate !== proposal.estimate) changed()
          const evidence = await this.checkFolderPapers(proposal, this.mixed.papers)
          signal.throwIfAborted()
          return report({ stage: 'ready', runs, tables, ...evidence, folderStudy: { proposal, tableVersion: tableVersion(record.digest) } })
        }
        return report({ stage: 'ready', runs, tables })
      }
    }
    if (request.reuse && !this.reusable) changed()
    if (!folder?.reading && !request.reuse && !request.tableFollowUp) {
      update('reading')
      const papers = await resolvePapers(request, signal)
      signal.throwIfAborted()
      // Each module activation advances the same CAS revision. The brainstorm
      // grant snapshots picks, so activate it only after choosing exact editions.
      if (papers.length || request.selectedPapers) {
        this.papers = await openAssistantPapers(this.id, papers, signal, this.lost, request.selectedPapers)
      }
      signal.throwIfAborted()
      this.loaded = {
        titles: this.papers?.titles ?? [], readable: this.papers?.readable ?? 0, repositories: [], incomplete: false,
      }
      if (request.repositories.length) {
        update('github')
        this.github = await openAssistantGitHub(this.id, request.repositories, request.sync, signal, this.lost, {
          subscriptionId: request.selectedRepository?.subscriptionId, cacheOnly: request.cacheOnly,
        })
        signal.throwIfAborted()
        this.loaded = {
          ...this.loaded, repositories: this.github.names, incomplete: this.github.incomplete, inserted: this.github.inserted,
        }
      }
      this.excerpts = request.materials
    }
    // A scan without searchable text cannot support a paper study. Keep
    // the independent data inventory and its read-only follow-ups usable.
    if ((folder || tables) && this.papers && !this.papers.readable) return update('ready')
    if (tables) {
      // Recheck the selected editions on every table turn. Never reinterpret
      // a local table as model input or as confirmation of a paper's claim.
      if (!this.papers) changed()
      paperReading = await this.papers.readEvidence()
      signal.throwIfAborted()
      if (!request.innovate || !this.papers.readable) return update('ready')
      if (this.paperOverview) {
        if (!this.client?.current(this.paperOverview.view.runId)) changed()
        runs.push(this.paperOverview)
        return update('ready')
      }
    }
    const scope = request.samples.length ? undefined : request.implicitReading ?? sourceReadingScope(request.question)
    const lookup = scope === 'papers' && paperSearch.test(request.question)
    const localLookup = this.localOnly && lookup
    // A caption or printed cell needs an original, not a generic summary.
    // Read it locally first, even when the next model call is unavailable.
    if (request.innovate && this.papers?.readable && !request.samples.length && !folder?.reading &&
        researchSourceScope(request.question).papers) {
      const queries = paperFigureQueries(request.question)
      if (queries) {
        update('reading')
        figures = await this.papers.readFigures(queries)
        signal.throwIfAborted()
        // Prior sources can remain open for a follow-up without becoming
        // part of a new study merely because this turn asks for a figure.
        const supplied = request.repositories.length || request.materials.length
        if (!localLookup && !supplied && !requestsFigureStudy(request.question, !!this.github, !!this.excerpts.length)) {
          return update('ready')
        }
      }
    }
    if (!folder?.reading && (!request.innovate || request.implicitReading === 'github' || localLookup) && !request.samples.length) {
      if (!scope) return update('ready')
      update('reading')
      const terms = lookup ? paperLookupTerms(request.question) : undefined
      paperReading = scope !== 'github' ? await this.papers?.readEvidence(terms) : undefined
      signal.throwIfAborted()
      if (scope === 'papers') {
        // Keep directed hits visible with innovation enabled. No match means
        // there is no basis to start a general study in place of the lookup.
        if (!request.innovate || !paperReading?.papers.some(row => row.items.length)) return update('ready')
      } else {
        const repositoryReading = await this.github?.readEvidence()
        signal.throwIfAborted()
        return report({ stage: 'ready', loaded: this.loaded, runs, paperReading, repositoryReading, ...(folder && { folder }) })
      }
    }
    const trials = request.samples.length && !tables
      ? await prepareAssistantTrials(request.samples, request.question, language, signal, request.tableFollowUp ? this.tables : undefined)
      : undefined
    // Publish the import receipt even when a scan has no text or a repository
    // has no events. Neither case should start a model request.
    update('starting')
    if (!trials && !this.reusable && !folder?.reading) {
      throw new AssistantSourceError(this.github ? 'research.github.noEventsHint' : 'research.assistant.noText')
    }
    const { client, selection } = await this.connect()
    signal.throwIfAborted()
    if (trials && selection.localTrialVersion !== 1) changed()
    const inputs = trials ?? [prepareStudy({
      ...request, materials: localLookup ? [] : this.excerpts, localOnly: this.localOnly,
      // A mixed question can itself contain private field names and values.
      ...(tables && { question: '' }),
    }, language, selection, this.papers, localLookup ? undefined : this.github, target,
    t(this.papers?.readable && this.github?.ids.length ? 'research.assistant.mixedQuestion'
      : this.papers?.readable ? 'research.assistant.paperQuestion' : 'research.assistant.repoQuestion'))]
    const label = inputs[0]?.model ? selection.model?.label : undefined
    for (const input of inputs) {
      signal.throwIfAborted()
      update('working', label)
      this.running = true
      let view = await client.create(input)
      while (view.status === 'running') {
        signal.throwIfAborted()
        report({ stage: 'working', loaded: this.loaded, model: label, runs: [...runs, { view }] })
        await waitForProgress(signal)
        signal.throwIfAborted()
        view = await client.get(view.runId)
      }
      signal.throwIfAborted()
      this.running = false
      if (!client.current(view.runId)) changed()
      runs.push({ view, model: input.model, label: trials ? input.materials[0]?.title : undefined })
      if (view.status !== 'completed') break
    }
    if ((tables || folder) && this.papers && runs[0]?.view.status === 'completed') this.paperOverview = runs[0]
    this.results = runs
    if (request.innovate && runs.some(run => run.view.report && run.view.status === 'completed')) {
      await this.recordResults(runs)
    }
    update('ready', label)
  }
}
