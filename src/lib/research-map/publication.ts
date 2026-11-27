import type { OpContext, OpRecord } from '@/lib/ops/types'
import type { RecordInput } from '@/lib/ops/service'
import { snapshotInputs } from '@/lib/ops/refs'
import { contentVersion } from '@/lib/ops/version'
import { writeV3NoteFields } from '@/lib/v3-model/note'
import { ResearchError } from './errors'
import { withOutboxLock } from './outbox'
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
}

export type ResearchStepOutcome = { status: 'applied' | 'partial' | 'conflict'; path?: string; opIds: string[] }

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

/** Journal is saved before the first file write; a retry uses the same N, path and bytes. */
export async function acceptResearchStep(
  scope: ResearchScope, publicationId: string, stepId: string, expectedRevision: number, ops: OpContext, deps: PublicationDeps,
): Promise<ResearchStepOutcome> {
  return withOutboxLock(scope, async () => {
    let publication = await deps.repository.getPublication(scope, publicationId)
    if (!publication) throw new ResearchError('NOT_FOUND')
    await assertWritable(scope, publication, deps)
    let step = findStep(publication, stepId)
    if (step.review!.itemRevision !== expectedRevision) throw new ResearchError('STALE_REVISION')
    if (step.outboxState !== 'submitted' || !step.submitReceipt) throw new ResearchError('INVALID_VALUE')
    if (!ops.batchId || !ops.proposalId || ops.proposalId !== `collect:${step.collectItemId}:${step.proposalId}`) throw new ResearchError('INVALID_VALUE')
    if (step.status === 'applied') return { status: 'applied', path: step.preparedPath, opIds: step.opIds }
    if (!['pending', 'applying', 'partial', 'interrupted'].includes(step.status)) throw new ResearchError('STALE_REVISION')
    if (step.type !== 'note.create' && step.type !== 'note.edit') throw new ResearchError('INVALID_VALUE')

    if (!step.preparedPath) {
      const reserved = step.type === 'note.create' ? await deps.reserveNote(step.review!.title, scope) : null
      const path = reserved?.path ?? step.review!.notePath
      if (!path || step.after === null) throw new ResearchError('INVALID_VALUE')
      const after = reserved ? writeV3NoteFields(step.after, { id: reserved.id, sources: publication.sourceIds }) : step.after
      step = { ...step, status: 'applying', preparedPath: path, reviewedAfter: step.after, ...(reserved ? { preparedNoteId: reserved.id } : {}),
        beforeHash: contentVersion(step.before), after, afterHash: contentVersion(after), batchId: ops.batchId }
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
      try {
        await deps.withResearchEditorMutation(scope, [path], async () => {
          await assertWritable(scope, publication!, deps)
          await deps.write(path, scope, before, after)
          deps.markMutation(path)
        })
      } catch (error) {
        // A checked writer may have changed the file before reporting an error. Recovery compares hashes.
        if (contentVersion(await deps.read(path, scope)) !== step.afterHash) throw error
      }
    }
    try {
      if (!step.opIds.length) {
        const existing = (await deps.listBatch(step.batchId!)).filter(record => record.proposalId === ops.proposalId)
        const records = existing.length ? existing : await deps.recordOps(snapshotInputs([{ path, before, after }]), { ...ops, batchId: step.batchId })
        if (records.length !== 1) throw new Error('RESEARCH_OP_MISSING')
        step = { ...step, opIds: records.map(record => record.id) }
        publication = await saveStep(scope, publication, step, deps)
      }
      if (step.preparedNoteId && !step.indexed) {
        await deps.recordId({ id: step.preparedNoteId, kind: 'N', path })
        step = { ...step, indexed: true }
        publication = await saveStep(scope, publication, step, deps)
      }
      if (!step.sourcesLinked) {
        await deps.linkSources(publication, step, path)
        step = { ...step, sourcesLinked: true }
        publication = await saveStep(scope, publication, step, deps)
      }
      publication = await saveStep(scope, publication, { ...step, status: 'applied', metadataPending: false }, deps)
      await deps.materializeDecision(publication, stepId)
      return { status: 'applied', path, opIds: step.opIds }
    } catch (error) {
      await saveStep(scope, publication, { ...step, status: 'partial', metadataPending: true }, deps).catch(() => undefined)
      throw error
    }
  })
}
