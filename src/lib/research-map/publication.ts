import type { OpContext, OpRecord } from '@/lib/ops/types'
import type { RecordInput } from '@/lib/ops/service'
import { snapshotInputs } from '@/lib/ops/refs'
import { contentVersion } from '@/lib/ops/version'
import { parseV3Note, writeV3NoteFields } from '@/lib/v3-model/note'
import { addMocEntry } from '@/lib/moc/edit'
import { ResearchError } from './errors'
import { withOutboxLock } from './outbox'
import { researchItemId, researchProposalId } from './proposal-adapter'
import type { ResearchRepository } from './repository'
import type { ResearchPublication, ResearchPublicationStep, ResearchScope } from './types'

export interface PublicationDeps {
  repository: Pick<ResearchRepository, 'getPublication' | 'savePublication' | 'getRun' | 'getWorkspace'>
  currentScope(): Promise<ResearchScope>
  ready(scope: ResearchScope): boolean
  read(path: string, scope: ResearchScope): Promise<string | null>
  write(path: string, scope: ResearchScope, before: string | null, after: string): Promise<void>
  reserveNote(title: string, scope: ResearchScope): Promise<{ id: string; path: string }>
  withResearchEditorMutation<T>(scope: ResearchScope, targetPaths: readonly string[], operation: () => Promise<T>): Promise<T>
  markMutation(path: string): void
  listBatch(batchId: string): Promise<OpRecord[]>
  recordOps(inputs: readonly RecordInput[], ops: OpContext): Promise<OpRecord[]>
  recordId(input: { id: string; kind: 'N'; path: string }): Promise<unknown>
  linkSources(publication: ResearchPublication, step: ResearchPublicationStep, path: string): Promise<void>
  materializeDecision(publication: ResearchPublication, stepId: string): Promise<void>
  withMocChange<T>(operation: () => Promise<T>): Promise<T>
  /** extraNotes：筆記索引可能還沒收到的筆記，重建要指名帶上。 */
  rebuildMoc(extraNotes: string[]): Promise<void>
  mocPath(mocId: string): Promise<string | null>
  newStepId(): string
  submitStep(scope: ResearchScope, publicationId: string, stepId: string): Promise<void>
}

export type ResearchStepOutcome = { status: 'applied' | 'partial' | 'conflict' | 'interrupted'; path?: string; opIds: string[] }

async function saveStep(
  scope: ResearchScope, publication: ResearchPublication, changed: ResearchPublicationStep, deps: PublicationDeps,
): Promise<ResearchPublication> {
  const next = { ...publication, revision: publication.revision + 1, steps: publication.steps.map(step => step.id === changed.id ? changed : step) }
  await deps.repository.savePublication(scope, next, publication.revision)
  return next
}

function findStep(publication: ResearchPublication | null, stepId: string): ResearchPublicationStep {
  const step = publication?.steps.find(item => item.id === stepId)
  if (!step || !publication || publication.historical || step.tombstone || step.repairState || !step.review) throw new ResearchError('READONLY_HISTORY')
  return step
}

async function assertWritable(scope: ResearchScope, publication: ResearchPublication, deps: PublicationDeps): Promise<void> {
  if (!deps.ready(scope)) throw new ResearchError('WORKSPACE_FROZEN')
  if ((await deps.currentScope()).vaultIdentity !== scope.vaultIdentity || publication.scope.vaultIdentity !== scope.vaultIdentity) throw new ResearchError('SCOPE_MISMATCH')
  const run = await deps.repository.getRun(scope, publication.runId)
  const workspace = run && await deps.repository.getWorkspace(scope, run.input.workspaceId)
  if (!run || !workspace || workspace.conflict || (workspace.importOrigin && !workspace.importOrigin.verifiedAt)) throw new ResearchError('WORKSPACE_FROZEN')
}

/**
 * 收錄審核的是「插這一行」。寫入前 MOC 的其他地方變了（另一張收錄卡先接受、Scott 改了別章），
 * 就在目前的內容上重新插同一行，重新準備；章節不在了、已經收錄了回 null，照一般規則記衝突。
 */
