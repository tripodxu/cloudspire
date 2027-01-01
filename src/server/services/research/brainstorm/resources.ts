import { createHash } from 'node:crypto'
import {
  accountingPayload, computePlanSchema, receiptPayload, receiptSummary, reservedTicket, resourceActionSchema, resourceLedger,
  type ResourceAction, type ResourceAmount, type ResourcePool, type ResourceState, type ResourceTicket,
} from '../../../../shared/researchResources.js'
import { ApiError } from '../../../middleware/errorHandler.js'

type Context = { treeId: string; nodeId: string; now: number }
type Change = {
  state: ResourceState
  record?: { text: string; status: 'pending' | 'unverified' | 'blocked'; ticketId: string }
}

function invalid(): never { throw ApiError.badRequest('Invalid compute request') }
function changed(): never { throw ApiError.conflict('Resource or job changed') }

function fits(need: ResourceAmount, limit: ResourceAmount) {
  return need.cpu <= limit.cpu && need.gpu <= limit.gpu && need.seconds <= limit.seconds &&
    need.storageBytes <= limit.storageBytes
}

function bindReceipt(ticket: ResourceTicket, action: Extract<ResourceAction, { type: 'receipt' }>) {
  if (ticket.receipt && !action.accounting) changed()
  const payload = receiptPayload(ticket, action.receipt)
  const { result, environment, sourceDigest, outputDigest } = action.receipt
  if (!payload || createHash('sha256').update(payload).digest('hex') !== outputDigest) invalid()
  if (action.accounting) {
    const bytes = accountingPayload(action.accounting, action.receipt)
    if (!bytes || createHash('sha256').update(bytes).digest('hex') !== action.accounting.checksum) invalid()
    // Like a manual terminal record, this import needs operator confirmation.
    // A checksum detects mixing files. It is not a scheduler signature.
    ticket.status = 'finished'
    ticket.usage = { actualSeconds: action.accounting.actualSeconds, exitCode: 0,
      reference: 'Slurm sacct ' + action.accounting.jobId + ' ' + action.accounting.checksum }
  }
  // Integrity only. No receipt file authenticates the site, terminal state or input sample.
  const summary = receiptSummary(action.receipt)
  ticket.receipt = { outcome: result.status, outputDigest, sourceDigest, summary, environment }
  if (ticket.status === 'planned') ticket.status = 'unknown'
  return summary
}

function record(state: ResourceState, ticket: ResourceTicket, text: string): Change {
  const { receipt, status, plan } = ticket
  const blocked = status === 'cancelled' || status === 'failed' ||
    receipt?.outcome === 'incomplete' || receipt?.outcome === 'leakage'
  return {
    state,
    record: {
      ticketId: plan.ticketId, text,
      status: blocked ? 'blocked' : receipt || status === 'unknown' ? 'unverified' : 'pending',
    },
  }
}

/** Called under the tree's revision check. Never dispatch work or contact a resource provider here. */
export function changeResources(previous: ResourceState, input: ResourceAction, context: Context): Change {
  const parsed = resourceActionSchema.safeParse(input)
  if (!parsed.success) invalid()
  const action = parsed.data
  const { treeId, nodeId, now } = context
  const state = { ...previous }
  if ('site' in action) {
    const { site } = action
    const pool = state.pools.find(row => row.site === site)
    function update(next: ResourcePool): Change {
      if (!pool && state.pools.length >= 32) invalid()
      next.updatedAt = now
      if (pool) {
        const { history = [], ...prior } = pool
        next.history = [...history, prior]
      }
      state.pools = pool ? state.pools.map(row => row === pool ? next : row) : [...state.pools, next]
      return { state }
    }
    if (action.type === 'request') {
      const { mode, goal, resources, deliverables } = action
      if (pool && pool.mode !== mode) changed()
      const request = { site, mode, goal, resources, deliverables, nodeId, requestedAt: now }
      return update(mode === 'owned' ? { ...request, status: 'approved', grant: resources }
        : { ...request, status: 'pending' })
    }
    if (!pool) changed()
    if (action.type === 'revoke') {
      if (pool.status !== 'pending' && pool.status !== 'approved') changed()
      return update({ ...pool, status: 'revoked' })
    }
    if (action.type === 'decide') {
      if (pool.mode !== 'external' || (pool.status !== 'pending' && pool.status !== 'approved')) changed()
      const { grant, status, reference, expiresAt } = action
      if (status === 'approved') {
        if (!grant || !fits(grant, pool.resources) || !expiresAt || expiresAt <= now) invalid()
      } else if (grant || expiresAt !== undefined || pool.status !== 'pending') invalid()
      return update({ ...pool, grant, status, reference, expiresAt })
    }
    const { available } = resourceLedger(state, site, now)
    if (action.type === 'index') {
      const { locator, revision, kind, bytes, chunkBytes } = action
      if (bytes > available.storageBytes || (chunkBytes && chunkBytes > bytes) || state.assets.length >= 4096) invalid()
      if (state.assets.some(item => item.site === site && item.locator === locator && item.revision === revision)) changed()
      state.assets = [...state.assets, { site, kind, locator, revision, bytes, chunkBytes, nodeId }]
      return { state }
    }
    const { ticketId, method, resources } = action
    if (state.tickets.some(row => row.plan.ticketId === ticketId)) changed()
    if (!fits(resources, available) || state.tickets.length >= 4096) invalid()
    const plan = computePlanSchema.parse({ version: 1, treeId, nodeId, site, ticketId, method, resources })
    const ticket: ResourceTicket = { plan, createdAt: now, updatedAt: now, status: 'planned' }
    state.tickets = [...state.tickets, ticket]
    return record(state, ticket, [site, method, ticketId].join(' · '))
  }

  const original = state.tickets.find(row => row.plan.ticketId === action.ticketId)
  if (!original || original.plan.treeId !== treeId || original.plan.nodeId !== nodeId ||
    !reservedTicket(original)) changed()
  const ticket = { ...original, updatedAt: now }
  state.tickets = state.tickets.map(row => row === original ? ticket : row)
  const { site, method } = ticket.plan
  if (action.type === 'release') {
    if (ticket.status !== 'planned') changed()
    ticket.status = 'cancelled'
    return record(state, ticket, [site, method, ticket.status].join(' · '))
  }

  // A revocation stops new allocations, not the recording or billing of existing jobs.
  const jobId = action.type === 'receipt' ? action.receipt.environment.jobId : action.jobId ?? ticket.jobId
  if (ticket.jobId && ticket.jobId !== jobId) changed()
  // A scheduler job can contain multiple --also tickets. Each still binds to its own exact plan.
  if (jobId === 'local' && state.pools.find(pool => pool.site === site)?.mode !== 'owned') invalid()
  ticket.jobId = jobId
  if (action.type === 'receipt') {
    const summary = bindReceipt(ticket, action)
    return record(state, ticket, summary)
  }
  if (action.type === 'finish') {
    const { actualSeconds, exitCode, reference, status } = action
    if (status === 'finished' && (!ticket.receipt || exitCode !== 0)) invalid()
    if (status === 'failed' && (exitCode === undefined || exitCode === 0)) invalid()
    ticket.usage = { actualSeconds, exitCode, reference }
  }
  ticket.status = action.status
  return record(state, ticket, [site, method, jobId ?? ticket.plan.ticketId, ticket.status].join(' · '))
}
