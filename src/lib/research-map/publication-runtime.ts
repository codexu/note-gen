import type { OpContext, OpRecord, UndoResult } from '@/lib/ops/types'
import { capturePath, noteFileName } from '@/lib/home/capture'
import { noteExists, removeNote, writeNote } from '@/lib/daily/note-io'
import { newId } from '@/lib/v3-model/identity'
import { currentWorkspaceIdentity, readOrganizeNote } from '@/lib/organize/vault-io'
import { opsService } from '@/lib/ops/runtime'
import { opsStore } from '@/db/ops'
import { createOpsService } from '@/lib/ops/service'
import { createAppFs, undoneActivityEntry } from '@/lib/ops/runtime'
import { recordId, idExists } from '@/db/id-index'
import { linkAcceptedOutputs } from '@/lib/commander/consolidate'
import { serializeMocChange, runMocRebuild } from '@/lib/moc/runtime'
import { runMocReconcile } from '@/lib/moc/reconcile-runtime'
import useMocStore from '@/stores/moc'
import useDailySettingsStore from '@/stores/daily-settings'
import { materializeResearchCollectStep, materializeResearchDecision } from '@/stores/collect'
import { withResearchEditorMutation, markResearchEditorMutation } from './editor-safety'
import { publishResearchStep } from './publication'
import { ResearchPublishRefused, ResearchUndoRefused, ResearchUndoUnavailable } from './publication-errors'
import type { PublicationRecoveryDeps } from './recovery-publication'
import { actOnResearchStep, undoResearchOps, undoResearchStep, type DecisionDeps } from './decision-state'
import { researchProposalDeps } from './proposal-runtime'
import { submitResearchCollectStep, withOutboxLock } from './outbox'
import { isResearchMapAvailableNow } from './availability'
import { currentResearchSettingsKey, researchProjectionContext, useResearchMapStore } from '@/stores/research-map'
import type { ResearchProposalRef } from './types'

export function appPublicationDeps(duringRecovery = false): PublicationRecoveryDeps {
  const research = researchProposalDeps()
  return {
    repository: research.repository,
    currentScope: research.currentScope,
    ready: scope => {
      const state = useResearchMapStore.getState()
      const context = researchProjectionContext(state.scopeSnapshot, state.reconciledEpoch, currentResearchSettingsKey())
      return isResearchMapAvailableNow() && Boolean((duringRecovery || context.reconciliationReady) && context.currentResearchScope?.vaultIdentity === scope.vaultIdentity)
    },
    read: (path, scope) => readOrganizeNote(path, scope.vaultIdentity),
    write: async (path, scope, before, after) => {
      if (await readOrganizeNote(path, scope.vaultIdentity) !== before) throw new Error('RESEARCH_WRITE_CONFLICT')
      await writeNote(path, after, before === null ? { createNew: true } : { previous: before })
    },
    reserveNote: async (title, scope) => {
      if (await currentWorkspaceIdentity() !== scope.vaultIdentity) throw new Error('SCOPE_MISMATCH')
      await useDailySettingsStore.getState().initSettings()
      const folder = useDailySettingsStore.getState().inboxFolder
      const id = await newId('N', new Date(), { exists: idExists })
      const name = noteFileName(title, new Date())
      for (let attempt = 0; attempt < 50; attempt++) {
        const path = capturePath(folder, name, attempt)
        if (!await noteExists(path)) return { id, path }
      }
      throw new Error('RESEARCH_NOTE_PATH_EXHAUSTED')
    },
    withResearchEditorMutation,
    markMutation: path => markResearchEditorMutation(path),
    listBatch: batchId => opsStore.listBatch(batchId),
    recordOps: async (inputs, context) => {
      const logged = { ...context, logActivity: true }
      return (await opsService()).recordOps(inputs, logged)
    },
    recordId,
    linkSources: async (publication, step, path) => { await linkAcceptedOutputs({ id: step.proposalId!, kind: 'note', sourceIds: publication.sourceIds }, { path }) },
    materializeDecision: materializeResearchDecision,
    withMocChange: serializeMocChange,
    // 和 ops 套用 MOC 變動後一樣：先讓比對收下「App 自己寫的」事件（只在記憶體裡，重開就沒了，
    // 沒收下會被當成 Scott 在 App 外手改），再重建 domains。
    rebuildMoc: async extraNotes => {
      await runMocReconcile().catch(error => console.warn('[research-map] could not reconcile the written MOC:', error))
      await runMocRebuild({ extraNotes })
    },
    mocPath: async mocId => useMocStore.getState().mocs.find(moc => moc.id === mocId && moc.isMoc)?.path ?? null,
    newStepId: () => crypto.randomUUID(),
    submitStep: (scope, publicationId, stepId) => withOutboxLock(scope, () =>
      submitResearchCollectStep(scope, publicationId, stepId, research, async () => {
        const state = useResearchMapStore.getState()
        const context = researchProjectionContext(state.scopeSnapshot, state.reconciledEpoch, currentResearchSettingsKey())
        return Boolean((duringRecovery || context.reconciliationReady) && context.currentResearchScope?.vaultIdentity === scope.vaultIdentity)
      })),
  }
}

