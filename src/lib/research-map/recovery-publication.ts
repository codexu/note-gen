import { contentVersion } from '@/lib/ops/version'
import type { OpContext } from '@/lib/ops/types'
import { acceptResearchStep, ensureMocMembershipProposal, type PublicationDeps } from './publication'
import type { ResearchRepository } from './repository'
import type { ResearchScope } from './types'

export interface PublicationRecoveryDeps extends PublicationDeps {
  repository: PublicationDeps['repository'] & Pick<ResearchRepository, 'listExistingPublications'>
}

export interface PublicationRecoveryOutcome { applied: string[]; interrupted: string[]; conflicts: string[]; undone: string[] }

/** Read-only hash triage. Only an already-written afterHash may enter metadata backfill. */
export async function reconcileResearchScope(scope: ResearchScope, deps: PublicationRecoveryDeps): Promise<PublicationRecoveryOutcome> {
  const outcome: PublicationRecoveryOutcome = { applied: [], interrupted: [], conflicts: [], undone: [] }
  const publications = await deps.repository.listExistingPublications(scope)
  for (const listed of publications) {
    if (listed.historical) continue
    for (const listedStep of listed.steps) {
      const publication = await deps.repository.getPublication(scope, listed.id)
      const step = publication?.steps.find(item => item.id === listedStep.id)
      if (!publication || !step || step.tombstone || step.repairState || !step.preparedPath || !step.review) continue
      const key = `${publication.id}:${step.id}`
      const current = await deps.read(step.preparedPath, scope)
      const hash = contentVersion(current)
      const markConflict = async () => {
        const next = { ...publication, revision: publication.revision + 1,
          steps: publication.steps.map(item => item.id === step.id ? { ...item, status: 'conflict' as const } : item) }
        await deps.repository.savePublication(scope, next, publication.revision)
        outcome.conflicts.push(key)
      }
      if (hash === step.beforeHash && step.batchId) {
        const records = (await deps.listBatch(step.batchId)).filter(record => record.proposalId === `collect:${step.collectItemId}:${step.proposalId}`)
        if (records.length && records.every(record => record.undoneAt !== null)) {
          const next = { ...publication, revision: publication.revision + 1,
            steps: publication.steps.map(item => item.id === step.id ? { ...item, status: 'undone' as const } : item) }
          await deps.repository.savePublication(scope, next, publication.revision)
          await deps.materializeDecision(next, step.id)
          outcome.undone.push(key)
          continue
        }
        if (records.length) { await markConflict(); continue }
      }
      if (step.status === 'applied') {
        if (hash !== step.afterHash) await markConflict()
        continue
      }
      if (!['applying', 'partial', 'interrupted'].includes(step.status)) continue
      if (!step.batchId || !step.proposalId || !step.collectItemId) {
        outcome.conflicts.push(key)
        continue
      }
      const ops: OpContext = { actor: 'commander', actorId: publication.authorAgentId,
        proposalId: `collect:${step.collectItemId}:${step.proposalId}`, batchId: step.batchId }
      const result = await acceptResearchStep(scope, publication.id, step.id, step.review.itemRevision, ops, deps, 'recovery')
      if (result.status === 'applied') outcome.applied.push(key)
      else if (result.status === 'interrupted') outcome.interrupted.push(key)
      else outcome.conflicts.push(key)
    }
    const current = await deps.repository.getPublication(scope, listed.id)
    for (const note of current?.steps ?? []) {
      if (note.status === 'applied' && note.membershipPending) {
        try { await ensureMocMembershipProposal(scope, listed.id, note.id, deps) }
        catch (error) { console.warn('[research-map] MOC proposal still needs repair:', error) }
      }
    }
  }
  return outcome
}
