import { contentVersion } from '@/lib/ops/version'
import type { OpContext } from '@/lib/ops/types'
import { undonePublication } from './decision-state'
import { ResearchError } from './errors'
import { acceptResearchStep, ensureMocMembershipProposal, type PublicationDeps } from './publication'
import type { ResearchRepository } from './repository'
import type { ResearchPublication, ResearchPublicationStep, ResearchScope, ResearchStepStatus } from './types'

export interface PublicationRecoveryDeps extends PublicationDeps {
  repository: PublicationDeps['repository'] & Pick<ResearchRepository, 'listExistingPublications'>
}

export interface PublicationRecoveryOutcome { applied: string[]; interrupted: string[]; conflicts: string[]; undone: string[]; failed: string[] }

/** 可能停在寫入中途的狀態。其他狀態（待決定、已拒絕、已復原、衝突…）啟動時不動。 */
const UNFINISHED: ReadonlySet<ResearchStepStatus> = new Set(['applying', 'partial', 'interrupted'])

async function reconcileStep(
  scope: ResearchScope, publication: ResearchPublication, step: ResearchPublicationStep, deps: PublicationRecoveryDeps,
  outcome: PublicationRecoveryOutcome,
): Promise<void> {
  const key = `${publication.id}:${step.id}`
  const markConflict = async () => {
    await deps.repository.savePublication(scope, { ...publication, revision: publication.revision + 1,
      steps: publication.steps.map(item => item.id === step.id ? { ...item, status: 'conflict' } : item) }, publication.revision)
    outcome.conflicts.push(key)
  }
  const hash = contentVersion(await deps.read(step.preparedPath!, scope))
  const records = step.batchId
    ? (await deps.listBatch(step.batchId)).filter(record => record.proposalId === `collect:${step.collectItemId}:${step.proposalId}`)
    : []
  // 復原做完、journal 沒存到：ops 已標復原而且檔案回到原版本才記成 undone；兩邊對不起來交給人，不自動重做。
  if (records.length && records.every(record => record.undoneAt !== null)) {
    if (hash !== step.beforeHash) return markConflict()
    // 撤回的收錄卡由接著跑的 outbox 對帳拿掉。
    const { next } = undonePublication(publication, step.id)
    await deps.repository.savePublication(scope, next, publication.revision)
    await deps.materializeDecision(next, step.id)
    outcome.undone.push(key)
    return
  }
  // ops 說寫過、沒復原，檔案卻回到原版本。
  if (records.length && hash === step.beforeHash) return markConflict()
  // 已套用的步驟事後被編輯（包含 MOC 重建改寫筆記的 domains）是正常使用，不改 journal。
  if (step.status === 'applied') return
  if (!step.batchId || !step.proposalId || !step.collectItemId) return markConflict()
  const ops: OpContext = { actor: 'commander', actorId: publication.authorAgentId,
    proposalId: `collect:${step.collectItemId}:${step.proposalId}`, batchId: step.batchId }
  const result = await acceptResearchStep(scope, publication.id, step.id, step.review!.itemRevision, ops, deps, 'recovery')
  if (result.status === 'applied') outcome.applied.push(key)
  else if (result.status === 'interrupted') outcome.interrupted.push(key)
  else outcome.conflicts.push(key)
}

/** Read-only hash triage. Only an already-written afterHash may enter metadata backfill. */
export async function reconcileResearchScope(scope: ResearchScope, deps: PublicationRecoveryDeps): Promise<PublicationRecoveryOutcome> {
  const outcome: PublicationRecoveryOutcome = { applied: [], interrupted: [], conflicts: [], undone: [], failed: [] }
  const assertCurrent = async () => {
    if ((await deps.currentScope()).vaultIdentity !== scope.vaultIdentity) throw new ResearchError('SCOPE_MISMATCH')
  }
  await assertCurrent()
  const publications = await deps.repository.listExistingPublications(scope)
  for (const listed of publications) {
    if (listed.historical) continue
    for (const { id: stepId } of listed.steps) {
      try {
        const publication = await deps.repository.getPublication(scope, listed.id)
        const step = publication?.steps.find(item => item.id === stepId)
        if (!publication || !step || step.tombstone || step.repairState || !step.preparedPath || !step.review) continue
        if (step.status !== 'applied' && !UNFINISHED.has(step.status)) continue
        await reconcileStep(scope, publication, step, deps, outcome)
      } catch (error) {
        // 一個步驟讀不到或存不進去，不能讓整庫的研究卡都出不來；換庫才整次停下。
        await assertCurrent()
        console.warn('[research-map] publication step still needs reconciliation:', error)
        outcome.failed.push(`${listed.id}:${stepId}`)
      }
    }
    const current = await deps.repository.getPublication(scope, listed.id)
    for (const note of current?.steps ?? []) {
      if (note.status === 'applied' && note.membershipPending) {
        try { await ensureMocMembershipProposal(scope, listed.id, note.id, deps) }
        catch (error) {
          await assertCurrent()
          console.warn('[research-map] MOC proposal still needs repair:', error)
        }
      }
    }
  }
  return outcome
}
