import { contentVersion } from '@/lib/ops/version'
import type { OpRecord, UndoResult } from '@/lib/ops/types'
import { ResearchError } from './errors'
import { researchStepRefOfOp } from './op-ref'
import { ResearchUndoRefused } from './publication-errors'
import { withOutboxLock } from './outbox'
import { researchItemId, researchProposalId } from './proposal-adapter'
import type { ResearchRepository } from './repository'
import type { ResearchDecisionAction, ResearchPublication, ResearchPublicationStep, ResearchScope, ResearchStepRef, ResearchStepStatus } from './types'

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
  withMocChange<T>(operation: () => Promise<T>): Promise<T>
  /** extraNotes：筆記索引可能還沒收到的筆記，重建要指名帶上。 */
  rebuildMoc(extraNotes: string[]): Promise<void>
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

/** 這一步的內容是不是已經在檔案裡了（寫了就不能當作沒發生）。 */
async function wroteFile(scope: ResearchScope, step: ResearchPublicationStep, deps: DecisionDeps): Promise<boolean> {
  return Boolean(step.preparedPath) && contentVersion(await deps.read(step.preparedPath!, scope)) === step.afterHash
}

/** 接受過但停住的卡：確認沒有寫進檔案時可以放棄，不然會永遠卡在工作台上。 */
const STUCK: ReadonlySet<ResearchStepStatus> = new Set(['applying', 'interrupted', 'conflict'])
/** 收錄步驟在這些狀態時可能已經寫進 MOC：要先處理它，才能復原筆記。 */
const BLOCKS_PARENT_UNDO: ReadonlySet<ResearchStepStatus> = new Set(['applying', 'partial', 'applied'])
/** 筆記復原後，這些還沒寫入的收錄步驟一起撤回。 */
const WITHDRAWN_WITH_PARENT: ReadonlySet<ResearchStepStatus> = new Set(['pending', 'interrupted', 'conflict'])

/**
 * 把一個步驟記成已復原的下一版 journal：依賴它、還沒寫入的收錄一起撤回。
 * 正常復原與啟動對帳補記共用；撤回的卡由呼叫端或 outbox 對帳拿掉。
 */
export function undonePublication(publication: ResearchPublication, stepId: string): { next: ResearchPublication; withdrawn: string[] } {
  const withdrawn = publication.steps
    .filter(item => item.dependsOn.includes(stepId) && !item.tombstone && WITHDRAWN_WITH_PARENT.has(item.status)).map(item => item.id)
  const next: ResearchPublication = { ...publication, revision: publication.revision + 1, steps: publication.steps.map(item =>
    item.id === stepId ? { ...item, status: 'undone', membershipPending: false }
      : withdrawn.includes(item.id) ? { ...item, status: 'superseded', outboxState: 'withdrawn' } : item) }
  return { next, withdrawn }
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
      const droppable = step.status === 'pending' || (STUCK.has(step.status) && !await wroteFile(scope, step, deps))
      if (!droppable || step.outboxState !== 'submitted') throw new ResearchError('STALE_REVISION')
      const next = await save(scope, current, { ...step, status: 'rejected' }, deps)
      await deps.materializeDecision(next, step.id)
      return { status: 'rejected' as const, stepId: step.id }
    }
    if (action === 'restore') {
      if (step.status !== 'rejected') throw new ResearchError('STALE_REVISION')
      const revision = step.review!.itemRevision + 1
      const itemId = researchItemId(current.id, step.id, revision)
      // 回到審核時的內容：停住的步驟放棄前可能已經準備過（加了 N、來源）。
      const before = step.reviewedBefore !== undefined ? step.reviewedBefore : step.before
      const after = step.reviewedAfter ?? step.after
      await save(scope, current, { ...step, status: 'pending', outboxState: 'pending', submitReceipt: undefined,
        collectItemId: itemId, proposalId: researchProposalId(itemId), review: { ...step.review!, itemRevision: revision },
        before, after, beforeHash: contentVersion(before), afterHash: contentVersion(after),
        preparedNoteId: undefined, preparedPath: undefined, reviewedBefore: undefined, reviewedAfter: undefined, batchId: undefined,
        opIds: [], indexed: undefined, sourcesLinked: undefined, metadataPending: undefined, membershipPending: undefined }, deps)
      return { status: 'pending' as const, stepId: step.id }
    }
    if (step.status === 'removed') return { status: 'removed' as const, stepId: step.id }
    // 寫到一半的步驟移除後就沒有紀錄可以補完或復原。
    if (step.status === 'partial' || (STUCK.has(step.status) && await wroteFile(scope, step, deps))) throw new ResearchError('STALE_REVISION')
    const next = await save(scope, current, { ...step, status: 'removed', outboxState: 'withdrawn',
      tombstone: { removedAt: deps.now() } }, deps)
    await deps.materializeRemoval(next, step.id)
    return { status: 'removed' as const, stepId: step.id }
  })
  if (outcome.status === 'pending') await deps.submitStep(scope, ref.publicationId, ref.stepId)
  return outcome
}