function rebaseMembership(step: ResearchPublicationStep, current: string | null): ResearchPublicationStep | null {
  const hash = contentVersion(current)
  const { chapter, notePath } = step.review!
  if (current === null || hash === step.beforeHash || hash === step.afterHash || !chapter || !notePath) return null
  const edited = addMocEntry(current, { target: notePath.replace(/\.md$/i, ''), relation: chapter.relation, chapter: { id: chapter.chapterId } }, step.preparedPath)
  if (!edited.changed) return null
  return { ...step, reviewedBefore: step.reviewedBefore !== undefined ? step.reviewedBefore : step.before,
    reviewedAfter: step.reviewedAfter ?? step.after!, before: current, after: edited.content,
    beforeHash: hash, afterHash: contentVersion(edited.content) }
}

/** Journal is saved before the first file write; a retry uses the same N, path and bytes. */
export async function acceptResearchStep(
  scope: ResearchScope, publicationId: string, stepId: string, expectedRevision: number, ops: OpContext, deps: PublicationDeps,
  mode: 'user' | 'recovery' = 'user',
): Promise<ResearchStepOutcome> {
  return withOutboxLock(scope, async () => {
    let publication = await deps.repository.getPublication(scope, publicationId)
    if (!publication) throw new ResearchError('NOT_FOUND')
    await assertWritable(scope, publication, deps)
    let step = findStep(publication, stepId)
    if (step.review!.itemRevision !== expectedRevision) throw new ResearchError('STALE_REVISION')
    if (step.outboxState !== 'submitted' || !step.submitReceipt) throw new ResearchError('INVALID_VALUE')
    if (!ops.batchId || !ops.proposalId || ops.proposalId !== `collect:${step.collectItemId}:${step.proposalId}`) throw new ResearchError('INVALID_VALUE')
    if (step.status === 'applied') {
      // 已經寫好的步驟不改 journal；之後的編輯只回報衝突，也不重寫。卡片上次沒存到時這裡補鏡像。
      if (!step.preparedPath || contentVersion(await deps.read(step.preparedPath, scope)) !== step.afterHash) {
        return { status: 'conflict', path: step.preparedPath, opIds: step.opIds }
      }
      await deps.materializeDecision(publication, stepId)
      return { status: 'applied', path: step.preparedPath, opIds: step.opIds }
    }
    if (!['pending', 'applying', 'partial', 'interrupted'].includes(step.status)) throw new ResearchError('STALE_REVISION')
    const parents = step.dependsOn.map(id => publication!.steps.find(item => item.id === id))
    if (parents.some(parent => parent?.status !== 'applied')) throw new ResearchError('STALE_REVISION')
    if (step.type !== 'note.create' && step.type !== 'note.edit' && step.type !== 'moc.entry.add') throw new ResearchError('INVALID_VALUE')

    if (!step.preparedPath) {
      const reserved = step.type === 'note.create' ? await deps.reserveNote(step.review!.title, scope) : null
      const path = reserved?.path ?? (step.type === 'moc.entry.add' ? step.review!.mocPath : step.review!.notePath)
      if (!path || step.after === null) throw new ResearchError('INVALID_VALUE')
      // MOC 是領域頁，不是研究的產出：不加來源 frontmatter。
      const sourceIds = step.type === 'moc.entry.add' ? [] : publication.sourceIds
      const previousSources = sourceIds.length && step.before ? parseV3Note(step.before).fields.sources : []
      const after = reserved || sourceIds.length
        ? writeV3NoteFields(step.after, { ...(reserved ? { id: reserved.id } : {}),
          ...(sourceIds.length ? { sources: [...new Set([...previousSources, ...sourceIds])] } : {}) })
        : step.after
      step = { ...step, status: 'applying', preparedPath: path, reviewedAfter: step.after, ...(reserved ? { preparedNoteId: reserved.id } : {}),
        beforeHash: contentVersion(step.before), after, afterHash: contentVersion(after), batchId: ops.batchId }
      publication = await saveStep(scope, publication, step, deps)
    }
    if (mode === 'user' && step.type === 'moc.entry.add' && !step.opIds.length) {
      const rebased = rebaseMembership(step, await deps.read(step.preparedPath!, scope))
      if (rebased) {
        step = rebased
        publication = await saveStep(scope, publication, step, deps)
      }
    }
    if (!step.batchId) {
      step = { ...step, status: 'applying', batchId: ops.batchId }
      publication = await saveStep(scope, publication, step, deps)
    }
    const path = step.preparedPath!
    const before = step.before
    const after = step.after!
    const current = await deps.read(path, scope)
    if (contentVersion(current) !== step.afterHash) {
      if (contentVersion(current) !== step.beforeHash) {
        await saveStep(scope, publication, { ...step, status: 'conflict' }, deps)
        return { status: 'conflict', path, opIds: step.opIds }
      }
      if (mode === 'recovery') {
        await saveStep(scope, publication, { ...step, status: 'interrupted' }, deps)
        return { status: 'interrupted', path, opIds: step.opIds }
      }
      let enteredMutation = false
      const write = () => deps.withResearchEditorMutation(scope, [path], async () => {
          await assertWritable(scope, publication!, deps)
          enteredMutation = true
          try {
            await deps.write(path, scope, before, after)
          } catch (error) {
            // The filesystem write can finish before a UI refresh fails.
            if (contentVersion(await deps.read(path, scope)) === step.afterHash) deps.markMutation(path)
            throw error
          }
          deps.markMutation(path)
      })
      try {
        if (step.type === 'moc.entry.add') await deps.withMocChange(write)
        else await write()
      } catch (error) {
        if (!enteredMutation) throw error
        // A checked writer may have changed the file before reporting an error.
        if (contentVersion(await deps.read(path, scope)) !== step.afterHash) throw error
      }
    }
    try {
      if (!step.opIds.length) {
        const existing = (await deps.listBatch(step.batchId!)).filter(record => record.proposalId === ops.proposalId)
        const review = step.review!
        const inputs: RecordInput[] = step.type === 'moc.entry.add'
          ? [{ spec: {
              kind: 'moc.entry.add', noteId: review.noteId, noteTitle: review.title, notePath: review.notePath!,
              mocId: review.chapter!.mocId, mocName: review.chapter!.mocTitle, mocPath: path,
              chapterId: review.chapter!.chapterId, relation: review.chapter!.relation,
            }, after: { [path]: after } }]
          : snapshotInputs([{ path, before, after }])
        const records = existing.length ? existing : await deps.recordOps(inputs, { ...ops, batchId: step.batchId })
        if (records.length !== 1) throw new Error('RESEARCH_OP_MISSING')
        step = { ...step, opIds: records.map(record => record.id) }
        publication = await saveStep(scope, publication, step, deps)
      }
      if (step.preparedNoteId && !step.indexed) {
        await deps.recordId({ id: step.preparedNoteId, kind: 'N', path })
        step = { ...step, indexed: true }
        publication = await saveStep(scope, publication, step, deps)
      }
      if (!step.sourcesLinked && step.type !== 'moc.entry.add') {
        await deps.linkSources(publication, step, path)
        step = { ...step, sourcesLinked: true }
        publication = await saveStep(scope, publication, step, deps)
      }
      if (step.type === 'moc.entry.add' && !step.sourcesLinked) {
        step = { ...step, sourcesLinked: true }
        publication = await saveStep(scope, publication, step, deps)
      }
      publication = await saveStep(scope, publication, { ...step, status: 'applied', metadataPending: false,
        ...(step.type !== 'moc.entry.add' && step.review?.chapter ? { membershipPending: true } : {}) }, deps)
    } catch (error) {
      await saveStep(scope, publication, { ...step, status: 'partial', metadataPending: true }, deps).catch(() => undefined)
      throw error
    }
    // 到這裡寫入與紀錄都完成了：之後的失敗不能把步驟改回 partial。重建可重跑（索引變動時也會跑）；
    // 卡片鏡像失敗就往外丟，重按或下次啟動對帳會補上。
    if (step.type === 'moc.entry.add') {
      await deps.rebuildMoc(step.review!.notePath ? [step.review!.notePath] : []).catch(error => console.warn('[research-map] MOC rebuild after publication failed:', error))
    }
    await deps.materializeDecision(publication, stepId)
    return { status: 'applied', path, opIds: step.opIds }
  })
}