export function appDecisionDeps(): DecisionDeps {
  const publication = appPublicationDeps()
  return {
    repository: publication.repository,
    currentScope: publication.currentScope,
    ready: publication.ready,
    materializeDecision: materializeResearchDecision,
    materializeRemoval: materializeResearchCollectStep,
    submitStep: publication.submitStep,
    withResearchEditorMutation,
    read: publication.read,
    listBatch: publication.listBatch,
    undoBatch: async batchId => createOpsService({
      fs: createAppFs(), store: opsStore,
      writer: {
        write: async (path, before, after) => {
          const scope = await publication.currentScope()
          if (await readOrganizeNote(path, scope.vaultIdentity) !== before) throw new Error('RESEARCH_UNDO_CONFLICT')
          if (after === null) await removeNote(path)
          else await writeNote(path, after, before === null ? { createNew: true } : { previous: before })
        },
        move: async () => { throw new Error('RESEARCH_UNDO_MOVE_UNSUPPORTED') },
      },
      onUndone: async records => {
        const entry = undoneActivityEntry(records)
        if (entry) await (await import('@/db/agent-memory')).appendActivity('system', entry)
      },
    }).undoBatch(batchId),
    markMutation: publication.markMutation,
    withMocChange: publication.withMocChange,
    rebuildMoc: publication.rebuildMoc,
    now: Date.now,
  }
}

/** 研究 journal 現在能不能復原：研究功能開著而且對完帳。 */
const canUndoResearch = async (deps: DecisionDeps) => deps.ready(await deps.currentScope())
export const researchUndoAvailable = () => canUndoResearch(appDecisionDeps())

/** 活動紀錄復原研究 op 的入口。研究功能關著或還沒對完帳時回 null，呼叫端必須拒絕復原。 */
export async function undoResearchRecords(records: readonly OpRecord[]): Promise<UndoResult | null> {
  const deps = appDecisionDeps()
  return await canUndoResearch(deps) ? undoResearchOps(records, deps) : null
}

export async function rejectResearchCard(ref: ResearchProposalRef): Promise<void> {
  await actOnResearchStep(ref.scope, { publicationId: ref.publicationId, stepId: ref.stepId, expectedRevision: ref.publicationRevision }, 'reject', appDecisionDeps())
}

export async function restoreResearchCard(ref: ResearchProposalRef): Promise<void> {
  await actOnResearchStep(ref.scope, { publicationId: ref.publicationId, stepId: ref.stepId, expectedRevision: ref.publicationRevision }, 'restore', appDecisionDeps())
}

export async function removeResearchCard(ref: ResearchProposalRef): Promise<void> {
  await actOnResearchStep(ref.scope, { publicationId: ref.publicationId, stepId: ref.stepId, expectedRevision: ref.publicationRevision }, 'remove', appDecisionDeps())
}

/** Only acceptDecision's workbench branch calls this; collect's public API stays closed. */
export async function acceptResearchCard(ref: ResearchProposalRef, ops: OpContext): Promise<{ path?: string; undo?: () => Promise<boolean> }> {
  const deps = appPublicationDeps()
  const outcome = await publishResearchStep(ref.scope, ref.publicationId, ref.stepId, ref.publicationRevision, ops, deps)
  if (outcome.status !== 'applied') throw new ResearchPublishRefused(outcome.status)
  return { path: outcome.path, undo: async () => {
    const undoDeps = appDecisionDeps()
    // 不先擋的話，undoResearchStep 會回 SCOPE_MISMATCH，畫面變成說「換了筆記庫」。
    if (!await canUndoResearch(undoDeps)) throw new ResearchUndoUnavailable()
    const undone = await undoResearchStep(ref.scope,
      { publicationId: ref.publicationId, stepId: ref.stepId, expectedRevision: ref.publicationRevision }, undoDeps)
    // 和一般 ops 復原一樣：沒復原就丟出原因，畫面不能說「已復原」。
    if (undone.status !== 'undone') throw new ResearchUndoRefused(undone.status)
    return true
  } }
}