/** dependent：這則筆記的收錄還在，要先復原收錄。 */
export type ResearchUndoOutcome = { status: 'undone' | 'conflict' | 'expired' | 'not-found' | 'dependent'; path?: string }

/** Undo only this step's persisted ops; a later edit is presented as conflict and never overwritten. */
export async function undoResearchStep(scope: ResearchScope, ref: ResearchStepRef, deps: DecisionDeps): Promise<ResearchUndoOutcome> {
  return withOutboxLock(scope, async () => {
    await assertScope(scope, deps)
    const current = await deps.repository.getPublication(scope, ref.publicationId)
    if (!current || current.scope.vaultIdentity !== scope.vaultIdentity) throw new ResearchError('SCOPE_MISMATCH')
    const step = find(current, ref)
    if (step.status === 'undone') return { status: 'undone', path: step.preparedPath }
    if (step.status !== 'applied' || !step.preparedPath || !step.batchId || !step.opIds.length) throw new ResearchError('STALE_REVISION')
    const dependents = current.steps.filter(item => item.dependsOn.includes(step.id) && !item.tombstone)
    if (dependents.some(item => BLOCKS_PARENT_UNDO.has(item.status))) return { status: 'dependent', path: step.preparedPath }
    const records = await deps.listBatch(step.batchId)
    if (records.length !== step.opIds.length || records.some(record => !step.opIds.includes(record.id))) return { status: 'conflict', path: step.preparedPath }
    const revert = () => deps.withResearchEditorMutation(scope, [step.preparedPath!], async () => {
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
    const result = step.type === 'moc.entry.add' ? await deps.withMocChange(revert) : await revert()
    if (result.status !== 'undone') return { status: result.status === 'expired' ? 'expired' : result.status === 'conflict' ? 'conflict' : 'not-found', path: step.preparedPath }
    const before = await deps.read(step.preparedPath, scope)
    if (contentVersion(before) !== step.beforeHash) return { status: 'conflict', path: step.preparedPath }
    const { next, withdrawn } = undonePublication(current, step.id)
    await deps.repository.savePublication(scope, next, current.revision)
    if (step.type === 'moc.entry.add') {
      await deps.rebuildMoc(step.review!.notePath ? [step.review!.notePath] : []).catch(error => console.warn('[research-map] MOC rebuild after undo failed:', error))
    }
    await deps.materializeDecision(next, step.id)
    for (const id of withdrawn) await deps.materializeRemoval(next, id)
    return { status: 'undone', path: step.preparedPath }
  })
}

/** 活動紀錄的復原：從 op 找回步驟，走同一條研究復原。沒有「仍要復原」：有後續編輯就不覆蓋，丟出原因。 */
export async function undoResearchOps(records: readonly OpRecord[], deps: DecisionDeps): Promise<UndoResult> {
  const ref = records.length ? researchStepRefOfOp(records[0]) : null
  if (!ref) return { status: 'not-found' }
  const scope = await deps.currentScope()
  // V3 同步會把 ops 帶到另一台，研究 journal 不跟著走：這台沒有紀錄就說找不到（不是換了筆記庫），也不能改走一般復原。
  if (!await deps.repository.getPublication(scope, ref.publicationId)) throw new ResearchUndoRefused('not-found')
  const outcome = await undoResearchStep(scope, ref, deps)
  if (outcome.status === 'expired' || outcome.status === 'not-found') return { status: outcome.status }
  if (outcome.status !== 'undone') throw new ResearchUndoRefused(outcome.status)
  return { status: 'undone', ops: records.map(record => ({ ...record, undoneAt: record.undoneAt ?? deps.now() })) }
}