/**
 * 工作台那一次接受：寫一個步驟；寫好的是筆記步驟時，再送出另一張收錄提案。收錄提案出不來只記下來——
 * 筆記已經寫好（未歸屬），journal 的 membershipPending 留著，下次啟動對帳補送。
 */
export async function publishResearchStep(
  scope: ResearchScope, publicationId: string, stepId: string, expectedRevision: number, ops: OpContext, deps: PublicationDeps,
): Promise<ResearchStepOutcome> {
  const outcome = await acceptResearchStep(scope, publicationId, stepId, expectedRevision, ops, deps)
  if (outcome.status === 'applied') {
    await ensureMocMembershipProposal(scope, publicationId, stepId, deps)
      .catch(error => console.warn('[research-map] MOC proposal still needs repair:', error))
  }
  return outcome
}

/** After the note is reconciled, make a separate reviewable MOC step. The note stays applied if this fails. */
export async function ensureMocMembershipProposal(
  scope: ResearchScope, publicationId: string, noteStepId: string, deps: PublicationDeps,
): Promise<string | null> {
  const stepId = await withOutboxLock(scope, async () => {
    const publication = await deps.repository.getPublication(scope, publicationId)
    if (!publication) throw new ResearchError('NOT_FOUND')
    await assertWritable(scope, publication, deps)
    const note = findStep(publication, noteStepId)
    // 收錄步驟沿用筆記步驟的審核內容（含章節）：不能再從它生出下一張收錄提案。
    if (note.type === 'moc.entry.add' || note.status !== 'applied' || !note.preparedPath || !note.review?.chapter
      || (!note.preparedNoteId && note.type === 'note.create')) return null
    const existing = publication.steps.find(step => step.type === 'moc.entry.add' && step.dependsOn.includes(noteStepId))
    if (existing) return existing.status === 'pending' && existing.outboxState === 'pending' ? existing.id : null
    const chapter = note.review.chapter
    const path = await deps.mocPath(chapter.mocId)
    if (!path) throw new ResearchError('NOT_FOUND')
    const before = await deps.read(path, scope)
    if (before === null) throw new ResearchError('NOT_FOUND')
    const edited = addMocEntry(before, { target: note.preparedPath.replace(/\.md$/i, ''), relation: chapter.relation, chapter: { id: chapter.chapterId } }, path)
    if (!edited.changed) throw new Error(`RESEARCH_MOC_${edited.reason ?? 'UNCHANGED'}`)
    const id = deps.newStepId()
    const itemId = researchItemId(publication.id, id, 0)
    const next: ResearchPublicationStep = {
      id, type: 'moc.entry.add', targetRef: `c:${chapter.chapterId}`, status: 'pending',
      before, after: edited.content, beforeHash: contentVersion(before), afterHash: contentVersion(edited.content),
      opIds: [], dependsOn: [noteStepId], outboxState: 'pending', collectItemId: itemId, proposalId: researchProposalId(itemId),
      preparedPath: path, review: { ...note.review, itemRevision: 0, title: note.review.title,
        body: chapter.relation || `收錄「${note.review.title}」`, noteId: note.preparedNoteId ?? note.review.noteId,
        notePath: note.preparedPath, mocPath: path },
    }
    await deps.repository.savePublication(scope, { ...publication, revision: publication.revision + 1,
      steps: [...publication.steps.map(step => step.id === noteStepId ? { ...step, membershipPending: false } : step), next] }, publication.revision)
    return id
  })
  if (stepId) await deps.submitStep(scope, publicationId, stepId)
  return stepId
}
