import { contentVersion } from '@/lib/ops/version'
import type { OpRecord, UndoResult } from '@/lib/ops/types'
import { ResearchError } from './errors'
import { withOutboxLock } from './outbox'
import { researchItemId, researchProposalId } from './proposal-adapter'
import type { ResearchRepository } from './repository'
import type { ResearchDecisionAction, ResearchPublication, ResearchPublicationStep, ResearchScope, ResearchStepRef } from './types'

export interface DecisionDeps {
  repository: Pick<ResearchRepository, 'getPublication' | 'savePublication'>
  currentScope(): Promise<ResearchScope>
  ready(scope: ResearchScope): boolean
  materializeDecision(publication: ResearchPublication, stepId: string): Promise<void>
  materializeRemoval(publication: ResearchPublication, stepId: string): Promise<void>
  submitStep(scope: ResearchScope, publicationId: string, stepId: string): Promise<void>
  withResearchEditorMutation<T>(scope: ResearchScope, targetPaths: readonly string[], operation: () => Promise<T>): Promise<T>
  read(path: string, scope: ResearchScope): Promise<string | null>
  listBatch(batchId: string): Promise<OpRecord[]>
  undoBatch(batchId: string): Promise<UndoResult>
  markMutation(path: string): void
  rebuildMoc(): Promise<void>
  now(): number
}

function find(publication: ResearchPublication | null, ref: ResearchStepRef): ResearchPublicationStep {
  const step = publication?.steps.find(item => item.id === ref.stepId)
  if (!publication || !step || publication.historical || step.repairState || step.tombstone || !step.review) throw new ResearchError('READONLY_HISTORY')
  if (step.review.itemRevision !== ref.expectedRevision) throw new ResearchError('STALE_REVISION')
  return step
}

async function assertScope(scope: ResearchScope, deps: DecisionDeps): Promise<void> {
  if (!deps.ready(scope) || (await deps.currentScope()).vaultIdentity !== scope.vaultIdentity) throw new ResearchError('SCOPE_MISMATCH')
}

async function save(scope: ResearchScope, current: ResearchPublication, step: ResearchPublicationStep, deps: DecisionDeps): Promise<ResearchPublication> {
  const next = { ...current, revision: current.revision + 1, steps: current.steps.map(item => item.id === step.id ? step : item) }
  await deps.repository.savePublication(scope, next, current.revision)
  return next
}

export type ResearchDecisionOutcome = { status: 'rejected' | 'pending' | 'removed'; stepId: string }

/** Journal transition precedes every collect view update. */
export async function actOnResearchStep(
  scope: ResearchScope, ref: ResearchStepRef, action: ResearchDecisionAction, deps: DecisionDeps,
): Promise<ResearchDecisionOutcome> {
  const outcome = await withOutboxLock(scope, async () => {
    await assertScope(scope, deps)
    const current = await deps.repository.getPublication(scope, ref.publicationId)
    if (!current || current.scope.vaultIdentity !== scope.vaultIdentity) throw new ResearchError('SCOPE_MISMATCH')
    const step = find(current, ref)
    if (action === 'reject') {
      if (step.status !== 'pending' || step.outboxState !== 'submitted') throw new ResearchError('STALE_REVISION')
      const next = await save(scope, current, { ...step, status: 'rejected' }, deps)
      await deps.materializeDecision(next, step.id)
      return { status: 'rejected' as const, stepId: step.id }
    }
    if (action === 'restore') {
      if (step.status !== 'rejected') throw new ResearchError('STALE_REVISION')
      const revision = step.review!.itemRevision + 1
      const itemId = researchItemId(current.id, step.id, revision)
      await save(scope, current, { ...step, status: 'pending', outboxState: 'pending', submitReceipt: undefined,
        collectItemId: itemId, proposalId: researchProposalId(itemId), review: { ...step.review!, itemRevision: revision },
        preparedNoteId: undefined, preparedPath: undefined, reviewedAfter: undefined, batchId: undefined,
        opIds: [], indexed: undefined, sourcesLinked: undefined, metadataPending: undefined }, deps)
      return { status: 'pending' as const, stepId: step.id }
    }
    if (step.status === 'removed') return { status: 'removed' as const, stepId: step.id }
    const next = await save(scope, current, { ...step, status: 'removed', outboxState: 'withdrawn',
      tombstone: { removedAt: deps.now() } }, deps)
    await deps.materializeRemoval(next, step.id)
    return { status: 'removed' as const, stepId: step.id }
  })
  if (outcome.status === 'pending') await deps.submitStep(scope, ref.publicationId, ref.stepId)
  return outcome
}

export type ResearchUndoOutcome = { status: 'undone' | 'conflict' | 'expired' | 'not-found'; path?: string }

/** Undo only this step's persisted ops; a later edit is presented as conflict and never overwritten. */
export async function undoResearchStep(scope: ResearchScope, ref: ResearchStepRef, deps: DecisionDeps): Promise<ResearchUndoOutcome> {
  return withOutboxLock(scope, async () => {
    await assertScope(scope, deps)
    const current = await deps.repository.getPublication(scope, ref.publicationId)
    if (!current || current.scope.vaultIdentity !== scope.vaultIdentity) throw new ResearchError('SCOPE_MISMATCH')
    const step = find(current, ref)
    if (step.status === 'undone') return { status: 'undone', path: step.preparedPath }
    if (step.status !== 'applied' || !step.preparedPath || !step.batchId || !step.opIds.length) throw new ResearchError('STALE_REVISION')
    const records = await deps.listBatch(step.batchId)
    if (records.length !== step.opIds.length || records.some(record => !step.opIds.includes(record.id))) return { status: 'conflict', path: step.preparedPath }
    const result = await deps.withResearchEditorMutation(scope, [step.preparedPath], async () => {
      if (contentVersion(await deps.read(step.preparedPath!, scope)) !== step.afterHash) {
        return { status: 'conflict' as const, ops: [], files: [] }
      }
      try {
        return await deps.undoBatch(step.batchId!)
      } finally {
        // The inverse may finish its file write before marking the ops undone.
        if (contentVersion(await deps.read(step.preparedPath!, scope)) === step.beforeHash) deps.markMutation(step.preparedPath!)
      }
    })
    if (result.status !== 'undone') return { status: result.status === 'expired' ? 'expired' : result.status === 'conflict' ? 'conflict' : 'not-found', path: step.preparedPath }
    const before = await deps.read(step.preparedPath, scope)
    if (contentVersion(before) !== step.beforeHash) return { status: 'conflict', path: step.preparedPath }
    const next = await save(scope, current, { ...step, status: 'undone' }, deps)
    await deps.materializeDecision(next, step.id)
    if (step.type === 'moc.entry.add') await deps.rebuildMoc()
    return { status: 'undone', path: step.preparedPath }
  })
}
